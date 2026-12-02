"""Offline unit tests for Kazakhstan basin classification and PostGIS loader contracts."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from examples.hydro.pipeline.build import DEFAULT_FIXTURE_PATH, build_catalog_from_fixture
from examples.hydro.portal.basins import (
    BASIN_CODES,
    classify_basin,
)
from examples.hydro.portal.loader import (
    POSTGIS_SCHEMA_SQL,
    build_head_curtain_polygon_wkt,
    extract_loader_payloads,
)


class TestBasinClassification(unittest.TestCase):
    def test_classifies_known_hpca_basin_names(self) -> None:
        self.assertEqual(classify_basin(78.89, 43.22, "Illi"), "ili_balkhash")
        self.assertEqual(classify_basin(78.89, 43.22, "Ili"), "ili_balkhash")
        self.assertEqual(classify_basin(83.35, 49.66, "Irtysh"), "irtysh")
        self.assertEqual(classify_basin(68.25, 41.25, "Syr Darya"), "syr_darya")
        self.assertEqual(classify_basin(73.50, 43.10, "Chu"), "chu_talas")
        self.assertEqual(classify_basin(71.40, 51.15, "Ishym"), "ishim_nura")
        self.assertEqual(classify_basin(73.10, 49.80, "Nura-Sarysu"), "ishim_nura")

    def test_classifies_by_coordinates_when_name_missing(self) -> None:
        self.assertEqual(classify_basin(77.40, 43.05), "ili_balkhash")
        self.assertEqual(classify_basin(83.10, 49.80), "irtysh")
        self.assertEqual(classify_basin(68.50, 42.10), "syr_darya")
        self.assertEqual(classify_basin(72.80, 43.20), "chu_talas")
        self.assertEqual(classify_basin(71.40, 51.10), "ishim_nura")
        self.assertEqual(classify_basin(51.37, 51.23), "ural_tobol")
        for code in BASIN_CODES:
            self.assertIsInstance(code, str)
            self.assertTrue(len(code) > 0)


class TestPostgisLoaderContract(unittest.TestCase):
    def test_schema_defines_spatial_tables_gist_indexes_and_twin_links(self) -> None:
        ddl = POSTGIS_SCHEMA_SQL.lower()
        for table in (
            "river_segments",
            "existing_plants",
            "candidate_sites",
            "candidate_site_curtains",
            "candidate_site_segments",
            "profile_summaries",
            "catalog_metadata",
        ):
            self.assertIn(f"create table if not exists {table}", ddl)
        self.assertIn("using gist (geom)", ddl)
        self.assertIn("geometry(geometry, 4326)", ddl)
        self.assertIn("geometry(point, 4326)", ddl)
        self.assertIn("geometry(linestring, 4326)", ddl)
        self.assertIn("geometry(polygon, 4326)", ddl)
        # Extension hook for #90 Twin links
        self.assertIn("thing_id text", ddl)

    def test_head_curtain_polygon_wkt_is_valid_closed_ring(self) -> None:
        wkt = build_head_curtain_polygon_wkt(77.40, 43.05, 77.42, 43.06, power_mw=25.0)
        self.assertTrue(wkt.startswith("POLYGON(("))
        self.assertTrue(wkt.endswith("))"))
        ring = wkt[len("POLYGON((") : -2].split(",")
        self.assertEqual(len(ring), 5)
        self.assertEqual(ring[0].strip(), ring[-1].strip())

        # Zero-length fallback still produces a valid closed polygon
        deg_wkt = build_head_curtain_polygon_wkt(77.40, 43.05, 77.40, 43.05, power_mw=1.0)
        self.assertTrue(deg_wkt.startswith("POLYGON(("))
        deg_ring = deg_wkt[len("POLYGON((") : -2].split(",")
        self.assertEqual(len(deg_ring), 5)
        self.assertEqual(deg_ring[0].strip(), deg_ring[-1].strip())

    def test_extract_loader_payloads_from_offline_fixture(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            catalog_path = Path(tmpdir) / "catalog.sqlite"
            build_catalog_from_fixture(DEFAULT_FIXTURE_PATH, catalog_path)
            payloads = extract_loader_payloads(catalog_path)
            self.assertEqual(len(payloads["river_segments"]), 21)
            self.assertEqual(len(payloads["existing_plants"]), 3)
            self.assertGreater(len(payloads["candidate_sites"]), 0)
            self.assertEqual(
                len(payloads["candidate_site_curtains"]),
                len(payloads["candidate_sites"]),
            )
            self.assertEqual(len(payloads["profile_summaries"]), 3)
            # Plant with -9999 coordinates has geom_wkt = None (handled honestly)
            plants_by_id = {p["feature_id"]: p for p in payloads["existing_plants"]}
            self.assertIsNotNone(plants_by_id["KZ_39"]["geom_wkt"])
            self.assertIsNone(plants_by_id["KZ_11"]["geom_wkt"])


if __name__ == "__main__":
    unittest.main()
