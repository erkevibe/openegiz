"""River Backbone sub-chain splitting and weighted interval scheduling cascade DP."""

from __future__ import annotations

from dataclasses import dataclass

from examples.hydro.pipeline.economics import (
    EconomicsResult,
    compute_prefeasibility_economics,
)
from examples.hydro.pipeline.gpkg import haversine_m
from examples.hydro.pipeline.physics import (
    HydraulicsResult,
    compute_risk_score,
    evaluate_hydraulics,
)

OPTIMIZATION_PROFILES: tuple[str, ...] = (
    "max_sustainable_energy",
    "min_lcoe",
    "strict_boku_sustainable",
)

MAX_CHAIN_GAP_M = 500.0
MIN_DIVERSION_LENGTH_M = 500.0
MAX_DIVERSION_LENGTH_M = 10_500.0
MAX_SEGMENTS_PER_SITE = 10
MIN_LCOE_CEILING_USD_MWH = 150.0


@dataclass(frozen=True)
class RiverSegment:
    segment_id: int
    backbone_id: int
    backbone_seq: int
    reach_id: int
    reach_seq: int
    stream_order: int
    segment_length_m: float
    elevation_up_m: float
    elevation_down_m: float
    head_segment_m: float
    avg_slope_reach: float
    q_avg_m3s: float
    q_min_m3s: float
    q_max_m3s: float
    svi: float
    q_design_m3s: float
    eco_flow_m3s: float
    spillrate_q30: float
    p_theoretical_kwh: float
    p_technical_kwh: float
    p_technical_eco_flow_kwh: float
    lake_presence: int
    glacier_presence: int
    hp_zone: int
    landslide_susceptibility_class: int
    peak_ground_acceleration_class: int
    ecological_sensitivity_class: int
    dist2road_km: float
    dist2population_km: float
    exploitability: int
    geomorphological_sustainability: int
    ecological_sustainability: int
    start_lon: float
    start_lat: float
    end_lon: float
    end_lat: float
    mid_lon: float
    mid_lat: float
    geom_wkt: str


@dataclass(frozen=True)
class CandidateSite:
    site_id: str
    profile: str
    backbone_id: int
    subchain_index: int
    cascade_order: int
    start_seq: int
    end_seq: int
    segment_count: int
    segment_ids: tuple[int, ...]
    intake_lon: float
    intake_lat: float
    powerhouse_lon: float
    powerhouse_lat: float
    elevation_intake_m: float
    elevation_powerhouse_m: float
    conveyance_length_m: float
    hydraulics: HydraulicsResult
    economics: EconomicsResult
    feasibility_risk_score: float
    risk_class: str
    max_landslide_class: int
    max_pga_class: int
    max_ecological_class: int
    dist2road_km: float
    dist2population_km: float
    q_avg_m3s: float
    q_min_m3s: float
    q_max_m3s: float
    svi: float
    strict_boku_eligible: bool


def is_hard_excluded(seg: RiverSegment) -> bool:
    """Return True if segment violates any hard exclusion constraint."""
    return (
        seg.ecological_sensitivity_class == 3
        or seg.lake_presence != 0
        or seg.glacier_presence != 0
        or seg.hp_zone != 0
    )


def is_strict_boku_eligible(seg: RiverSegment) -> bool:
    """Return True if segment passes hard exclusions and all 3 BOKU strict flags."""
    return (
        not is_hard_excluded(seg)
        and seg.exploitability == 1
        and seg.geomorphological_sustainability == 1
        and seg.ecological_sustainability == 1
    )


def _min_endpoint_distance_m(prev: RiverSegment, curr: RiverSegment) -> float:
    """Minimum distance between endpoints of two adjacent segments."""
    return min(
        haversine_m(prev.end_lon, prev.end_lat, curr.start_lon, curr.start_lat),
        haversine_m(prev.end_lon, prev.end_lat, curr.end_lon, curr.end_lat),
        haversine_m(prev.start_lon, prev.start_lat, curr.start_lon, curr.start_lat),
        haversine_m(prev.start_lon, prev.start_lat, curr.end_lon, curr.end_lat),
    )


def split_contiguous_subchains(
    segments: list[RiverSegment],
    max_gap_m: float = MAX_CHAIN_GAP_M,
) -> list[list[RiverSegment]]:
    """Split a River Backbone into strictly contiguous, monotonically descending sub-chains.

    Breaks whenever:
    - a single segment is inverted (elevation_up_m < elevation_down_m),
    - backbone_seq has a numbering gap (curr.backbone_seq != prev.backbone_seq + 1),
    - elevation increases across adjacent segments (curr.elevation_up_m > prev.elevation_down_m),
    - spatial endpoints are farther apart than max_gap_m.
    """
    ordered = sorted(segments, key=lambda s: s.backbone_seq)
    chains: list[list[RiverSegment]] = []
    current: list[RiverSegment] = []

    for seg in ordered:
        if seg.elevation_up_m < seg.elevation_down_m:
            if current:
                chains.append(current)
                current = []
            continue

        if not current:
            current.append(seg)
            continue

        prev = current[-1]
        seq_ok = seg.backbone_seq == prev.backbone_seq + 1
        elev_ok = seg.elevation_up_m <= prev.elevation_down_m + 1e-6
        spatial_ok = _min_endpoint_distance_m(prev, seg) <= max_gap_m

        if seq_ok and elev_ok and spatial_ok:
            current.append(seg)
        else:
            chains.append(current)
            current = [seg]

    if current:
        chains.append(current)

    return chains


def _split_eligible_runs(
    subchain: list[RiverSegment],
    profile: str,
) -> list[list[RiverSegment]]:
    runs: list[list[RiverSegment]] = []
    current: list[RiverSegment] = []
    for seg in subchain:
        eligible = (
            is_strict_boku_eligible(seg)
            if profile == "strict_boku_sustainable"
            else not is_hard_excluded(seg)
        )
        if eligible:
            current.append(seg)
        else:
            if current:
                runs.append(current)
                current = []
    if current:
        runs.append(current)
    return runs


def _profile_weight(
    profile: str,
    hydraulics: HydraulicsResult,
    economics: EconomicsResult,
) -> float | None:
    if profile == "max_sustainable_energy":
        return hydraulics.annual_energy_gwh
    if profile == "strict_boku_sustainable":
        return hydraulics.annual_energy_gwh
    if profile == "min_lcoe":
        if economics.lcoe_usd_mwh > MIN_LCOE_CEILING_USD_MWH:
            return None
        margin = (MIN_LCOE_CEILING_USD_MWH - economics.lcoe_usd_mwh) / MIN_LCOE_CEILING_USD_MWH
        return hydraulics.annual_energy_gwh * (0.05 + margin)
    raise ValueError(f"Unknown optimization profile: {profile}")


def _optimize_eligible_run(
    run: list[RiverSegment],
    profile: str,
    backbone_id: int,
    subchain_index: int,
) -> list[CandidateSite]:
    m = len(run)
    if m == 0:
        return []

    # Collect valid intervals indexed by end index j (0..m-1)
    by_end: list[list[tuple[int, float, CandidateSite]]] = [[] for _ in range(m)]

    for i in range(m):
        seg_i = run[i]
        cum_len = 0.0
        q_design_min = seg_i.q_design_m3s
        eco_flow_max = seg_i.eco_flow_m3s
        q_avg_min = seg_i.q_avg_m3s
        q_min_min = seg_i.q_min_m3s
        q_max_min = seg_i.q_max_m3s
        svi_max = seg_i.svi
        ls_max = seg_i.landslide_susceptibility_class
        pga_max = seg_i.peak_ground_acceleration_class
        eco_cls_max = seg_i.ecological_sensitivity_class
        road_min = seg_i.dist2road_km
        pop_min = seg_i.dist2population_km
        all_strict = is_strict_boku_eligible(seg_i)

        max_j = min(m - 1, i + MAX_SEGMENTS_PER_SITE - 1)
        for j in range(i, max_j + 1):
            seg_j = run[j]
            cum_len += seg_j.segment_length_m
            if cum_len > MAX_DIVERSION_LENGTH_M:
                break

            if j > i:
                if seg_j.q_design_m3s < q_design_min:
                    q_design_min = seg_j.q_design_m3s
                if seg_j.eco_flow_m3s > eco_flow_max:
                    eco_flow_max = seg_j.eco_flow_m3s
                if seg_j.q_avg_m3s < q_avg_min:
                    q_avg_min = seg_j.q_avg_m3s
                if seg_j.q_min_m3s < q_min_min:
                    q_min_min = seg_j.q_min_m3s
                if seg_j.q_max_m3s < q_max_min:
                    q_max_min = seg_j.q_max_m3s
                if seg_j.svi > svi_max:
                    svi_max = seg_j.svi
                if seg_j.landslide_susceptibility_class > ls_max:
                    ls_max = seg_j.landslide_susceptibility_class
                if seg_j.peak_ground_acceleration_class > pga_max:
                    pga_max = seg_j.peak_ground_acceleration_class
                if seg_j.ecological_sensitivity_class > eco_cls_max:
                    eco_cls_max = seg_j.ecological_sensitivity_class
                if seg_j.dist2road_km < road_min:
                    road_min = seg_j.dist2road_km
                if seg_j.dist2population_km < pop_min:
                    pop_min = seg_j.dist2population_km
                if all_strict and not is_strict_boku_eligible(seg_j):
                    all_strict = False

            if cum_len < MIN_DIVERSION_LENGTH_M:
                continue

            gross_head = seg_i.elevation_up_m - seg_j.elevation_down_m
            if gross_head <= 0.0:
                continue

            hyd = evaluate_hydraulics(
                gross_head_m=gross_head,
                conveyance_length_m=cum_len,
                q_design_m3s=q_design_min,
                eco_flow_m3s=eco_flow_max,
                q_avg_m3s=q_avg_min,
                svi=svi_max,
            )
            if hyd is None:
                continue

            econ = compute_prefeasibility_economics(
                power_mw=hyd.power_mw,
                net_head_m=hyd.net_head_m,
                annual_energy_gwh=hyd.annual_energy_gwh,
                conveyance_length_m=cum_len,
                q_turbine_m3s=hyd.q_turbine_m3s,
                dist2road_km=road_min,
                dist2population_km=pop_min,
            )

            weight = _profile_weight(profile, hyd, econ)
            if weight is None or weight <= 0.0:
                continue

            risk_score, risk_cls = compute_risk_score(
                landslide_class=ls_max,
                pga_class=pga_max,
                ecological_class=eco_cls_max,
                dist2road_km=road_min,
                dist2population_km=pop_min,
            )

            site = CandidateSite(
                site_id=f"{profile}:bb{backbone_id}:s{seg_i.backbone_seq}-{seg_j.backbone_seq}",
                profile=profile,
                backbone_id=backbone_id,
                subchain_index=subchain_index,
                cascade_order=0,
                start_seq=seg_i.backbone_seq,
                end_seq=seg_j.backbone_seq,
                segment_count=j - i + 1,
                segment_ids=tuple(run[k].segment_id for k in range(i, j + 1)),
                intake_lon=seg_i.start_lon,
                intake_lat=seg_i.start_lat,
                powerhouse_lon=seg_j.end_lon,
                powerhouse_lat=seg_j.end_lat,
                elevation_intake_m=seg_i.elevation_up_m,
                elevation_powerhouse_m=seg_j.elevation_down_m,
                conveyance_length_m=round(cum_len, 2),
                hydraulics=hyd,
                economics=econ,
                feasibility_risk_score=risk_score,
                risk_class=risk_cls,
                max_landslide_class=ls_max,
                max_pga_class=pga_max,
                max_ecological_class=eco_cls_max,
                dist2road_km=round(road_min, 3),
                dist2population_km=round(pop_min, 3),
                q_avg_m3s=round(q_avg_min, 4),
                q_min_m3s=round(q_min_min, 4),
                q_max_m3s=round(q_max_min, 4),
                svi=round(svi_max, 4),
                strict_boku_eligible=all_strict,
            )
            by_end[j].append((i, weight, site))

    # Weighted interval scheduling DP
    dp = [0.0] * (m + 1)
    choice: list[tuple[int, CandidateSite] | None] = [None] * (m + 1)

    for t in range(1, m + 1):
        best_val = dp[t - 1]
        best_choice: tuple[int, CandidateSite] | None = None
        for start_idx, weight, site in by_end[t - 1]:
            cand_val = dp[start_idx] + weight
            if cand_val > best_val + 1e-12:
                best_val = cand_val
                best_choice = (start_idx, site)
        dp[t] = best_val
        choice[t] = best_choice

    selected: list[CandidateSite] = []
    t = m
    while t > 0:
        picked = choice[t]
        if picked is None:
            t -= 1
        else:
            start_idx, site = picked
            selected.append(site)
            t = start_idx

    selected.reverse()
    return selected


def optimize_backbone_cascades(
    segments: list[RiverSegment],
    profile: str,
    max_gap_m: float = MAX_CHAIN_GAP_M,
) -> list[CandidateSite]:
    """Synthesize non-overlapping Candidate Sites along a single River Backbone."""
    if not segments:
        return []
    if profile not in OPTIMIZATION_PROFILES:
        raise ValueError(f"Unknown optimization profile: {profile}")

    backbone_id = segments[0].backbone_id
    subchains = split_contiguous_subchains(segments, max_gap_m=max_gap_m)
    raw_sites: list[CandidateSite] = []

    for sc_idx, subchain in enumerate(subchains):
        for run in _split_eligible_runs(subchain, profile):
            raw_sites.extend(
                _optimize_eligible_run(
                    run=run,
                    profile=profile,
                    backbone_id=backbone_id,
                    subchain_index=sc_idx,
                )
            )

    # Assign 1-based cascade_order along the River Backbone
    ordered_sites: list[CandidateSite] = []
    for order_idx, site in enumerate(raw_sites, start=1):
        ordered_sites.append(
            CandidateSite(
                site_id=site.site_id,
                profile=site.profile,
                backbone_id=site.backbone_id,
                subchain_index=site.subchain_index,
                cascade_order=order_idx,
                start_seq=site.start_seq,
                end_seq=site.end_seq,
                segment_count=site.segment_count,
                segment_ids=site.segment_ids,
                intake_lon=site.intake_lon,
                intake_lat=site.intake_lat,
                powerhouse_lon=site.powerhouse_lon,
                powerhouse_lat=site.powerhouse_lat,
                elevation_intake_m=site.elevation_intake_m,
                elevation_powerhouse_m=site.elevation_powerhouse_m,
                conveyance_length_m=site.conveyance_length_m,
                hydraulics=site.hydraulics,
                economics=site.economics,
                feasibility_risk_score=site.feasibility_risk_score,
                risk_class=site.risk_class,
                max_landslide_class=site.max_landslide_class,
                max_pga_class=site.max_pga_class,
                max_ecological_class=site.max_ecological_class,
                dist2road_km=site.dist2road_km,
                dist2population_km=site.dist2population_km,
                q_avg_m3s=site.q_avg_m3s,
                q_min_m3s=site.q_min_m3s,
                q_max_m3s=site.q_max_m3s,
                svi=site.svi,
                strict_boku_eligible=site.strict_boku_eligible,
            )
        )
    return ordered_sites
