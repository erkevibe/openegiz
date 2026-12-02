"""Storage repository for OpenEgiz Hydro Portal (PostGIS in Compose, SQLite in standalone/offline mode)."""

from __future__ import annotations

import math
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from examples.hydro.pipeline.optimizer import OPTIMIZATION_PROFILES
from examples.hydro.pipeline.validation import RESOLUTION_CEILING_NOTE
from examples.hydro.portal.basins import BASIN_CODES, BASIN_LABELS, classify_basin
from examples.hydro.portal.loader import build_head_curtain_polygon_wkt


@dataclass(frozen=True)
class SiteFilters:
    profile: str = "max_sustainable_energy"
    basin: str | None = None
    min_power_mw: float | None = None
    min_head_m: float | None = None
    max_head_m: float | None = None
    max_lcoe: float | None = None
    risk_class: str | None = None
    strict_only: bool = False
    swot_visibility: str | None = None
    backbone_id: int | None = None
    limit: int = 200
    offset: int = 0


class HydroRepository(Protocol):
    backend_name: str

    def get_summary(self) -> dict[str, Any]: ...

    def list_candidate_sites(self, filters: SiteFilters) -> dict[str, Any]: ...

    def get_site_passport(self, site_id: str) -> dict[str, Any] | None: ...

    def list_existing_plants(
        self,
        basin: str | None = None,
        status: int | None = None,
        search: str | None = None,
    ) -> dict[str, Any]: ...

    def get_plant_passport(self, feature_id: str) -> dict[str, Any] | None: ...

    def list_backbones(
        self,
        profile: str = "max_sustainable_energy",
        basin: str | None = None,
        limit: int = 30,
    ) -> list[dict[str, Any]]: ...

    def get_river_backbone_profile(
        self,
        backbone_id: int,
        profile: str = "max_sustainable_energy",
    ) -> dict[str, Any] | None: ...

    def get_geojson_layer(
        self,
        layer: str,
        filters: SiteFilters,
    ) -> dict[str, Any]: ...

    def get_validation_report(self) -> dict[str, Any]: ...

    def list_swot_reaches(self) -> dict[str, Any]: ...

    def get_swot_reach(self, reach_id: str) -> dict[str, Any] | None: ...

    def update_swot_reach_observations(
        self,
        reach_id: str,
        parsed: dict[str, Any],
        data_source: str,
    ) -> dict[str, Any] | None: ...
    def set_site_thing_id(self, site_id: str, thing_id: str) -> bool: ...

    def set_plant_thing_id(self, feature_id: str, thing_id: str) -> bool: ...

    def list_linked_twins(self) -> list[dict[str, Any]]: ...


def _exclusion_reasons(seg: dict[str, Any]) -> list[str]:
    reasons: list[str] = []
    if seg["ecological_sensitivity_class"] == 3:
        reasons.append("ecological_no_go")
    if seg["lake_presence"] != 0:
        reasons.append("lake")
    if seg["glacier_presence"] != 0:
        reasons.append("glacier")
    if seg["hp_zone"] != 0:
        reasons.append("hp_zone")
    return reasons


def _parse_wkt_polygon_coords(wkt: str) -> list[list[list[float]]]:
    inner = wkt[len("POLYGON((") : -2]
    ring: list[list[float]] = []
    for pair in inner.split(","):
        x_s, y_s = pair.strip().split()
        ring.append([float(x_s), float(y_s)])
    return [ring]


def _parse_wkt_linestring_coords(wkt: str) -> list[list[float]]:
    text = wkt.strip()
    if text.startswith("MULTILINESTRING(("):
        first_part = text[len("MULTILINESTRING((") :].split("),")[0].rstrip(")")
    elif text.startswith("LINESTRING("):
        first_part = text[len("LINESTRING(") : -1]
    else:
        return []
    coords: list[list[float]] = []
    for pair in first_part.split(","):
        parts = pair.strip().split()
        if len(parts) >= 2:
            coords.append([float(parts[0]), float(parts[1])])
    return coords


def _assemble_backbone_profile(
    backbone_id: int,
    profile: str,
    raw_segments: list[dict[str, Any]],
    raw_sites: list[dict[str, Any]],
    site_segment_map: dict[str, list[int]],
) -> dict[str, Any]:
    """Build synchronized elevation x km longitudinal profile with cascade steps & exclusion bands."""
    cum_km = 0.0
    segments_out: list[dict[str, Any]] = []
    seg_dist_by_id: dict[int, tuple[float, float]] = {}
    excluded_ranges: list[dict[str, Any]] = []
    active_excl: dict[str, Any] | None = None

    max_elev = -math.inf
    min_elev = math.inf

    for seg in raw_segments:
        length_km = max(0.05, float(seg["segment_length_m"]) / 1000.0)
        dist_start = round(cum_km, 3)
        dist_end = round(cum_km + length_km, 3)
        dist_mid = round(cum_km + length_km * 0.5, 3)
        cum_km += length_km

        elev_up = float(seg["elevation_up_m"])
        elev_down = float(seg["elevation_down_m"])
        max_elev = max(max_elev, elev_up, elev_down)
        min_elev = min(min_elev, elev_up, elev_down)

        reasons = _exclusion_reasons(seg)
        is_excluded = len(reasons) > 0
        seg_dist_by_id[int(seg["segment_id"])] = (dist_start, dist_end)

        segments_out.append(
            {
                "segment_id": int(seg["segment_id"]),
                "backbone_seq": int(seg["backbone_seq"]),
                "dist_start_km": dist_start,
                "dist_end_km": dist_end,
                "dist_mid_km": dist_mid,
                "elevation_up_m": round(elev_up, 2),
                "elevation_down_m": round(elev_down, 2),
                "head_segment_m": round(float(seg["head_segment_m"]), 2),
                "q_avg_m3s": round(float(seg["q_avg_m3s"]), 3),
                "q_design_m3s": round(float(seg["q_design_m3s"]), 3),
                "eco_flow_m3s": round(float(seg["eco_flow_m3s"]), 3),
                "mid_lon": float(seg["mid_lon"]),
                "mid_lat": float(seg["mid_lat"]),
                "is_excluded": is_excluded,
                "exclusion_reasons": reasons,
            }
        )

        if is_excluded:
            primary_reason = reasons[0]
            if active_excl is not None and active_excl["reason"] == primary_reason:
                active_excl["dist_end_km"] = dist_end
                active_excl["segment_count"] += 1
            else:
                if active_excl is not None:
                    excluded_ranges.append(active_excl)
                active_excl = {
                    "dist_start_km": dist_start,
                    "dist_end_km": dist_end,
                    "reason": primary_reason,
                    "segment_count": 1,
                }
        else:
            if active_excl is not None:
                excluded_ranges.append(active_excl)
                active_excl = None

    if active_excl is not None:
        excluded_ranges.append(active_excl)

    # Map each candidate site to its exact cumulative distance span along the backbone
    seq_to_dist: dict[int, tuple[float, float]] = {
        s["backbone_seq"]: (s["dist_start_km"], s["dist_end_km"]) for s in segments_out
    }
    cascade_steps: list[dict[str, Any]] = []
    for site in raw_sites:
        seg_ids = site_segment_map.get(site["site_id"], [])
        spans = [seg_dist_by_id[sid] for sid in seg_ids if sid in seg_dist_by_id]
        if spans:
            d_start = min(sp[0] for sp in spans)
            d_end = max(sp[1] for sp in spans)
        else:
            s_span = seq_to_dist.get(int(site["start_seq"]), (0.0, 0.0))
            e_span = seq_to_dist.get(int(site["end_seq"]), s_span)
            d_start = min(s_span[0], e_span[0])
            d_end = max(s_span[1], e_span[1])

        cascade_steps.append(
            {
                "site_id": site["site_id"],
                "cascade_order": int(site["cascade_order"]),
                "dist_start_km": round(d_start, 3),
                "dist_end_km": round(d_end, 3),
                "elevation_intake_m": round(float(site["elevation_intake_m"]), 2),
                "elevation_powerhouse_m": round(float(site["elevation_powerhouse_m"]), 2),
                "gross_head_m": round(float(site["gross_head_m"]), 2),
                "net_head_m": round(float(site["net_head_m"]), 2),
                "power_mw": round(float(site["power_mw"]), 3),
                "annual_energy_gwh": round(float(site["annual_energy_gwh"]), 3),
                "lcoe_usd_mwh": round(float(site["lcoe_usd_mwh"]), 2),
                "turbine_class": site["turbine_class"],
                "risk_class": site["risk_class"],
                "strict_boku_eligible": bool(site["strict_boku_eligible"]),
                "intake_lon": float(site["intake_lon"]),
                "intake_lat": float(site["intake_lat"]),
                "powerhouse_lon": float(site["powerhouse_lon"]),
                "powerhouse_lat": float(site["powerhouse_lat"]),
            }
        )

    cascade_steps.sort(key=lambda s: (s["dist_start_km"], s["cascade_order"]))
    mid_seg = raw_segments[len(raw_segments) // 2]
    basin_code = mid_seg.get("basin_code") or classify_basin(
        float(mid_seg["mid_lon"]), float(mid_seg["mid_lat"])
    )

    return {
        "backbone_id": backbone_id,
        "profile": profile,
        "basin_code": basin_code,
        "segment_count": len(segments_out),
        "total_length_km": round(cum_km, 3),
        "max_elevation_m": round(max_elev, 2) if max_elev > -math.inf else 0.0,
        "min_elevation_m": round(min_elev, 2) if min_elev < math.inf else 0.0,
        "center_lon": float(mid_seg["mid_lon"]),
        "center_lat": float(mid_seg["mid_lat"]),
        "segments": segments_out,
        "cascade_steps": cascade_steps,
        "excluded_ranges": excluded_ranges,
    }


def _normalize_site_row(row: dict[str, Any]) -> dict[str, Any]:
    d = dict(row)
    if "basin_code" not in d or not d["basin_code"]:
        mid_lon = (float(d["intake_lon"]) + float(d["powerhouse_lon"])) * 0.5
        mid_lat = (float(d["intake_lat"]) + float(d["powerhouse_lat"])) * 0.5
        d["basin_code"] = classify_basin(mid_lon, mid_lat)
    d["strict_boku_eligible"] = bool(d["strict_boku_eligible"])
    d["is_prefeasibility_estimate"] = bool(d["is_prefeasibility_estimate"])
    if "swot_blind_zone" in d:
        d["swot_blind_zone"] = bool(d["swot_blind_zone"]) if d["swot_blind_zone"] is not None else True
    d.setdefault("thing_id", None)
    return d


def _normalize_plant_row(row: dict[str, Any]) -> dict[str, Any]:
    d = dict(row)
    if "basin_code" not in d or not d["basin_code"]:
        d["basin_code"] = classify_basin(d.get("longitude"), d.get("latitude"), d.get("basin_name"))
    d.setdefault("thing_id", None)
    return d


def _site_matches_filters(site: dict[str, Any], filters: SiteFilters) -> bool:
    if filters.basin and site["basin_code"] != filters.basin:
        return False
    if filters.min_power_mw is not None and float(site["power_mw"]) < filters.min_power_mw:
        return False
    if filters.min_head_m is not None and float(site["net_head_m"]) < filters.min_head_m:
        return False
    if filters.max_head_m is not None and float(site["net_head_m"]) > filters.max_head_m:
        return False
    if filters.max_lcoe is not None and float(site["lcoe_usd_mwh"]) > filters.max_lcoe:
        return False
    if filters.risk_class and site["risk_class"] != filters.risk_class:
        return False
    if filters.strict_only and not site["strict_boku_eligible"]:
        return False
    if filters.swot_visibility == "observed" and site.get("swot_blind_zone", True):
        return False
    if filters.swot_visibility == "blind_zone" and not site.get("swot_blind_zone", True):
        return False
    if filters.backbone_id is not None and int(site["backbone_id"]) != filters.backbone_id:
        return False
    return True


def _assemble_validation_report(
    summary_rows: list[dict[str, Any]],
    residual_rows: list[dict[str, Any]],
) -> dict[str, Any]:
    residuals = []
    for r in residual_rows:
        d = dict(r)
        d["matched"] = bool(d["matched"])
        residuals.append(d)

    summary: dict[str, dict[str, Any]] = {}
    for r in summary_rows:
        scope = r["scope"]
        scope_entry = summary.setdefault(
            scope,
            {
                "plant_count": int(r["plant_count"]),
                "matched_count": int(r["matched_count"]),
            },
        )
        scope_entry[r["metric"]] = {
            "n_valid": int(r["n_valid"]),
            "n_evaluated": int(r["n_evaluated"]),
            "mae": r["mae"],
            "mape_pct": r["mape_pct"],
            "bias": r["bias"],
            "median_abs_error": r["median_abs_error"],
            "r2": r["r2"],
        }

    completeness = {
        "total_plants": len(residuals),
        "with_coordinates": sum(
            1 for r in residuals if r["latitude"] is not None and r["longitude"] is not None
        ),
        "matched_plants": sum(1 for r in residuals if r["matched"]),
        "valid_capacity": sum(1 for r in residuals if r["actual_capacity_mw"] is not None),
        "valid_generation": sum(1 for r in residuals if r["actual_generation_gwh"] is not None),
        "valid_head": sum(1 for r in residuals if r["actual_head_m"] is not None),
    }
    return {
        "completeness": completeness,
        "methodology_note": RESOLUTION_CEILING_NOTE,
        "summary": summary,
        "residuals": residuals,
    }


class SqliteHydroRepository:
    """Zero-dependency SQLite repository for standalone mode and offline CI tests."""

    backend_name = "sqlite"

    def __init__(self, sqlite_path: Path) -> None:
        self.sqlite_path = Path(sqlite_path)
        if not self.sqlite_path.exists():
            raise FileNotFoundError(f"SQLite catalog not found: {self.sqlite_path}")

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.sqlite_path)
        conn.row_factory = sqlite3.Row
        return conn

    def get_summary(self) -> dict[str, Any]:
        with self._connect() as conn:
            metadata = {
                r["key"]: r["value"]
                for r in conn.execute("SELECT key, value FROM catalog_metadata")
            }
            seg_count, bb_count = conn.execute(
                "SELECT COUNT(*), COUNT(DISTINCT backbone_id) FROM river_segments"
            ).fetchone()
            plant_count = conn.execute("SELECT COUNT(*) FROM existing_plants").fetchone()[0]
            profiles = [
                dict(r)
                for r in conn.execute("SELECT * FROM profile_summaries ORDER BY profile")
            ]

            basin_counts = {code: 0 for code in BASIN_CODES}
            for r in conn.execute(
                "SELECT intake_lon, intake_lat, powerhouse_lon, powerhouse_lat "
                "FROM candidate_sites WHERE profile = 'max_sustainable_energy'"
            ):
                code = classify_basin(
                    (r["intake_lon"] + r["powerhouse_lon"]) * 0.5,
                    (r["intake_lat"] + r["powerhouse_lat"]) * 0.5,
                )
                basin_counts[code] = basin_counts.get(code, 0) + 1

            basins = [
                {
                    "code": code,
                    "label_en": BASIN_LABELS[code]["en"],
                    "label_kz": BASIN_LABELS[code]["kz"],
                    "candidate_site_count": basin_counts.get(code, 0),
                }
                for code in BASIN_CODES
            ]
            return {
                "backend": self.backend_name,
                "metadata": metadata,
                "counts": {
                    "river_segments": int(seg_count),
                    "river_backbones": int(bb_count),
                    "existing_plants": int(plant_count),
                },
                "profiles": profiles,
                "basins": basins,
            }

    def list_candidate_sites(self, filters: SiteFilters) -> dict[str, Any]:
        with self._connect() as conn:
            if self._has_table(conn, "swot_site_audit"):
                rows = conn.execute(
                    """
                    SELECT cs.*, COALESCE(ssa.blind_zone, 1) AS swot_blind_zone
                    FROM candidate_sites cs
                    LEFT JOIN swot_site_audit ssa
                      ON ssa.entity_kind = 'candidate_site' AND ssa.entity_id = cs.site_id
                    WHERE cs.profile = ?
                    ORDER BY cs.annual_energy_gwh DESC
                    """,
                    (filters.profile,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT *, 1 AS swot_blind_zone FROM candidate_sites WHERE profile = ? ORDER BY annual_energy_gwh DESC",
                    (filters.profile,),
                ).fetchall()
        matched = []
        total_power = 0.0
        total_energy = 0.0
        for row in rows:
            site = _normalize_site_row(dict(row))
            if _site_matches_filters(site, filters):
                matched.append(site)
                total_power += float(site["power_mw"])
                total_energy += float(site["annual_energy_gwh"])

        page = matched[filters.offset : filters.offset + filters.limit]
        return {
            "profile": filters.profile,
            "total_matching": len(matched),
            "total_power_mw": round(total_power, 3),
            "total_annual_energy_gwh": round(total_energy, 3),
            "limit": filters.limit,
            "offset": filters.offset,
            "sites": page,
        }

    def get_site_passport(self, site_id: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM candidate_sites WHERE site_id = ?", (site_id,)
            ).fetchone()
            if row is None:
                return None
            site = _normalize_site_row(dict(row))
            seg_rows = conn.execute(
                "SELECT segment_id FROM candidate_site_segments WHERE site_id = ? ORDER BY backbone_seq",
                (site_id,),
            ).fetchall()
            bb_row = conn.execute(
                "SELECT COUNT(*) AS cnt, COALESCE(MAX(glacier_presence), 0) AS gp FROM river_segments WHERE backbone_id = ?",
                (site["backbone_id"],),
            ).fetchone()
            bb_count = int(bb_row["cnt"])
            glacier_presence = int(bb_row["gp"] or 0)
            swot_info = self._lookup_entity_swot(conn, "candidate_site", site_id)
        return {
            "kind": "candidate_site",
            **site,
            "glacier_presence": glacier_presence,
            "segment_ids": [int(r["segment_id"]) for r in seg_rows],
            "backbone_segment_count": bb_count,
            "swot": swot_info,
            "twin": {"thing_id": site["thing_id"], "promoted": site["thing_id"] is not None},
        }

    def list_existing_plants(
        self,
        basin: str | None = None,
        status: int | None = None,
        search: str | None = None,
    ) -> dict[str, Any]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM existing_plants ORDER BY COALESCE(design_capacity_mw, 0) DESC, name ASC"
            ).fetchall()
        plants = []
        q = search.strip().lower() if search else None
        for r in rows:
            p = _normalize_plant_row(dict(r))
            if basin and p["basin_code"] != basin:
                continue
            if status is not None and p.get("operational_status") != status:
                continue
            if q and q not in (p.get("name") or "").lower() and q not in (p.get("river_name") or "").lower():
                continue
            plants.append(p)
        return {"total": len(plants), "plants": plants}

    def get_plant_passport(self, feature_id: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM existing_plants WHERE feature_id = ?", (feature_id,)
            ).fetchone()
            if row is None:
                return None
            plant = _normalize_plant_row(dict(row))
            validation_row = self._lookup_plant_validation(conn, feature_id)
            swot_info = self._lookup_entity_swot(conn, "existing_plant", feature_id)
        return {
            "kind": "existing_plant",
            **plant,
            "validation": validation_row,
            "swot": swot_info,
            "twin": {"thing_id": plant["thing_id"], "promoted": plant["thing_id"] is not None},
        }

    def list_backbones(
        self,
        profile: str = "max_sustainable_energy",
        basin: str | None = None,
        limit: int = 30,
    ) -> list[dict[str, Any]]:
        with self._connect() as conn:
            site_rows = conn.execute(
                """
                SELECT backbone_id,
                       COUNT(*) AS site_count,
                       SUM(power_mw) AS total_power_mw,
                       SUM(annual_energy_gwh) AS total_annual_energy_gwh,
                       AVG(intake_lon) AS center_lon,
                       AVG(intake_lat) AS center_lat,
                       MAX(elevation_intake_m) AS max_elevation_m,
                       MIN(elevation_powerhouse_m) AS min_elevation_m
                FROM candidate_sites
                WHERE profile = ?
                GROUP BY backbone_id
                ORDER BY total_annual_energy_gwh DESC
                """,
                (profile,),
            ).fetchall()

            results: list[dict[str, Any]] = []
            for r in site_rows:
                b_code = classify_basin(float(r["center_lon"]), float(r["center_lat"]))
                if basin and b_code != basin:
                    continue
                seg_meta = conn.execute(
                    """
                    SELECT COUNT(*) AS seg_count,
                           SUM(segment_length_m) / 1000.0 AS total_length_km,
                           MAX(elevation_up_m) AS max_elev,
                           MIN(elevation_down_m) AS min_elev
                    FROM river_segments
                    WHERE backbone_id = ?
                    """,
                    (r["backbone_id"],),
                ).fetchone()
                results.append(
                    {
                        "backbone_id": int(r["backbone_id"]),
                        "basin_code": b_code,
                        "site_count": int(r["site_count"]),
                        "segment_count": int(seg_meta["seg_count"]),
                        "total_length_km": round(float(seg_meta["total_length_km"] or 0.0), 2),
                        "total_power_mw": round(float(r["total_power_mw"]), 3),
                        "total_annual_energy_gwh": round(float(r["total_annual_energy_gwh"]), 3),
                        "max_elevation_m": round(float(seg_meta["max_elev"] or 0.0), 1),
                        "min_elevation_m": round(float(seg_meta["min_elev"] or 0.0), 1),
                        "center_lon": float(r["center_lon"]),
                        "center_lat": float(r["center_lat"]),
                    }
                )
                if len(results) >= limit:
                    break
        return results

    def get_river_backbone_profile(
        self,
        backbone_id: int,
        profile: str = "max_sustainable_energy",
    ) -> dict[str, Any] | None:
        with self._connect() as conn:
            seg_rows = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM river_segments WHERE backbone_id = ? ORDER BY backbone_seq ASC",
                    (backbone_id,),
                ).fetchall()
            ]
            if not seg_rows:
                return None
            site_rows = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT * FROM candidate_sites
                    WHERE backbone_id = ? AND profile = ?
                    ORDER BY cascade_order ASC
                    """,
                    (backbone_id, profile),
                ).fetchall()
            ]
            seg_map: dict[str, list[int]] = {}
            for r in conn.execute(
                """
                SELECT site_id, segment_id
                FROM candidate_site_segments
                WHERE backbone_id = ? AND profile = ?
                ORDER BY backbone_seq ASC
                """,
                (backbone_id, profile),
            ).fetchall():
                seg_map.setdefault(r["site_id"], []).append(int(r["segment_id"]))
        return _assemble_backbone_profile(backbone_id, profile, seg_rows, site_rows, seg_map)

    def get_geojson_layer(self, layer: str, filters: SiteFilters) -> dict[str, Any]:
        features: list[dict[str, Any]] = []
        if layer == "existing_plants":
            plants = self.list_existing_plants(basin=filters.basin)["plants"]
            for p in plants:
                if p["longitude"] is None or p["latitude"] is None:
                    continue
                features.append(
                    {
                        "type": "Feature",
                        "geometry": {
                            "type": "Point",
                            "coordinates": [float(p["longitude"]), float(p["latitude"])],
                        },
                        "properties": {
                            "feature_id": p["feature_id"],
                            "name": p["name"],
                            "basin_code": p["basin_code"],
                            "design_capacity_mw": p["design_capacity_mw"],
                            "annual_generation_gwh": p["annual_generation_gwh"],
                            "hydraulic_head_m": p["hydraulic_head_m"],
                            "operational_status": p["operational_status"],
                        },
                    }
                )
        elif layer in ("candidate_sites", "candidate_site_curtains"):
            sites_resp = self.list_candidate_sites(
                SiteFilters(
                    profile=filters.profile,
                    basin=filters.basin,
                    min_power_mw=filters.min_power_mw,
                    min_head_m=filters.min_head_m,
                    max_head_m=filters.max_head_m,
                    max_lcoe=filters.max_lcoe,
                    risk_class=filters.risk_class,
                    strict_only=filters.strict_only,
                    swot_visibility=filters.swot_visibility,
                    backbone_id=filters.backbone_id,
                    limit=min(filters.limit, 1500),
                    offset=0,
                )
            )
            for s in sites_resp["sites"]:
                props = {
                    "site_id": s["site_id"],
                    "profile": s["profile"],
                    "backbone_id": s["backbone_id"],
                    "basin_code": s["basin_code"],
                    "gross_head_m": s["gross_head_m"],
                    "net_head_m": s["net_head_m"],
                    "power_mw": s["power_mw"],
                    "annual_energy_gwh": s["annual_energy_gwh"],
                    "lcoe_usd_mwh": s["lcoe_usd_mwh"],
                    "risk_class": s["risk_class"],
                    "turbine_class": s["turbine_class"],
                    "strict_boku_eligible": 1 if s["strict_boku_eligible"] else 0,
                    "swot_blind_zone": 1 if s.get("swot_blind_zone", True) else 0,
                }
                if layer == "candidate_site_curtains":
                    wkt = build_head_curtain_polygon_wkt(
                        s["intake_lon"],
                        s["intake_lat"],
                        s["powerhouse_lon"],
                        s["powerhouse_lat"],
                        s["power_mw"],
                    )
                    geom: dict[str, Any] = {
                        "type": "Polygon",
                        "coordinates": _parse_wkt_polygon_coords(wkt),
                    }
                else:
                    geom = {
                        "type": "LineString",
                        "coordinates": [
                            [float(s["intake_lon"]), float(s["intake_lat"])],
                            [float(s["powerhouse_lon"]), float(s["powerhouse_lat"])],
                        ],
                    }
                features.append({"type": "Feature", "geometry": geom, "properties": props})
        elif layer == "river_segments":
            with self._connect() as conn:
                if filters.backbone_id is not None:
                    rows = conn.execute(
                        "SELECT * FROM river_segments WHERE backbone_id = ? ORDER BY backbone_seq",
                        (filters.backbone_id,),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        "SELECT * FROM river_segments ORDER BY q_avg_m3s DESC LIMIT ?",
                        (min(filters.limit, 2500),),
                    ).fetchall()
            for r in rows:
                coords = _parse_wkt_linestring_coords(r["geom_wkt"])
                if len(coords) < 2:
                    coords = [
                        [float(r["start_lon"]), float(r["start_lat"])],
                        [float(r["end_lon"]), float(r["end_lat"])],
                    ]
                features.append(
                    {
                        "type": "Feature",
                        "geometry": {"type": "LineString", "coordinates": coords},
                        "properties": {
                            "segment_id": int(r["segment_id"]),
                            "backbone_id": int(r["backbone_id"]),
                            "q_avg_m3s": float(r["q_avg_m3s"]),
                            "stream_order": int(r["stream_order"]),
                            "head_segment_m": float(r["head_segment_m"]),
                        },
                    }
                )
        elif layer == "swot_reaches":
            for r in self.list_swot_reaches()["reaches"]:
                coords = _parse_wkt_linestring_coords(r.get("geom_wkt") or "")
                if len(coords) < 2:
                    continue
                features.append(
                    {
                        "type": "Feature",
                        "geometry": {"type": "LineString", "coordinates": coords},
                        "properties": {
                            "reach_id": r["reach_id"],
                            "river_name": r["river_name"],
                            "station_label": r["station_label"],
                            "basin_code": r["basin_code"],
                            "pass_count": r["pass_count"],
                            "valid_pass_count": r["valid_pass_count"],
                            "mean_wse_m": r["mean_wse_m"],
                            "mean_width_m": r["mean_width_m"],
                            "mean_slope": r["mean_slope"],
                            "data_source": r["data_source"],
                        },
                    }
                )
        elif layer == "swot_blind_zones":
            for z in self.list_swot_reaches()["blind_zones"]:
                wkt = z.get("geom_wkt") or ""
                if not wkt.startswith("POLYGON(("):
                    continue
                features.append(
                    {
                        "type": "Feature",
                        "geometry": {
                            "type": "Polygon",
                            "coordinates": _parse_wkt_polygon_coords(wkt),
                        },
                        "properties": {
                            "zone_id": z["zone_id"],
                            "name_en": z["name_en"],
                            "name_kz": z["name_kz"],
                            "basin_code": z["basin_code"],
                            "reason": z["reason"],
                            "segment_count": z["segment_count"],
                            "candidate_site_count": z["candidate_site_count"],
                        },
                    }
                )
        return {"type": "FeatureCollection", "features": features}

    def _has_table(self, conn: sqlite3.Connection, table_name: str) -> bool:
        return (
            conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table_name,)
            ).fetchone()
            is not None
        )

    def _lookup_plant_validation(
        self, conn: sqlite3.Connection, feature_id: str
    ) -> dict[str, Any] | None:
        if not self._has_table(conn, "validation_residuals"):
            return None
        row = conn.execute(
            "SELECT * FROM validation_residuals WHERE feature_id = ?", (feature_id,)
        ).fetchone()
        if row is None:
            return None
        d = dict(row)
        d["matched"] = bool(d["matched"])
        return d

    def _lookup_entity_swot(
        self, conn: sqlite3.Connection, entity_kind: str, entity_id: str
    ) -> dict[str, Any] | None:
        if not self._has_table(conn, "swot_site_audit"):
            return None
        row = conn.execute(
            "SELECT * FROM swot_site_audit WHERE entity_kind = ? AND entity_id = ?",
            (entity_kind, entity_id),
        ).fetchone()
        if row is None:
            return {
                "blind_zone": True,
                "blind_zone_reason": "no_sword_reach_coverage",
                "reach_id": None,
                "distance_km": None,
                "reach": None,
                "observations": [],
            }
        blind_zone = bool(row["blind_zone"])
        reach_id = row["reach_id"]
        reach = None
        observations: list[dict[str, Any]] = []
        if not blind_zone and reach_id and self._has_table(conn, "swot_reaches"):
            r_row = conn.execute(
                "SELECT * FROM swot_reaches WHERE reach_id = ?", (reach_id,)
            ).fetchone()
            if r_row is not None:
                reach = dict(r_row)
                observations = [
                    dict(o)
                    for o in conn.execute(
                        "SELECT reach_id, time_str, wse_m, width_m, slope FROM swot_observations "
                        "WHERE reach_id = ? ORDER BY time_str ASC",
                        (reach_id,),
                    ).fetchall()
                ]
        return {
            "blind_zone": blind_zone,
            "blind_zone_reason": row["blind_zone_reason"],
            "reach_id": reach_id,
            "distance_km": row["distance_km"],
            "reach": reach,
            "observations": observations,
        }

    def get_validation_report(self) -> dict[str, Any]:
        with self._connect() as conn:
            if not self._has_table(conn, "validation_residuals"):
                return _assemble_validation_report([], [])
            summary_rows = [
                dict(r) for r in conn.execute("SELECT * FROM validation_summary").fetchall()
            ]
            residual_rows = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM validation_residuals ORDER BY COALESCE(actual_capacity_mw, 0) DESC, name ASC"
                ).fetchall()
            ]
        return _assemble_validation_report(summary_rows, residual_rows)

    def list_swot_reaches(self) -> dict[str, Any]:
        with self._connect() as conn:
            if not self._has_table(conn, "swot_reaches"):
                return {"reaches": [], "blind_zones": [], "summary": {}}
            reaches = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM swot_reaches ORDER BY basin_code, river_name, reach_id"
                ).fetchall()
            ]
            blind_zones = (
                [
                    dict(z)
                    for z in conn.execute(
                        "SELECT * FROM swot_blind_zones ORDER BY zone_id"
                    ).fetchall()
                ]
                if self._has_table(conn, "swot_blind_zones")
                else []
            )
            site_obs = site_bz = plant_obs = plant_bz = 0
            if self._has_table(conn, "swot_site_audit"):
                for r in conn.execute(
                    "SELECT entity_kind, blind_zone, COUNT(*) AS cnt "
                    "FROM swot_site_audit GROUP BY entity_kind, blind_zone"
                ).fetchall():
                    if r["entity_kind"] == "candidate_site":
                        if r["blind_zone"]:
                            site_bz = int(r["cnt"])
                        else:
                            site_obs = int(r["cnt"])
                    elif r["entity_kind"] == "existing_plant":
                        if r["blind_zone"]:
                            plant_bz = int(r["cnt"])
                        else:
                            plant_obs = int(r["cnt"])
        return {
            "summary": {
                "observed_reach_count": len(reaches),
                "blind_zone_polygon_count": len(blind_zones),
                "candidate_sites_observed": site_obs,
                "candidate_sites_blind_zone": site_bz,
                "existing_plants_observed": plant_obs,
                "existing_plants_blind_zone": plant_bz,
            },
            "reaches": reaches,
            "blind_zones": blind_zones,
        }

    def get_swot_reach(self, reach_id: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            if not self._has_table(conn, "swot_reaches"):
                return None
            row = conn.execute(
                "SELECT * FROM swot_reaches WHERE reach_id = ?", (reach_id,)
            ).fetchone()
            if row is None:
                return None
            obs = [
                dict(o)
                for o in conn.execute(
                    "SELECT reach_id, time_str, wse_m, width_m, slope FROM swot_observations "
                    "WHERE reach_id = ? ORDER BY time_str ASC",
                    (reach_id,),
                ).fetchall()
            ]
        return {"reach": dict(row), "observations": obs}

    def update_swot_reach_observations(
        self,
        reach_id: str,
        parsed: dict[str, Any],
        data_source: str,
    ) -> dict[str, Any] | None:
        with self._connect() as conn:
            if not self._has_table(conn, "swot_reaches"):
                return None
            exists = conn.execute(
                "SELECT 1 FROM swot_reaches WHERE reach_id = ?", (reach_id,)
            ).fetchone()
            if exists is None:
                return None
            conn.execute(
                """
                UPDATE swot_reaches
                SET pass_count = ?, valid_pass_count = ?, first_obs_utc = ?,
                    last_obs_utc = ?, mean_wse_m = ?, min_wse_m = ?, max_wse_m = ?,
                    mean_width_m = ?, mean_slope = ?, data_source = ?
                WHERE reach_id = ?
                """,
                (
                    parsed["pass_count"],
                    parsed["valid_pass_count"],
                    parsed["first_obs_utc"],
                    parsed["last_obs_utc"],
                    parsed["mean_wse_m"],
                    parsed["min_wse_m"],
                    parsed["max_wse_m"],
                    parsed["mean_width_m"],
                    parsed["mean_slope"],
                    data_source,
                    reach_id,
                ),
            )
            if parsed.get("observations"):
                conn.execute("DELETE FROM swot_observations WHERE reach_id = ?", (reach_id,))
                conn.executemany(
                    "INSERT OR REPLACE INTO swot_observations VALUES (?, ?, ?, ?, ?)",
                    [
                        (o["reach_id"], o["time_str"], o["wse_m"], o["width_m"], o["slope"])
                        for o in parsed["observations"]
                    ],
                )
            conn.commit()
        return self.get_swot_reach(reach_id)
    def _ensure_sqlite_thing_id_column(self, conn: sqlite3.Connection, table: str) -> None:
        cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        if "thing_id" not in cols:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN thing_id TEXT")

    def set_site_thing_id(self, site_id: str, thing_id: str) -> bool:
        with self._connect() as conn:
            self._ensure_sqlite_thing_id_column(conn, "candidate_sites")
            cur = conn.execute(
                "UPDATE candidate_sites SET thing_id = ? WHERE site_id = ?",
                (thing_id, site_id),
            )
            conn.commit()
            return cur.rowcount > 0

    def set_plant_thing_id(self, feature_id: str, thing_id: str) -> bool:
        with self._connect() as conn:
            self._ensure_sqlite_thing_id_column(conn, "existing_plants")
            cur = conn.execute(
                "UPDATE existing_plants SET thing_id = ? WHERE feature_id = ?",
                (thing_id, feature_id),
            )
            conn.commit()
            return cur.rowcount > 0

    def list_linked_twins(self) -> list[dict[str, Any]]:
        linked: list[dict[str, Any]] = []
        with self._connect() as conn:
            self._ensure_sqlite_thing_id_column(conn, "existing_plants")
            self._ensure_sqlite_thing_id_column(conn, "candidate_sites")
            for r in conn.execute(
                "SELECT * FROM existing_plants WHERE thing_id IS NOT NULL ORDER BY COALESCE(design_capacity_mw, 0) DESC"
            ).fetchall():
                p = _normalize_plant_row(dict(r))
                linked.append(
                    {
                        "thing_id": p["thing_id"],
                        "kind": "existing_plant",
                        "catalog_id": p["feature_id"],
                        "name": p["name"],
                        "basin_code": p["basin_code"],
                        "power_mw": p.get("design_capacity_mw"),
                        "net_head_m": p.get("hydraulic_head_m"),
                        "longitude": p.get("longitude"),
                        "latitude": p.get("latitude"),
                    }
                )
            for r in conn.execute(
                "SELECT * FROM candidate_sites WHERE thing_id IS NOT NULL ORDER BY annual_energy_gwh DESC"
            ).fetchall():
                s = _normalize_site_row(dict(r))
                linked.append(
                    {
                        "thing_id": s["thing_id"],
                        "kind": "candidate_site",
                        "catalog_id": s["site_id"],
                        "name": f"Candidate {s['site_id']}",
                        "basin_code": s["basin_code"],
                        "power_mw": s.get("power_mw"),
                        "net_head_m": s.get("net_head_m"),
                        "longitude": (float(s["intake_lon"]) + float(s["powerhouse_lon"])) * 0.5,
                        "latitude": (float(s["intake_lat"]) + float(s["powerhouse_lat"])) * 0.5,
                    }
                )
        return linked


class PostgisHydroRepository:
    """PostGIS-backed repository for Docker Compose runtime."""

    backend_name = "postgis"

    def __init__(self, dsn: str) -> None:
        self.dsn = dsn

    def _connect(self) -> Any:
        import psycopg
        from psycopg.rows import dict_row

        return psycopg.connect(self.dsn, row_factory=dict_row)

    def get_summary(self) -> dict[str, Any]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT key, value FROM catalog_metadata")
            metadata = {r["key"]: r["value"] for r in cur.fetchall()}

            cur.execute(
                "SELECT COUNT(*) AS segs, COUNT(DISTINCT backbone_id) AS bbs FROM river_segments"
            )
            seg_row = cur.fetchone()
            cur.execute("SELECT COUNT(*) AS cnt FROM existing_plants")
            plant_count = int(cur.fetchone()["cnt"])

            cur.execute("SELECT * FROM profile_summaries ORDER BY profile")
            profiles = [dict(r) for r in cur.fetchall()]

            cur.execute(
                """
                SELECT basin_code, COUNT(*) AS cnt
                FROM candidate_sites
                WHERE profile = 'max_sustainable_energy'
                GROUP BY basin_code
                """
            )
            basin_counts = {r["basin_code"]: int(r["cnt"]) for r in cur.fetchall()}

        basins = [
            {
                "code": code,
                "label_en": BASIN_LABELS[code]["en"],
                "label_kz": BASIN_LABELS[code]["kz"],
                "candidate_site_count": basin_counts.get(code, 0),
            }
            for code in BASIN_CODES
        ]
        return {
            "backend": self.backend_name,
            "metadata": metadata,
            "counts": {
                "river_segments": int(seg_row["segs"]),
                "river_backbones": int(seg_row["bbs"]),
                "existing_plants": plant_count,
            },
            "profiles": profiles,
            "basins": basins,
        }

    def list_candidate_sites(self, filters: SiteFilters) -> dict[str, Any]:
        clauses = ["cs.profile = %s"]
        params: list[Any] = [filters.profile]
        if filters.basin:
            clauses.append("cs.basin_code = %s")
            params.append(filters.basin)
        if filters.min_power_mw is not None:
            clauses.append("cs.power_mw >= %s")
            params.append(filters.min_power_mw)
        if filters.min_head_m is not None:
            clauses.append("cs.net_head_m >= %s")
            params.append(filters.min_head_m)
        if filters.max_head_m is not None:
            clauses.append("cs.net_head_m <= %s")
            params.append(filters.max_head_m)
        if filters.max_lcoe is not None:
            clauses.append("cs.lcoe_usd_mwh <= %s")
            params.append(filters.max_lcoe)
        if filters.risk_class:
            clauses.append("cs.risk_class = %s")
            params.append(filters.risk_class)
        if filters.strict_only:
            clauses.append("cs.strict_boku_eligible = 1")
        if filters.swot_visibility == "observed":
            clauses.append("COALESCE(ssa.blind_zone, TRUE) = FALSE")
        elif filters.swot_visibility == "blind_zone":
            clauses.append("COALESCE(ssa.blind_zone, TRUE) = TRUE")
        if filters.backbone_id is not None:
            clauses.append("cs.backbone_id = %s")
            params.append(filters.backbone_id)

        where_sql = " AND ".join(clauses)
        cols = (
            "cs.site_id, cs.profile, cs.backbone_id, cs.basin_code, cs.subchain_index, cs.cascade_order, "
            "cs.start_seq, cs.end_seq, cs.segment_count, cs.intake_lon, cs.intake_lat, cs.powerhouse_lon, "
            "cs.powerhouse_lat, cs.elevation_intake_m, cs.elevation_powerhouse_m, cs.conveyance_length_m, "
            "cs.gross_head_m, cs.friction_loss_m, cs.net_head_m, cs.q_design_m3s, cs.eco_flow_m3s, "
            "cs.q_turbine_m3s, cs.q_avg_m3s, cs.q_min_m3s, cs.q_max_m3s, cs.svi, cs.power_mw, cs.capacity_factor, "
            "cs.annual_energy_gwh, cs.turbine_class, cs.feasibility_risk_score, cs.risk_class, "
            "cs.max_landslide_class, cs.max_pga_class, cs.max_ecological_class, cs.dist2road_km, "
            "cs.dist2population_km, cs.strict_boku_eligible, cs.capex_usd, cs.capex_per_kw, cs.opex_usd_yr, "
            "cs.wacc, cs.lifetime_yr, cs.lcoe_usd_mwh, cs.tariff_usd_mwh, cs.simple_payback_yr, "
            "cs.is_prefeasibility_estimate, cs.economics_basis, cs.thing_id, "
            "COALESCE(ssa.blind_zone, TRUE) AS swot_blind_zone"
        )
        join_sql = (
            "LEFT JOIN swot_site_audit ssa "
            "ON ssa.entity_kind = 'candidate_site' AND ssa.entity_id = cs.site_id"
        )
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT COUNT(*) AS cnt,
                       COALESCE(SUM(cs.power_mw), 0) AS total_mw,
                       COALESCE(SUM(cs.annual_energy_gwh), 0) AS total_gwh
                FROM candidate_sites cs
                {join_sql}
                WHERE {where_sql}
                """,
                params,
            )
            agg = cur.fetchone()
            cur.execute(
                f"""
                SELECT {cols}
                FROM candidate_sites cs
                {join_sql}
                WHERE {where_sql}
                ORDER BY cs.annual_energy_gwh DESC
                LIMIT %s OFFSET %s
                """,
                [*params, filters.limit, filters.offset],
            )
            sites = [_normalize_site_row(r) for r in cur.fetchall()]

        return {
            "profile": filters.profile,
            "total_matching": int(agg["cnt"]),
            "total_power_mw": round(float(agg["total_mw"]), 3),
            "total_annual_energy_gwh": round(float(agg["total_gwh"]), 3),
            "limit": filters.limit,
            "offset": filters.offset,
            "sites": sites,
        }

    def get_site_passport(self, site_id: str) -> dict[str, Any] | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT site_id, profile, backbone_id, basin_code, subchain_index, cascade_order,
                       start_seq, end_seq, segment_count, intake_lon, intake_lat, powerhouse_lon,
                       powerhouse_lat, elevation_intake_m, elevation_powerhouse_m, conveyance_length_m,
                       gross_head_m, friction_loss_m, net_head_m, q_design_m3s, eco_flow_m3s,
                       q_turbine_m3s, q_avg_m3s, q_min_m3s, q_max_m3s, svi, power_mw, capacity_factor,
                       annual_energy_gwh, turbine_class, feasibility_risk_score, risk_class,
                       max_landslide_class, max_pga_class, max_ecological_class, dist2road_km,
                       dist2population_km, strict_boku_eligible, capex_usd, capex_per_kw, opex_usd_yr,
                       wacc, lifetime_yr, lcoe_usd_mwh, tariff_usd_mwh, simple_payback_yr,
                       is_prefeasibility_estimate, economics_basis, thing_id
                FROM candidate_sites
                WHERE site_id = %s
                """,
                (site_id,),
            )
            row = cur.fetchone()
            if row is None:
                return None
            site = _normalize_site_row(row)
            cur.execute(
                "SELECT segment_id FROM candidate_site_segments WHERE site_id = %s ORDER BY backbone_seq",
                (site_id,),
            )
            seg_ids = [int(r["segment_id"]) for r in cur.fetchall()]
            cur.execute(
                "SELECT COUNT(*) AS cnt, COALESCE(MAX(glacier_presence), 0) AS gp FROM river_segments WHERE backbone_id = %s",
                (site["backbone_id"],),
            )
            bb_row = cur.fetchone()
            bb_count = int(bb_row["cnt"])
            glacier_presence = int(bb_row["gp"] or 0)
            swot_info = self._lookup_entity_swot(cur, "candidate_site", site_id)
        return {
            "kind": "candidate_site",
            **site,
            "glacier_presence": glacier_presence,
            "segment_ids": seg_ids,
            "backbone_segment_count": bb_count,
            "swot": swot_info,
            "twin": {"thing_id": site["thing_id"], "promoted": site["thing_id"] is not None},
        }

    def list_existing_plants(
        self,
        basin: str | None = None,
        status: int | None = None,
        search: str | None = None,
    ) -> dict[str, Any]:
        clauses: list[str] = []
        params: list[Any] = []
        if basin:
            clauses.append("basin_code = %s")
            params.append(basin)
        if status is not None:
            clauses.append("operational_status = %s")
            params.append(status)
        if search:
            clauses.append("(LOWER(name) LIKE %s OR LOWER(COALESCE(river_name, '')) LIKE %s)")
            like = f"%{search.strip().lower()}%"
            params.extend([like, like])
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT feature_id, name, alt_name, river_name, basin_name, basin_code,
                       reservoir_name, cascade_name, country_1, country_2, operational_status,
                       operator, latitude, longitude, location_quality, year_of_commissioning,
                       design_capacity_mw, planned_increase_mw, annual_generation_gwh,
                       dam_height_m, hydraulic_head_m, reservoir_capacity_mcm,
                       classification_capacity, classification_storage, classification_powerhouse,
                       classification_head, classification_purpose, online_link, additional_info,
                       thing_id
                FROM existing_plants
                {where_sql}
                ORDER BY COALESCE(design_capacity_mw, 0) DESC, name ASC
                """,
                params,
            )
            plants = [_normalize_plant_row(r) for r in cur.fetchall()]
        return {"total": len(plants), "plants": plants}

    def get_plant_passport(self, feature_id: str) -> dict[str, Any] | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT feature_id, name, alt_name, river_name, basin_name, basin_code,
                       reservoir_name, cascade_name, country_1, country_2, operational_status,
                       operator, latitude, longitude, location_quality, year_of_commissioning,
                       design_capacity_mw, planned_increase_mw, annual_generation_gwh,
                       dam_height_m, hydraulic_head_m, reservoir_capacity_mcm,
                       classification_capacity, classification_storage, classification_powerhouse,
                       classification_head, classification_purpose, online_link, additional_info,
                       thing_id
                FROM existing_plants
                WHERE feature_id = %s
                """,
                (feature_id,),
            )
            row = cur.fetchone()
            if row is None:
                return None
            plant = _normalize_plant_row(row)
            cur.execute(
                "SELECT * FROM validation_residuals WHERE feature_id = %s",
                (feature_id,),
            )
            val_row = cur.fetchone()
            validation_data = None
            if val_row is not None:
                validation_data = dict(val_row)
                validation_data["matched"] = bool(validation_data["matched"])
            swot_info = self._lookup_entity_swot(cur, "existing_plant", feature_id)
        return {
            "kind": "existing_plant",
            **plant,
            "validation": validation_data,
            "swot": swot_info,
            "twin": {"thing_id": plant["thing_id"], "promoted": plant["thing_id"] is not None},
        }

    def list_backbones(
        self,
        profile: str = "max_sustainable_energy",
        basin: str | None = None,
        limit: int = 30,
    ) -> list[dict[str, Any]]:
        clauses = ["cs.profile = %s"]
        params: list[Any] = [profile]
        if basin:
            clauses.append("cs.basin_code = %s")
            params.append(basin)
        where_sql = " AND ".join(clauses)
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                f"""
                WITH top_bb AS (
                    SELECT cs.backbone_id,
                           MIN(cs.basin_code) AS basin_code,
                           COUNT(*) AS site_count,
                           SUM(cs.power_mw) AS total_power_mw,
                           SUM(cs.annual_energy_gwh) AS total_annual_energy_gwh,
                           AVG(cs.intake_lon) AS center_lon,
                           AVG(cs.intake_lat) AS center_lat
                    FROM candidate_sites cs
                    WHERE {where_sql}
                    GROUP BY cs.backbone_id
                    ORDER BY total_annual_energy_gwh DESC
                    LIMIT %s
                )
                SELECT t.*,
                       COUNT(rs.segment_id) AS segment_count,
                       ROUND((SUM(rs.segment_length_m) / 1000.0)::numeric, 2) AS total_length_km,
                       ROUND(MAX(rs.elevation_up_m)::numeric, 1) AS max_elevation_m,
                       ROUND(MIN(rs.elevation_down_m)::numeric, 1) AS min_elevation_m
                FROM top_bb t
                JOIN river_segments rs ON rs.backbone_id = t.backbone_id
                GROUP BY t.backbone_id, t.basin_code, t.site_count,
                         t.total_power_mw, t.total_annual_energy_gwh,
                         t.center_lon, t.center_lat
                ORDER BY t.total_annual_energy_gwh DESC
                """,
                [*params, limit],
            )
            return [
                {
                    "backbone_id": int(r["backbone_id"]),
                    "basin_code": r["basin_code"],
                    "site_count": int(r["site_count"]),
                    "segment_count": int(r["segment_count"]),
                    "total_length_km": float(r["total_length_km"] or 0.0),
                    "total_power_mw": round(float(r["total_power_mw"]), 3),
                    "total_annual_energy_gwh": round(float(r["total_annual_energy_gwh"]), 3),
                    "max_elevation_m": float(r["max_elevation_m"] or 0.0),
                    "min_elevation_m": float(r["min_elevation_m"] or 0.0),
                    "center_lon": float(r["center_lon"]),
                    "center_lat": float(r["center_lat"]),
                }
                for r in cur.fetchall()
            ]

    def get_river_backbone_profile(
        self,
        backbone_id: int,
        profile: str = "max_sustainable_energy",
    ) -> dict[str, Any] | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT segment_id, backbone_seq, segment_length_m, elevation_up_m,
                       elevation_down_m, head_segment_m, q_avg_m3s, q_design_m3s,
                       eco_flow_m3s, mid_lon, mid_lat, basin_code,
                       lake_presence, glacier_presence, hp_zone, ecological_sensitivity_class
                FROM river_segments
                WHERE backbone_id = %s
                ORDER BY backbone_seq ASC
                """,
                (backbone_id,),
            )
            seg_rows = [dict(r) for r in cur.fetchall()]
            if not seg_rows:
                return None
            cur.execute(
                """
                SELECT site_id, cascade_order, start_seq, end_seq,
                       elevation_intake_m, elevation_powerhouse_m,
                       gross_head_m, net_head_m, power_mw, annual_energy_gwh,
                       lcoe_usd_mwh, turbine_class, risk_class, strict_boku_eligible,
                       intake_lon, intake_lat, powerhouse_lon, powerhouse_lat
                FROM candidate_sites
                WHERE backbone_id = %s AND profile = %s
                ORDER BY cascade_order ASC
                """,
                (backbone_id, profile),
            )
            site_rows = [dict(r) for r in cur.fetchall()]
            cur.execute(
                """
                SELECT site_id, segment_id
                FROM candidate_site_segments
                WHERE backbone_id = %s AND profile = %s
                ORDER BY backbone_seq ASC
                """,
                (backbone_id, profile),
            )
            seg_map: dict[str, list[int]] = {}
            for r in cur.fetchall():
                seg_map.setdefault(r["site_id"], []).append(int(r["segment_id"]))
        return _assemble_backbone_profile(backbone_id, profile, seg_rows, site_rows, seg_map)

    def get_geojson_layer(self, layer: str, filters: SiteFilters) -> dict[str, Any]:
        # PostGIS mode primarily serves MVT via Martin; GeoJSON fallback mirrors SQLite shape.
        if layer == "swot_reaches":
            features = []
            for r in self.list_swot_reaches()["reaches"]:
                coords = _parse_wkt_linestring_coords(r.get("geom_wkt") or "")
                if len(coords) >= 2:
                    features.append(
                        {
                            "type": "Feature",
                            "geometry": {"type": "LineString", "coordinates": coords},
                            "properties": {
                                "reach_id": r["reach_id"],
                                "river_name": r["river_name"],
                                "station_label": r["station_label"],
                                "basin_code": r["basin_code"],
                                "pass_count": r["pass_count"],
                                "valid_pass_count": r["valid_pass_count"],
                                "mean_wse_m": r["mean_wse_m"],
                                "mean_width_m": r["mean_width_m"],
                                "mean_slope": r["mean_slope"],
                                "data_source": r["data_source"],
                            },
                        }
                    )
            return {"type": "FeatureCollection", "features": features}
        if layer == "swot_blind_zones":
            features = []
            for z in self.list_swot_reaches()["blind_zones"]:
                wkt = z.get("geom_wkt") or ""
                if wkt.startswith("POLYGON(("):
                    features.append(
                        {
                            "type": "Feature",
                            "geometry": {
                                "type": "Polygon",
                                "coordinates": _parse_wkt_polygon_coords(wkt),
                            },
                            "properties": {
                                "zone_id": z["zone_id"],
                                "name_en": z["name_en"],
                                "name_kz": z["name_kz"],
                                "basin_code": z["basin_code"],
                                "reason": z["reason"],
                                "segment_count": z["segment_count"],
                                "candidate_site_count": z["candidate_site_count"],
                            },
                        }
                    )
            return {"type": "FeatureCollection", "features": features}
        if layer == "existing_plants":
            plants = self.list_existing_plants(basin=filters.basin)["plants"]
            return {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "geometry": {
                            "type": "Point",
                            "coordinates": [float(p["longitude"]), float(p["latitude"])],
                        },
                        "properties": {
                            "feature_id": p["feature_id"],
                            "name": p["name"],
                            "basin_code": p["basin_code"],
                            "design_capacity_mw": p["design_capacity_mw"],
                            "annual_generation_gwh": p["annual_generation_gwh"],
                            "hydraulic_head_m": p["hydraulic_head_m"],
                            "operational_status": p["operational_status"],
                        },
                    }
                    for p in plants
                    if p["longitude"] is not None and p["latitude"] is not None
                ],
            }
        sites = self.list_candidate_sites(filters)["sites"]
        features = []
        for s in sites:
            geom = (
                {
                    "type": "Polygon",
                    "coordinates": _parse_wkt_polygon_coords(
                        build_head_curtain_polygon_wkt(
                            s["intake_lon"],
                            s["intake_lat"],
                            s["powerhouse_lon"],
                            s["powerhouse_lat"],
                            s["power_mw"],
                        )
                    ),
                }
                if layer == "candidate_site_curtains"
                else {
                    "type": "LineString",
                    "coordinates": [
                        [float(s["intake_lon"]), float(s["intake_lat"])],
                        [float(s["powerhouse_lon"]), float(s["powerhouse_lat"])],
                    ],
                }
            )
            features.append(
                {
                    "type": "Feature",
                    "geometry": geom,
                    "properties": {
                        "site_id": s["site_id"],
                        "profile": s["profile"],
                        "backbone_id": s["backbone_id"],
                        "basin_code": s["basin_code"],
                        "gross_head_m": s["gross_head_m"],
                        "net_head_m": s["net_head_m"],
                        "power_mw": s["power_mw"],
                        "annual_energy_gwh": s["annual_energy_gwh"],
                        "lcoe_usd_mwh": s["lcoe_usd_mwh"],
                        "risk_class": s["risk_class"],
                        "turbine_class": s["turbine_class"],
                        "strict_boku_eligible": 1 if s["strict_boku_eligible"] else 0,
                        "swot_blind_zone": 1 if s.get("swot_blind_zone", True) else 0,
                    },
                }
            )
        return {"type": "FeatureCollection", "features": features}

    def _lookup_entity_swot(
        self, cur: Any, entity_kind: str, entity_id: str
    ) -> dict[str, Any]:
        cur.execute(
            "SELECT * FROM swot_site_audit WHERE entity_kind = %s AND entity_id = %s",
            (entity_kind, entity_id),
        )
        row = cur.fetchone()
        if row is None:
            return {
                "blind_zone": True,
                "blind_zone_reason": "no_sword_reach_coverage",
                "reach_id": None,
                "distance_km": None,
                "reach": None,
                "observations": [],
            }
        blind_zone = bool(row["blind_zone"])
        reach_id = row["reach_id"]
        reach = None
        observations: list[dict[str, Any]] = []
        if not blind_zone and reach_id:
            cur.execute(
                """
                SELECT reach_id, river_name, station_label, basin_code, center_lon, center_lat,
                       pass_count, valid_pass_count, first_obs_utc, last_obs_utc,
                       mean_wse_m, min_wse_m, max_wse_m, mean_width_m, mean_slope, data_source,
                       ST_AsText(geom) AS geom_wkt
                FROM swot_reaches WHERE reach_id = %s
                """,
                (reach_id,),
            )
            r_row = cur.fetchone()
            if r_row is not None:
                reach = dict(r_row)
                cur.execute(
                    "SELECT reach_id, time_str, wse_m, width_m, slope FROM swot_observations "
                    "WHERE reach_id = %s ORDER BY time_str ASC",
                    (reach_id,),
                )
                observations = [dict(o) for o in cur.fetchall()]
        return {
            "blind_zone": blind_zone,
            "blind_zone_reason": row["blind_zone_reason"],
            "reach_id": reach_id,
            "distance_km": row["distance_km"],
            "reach": reach,
            "observations": observations,
        }

    def get_validation_report(self) -> dict[str, Any]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM validation_summary")
            summary_rows = [dict(r) for r in cur.fetchall()]
            cur.execute(
                "SELECT * FROM validation_residuals ORDER BY COALESCE(actual_capacity_mw, 0) DESC, name ASC"
            )
            residual_rows = [dict(r) for r in cur.fetchall()]
        return _assemble_validation_report(summary_rows, residual_rows)

    def list_swot_reaches(self) -> dict[str, Any]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT reach_id, river_name, station_label, basin_code, center_lon, center_lat,
                       pass_count, valid_pass_count, first_obs_utc, last_obs_utc,
                       mean_wse_m, min_wse_m, max_wse_m, mean_width_m, mean_slope, data_source,
                       ST_AsText(geom) AS geom_wkt
                FROM swot_reaches ORDER BY basin_code, river_name, reach_id
                """
            )
            reaches = [dict(r) for r in cur.fetchall()]
            cur.execute(
                """
                SELECT zone_id, name_en, name_kz, basin_code, reason,
                       segment_count, candidate_site_count, ST_AsText(geom) AS geom_wkt
                FROM swot_blind_zones ORDER BY zone_id
                """
            )
            blind_zones = [dict(z) for z in cur.fetchall()]
            cur.execute(
                "SELECT entity_kind, blind_zone, COUNT(*) AS cnt "
                "FROM swot_site_audit GROUP BY entity_kind, blind_zone"
            )
            site_obs = site_bz = plant_obs = plant_bz = 0
            for r in cur.fetchall():
                if r["entity_kind"] == "candidate_site":
                    if r["blind_zone"]:
                        site_bz = int(r["cnt"])
                    else:
                        site_obs = int(r["cnt"])
                elif r["entity_kind"] == "existing_plant":
                    if r["blind_zone"]:
                        plant_bz = int(r["cnt"])
                    else:
                        plant_obs = int(r["cnt"])
        return {
            "summary": {
                "observed_reach_count": len(reaches),
                "blind_zone_polygon_count": len(blind_zones),
                "candidate_sites_observed": site_obs,
                "candidate_sites_blind_zone": site_bz,
                "existing_plants_observed": plant_obs,
                "existing_plants_blind_zone": plant_bz,
            },
            "reaches": reaches,
            "blind_zones": blind_zones,
        }

    def get_swot_reach(self, reach_id: str) -> dict[str, Any] | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT reach_id, river_name, station_label, basin_code, center_lon, center_lat,
                       pass_count, valid_pass_count, first_obs_utc, last_obs_utc,
                       mean_wse_m, min_wse_m, max_wse_m, mean_width_m, mean_slope, data_source,
                       ST_AsText(geom) AS geom_wkt
                FROM swot_reaches WHERE reach_id = %s
                """,
                (reach_id,),
            )
            row = cur.fetchone()
            if row is None:
                return None
            cur.execute(
                "SELECT reach_id, time_str, wse_m, width_m, slope FROM swot_observations "
                "WHERE reach_id = %s ORDER BY time_str ASC",
                (reach_id,),
            )
            obs = [dict(o) for o in cur.fetchall()]
        return {"reach": dict(row), "observations": obs}

    def update_swot_reach_observations(
        self,
        reach_id: str,
        parsed: dict[str, Any],
        data_source: str,
    ) -> dict[str, Any] | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT 1 FROM swot_reaches WHERE reach_id = %s", (reach_id,))
            if cur.fetchone() is None:
                return None
            cur.execute(
                """
                UPDATE swot_reaches
                SET pass_count = %s, valid_pass_count = %s, first_obs_utc = %s,
                    last_obs_utc = %s, mean_wse_m = %s, min_wse_m = %s, max_wse_m = %s,
                    mean_width_m = %s, mean_slope = %s, data_source = %s
                WHERE reach_id = %s
                """,
                (
                    parsed["pass_count"],
                    parsed["valid_pass_count"],
                    parsed["first_obs_utc"],
                    parsed["last_obs_utc"],
                    parsed["mean_wse_m"],
                    parsed["min_wse_m"],
                    parsed["max_wse_m"],
                    parsed["mean_width_m"],
                    parsed["mean_slope"],
                    data_source,
                    reach_id,
                ),
            )
            if parsed.get("observations"):
                cur.execute("DELETE FROM swot_observations WHERE reach_id = %s", (reach_id,))
                cur.executemany(
                    "INSERT INTO swot_observations (reach_id, time_str, wse_m, width_m, slope) "
                    "VALUES (%s, %s, %s, %s, %s) ON CONFLICT (reach_id, time_str) DO UPDATE SET "
                    "wse_m = EXCLUDED.wse_m, width_m = EXCLUDED.width_m, slope = EXCLUDED.slope",
                    [
                        (o["reach_id"], o["time_str"], o["wse_m"], o["width_m"], o["slope"])
                        for o in parsed["observations"]
                    ],
                )
            conn.commit()
        return self.get_swot_reach(reach_id)
    def set_site_thing_id(self, site_id: str, thing_id: str) -> bool:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                "UPDATE candidate_sites SET thing_id = %s WHERE site_id = %s",
                (thing_id, site_id),
            )
            updated = cur.rowcount > 0
            conn.commit()
            return updated

    def set_plant_thing_id(self, feature_id: str, thing_id: str) -> bool:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                "UPDATE existing_plants SET thing_id = %s WHERE feature_id = %s",
                (thing_id, feature_id),
            )
            updated = cur.rowcount > 0
            conn.commit()
            return updated

    def list_linked_twins(self) -> list[dict[str, Any]]:
        linked: list[dict[str, Any]] = []
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute(
                """
                SELECT feature_id, name, basin_code, design_capacity_mw, hydraulic_head_m,
                       longitude, latitude, thing_id
                FROM existing_plants
                WHERE thing_id IS NOT NULL
                ORDER BY COALESCE(design_capacity_mw, 0) DESC
                """
            )
            for r in cur.fetchall():
                linked.append(
                    {
                        "thing_id": r["thing_id"],
                        "kind": "existing_plant",
                        "catalog_id": r["feature_id"],
                        "name": r["name"],
                        "basin_code": r["basin_code"],
                        "power_mw": r["design_capacity_mw"],
                        "net_head_m": r["hydraulic_head_m"],
                        "longitude": r["longitude"],
                        "latitude": r["latitude"],
                    }
                )
            cur.execute(
                """
                SELECT site_id, basin_code, power_mw, net_head_m,
                       intake_lon, intake_lat, powerhouse_lon, powerhouse_lat, thing_id
                FROM candidate_sites
                WHERE thing_id IS NOT NULL
                ORDER BY annual_energy_gwh DESC
                """
            )
            for r in cur.fetchall():
                linked.append(
                    {
                        "thing_id": r["thing_id"],
                        "kind": "candidate_site",
                        "catalog_id": r["site_id"],
                        "name": f"Candidate {r['site_id']}",
                        "basin_code": r["basin_code"],
                        "power_mw": r["power_mw"],
                        "net_head_m": r["net_head_m"],
                        "longitude": (float(r["intake_lon"]) + float(r["powerhouse_lon"])) * 0.5,
                        "latitude": (float(r["intake_lat"]) + float(r["powerhouse_lat"])) * 0.5,
                    }
                )
        return linked


def validate_profile(profile: str) -> str | None:
    if profile not in OPTIMIZATION_PROFILES:
        return f"Invalid profile '{profile}'. Expected one of: {', '.join(OPTIMIZATION_PROFILES)}"
    return None
