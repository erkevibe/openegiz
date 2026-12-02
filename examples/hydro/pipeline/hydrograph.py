"""Deterministic 12-month seasonal hydrograph, H-Q turbine envelopes, and What-If pre-feasibility engine.

All financial outputs are explicitly tagged as transparent parametric pre-feasibility
estimates and do not constitute a bankable engineering feasibility study.
"""

from __future__ import annotations

from typing import Any

from examples.hydro.pipeline.economics import (
    DEFAULT_LIFETIME_YR,
    DEFAULT_WACC,
    KZ_RES_TARIFF_USD_MWH,
    OPEX_FRACTION_OF_CAPEX,
    PREFEASIBILITY_BASIS,
    capital_recovery_factor,
)
from examples.hydro.pipeline.physics import (
    GRAVITY_M_S2,
    HOURS_PER_YEAR,
    OVERALL_EFFICIENCY,
    PLANT_AVAILABILITY,
    RHO_WATER_KG_M3,
    assign_turbine_class,
)

HYDROLOGICAL_SCENARIOS: tuple[str, ...] = ("normal", "drought_30", "wet_25")
SCENARIO_MULTIPLIERS: dict[str, float] = {
    "normal": 1.00,
    "drought_30": 0.70,
    "wet_25": 1.25,
}

DAYS_IN_MONTH: tuple[int, ...] = (31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)
MONTH_LABELS_EN: tuple[str, ...] = (
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
)

# Normalized seasonal regime shapes (Jan..Dec):
# - Glacial mountain rivers (Tian Shan, Dzungarian Alatau, Altai): peak in July-August
# - Snowmelt steppe/foothill rivers (Irtysh/Ishim/Ural lowlands): peak in April-May
_GLACIAL_SHAPE: tuple[float, ...] = (
    0.10,
    0.08,
    0.15,
    0.32,
    0.62,
    0.86,
    1.00,
    0.94,
    0.58,
    0.32,
    0.18,
    0.12,
)
_SNOWMELT_SHAPE: tuple[float, ...] = (
    0.18,
    0.15,
    0.42,
    0.94,
    1.00,
    0.64,
    0.38,
    0.28,
    0.26,
    0.30,
    0.24,
    0.20,
)

ECO_STRESS_MARGIN = 1.15  # Stress warning when river discharge < 115% of Environmental Flow


def validate_scenario(scenario: str) -> str | None:
    if scenario not in SCENARIO_MULTIPLIERS:
        return (
            f"Invalid scenario '{scenario}'. "
            f"Expected one of: {', '.join(HYDROLOGICAL_SCENARIOS)}"
        )
    return None


def synthesize_monthly_hydrograph(
    q_avg_m3s: float,
    q_min_m3s: float | None,
    q_max_m3s: float | None,
    svi: float | None,
    eco_flow_m3s: float,
    q_design_m3s: float,
    net_head_m: float,
    glacier_presence: int | bool = 0,
    scenario: str = "normal",
    efficiency: float = OVERALL_EFFICIENCY,
) -> dict[str, Any]:
    """Synthesize a deterministic 12-month discharge, generation, and Eco-Flow hydrograph.

    The baseline ("normal") curve preserves exact annual mass balance around `q_avg_m3s`,
    stays strictly within `[q_min_m3s, q_max_m3s]`, modulates seasonal contrast with `svi`,
    and peaks in July-August for glacial rivers or April-May for snowmelt rivers.
    """
    err = validate_scenario(scenario)
    if err:
        raise ValueError(err)

    q_avg = max(0.05, float(q_avg_m3s))
    q_min = max(0.0, float(q_min_m3s)) if q_min_m3s is not None and q_min_m3s >= 0 else q_avg * 0.35
    q_max = max(q_avg, float(q_max_m3s)) if q_max_m3s is not None and q_max_m3s > 0 else q_avg * 2.4
    if q_min > q_avg:
        q_min = q_avg
    if q_max < q_avg:
        q_max = q_avg

    svi_val = max(0.2, float(svi)) if svi is not None and svi > 0 else 1.8
    eco_flow = max(0.0, float(eco_flow_m3s))
    q_design = max(eco_flow, float(q_design_m3s))
    q_turbine_cap = max(0.0, q_design - eco_flow)
    h_net = max(0.0, float(net_head_m))
    multiplier = SCENARIO_MULTIPLIERS[scenario]

    is_glacial = bool(glacier_presence)
    regime = "glacial" if is_glacial else "snowmelt"
    shape = _GLACIAL_SHAPE if is_glacial else _SNOWMELT_SHAPE

    shape_mean = sum(shape) / 12.0
    deltas = [u - shape_mean for u in shape]
    max_pos = max(deltas)
    min_neg = min(deltas)

    up_room = max(0.0, q_max - q_avg)
    down_room = max(0.0, q_avg - q_min)
    alpha_up = up_room / max_pos if max_pos > 0 else 0.0
    alpha_down = down_room / (-min_neg) if min_neg < 0 else 0.0
    alpha_max = min(alpha_up, alpha_down)

    # SVI modulates seasonal amplitude within the feasible [q_min, q_max] envelope
    svi_scale = max(0.35, min(1.0, 0.55 + 0.15 * max(0.0, svi_val)))
    alpha = alpha_max * svi_scale

    rated_power_mw = (
        RHO_WATER_KG_M3 * GRAVITY_M_S2 * efficiency * q_turbine_cap * h_net
    ) / 1_000_000.0

    months: list[dict[str, Any]] = []
    total_energy_gwh = 0.0
    power_sum = 0.0
    peak_power = 0.0
    eco_compliant_months = 0
    eco_stress_months = 0
    spill_months = 0
    q_river_sum = 0.0
    peak_month = 1
    peak_q = -1.0

    for idx in range(12):
        q_base = max(0.0, q_avg + alpha * deltas[idx])
        q_river = q_base * multiplier
        if q_river > peak_q:
            peak_q = q_river
            peak_month = idx + 1

        eco_ok = q_river >= eco_flow - 1e-9
        eco_stress = eco_flow > 0.0 and q_river < eco_flow * ECO_STRESS_MARGIN
        if eco_ok:
            eco_compliant_months += 1
        if eco_stress:
            eco_stress_months += 1

        q_bypass = min(q_river, eco_flow)
        q_available = max(0.0, q_river - eco_flow)
        q_diverted = min(q_available, q_turbine_cap)
        q_spill = max(0.0, q_available - q_diverted)
        if q_spill > 1e-6:
            spill_months += 1

        power_mw = (
            RHO_WATER_KG_M3 * GRAVITY_M_S2 * efficiency * q_diverted * h_net
        ) / 1_000_000.0
        energy_gwh = power_mw * DAYS_IN_MONTH[idx] * 24.0 * PLANT_AVAILABILITY / 1000.0

        total_energy_gwh += energy_gwh
        power_sum += power_mw
        peak_power = max(peak_power, power_mw)
        q_river_sum += q_river

        months.append(
            {
                "month": idx + 1,
                "month_label_en": MONTH_LABELS_EN[idx],
                "days": DAYS_IN_MONTH[idx],
                "q_base_m3s": round(q_base, 4),
                "q_river_m3s": round(q_river, 4),
                "q_bypass_m3s": round(q_bypass, 4),
                "q_diverted_m3s": round(q_diverted, 4),
                "q_spill_m3s": round(q_spill, 4),
                "eco_flow_m3s": round(eco_flow, 4),
                "eco_flow_ok": eco_ok,
                "eco_stress": eco_stress,
                "power_mw": round(power_mw, 4),
                "energy_gwh": round(energy_gwh, 4),
            }
        )

    capacity_factor = (
        min(1.0, (total_energy_gwh * 1000.0) / (rated_power_mw * HOURS_PER_YEAR))
        if rated_power_mw > 1e-9
        else 0.0
    )

    return {
        "scenario": scenario,
        "scenario_multiplier": multiplier,
        "regime": regime,
        "peak_month": peak_month,
        "eco_flow_m3s": round(eco_flow, 4),
        "q_design_m3s": round(q_design, 4),
        "q_turbine_cap_m3s": round(q_turbine_cap, 4),
        "months": months,
        "summary": {
            "annual_energy_gwh": round(total_energy_gwh, 4),
            "mean_power_mw": round(power_sum / 12.0, 4),
            "peak_power_mw": round(peak_power, 4),
            "rated_power_mw": round(rated_power_mw, 4),
            "capacity_factor": round(capacity_factor, 4),
            "eco_compliant_months": eco_compliant_months,
            "eco_stress_months": eco_stress_months,
            "eco_compliance_pct": round((eco_compliant_months / 12.0) * 100.0, 1),
            "spill_months": spill_months,
            "mean_q_river_m3s": round(q_river_sum / 12.0, 4),
        },
    }


def classify_hq_point(net_head_m: float, q_turbine_m3s: float) -> str:
    """Classify a (net_head_m, q_turbine_m3s) operating point using pipeline/physics.py."""
    return assign_turbine_class(net_head_m=net_head_m, q_turbine_m3s=q_turbine_m3s)


def get_hq_turbine_envelopes() -> list[dict[str, Any]]:
    """Return H-Q operating envelope polygons in (q_m3s, net_head_m) log-log space.

    Boundaries partition Q in [0.1, 1000] m3/s and H in [2, 1000] m strictly consistent
    with `examples.hydro.pipeline.physics.assign_turbine_class`.
    """
    return [
        {
            "turbine_class": "Pelton",
            "color": "#c84b31",
            "label_point": [1.0, 360.0],
            "polygon": [
                [0.1, 100.0],
                [5.0, 100.0],
                [5.0, 200.0],
                [1000.0, 200.0],
                [1000.0, 1000.0],
                [0.1, 1000.0],
            ],
        },
        {
            "turbine_class": "Turgo",
            "color": "#9a6b2f",
            "label_point": [1.3, 72.0],
            "polygon": [
                [0.1, 50.0],
                [8.0, 50.0],
                [8.0, 200.0],
                [5.0, 200.0],
                [5.0, 100.0],
                [0.1, 100.0],
            ],
        },
        {
            "turbine_class": "Francis",
            "color": "#184e77",
            "label_point": [45.0, 95.0],
            "polygon": [
                [0.1, 30.0],
                [15.0, 30.0],
                [15.0, 50.0],
                [1000.0, 50.0],
                [1000.0, 200.0],
                [8.0, 200.0],
                [8.0, 50.0],
                [0.1, 50.0],
            ],
        },
        {
            "turbine_class": "Kaplan",
            "color": "#1f7a6e",
            "label_point": [80.0, 11.0],
            "polygon": [
                [0.1, 2.0],
                [1000.0, 2.0],
                [1000.0, 50.0],
                [15.0, 50.0],
                [15.0, 30.0],
                [0.1, 30.0],
            ],
        },
    ]


def compute_whatif_prefeasibility(
    *,
    power_mw: float,
    net_head_m: float,
    q_avg_m3s: float,
    q_min_m3s: float | None,
    q_max_m3s: float | None,
    svi: float | None,
    q_design_m3s: float,
    eco_flow_m3s: float,
    glacier_presence: int | bool = 0,
    scenario: str = "normal",
    tariff_usd_mwh: float = KZ_RES_TARIFF_USD_MWH,
    capex_per_kw: float = 2400.0,
    wacc_pct: float = DEFAULT_WACC * 100.0,
    lifetime_yr: int = DEFAULT_LIFETIME_YR,
    opex_fraction: float = OPEX_FRACTION_OF_CAPEX,
) -> dict[str, Any]:
    """Recompute seasonal hydrograph and pre-feasibility economics under What-If parameters."""
    hydro = synthesize_monthly_hydrograph(
        q_avg_m3s=q_avg_m3s,
        q_min_m3s=q_min_m3s,
        q_max_m3s=q_max_m3s,
        svi=svi,
        eco_flow_m3s=eco_flow_m3s,
        q_design_m3s=q_design_m3s,
        net_head_m=net_head_m,
        glacier_presence=glacier_presence,
        scenario=scenario,
    )

    rated_mw = max(0.05, float(power_mw))
    unit_capex = max(500.0, float(capex_per_kw))
    tariff = max(1.0, float(tariff_usd_mwh))
    wacc = max(0.0, float(wacc_pct) / 100.0)
    life = max(5, int(lifetime_yr))

    capex_usd = rated_mw * 1000.0 * unit_capex
    opex_usd_yr = max(0.0, float(opex_fraction)) * capex_usd
    crf = capital_recovery_factor(wacc, life)
    annual_cost_usd = capex_usd * crf + opex_usd_yr

    annual_energy_gwh = float(hydro["summary"]["annual_energy_gwh"])
    annual_mwh = annual_energy_gwh * 1000.0
    capacity_factor = (
        min(1.0, annual_mwh / (rated_mw * HOURS_PER_YEAR)) if rated_mw > 0.0 else 0.0
    )

    lcoe_usd_mwh = round(annual_cost_usd / annual_mwh, 2) if annual_mwh > 1e-6 else None
    annual_revenue_usd = annual_mwh * tariff
    net_cashflow_usd = annual_revenue_usd - opex_usd_yr
    simple_payback_yr = (
        round(capex_usd / net_cashflow_usd, 2) if net_cashflow_usd > 1e-6 else None
    )
    npv_usd = round((net_cashflow_usd / crf) - capex_usd, 2) if crf > 1e-9 else None

    return {
        "scenario": scenario,
        "scenario_multiplier": SCENARIO_MULTIPLIERS[scenario],
        "inputs": {
            "tariff_usd_mwh": round(tariff, 2),
            "capex_per_kw": round(unit_capex, 2),
            "wacc_pct": round(wacc * 100.0, 2),
            "lifetime_yr": life,
        },
        "hydrograph": hydro,
        "economics": {
            "rated_power_mw": round(rated_mw, 4),
            "annual_energy_gwh": round(annual_energy_gwh, 4),
            "capacity_factor": round(capacity_factor, 4),
            "capex_usd": round(capex_usd, 2),
            "capex_per_kw": round(unit_capex, 2),
            "opex_usd_yr": round(opex_usd_yr, 2),
            "lcoe_usd_mwh": lcoe_usd_mwh,
            "annual_revenue_usd": round(annual_revenue_usd, 2),
            "net_cashflow_usd": round(net_cashflow_usd, 2),
            "simple_payback_yr": simple_payback_yr,
            "npv_usd": npv_usd,
            "eco_compliant_months": hydro["summary"]["eco_compliant_months"],
            "eco_stress_months": hydro["summary"]["eco_stress_months"],
            "eco_compliance_pct": hydro["summary"]["eco_compliance_pct"],
            "is_prefeasibility_estimate": True,
            "economics_basis": PREFEASIBILITY_BASIS,
        },
    }


def extract_engineering_params(passport: dict[str, Any]) -> dict[str, Any]:
    """Normalize a Candidate Site or Existing Plant passport into engineering inputs."""
    if passport.get("kind") == "candidate_site":
        elev_intake = float(passport.get("elevation_intake_m") or 1200.0)
        svi = float(passport.get("svi") or 1.8)
        glacier_signal = bool(passport.get("glacier_presence")) or elev_intake >= 1800.0 or svi >= 2.0
        gross_head = max(2.0, float(passport.get("gross_head_m") or 20.0))
        net_head = max(2.0, float(passport.get("net_head_m") or gross_head * 0.94))
        length_m = max(250.0, float(passport.get("conveyance_length_m") or 1500.0))
        q_turbine = max(0.1, float(passport.get("q_turbine_m3s") or 5.0))
        eco_flow = max(0.0, float(passport.get("eco_flow_m3s") or q_turbine * 0.2))
        q_design = max(eco_flow + q_turbine, float(passport.get("q_design_m3s") or (q_turbine + eco_flow)))
        q_avg = max(0.1, float(passport.get("q_avg_m3s") or q_design * 0.75))
        q_min = passport.get("q_min_m3s")
        q_max = passport.get("q_max_m3s")
        power_mw = max(0.1, float(passport.get("power_mw") or 1.0))
        capex_per_kw = float(passport.get("capex_per_kw") or 2400.0)
        turbine_class = passport.get("turbine_class") or assign_turbine_class(net_head, q_turbine)
    else:
        # Existing Plant (HP:CA): infer hydraulic parameters cleanly from reported capacity & head
        head_raw = passport.get("hydraulic_head_m") or passport.get("dam_height_m")
        gross_head = max(5.0, float(head_raw)) if head_raw and float(head_raw) > 0 else 45.0
        net_head = round(gross_head * 0.95, 2)
        power_raw = passport.get("design_capacity_mw")
        power_mw = max(0.5, float(power_raw)) if power_raw and float(power_raw) > 0 else 15.0
        q_turbine = max(
            0.2,
            (power_mw * 1_000_000.0) / (RHO_WATER_KG_M3 * GRAVITY_M_S2 * OVERALL_EFFICIENCY * net_head),
        )
        eco_flow = round(q_turbine * 0.18, 3)
        q_design = round(q_turbine + eco_flow, 3)
        q_avg = round(q_design * 0.78, 3)
        q_min = round(q_avg * 0.38, 3)
        q_max = round(q_avg * 2.15, 3)
        basin_code = str(passport.get("basin_code") or "")
        glacier_signal = gross_head >= 150.0 or basin_code in ("ili_balkhash", "chu_talas")
        svi = 2.1 if glacier_signal else 1.4
        length_m = max(400.0, min(8000.0, gross_head * 14.0))
        capex_per_kw = 2200.0
        turbine_class = assign_turbine_class(net_head, q_turbine)

    slope_deg = round(
        min(45.0, max(2.0, (gross_head / max(100.0, length_m)) * 57.2958)),
        2,
    )
    return {
        "gross_head_m": round(gross_head, 2),
        "net_head_m": round(net_head, 2),
        "conveyance_length_m": round(length_m, 1),
        "slope_deg": slope_deg,
        "q_design_m3s": round(q_design, 4),
        "eco_flow_m3s": round(eco_flow, 4),
        "q_turbine_m3s": round(q_turbine, 4),
        "q_avg_m3s": round(q_avg, 4),
        "q_min_m3s": round(float(q_min), 4) if q_min is not None else round(q_avg * 0.35, 4),
        "q_max_m3s": round(float(q_max), 4) if q_max is not None else round(q_avg * 2.4, 4),
        "svi": round(svi, 3),
        "glacier_presence": 1 if glacier_signal else 0,
        "power_mw": round(power_mw, 4),
        "turbine_class": turbine_class,
        "default_tariff_usd_mwh": float(passport.get("tariff_usd_mwh") or KZ_RES_TARIFF_USD_MWH),
        "default_capex_per_kw": round(capex_per_kw, 2),
        "default_wacc_pct": round(float(passport.get("wacc") or DEFAULT_WACC) * 100.0, 2),
    }


def build_site_engineering_bundle(
    passport: dict[str, Any],
    scenario: str = "normal",
) -> dict[str, Any]:
    """Build the full engineering bundle attached to a Site or Plant Passport."""
    params = extract_engineering_params(passport)
    whatif = compute_whatif_prefeasibility(
        power_mw=params["power_mw"],
        net_head_m=params["net_head_m"],
        q_avg_m3s=params["q_avg_m3s"],
        q_min_m3s=params["q_min_m3s"],
        q_max_m3s=params["q_max_m3s"],
        svi=params["svi"],
        q_design_m3s=params["q_design_m3s"],
        eco_flow_m3s=params["eco_flow_m3s"],
        glacier_presence=params["glacier_presence"],
        scenario=scenario,
        tariff_usd_mwh=params["default_tariff_usd_mwh"],
        capex_per_kw=params["default_capex_per_kw"],
        wacc_pct=params["default_wacc_pct"],
    )
    return {
        "cutaway_params": {
            "gross_head_m": params["gross_head_m"],
            "net_head_m": params["net_head_m"],
            "conveyance_length_m": params["conveyance_length_m"],
            "slope_deg": params["slope_deg"],
            "turbine_class": params["turbine_class"],
            "q_design_m3s": params["q_design_m3s"],
            "eco_flow_m3s": params["eco_flow_m3s"],
            "q_turbine_m3s": params["q_turbine_m3s"],
        },
        "hq_point": {
            "q_turbine_m3s": params["q_turbine_m3s"],
            "net_head_m": params["net_head_m"],
            "turbine_class": params["turbine_class"],
        },
        "defaults": {
            "tariff_usd_mwh": params["default_tariff_usd_mwh"],
            "capex_per_kw": params["default_capex_per_kw"],
            "wacc_pct": params["default_wacc_pct"],
            "glacier_presence": params["glacier_presence"],
            "svi": params["svi"],
            "q_avg_m3s": params["q_avg_m3s"],
            "q_min_m3s": params["q_min_m3s"],
            "q_max_m3s": params["q_max_m3s"],
            "power_mw": params["power_mw"],
        },
        "whatif": whatif,
    }
