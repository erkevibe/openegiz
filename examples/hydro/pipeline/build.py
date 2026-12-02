"""Two-phase Kazakhstan Hydro data build CLI and SQLite catalog writer."""

from __future__ import annotations

import argparse
import json
import sqlite3
import statistics
import sys
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from examples.hydro.pipeline.economics import (
    DEFAULT_LIFETIME_YR,
    DEFAULT_WACC,
    KZ_RES_TARIFF_USD_MWH,
    PREFEASIBILITY_BASIS,
)
from examples.hydro.pipeline.gpkg import parse_gpkg_geometry
from examples.hydro.pipeline.invariants import verify_catalog_invariants
from examples.hydro.pipeline.optimizer import (
    OPTIMIZATION_PROFILES,
    CandidateSite,
    RiverSegment,
    optimize_backbone_cascades,
)
from examples.hydro.pipeline.sources import (
    ZENODO_SOURCES,
    ensure_zenodo_downloads,
)
from examples.hydro.pipeline.swot import run_swot_audit
from examples.hydro.pipeline.validation import run_validation_benchmark

HYDRO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_RAW_DIR = HYDRO_ROOT / "data" / "raw"
DEFAULT_OUTPUT_PATH = HYDRO_ROOT / "data" / "catalog.sqlite"
DEFAULT_FIXTURE_PATH = HYDRO_ROOT / "fixtures" / "kazakhstan_fixture.json"

SCHEMA_VERSION = "1.0.0"


@dataclass(frozen=True)
class ExistingPlant:
    feature_id: str
    name: str
    alt_name: str | None
    river_name: str | None
    basin_name: str | None
    reservoir_name: str | None
    cascade_name: str | None
    country_1: str
    country_2: str | None
    operational_status: int | None
    operator: str | None
    latitude: float | None
    longitude: float | None
    location_quality: int | None
    year_of_commissioning: int | None
    design_capacity_mw: float | None
    planned_increase_mw: float | None
    annual_generation_gwh: float | None
    dam_height_m: float | None
    hydraulic_head_m: float | None
    reservoir_capacity_mcm: float | None
    classification_capacity: int | None
    classification_storage: int | None
    classification_powerhouse: int | None
    classification_head: int | None
    classification_purpose: int | None
    online_link: str | None
    additional_info: str | None


def _clean_text(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text or text.upper() == "NA":
        return None
    return text


def _clean_float(value: Any) -> float | None:
    if value is None:
        return None
    num = float(value)
    if num <= -9990.0:
        return None
    return num


def _clean_int(value: Any, zero_as_null: bool = False) -> int | None:
    if value is None:
        return None
    num = int(round(float(value)))
    if num <= -9990:
        return None
    if zero_as_null and num == 0:
        return None
    return num


def _num(value: Any, default: float = 0.0) -> float:
    return default if value is None else float(value)


def _int_val(value: Any, default: int = 0) -> int:
    return default if value is None else int(round(float(value)))


def load_segments_from_gpkg(boku_gpkg: Path) -> list[RiverSegment]:
    """Load all Kazakhstan (country_code='KAZ') River Segments from BOKU GeoPackage."""
    conn = sqlite3.connect(boku_gpkg)
    cur = conn.cursor()
    cur.execute(
        """
        SELECT
            segment_ID, backbone_ID, backbone_seq, reach_ID, reach_SEQ,
            stream_order, segment_length_m, elevation_up_m, elevation_down_m,
            head_segment_m, avg_slope_reach, q_avg_m3s, q_min_m3s, q_max_m3s,
            SVI, q_design_m3s, eco_flow_m3s, spillrate_Q30,
            p_theoretical_kwh, p_technical_kwh, p_technical_eco_flow_kwh,
            lake_presence, glacier_presence, HP_zone,
            landslide_susceptibility_class, peak_ground_acceleration_class,
            ecological_sensitivity_class, dist2road_km, dist2population_km,
            exploitability, geomorphological_sustainability, ecological_sustainability,
            Shape
        FROM river_segments
        WHERE country_code = 'KAZ'
        ORDER BY backbone_ID, backbone_seq
        """
    )
    segments: list[RiverSegment] = []
    for row in cur:
        geom = parse_gpkg_geometry(row[32])
        if geom is None:
            continue
        segments.append(
            RiverSegment(
                segment_id=_int_val(row[0]),
                backbone_id=_int_val(row[1]),
                backbone_seq=_int_val(row[2]),
                reach_id=_int_val(row[3]),
                reach_seq=_int_val(row[4]),
                stream_order=_int_val(row[5]),
                segment_length_m=_num(row[6]),
                elevation_up_m=_num(row[7]),
                elevation_down_m=_num(row[8]),
                head_segment_m=_num(row[9]),
                avg_slope_reach=_num(row[10]),
                q_avg_m3s=_num(row[11]),
                q_min_m3s=_num(row[12]),
                q_max_m3s=_num(row[13]),
                svi=_num(row[14]),
                q_design_m3s=_num(row[15]),
                eco_flow_m3s=_num(row[16]),
                spillrate_q30=_num(row[17]),
                p_theoretical_kwh=_num(row[18]),
                p_technical_kwh=_num(row[19]),
                p_technical_eco_flow_kwh=_num(row[20]),
                lake_presence=_int_val(row[21]),
                glacier_presence=_int_val(row[22]),
                hp_zone=_int_val(row[23]),
                landslide_susceptibility_class=_int_val(row[24], 1),
                peak_ground_acceleration_class=_int_val(row[25]),
                ecological_sensitivity_class=_int_val(row[26]),
                dist2road_km=_num(row[27]),
                dist2population_km=_num(row[28]),
                exploitability=_int_val(row[29]),
                geomorphological_sustainability=_int_val(row[30]),
                ecological_sustainability=_int_val(row[31]),
                start_lon=geom.start_lon,
                start_lat=geom.start_lat,
                end_lon=geom.end_lon,
                end_lat=geom.end_lat,
                mid_lon=geom.mid_lon,
                mid_lat=geom.mid_lat,
                geom_wkt=geom.wkt,
            )
        )
    conn.close()
    return segments


def load_existing_plants_from_gpkg(hpca_gpkg: Path) -> list[ExistingPlant]:
    """Load all Kazakhstan Existing Plants from HP:CA GeoPackage, cleaning -9999 sentinels."""
    conn = sqlite3.connect(hpca_gpkg)
    cur = conn.cursor()
    cur.execute(
        """
        SELECT
            Feature_ID, Hydropower_Plant_Name, Alt_Hydropower_Plant_Name,
            River_Name, Basin_Name, Reservoir_Name, Cascade_Name,
            Country_1, Country_2, Operational_Status, Operator,
            Latitude, Longitude, Location_Quality, Year_of_Commissioning,
            Design_Capacity, Planned_Increase, Annual_Generation,
            Dam_Height, Hydraulic_Head, Reservoir_Capacity,
            Classification_by_Design_Capacity, Classification_by_Storage_Capability,
            Classification_by_Powerhouse_Location, Classification_by_Hydraulic_Head,
            Classification_by_Initial_Purpose, Online_Link, Additional_Information,
            geom
        FROM HP_CA_v1
        WHERE Country_1 = 'Kazakhstan' OR Country_2 = 'Kazakhstan'
        ORDER BY Feature_ID
        """
    )
    plants: list[ExistingPlant] = []
    for row in cur:
        lat = _clean_float(row[11])
        lon = _clean_float(row[12])
        if lat is None or lon is None:
            geom = parse_gpkg_geometry(row[28])
            if geom is not None and geom.start_lat > -9000.0 and geom.start_lon > -9000.0:
                lat = geom.start_lat
                lon = geom.start_lon
        plants.append(
            ExistingPlant(
                feature_id=str(row[0]).strip(),
                name=str(row[1]).strip(),
                alt_name=_clean_text(row[2]),
                river_name=_clean_text(row[3]),
                basin_name=_clean_text(row[4]),
                reservoir_name=_clean_text(row[5]),
                cascade_name=_clean_text(row[6]),
                country_1=str(row[7]).strip(),
                country_2=_clean_text(row[8]),
                operational_status=_clean_int(row[9]),
                operator=_clean_text(row[10]),
                latitude=lat,
                longitude=lon,
                location_quality=_clean_int(row[13]),
                year_of_commissioning=_clean_int(row[14], zero_as_null=True),
                design_capacity_mw=_clean_float(row[15]),
                planned_increase_mw=_clean_float(row[16]),
                annual_generation_gwh=_clean_float(row[17]),
                dam_height_m=_clean_float(row[18]),
                hydraulic_head_m=_clean_float(row[19]),
                reservoir_capacity_mcm=_clean_float(row[20]),
                classification_capacity=_clean_int(row[21]),
                classification_storage=_clean_int(row[22]),
                classification_powerhouse=_clean_int(row[23]),
                classification_head=_clean_int(row[24]),
                classification_purpose=_clean_int(row[25]),
                online_link=_clean_text(row[26]),
                additional_info=_clean_text(row[27]),
            )
        )
    conn.close()
    return plants


def _create_catalog_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        PRAGMA journal_mode = OFF;
        PRAGMA synchronous = OFF;

        CREATE TABLE catalog_metadata (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE river_segments (
            segment_id INTEGER PRIMARY KEY,
            backbone_id INTEGER NOT NULL,
            backbone_seq INTEGER NOT NULL,
            reach_id INTEGER NOT NULL,
            reach_seq INTEGER NOT NULL,
            stream_order INTEGER NOT NULL,
            segment_length_m REAL NOT NULL,
            elevation_up_m REAL NOT NULL,
            elevation_down_m REAL NOT NULL,
            head_segment_m REAL NOT NULL,
            avg_slope_reach REAL NOT NULL,
            q_avg_m3s REAL NOT NULL,
            q_min_m3s REAL NOT NULL,
            q_max_m3s REAL NOT NULL,
            svi REAL NOT NULL,
            q_design_m3s REAL NOT NULL,
            eco_flow_m3s REAL NOT NULL,
            spillrate_q30 REAL NOT NULL,
            p_theoretical_kwh REAL NOT NULL,
            p_technical_kwh REAL NOT NULL,
            p_technical_eco_flow_kwh REAL NOT NULL,
            lake_presence INTEGER NOT NULL,
            glacier_presence INTEGER NOT NULL,
            hp_zone INTEGER NOT NULL,
            landslide_susceptibility_class INTEGER NOT NULL,
            peak_ground_acceleration_class INTEGER NOT NULL,
            ecological_sensitivity_class INTEGER NOT NULL,
            dist2road_km REAL NOT NULL,
            dist2population_km REAL NOT NULL,
            exploitability INTEGER NOT NULL,
            geomorphological_sustainability INTEGER NOT NULL,
            ecological_sustainability INTEGER NOT NULL,
            start_lon REAL NOT NULL,
            start_lat REAL NOT NULL,
            end_lon REAL NOT NULL,
            end_lat REAL NOT NULL,
            mid_lon REAL NOT NULL,
            mid_lat REAL NOT NULL,
            geom_wkt TEXT NOT NULL
        );

        CREATE TABLE existing_plants (
            feature_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            alt_name TEXT,
            river_name TEXT,
            basin_name TEXT,
            reservoir_name TEXT,
            cascade_name TEXT,
            country_1 TEXT NOT NULL,
            country_2 TEXT,
            operational_status INTEGER,
            operator TEXT,
            latitude REAL,
            longitude REAL,
            location_quality INTEGER,
            year_of_commissioning INTEGER,
            design_capacity_mw REAL,
            planned_increase_mw REAL,
            annual_generation_gwh REAL,
            dam_height_m REAL,
            hydraulic_head_m REAL,
            reservoir_capacity_mcm REAL,
            classification_capacity INTEGER,
            classification_storage INTEGER,
            classification_powerhouse INTEGER,
            classification_head INTEGER,
            classification_purpose INTEGER,
            online_link TEXT,
            additional_info TEXT
        );

        CREATE TABLE candidate_sites (
            site_id TEXT PRIMARY KEY,
            profile TEXT NOT NULL,
            backbone_id INTEGER NOT NULL,
            subchain_index INTEGER NOT NULL,
            cascade_order INTEGER NOT NULL,
            start_seq INTEGER NOT NULL,
            end_seq INTEGER NOT NULL,
            segment_count INTEGER NOT NULL,
            intake_lon REAL NOT NULL,
            intake_lat REAL NOT NULL,
            powerhouse_lon REAL NOT NULL,
            powerhouse_lat REAL NOT NULL,
            elevation_intake_m REAL NOT NULL,
            elevation_powerhouse_m REAL NOT NULL,
            conveyance_length_m REAL NOT NULL,
            gross_head_m REAL NOT NULL,
            friction_loss_m REAL NOT NULL,
            net_head_m REAL NOT NULL,
            q_design_m3s REAL NOT NULL,
            eco_flow_m3s REAL NOT NULL,
            q_turbine_m3s REAL NOT NULL,
            q_avg_m3s REAL NOT NULL,
            q_min_m3s REAL NOT NULL,
            q_max_m3s REAL NOT NULL,
            svi REAL NOT NULL,
            power_mw REAL NOT NULL,
            capacity_factor REAL NOT NULL,
            annual_energy_gwh REAL NOT NULL,
            turbine_class TEXT NOT NULL,
            feasibility_risk_score REAL NOT NULL,
            risk_class TEXT NOT NULL,
            max_landslide_class INTEGER NOT NULL,
            max_pga_class INTEGER NOT NULL,
            max_ecological_class INTEGER NOT NULL,
            dist2road_km REAL NOT NULL,
            dist2population_km REAL NOT NULL,
            strict_boku_eligible INTEGER NOT NULL,
            capex_usd REAL NOT NULL,
            capex_per_kw REAL NOT NULL,
            opex_usd_yr REAL NOT NULL,
            wacc REAL NOT NULL,
            lifetime_yr INTEGER NOT NULL,
            lcoe_usd_mwh REAL NOT NULL,
            tariff_usd_mwh REAL NOT NULL,
            simple_payback_yr REAL,
            is_prefeasibility_estimate INTEGER NOT NULL,
            economics_basis TEXT NOT NULL
        );

        CREATE TABLE candidate_site_segments (
            profile TEXT NOT NULL,
            site_id TEXT NOT NULL,
            segment_id INTEGER NOT NULL,
            backbone_id INTEGER NOT NULL,
            backbone_seq INTEGER NOT NULL,
            PRIMARY KEY (profile, segment_id)
        );

        CREATE TABLE profile_summaries (
            profile TEXT PRIMARY KEY,
            site_count INTEGER NOT NULL,
            cascade_backbone_count INTEGER NOT NULL,
            total_power_mw REAL NOT NULL,
            total_annual_energy_gwh REAL NOT NULL,
            total_annual_energy_twh REAL NOT NULL,
            weighted_lcoe_usd_mwh REAL NOT NULL,
            median_lcoe_usd_mwh REAL NOT NULL,
            mean_net_head_m REAL NOT NULL,
            pelton_count INTEGER NOT NULL,
            turgo_count INTEGER NOT NULL,
            francis_count INTEGER NOT NULL,
            kaplan_count INTEGER NOT NULL
        );

        CREATE TABLE validation_summary (
            scope TEXT NOT NULL,
            metric TEXT NOT NULL,
            plant_count INTEGER NOT NULL,
            matched_count INTEGER NOT NULL,
            n_valid INTEGER NOT NULL,
            n_evaluated INTEGER NOT NULL,
            mae REAL,
            mape_pct REAL,
            bias REAL,
            median_abs_error REAL,
            r2 REAL,
            PRIMARY KEY (scope, metric)
        );

        CREATE TABLE validation_residuals (
            feature_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            river_name TEXT,
            basin_name TEXT,
            operational_status INTEGER,
            latitude REAL,
            longitude REAL,
            typology TEXT NOT NULL,
            matched INTEGER NOT NULL,
            match_status TEXT NOT NULL,
            matched_segment_id INTEGER,
            matched_backbone_id INTEGER,
            match_distance_km REAL,
            actual_capacity_mw REAL,
            pred_capacity_mw REAL,
            residual_capacity_mw REAL,
            actual_generation_gwh REAL,
            pred_generation_gwh REAL,
            residual_generation_gwh REAL,
            actual_head_m REAL,
            pred_head_m REAL,
            residual_head_m REAL
        );

        CREATE TABLE swot_reaches (
            reach_id TEXT PRIMARY KEY,
            river_name TEXT NOT NULL,
            station_label TEXT NOT NULL,
            basin_code TEXT NOT NULL,
            center_lon REAL NOT NULL,
            center_lat REAL NOT NULL,
            pass_count INTEGER NOT NULL,
            valid_pass_count INTEGER NOT NULL,
            first_obs_utc TEXT,
            last_obs_utc TEXT,
            mean_wse_m REAL,
            min_wse_m REAL,
            max_wse_m REAL,
            mean_width_m REAL,
            mean_slope REAL,
            data_source TEXT NOT NULL,
            geom_wkt TEXT NOT NULL
        );

        CREATE TABLE swot_observations (
            reach_id TEXT NOT NULL,
            time_str TEXT NOT NULL,
            wse_m REAL NOT NULL,
            width_m REAL,
            slope REAL,
            PRIMARY KEY (reach_id, time_str)
        );

        CREATE TABLE swot_blind_zones (
            zone_id TEXT PRIMARY KEY,
            name_en TEXT NOT NULL,
            name_kz TEXT NOT NULL,
            basin_code TEXT NOT NULL,
            reason TEXT NOT NULL,
            segment_count INTEGER NOT NULL,
            candidate_site_count INTEGER NOT NULL,
            geom_wkt TEXT NOT NULL
        );

        CREATE TABLE swot_site_audit (
            entity_kind TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            blind_zone INTEGER NOT NULL,
            blind_zone_reason TEXT,
            reach_id TEXT,
            distance_km REAL,
            PRIMARY KEY (entity_kind, entity_id)
        );
        """
    )


def _summarize_profile(profile: str, sites: list[CandidateSite]) -> dict[str, Any]:
    if not sites:
        return {
            "profile": profile,
            "site_count": 0,
            "cascade_backbone_count": 0,
            "total_power_mw": 0.0,
            "total_annual_energy_gwh": 0.0,
            "total_annual_energy_twh": 0.0,
            "weighted_lcoe_usd_mwh": 0.0,
            "median_lcoe_usd_mwh": 0.0,
            "mean_net_head_m": 0.0,
            "pelton_count": 0,
            "turgo_count": 0,
            "francis_count": 0,
            "kaplan_count": 0,
        }
    total_mw = sum(s.hydraulics.power_mw for s in sites)
    total_gwh = sum(s.hydraulics.annual_energy_gwh for s in sites)
    weighted_lcoe = (
        sum(s.economics.lcoe_usd_mwh * s.hydraulics.annual_energy_gwh for s in sites)
        / total_gwh
        if total_gwh > 0.0
        else 0.0
    )
    median_lcoe = statistics.median(s.economics.lcoe_usd_mwh for s in sites)
    mean_head = sum(s.hydraulics.net_head_m for s in sites) / len(sites)
    bb_count = len({s.backbone_id for s in sites})
    counts = defaultdict(int)
    for s in sites:
        counts[s.hydraulics.turbine_class] += 1
    return {
        "profile": profile,
        "site_count": len(sites),
        "cascade_backbone_count": bb_count,
        "total_power_mw": round(total_mw, 3),
        "total_annual_energy_gwh": round(total_gwh, 3),
        "total_annual_energy_twh": round(total_gwh / 1000.0, 4),
        "weighted_lcoe_usd_mwh": round(weighted_lcoe, 2),
        "median_lcoe_usd_mwh": round(median_lcoe, 2),
        "mean_net_head_m": round(mean_head, 2),
        "pelton_count": counts["Pelton"],
        "turgo_count": counts["Turgo"],
        "francis_count": counts["Francis"],
        "kaplan_count": counts["Kaplan"],
    }


def write_catalog_sqlite(
    segments: list[RiverSegment],
    plants: list[ExistingPlant],
    output_path: Path,
    source_mode: str,
    online_swot: bool = False,
) -> dict[str, Any]:
    """Run cascade DP optimization for all 3 profiles and write compact SQLite catalog."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_suffix(".sqlite.tmp")
    if tmp_path.exists():
        tmp_path.unlink()

    by_backbone: dict[int, list[RiverSegment]] = defaultdict(list)
    for seg in segments:
        by_backbone[seg.backbone_id].append(seg)

    sites_by_profile: dict[str, list[CandidateSite]] = {p: [] for p in OPTIMIZATION_PROFILES}
    for bb_id in sorted(by_backbone):
        bb_segs = by_backbone[bb_id]
        for profile in OPTIMIZATION_PROFILES:
            sites_by_profile[profile].extend(
                optimize_backbone_cascades(bb_segs, profile=profile)
            )

    conn = sqlite3.connect(tmp_path)
    _create_catalog_schema(conn)

    meta_rows = [
        ("schema_version", SCHEMA_VERSION),
        ("country_code", "KAZ"),
        ("source_mode", source_mode),
        ("built_at_utc", datetime.now(timezone.utc).isoformat()),
        ("boku_record_id", str(ZENODO_SOURCES["boku_hydro4u"].record_id)),
        ("boku_sha256", ZENODO_SOURCES["boku_hydro4u"].sha256),
        ("hpca_record_id", str(ZENODO_SOURCES["hp_ca"].record_id)),
        ("hpca_sha256", ZENODO_SOURCES["hp_ca"].sha256),
        ("economics_basis", PREFEASIBILITY_BASIS),
        ("kz_res_tariff_usd_mwh", str(KZ_RES_TARIFF_USD_MWH)),
        ("wacc", str(DEFAULT_WACC)),
        ("lifetime_yr", str(DEFAULT_LIFETIME_YR)),
    ]
    conn.executemany("INSERT INTO catalog_metadata VALUES (?, ?)", meta_rows)

    conn.executemany(
        """
        INSERT INTO river_segments VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        )
        """,
        [
            (
                s.segment_id, s.backbone_id, s.backbone_seq, s.reach_id, s.reach_seq,
                s.stream_order, s.segment_length_m, s.elevation_up_m, s.elevation_down_m,
                s.head_segment_m, s.avg_slope_reach, s.q_avg_m3s, s.q_min_m3s, s.q_max_m3s,
                s.svi, s.q_design_m3s, s.eco_flow_m3s, s.spillrate_q30,
                s.p_theoretical_kwh, s.p_technical_kwh, s.p_technical_eco_flow_kwh,
                s.lake_presence, s.glacier_presence, s.hp_zone,
                s.landslide_susceptibility_class, s.peak_ground_acceleration_class,
                s.ecological_sensitivity_class, s.dist2road_km, s.dist2population_km,
                s.exploitability, s.geomorphological_sustainability, s.ecological_sustainability,
                s.start_lon, s.start_lat, s.end_lon, s.end_lat, s.mid_lon, s.mid_lat,
                s.geom_wkt,
            )
            for s in segments
        ],
    )

    conn.executemany(
        """
        INSERT INTO existing_plants VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        )
        """,
        [
            (
                p.feature_id, p.name, p.alt_name, p.river_name, p.basin_name,
                p.reservoir_name, p.cascade_name, p.country_1, p.country_2,
                p.operational_status, p.operator, p.latitude, p.longitude,
                p.location_quality, p.year_of_commissioning, p.design_capacity_mw,
                p.planned_increase_mw, p.annual_generation_gwh, p.dam_height_m,
                p.hydraulic_head_m, p.reservoir_capacity_mcm, p.classification_capacity,
                p.classification_storage, p.classification_powerhouse,
                p.classification_head, p.classification_purpose,
                p.online_link, p.additional_info,
            )
            for p in plants
        ],
    )

    profile_summaries: dict[str, Any] = {}
    for profile in OPTIMIZATION_PROFILES:
        sites = sites_by_profile[profile]
        conn.executemany(
            """
            INSERT INTO candidate_sites VALUES (
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            )
            """,
            [
                (
                    s.site_id, s.profile, s.backbone_id, s.subchain_index, s.cascade_order,
                    s.start_seq, s.end_seq, s.segment_count,
                    s.intake_lon, s.intake_lat, s.powerhouse_lon, s.powerhouse_lat,
                    s.elevation_intake_m, s.elevation_powerhouse_m, s.conveyance_length_m,
                    s.hydraulics.gross_head_m, s.hydraulics.friction_loss_m, s.hydraulics.net_head_m,
                    s.hydraulics.q_design_m3s, s.hydraulics.eco_flow_m3s, s.hydraulics.q_turbine_m3s,
                    s.q_avg_m3s, s.q_min_m3s, s.q_max_m3s, s.svi,
                    s.hydraulics.power_mw, s.hydraulics.capacity_factor, s.hydraulics.annual_energy_gwh,
                    s.hydraulics.turbine_class, s.feasibility_risk_score, s.risk_class,
                    s.max_landslide_class, s.max_pga_class, s.max_ecological_class,
                    s.dist2road_km, s.dist2population_km, 1 if s.strict_boku_eligible else 0,
                    s.economics.capex_usd, s.economics.capex_per_kw, s.economics.opex_usd_yr,
                    s.economics.wacc, s.economics.lifetime_yr, s.economics.lcoe_usd_mwh,
                    s.economics.tariff_usd_mwh, s.economics.simple_payback_yr,
                    1 if s.economics.is_prefeasibility_estimate else 0,
                    s.economics.economics_basis,
                )
                for s in sites
            ],
        )

        seg_rows = []
        for s in sites:
            for offset, seg_id in enumerate(s.segment_ids):
                seg_rows.append(
                    (profile, s.site_id, seg_id, s.backbone_id, s.start_seq + offset)
                )
        conn.executemany(
            "INSERT INTO candidate_site_segments VALUES (?, ?, ?, ?, ?)",
            seg_rows,
        )

        summary = _summarize_profile(profile, sites)
        profile_summaries[profile] = summary
        conn.execute(
            """
            INSERT INTO profile_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                summary["profile"],
                summary["site_count"],
                summary["cascade_backbone_count"],
                summary["total_power_mw"],
                summary["total_annual_energy_gwh"],
                summary["total_annual_energy_twh"],
                summary["weighted_lcoe_usd_mwh"],
                summary["median_lcoe_usd_mwh"],
                summary["mean_net_head_m"],
                summary["pelton_count"],
                summary["turgo_count"],
                summary["francis_count"],
                summary["kaplan_count"],
            ),
        )

    # 68-plant ground-truth validation & NASA SWOT Hydrocron audit (#88)
    validation_report = run_validation_benchmark(segments, plants)
    all_sites_flat = [s for p in OPTIMIZATION_PROFILES for s in sites_by_profile[p]]
    swot_audit = run_swot_audit(
        segments=segments,
        sites=all_sites_flat,
        plants=plants,
        online=online_swot,
    )

    val_summary_rows = []
    for scope, scope_data in validation_report["summary"].items():
        for metric_name in ("capacity_mw", "annual_generation_gwh", "hydraulic_head_m"):
            m = scope_data[metric_name]
            val_summary_rows.append(
                (
                    scope,
                    metric_name,
                    scope_data["plant_count"],
                    scope_data["matched_count"],
                    m["n_valid"],
                    m["n_evaluated"],
                    m["mae"],
                    m["mape_pct"],
                    m["bias"],
                    m["median_abs_error"],
                    m["r2"],
                )
            )
    conn.executemany(
        "INSERT INTO validation_summary VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        val_summary_rows,
    )

    conn.executemany(
        """
        INSERT INTO validation_residuals VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        )
        """,
        [
            (
                r["feature_id"], r["name"], r["river_name"], r["basin_name"],
                r["operational_status"], r["latitude"], r["longitude"], r["typology"],
                1 if r["matched"] else 0, r["match_status"], r["matched_segment_id"],
                r["matched_backbone_id"], r["match_distance_km"],
                r["actual_capacity_mw"], r["pred_capacity_mw"], r["residual_capacity_mw"],
                r["actual_generation_gwh"], r["pred_generation_gwh"], r["residual_generation_gwh"],
                r["actual_head_m"], r["pred_head_m"], r["residual_head_m"],
            )
            for r in validation_report["residuals"]
        ],
    )

    conn.executemany(
        """
        INSERT INTO swot_reaches VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        )
        """,
        [
            (
                r["reach_id"], r["river_name"], r["station_label"], r["basin_code"],
                r["center_lon"], r["center_lat"], r["pass_count"], r["valid_pass_count"],
                r["first_obs_utc"], r["last_obs_utc"], r["mean_wse_m"], r["min_wse_m"],
                r["max_wse_m"], r["mean_width_m"], r["mean_slope"], r["data_source"],
                r["geom_wkt"],
            )
            for r in swot_audit["reaches"]
        ],
    )
    conn.executemany(
        "INSERT OR REPLACE INTO swot_observations VALUES (?, ?, ?, ?, ?)",
        [
            (o["reach_id"], o["time_str"], o["wse_m"], o["width_m"], o["slope"])
            for o in swot_audit["observations"]
        ],
    )
    conn.executemany(
        "INSERT INTO swot_blind_zones VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                z["zone_id"], z["name_en"], z["name_kz"], z["basin_code"],
                z["reason"], z["segment_count"], z["candidate_site_count"], z["geom_wkt"],
            )
            for z in swot_audit["blind_zones"]
        ],
    )
    conn.executemany(
        "INSERT OR REPLACE INTO swot_site_audit VALUES (?, ?, ?, ?, ?, ?)",
        [
            (
                a["entity_kind"], a["entity_id"], 1 if a["blind_zone"] else 0,
                a["blind_zone_reason"], a["reach_id"], a["distance_km"],
            )
            for a in swot_audit["site_audits"]
        ],
    )

    conn.executescript(
        """
        CREATE INDEX idx_segments_backbone ON river_segments(backbone_id, backbone_seq);
        CREATE INDEX idx_sites_profile_backbone ON candidate_sites(profile, backbone_id, cascade_order);
        CREATE INDEX idx_sites_profile_energy ON candidate_sites(profile, annual_energy_gwh DESC);
        CREATE INDEX idx_site_segments_site ON candidate_site_segments(site_id);
        CREATE INDEX idx_swot_obs_reach ON swot_observations(reach_id, time_str);
        """
    )
    conn.commit()
    conn.close()
    tmp_path.replace(output_path)

    return {
        "catalog_path": str(output_path),
        "source_mode": source_mode,
        "segment_count": len(segments),
        "backbone_count": len(by_backbone),
        "existing_plant_count": len(plants),
        "profiles": profile_summaries,
        "validation": {
            "completeness": validation_report["completeness"],
            "summary": validation_report["summary"],
        },
        "swot": swot_audit["summary"],
    }


def build_catalog_from_gpkg(
    boku_gpkg: Path,
    hpca_gpkg: Path,
    output_path: Path,
    online_swot: bool = False,
) -> dict[str, Any]:
    segments = load_segments_from_gpkg(boku_gpkg)
    plants = load_existing_plants_from_gpkg(hpca_gpkg)
    return write_catalog_sqlite(
        segments,
        plants,
        output_path,
        source_mode="zenodo",
        online_swot=online_swot,
    )


def build_catalog_from_fixture(
    fixture_path: Path,
    output_path: Path,
) -> dict[str, Any]:
    raw = json.loads(fixture_path.read_text(encoding="utf-8"))
    segments = [RiverSegment(**item) for item in raw["river_segments"]]
    plants = [
        ExistingPlant(
            feature_id=str(item["feature_id"]),
            name=str(item["name"]),
            alt_name=_clean_text(item.get("alt_name")),
            river_name=_clean_text(item.get("river_name")),
            basin_name=_clean_text(item.get("basin_name")),
            reservoir_name=_clean_text(item.get("reservoir_name")),
            cascade_name=_clean_text(item.get("cascade_name")),
            country_1=str(item.get("country_1", "Kazakhstan")),
            country_2=_clean_text(item.get("country_2")),
            operational_status=_clean_int(item.get("operational_status")),
            operator=_clean_text(item.get("operator")),
            latitude=_clean_float(item.get("latitude")),
            longitude=_clean_float(item.get("longitude")),
            location_quality=_clean_int(item.get("location_quality")),
            year_of_commissioning=_clean_int(
                item.get("year_of_commissioning"), zero_as_null=True
            ),
            design_capacity_mw=_clean_float(item.get("design_capacity_mw")),
            planned_increase_mw=_clean_float(item.get("planned_increase_mw")),
            annual_generation_gwh=_clean_float(item.get("annual_generation_gwh")),
            dam_height_m=_clean_float(item.get("dam_height_m")),
            hydraulic_head_m=_clean_float(item.get("hydraulic_head_m")),
            reservoir_capacity_mcm=_clean_float(item.get("reservoir_capacity_mcm")),
            classification_capacity=_clean_int(item.get("classification_capacity")),
            classification_storage=_clean_int(item.get("classification_storage")),
            classification_powerhouse=_clean_int(item.get("classification_powerhouse")),
            classification_head=_clean_int(item.get("classification_head")),
            classification_purpose=_clean_int(item.get("classification_purpose")),
            online_link=_clean_text(item.get("online_link")),
            additional_info=_clean_text(item.get("additional_info")),
        )
        for item in raw["existing_plants"]
    ]
    return write_catalog_sqlite(segments, plants, output_path, source_mode="offline_fixture")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Build Kazakhstan Hydro SQLite catalog and verify hard invariants."
    )
    parser.add_argument(
        "--raw-dir",
        type=Path,
        default=DEFAULT_RAW_DIR,
        help="Directory for downloaded Zenodo GeoPackages (gitignored).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT_PATH,
        help="Output SQLite catalog path.",
    )
    parser.add_argument(
        "--fixture",
        type=Path,
        default=None,
        help="Build from an offline JSON fixture instead of Zenodo GeoPackages.",
    )
    parser.add_argument(
        "--skip-download",
        action="store_true",
        help="Use existing GeoPackages in --raw-dir without contacting Zenodo.",
    )
    parser.add_argument(
        "--online-swot",
        action="store_true",
        help="Query live NASA SWOT Hydrocron API during build (degrades gracefully if offline).",
    )
    parser.add_argument(
        "--verify",
        action="store_true",
        help="Run hard invariant checks on the generated catalog.",
    )
    args = parser.parse_args(argv)

    if args.fixture is not None:
        summary = build_catalog_from_fixture(args.fixture, args.output)
    else:
        if args.skip_download:
            boku_path = args.raw_dir / ZENODO_SOURCES["boku_hydro4u"].filename
            hpca_path = args.raw_dir / ZENODO_SOURCES["hp_ca"].filename
        else:
            paths = ensure_zenodo_downloads(args.raw_dir)
            boku_path = paths["boku_hydro4u"]
            hpca_path = paths["hp_ca"]
        summary = build_catalog_from_gpkg(
            boku_path,
            hpca_path,
            args.output,
            online_swot=args.online_swot,
        )

    print(json.dumps(summary, indent=2))

    if args.verify:
        report = verify_catalog_invariants(args.output)
        if not report.ok:
            print(json.dumps(report.to_dict(), indent=2), file=sys.stderr)
            return 1
        print(
            f"invariants: ok ({report.segment_count} segments, "
            f"{report.backbone_count} backbones, {report.existing_plant_count} plants, "
            f"0 violations)"
        )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
