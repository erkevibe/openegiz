"""Parametric pre-feasibility economics using IRENA/Hydro4U & KZ RES benchmarks.

All outputs are explicitly labeled as transparent parametric pre-feasibility
estimates and do not constitute a bankable engineering feasibility study.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

# Open benchmark constants (IRENA Renewable Power Generation Costs 2023/2024,
# Hydro4U Central Asia small/medium hydro correlations, KOREM KZ RES auctions).
DEFAULT_WACC = 0.09
DEFAULT_LIFETIME_YR = 40
OPEX_FRACTION_OF_CAPEX = 0.025
KZ_RES_TARIFF_USD_MWH = 65.0  # Kazakhstan RES hydro auction reference tariff
ROAD_COST_USD_PER_KM = 180_000.0
GRID_COST_USD_PER_KM = 85_000.0
PREFEASIBILITY_BASIS = (
    "Pre-feasibility estimate (IRENA/Hydro4U parametric scaling + "
    "Kazakhstan RES auction reference tariff 65 USD/MWh; not bankable)"
)


@dataclass(frozen=True)
class EconomicsResult:
    capex_usd: float
    capex_per_kw: float
    opex_usd_yr: float
    wacc: float
    lifetime_yr: int
    lcoe_usd_mwh: float
    tariff_usd_mwh: float
    simple_payback_yr: float | None
    is_prefeasibility_estimate: bool
    economics_basis: str


def capital_recovery_factor(wacc: float, lifetime_yr: int) -> float:
    if wacc <= 0.0:
        return 1.0 / lifetime_yr
    factor = (1.0 + wacc) ** lifetime_yr
    return (wacc * factor) / (factor - 1.0)


def compute_prefeasibility_economics(
    power_mw: float,
    net_head_m: float,
    annual_energy_gwh: float,
    conveyance_length_m: float,
    q_turbine_m3s: float,
    dist2road_km: float,
    dist2population_km: float,
    wacc: float = DEFAULT_WACC,
    lifetime_yr: int = DEFAULT_LIFETIME_YR,
    tariff_usd_mwh: float = KZ_RES_TARIFF_USD_MWH,
) -> EconomicsResult:
    """Compute parametric pre-feasibility CAPEX, OPEX, LCOE, and simple payback."""
    p_mw = max(0.05, power_mw)
    h_net = max(5.0, net_head_m)
    base_capex_per_kw = 2400.0 * ((p_mw / 10.0) ** -0.15) * ((h_net / 50.0) ** -0.12)
    base_capex_per_kw = max(1400.0, min(5500.0, base_capex_per_kw))

    em_and_civil_usd = p_mw * 1000.0 * base_capex_per_kw
    conveyance_usd = max(0.0, conveyance_length_m) * (
        350.0 + 45.0 * math.sqrt(max(0.0, q_turbine_m3s))
    )
    road_usd = max(0.0, dist2road_km) * ROAD_COST_USD_PER_KM
    grid_usd = max(0.0, dist2population_km) * GRID_COST_USD_PER_KM

    capex_usd = em_and_civil_usd + conveyance_usd + road_usd + grid_usd
    capex_per_kw = capex_usd / (p_mw * 1000.0)
    opex_usd_yr = OPEX_FRACTION_OF_CAPEX * capex_usd

    crf = capital_recovery_factor(wacc, lifetime_yr)
    annual_cost_usd = capex_usd * crf + opex_usd_yr
    annual_mwh = max(1e-6, annual_energy_gwh * 1000.0)
    lcoe_usd_mwh = annual_cost_usd / annual_mwh

    annual_revenue_usd = annual_mwh * tariff_usd_mwh
    net_cashflow_usd = annual_revenue_usd - opex_usd_yr
    simple_payback_yr = (
        round(capex_usd / net_cashflow_usd, 2) if net_cashflow_usd > 0.0 else None
    )

    return EconomicsResult(
        capex_usd=round(capex_usd, 2),
        capex_per_kw=round(capex_per_kw, 2),
        opex_usd_yr=round(opex_usd_yr, 2),
        wacc=wacc,
        lifetime_yr=lifetime_yr,
        lcoe_usd_mwh=round(lcoe_usd_mwh, 2),
        tariff_usd_mwh=tariff_usd_mwh,
        simple_payback_yr=simple_payback_yr,
        is_prefeasibility_estimate=True,
        economics_basis=PREFEASIBILITY_BASIS,
    )
