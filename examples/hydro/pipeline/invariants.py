"""Hard mathematical and domain invariant checker for Kazakhstan Hydro SQLite catalogs."""

from __future__ import annotations

import json
import sqlite3
import sys
from dataclasses import dataclass, field
from pathlib import Path

from examples.hydro.pipeline.gpkg import haversine_m
from examples.hydro.pipeline.optimizer import (
    MAX_CHAIN_GAP_M,
    MIN_LCOE_CEILING_USD_MWH,
    OPTIMIZATION_PROFILES,
)
from examples.hydro.pipeline.physics import VALID_TURBINE_CLASSES


@dataclass
class InvariantReport:
    catalog_path: str
    segment_count: int
    backbone_count: int
    existing_plant_count: int
    profile_summaries: dict[str, dict[str, float | int]] = field(default_factory=dict)
    violations: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return len(self.violations) == 0

    def to_dict(self) -> dict[str, object]:
        return {
            "catalog_path": self.catalog_path,
            "ok": self.ok,
            "segment_count": self.segment_count,
            "backbone_count": self.backbone_count,
            "existing_plant_count": self.existing_plant_count,
            "profile_summaries": self.profile_summaries,
            "violation_count": len(self.violations),
            "violations": self.violations,
        }


def verify_catalog_invariants(catalog_path: Path) -> InvariantReport:
    """Verify all hard mathematical and domain invariants against a SQLite catalog."""
    conn = sqlite3.connect(catalog_path)
    cur = conn.cursor()

    cur.execute("SELECT COUNT(*), COUNT(DISTINCT backbone_id) FROM river_segments")
    seg_count, bb_count = cur.fetchone()
    cur.execute("SELECT COUNT(*) FROM existing_plants")
    plant_count = cur.fetchone()[0]

    report = InvariantReport(
        catalog_path=str(catalog_path),
        segment_count=int(seg_count),
        backbone_count=int(bb_count),
        existing_plant_count=int(plant_count),
    )

    # 1. Profile summaries present
    cur.execute(
        """
        SELECT profile, site_count, cascade_backbone_count, total_power_mw,
               total_annual_energy_gwh, total_annual_energy_twh,
               weighted_lcoe_usd_mwh, median_lcoe_usd_mwh, mean_net_head_m,
               pelton_count, turgo_count, francis_count, kaplan_count
        FROM profile_summaries
        """
    )
    for row in cur.fetchall():
        report.profile_summaries[row[0]] = {
            "site_count": int(row[1]),
            "cascade_backbone_count": int(row[2]),
            "total_power_mw": float(row[3]),
            "total_annual_energy_gwh": float(row[4]),
            "total_annual_energy_twh": float(row[5]),
            "weighted_lcoe_usd_mwh": float(row[6]),
            "median_lcoe_usd_mwh": float(row[7]),
            "mean_net_head_m": float(row[8]),
            "pelton_count": int(row[9]),
            "turgo_count": int(row[10]),
            "francis_count": int(row[11]),
            "kaplan_count": int(row[12]),
        }

    for profile in OPTIMIZATION_PROFILES:
        if profile not in report.profile_summaries:
            report.violations.append(f"Missing profile_summaries row for {profile}")

    # 2. Zero segment overlap per profile (via candidate_site_segments and seq intervals)
    cur.execute(
        """
        SELECT profile, segment_id, COUNT(*)
        FROM candidate_site_segments
        GROUP BY profile, segment_id
        HAVING COUNT(*) > 1
        """
    )
    dup_segs = cur.fetchall()
    if dup_segs:
        report.violations.append(
            f"Found {len(dup_segs)} duplicate (profile, segment_id) assignments"
        )

    cur.execute(
        """
        SELECT profile, backbone_id, site_id, start_seq, end_seq, segment_count
        FROM candidate_sites
        ORDER BY profile, backbone_id, start_seq
        """
    )
    prev_key: tuple[str, int] | None = None
    prev_end = -1
    overlap_count = 0
    bad_span_count = 0
    for profile, bb_id, _site_id, start_seq, end_seq, seg_cnt in cur.fetchall():
        if end_seq < start_seq or (end_seq - start_seq + 1) != seg_cnt:
            bad_span_count += 1
        key = (profile, bb_id)
        if key == prev_key and start_seq <= prev_end:
            overlap_count += 1
        prev_key = key
        prev_end = end_seq
    if overlap_count:
        report.violations.append(
            f"Found {overlap_count} overlapping site sequence intervals"
        )
    if bad_span_count:
        report.violations.append(
            f"Found {bad_span_count} sites with non-contiguous seq span vs segment_count"
        )

    # 3. Hard exclusions (ecological class 3, lake, glacier, HP_zone)
    cur.execute(
        """
        SELECT COUNT(*)
        FROM candidate_site_segments css
        JOIN river_segments rs ON rs.segment_id = css.segment_id
        WHERE rs.ecological_sensitivity_class = 3
           OR rs.lake_presence != 0
           OR rs.glacier_presence != 0
           OR rs.hp_zone != 0
        """
    )
    hard_excl = cur.fetchone()[0]
    if hard_excl:
        report.violations.append(
            f"Found {hard_excl} hard-excluded segments inside candidate sites"
        )

    # 4. Strict BOKU sustainable profile flags
    cur.execute(
        """
        SELECT COUNT(*)
        FROM candidate_site_segments css
        JOIN river_segments rs ON rs.segment_id = css.segment_id
        WHERE css.profile = 'strict_boku_sustainable'
          AND (rs.exploitability != 1
               OR rs.geomorphological_sustainability != 1
               OR rs.ecological_sustainability != 1)
        """
    )
    strict_viol = cur.fetchone()[0]
    if strict_viol:
        report.violations.append(
            f"Found {strict_viol} non-strict segments in strict_boku_sustainable profile"
        )

    # 5. Hydraulics, friction loss, Environmental Flow, turbine class, economics labels
    cur.execute(
        """
        SELECT COUNT(*)
        FROM candidate_sites
        WHERE elevation_intake_m <= elevation_powerhouse_m
           OR gross_head_m <= 0
           OR friction_loss_m <= 0
           OR net_head_m <= 0
           OR net_head_m >= gross_head_m
           OR ABS((gross_head_m - friction_loss_m) - net_head_m) > 0.02
           OR eco_flow_m3s < 0
           OR q_turbine_m3s <= 0
           OR ABS(q_turbine_m3s - MAX(0.0, q_design_m3s - eco_flow_m3s)) > 0.01
           OR power_mw <= 0
           OR annual_energy_gwh <= 0
        """
    )
    hyd_viol = cur.fetchone()[0]
    if hyd_viol:
        report.violations.append(
            f"Found {hyd_viol} candidate sites violating hydraulics/friction/eco-flow invariants"
        )

    placeholders = ",".join("?" for _ in VALID_TURBINE_CLASSES)
    cur.execute(
        f"SELECT COUNT(*) FROM candidate_sites WHERE turbine_class NOT IN ({placeholders})",
        VALID_TURBINE_CLASSES,
    )
    turb_viol = cur.fetchone()[0]
    if turb_viol:
        report.violations.append(f"Found {turb_viol} sites with invalid turbine_class")

    cur.execute(
        """
        SELECT COUNT(*)
        FROM candidate_sites
        WHERE is_prefeasibility_estimate != 1
           OR economics_basis IS NULL
           OR economics_basis NOT LIKE '%Pre-feasibility%'
           OR capex_usd <= 0
           OR opex_usd_yr <= 0
           OR lcoe_usd_mwh <= 0
        """
    )
    econ_viol = cur.fetchone()[0]
    if econ_viol:
        report.violations.append(
            f"Found {econ_viol} sites violating pre-feasibility economics invariants"
        )

    cur.execute(
        """
        SELECT COUNT(*) FROM candidate_sites
        WHERE profile = 'min_lcoe' AND lcoe_usd_mwh > ?
        """,
        (MIN_LCOE_CEILING_USD_MWH + 1e-6,),
    )
    lcoe_viol = cur.fetchone()[0]
    if lcoe_viol:
        report.violations.append(
            f"Found {lcoe_viol} min_lcoe sites exceeding {MIN_LCOE_CEILING_USD_MWH} USD/MWh"
        )

    # 6. Segment-level monotonicity, continuity, and spatial proximity inside every site
    cur.execute(
        """
        SELECT css.site_id, rs.backbone_seq, rs.elevation_up_m, rs.elevation_down_m,
               rs.start_lon, rs.start_lat, rs.end_lon, rs.end_lat
        FROM candidate_site_segments css
        JOIN river_segments rs ON rs.segment_id = css.segment_id
        ORDER BY css.site_id, rs.backbone_seq
        """
    )
    prev_site: str | None = None
    prev_row: tuple[int, float, float, float, float, float, float] | None = None
    mono_viol = 0
    gap_viol = 0
    for site_id, seq, e_up, e_down, slon, slat, elon, elat in cur.fetchall():
        if e_up < e_down:
            mono_viol += 1
        if site_id == prev_site and prev_row is not None:
            p_seq, _p_up, p_down, p_slon, p_slat, p_elon, p_elat = prev_row
            if seq != p_seq + 1:
                gap_viol += 1
            if e_up > p_down + 1e-6:
                mono_viol += 1
            dist_m = min(
                haversine_m(p_elon, p_elat, slon, slat),
                haversine_m(p_elon, p_elat, elon, elat),
                haversine_m(p_slon, p_slat, slon, slat),
                haversine_m(p_slon, p_slat, elon, elat),
            )
            if dist_m > MAX_CHAIN_GAP_M + 1e-3:
                gap_viol += 1
        prev_site = site_id
        prev_row = (seq, e_up, e_down, slon, slat, elon, elat)

    if mono_viol:
        report.violations.append(
            f"Found {mono_viol} elevation monotonicity violations inside candidate sites"
        )
    if gap_viol:
        report.violations.append(
            f"Found {gap_viol} sequence or spatial gap jumps inside candidate sites"
        )

    # 7. Existing plants sentinel hygiene
    cur.execute(
        """
        SELECT COUNT(*) FROM existing_plants
        WHERE latitude < -9000 OR longitude < -9000
           OR design_capacity_mw < -9000
           OR annual_generation_gwh < -9000
           OR hydraulic_head_m < -9000
        """
    )
    sentinel_viol = cur.fetchone()[0]
    if sentinel_viol:
        report.violations.append(
            f"Found {sentinel_viol} existing_plants rows with uncleaned -9999 sentinels"
        )

    conn.close()
    return report


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if not args:
        print("Usage: python3 -m examples.hydro.pipeline.invariants <catalog.sqlite>", file=sys.stderr)
        return 2
    report = verify_catalog_invariants(Path(args[0]))
    print(json.dumps(report.to_dict(), indent=2))
    return 0 if report.ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
