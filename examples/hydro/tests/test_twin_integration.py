"""Offline unit tests for OpenEgiz Hydro Digital Twin integration (#90).

Tests public seams without Docker or network:
  1. Seasonal 365-day hydrological Telemetry generation (glacial vs snowmelt regimes)
  2. Live Hydrological Scenario response (normal, drought_30, wet_25)
  3. Promote-to-Twin payload generation & SDK boundary compatibility
  4. Starter Twin portfolio selection & idempotent seeding via OpenEgizClient
  5. Portal HTTP endpoints (/api/sites/{id}/promote, /api/twins, /api/twins/{id}/telemetry, /api/twins/{id}/scenario)
  6. Grafana Example Hydro dashboard SQL & datasource contract
"""

from __future__ import annotations

import json
import os
import sys
import unittest
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[3]
_REPO_SDK = _REPO_ROOT / "sdk" / "python"
if str(_REPO_SDK) not in sys.path:
    sys.path.insert(0, str(_REPO_SDK))

from openegiz import MqttConfig, TelemetryPublisher  # noqa: E402

from examples.hydro.twin.hydrology import (  # noqa: E402
    HYDRO_NAMESPACE,
    SCENARIO_MULTIPLIERS,
    HydroAssetSpec,
    basin_thing_id,
    build_basin_twin_definition,
    build_candidate_site_twin_definition,
    build_existing_plant_twin_definition,
    candidate_site_thing_id,
    compute_seasonal_telemetry,
    derive_twin_hydro_attributes,
    existing_plant_thing_id,
)


class TestSeasonalHydrologyAndScenarios(unittest.TestCase):
    def _glacial_mountain_spec(self) -> HydroAssetSpec:
        return HydroAssetSpec(
            thing_id=f"{HYDRO_NAMESPACE}:site-tianshan-01",
            name="Tian Shan High-Head Site 01",
            asset_kind="candidate_site",
            basin_code="ili_balkhash",
            parent_id=basin_thing_id("ili_balkhash"),
            q_min_m3s=4.0,
            q_avg_m3s=12.0,
            q_max_m3s=32.0,
            q_design_m3s=18.0,
            eco_flow_m3s=4.5,
            net_head_m=185.0,
            svi=1.8,
            glacier_presence=1,
            turbine_class="Pelton",
            swot_visible=False,
            swot_baseline_wse_m=None,
            scenario_mode="normal",
            catalog_id="max_sustainable_energy:bb101:0:1",
        )

    def _snowmelt_steppe_spec(self) -> HydroAssetSpec:
        return HydroAssetSpec(
            thing_id=f"{HYDRO_NAMESPACE}:plant-bukhtarma",
            name="Bukhtarma HPP",
            asset_kind="existing_plant",
            basin_code="irtysh",
            parent_id=basin_thing_id("irtysh"),
            q_min_m3s=180.0,
            q_avg_m3s=540.0,
            q_max_m3s=1450.0,
            q_design_m3s=950.0,
            eco_flow_m3s=190.0,
            net_head_m=62.0,
            svi=1.4,
            glacier_presence=0,
            turbine_class="Francis",
            swot_visible=True,
            swot_baseline_wse_m=402.0,
            scenario_mode="normal",
            catalog_id="HPCA-KAZ-001",
        )

    def test_glacial_peaks_in_summer_while_snowmelt_peaks_in_spring(self) -> None:
        glacial = self._glacial_mountain_spec()
        snowmelt = self._snowmelt_steppe_spec()

        glacial_series = [
            (day, compute_seasonal_telemetry(glacial, day)["discharge_m3s"]["value"])
            for day in range(1, 366)
        ]
        snowmelt_series = [
            (day, compute_seasonal_telemetry(snowmelt, day)["discharge_m3s"]["value"])
            for day in range(1, 366)
        ]

        glacial_peak_day = max(glacial_series, key=lambda pair: pair[1])[0]
        snowmelt_peak_day = max(snowmelt_series, key=lambda pair: pair[1])[0]

        # Glacial mountain rivers peak in summer (Jul-Aug: days 180..235)
        self.assertGreaterEqual(glacial_peak_day, 180)
        self.assertLessEqual(glacial_peak_day, 235)
        # Snowmelt steppe/lowland rivers peak in spring (Apr-May: days 95..145)
        self.assertGreaterEqual(snowmelt_peak_day, 95)
        self.assertLessEqual(snowmelt_peak_day, 145)

        # SWOT-visible lowland plant emits swot_wse_m; blind-zone mountain site omits it
        swot_sample = compute_seasonal_telemetry(snowmelt, snowmelt_peak_day)
        blind_sample = compute_seasonal_telemetry(glacial, glacial_peak_day)
        self.assertIn("swot_wse_m", swot_sample)
        self.assertGreater(swot_sample["swot_wse_m"]["value"], 400.0)
        self.assertEqual(swot_sample["swot_wse_m"]["unit"], "m")
        self.assertNotIn("swot_wse_m", blind_sample)

    def test_live_power_never_exceeds_rated_capacity(self) -> None:
        # Candidate catalogue capacity uses turbine flow = design flow - eco-flow; the twin must not
        # report more than that rated power even when a wet season fills the full design flow.
        spec = self._glacial_mountain_spec()
        rated = 1000.0 * 9.81 * 0.85 / 1_000_000.0 * (spec.q_design_m3s - spec.eco_flow_m3s) * spec.net_head_m
        self.assertAlmostEqual(spec.rated_power_cap_mw(), rated, places=6)
        peak = max(
            compute_seasonal_telemetry(spec, float(day), scenario_mode="wet_25")["power_mw"]["value"]
            for day in range(1, 366, 5)
        )
        self.assertGreater(peak, 0.0)
        self.assertLessEqual(peak, rated + 1e-3)

        explicit = HydroAssetSpec(**{**spec.__dict__, "rated_power_mw": 5.0})
        peak_explicit = max(
            compute_seasonal_telemetry(explicit, float(day), scenario_mode="wet_25")["power_mw"]["value"]
            for day in range(1, 366, 5)
        )
        self.assertLessEqual(peak_explicit, 5.0 + 1e-3)

        plant = self._snowmelt_steppe_spec()
        self.assertAlmostEqual(
            plant.rated_power_cap_mw(),
            1000.0 * 9.81 * 0.85 / 1_000_000.0 * plant.q_design_m3s * plant.net_head_m,
            places=6,
        )

    def test_hydrological_scenarios_shift_discharge_power_and_ecoflow_compliance(self) -> None:
        spec = self._glacial_mountain_spec()
        # Pick winter low-flow day where drought_30 drops river below eco_flow_m3s (4.5 m3/s)
        low_flow_day = 25
        normal_low = compute_seasonal_telemetry(spec, low_flow_day, scenario_mode="normal")
        drought_low = compute_seasonal_telemetry(spec, low_flow_day, scenario_mode="drought_30")
        wet_low = compute_seasonal_telemetry(spec, low_flow_day, scenario_mode="wet_25")

        self.assertEqual(normal_low["scenario_mode"]["value"], "normal")
        self.assertEqual(drought_low["scenario_mode"]["value"], "drought_30")
        self.assertEqual(wet_low["scenario_mode"]["value"], "wet_25")

        self.assertAlmostEqual(
            drought_low["discharge_m3s"]["value"],
            round(normal_low["discharge_m3s"]["value"] * SCENARIO_MULTIPLIERS["drought_30"], 3),
            places=2,
        )
        self.assertAlmostEqual(
            wet_low["discharge_m3s"]["value"],
            round(normal_low["discharge_m3s"]["value"] * SCENARIO_MULTIPLIERS["wet_25"], 3),
            places=2,
        )
        # In winter drought, flow drops below eco_flow_m3s -> eco_flow_ok becomes False and power drops to 0
        self.assertFalse(drought_low["eco_flow_ok"]["value"])
        self.assertEqual(drought_low["power_mw"]["value"], 0.0)

        # On a shoulder-season day below turbine capacity, wet_25 > normal > drought_30 in power output
        spring_day = 130
        n_mid = compute_seasonal_telemetry(spec, spring_day, scenario_mode="normal")
        d_mid = compute_seasonal_telemetry(spec, spring_day, scenario_mode="drought_30")
        w_mid = compute_seasonal_telemetry(spec, spring_day, scenario_mode="wet_25")
        self.assertGreater(w_mid["power_mw"]["value"], n_mid["power_mw"]["value"])
        self.assertGreater(n_mid["power_mw"]["value"], d_mid["power_mw"]["value"])

        # At the glacial melt peak the wet year saturates the turbines: output holds at nameplate
        # while the extra discharge spills instead of inflating power.
        peak_wet = compute_seasonal_telemetry(spec, 185, scenario_mode="wet_25")
        self.assertAlmostEqual(peak_wet["power_mw"]["value"], round(spec.rated_power_cap_mw(), 3), places=3)
        self.assertGreater(peak_wet["discharge_m3s"]["value"], spec.q_design_m3s)

        # SDK TelemetryPublisher accepts plain-JSON output cleanly
        pub = TelemetryPublisher(MqttConfig(host="localhost", port=1883))
        topic, payload = pub.publish(spec.thing_id, n_mid, plain_json=True, dry_run=True)
        self.assertEqual(topic, f"devices/{HYDRO_NAMESPACE}/site-tianshan-01/telemetry")
        parsed = json.loads(payload)
        for key in ("discharge_m3s", "net_head_m", "power_mw", "energy_mwh", "eco_flow_ok", "scenario_mode"):
            self.assertIn(key, parsed)


class TestTwinPayloadBuilders(unittest.TestCase):
    def test_candidate_site_and_basin_payloads_follow_ditto_contract(self) -> None:
        basin_id = basin_thing_id("ili_balkhash")
        self.assertEqual(basin_id, f"{HYDRO_NAMESPACE}:basin-ili-balkhash")
        basin_def = build_basin_twin_definition("ili_balkhash")
        self.assertEqual(basin_def["policyId"], "default:basic_policy")
        self.assertFalse(basin_def["attributes"]["_isType"])
        self.assertEqual(basin_def["attributes"]["kind"], "hydro_basin")

        site = {
            "site_id": "max_sustainable_energy:bb101:0:1",
            "profile": "max_sustainable_energy",
            "backbone_id": 101,
            "basin_code": "ili_balkhash",
            "intake_lon": 77.12,
            "intake_lat": 43.05,
            "powerhouse_lon": 77.15,
            "powerhouse_lat": 43.08,
            "elevation_intake_m": 2100.0,
            "elevation_powerhouse_m": 1890.0,
            "gross_head_m": 210.0,
            "net_head_m": 195.0,
            "q_design_m3s": 14.0,
            "eco_flow_m3s": 3.5,
            "q_turbine_m3s": 10.5,
            "q_avg_m3s": 10.0,
            "q_min_m3s": 3.0,
            "q_max_m3s": 28.0,
            "svi": 1.7,
            "power_mw": 17.1,
            "annual_energy_gwh": 82.4,
            "turbine_class": "Pelton",
        }
        tid = candidate_site_thing_id(site["site_id"])
        self.assertTrue(tid.startswith(f"{HYDRO_NAMESPACE}:site-"))
        self.assertNotIn("/", tid)

        defn = build_candidate_site_twin_definition(site)
        self.assertEqual(defn["policyId"], "default:basic_policy")
        attrs = defn["attributes"]
        self.assertFalse(attrs["_isType"])
        self.assertEqual(attrs["_parents"], [basin_id])
        self.assertEqual(attrs["kind"], "hydro_planned_asset")
        self.assertEqual(attrs["asset_status"], "planned")
        self.assertEqual(attrs["site_id"], site["site_id"])
        self.assertEqual(attrs["scenario_mode"], "normal")
        self.assertIn("hydro_params", attrs)
        self.assertIn("power_mw", defn["features"])
        self.assertIn("discharge_m3s", defn["features"])
        self.assertIn("eco_flow_ok", defn["features"])

    def test_existing_plant_payload_supports_swot_visible_reservoir_plant(self) -> None:
        plant = {
            "feature_id": "HPCA-KAZ-001",
            "name": "Bukhtarma HPP",
            "river_name": "Irtysh",
            "basin_code": "irtysh",
            "latitude": 49.66,
            "longitude": 83.35,
            "design_capacity_mw": 675.0,
            "annual_generation_gwh": 2344.0,
            "hydraulic_head_m": 67.0,
            "operational_status": 1,
        }
        tid = existing_plant_thing_id(plant["feature_id"], plant["name"])
        self.assertTrue(tid.startswith(f"{HYDRO_NAMESPACE}:plant-"))
        defn = build_existing_plant_twin_definition(plant, swot_visible=True, swot_baseline_wse_m=402.0)
        self.assertEqual(defn["attributes"]["_parents"], [basin_thing_id("irtysh")])
        self.assertEqual(defn["attributes"]["kind"], "hydro_existing_plant")
        self.assertTrue(defn["attributes"]["hydro_params"]["swot_visible"])
        self.assertIn("swot_wse_m", defn["features"])

    def test_altai_mountain_and_syrdarya_lowland_classified_from_real_attributes(self) -> None:
        from examples.hydro.portal.twin_client import HydroTwinController

        # Altai mountain site in `irtysh` basin: real BOKU glacier_presence=1 and SWOT blind zone
        altai_site = {
            "kind": "candidate_site",
            "site_id": "max_sustainable_energy:bb901:s1-2",
            "profile": "max_sustainable_energy",
            "backbone_id": 901,
            "basin_code": "irtysh",
            "intake_lon": 85.6,
            "intake_lat": 49.3,
            "powerhouse_lon": 85.62,
            "powerhouse_lat": 49.31,
            "elevation_intake_m": 2450.0,
            "elevation_powerhouse_m": 2180.0,
            "gross_head_m": 270.0,
            "net_head_m": 255.0,
            "q_design_m3s": 8.0,
            "eco_flow_m3s": 2.0,
            "q_turbine_m3s": 6.0,
            "q_avg_m3s": 6.5,
            "q_min_m3s": 2.1,
            "q_max_m3s": 19.0,
            "svi": 2.2,
            "power_mw": 12.7,
            "annual_energy_gwh": 56.0,
            "turbine_class": "Pelton",
            "glacier_presence": 1,
            "swot": {
                "blind_zone": True,
                "blind_zone_reason": "narrow_mountain_channel",
                "reach_id": None,
                "reach": None,
                "observations": [],
            },
        }
        # Syr Darya lowland site in `syr_darya` basin: glacier_presence=0 and SWOT observed reach
        syrdarya_lowland = {
            "kind": "candidate_site",
            "site_id": "max_sustainable_energy:bb902:s1-2",
            "profile": "max_sustainable_energy",
            "backbone_id": 902,
            "basin_code": "syr_darya",
            "intake_lon": 68.1,
            "intake_lat": 42.1,
            "powerhouse_lon": 68.12,
            "powerhouse_lat": 42.11,
            "elevation_intake_m": 256.0,
            "elevation_powerhouse_m": 246.0,
            "gross_head_m": 10.0,
            "net_head_m": 9.2,
            "q_design_m3s": 140.0,
            "eco_flow_m3s": 35.0,
            "q_turbine_m3s": 105.0,
            "q_avg_m3s": 110.0,
            "q_min_m3s": 45.0,
            "q_max_m3s": 260.0,
            "svi": 1.3,
            "power_mw": 8.0,
            "annual_energy_gwh": 42.0,
            "turbine_class": "Kaplan",
            "glacier_presence": 0,
            "swot": {
                "blind_zone": False,
                "blind_zone_reason": None,
                "reach_id": "31245100101",
                "reach": {"reach_id": "31245100101", "mean_wse_m": 248.35},
                "observations": [],
            },
        }

        gp_altai, vis_altai, wse_altai = derive_twin_hydro_attributes(altai_site)
        self.assertEqual(gp_altai, 1)
        self.assertFalse(vis_altai)
        self.assertIsNone(wse_altai)

        gp_syr, vis_syr, wse_syr = derive_twin_hydro_attributes(syrdarya_lowland)
        self.assertEqual(gp_syr, 0)
        self.assertTrue(vis_syr)
        self.assertAlmostEqual(wse_syr, 248.35, places=2)

        class _StubRepo:
            def __init__(self, sites: dict[str, dict]) -> None:
                self._sites = sites
                self.linked: dict[str, str] = {}

            def get_site_passport(self, site_id: str) -> dict | None:
                return self._sites.get(site_id)

            def set_site_thing_id(self, site_id: str, thing_id: str) -> bool:
                self.linked[site_id] = thing_id
                return True

        repo = _StubRepo(
            {
                altai_site["site_id"]: altai_site,
                syrdarya_lowland["site_id"]: syrdarya_lowland,
            }
        )
        ditto = _FakeDittoClient()
        ctrl = HydroTwinController(repo=repo, ditto=ditto)  # type: ignore[arg-type]

        s1, res1 = ctrl.promote_site(altai_site["site_id"])
        s2, res2 = ctrl.promote_site(syrdarya_lowland["site_id"])
        self.assertEqual(s1, 201)
        self.assertEqual(s2, 201)

        altai_thing = ditto.things[res1["thing_id"]]
        syr_thing = ditto.things[res2["thing_id"]]
        self.assertEqual(altai_thing["attributes"]["hydro_params"]["glacier_presence"], 1)
        self.assertFalse(altai_thing["attributes"]["hydro_params"]["swot_visible"])
        self.assertNotIn("swot_wse_m", altai_thing["features"])

        self.assertEqual(syr_thing["attributes"]["hydro_params"]["glacier_presence"], 0)
        self.assertTrue(syr_thing["attributes"]["hydro_params"]["swot_visible"])
        self.assertAlmostEqual(
            syr_thing["attributes"]["hydro_params"]["swot_baseline_wse_m"], 248.35, places=2
        )
        self.assertIn("swot_wse_m", syr_thing["features"])


class _FakeDittoClient:
    """In-memory Eclipse Ditto client double implementing the OpenEgizClient seam."""

    def __init__(self) -> None:
        self.things: dict[str, dict] = {}
        self.put_calls: list[str] = []

    def put_ditto_thing(self, thing_id: str, definition: dict) -> int:
        existed = thing_id in self.things
        stored = dict(definition)
        stored["thingId"] = thing_id
        self.things[thing_id] = stored
        self.put_calls.append(thing_id)
        return 204 if existed else 201

    def get_ditto_thing(self, thing_id: str) -> dict | None:
        return self.things.get(thing_id)

    def search_hydro_things(self) -> list[dict]:
        return [
            t for tid, t in self.things.items() if tid.startswith(f"{HYDRO_NAMESPACE}:")
        ]

    def patch_scenario(self, thing_id: str, scenario_mode: str) -> None:
        thing = self.things[thing_id]
        thing.setdefault("attributes", {})["scenario_mode"] = scenario_mode
        thing.setdefault("features", {}).setdefault("scenario_mode", {"properties": {}})["properties"]["value"] = scenario_mode


class TestSeederAndDynamicSimulator(unittest.TestCase):
    def test_starter_seeder_is_idempotent_and_records_thing_ids(self) -> None:
        import tempfile
        from examples.hydro.pipeline.build import build_catalog_from_fixture
        from examples.hydro.portal.repository import SqliteHydroRepository
        from examples.hydro.twin.seed import seed_starter_twins

        with tempfile.TemporaryDirectory() as tmp:
            sqlite_path = Path(tmp) / "catalog.sqlite"
            fixture_path = _REPO_ROOT / "examples" / "hydro" / "fixtures" / "kazakhstan_fixture.json"
            build_catalog_from_fixture(fixture_path, sqlite_path)
            repo = SqliteHydroRepository(sqlite_path)
            ditto = _FakeDittoClient()

            first = seed_starter_twins(repo, ditto)
            self.assertGreaterEqual(len(first["asset_twins"]), 4)
            self.assertLessEqual(len(first["asset_twins"]), 5)
            self.assertGreaterEqual(len(first["basin_twins"]), 1)

            # All starter Twins exist in Ditto and are linked back in the catalog
            linked = repo.list_linked_twins()
            self.assertEqual(len(linked), len(first["asset_twins"]))
            for item in linked:
                self.assertIn(item["thing_id"], ditto.things)

            # Re-running is idempotent (same IDs, HTTP 204 updates)
            second = seed_starter_twins(repo, ditto)
            self.assertEqual(
                [a["thing_id"] for a in first["asset_twins"]],
                [a["thing_id"] for a in second["asset_twins"]],
            )
            self.assertTrue(all(a["status"] == 204 for a in second["asset_twins"]))

    def test_simulator_dynamically_discovers_promoted_twins_and_reacts_to_scenario(self) -> None:
        from examples.hydro.twin.simulator import HydroSimulator

        ditto = _FakeDittoClient()
        site = {
            "site_id": "max_sustainable_energy:bb202:0:1",
            "profile": "max_sustainable_energy",
            "backbone_id": 202,
            "basin_code": "ili_balkhash",
            "intake_lon": 77.5,
            "intake_lat": 43.1,
            "powerhouse_lon": 77.55,
            "powerhouse_lat": 43.12,
            "gross_head_m": 160.0,
            "net_head_m": 150.0,
            "q_design_m3s": 12.0,
            "eco_flow_m3s": 3.0,
            "q_avg_m3s": 9.0,
            "q_min_m3s": 3.2,
            "q_max_m3s": 24.0,
            "svi": 1.6,
            "power_mw": 11.2,
            "annual_energy_gwh": 55.0,
            "turbine_class": "Francis",
        }
        sim = HydroSimulator(start_day=160.0)
        self.assertEqual(sim.step_and_snapshot(1.0), {})

        # Dynamically promote a new Candidate Site while simulator is running
        tid = candidate_site_thing_id(site["site_id"])
        ditto.put_ditto_thing(tid, build_candidate_site_twin_definition(site))
        sim.sync_from_things(ditto.search_hydro_things())

        snap_normal = sim.step_and_snapshot(1.0)
        self.assertIn(tid, snap_normal)
        self.assertEqual(snap_normal[tid]["scenario_mode"]["value"], "normal")
        power_normal = snap_normal[tid]["power_mw"]["value"]

        # Switch live scenario to drought_30 in Ditto -> simulator reacts immediately
        ditto.patch_scenario(tid, "drought_30")
        sim.sync_from_things(ditto.search_hydro_things())
        snap_drought = sim.step_and_snapshot(0.0)
        self.assertEqual(snap_drought[tid]["scenario_mode"]["value"], "drought_30")
        self.assertLess(snap_drought[tid]["power_mw"]["value"], power_normal)


class _FakeTelemetryReader:
    def __init__(self, latest: dict[str, dict[str, dict]]) -> None:
        self._latest = latest

    def read_latest_for_prefix(self, prefix: str) -> dict[str, dict[str, dict]]:
        return {k: v for k, v in self._latest.items() if k.startswith(prefix)}

    def read_latest_for_thing(self, thing_id: str) -> dict[str, dict]:
        return dict(self._latest.get(thing_id, {}))


class TestPortalTwinHttpContract(unittest.TestCase):
    def test_promote_list_telemetry_and_scenario_endpoints(self) -> None:
        import tempfile
        import threading
        import urllib.error
        import urllib.parse
        import urllib.request
        from examples.hydro.pipeline.build import build_catalog_from_fixture
        from examples.hydro.portal.repository import SiteFilters, SqliteHydroRepository
        from examples.hydro.portal.server import create_stdlib_server
        from examples.hydro.portal.twin_client import HydroTwinController

        with tempfile.TemporaryDirectory() as tmp:
            sqlite_path = Path(tmp) / "catalog.sqlite"
            fixture_path = _REPO_ROOT / "examples" / "hydro" / "fixtures" / "kazakhstan_fixture.json"
            build_catalog_from_fixture(fixture_path, sqlite_path)
            repo = SqliteHydroRepository(sqlite_path)
            site = repo.list_candidate_sites(SiteFilters(limit=1))["sites"][0]
            site_id = site["site_id"]
            expected_tid = candidate_site_thing_id(site_id)

            ditto = _FakeDittoClient()
            telemetry = _FakeTelemetryReader(
                {
                    expected_tid: {
                        "power_mw": {"value": 14.5, "unit": "MW", "time": "2026-07-15T12:00:00Z"},
                        "discharge_m3s": {"value": 11.2, "unit": "m3/s", "time": "2026-07-15T12:00:00Z"},
                        "eco_flow_ok": {"value": True, "unit": None, "time": "2026-07-15T12:00:00Z"},
                        "scenario_mode": {"value": "normal", "unit": None, "time": "2026-07-15T12:00:00Z"},
                    }
                }
            )
            twin_ctrl = HydroTwinController(
                repo=repo,
                ditto=ditto,
                telemetry_reader=telemetry,
                grafana_public_url="http://localhost:3000",
            )
            server = create_stdlib_server("127.0.0.1", 0, repo=repo, twin_controller=twin_ctrl)
            port = server.server_address[1]
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                base = f"http://127.0.0.1:{port}"

                # 1. Promote candidate site
                req = urllib.request.Request(
                    f"{base}/api/sites/{urllib.parse.quote(site_id, safe='')}/promote",
                    data=json.dumps({"scenario_mode": "normal"}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=5) as resp:
                    self.assertIn(resp.status, (200, 201))
                    promoted = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(promoted["thing_id"], expected_tid)
                self.assertTrue(promoted["promoted"])
                self.assertIn("/d/openegiz-example-hydro/example-hydro", promoted["links"]["grafana_dashboard"])
                self.assertIn("/a/openegiz-app/twins/", promoted["links"]["openegiz_twin"])

                # Passport now reflects thing_id link
                with urllib.request.urlopen(
                    f"{base}/api/sites/{urllib.parse.quote(site_id, safe='')}", timeout=5
                ) as resp:
                    passport = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(passport["twin"]["thing_id"], expected_tid)
                self.assertTrue(passport["twin"]["promoted"])

                # 2. List twins
                with urllib.request.urlopen(f"{base}/api/twins", timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    twins_body = json.loads(resp.read().decode("utf-8"))
                self.assertGreaterEqual(twins_body["count"], 1)
                self.assertTrue(any(t["thing_id"] == expected_tid for t in twins_body["twins"]))

                # 3. Read live telemetry
                with urllib.request.urlopen(
                    f"{base}/api/twins/{urllib.parse.quote(expected_tid, safe='')}/telemetry",
                    timeout=5,
                ) as resp:
                    self.assertEqual(resp.status, 200)
                    tel_body = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(tel_body["thing_id"], expected_tid)
                self.assertEqual(tel_body["telemetry"]["power_mw"]["value"], 14.5)
                self.assertTrue(tel_body["telemetry"]["eco_flow_ok"]["value"])

                # 4. Switch scenario live
                req = urllib.request.Request(
                    f"{base}/api/twins/{urllib.parse.quote(expected_tid, safe='')}/scenario",
                    data=json.dumps({"scenario_mode": "drought_30"}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    scen_body = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(scen_body["scenario_mode"], "drought_30")
                self.assertEqual(ditto.things[expected_tid]["attributes"]["scenario_mode"], "drought_30")

                # 5. Reject invalid scenario
                bad_req = urllib.request.Request(
                    f"{base}/api/twins/{urllib.parse.quote(expected_tid, safe='')}/scenario",
                    data=json.dumps({"scenario_mode": "invalid_mode"}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(bad_req, timeout=5)
                self.assertEqual(ctx.exception.code, 400)
            finally:
                server.shutdown()
                server.server_close()


class TestGrafanaExampleHydroDashboard(unittest.TestCase):
    def test_dashboard_queries_openegiz_telemetry_and_links_to_portal(self) -> None:
        dash_path = _REPO_ROOT / "examples" / "hydro" / "grafana" / "example-hydro.json"
        self.assertTrue(dash_path.is_file(), f"Missing Grafana dashboard: {dash_path}")
        dash = json.loads(dash_path.read_text(encoding="utf-8"))

        self.assertEqual(dash["uid"], "openegiz-example-hydro")
        self.assertEqual(dash["title"], "Example Hydro")
        self.assertGreaterEqual(len(dash.get("panels", [])), 6)

        # Cross-link back to the Hydro Portal
        links = dash.get("links", [])
        self.assertTrue(
            any("8088" in (lnk.get("url") or "") or "hydro" in (lnk.get("title") or "").lower() for lnk in links),
            f"Expected cross-link back to Hydro Portal, got: {links}",
        )

        all_sql: list[str] = []
        for panel in dash["panels"]:
            ds = panel.get("datasource") or {}
            self.assertEqual(ds.get("type"), "grafana-postgresql-datasource")
            self.assertEqual(ds.get("uid"), "openegiz-telemetry")
            for target in panel.get("targets", []):
                self.assertTrue(target.get("rawQuery"), f"Panel '{panel.get('title')}' must use rawQuery SQL")
                sql = target.get("rawSql", "")
                self.assertTrue(sql.strip())
                all_sql.append(sql)

        joined_sql = "\n".join(all_sql)
        for token in (
            "telemetry",
            "telemetry_latest",
            "power_mw",
            "discharge_m3s",
            "eco_flow_ok",
            "scenario_mode",
            "swot_wse_m",
            "org.openegiz.hydro:",
        ):
            self.assertIn(token, joined_sql, f"Dashboard SQL missing '{token}'")


if __name__ == "__main__":
    unittest.main()
