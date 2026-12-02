"""68-plant ground-truth validation benchmark against HP:CA Existing Plants in Kazakhstan.

Evaluates BOKU/Hydro4U river-segment model predictions honestly against real
non-sentinel (`!= -9999`) subsets of Kazakhstan's 68 Existing Plants without
fabricating or imputing missing values, broken down by plant typology
(`mountain_diversion` vs `lowland_reservoir_ror`).
"""

from __future__ import annotations

import math
import statistics
from collections import defaultdict
from typing import Any

from examples.hydro.pipeline.gpkg import haversine_m
from examples.hydro.pipeline.optimizer import RiverSegment
from examples.hydro.pipeline.physics import (
    GRAVITY_M_S2,
    HOURS_PER_YEAR,
    OVERALL_EFFICIENCY,
    RHO_WATER_KG_M3,
    evaluate_hydraulics,
)

SENTINEL_THRESHOLD = -9990.0
MAX_MATCH_DISTANCE_KM = 20.0
GRID_CELL_DEG = 0.1  # ~11 km lat / ~7-8 km lon at Kazakhstan latitudes

TYPOLOGIES = ("mountain_diversion", "lowland_reservoir_ror")
METRICS = ("capacity_mw", "annual_generation_gwh", "hydraulic_head_m")

RESOLUTION_CEILING_NOTE = (
    "BOKU/Hydro4U models ~1 km natural river-segment slopes and run-of-river/diversion "
    "hydraulics without artificial dam walls or multi-year reservoir storage. "
    "Errors are therefore reported separately for steep mountain diversion schemes "
    "versus large lowland/reservoir dams (e.g. Bukhtarma, Shulbinsk, Kapchagay) "
    "rather than tuned away, and HP:CA -9999 sentinel fields are never imputed."
)


def clean_sentinel(value: float | int | None) -> float | None:
    """Return None for NULL or HP:CA -9999 sentinel values; never fabricate missing data."""
    if value is None:
        return None
    num = float(value)
    if math.isnan(num) or math.isinf(num) or num <= SENTINEL_THRESHOLD:
        return None
    return num


def _clean_coord(lat: float | None, lon: float | None) -> tuple[float | None, float | None]:
    c_lat = clean_sentinel(lat)
    c_lon = clean_sentinel(lon)
    if c_lat is None or c_lon is None:
        return None, None
    if not (-90.0 <= c_lat <= 90.0 and -180.0 <= c_lon <= 180.0):
        return None, None
    return c_lat, c_lon


def classify_plant_typology(
    plant: Any,
    matched_segment: RiverSegment | None = None,
) -> str:
    """Classify an Existing Plant into `mountain_diversion` or `lowland_reservoir_ror`."""
    reservoir = clean_sentinel(getattr(plant, "reservoir_capacity_mcm", None))
    dam_h = clean_sentinel(getattr(plant, "dam_height_m", None))
    head = clean_sentinel(getattr(plant, "hydraulic_head_m", None))
    cap = clean_sentinel(getattr(plant, "design_capacity_mw", None))
    ph_class = getattr(plant, "classification_powerhouse", None)
    if ph_class is not None and ph_class <= SENTINEL_THRESHOLD:
        ph_class = None

    # Large storage reservoirs or major dam-toe lowland powerhouses (Irtysh / Ili / Syr Darya)
    if reservoir is not None and reservoir >= 100.0:
        # High-head diversion with small regulating reservoir (e.g. Moinak 471 m head) stays mountain
        if head is not None and head >= 150.0 and ph_class == 2:
            return "mountain_diversion"
        return "lowland_reservoir_ror"

    # Explicit HP:CA powerhouse location class: 1 = dam-toe / in-river, 2 = diversion
    if ph_class == 1:
        if head is not None and head >= 120.0:
            return "mountain_diversion"
        return "lowland_reservoir_ror"

    if ph_class == 2:
        if head is not None and head < 25.0 and (cap is not None and cap >= 50.0):
            return "lowland_reservoir_ror"
        return "mountain_diversion"

    # Fallback using hydraulic head, dam height, and matched BOKU terrain slope/elevation
    if head is not None:
        if head >= 50.0 and (dam_h is None or head > dam_h * 1.3):
            return "mountain_diversion"
        if head < 35.0:
            return "lowland_reservoir_ror"

    if matched_segment is not None:
        if matched_segment.avg_slope_reach >= 0.012 or matched_segment.elevation_up_m >= 900.0:
            return "mountain_diversion"
        return "lowland_reservoir_ror"

    # Final fallback for plants without coordinates or powerhouse metadata
    basin = (getattr(plant, "basin_name", None) or "").lower()
    if any(tok in basin for tok in ("irtysh", "syr", "ishim", "ishym", "ural", "tobol", "nura")):
        if cap is not None and cap >= 50.0:
            return "lowland_reservoir_ror"
    return "mountain_diversion"


def compute_metric_stats(
    pairs: list[tuple[float, float]],
    n_valid: int | None = None,
) -> dict[str, Any]:
    """Compute MAE, MAPE (%), signed bias, median abs error, and R² on (actual, predicted) pairs."""
    n_eval = len(pairs)
    valid_count = n_valid if n_valid is not None else n_eval
    if n_eval == 0:
        return {
            "n_valid": valid_count,
            "n_evaluated": 0,
            "mae": None,
            "mape_pct": None,
            "bias": None,
            "median_abs_error": None,
            "r2": None,
        }

    errors = [pred - actual for actual, pred in pairs]
    abs_errors = [abs(e) for e in errors]
    mae = sum(abs_errors) / n_eval
    bias = sum(errors) / n_eval
    med_ae = statistics.median(abs_errors)

    pct_errors = [
        abs(pred - actual) / abs(actual) * 100.0
        for actual, pred in pairs
        if abs(actual) > 1e-9
    ]
    mape_pct = (sum(pct_errors) / len(pct_errors)) if pct_errors else None

    r2: float | None = None
    if n_eval >= 2:
        mean_actual = sum(actual for actual, _ in pairs) / n_eval
        ss_tot = sum((actual - mean_actual) ** 2 for actual, _ in pairs)
        ss_res = sum((actual - pred) ** 2 for actual, pred in pairs)
        if ss_tot > 1e-12:
            r2 = round(1.0 - (ss_res / ss_tot), 4)

    return {
        "n_valid": valid_count,
        "n_evaluated": n_eval,
        "mae": round(mae, 3),
        "mape_pct": round(mape_pct, 2) if mape_pct is not None else None,
        "bias": round(bias, 3),
        "median_abs_error": round(med_ae, 3),
        "r2": r2,
    }


def _build_spatial_index(
    segments: list[RiverSegment],
) -> dict[tuple[int, int], list[RiverSegment]]:
    grid: dict[tuple[int, int], list[RiverSegment]] = defaultdict(list)
    for seg in segments:
        cell = (
            int(math.floor(seg.mid_lon / GRID_CELL_DEG)),
            int(math.floor(seg.mid_lat / GRID_CELL_DEG)),
        )
        grid[cell].append(seg)
    return grid


def _find_nearest_segment(
    lon: float,
    lat: float,
    grid: dict[tuple[int, int], list[RiverSegment]],
    max_dist_km: float = MAX_MATCH_DISTANCE_KM,
) -> tuple[RiverSegment | None, float | None]:
    cx = int(math.floor(lon / GRID_CELL_DEG))
    cy = int(math.floor(lat / GRID_CELL_DEG))
    best_seg: RiverSegment | None = None
    best_dist_m = max_dist_km * 1000.0

    # Expand search rings (1 cell ~10 km, 2 cells ~20 km)
    for radius in (1, 2):
        candidates: list[RiverSegment] = []
        for dx in range(-radius, radius + 1):
            for dy in range(-radius, radius + 1):
                if radius == 2 and abs(dx) <= 1 and abs(dy) <= 1:
                    continue
                candidates.extend(grid.get((cx + dx, cy + dy), ()))
        for seg in candidates:
            d_m = haversine_m(lon, lat, seg.mid_lon, seg.mid_lat)
            if d_m < best_dist_m:
                best_dist_m = d_m
                best_seg = seg
        if best_seg is not None:
            break

    if best_seg is None:
        return None, None
    return best_seg, round(best_dist_m / 1000.0, 3)


def _predict_from_boku_reach(
    matched_seg: RiverSegment,
    backbone_segments: list[RiverSegment],
    typology: str,
) -> tuple[float, float, float]:
    """Derive BOKU river-segment model predictions (capacity MW, generation GWh/yr, head m)."""
    # Find index of matched_seg along its sorted backbone
    idx = 0
    for i, s in enumerate(backbone_segments):
        if s.segment_id == matched_seg.segment_id:
            idx = i
            break

    # Mountain diversion plants tap 2-4 km of contiguous upstream reach;
    # lowland/reservoir sites are evaluated on the local 1-2 km river segment drop.
    window_len = 4 if typology == "mountain_diversion" else 2
    start_idx = max(0, idx - (window_len - 1))
    window = [backbone_segments[idx]]
    for k in range(idx - 1, start_idx - 1, -1):
        prev_seg = backbone_segments[k]
        curr_first = window[0]
        if curr_first.backbone_seq - prev_seg.backbone_seq != 1:
            break
        if prev_seg.elevation_up_m < curr_first.elevation_up_m:
            break
        window.insert(0, prev_seg)

    gross_head = max(
        sum(max(0.0, s.head_segment_m) for s in window),
        max(0.0, window[0].elevation_up_m - window[-1].elevation_down_m),
    )
    conveyance_m = sum(max(100.0, s.segment_length_m) for s in window)
    q_design = min(s.q_design_m3s for s in window)
    eco_flow = max(s.eco_flow_m3s for s in window)
    q_avg = min(s.q_avg_m3s for s in window)
    svi = max(s.svi for s in window)

    hyd = evaluate_hydraulics(
        gross_head_m=gross_head,
        conveyance_length_m=conveyance_m,
        q_design_m3s=q_design,
        eco_flow_m3s=eco_flow,
        q_avg_m3s=q_avg,
        svi=svi,
    )
    if hyd is not None:
        return (
            round(hyd.power_mw, 3),
            round(hyd.annual_energy_gwh, 3),
            round(hyd.net_head_m, 2),
        )

    # Low-head / small-flow fallback directly from BOKU segment attributes
    boku_energy_gwh = sum(max(0.0, s.p_technical_eco_flow_kwh) for s in window) / 1_000_000.0
    q_eff = max(0.0, matched_seg.q_design_m3s - matched_seg.eco_flow_m3s)
    net_head = max(0.5, gross_head * 0.95)
    raw_mw = (RHO_WATER_KG_M3 * GRAVITY_M_S2 * OVERALL_EFFICIENCY * q_eff * net_head) / 1_000_000.0
    if raw_mw <= 0.0 and boku_energy_gwh > 0.0:
        raw_mw = (boku_energy_gwh * 1000.0) / (HOURS_PER_YEAR * 0.5)
    return (
        round(raw_mw, 3),
        round(boku_energy_gwh, 3),
        round(net_head, 2),
    )


def run_validation_benchmark(
    segments: list[RiverSegment],
    plants: list[Any],
) -> dict[str, Any]:
    """Run honest ground-truth validation across all Existing Plants in Kazakhstan."""
    grid = _build_spatial_index(segments)
    by_backbone: dict[int, list[RiverSegment]] = defaultdict(list)
    for seg in segments:
        by_backbone[seg.backbone_id].append(seg)
    for bb_segs in by_backbone.values():
        bb_segs.sort(key=lambda s: s.backbone_seq)

    residuals: list[dict[str, Any]] = []
    valid_capacity_count = 0
    valid_generation_count = 0
    valid_head_count = 0
    with_coords_count = 0
    matched_count = 0

    for plant in plants:
        lat, lon = _clean_coord(
            getattr(plant, "latitude", None),
            getattr(plant, "longitude", None),
        )
        actual_cap = clean_sentinel(getattr(plant, "design_capacity_mw", None))
        actual_gen = clean_sentinel(getattr(plant, "annual_generation_gwh", None))
        actual_head = clean_sentinel(getattr(plant, "hydraulic_head_m", None))

        if actual_cap is not None:
            valid_capacity_count += 1
        if actual_gen is not None:
            valid_generation_count += 1
        if actual_head is not None:
            valid_head_count += 1

        matched_seg: RiverSegment | None = None
        match_dist_km: float | None = None
        match_status = "matched"

        if lat is None or lon is None:
            match_status = "missing_coordinates"
        else:
            with_coords_count += 1
            matched_seg, match_dist_km = _find_nearest_segment(lon, lat, grid)
            if matched_seg is None:
                match_status = "no_nearby_segment"

        typology = classify_plant_typology(plant, matched_seg)

        pred_cap: float | None = None
        pred_gen: float | None = None
        pred_head: float | None = None
        if matched_seg is not None:
            matched_count += 1
            pred_cap, pred_gen, pred_head = _predict_from_boku_reach(
                matched_seg,
                by_backbone[matched_seg.backbone_id],
                typology,
            )

        res_cap = (
            round(pred_cap - actual_cap, 3)
            if actual_cap is not None and pred_cap is not None
            else None
        )
        res_gen = (
            round(pred_gen - actual_gen, 3)
            if actual_gen is not None and pred_gen is not None
            else None
        )
        res_head = (
            round(pred_head - actual_head, 2)
            if actual_head is not None and pred_head is not None
            else None
        )

        residuals.append(
            {
                "feature_id": str(getattr(plant, "feature_id")),
                "name": str(getattr(plant, "name")),
                "river_name": getattr(plant, "river_name", None),
                "basin_name": getattr(plant, "basin_name", None),
                "operational_status": getattr(plant, "operational_status", None),
                "latitude": lat,
                "longitude": lon,
                "typology": typology,
                "matched": matched_seg is not None,
                "match_status": match_status,
                "matched_segment_id": matched_seg.segment_id if matched_seg else None,
                "matched_backbone_id": matched_seg.backbone_id if matched_seg else None,
                "match_distance_km": match_dist_km,
                "actual_capacity_mw": actual_cap,
                "pred_capacity_mw": pred_cap,
                "residual_capacity_mw": res_cap,
                "actual_generation_gwh": actual_gen,
                "pred_generation_gwh": pred_gen,
                "residual_generation_gwh": res_gen,
                "actual_head_m": actual_head,
                "pred_head_m": pred_head,
                "residual_head_m": res_head,
            }
        )

    def _summarize_scope(rows: list[dict[str, Any]]) -> dict[str, Any]:
        cap_valid = sum(1 for r in rows if r["actual_capacity_mw"] is not None)
        gen_valid = sum(1 for r in rows if r["actual_generation_gwh"] is not None)
        head_valid = sum(1 for r in rows if r["actual_head_m"] is not None)

        cap_pairs = [
            (r["actual_capacity_mw"], r["pred_capacity_mw"])
            for r in rows
            if r["actual_capacity_mw"] is not None and r["pred_capacity_mw"] is not None
        ]
        gen_pairs = [
            (r["actual_generation_gwh"], r["pred_generation_gwh"])
            for r in rows
            if r["actual_generation_gwh"] is not None and r["pred_generation_gwh"] is not None
        ]
        head_pairs = [
            (r["actual_head_m"], r["pred_head_m"])
            for r in rows
            if r["actual_head_m"] is not None and r["pred_head_m"] is not None
        ]
        return {
            "plant_count": len(rows),
            "matched_count": sum(1 for r in rows if r["matched"]),
            "capacity_mw": compute_metric_stats(cap_pairs, n_valid=cap_valid),
            "annual_generation_gwh": compute_metric_stats(gen_pairs, n_valid=gen_valid),
            "hydraulic_head_m": compute_metric_stats(head_pairs, n_valid=head_valid),
        }

    summary = {
        "overall": _summarize_scope(residuals),
        "mountain_diversion": _summarize_scope(
            [r for r in residuals if r["typology"] == "mountain_diversion"]
        ),
        "lowland_reservoir_ror": _summarize_scope(
            [r for r in residuals if r["typology"] == "lowland_reservoir_ror"]
        ),
    }

    return {
        "completeness": {
            "total_plants": len(plants),
            "with_coordinates": with_coords_count,
            "matched_plants": matched_count,
            "valid_capacity": valid_capacity_count,
            "valid_generation": valid_generation_count,
            "valid_head": valid_head_count,
        },
        "methodology_note": RESOLUTION_CEILING_NOTE,
        "summary": summary,
        "residuals": residuals,
    }
