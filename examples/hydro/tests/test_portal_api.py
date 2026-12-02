"""Offline HTTP API contract tests for the OpenEgiz Hydro Portal (zero network, zero Docker)."""

from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from examples.hydro.pipeline.build import DEFAULT_FIXTURE_PATH, build_catalog_from_fixture
from examples.hydro.portal.repository import SqliteHydroRepository
from examples.hydro.portal.server import create_stdlib_server


class _FakeMartinHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/catalog":
            payload = json.dumps({"tiles": {"river_segments": {}, "candidate_sites": {}}}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        if self.path == "/river_segments/6/45/23":
            # Minimal non-empty synthetic MVT tile bytes
            payload = b"\x1a\x02\x08\x01"
            self.send_response(200)
            self.send_header("Content-Type", "application/x-protobuf")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        self.send_response(404)
        self.end_headers()

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return


class TestHydroPortalHttpContract(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmpdir = tempfile.TemporaryDirectory()
        cls.catalog_path = Path(cls._tmpdir.name) / "catalog.sqlite"
        build_catalog_from_fixture(DEFAULT_FIXTURE_PATH, cls.catalog_path)

        cls.martin_server = HTTPServer(("127.0.0.1", 0), _FakeMartinHandler)
        cls.martin_port = cls.martin_server.server_address[1]
        cls.martin_thread = threading.Thread(target=cls.martin_server.serve_forever, daemon=True)
        cls.martin_thread.start()

        cls.repo = SqliteHydroRepository(cls.catalog_path)
        cls.portal_server = create_stdlib_server(
            host="127.0.0.1",
            port=0,
            repo=cls.repo,
            martin_url=f"http://127.0.0.1:{cls.martin_port}",
        )
        cls.portal_port = cls.portal_server.server_address[1]
        cls.portal_thread = threading.Thread(target=cls.portal_server.serve_forever, daemon=True)
        cls.portal_thread.start()
        cls.base_url = f"http://127.0.0.1:{cls.portal_port}"

    @classmethod
    def tearDownClass(cls) -> None:
        cls.portal_server.shutdown()
        cls.portal_server.server_close()
        cls.martin_server.shutdown()
        cls.martin_server.server_close()
        cls._tmpdir.cleanup()

    def _get_json(self, path: str) -> tuple[int, dict]:
        try:
            with urllib.request.urlopen(f"{self.base_url}{path}", timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))

    def test_health_and_summary_endpoints(self) -> None:
        status, health = self._get_json("/health")
        self.assertEqual(status, 200)
        self.assertEqual(health["status"], "ok")
        self.assertEqual(health["backend"], "sqlite")
        self.assertEqual(health["tiles_mode"], "martin")

        status, summary = self._get_json("/api/summary")
        self.assertEqual(status, 200)
        self.assertEqual(summary["counts"]["river_segments"], 21)
        self.assertEqual(summary["counts"]["existing_plants"], 3)
        self.assertEqual(len(summary["profiles"]), 3)
        self.assertIn("basins", summary)
        self.assertGreater(len(summary["basins"]), 0)

    def test_filtered_sites_and_passport_endpoints(self) -> None:
        status, all_sites = self._get_json("/api/sites?profile=max_sustainable_energy")
        self.assertEqual(status, 200)
        self.assertGreater(all_sites["total_matching"], 0)
        first_site = all_sites["sites"][0]

        # Basin filter narrows results
        status, irtysh = self._get_json("/api/sites?profile=max_sustainable_energy&basin=irtysh")
        self.assertEqual(status, 200)
        for s in irtysh["sites"]:
            self.assertEqual(s["basin_code"], "irtysh")

        # Strict sustainability + numeric filters
        status, strict = self._get_json(
            "/api/sites?profile=max_sustainable_energy&strict_only=true&min_head_m=10"
        )
        self.assertEqual(status, 200)
        for s in strict["sites"]:
            self.assertTrue(s["strict_boku_eligible"])
            self.assertGreaterEqual(s["net_head_m"], 10.0)

        # Invalid profile returns 400
        status, err = self._get_json("/api/sites?profile=nonexistent_profile")
        self.assertEqual(status, 400)
        self.assertIn("error", err)

        # SWOT visibility filter (all / observed / blind_zone)
        status, swot_all = self._get_json(
            "/api/sites?profile=max_sustainable_energy&swot_visibility=all"
        )
        self.assertEqual(status, 200)
        self.assertEqual(swot_all["total_matching"], all_sites["total_matching"])

        status, swot_obs = self._get_json(
            "/api/sites?profile=max_sustainable_energy&swot_visibility=observed"
        )
        self.assertEqual(status, 200)
        self.assertGreater(swot_obs["total_matching"], 0)
        for s in swot_obs["sites"]:
            self.assertFalse(s["swot_blind_zone"])

        status, swot_bz = self._get_json(
            "/api/sites?profile=max_sustainable_energy&swot_visibility=blind_zone"
        )
        self.assertEqual(status, 200)
        self.assertGreater(swot_bz["total_matching"], 0)
        for s in swot_bz["sites"]:
            self.assertTrue(s["swot_blind_zone"])

        self.assertEqual(
            swot_obs["total_matching"] + swot_bz["total_matching"],
            all_sites["total_matching"],
        )

        status, swot_err = self._get_json(
            "/api/sites?profile=max_sustainable_energy&swot_visibility=invalid_mode"
        )
        self.assertEqual(status, 400)
        self.assertIn("error", swot_err)

        # Site passport returns full engineering & pre-feasibility attributes
        status, passport = self._get_json(f"/api/sites/{first_site['site_id']}")
        self.assertEqual(status, 200)
        self.assertEqual(passport["kind"], "candidate_site")
        self.assertEqual(passport["site_id"], first_site["site_id"])
        self.assertIn("gross_head_m", passport)
        self.assertIn("net_head_m", passport)
        self.assertIn("eco_flow_m3s", passport)
        self.assertIn("turbine_class", passport)
        self.assertIn("lcoe_usd_mwh", passport)
        self.assertTrue(passport["is_prefeasibility_estimate"])
        self.assertIsInstance(passport["segment_ids"], list)
        self.assertGreater(len(passport["segment_ids"]), 0)

        status, _ = self._get_json("/api/sites/does_not_exist")
        self.assertEqual(status, 404)

    def test_existing_plants_list_and_passport(self) -> None:
        status, plants = self._get_json("/api/plants")
        self.assertEqual(status, 200)
        self.assertEqual(plants["total"], 3)

        status, passport = self._get_json("/api/plants/KZ_39")
        self.assertEqual(status, 200)
        self.assertEqual(passport["kind"], "existing_plant")
        self.assertEqual(passport["name"], "Moinakskaya")
        self.assertEqual(passport["basin_code"], "ili_balkhash")

        # Missing fields stay null (never -9999)
        status, missing = self._get_json("/api/plants/KZ_11")
        self.assertEqual(status, 200)
        self.assertIsNone(missing["latitude"])
        self.assertIsNone(missing["longitude"])

        status, _ = self._get_json("/api/plants/KZ_UNKNOWN")
        self.assertEqual(status, 404)

    def test_river_backbone_longitudinal_profile_and_exclusions(self) -> None:
        status, backbones = self._get_json("/api/backbones?profile=max_sustainable_energy")
        self.assertEqual(status, 200)
        self.assertGreater(len(backbones["backbones"]), 0)

        # Backbone 501 in the offline fixture has both cascade steps and an excluded segment
        status, profile = self._get_json(
            "/api/backbones/501/profile?profile=max_sustainable_energy"
        )
        self.assertEqual(status, 200)
        self.assertEqual(profile["backbone_id"], 501)
        self.assertEqual(len(profile["segments"]), 10)
        self.assertGreater(profile["total_length_km"], 0.0)
        self.assertGreater(len(profile["cascade_steps"]), 0)
        self.assertGreater(len(profile["excluded_ranges"]), 0)

        # Cumulative distance is monotonically increasing along the profile
        prev_end = -1.0
        for seg in profile["segments"]:
            self.assertGreaterEqual(seg["dist_start_km"], prev_end - 1e-6)
            self.assertGreater(seg["dist_end_km"], seg["dist_start_km"])
            prev_end = seg["dist_end_km"]

        # Cascade steps do not overlap in distance
        steps = sorted(profile["cascade_steps"], key=lambda s: s["dist_start_km"])
        for a, b in zip(steps, steps[1:]):
            self.assertLessEqual(a["dist_end_km"], b["dist_start_km"] + 1e-6)

        status, _ = self._get_json("/api/backbones/999999/profile")
        self.assertEqual(status, 404)

    def test_same_origin_martin_mvt_proxy_and_geojson_fallback(self) -> None:
        with urllib.request.urlopen(
            f"{self.base_url}/api/tiles/river_segments/6/45/23", timeout=5
        ) as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(resp.headers.get("Content-Type"), "application/x-protobuf")
            self.assertEqual(resp.read(), b"\x1a\x02\x08\x01")

        status, catalog = self._get_json("/api/tiles/catalog")
        self.assertEqual(status, 200)
        self.assertIn("tiles", catalog)

        # GeoJSON fallback works for standalone SQLite mode
        status, fc = self._get_json("/api/geojson/candidate_site_curtains?profile=max_sustainable_energy")
        self.assertEqual(status, 200)
        self.assertEqual(fc["type"], "FeatureCollection")
        self.assertGreater(len(fc["features"]), 0)
        self.assertEqual(fc["features"][0]["geometry"]["type"], "Polygon")

    def test_static_frontend_and_i18n_assets_served(self) -> None:
        for asset, expected_snippet in (
            ("/", b"OpenEgiz Hydro"),
            ("/styles.css", b"--water-prussian"),
            ("/js/app.js", b"window.HydroPortal"),
            ("/i18n/en.json", b"Optimization Profile"),
            ("/i18n/kz.json", "Оңтайландыру бейіні".encode("utf-8")),
        ):
            with urllib.request.urlopen(f"{self.base_url}{asset}", timeout=5) as resp:
                self.assertEqual(resp.status, 200, f"Expected 200 for {asset}")
                body = resp.read()
                self.assertIn(expected_snippet, body, f"Missing expected content in {asset}")


if __name__ == "__main__":
    unittest.main()
