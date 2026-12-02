"""Idempotent PostGIS loader for the Kazakhstan Hydro SQLite catalog."""

from __future__ import annotations

import argparse
import json
import math
import os
import sqlite3
import sys
from pathlib import Path
from typing import Any

from examples.hydro.portal.basins import classify_basin

POSTGIS_SCHEMA_SQL = """
CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE IF NOT EXISTS catalog_metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_summaries (
    profile TEXT PRIMARY KEY,
    site_count INTEGER NOT NULL,
    cascade_backbone_count INTEGER NOT NULL,
    total_power_mw DOUBLE PRECISION NOT NULL,
    total_annual_energy_gwh DOUBLE PRECISION NOT NULL,
    total_annual_energy_twh DOUBLE PRECISION NOT NULL,
    weighted_lcoe_usd_mwh DOUBLE PRECISION NOT NULL,
    median_lcoe_usd_mwh DOUBLE PRECISION NOT NULL,
    mean_net_head_m DOUBLE PRECISION NOT NULL,
    pelton_count INTEGER NOT NULL,
    turgo_count INTEGER NOT NULL,
    francis_count INTEGER NOT NULL,
    kaplan_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS river_segments (
    segment_id INTEGER PRIMARY KEY,
    backbone_id INTEGER NOT NULL,
    backbone_seq INTEGER NOT NULL,
    reach_id INTEGER NOT NULL,
    reach_seq INTEGER NOT NULL,
    stream_order INTEGER NOT NULL,
    segment_length_m DOUBLE PRECISION NOT NULL,
    elevation_up_m DOUBLE PRECISION NOT NULL,
    elevation_down_m DOUBLE PRECISION NOT NULL,
    head_segment_m DOUBLE PRECISION NOT NULL,
    avg_slope_reach DOUBLE PRECISION NOT NULL,
    q_avg_m3s DOUBLE PRECISION NOT NULL,
    q_min_m3s DOUBLE PRECISION NOT NULL,
    q_max_m3s DOUBLE PRECISION NOT NULL,
    svi DOUBLE PRECISION NOT NULL,
    q_design_m3s DOUBLE PRECISION NOT NULL,
    eco_flow_m3s DOUBLE PRECISION NOT NULL,
    spillrate_q30 DOUBLE PRECISION NOT NULL,
    p_theoretical_kwh DOUBLE PRECISION NOT NULL,
    p_technical_kwh DOUBLE PRECISION NOT NULL,
    p_technical_eco_flow_kwh DOUBLE PRECISION NOT NULL,
    lake_presence INTEGER NOT NULL,
    glacier_presence INTEGER NOT NULL,
    hp_zone INTEGER NOT NULL,
    landslide_susceptibility_class INTEGER NOT NULL,
    peak_ground_acceleration_class INTEGER NOT NULL,
    ecological_sensitivity_class INTEGER NOT NULL,
    dist2road_km DOUBLE PRECISION NOT NULL,
    dist2population_km DOUBLE PRECISION NOT NULL,
    exploitability INTEGER NOT NULL,
    geomorphological_sustainability INTEGER NOT NULL,
    ecological_sustainability INTEGER NOT NULL,
    start_lon DOUBLE PRECISION NOT NULL,
    start_lat DOUBLE PRECISION NOT NULL,
    end_lon DOUBLE PRECISION NOT NULL,
    end_lat DOUBLE PRECISION NOT NULL,
    mid_lon DOUBLE PRECISION NOT NULL,
    mid_lat DOUBLE PRECISION NOT NULL,
    basin_code TEXT NOT NULL,
    is_excluded BOOLEAN NOT NULL,
    geom geometry(Geometry, 4326) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_river_segments_geom
    ON river_segments USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_river_segments_backbone
    ON river_segments (backbone_id, backbone_seq);
CREATE INDEX IF NOT EXISTS idx_river_segments_basin
    ON river_segments (basin_code);
CREATE INDEX IF NOT EXISTS idx_river_segments_order
    ON river_segments (stream_order, q_avg_m3s);

CREATE TABLE IF NOT EXISTS existing_plants (
    feature_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    alt_name TEXT,
    river_name TEXT,
    basin_name TEXT,
    basin_code TEXT NOT NULL,
    reservoir_name TEXT,
    cascade_name TEXT,
    country_1 TEXT NOT NULL,
    country_2 TEXT,
    operational_status INTEGER,
    operator TEXT,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    location_quality INTEGER,
    year_of_commissioning INTEGER,
    design_capacity_mw DOUBLE PRECISION,
    planned_increase_mw DOUBLE PRECISION,
    annual_generation_gwh DOUBLE PRECISION,
    dam_height_m DOUBLE PRECISION,
    hydraulic_head_m DOUBLE PRECISION,
    reservoir_capacity_mcm DOUBLE PRECISION,
    classification_capacity INTEGER,
    classification_storage INTEGER,
    classification_powerhouse INTEGER,
    classification_head INTEGER,
    classification_purpose INTEGER,
    online_link TEXT,
    additional_info TEXT,
    thing_id TEXT,
    geom geometry(Point, 4326)
);

CREATE INDEX IF NOT EXISTS idx_existing_plants_geom
    ON existing_plants USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_existing_plants_basin
    ON existing_plants (basin_code);

CREATE TABLE IF NOT EXISTS candidate_sites (
    site_id TEXT PRIMARY KEY,
    profile TEXT NOT NULL,
    backbone_id INTEGER NOT NULL,
    basin_code TEXT NOT NULL,
    subchain_index INTEGER NOT NULL,
    cascade_order INTEGER NOT NULL,
    start_seq INTEGER NOT NULL,
    end_seq INTEGER NOT NULL,
    segment_count INTEGER NOT NULL,
    intake_lon DOUBLE PRECISION NOT NULL,
    intake_lat DOUBLE PRECISION NOT NULL,
    powerhouse_lon DOUBLE PRECISION NOT NULL,
    powerhouse_lat DOUBLE PRECISION NOT NULL,
    elevation_intake_m DOUBLE PRECISION NOT NULL,
    elevation_powerhouse_m DOUBLE PRECISION NOT NULL,
    conveyance_length_m DOUBLE PRECISION NOT NULL,
    gross_head_m DOUBLE PRECISION NOT NULL,
    friction_loss_m DOUBLE PRECISION NOT NULL,
    net_head_m DOUBLE PRECISION NOT NULL,
    q_design_m3s DOUBLE PRECISION NOT NULL,
    eco_flow_m3s DOUBLE PRECISION NOT NULL,
    q_turbine_m3s DOUBLE PRECISION NOT NULL,
    q_avg_m3s DOUBLE PRECISION NOT NULL,
    q_min_m3s DOUBLE PRECISION NOT NULL,
    q_max_m3s DOUBLE PRECISION NOT NULL,
    svi DOUBLE PRECISION NOT NULL,
    power_mw DOUBLE PRECISION NOT NULL,
    capacity_factor DOUBLE PRECISION NOT NULL,
    annual_energy_gwh DOUBLE PRECISION NOT NULL,
    turbine_class TEXT NOT NULL,
    feasibility_risk_score DOUBLE PRECISION NOT NULL,
    risk_class TEXT NOT NULL,
    max_landslide_class INTEGER NOT NULL,
    max_pga_class INTEGER NOT NULL,
    max_ecological_class INTEGER NOT NULL,
    dist2road_km DOUBLE PRECISION NOT NULL,
    dist2population_km DOUBLE PRECISION NOT NULL,
    strict_boku_eligible INTEGER NOT NULL,
    capex_usd DOUBLE PRECISION NOT NULL,
    capex_per_kw DOUBLE PRECISION NOT NULL,
    opex_usd_yr DOUBLE PRECISION NOT NULL,
    wacc DOUBLE PRECISION NOT NULL,
    lifetime_yr INTEGER NOT NULL,
    lcoe_usd_mwh DOUBLE PRECISION NOT NULL,
    tariff_usd_mwh DOUBLE PRECISION NOT NULL,
    simple_payback_yr DOUBLE PRECISION,
    is_prefeasibility_estimate INTEGER NOT NULL,
    economics_basis TEXT NOT NULL,
    thing_id TEXT,
    geom geometry(LineString, 4326) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_candidate_sites_geom
    ON candidate_sites USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_candidate_sites_profile_backbone
    ON candidate_sites (profile, backbone_id, cascade_order);
CREATE INDEX IF NOT EXISTS idx_candidate_sites_profile_energy
    ON candidate_sites (profile, annual_energy_gwh DESC);
CREATE INDEX IF NOT EXISTS idx_candidate_sites_basin
    ON candidate_sites (profile, basin_code);

CREATE TABLE IF NOT EXISTS candidate_site_curtains (
    site_id TEXT PRIMARY KEY,
    profile TEXT NOT NULL,
    backbone_id INTEGER NOT NULL,
    basin_code TEXT NOT NULL,
    gross_head_m DOUBLE PRECISION NOT NULL,
    net_head_m DOUBLE PRECISION NOT NULL,
    power_mw DOUBLE PRECISION NOT NULL,
    annual_energy_gwh DOUBLE PRECISION NOT NULL,
    lcoe_usd_mwh DOUBLE PRECISION NOT NULL,
    risk_class TEXT NOT NULL,
    turbine_class TEXT NOT NULL,
    strict_boku_eligible INTEGER NOT NULL,
    geom geometry(Polygon, 4326) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_candidate_site_curtains_geom
    ON candidate_site_curtains USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_candidate_site_curtains_profile
    ON candidate_site_curtains (profile, basin_code);

CREATE TABLE IF NOT EXISTS candidate_site_segments (
    profile TEXT NOT NULL,
    site_id TEXT NOT NULL,
    segment_id INTEGER NOT NULL,
    backbone_id INTEGER NOT NULL,
    backbone_seq INTEGER NOT NULL,
    PRIMARY KEY (profile, segment_id)
);

CREATE INDEX IF NOT EXISTS idx_candidate_site_segments_site
    ON candidate_site_segments (site_id);

CREATE TABLE IF NOT EXISTS validation_summary (
    scope TEXT NOT NULL,
    metric TEXT NOT NULL,
    plant_count INTEGER NOT NULL,
    matched_count INTEGER NOT NULL,
    n_valid INTEGER NOT NULL,
    n_evaluated INTEGER NOT NULL,
    mae DOUBLE PRECISION,
    mape_pct DOUBLE PRECISION,
    bias DOUBLE PRECISION,
    median_abs_error DOUBLE PRECISION,
    r2 DOUBLE PRECISION,
    PRIMARY KEY (scope, metric)
);

CREATE TABLE IF NOT EXISTS validation_residuals (
    feature_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    river_name TEXT,
    basin_name TEXT,
    operational_status INTEGER,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    typology TEXT NOT NULL,
    matched INTEGER NOT NULL,
    match_status TEXT NOT NULL,
    matched_segment_id INTEGER,
    matched_backbone_id INTEGER,
    match_distance_km DOUBLE PRECISION,
    actual_capacity_mw DOUBLE PRECISION,
    pred_capacity_mw DOUBLE PRECISION,
    residual_capacity_mw DOUBLE PRECISION,
    actual_generation_gwh DOUBLE PRECISION,
    pred_generation_gwh DOUBLE PRECISION,
    residual_generation_gwh DOUBLE PRECISION,
    actual_head_m DOUBLE PRECISION,
    pred_head_m DOUBLE PRECISION,
    residual_head_m DOUBLE PRECISION
);

CREATE TABLE IF NOT EXISTS swot_reaches (
    reach_id TEXT PRIMARY KEY,
    river_name TEXT NOT NULL,
    station_label TEXT NOT NULL,
    basin_code TEXT NOT NULL,
    center_lon DOUBLE PRECISION NOT NULL,
    center_lat DOUBLE PRECISION NOT NULL,
    pass_count INTEGER NOT NULL,
    valid_pass_count INTEGER NOT NULL,
    first_obs_utc TEXT,
    last_obs_utc TEXT,
    mean_wse_m DOUBLE PRECISION,
    min_wse_m DOUBLE PRECISION,
    max_wse_m DOUBLE PRECISION,
    mean_width_m DOUBLE PRECISION,
    mean_slope DOUBLE PRECISION,
    data_source TEXT NOT NULL,
    geom geometry(LineString, 4326) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_swot_reaches_geom
    ON swot_reaches USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_swot_reaches_basin
    ON swot_reaches (basin_code);

CREATE TABLE IF NOT EXISTS swot_observations (
    reach_id TEXT NOT NULL,
    time_str TEXT NOT NULL,
    wse_m DOUBLE PRECISION NOT NULL,
    width_m DOUBLE PRECISION,
    slope DOUBLE PRECISION,
    PRIMARY KEY (reach_id, time_str)
);

CREATE INDEX IF NOT EXISTS idx_swot_observations_reach
    ON swot_observations (reach_id, time_str);

CREATE TABLE IF NOT EXISTS swot_blind_zones (
    zone_id TEXT PRIMARY KEY,
    name_en TEXT NOT NULL,
    name_kz TEXT NOT NULL,
    basin_code TEXT NOT NULL,
    reason TEXT NOT NULL,
    segment_count INTEGER NOT NULL,
    candidate_site_count INTEGER NOT NULL,
    geom geometry(Polygon, 4326) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_swot_blind_zones_geom
    ON swot_blind_zones USING GIST (geom);

CREATE TABLE IF NOT EXISTS swot_site_audit (
    entity_kind TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    blind_zone INTEGER NOT NULL,
    blind_zone_reason TEXT,
    reach_id TEXT,
    distance_km DOUBLE PRECISION,
    PRIMARY KEY (entity_kind, entity_id)
);
"""


def build_head_curtain_polygon_wkt(
    intake_lon: float,
    intake_lat: float,
    powerhouse_lon: float,
    powerhouse_lat: float,
    power_mw: float = 1.0,
) -> str:
    """Build a thin oriented ribbon polygon WKT around intake -> powerhouse for 3D head extrusion."""
    # Ribbon half-width in degrees (~60 m to ~220 m, scaled gently by log capacity)
    half_width_m = min(220.0, max(60.0, 60.0 + 25.0 * math.log1p(max(0.0, power_mw))))
    mid_lat_rad = math.radians((intake_lat + powerhouse_lat) * 0.5)
    cos_lat = max(0.2, math.cos(mid_lat_rad))
    deg_per_m_lat = 1.0 / 111_195.0
    deg_per_m_lon = deg_per_m_lat / cos_lat

    dx_m = (powerhouse_lon - intake_lon) / deg_per_m_lon
    dy_m = (powerhouse_lat - intake_lat) / deg_per_m_lat
    length_m = math.hypot(dx_m, dy_m)

    if length_m < 10.0:
        # Degenerate point fallback: create a crisp square survey footprint
        dlon = half_width_m * deg_per_m_lon
        dlat = half_width_m * deg_per_m_lat
        p1 = (intake_lon - dlon, intake_lat - dlat)
        p2 = (intake_lon + dlon, intake_lat - dlat)
        p3 = (intake_lon + dlon, intake_lat + dlat)
        p4 = (intake_lon - dlon, intake_lat + dlat)
    else:
        nx = -dy_m / length_m
        ny = dx_m / length_m
        ox = nx * half_width_m * deg_per_m_lon
        oy = ny * half_width_m * deg_per_m_lat
        p1 = (intake_lon + ox, intake_lat + oy)
        p2 = (powerhouse_lon + ox, powerhouse_lat + oy)
        p3 = (powerhouse_lon - ox, powerhouse_lat - oy)
        p4 = (intake_lon - ox, intake_lat - oy)

    pts = [p1, p2, p3, p4, p1]
    coords = ", ".join(f"{x:.6f} {y:.6f}" for x, y in pts)
    return f"POLYGON(({coords}))"


def build_site_linestring_wkt(
    intake_lon: float,
    intake_lat: float,
    powerhouse_lon: float,
    powerhouse_lat: float,
) -> str:
    """Build a valid 2-point LineString WKT from intake to powerhouse."""
    if abs(intake_lon - powerhouse_lon) < 1e-7 and abs(intake_lat - powerhouse_lat) < 1e-7:
        powerhouse_lon = intake_lon + 1e-4
    return (
        f"LINESTRING({intake_lon:.6f} {intake_lat:.6f}, "
        f"{powerhouse_lon:.6f} {powerhouse_lat:.6f})"
    )


def extract_loader_payloads(sqlite_path: Path) -> dict[str, list[dict[str, Any]]]:
    """Extract normalized table payloads with derived basin codes and WKT geometries."""
    conn = sqlite3.connect(sqlite_path)
    conn.row_factory = sqlite3.Row
    try:
        metadata = [dict(r) for r in conn.execute("SELECT key, value FROM catalog_metadata")]
        summaries = [dict(r) for r in conn.execute("SELECT * FROM profile_summaries")]

        segments: list[dict[str, Any]] = []
        for r in conn.execute("SELECT * FROM river_segments"):
            d = dict(r)
            d["basin_code"] = classify_basin(d["mid_lon"], d["mid_lat"])
            d["is_excluded"] = bool(
                d["ecological_sensitivity_class"] == 3
                or d["lake_presence"] != 0
                or d["glacier_presence"] != 0
                or d["hp_zone"] != 0
            )
            segments.append(d)

        plants: list[dict[str, Any]] = []
        for r in conn.execute("SELECT * FROM existing_plants"):
            d = dict(r)
            lon, lat = d["longitude"], d["latitude"]
            d["basin_code"] = classify_basin(lon, lat, d.get("basin_name"))
            if lon is not None and lat is not None and lon > -180.0 and lat > -90.0:
                d["geom_wkt"] = f"POINT({lon:.6f} {lat:.6f})"
            else:
                d["geom_wkt"] = None
            plants.append(d)

        sites: list[dict[str, Any]] = []
        curtains: list[dict[str, Any]] = []
        for r in conn.execute("SELECT * FROM candidate_sites"):
            d = dict(r)
            mid_lon = (d["intake_lon"] + d["powerhouse_lon"]) * 0.5
            mid_lat = (d["intake_lat"] + d["powerhouse_lat"]) * 0.5
            d["basin_code"] = classify_basin(mid_lon, mid_lat)
            d["geom_wkt"] = build_site_linestring_wkt(
                d["intake_lon"], d["intake_lat"], d["powerhouse_lon"], d["powerhouse_lat"]
            )
            sites.append(d)
            curtains.append(
                {
                    "site_id": d["site_id"],
                    "profile": d["profile"],
                    "backbone_id": d["backbone_id"],
                    "basin_code": d["basin_code"],
                    "gross_head_m": d["gross_head_m"],
                    "net_head_m": d["net_head_m"],
                    "power_mw": d["power_mw"],
                    "annual_energy_gwh": d["annual_energy_gwh"],
                    "lcoe_usd_mwh": d["lcoe_usd_mwh"],
                    "risk_class": d["risk_class"],
                    "turbine_class": d["turbine_class"],
                    "strict_boku_eligible": d["strict_boku_eligible"],
                    "geom_wkt": build_head_curtain_polygon_wkt(
                        d["intake_lon"],
                        d["intake_lat"],
                        d["powerhouse_lon"],
                        d["powerhouse_lat"],
                        d["power_mw"],
                    ),
                }
            )

        site_segments = [dict(r) for r in conn.execute("SELECT * FROM candidate_site_segments")]

        def _safe_rows(table_name: str) -> list[dict[str, Any]]:
            exists = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table_name,)
            ).fetchone()
            if not exists:
                return []
            return [dict(r) for r in conn.execute(f"SELECT * FROM {table_name}")]

        return {
            "catalog_metadata": metadata,
            "profile_summaries": summaries,
            "river_segments": segments,
            "existing_plants": plants,
            "candidate_sites": sites,
            "candidate_site_curtains": curtains,
            "candidate_site_segments": site_segments,
            "validation_summary": _safe_rows("validation_summary"),
            "validation_residuals": _safe_rows("validation_residuals"),
            "swot_reaches": _safe_rows("swot_reaches"),
            "swot_observations": _safe_rows("swot_observations"),
            "swot_blind_zones": _safe_rows("swot_blind_zones"),
            "swot_site_audit": _safe_rows("swot_site_audit"),
        }
    finally:
        conn.close()


def _stream_copy_river_segments(src: sqlite3.Connection, cur: Any) -> int:
    cols = (
        "segment_id, backbone_id, backbone_seq, reach_id, reach_seq, stream_order, "
        "segment_length_m, elevation_up_m, elevation_down_m, head_segment_m, avg_slope_reach, "
        "q_avg_m3s, q_min_m3s, q_max_m3s, svi, q_design_m3s, eco_flow_m3s, spillrate_q30, "
        "p_theoretical_kwh, p_technical_kwh, p_technical_eco_flow_kwh, "
        "lake_presence, glacier_presence, hp_zone, landslide_susceptibility_class, "
        "peak_ground_acceleration_class, ecological_sensitivity_class, "
        "dist2road_km, dist2population_km, exploitability, "
        "geomorphological_sustainability, ecological_sustainability, "
        "start_lon, start_lat, end_lon, end_lat, mid_lon, mid_lat, "
        "basin_code, is_excluded, geom"
    )
    count = 0
    with cur.copy(f"COPY river_segments ({cols}) FROM STDIN") as copy:
        for row in src.execute(
            """
            SELECT
                segment_id, backbone_id, backbone_seq, reach_id, reach_seq, stream_order,
                segment_length_m, elevation_up_m, elevation_down_m, head_segment_m, avg_slope_reach,
                q_avg_m3s, q_min_m3s, q_max_m3s, svi, q_design_m3s, eco_flow_m3s, spillrate_q30,
                p_theoretical_kwh, p_technical_kwh, p_technical_eco_flow_kwh,
                lake_presence, glacier_presence, hp_zone, landslide_susceptibility_class,
                peak_ground_acceleration_class, ecological_sensitivity_class,
                dist2road_km, dist2population_km, exploitability,
                geomorphological_sustainability, ecological_sustainability,
                start_lon, start_lat, end_lon, end_lat, mid_lon, mid_lat, geom_wkt
            FROM river_segments
            """
        ):
            basin = classify_basin(row[36], row[37])
            excluded = bool(row[26] == 3 or row[21] != 0 or row[22] != 0 or row[23] != 0)
            ewkt = f"SRID=4326;{row[38]}"
            copy.write_row((*row[:38], basin, excluded, ewkt))
            count += 1
    return count


def load_sqlite_to_postgis(sqlite_path: Path, dsn: str) -> dict[str, int]:
    """Idempotently load the Kazakhstan SQLite catalog into PostGIS with GiST indexes."""
    import psycopg  # Imported lazily so offline tests run on stdlib-only hosts.

    if not sqlite_path.exists():
        raise FileNotFoundError(f"SQLite catalog not found: {sqlite_path}")

    src = sqlite3.connect(sqlite_path)
    src.row_factory = sqlite3.Row
    try:
        with psycopg.connect(dsn) as pg:
            with pg.cursor() as cur:
                cur.execute(POSTGIS_SCHEMA_SQL)

                # Preserve any existing Ditto Twin links across idempotent reloads
                cur.execute(
                    """
                    CREATE TEMP TABLE _saved_plant_twins ON COMMIT DROP AS
                    SELECT feature_id, thing_id FROM existing_plants WHERE thing_id IS NOT NULL;
                    CREATE TEMP TABLE _saved_site_twins ON COMMIT DROP AS
                    SELECT site_id, thing_id FROM candidate_sites WHERE thing_id IS NOT NULL;
                    """
                )

                cur.execute(
                    """
                    TRUNCATE TABLE
                        catalog_metadata,
                        profile_summaries,
                        candidate_site_segments,
                        candidate_site_curtains,
                        candidate_sites,
                        existing_plants,
                        river_segments,
                        validation_summary,
                        validation_residuals,
                        swot_observations,
                        swot_reaches,
                        swot_blind_zones,
                        swot_site_audit
                    """
                )

                # 1. catalog_metadata
                meta_rows = list(src.execute("SELECT key, value FROM catalog_metadata"))
                with cur.copy("COPY catalog_metadata (key, value) FROM STDIN") as copy:
                    for r in meta_rows:
                        copy.write_row((r["key"], r["value"]))

                # 2. profile_summaries
                summary_cols = (
                    "profile, site_count, cascade_backbone_count, total_power_mw, "
                    "total_annual_energy_gwh, total_annual_energy_twh, weighted_lcoe_usd_mwh, "
                    "median_lcoe_usd_mwh, mean_net_head_m, pelton_count, turgo_count, "
                    "francis_count, kaplan_count"
                )
                summary_rows = list(src.execute(f"SELECT {summary_cols} FROM profile_summaries"))
                with cur.copy(f"COPY profile_summaries ({summary_cols}) FROM STDIN") as copy:
                    for r in summary_rows:
                        copy.write_row(tuple(r))

                # 3. river_segments (streamed via COPY for speed on 194,036 rows)
                seg_count = _stream_copy_river_segments(src, cur)

                # 4. existing_plants
                plant_cols = (
                    "feature_id, name, alt_name, river_name, basin_name, basin_code, "
                    "reservoir_name, cascade_name, country_1, country_2, operational_status, "
                    "operator, latitude, longitude, location_quality, year_of_commissioning, "
                    "design_capacity_mw, planned_increase_mw, annual_generation_gwh, "
                    "dam_height_m, hydraulic_head_m, reservoir_capacity_mcm, "
                    "classification_capacity, classification_storage, classification_powerhouse, "
                    "classification_head, classification_purpose, online_link, additional_info, "
                    "thing_id, geom"
                )
                plant_count = 0
                with cur.copy(f"COPY existing_plants ({plant_cols}) FROM STDIN") as copy:
                    for r in src.execute("SELECT * FROM existing_plants"):
                        lon, lat = r["longitude"], r["latitude"]
                        basin = classify_basin(lon, lat, r["basin_name"])
                        ewkt = (
                            f"SRID=4326;POINT({lon:.6f} {lat:.6f})"
                            if lon is not None and lat is not None and lon > -180.0 and lat > -90.0
                            else None
                        )
                        copy.write_row(
                            (
                                r["feature_id"],
                                r["name"],
                                r["alt_name"],
                                r["river_name"],
                                r["basin_name"],
                                basin,
                                r["reservoir_name"],
                                r["cascade_name"],
                                r["country_1"],
                                r["country_2"],
                                r["operational_status"],
                                r["operator"],
                                lat,
                                lon,
                                r["location_quality"],
                                r["year_of_commissioning"],
                                r["design_capacity_mw"],
                                r["planned_increase_mw"],
                                r["annual_generation_gwh"],
                                r["dam_height_m"],
                                r["hydraulic_head_m"],
                                r["reservoir_capacity_mcm"],
                                r["classification_capacity"],
                                r["classification_storage"],
                                r["classification_powerhouse"],
                                r["classification_head"],
                                r["classification_purpose"],
                                r["online_link"],
                                r["additional_info"],
                                None,
                                ewkt,
                            )
                        )
                        plant_count += 1

                # 5. candidate_sites + candidate_site_curtains
                site_cols = (
                    "site_id, profile, backbone_id, basin_code, subchain_index, cascade_order, "
                    "start_seq, end_seq, segment_count, intake_lon, intake_lat, "
                    "powerhouse_lon, powerhouse_lat, elevation_intake_m, elevation_powerhouse_m, "
                    "conveyance_length_m, gross_head_m, friction_loss_m, net_head_m, "
                    "q_design_m3s, eco_flow_m3s, q_turbine_m3s, q_avg_m3s, q_min_m3s, q_max_m3s, "
                    "svi, power_mw, capacity_factor, annual_energy_gwh, turbine_class, "
                    "feasibility_risk_score, risk_class, max_landslide_class, max_pga_class, "
                    "max_ecological_class, dist2road_km, dist2population_km, strict_boku_eligible, "
                    "capex_usd, capex_per_kw, opex_usd_yr, wacc, lifetime_yr, lcoe_usd_mwh, "
                    "tariff_usd_mwh, simple_payback_yr, is_prefeasibility_estimate, "
                    "economics_basis, thing_id, geom"
                )
                curtain_rows: list[tuple[Any, ...]] = []
                site_count = 0
                with cur.copy(f"COPY candidate_sites ({site_cols}) FROM STDIN") as copy:
                    for r in src.execute("SELECT * FROM candidate_sites"):
                        mid_lon = (r["intake_lon"] + r["powerhouse_lon"]) * 0.5
                        mid_lat = (r["intake_lat"] + r["powerhouse_lat"]) * 0.5
                        basin = classify_basin(mid_lon, mid_lat)
                        line_wkt = build_site_linestring_wkt(
                            r["intake_lon"],
                            r["intake_lat"],
                            r["powerhouse_lon"],
                            r["powerhouse_lat"],
                        )
                        curtain_wkt = build_head_curtain_polygon_wkt(
                            r["intake_lon"],
                            r["intake_lat"],
                            r["powerhouse_lon"],
                            r["powerhouse_lat"],
                            r["power_mw"],
                        )
                        copy.write_row(
                            (
                                r["site_id"],
                                r["profile"],
                                r["backbone_id"],
                                basin,
                                r["subchain_index"],
                                r["cascade_order"],
                                r["start_seq"],
                                r["end_seq"],
                                r["segment_count"],
                                r["intake_lon"],
                                r["intake_lat"],
                                r["powerhouse_lon"],
                                r["powerhouse_lat"],
                                r["elevation_intake_m"],
                                r["elevation_powerhouse_m"],
                                r["conveyance_length_m"],
                                r["gross_head_m"],
                                r["friction_loss_m"],
                                r["net_head_m"],
                                r["q_design_m3s"],
                                r["eco_flow_m3s"],
                                r["q_turbine_m3s"],
                                r["q_avg_m3s"],
                                r["q_min_m3s"],
                                r["q_max_m3s"],
                                r["svi"],
                                r["power_mw"],
                                r["capacity_factor"],
                                r["annual_energy_gwh"],
                                r["turbine_class"],
                                r["feasibility_risk_score"],
                                r["risk_class"],
                                r["max_landslide_class"],
                                r["max_pga_class"],
                                r["max_ecological_class"],
                                r["dist2road_km"],
                                r["dist2population_km"],
                                r["strict_boku_eligible"],
                                r["capex_usd"],
                                r["capex_per_kw"],
                                r["opex_usd_yr"],
                                r["wacc"],
                                r["lifetime_yr"],
                                r["lcoe_usd_mwh"],
                                r["tariff_usd_mwh"],
                                r["simple_payback_yr"],
                                r["is_prefeasibility_estimate"],
                                r["economics_basis"],
                                None,
                                f"SRID=4326;{line_wkt}",
                            )
                        )
                        curtain_rows.append(
                            (
                                r["site_id"],
                                r["profile"],
                                r["backbone_id"],
                                basin,
                                r["gross_head_m"],
                                r["net_head_m"],
                                r["power_mw"],
                                r["annual_energy_gwh"],
                                r["lcoe_usd_mwh"],
                                r["risk_class"],
                                r["turbine_class"],
                                r["strict_boku_eligible"],
                                f"SRID=4326;{curtain_wkt}",
                            )
                        )
                        site_count += 1

                curtain_cols = (
                    "site_id, profile, backbone_id, basin_code, gross_head_m, net_head_m, "
                    "power_mw, annual_energy_gwh, lcoe_usd_mwh, risk_class, turbine_class, "
                    "strict_boku_eligible, geom"
                )
                with cur.copy(f"COPY candidate_site_curtains ({curtain_cols}) FROM STDIN") as copy:
                    for row in curtain_rows:
                        copy.write_row(row)

                # 6. candidate_site_segments
                seg_link_count = 0
                with cur.copy(
                    "COPY candidate_site_segments (profile, site_id, segment_id, backbone_id, backbone_seq) FROM STDIN"
                ) as copy:
                    for r in src.execute(
                        "SELECT profile, site_id, segment_id, backbone_id, backbone_seq FROM candidate_site_segments"
                    ):
                        copy.write_row(tuple(r))
                        seg_link_count += 1

                # 7. Validation & NASA SWOT tables (#88)
                def _has_sqlite_table(name: str) -> bool:
                    return (
                        src.execute(
                            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
                        ).fetchone()
                        is not None
                    )

                val_res_count = 0
                if _has_sqlite_table("validation_summary"):
                    val_sum_cols = (
                        "scope, metric, plant_count, matched_count, n_valid, n_evaluated, "
                        "mae, mape_pct, bias, median_abs_error, r2"
                    )
                    with cur.copy(f"COPY validation_summary ({val_sum_cols}) FROM STDIN") as copy:
                        for r in src.execute(f"SELECT {val_sum_cols} FROM validation_summary"):
                            copy.write_row(tuple(r))

                if _has_sqlite_table("validation_residuals"):
                    val_res_cols = (
                        "feature_id, name, river_name, basin_name, operational_status, "
                        "latitude, longitude, typology, matched, match_status, "
                        "matched_segment_id, matched_backbone_id, match_distance_km, "
                        "actual_capacity_mw, pred_capacity_mw, residual_capacity_mw, "
                        "actual_generation_gwh, pred_generation_gwh, residual_generation_gwh, "
                        "actual_head_m, pred_head_m, residual_head_m"
                    )
                    with cur.copy(f"COPY validation_residuals ({val_res_cols}) FROM STDIN") as copy:
                        for r in src.execute(f"SELECT {val_res_cols} FROM validation_residuals"):
                            copy.write_row(tuple(r))
                            val_res_count += 1

                swot_reach_count = 0
                if _has_sqlite_table("swot_reaches"):
                    swot_cols = (
                        "reach_id, river_name, station_label, basin_code, center_lon, center_lat, "
                        "pass_count, valid_pass_count, first_obs_utc, last_obs_utc, "
                        "mean_wse_m, min_wse_m, max_wse_m, mean_width_m, mean_slope, "
                        "data_source, geom"
                    )
                    with cur.copy(f"COPY swot_reaches ({swot_cols}) FROM STDIN") as copy:
                        for r in src.execute("SELECT * FROM swot_reaches"):
                            copy.write_row(
                                (
                                    r["reach_id"], r["river_name"], r["station_label"],
                                    r["basin_code"], r["center_lon"], r["center_lat"],
                                    r["pass_count"], r["valid_pass_count"],
                                    r["first_obs_utc"], r["last_obs_utc"],
                                    r["mean_wse_m"], r["min_wse_m"], r["max_wse_m"],
                                    r["mean_width_m"], r["mean_slope"], r["data_source"],
                                    f"SRID=4326;{r['geom_wkt']}",
                                )
                            )
                            swot_reach_count += 1

                swot_obs_count = 0
                if _has_sqlite_table("swot_observations"):
                    with cur.copy(
                        "COPY swot_observations (reach_id, time_str, wse_m, width_m, slope) FROM STDIN"
                    ) as copy:
                        for r in src.execute(
                            "SELECT reach_id, time_str, wse_m, width_m, slope FROM swot_observations"
                        ):
                            copy.write_row(tuple(r))
                            swot_obs_count += 1

                swot_bz_count = 0
                if _has_sqlite_table("swot_blind_zones"):
                    bz_cols = (
                        "zone_id, name_en, name_kz, basin_code, reason, "
                        "segment_count, candidate_site_count, geom"
                    )
                    with cur.copy(f"COPY swot_blind_zones ({bz_cols}) FROM STDIN") as copy:
                        for r in src.execute("SELECT * FROM swot_blind_zones"):
                            copy.write_row(
                                (
                                    r["zone_id"], r["name_en"], r["name_kz"], r["basin_code"],
                                    r["reason"], r["segment_count"], r["candidate_site_count"],
                                    f"SRID=4326;{r['geom_wkt']}",
                                )
                            )
                            swot_bz_count += 1

                if _has_sqlite_table("swot_site_audit"):
                    with cur.copy(
                        "COPY swot_site_audit (entity_kind, entity_id, blind_zone, blind_zone_reason, reach_id, distance_km) FROM STDIN"
                    ) as copy:
                        for r in src.execute(
                            "SELECT entity_kind, entity_id, blind_zone, blind_zone_reason, reach_id, distance_km FROM swot_site_audit"
                        ):
                            copy.write_row(tuple(r))

                # Restore preserved Twin links
                cur.execute(
                    """
                    UPDATE existing_plants ep
                    SET thing_id = s.thing_id
                    FROM _saved_plant_twins s
                    WHERE ep.feature_id = s.feature_id;

                    UPDATE candidate_sites cs
                    SET thing_id = s.thing_id
                    FROM _saved_site_twins s
                    WHERE cs.site_id = s.site_id;
                    """
                )

            pg.commit()
            with pg.cursor() as cur:
                cur.execute(
                    """
                    ANALYZE river_segments;
                    ANALYZE existing_plants;
                    ANALYZE candidate_sites;
                    ANALYZE candidate_site_curtains;
                    ANALYZE candidate_site_segments;
                    ANALYZE swot_reaches;
                    ANALYZE swot_blind_zones;
                    ANALYZE validation_residuals;
                    """
                )
            pg.commit()

        return {
            "river_segments": seg_count,
            "existing_plants": plant_count,
            "candidate_sites": site_count,
            "candidate_site_curtains": len(curtain_rows),
            "candidate_site_segments": seg_link_count,
            "profile_summaries": len(summary_rows),
            "catalog_metadata": len(meta_rows),
            "validation_residuals": val_res_count,
            "swot_reaches": swot_reach_count,
            "swot_observations": swot_obs_count,
            "swot_blind_zones": swot_bz_count,
        }
    finally:
        src.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Load Kazakhstan Hydro SQLite catalog into PostGIS.")
    parser.add_argument(
        "--sqlite",
        type=Path,
        default=Path(os.environ.get("HYDRO_CATALOG_SQLITE", "examples/hydro/data/catalog.sqlite")),
        help="Path to the local SQLite catalog artifact.",
    )
    parser.add_argument(
        "--dsn",
        type=str,
        default=os.environ.get("POSTGIS_DSN", ""),
        help="PostGIS connection DSN (postgres://...).",
    )
    args = parser.parse_args(argv)
    if not args.dsn:
        parser.error("--dsn or POSTGIS_DSN environment variable is required")
    counts = load_sqlite_to_postgis(args.sqlite, args.dsn)
    print(json.dumps({"status": "ok", "loaded": counts}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
