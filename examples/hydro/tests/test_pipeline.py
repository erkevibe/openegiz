"""Offline unit and invariant test suite for the OpenEgiz Hydro data pipeline."""

from __future__ import annotations

import hashlib
import sqlite3
import struct
import tempfile
import unittest
from pathlib import Path

from examples.hydro.pipeline.build import (
    DEFAULT_FIXTURE_PATH,
    build_catalog_from_fixture,
    build_catalog_from_gpkg,
)
from examples.hydro.pipeline.economics import (
    KZ_RES_TARIFF_USD_MWH,
    PREFEASIBILITY_BASIS,
    compute_prefeasibility_economics,
)
from examples.hydro.pipeline.gpkg import (
    haversine_m,
    parse_gpkg_geometry,
)
from examples.hydro.pipeline.invariants import verify_catalog_invariants
from examples.hydro.pipeline.optimizer import (
    OPTIMIZATION_PROFILES,
    RiverSegment,
    optimize_backbone_cascades,
    split_contiguous_subchains,
)
from examples.hydro.pipeline.physics import (
    assign_turbine_class,
    compute_friction_loss_m,
    compute_risk_score,
    evaluate_hydraulics,
)
from examples.hydro.pipeline.sources import (
    ZENODO_SOURCES,
    verify_sha256,
)


def _make_gpkg_point(lon: float, lat: float, srs_id: int = 4326) -> bytes:
    header = b"GP" + bytes([0, 0x01]) + struct.pack("<i", srs_id)
    wkb = struct.pack("<BIdd", 1, 1, lon, lat)
    return header + wkb


def _make_gpkg_multilinestring(
    lines: list[list[tuple[float, float]]], srs_id: int = 4326
) -> bytes:
    header = b"GP" + bytes([0, 0x01]) + struct.pack("<i", srs_id)
    parts = [struct.pack("<BII", 1, 5, len(lines))]
    for line in lines:
        parts.append(struct.pack("<BII", 1, 2, len(line)))
        for lon, lat in line:
            parts.append(struct.pack("<dd", lon, lat))
    return header + b"".join(parts)


class TestGpkgAndSources(unittest.TestCase):
    def test_parse_gpkg_point_and_multilinestring(self) -> None:
        pt_blob = _make_gpkg_point(76.95, 43.22)
        pt = parse_gpkg_geometry(pt_blob)
        self.assertIsNotNone(pt)
        self.assertEqual(pt.geom_type, "Point")
        self.assertAlmostEqual(pt.start_lon, 76.95, places=6)
        self.assertAlmostEqual(pt.start_lat, 43.22, places=6)

        line_blob = _make_gpkg_multilinestring(
            [[(76.90, 43.10), (76.91, 43.11), (76.92, 43.12)]]
        )
        line = parse_gpkg_geometry(line_blob)
        self.assertIsNotNone(line)
        self.assertEqual(line.geom_type, "MultiLineString")
        self.assertAlmostEqual(line.start_lon, 76.90, places=6)
        self.assertAlmostEqual(line.start_lat, 43.10, places=6)
        self.assertAlmostEqual(line.end_lon, 76.92, places=6)
        self.assertAlmostEqual(line.end_lat, 43.12, places=6)
        self.assertIn("MULTILINESTRING", line.wkt)

    def test_haversine_distance_known_arc(self) -> None:
        # 1 degree of latitude is ~111.195 km
        dist = haversine_m(77.0, 43.0, 77.0, 44.0)
        self.assertAlmostEqual(dist, 111_195.0, delta=250.0)

    def test_zenodo_manifest_and_sha256_verification(self) -> None:
        self.assertIn("boku_hydro4u", ZENODO_SOURCES)
        self.assertIn("hp_ca", ZENODO_SOURCES)
        for src in ZENODO_SOURCES.values():
            self.assertEqual(len(src.sha256), 64)
            self.assertTrue(src.url.startswith("https://zenodo.org/api/records/"))

        with tempfile.TemporaryDirectory() as tmpdir:
            sample = Path(tmpdir) / "sample.bin"
            payload = b"openegiz-hydro-checksum-test"
            sample.write_bytes(payload)
            expected = hashlib.sha256(payload).hexdigest()
            self.assertTrue(verify_sha256(sample, expected))
            self.assertFalse(verify_sha256(sample, "0" * 64))


class TestPhysicsAndEconomics(unittest.TestCase):
    def test_friction_loss_and_environmental_flow_subtraction(self) -> None:
        loss = compute_friction_loss_m(gross_head_m=100.0, conveyance_length_m=3000.0)
        self.assertGreater(loss, 0.0)
        self.assertLess(loss, 100.0)

        hyd = evaluate_hydraulics(
            gross_head_m=100.0,
            conveyance_length_m=3000.0,
            q_design_m3s=12.0,
            eco_flow_m3s=2.0,
            q_avg_m3s=8.0,
            svi=1.5,
        )
        self.assertIsNotNone(hyd)
        self.assertAlmostEqual(hyd.q_turbine_m3s, 10.0, places=6)
        self.assertLess(hyd.net_head_m, hyd.gross_head_m)
        self.assertGreater(hyd.power_mw, 0.0)
        self.assertGreater(hyd.annual_energy_gwh, 0.0)
        self.assertGreaterEqual(hyd.capacity_factor, 0.20)
        self.assertLessEqual(hyd.capacity_factor, 0.85)

        # If eco_flow >= q_design, no usable turbine flow -> None
        blocked = evaluate_hydraulics(
            gross_head_m=100.0,
            conveyance_length_m=3000.0,
            q_design_m3s=2.0,
            eco_flow_m3s=2.5,
            q_avg_m3s=1.5,
            svi=1.2,
        )
        self.assertIsNone(blocked)

        # Flat steppe diversion where friction exceeds gross head -> None
        flat = evaluate_hydraulics(
            gross_head_m=2.0,
            conveyance_length_m=5000.0,
            q_design_m3s=50.0,
            eco_flow_m3s=10.0,
            q_avg_m3s=35.0,
            svi=1.1,
        )
        self.assertIsNone(flat)

    def test_turbine_class_envelopes(self) -> None:
        self.assertEqual(assign_turbine_class(net_head_m=320.0, q_turbine_m3s=4.0), "Pelton")
        self.assertEqual(assign_turbine_class(net_head_m=120.0, q_turbine_m3s=3.5), "Pelton")
        self.assertEqual(assign_turbine_class(net_head_m=80.0, q_turbine_m3s=4.0), "Turgo")
        self.assertEqual(assign_turbine_class(net_head_m=90.0, q_turbine_m3s=25.0), "Francis")
        self.assertEqual(assign_turbine_class(net_head_m=18.0, q_turbine_m3s=45.0), "Kaplan")

    def test_risk_score_bounds(self) -> None:
        low_score, low_cls = compute_risk_score(
            landslide_class=1,
            pga_class=0,
            ecological_class=0,
            dist2road_km=1.0,
            dist2population_km=2.0,
        )
        high_score, high_cls = compute_risk_score(
            landslide_class=6,
            pga_class=1,
            ecological_class=2,
            dist2road_km=45.0,
            dist2population_km=60.0,
        )
        self.assertGreaterEqual(low_score, 0.0)
        self.assertLessEqual(high_score, 100.0)
        self.assertLess(low_score, high_score)
        self.assertEqual(low_cls, "low")
        self.assertEqual(high_cls, "high")

    def test_prefeasibility_economics_and_km_sensitivity(self) -> None:
        near = compute_prefeasibility_economics(
            power_mw=15.0,
            net_head_m=140.0,
            annual_energy_gwh=65.0,
            conveyance_length_m=4000.0,
            q_turbine_m3s=12.8,
            dist2road_km=2.0,
            dist2population_km=5.0,
        )
        remote = compute_prefeasibility_economics(
            power_mw=15.0,
            net_head_m=140.0,
            annual_energy_gwh=65.0,
            conveyance_length_m=4000.0,
            q_turbine_m3s=12.8,
            dist2road_km=40.0,
            dist2population_km=50.0,
        )
        self.assertTrue(near.is_prefeasibility_estimate)
        self.assertEqual(near.economics_basis, PREFEASIBILITY_BASIS)
        self.assertEqual(near.tariff_usd_mwh, KZ_RES_TARIFF_USD_MWH)
        self.assertGreater(near.capex_usd, 0.0)
        self.assertGreater(near.opex_usd_yr, 0.0)
        self.assertGreater(near.lcoe_usd_mwh, 0.0)
        self.assertIsNotNone(near.simple_payback_yr)
        self.assertGreater(remote.capex_usd, near.capex_usd)
        self.assertGreater(remote.lcoe_usd_mwh, near.lcoe_usd_mwh)


def _make_segment(
    seg_id: int,
    backbone_id: int,
    seq: int,
    elev_up: float,
    elev_down: float,
    lon0: float,
    lat0: float,
    lon1: float,
    lat1: float,
    **overrides: object,
) -> RiverSegment:
    defaults: dict[str, object] = {
        "segment_id": seg_id,
        "backbone_id": backbone_id,
        "backbone_seq": seq,
        "reach_id": backbone_id * 10,
        "reach_seq": seq,
        "stream_order": 3,
        "segment_length_m": 1000.0,
        "elevation_up_m": elev_up,
        "elevation_down_m": elev_down,
        "head_segment_m": max(0.0, elev_up - elev_down),
        "avg_slope_reach": max(0.0, (elev_up - elev_down) / 1000.0),
        "q_avg_m3s": 14.0,
        "q_min_m3s": 5.0,
        "q_max_m3s": 32.0,
        "svi": 1.6,
        "q_design_m3s": 18.0,
        "eco_flow_m3s": 3.0,
        "spillrate_q30": 0.4,
        "p_theoretical_kwh": 5_000_000.0,
        "p_technical_kwh": 3_000_000.0,
        "p_technical_eco_flow_kwh": 2_400_000.0,
        "lake_presence": 0,
        "glacier_presence": 0,
        "hp_zone": 0,
        "landslide_susceptibility_class": 2,
        "peak_ground_acceleration_class": 0,
        "ecological_sensitivity_class": 0,
        "dist2road_km": 3.0,
        "dist2population_km": 8.0,
        "exploitability": 1,
        "geomorphological_sustainability": 1,
        "ecological_sustainability": 1,
        "start_lon": lon0,
        "start_lat": lat0,
        "end_lon": lon1,
        "end_lat": lat1,
        "mid_lon": (lon0 + lon1) * 0.5,
        "mid_lat": (lat0 + lat1) * 0.5,
        "geom_wkt": f"LINESTRING({lon0:.6f} {lat0:.6f}, {lon1:.6f} {lat1:.6f})",
    }
    defaults.update(overrides)
    return RiverSegment(**defaults)  # type: ignore[arg-type]


class TestCascadeOptimizer(unittest.TestCase):
    def test_subchain_splits_on_seq_elevation_and_spatial_gaps(self) -> None:
        # 1->2 contiguous; 2->4 seq gap; 4->5 elevation inversion (up > prev down); 5->6 spatial jump
        segs = [
            _make_segment(1, 100, 1, 2000, 1950, 77.00, 43.00, 77.01, 43.00),
            _make_segment(2, 100, 2, 1950, 1900, 77.01, 43.00, 77.02, 43.00),
            _make_segment(3, 100, 4, 1850, 1800, 77.02, 43.00, 77.03, 43.00),
            _make_segment(4, 100, 5, 1820, 1780, 77.03, 43.00, 77.04, 43.00),
            _make_segment(5, 100, 6, 1780, 1730, 77.20, 43.00, 77.21, 43.00),
        ]
        chains = split_contiguous_subchains(segs)
        self.assertEqual([len(c) for c in chains], [2, 1, 1, 1])

    def test_dp_guarantees_zero_overlap_and_strict_exclusions(self) -> None:
        # Build a 12-segment descending mountain river with an ecological no-go (class 3) at seq 6
        segs = []
        for idx in range(12):
            seq = idx + 1
            elev_up = 2400.0 - idx * 45.0
            elev_down = elev_up - 45.0
            lon0 = 77.0 + idx * 0.01
            lon1 = 77.0 + (idx + 1) * 0.01
            overrides: dict[str, object] = {}
            if seq == 6:
                overrides["ecological_sensitivity_class"] = 3
            if seq in (1, 2, 3):
                overrides["exploitability"] = 0
            segs.append(
                _make_segment(
                    seg_id=1000 + seq,
                    backbone_id=200,
                    seq=seq,
                    elev_up=elev_up,
                    elev_down=elev_down,
                    lon0=lon0,
                    lat0=43.1,
                    lon1=lon1,
                    lat1=43.1,
                    **overrides,
                )
            )

        for profile in OPTIMIZATION_PROFILES:
            sites = optimize_backbone_cascades(segs, profile=profile)
            self.assertGreater(len(sites), 0, f"Expected sites for {profile}")
            used_seqs: set[int] = set()
            for site in sites:
                site_seqs = set(range(site.start_seq, site.end_seq + 1))
                # Zero overlap
                self.assertEqual(len(used_seqs & site_seqs), 0)
                used_seqs |= site_seqs
                # Hard exclusion of seq 6 (ecological class 3)
                self.assertNotIn(6, site_seqs)
                # Strict BOKU sustainable excludes seq 1..3 (exploitability=0)
                if profile == "strict_boku_sustainable":
                    self.assertTrue(site_seqs.isdisjoint({1, 2, 3}))


class TestOfflineFixtureAndInvariants(unittest.TestCase):
    def test_offline_fixture_builds_clean_catalog_and_passes_invariants(self) -> None:
        self.assertTrue(DEFAULT_FIXTURE_PATH.is_file(), "Committed offline fixture must exist")
        with tempfile.TemporaryDirectory() as tmpdir:
            catalog_path = Path(tmpdir) / "fixture_catalog.sqlite"
            summary = build_catalog_from_fixture(DEFAULT_FIXTURE_PATH, catalog_path)
            self.assertTrue(catalog_path.is_file())
            self.assertGreater(summary["segment_count"], 20)
            self.assertGreater(summary["existing_plant_count"], 2)
            for profile in OPTIMIZATION_PROFILES:
                self.assertIn(profile, summary["profiles"])
                self.assertGreater(summary["profiles"][profile]["site_count"], 0)

            report = verify_catalog_invariants(catalog_path)
            self.assertEqual(report.violations, [], f"Invariant violations: {report.violations}")

            # Verify sentinel -9999 values in Existing Plants were normalized to NULL
            conn = sqlite3.connect(catalog_path)
            cur = conn.cursor()
            cur.execute(
                "SELECT COUNT(*) FROM existing_plants WHERE design_capacity_mw < -9000 "
                "OR annual_generation_gwh < -9000 OR hydraulic_head_m < -9000 "
                "OR latitude < -9000 OR longitude < -9000"
            )
            self.assertEqual(cur.fetchone()[0], 0)
            conn.close()

    def test_invariant_checker_catches_corrupted_catalog(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            catalog_path = Path(tmpdir) / "corrupted.sqlite"
            build_catalog_from_fixture(DEFAULT_FIXTURE_PATH, catalog_path)
            conn = sqlite3.connect(catalog_path)
            # Corrupt net_head_m >= gross_head_m and prefeasibility label
            conn.execute(
                "UPDATE candidate_sites SET net_head_m = gross_head_m + 5.0, "
                "is_prefeasibility_estimate = 0 WHERE rowid = 1"
            )
            conn.commit()
            conn.close()

            report = verify_catalog_invariants(catalog_path)
            self.assertGreaterEqual(len(report.violations), 2)

    def test_gpkg_loader_reads_mini_geopackages_end_to_end(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            boku_path = Path(tmpdir) / "boku.gpkg"
            hpca_path = Path(tmpdir) / "hpca.gpkg"
            out_path = Path(tmpdir) / "from_gpkg.sqlite"

            # Create minimal BOKU GPKG
            conn = sqlite3.connect(boku_path)
            conn.execute(
                """
                CREATE TABLE river_segments (
                    OBJECTID INTEGER PRIMARY KEY, Shape BLOB, segment_ID REAL, segment_SEQ REAL,
                    reach_ID INTEGER, reach_SEQ INTEGER, backbone_ID INTEGER, backbone_seq INTEGER,
                    country_code TEXT, country_name TEXT, stream_order REAL, segment_length_m REAL,
                    elevation_up_m REAL, elevation_down_m REAL, head_segment_m REAL, head_reach_m REAL,
                    avg_slope_reach REAL, q_avg_m3s REAL, q_min_m3s REAL, q_max_m3s REAL, SVI REAL,
                    q_design_m3s REAL, eco_flow_m3s REAL, spillrate_Q30 REAL,
                    p_theoretical_kwh REAL, p_technical_kwh REAL, p_technical_eco_flow_kwh REAL,
                    lake_presence INTEGER, glacier_presence INTEGER, HP_zone INTEGER,
                    landslide_susceptibility_class INTEGER, peak_ground_acceleration_class INTEGER,
                    ecological_sensitivity_class INTEGER, dist2road_km REAL, dist2population_km REAL,
                    exploitability INTEGER, geomorphological_sustainability INTEGER,
                    ecological_sustainability INTEGER
                )
                """
            )
            for idx in range(4):
                lon0 = 77.5 + idx * 0.01
                lon1 = 77.5 + (idx + 1) * 0.01
                blob = _make_gpkg_multilinestring([[(lon0, 43.2), (lon1, 43.2)]])
                elev_up = 2000.0 - idx * 40.0
                elev_down = elev_up - 40.0
                conn.execute(
                    """
                    INSERT INTO river_segments VALUES (
                        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                    )
                    """,
                    (
                        idx + 1, blob, float(500 + idx), float(idx + 1),
                        10, idx + 1, 77, idx + 1,
                        "KAZ", "Kazakhstan", 3.0, 1000.0,
                        elev_up, elev_down, 40.0, 160.0,
                        0.04, 15.0, 6.0, 35.0, 1.5,
                        20.0, 3.0, 0.4,
                        5e6, 3e6, 2.4e6,
                        0, 0, 0,
                        2, 0, 0, 2.5, 6.0,
                        1, 1, 1,
                    ),
                )
            # Non-KAZ row must be filtered out
            blob_kgz = _make_gpkg_multilinestring([[(75.0, 41.0), (75.01, 41.0)]])
            conn.execute(
                """
                INSERT INTO river_segments VALUES (
                    99, ?, 999.0, 1.0, 99, 1, 99, 1, 'KGZ', 'Kyrgyzstan', 2.0, 1000.0,
                    3000.0, 2950.0, 50.0, 50.0, 0.05, 5.0, 1.0, 12.0, 2.0,
                    6.0, 1.0, 0.4, 1e6, 5e5, 4e5, 0, 0, 0, 2, 0, 0, 5.0, 10.0, 1, 1, 1
                )
                """,
                (blob_kgz,),
            )
            conn.commit()
            conn.close()

            # Create minimal HP:CA GPKG
            conn2 = sqlite3.connect(hpca_path)
            conn2.execute(
                """
                CREATE TABLE HP_CA_v1 (
                    fid INTEGER PRIMARY KEY, geom BLOB, Feature_ID TEXT,
                    Hydropower_Plant_Name TEXT, Alt_Hydropower_Plant_Name TEXT,
                    River_Name TEXT, Basin_Name TEXT, Reservoir_Name TEXT, Cascade_Name TEXT,
                    Country_1 TEXT, Country_2 TEXT, Operational_Status INTEGER, Operator TEXT,
                    Latitude REAL, Longitude REAL, Location_Quality INTEGER,
                    Year_of_Commissioning INTEGER, Design_Capacity REAL, Planned_Increase REAL,
                    Annual_Generation REAL, Dam_Height REAL, Hydraulic_Head REAL,
                    Reservoir_Capacity REAL, Classification_by_Design_Capacity INTEGER,
                    Classification_by_Storage_Capability INTEGER,
                    Classification_by_Powerhouse_Location INTEGER,
                    Classification_by_Hydraulic_Head INTEGER,
                    Classification_by_Initial_Purpose INTEGER,
                    Online_Link TEXT, Additional_Information TEXT
                )
                """
            )
            conn2.execute(
                """
                INSERT INTO HP_CA_v1 VALUES (
                    1, ?, 'KZ_01', 'Test Mountain HPP', 'NA', 'Chilik', 'Ili', 'NA', 'NA',
                    'Kazakhstan', 'NA', 1, 'TestCo', 43.2, 77.5, 1, 2012, 300.0, -9999.0,
                    1027.0, 94.0, 520.0, -9999.0, 3, 2, 1, 3, 1, 'NA', 'NA'
                )
                """,
                (_make_gpkg_point(77.5, 43.2),),
            )
            conn2.commit()
            conn2.close()

            summary = build_catalog_from_gpkg(boku_path, hpca_path, out_path)
            self.assertEqual(summary["segment_count"], 4)
            self.assertEqual(summary["existing_plant_count"], 1)
            report = verify_catalog_invariants(out_path)
            self.assertEqual(report.violations, [])


if __name__ == "__main__":
    unittest.main()
