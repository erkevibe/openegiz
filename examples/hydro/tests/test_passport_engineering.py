"""Deterministic unit and HTTP contract tests for Site Passport engineering suite (#89)."""

from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from examples.hydro.pipeline.build import DEFAULT_FIXTURE_PATH, build_catalog_from_fixture
from examples.hydro.pipeline.hydrograph import (
    HYDROLOGICAL_SCENARIOS,
    SCENARIO_MULTIPLIERS,
    classify_hq_point,
    compute_whatif_prefeasibility,
    get_hq_turbine_envelopes,
    synthesize_monthly_hydrograph,
)
from examples.hydro.pipeline.physics import VALID_TURBINE_CLASSES, assign_turbine_class
from examples.hydro.portal.repository import SqliteHydroRepository
from examples.hydro.portal.server import create_stdlib_server


class TestSeasonalHydrographSynthesis(unittest.TestCase):
    def test_glacial_vs_snowmelt_peak_timing_and_mass_balance(self) -> None:
        glacial = synthesize_monthly_hydrograph(
            q_avg_m3s=12.0,
            q_min_m3s=3.5,
            q_max_m3s=32.0,
            svi=2.2,
            eco_flow_m3s=2.5,
            q_design_m3s=16.0,
            net_head_m=180.0,
            glacier_presence=1,
            scenario="normal",
        )
        snowmelt = synthesize_monthly_hydrograph(
            q_avg_m3s=65.0,
            q_min_m3s=28.0,
            q_max_m3s=160.0,
            svi=1.4,
            eco_flow_m3s=15.0,
            q_design_m3s=85.0,
            net_head_m=22.0,
            glacier_presence=0,
            scenario="normal",
        )

        self.assertEqual(glacial["regime"], "glacial")
        self.assertIn(glacial["peak_month"], (7, 8), "Glacial mountain river must peak in July–August")
        self.assertEqual(snowmelt["regime"], "snowmelt")
        self.assertIn(snowmelt["peak_month"], (4, 5), "Snowmelt steppe river must peak in April–May")

        for result, q_avg, q_min, q_max in (
            (glacial, 12.0, 3.5, 32.0),
            (snowmelt, 65.0, 28.0, 160.0),
        ):
            months = result["months"]
            self.assertEqual(len(months), 12)
            qs = [m["q_river_m3s"] for m in months]
            self.assertAlmostEqual(sum(qs) / 12.0, q_avg, places=2)
            self.assertGreaterEqual(min(qs), q_min - 1e-6)
            self.assertLessEqual(max(qs), q_max + 1e-6)

    def test_scenario_scaling_eco_flow_stress_and_spillway(self) -> None:
        base_kwargs = dict(
            q_avg_m3s=10.0,
            q_min_m3s=3.0,
            q_max_m3s=26.0,
            svi=2.1,
            eco_flow_m3s=3.2,
            q_design_m3s=14.0,
            net_head_m=150.0,
            glacier_presence=1,
        )
        normal = synthesize_monthly_hydrograph(**base_kwargs, scenario="normal")
        drought = synthesize_monthly_hydrograph(**base_kwargs, scenario="drought_30")
        wet = synthesize_monthly_hydrograph(**base_kwargs, scenario="wet_25")

        self.assertEqual(HYDROLOGICAL_SCENARIOS, ("normal", "drought_30", "wet_25"))
        self.assertAlmostEqual(SCENARIO_MULTIPLIERS["drought_30"], 0.70)
        self.assertAlmostEqual(SCENARIO_MULTIPLIERS["wet_25"], 1.25)

        for m_norm, m_dr, m_wet in zip(normal["months"], drought["months"], wet["months"]):
            self.assertAlmostEqual(m_dr["q_river_m3s"], m_norm["q_river_m3s"] * 0.70, places=3)
            self.assertAlmostEqual(m_wet["q_river_m3s"], m_norm["q_river_m3s"] * 1.25, places=3)

        self.assertLess(drought["summary"]["annual_energy_gwh"], normal["summary"]["annual_energy_gwh"])
        self.assertGreater(wet["summary"]["annual_energy_gwh"], normal["summary"]["annual_energy_gwh"])
        self.assertGreater(drought["summary"]["eco_stress_months"], 0)
        self.assertLess(
            drought["summary"]["eco_compliant_months"],
            wet["summary"]["eco_compliant_months"] + 1,
        )
        total_spill_wet = sum(m["q_spill_m3s"] for m in wet["months"])
        total_spill_normal = sum(m["q_spill_m3s"] for m in normal["months"])
        self.assertGreater(total_spill_wet, total_spill_normal)


class TestHqTurbineEnvelopes(unittest.TestCase):
    def test_envelopes_cover_all_four_classes_and_match_physics_boundaries(self) -> None:
        envelopes = get_hq_turbine_envelopes()
        classes = [e["turbine_class"] for e in envelopes]
        self.assertEqual(set(classes), set(VALID_TURBINE_CLASSES))
        for env in envelopes:
            self.assertGreaterEqual(len(env["polygon"]), 4)
            q_lbl, h_lbl = env["label_point"]
            self.assertEqual(
                classify_hq_point(h_lbl, q_lbl),
                env["turbine_class"],
                f"Label point ({q_lbl}, {h_lbl}) must classify as {env['turbine_class']}",
            )

        boundary_cases = [
            (250.0, 12.0, "Pelton"),
            (200.0, 40.0, "Pelton"),
            (150.0, 4.5, "Pelton"),
            (150.0, 5.0, "Pelton"),
            (150.0, 6.0, "Turgo"),
            (60.0, 7.5, "Turgo"),
            (50.0, 8.0, "Turgo"),
            (120.0, 25.0, "Francis"),
            (40.0, 10.0, "Francis"),
            (49.0, 15.0, "Kaplan"),
            (29.9, 2.0, "Kaplan"),
            (12.0, 90.0, "Kaplan"),
        ]
        for head_m, q_m3s, expected in boundary_cases:
            self.assertEqual(classify_hq_point(head_m, q_m3s), expected)
            self.assertEqual(classify_hq_point(head_m, q_m3s), assign_turbine_class(head_m, q_m3s))


class TestWhatIfPrefeasibility(unittest.TestCase):
    def test_economic_sensitivities_and_prefeasibility_tagging(self) -> None:
        base_args = dict(
            power_mw=15.0,
            net_head_m=140.0,
            q_avg_m3s=10.5,
            q_min_m3s=3.2,
            q_max_m3s=28.0,
            svi=2.0,
            q_design_m3s=15.0,
            eco_flow_m3s=2.5,
            glacier_presence=1,
            scenario="normal",
            tariff_usd_mwh=65.0,
            capex_per_kw=2500.0,
            wacc_pct=9.0,
        )
        base = compute_whatif_prefeasibility(**base_args)
        high_tariff = compute_whatif_prefeasibility(**{**base_args, "tariff_usd_mwh": 90.0})
        high_capex = compute_whatif_prefeasibility(**{**base_args, "capex_per_kw": 3500.0})
        high_wacc = compute_whatif_prefeasibility(**{**base_args, "wacc_pct": 13.0})
        drought = compute_whatif_prefeasibility(**{**base_args, "scenario": "drought_30"})
        wet = compute_whatif_prefeasibility(**{**base_args, "scenario": "wet_25"})

        # Explicit pre-feasibility tagging
        self.assertTrue(base["economics"]["is_prefeasibility_estimate"])
        self.assertIn("Pre-feasibility", base["economics"]["economics_basis"])

        # Higher tariff improves payback & NPV without altering LCOE
        self.assertEqual(high_tariff["economics"]["lcoe_usd_mwh"], base["economics"]["lcoe_usd_mwh"])
        self.assertLess(
            high_tariff["economics"]["simple_payback_yr"],
            base["economics"]["simple_payback_yr"],
        )
        self.assertGreater(high_tariff["economics"]["npv_usd"], base["economics"]["npv_usd"])

        # Higher CAPEX/kW and higher WACC increase LCOE
        self.assertGreater(high_capex["economics"]["lcoe_usd_mwh"], base["economics"]["lcoe_usd_mwh"])
        self.assertGreater(high_wacc["economics"]["lcoe_usd_mwh"], base["economics"]["lcoe_usd_mwh"])

        # Hydrological scenarios affect generation and LCOE in opposite directions
        self.assertLess(drought["economics"]["annual_energy_gwh"], base["economics"]["annual_energy_gwh"])
        self.assertGreater(drought["economics"]["lcoe_usd_mwh"], base["economics"]["lcoe_usd_mwh"])
        self.assertGreater(wet["economics"]["annual_energy_gwh"], base["economics"]["annual_energy_gwh"])
        self.assertLess(wet["economics"]["lcoe_usd_mwh"], base["economics"]["lcoe_usd_mwh"])


class TestPassportEngineeringHttpApi(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmpdir = tempfile.TemporaryDirectory()
        cls.sqlite_path = Path(cls._tmpdir.name) / "catalog.sqlite"
        build_catalog_from_fixture(DEFAULT_FIXTURE_PATH, cls.sqlite_path)
        cls.repo = SqliteHydroRepository(cls.sqlite_path)
        cls.server = create_stdlib_server(host="127.0.0.1", port=0, repo=cls.repo)
        cls.base_url = f"http://127.0.0.1:{cls.server.server_port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls._tmpdir.cleanup()

    def _get_json(self, path: str) -> tuple[int, dict]:
        try:
            with urllib.request.urlopen(f"{self.base_url}{path}", timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))

    def test_site_and_plant_passports_include_engineering_bundle(self) -> None:
        status, sites_payload = self._get_json("/api/sites?profile=max_sustainable_energy")
        self.assertEqual(status, 200)
        site_id = sites_payload["sites"][0]["site_id"]

        st_site, site_passport = self._get_json(f"/api/sites/{site_id}")
        self.assertEqual(st_site, 200)
        self.assertIn("engineering", site_passport)
        eng = site_passport["engineering"]
        self.assertEqual(len(eng["whatif"]["hydrograph"]["months"]), 12)
        self.assertIn(eng["cutaway_params"]["turbine_class"], VALID_TURBINE_CLASSES)
        self.assertTrue(eng["whatif"]["economics"]["is_prefeasibility_estimate"])

        st_plant, plant_passport = self._get_json("/api/plants/KZ_39")
        self.assertEqual(st_plant, 200)
        self.assertIn("engineering", plant_passport)
        self.assertEqual(plant_passport["engineering"]["cutaway_params"]["turbine_class"], "Pelton")

    def test_hq_context_and_whatif_endpoints(self) -> None:
        st, hq = self._get_json("/api/engineering/hq-context?profile=max_sustainable_energy")
        self.assertEqual(st, 200)
        self.assertEqual(len(hq["envelopes"]), 4)
        self.assertGreater(len(hq["candidate_sites"]), 0)
        self.assertGreater(len(hq["existing_plants"]), 0)

        site_id = hq["candidate_sites"][0]["site_id"]
        st_ok, wf = self._get_json(
            f"/api/engineering/whatif?site_id={site_id}&scenario=drought_30"
            "&tariff_usd_mwh=80&capex_per_kw=2200&wacc_pct=8.5"
        )
        self.assertEqual(st_ok, 200)
        self.assertEqual(wf["scenario"], "drought_30")
        self.assertEqual(wf["inputs"]["tariff_usd_mwh"], 80.0)
        self.assertTrue(wf["economics"]["is_prefeasibility_estimate"])

        st_bad, _ = self._get_json(f"/api/engineering/whatif?site_id={site_id}&scenario=flood_999")
        self.assertEqual(st_bad, 400)


if __name__ == "__main__":
    unittest.main()
