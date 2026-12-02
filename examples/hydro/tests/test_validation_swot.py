"""Offline unit and HTTP contract tests for #88: 68-plant Validation Lab & NASA SWOT audit."""

from __future__ import annotations

import json
import math
import sqlite3
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

from examples.hydro.pipeline.build import (
    DEFAULT_FIXTURE_PATH,
    ExistingPlant,
    build_catalog_from_fixture,
)
from examples.hydro.pipeline.optimizer import RiverSegment
from examples.hydro.pipeline.swot import (
    KAZAKHSTAN_SWOT_REACHES,
    parse_hydrocron_geojson,
    refresh_swot_reach_live,
    run_swot_audit,
)
from examples.hydro.pipeline.validation import (
    classify_plant_typology,
    compute_metric_stats,
    run_validation_benchmark,
)
from examples.hydro.portal.loader import (
    POSTGIS_SCHEMA_SQL,
    extract_loader_payloads,
)
from examples.hydro.portal.repository import SqliteHydroRepository
from examples.hydro.portal.server import create_stdlib_server


def _seg(
    seg_id: int,
    backbone_id: int,
    seq: int,
    lon: float,
    lat: float,
    elev_up: float,
    elev_down: float,
    q_avg: float,
    q_design: float,
    eco_flow: float,
    p_tech_eco_kwh: float,
    slope: float = 0.04,
) -> RiverSegment:
    return RiverSegment(
        segment_id=seg_id,
        backbone_id=backbone_id,
        backbone_seq=seq,
        reach_id=backbone_id * 10,
        reach_seq=seq,
        stream_order=3,
        segment_length_m=1000.0,
        elevation_up_m=elev_up,
        elevation_down_m=elev_down,
        head_segment_m=max(0.0, elev_up - elev_down),
        avg_slope_reach=slope,
        q_avg_m3s=q_avg,
        q_min_m3s=q_avg * 0.4,
        q_max_m3s=q_avg * 2.2,
        svi=1.8,
        q_design_m3s=q_design,
        eco_flow_m3s=eco_flow,
        spillrate_q30=0.4,
        p_theoretical_kwh=p_tech_eco_kwh * 1.4,
        p_technical_kwh=p_tech_eco_kwh * 1.15,
        p_technical_eco_flow_kwh=p_tech_eco_kwh,
        lake_presence=0,
        glacier_presence=0,
        hp_zone=0,
        landslide_susceptibility_class=2,
        peak_ground_acceleration_class=0,
        ecological_sensitivity_class=0,
        dist2road_km=2.0,
        dist2population_km=5.0,
        exploitability=1,
        geomorphological_sustainability=1,
        ecological_sustainability=1,
        start_lon=lon,
        start_lat=lat,
        end_lon=lon + 0.006,
        end_lat=lat + 0.004,
        mid_lon=lon + 0.003,
        mid_lat=lat + 0.002,
        geom_wkt=f"LINESTRING({lon:.6f} {lat:.6f}, {lon + 0.006:.6f} {lat + 0.004:.6f})",
    )


def _plant(
    feature_id: str,
    name: str,
    lat: float | None,
    lon: float | None,
    cap_mw: float | None,
    gen_gwh: float | None,
    head_m: float | None,
    dam_height_m: float | None = None,
    reservoir_mcm: float | None = None,
    classification_storage: int | None = None,
    classification_powerhouse: int | None = None,
    river_name: str = "Test River",
    basin_name: str = "Ili",
) -> ExistingPlant:
    return ExistingPlant(
        feature_id=feature_id,
        name=name,
        alt_name=None,
        river_name=river_name,
        basin_name=basin_name,
        reservoir_name=None,
        cascade_name=None,
        country_1="Kazakhstan",
        country_2=None,
        operational_status=1,
        operator="Test Operator",
        latitude=lat,
        longitude=lon,
        location_quality=1,
        year_of_commissioning=2010,
        design_capacity_mw=cap_mw,
        planned_increase_mw=None,
        annual_generation_gwh=gen_gwh,
        dam_height_m=dam_height_m,
        hydraulic_head_m=head_m,
        reservoir_capacity_mcm=reservoir_mcm,
        classification_capacity=2,
        classification_storage=classification_storage,
        classification_powerhouse=classification_powerhouse,
        classification_head=2,
        classification_purpose=1,
        online_link=None,
        additional_info=None,
    )


class TestValidationMetricsEngine(unittest.TestCase):
    def test_compute_metric_stats_known_worked_example(self) -> None:
        # Independent worked example:
        # actuals = [10, 20, 30], preds = [12, 18, 36]
        # errors = [+2, -2, +6] -> abs = [2, 2, 6]
        # MAE = 10/3 = 3.3333, Bias = +6/3 = +2.0
        # MAPE = (20% + 10% + 20%) / 3 = 16.6667%
        # mean(actual) = 20, SS_tot = 100 + 0 + 100 = 200, SS_res = 4 + 4 + 36 = 44
        # R2 = 1 - 44/200 = 0.78
        stats = compute_metric_stats([(10.0, 12.0), (20.0, 18.0), (30.0, 36.0)])
        self.assertEqual(stats["n_evaluated"], 3)
        self.assertAlmostEqual(stats["mae"], 10.0 / 3.0, places=3)
        self.assertAlmostEqual(stats["bias"], 2.0, places=3)
        self.assertAlmostEqual(stats["mape_pct"], 50.0 / 3.0, places=2)
        self.assertAlmostEqual(stats["r2"], 0.78, places=4)

        # Fewer than 2 points -> R2 is None (not NaN or ZeroDivisionError)
        single = compute_metric_stats([(15.0, 18.0)])
        self.assertEqual(single["n_evaluated"], 1)
        self.assertIsNone(single["r2"])
        self.assertAlmostEqual(single["mae"], 3.0, places=3)

        # Empty -> all metrics None
        empty = compute_metric_stats([])
        self.assertEqual(empty["n_evaluated"], 0)
        self.assertIsNone(empty["mae"])
        self.assertIsNone(empty["r2"])

    def test_sentinel_handling_and_typology_breakdown_without_imputation(self) -> None:
        segments = [
            _seg(1, 501, 1, 77.40, 43.05, 2600.0, 2500.0, 10.0, 13.0, 2.0, 4_000_000.0, slope=0.08),
            _seg(2, 501, 2, 77.406, 43.054, 2500.0, 2400.0, 10.5, 13.5, 2.1, 4_200_000.0, slope=0.08),
            _seg(3, 502, 1, 83.34, 49.65, 410.0, 404.0, 220.0, 280.0, 50.0, 10_000_000.0, slope=0.004),
            _seg(4, 502, 2, 83.346, 49.654, 404.0, 398.0, 225.0, 285.0, 52.0, 10_500_000.0, slope=0.004),
        ]
        plants = [
            # Mountain diversion plant with full data
            _plant(
                "KZ_M1", "Almaty Mountain HPP", 43.053, 77.404,
                cap_mw=15.0, gen_gwh=65.0, head_m=180.0,
                classification_storage=2, classification_powerhouse=2,
            ),
            # Large lowland reservoir plant with full data
            _plant(
                "KZ_L1", "Bukhtarma Lowland HPP", 49.652, 83.344,
                cap_mw=675.0, gen_gwh=2344.0, head_m=61.0,
                dam_height_m=90.0, reservoir_mcm=49620.0,
                classification_storage=1, classification_powerhouse=1,
                river_name="Irtysh", basin_name="Irtysh",
            ),
            # Plant with -9999 sentinels (passed raw to verify explicit sentinel cleaning)
            _plant(
                "KZ_S1", "Sentinel Missing Plant", -9999.0, -9999.0,
                cap_mw=4.2, gen_gwh=-9999.0, head_m=-9999.0,
                classification_storage=None, classification_powerhouse=None,
            ),
        ]

        report = run_validation_benchmark(segments=segments, plants=plants)
        comp = report["completeness"]
        self.assertEqual(comp["total_plants"], 3)
        self.assertEqual(comp["with_coordinates"], 2)
        self.assertEqual(comp["valid_capacity"], 3)
        self.assertEqual(comp["valid_generation"], 2)
        self.assertEqual(comp["valid_head"], 2)

        by_id = {r["feature_id"]: r for r in report["residuals"]}
        self.assertEqual(by_id["KZ_M1"]["typology"], "mountain_diversion")
        self.assertEqual(by_id["KZ_L1"]["typology"], "lowland_reservoir_ror")
        self.assertTrue(by_id["KZ_M1"]["matched"])
        self.assertTrue(by_id["KZ_L1"]["matched"])

        # Sentinel plant must NEVER have fabricated coordinates, generation, or head
        self.assertFalse(by_id["KZ_S1"]["matched"])
        self.assertEqual(by_id["KZ_S1"]["match_status"], "missing_coordinates")
        self.assertEqual(by_id["KZ_S1"]["actual_capacity_mw"], 4.2)
        self.assertIsNone(by_id["KZ_S1"]["actual_generation_gwh"])
        self.assertIsNone(by_id["KZ_S1"]["actual_head_m"])
        self.assertIsNone(by_id["KZ_S1"]["pred_capacity_mw"])

        # Summary must break down overall + both typologies
        self.assertIn("overall", report["summary"])
        self.assertIn("mountain_diversion", report["summary"])
        self.assertIn("lowland_reservoir_ror", report["summary"])
        self.assertEqual(report["summary"]["overall"]["capacity_mw"]["n_evaluated"], 2)
        self.assertEqual(report["summary"]["overall"]["annual_generation_gwh"]["n_evaluated"], 2)
        self.assertEqual(report["summary"]["overall"]["hydraulic_head_m"]["n_evaluated"], 2)
        self.assertFalse(math.isnan(report["summary"]["overall"]["capacity_mw"]["mae"]))


class TestSwotAuditAndBlindZones(unittest.TestCase):
    def test_parse_hydrocron_geojson_filters_fill_values(self) -> None:
        payload = {
            "status": "200 OK",
            "results": {
                "geojson": {
                    "type": "FeatureCollection",
                    "features": [
                        {
                            "type": "Feature",
                            "geometry": {
                                "type": "LineString",
                                "coordinates": [[82.58, 49.94], [82.52, 49.98]],
                            },
                            "properties": {
                                "reach_id": "31297500051",
                                "time_str": "2024-06-15T10:00:00Z",
                                "wse": "257.4",
                                "width": "380.2",
                                "slope": "0.00042",
                            },
                        },
                        {
                            "type": "Feature",
                            "geometry": {
                                "type": "LineString",
                                "coordinates": [[82.58, 49.94], [82.52, 49.98]],
                            },
                            "properties": {
                                "reach_id": "31297500051",
                                "time_str": "2024-07-05T10:00:00Z",
                                "wse": "-999999999999.0",
                                "width": "-999999999999.0",
                                "slope": "-999999999999.0",
                            },
                        },
                        {
                            "type": "Feature",
                            "geometry": {
                                "type": "LineString",
                                "coordinates": [[82.58, 49.94], [82.52, 49.98]],
                            },
                            "properties": {
                                "reach_id": "31297500051",
                                "time_str": "2024-07-26T10:00:00Z",
                                "wse": "258.0",
                                "width": "410.0",
                                "slope": "0.00044",
                            },
                        },
                    ],
                }
            },
        }
        parsed = parse_hydrocron_geojson("31297500051", payload)
        self.assertEqual(parsed["pass_count"], 3)
        self.assertEqual(parsed["valid_pass_count"], 2)
        self.assertAlmostEqual(parsed["mean_wse_m"], 257.7, places=2)
        self.assertAlmostEqual(parsed["mean_width_m"], 395.1, places=1)
        self.assertEqual(parsed["first_obs_utc"], "2024-06-15T10:00:00Z")
        self.assertEqual(parsed["last_obs_utc"], "2024-07-26T10:00:00Z")
        self.assertEqual(len(parsed["observations"]), 2)
        self.assertTrue(parsed["geom_wkt"].startswith("LINESTRING("))

    def test_swot_audit_classifies_wide_lowland_vs_mountain_blind_zones(self) -> None:
        self.assertGreaterEqual(len(KAZAKHSTAN_SWOT_REACHES), 8)
        segments = [
            _seg(1, 501, 1, 77.40, 43.05, 2600.0, 2540.0, 9.5, 12.0, 2.0, 3_500_000.0, slope=0.06),
            _seg(2, 502, 1, 83.30, 49.66, 410.0, 405.0, 240.0, 300.0, 50.0, 9_000_000.0, slope=0.003),
        ]
        plants = [
            _plant("KZ_M1", "Tian Shan Gorge HPP", 43.05, 77.40, 20.0, 80.0, 250.0),
            _plant(
                "KZ_L1", "Bukhtarma Irtysh HPP", 49.658, 83.347, 675.0, 2344.0, 61.0,
                river_name="Irtysh", basin_name="Irtysh",
            ),
            _plant("KZ_MISS", "No Coord HPP", None, None, 4.0, None, None),
        ]
        audit = run_swot_audit(
            segments=segments,
            sites=[],
            plants=plants,
            online=False,
        )
        self.assertGreaterEqual(len(audit["reaches"]), 8)
        self.assertGreater(len(audit["blind_zones"]), 0)
        for bz in audit["blind_zones"]:
            self.assertTrue(bz["geom_wkt"].startswith("POLYGON(("))

        plant_audit = {a["entity_id"]: a for a in audit["site_audits"] if a["entity_kind"] == "existing_plant"}
        self.assertTrue(plant_audit["KZ_M1"]["blind_zone"])
        self.assertEqual(plant_audit["KZ_M1"]["blind_zone_reason"], "narrow_mountain_channel")
        self.assertFalse(plant_audit["KZ_L1"]["blind_zone"])
        self.assertIsNotNone(plant_audit["KZ_L1"]["reach_id"])
        self.assertTrue(plant_audit["KZ_MISS"]["blind_zone"])
        self.assertEqual(plant_audit["KZ_MISS"]["blind_zone_reason"], "missing_coordinates")

    def test_live_refresh_degrades_gracefully_when_offline(self) -> None:
        def _failing_fetcher(url: str, timeout: float = 15.0) -> bytes:
            raise OSError("Network unreachable (offline test)")

        res = refresh_swot_reach_live("31297500051", fetcher=_failing_fetcher)
        self.assertFalse(res["ok"])
        self.assertEqual(res["status"], "offline_unavailable")
        self.assertIn("offline", res["message"].lower())


class TestCatalogAndLoaderPersistence(unittest.TestCase):
    def test_fixture_build_persists_validation_and_swot_layers_and_loader_schema(self) -> None:
        ddl = POSTGIS_SCHEMA_SQL.lower()
        for table in (
            "validation_summary",
            "validation_residuals",
            "swot_reaches",
            "swot_observations",
            "swot_blind_zones",
            "swot_site_audit",
        ):
            self.assertIn(f"create table if not exists {table}", ddl)
        self.assertIn("idx_swot_reaches_geom", ddl)
        self.assertIn("idx_swot_blind_zones_geom", ddl)

        with tempfile.TemporaryDirectory() as tmpdir:
            catalog_path = Path(tmpdir) / "catalog.sqlite"
            summary = build_catalog_from_fixture(DEFAULT_FIXTURE_PATH, catalog_path)
            self.assertIn("validation", summary)
            self.assertIn("swot", summary)

            conn = sqlite3.connect(catalog_path)
            val_rows = conn.execute("SELECT COUNT(*) FROM validation_residuals").fetchone()[0]
            swot_reaches = conn.execute("SELECT COUNT(*) FROM swot_reaches").fetchone()[0]
            swot_obs = conn.execute("SELECT COUNT(*) FROM swot_observations").fetchone()[0]
            swot_bz = conn.execute("SELECT COUNT(*) FROM swot_blind_zones").fetchone()[0]
            conn.close()

            self.assertEqual(val_rows, 3)
            self.assertGreaterEqual(swot_reaches, 8)
            self.assertGreater(swot_obs, 0)
            self.assertGreater(swot_bz, 0)

            payloads = extract_loader_payloads(catalog_path)
            self.assertEqual(len(payloads["validation_residuals"]), 3)
            self.assertGreaterEqual(len(payloads["swot_reaches"]), 8)
            self.assertGreater(len(payloads["swot_blind_zones"]), 0)


class TestValidationAndSwotHttpApi(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmpdir = tempfile.TemporaryDirectory()
        cls.catalog_path = Path(cls._tmpdir.name) / "catalog.sqlite"
        build_catalog_from_fixture(DEFAULT_FIXTURE_PATH, cls.catalog_path)
        repo = SqliteHydroRepository(cls.catalog_path)
        cls.server = create_stdlib_server("127.0.0.1", 0, repo=repo, martin_url=None)
        cls.base_url = f"http://127.0.0.1:{cls.server.server_port}"
        cls._thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls._thread.start()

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

    def _post_json(self, path: str) -> tuple[int, dict]:
        req = urllib.request.Request(f"{self.base_url}{path}", data=b"{}", method="POST")
        req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))

    def test_validation_endpoint_and_enriched_passports(self) -> None:
        status, val = self._get_json("/api/validation")
        self.assertEqual(status, 200)
        self.assertEqual(val["completeness"]["total_plants"], 3)
        self.assertIn("overall", val["summary"])
        self.assertIn("mountain_diversion", val["summary"])
        self.assertIn("lowland_reservoir_ror", val["summary"])
        self.assertEqual(len(val["residuals"]), 3)

        # Plant passport must include validation and swot
        p_status, plant = self._get_json("/api/plants/KZ_18")
        self.assertEqual(p_status, 200)
        self.assertIsNotNone(plant["validation"])
        self.assertEqual(plant["validation"]["feature_id"], "KZ_18")
        self.assertIsNotNone(plant["swot"])
        self.assertFalse(plant["swot"]["blind_zone"])
        self.assertIsNotNone(plant["swot"]["reach_id"])

        # Mountain site passport must carry explicit SWOT Blind Zone indicator
        _, sites_resp = self._get_json("/api/sites?profile=max_sustainable_energy&limit=10")
        mountain_site = next(s for s in sites_resp["sites"] if s["backbone_id"] == 501)
        s_status, passport = self._get_json(f"/api/sites/{mountain_site['site_id']}")
        self.assertEqual(s_status, 200)
        self.assertIsNotNone(passport["swot"])
        self.assertTrue(passport["swot"]["blind_zone"])
        self.assertEqual(passport["swot"]["blind_zone_reason"], "narrow_mountain_channel")

    def test_swot_endpoints_geojson_layers_and_offline_refresh_degradation(self) -> None:
        status, reaches_resp = self._get_json("/api/swot/reaches")
        self.assertEqual(status, 200)
        self.assertGreaterEqual(len(reaches_resp["reaches"]), 8)
        self.assertGreater(len(reaches_resp["blind_zones"]), 0)
        first_id = reaches_resp["reaches"][0]["reach_id"]

        d_status, detail = self._get_json(f"/api/swot/reaches/{first_id}")
        self.assertEqual(d_status, 200)
        self.assertEqual(detail["reach"]["reach_id"], first_id)
        self.assertGreater(len(detail["observations"]), 0)

        # GeoJSON fallback layers for map rendering
        for layer in ("swot_reaches", "swot_blind_zones"):
            g_status, gj = self._get_json(f"/api/geojson/{layer}")
            self.assertEqual(g_status, 200)
            self.assertEqual(gj["type"], "FeatureCollection")
            self.assertGreater(len(gj["features"]), 0)

        # Offline refresh must degrade gracefully with structured JSON and cached data
        with mock.patch(
            "examples.hydro.pipeline.swot._default_url_fetcher",
            side_effect=OSError("Offline CI environment"),
        ):
            r_status, r_body = self._post_json(f"/api/swot/reaches/{first_id}/refresh")
        self.assertEqual(r_status, 200)
        self.assertFalse(r_body["refreshed"])
        self.assertEqual(r_body["status"], "offline_unavailable")
        self.assertIn("offline", r_body["message"].lower())
        self.assertEqual(r_body["reach"]["reach_id"], first_id)
        self.assertGreater(len(r_body["observations"]), 0)


if __name__ == "__main__":
    unittest.main()
