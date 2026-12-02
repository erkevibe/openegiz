"""Hydropower physics, H-Q turbine envelopes, and feasibility risk scoring."""

from __future__ import annotations

from dataclasses import dataclass

RHO_WATER_KG_M3 = 1000.0
GRAVITY_M_S2 = 9.81
OVERALL_EFFICIENCY = 0.85
CONVEYANCE_FRICTION_SLOPE = 0.0015  # 1.5 m head loss per km of headrace conveyance
MINOR_PENSTOCK_LOSS_FRACTION = 0.03  # 3% of gross head for intake/penstock/valves
MIN_NET_HEAD_M = 2.0
MIN_TURBINE_FLOW_M3S = 0.05
MIN_POWER_MW = 0.1
PLANT_AVAILABILITY = 0.95
HOURS_PER_YEAR = 8760.0

VALID_TURBINE_CLASSES = ("Pelton", "Turgo", "Francis", "Kaplan")


@dataclass(frozen=True)
class HydraulicsResult:
    gross_head_m: float
    friction_loss_m: float
    net_head_m: float
    q_design_m3s: float
    eco_flow_m3s: float
    q_turbine_m3s: float
    power_mw: float
    capacity_factor: float
    annual_energy_gwh: float
    turbine_class: str


def compute_friction_loss_m(gross_head_m: float, conveyance_length_m: float) -> float:
    """Compute hydraulic conveyance + penstock friction head loss in meters."""
    if gross_head_m <= 0.0:
        return 0.0
    length = max(0.0, conveyance_length_m)
    return CONVEYANCE_FRICTION_SLOPE * length + MINOR_PENSTOCK_LOSS_FRACTION * gross_head_m


def assign_turbine_class(net_head_m: float, q_turbine_m3s: float) -> str:
    """Assign turbine runner class via standard H-Q engineering envelopes."""
    if net_head_m >= 200.0 or (net_head_m >= 100.0 and q_turbine_m3s <= 5.0):
        return "Pelton"
    if 50.0 <= net_head_m < 200.0 and q_turbine_m3s <= 8.0:
        return "Turgo"
    if net_head_m < 30.0 or (net_head_m < 50.0 and q_turbine_m3s >= 15.0):
        return "Kaplan"
    return "Francis"


def evaluate_hydraulics(
    gross_head_m: float,
    conveyance_length_m: float,
    q_design_m3s: float,
    eco_flow_m3s: float,
    q_avg_m3s: float,
    svi: float,
) -> HydraulicsResult | None:
    """Evaluate Net Head, usable flow after Environmental Flow, capacity, and energy."""
    if gross_head_m <= 0.0 or conveyance_length_m <= 0.0:
        return None
    q_design = max(0.0, q_design_m3s)
    eco_flow = max(0.0, eco_flow_m3s)
    q_turbine = max(0.0, q_design - eco_flow)
    if q_turbine < MIN_TURBINE_FLOW_M3S:
        return None

    friction_loss = compute_friction_loss_m(gross_head_m, conveyance_length_m)
    net_head = gross_head_m - friction_loss
    if net_head < MIN_NET_HEAD_M or net_head >= gross_head_m:
        return None

    power_mw = (
        RHO_WATER_KG_M3 * GRAVITY_M_S2 * OVERALL_EFFICIENCY * q_turbine * net_head
    ) / 1_000_000.0
    if power_mw < MIN_POWER_MW:
        return None

    q_usable_avg = max(0.0, max(0.0, q_avg_m3s) - eco_flow)
    flow_ratio = min(1.0, q_usable_avg / q_turbine) if q_turbine > 0.0 else 0.0
    variability_penalty = 1.0 / (1.0 + 0.08 * max(0.0, svi - 1.0))
    capacity_factor = max(0.20, min(0.85, flow_ratio * variability_penalty * PLANT_AVAILABILITY))
    annual_energy_gwh = power_mw * capacity_factor * HOURS_PER_YEAR / 1000.0
    if annual_energy_gwh <= 0.0:
        return None

    turbine_class = assign_turbine_class(net_head, q_turbine)
    return HydraulicsResult(
        gross_head_m=round(gross_head_m, 3),
        friction_loss_m=round(friction_loss, 3),
        net_head_m=round(net_head, 3),
        q_design_m3s=round(q_design, 4),
        eco_flow_m3s=round(eco_flow, 4),
        q_turbine_m3s=round(q_turbine, 4),
        power_mw=round(power_mw, 4),
        capacity_factor=round(capacity_factor, 4),
        annual_energy_gwh=round(annual_energy_gwh, 4),
        turbine_class=turbine_class,
    )


def compute_risk_score(
    landslide_class: int,
    pga_class: int,
    ecological_class: int,
    dist2road_km: float,
    dist2population_km: float,
) -> tuple[float, str]:
    """Composite 0-100 feasibility risk score (lower is better) and risk class."""
    ls_norm = max(0.0, min(1.0, (landslide_class - 1) / 5.0))
    pga_norm = 1.0 if pga_class > 0 else 0.0
    eco_norm = max(0.0, min(1.0, ecological_class / 2.0))
    road_norm = max(0.0, min(1.0, max(0.0, dist2road_km) / 50.0))
    pop_norm = max(0.0, min(1.0, max(0.0, dist2population_km) / 80.0))

    score = round(
        100.0
        * (
            0.35 * ls_norm
            + 0.20 * pga_norm
            + 0.15 * eco_norm
            + 0.20 * road_norm
            + 0.10 * pop_norm
        ),
        2,
    )
    if score < 30.0:
        risk_class = "low"
    elif score < 60.0:
        risk_class = "medium"
    else:
        risk_class = "high"
    return score, risk_class
