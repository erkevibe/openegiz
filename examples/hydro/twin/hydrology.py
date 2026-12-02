"""Seasonal 365-day hydrological model and Eclipse Ditto Twin payload builders for OpenEgiz Hydro."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Any

from examples.hydro.portal.basins import BASIN_LABELS, classify_basin

HYDRO_NAMESPACE = "org.openegiz.hydro"
DEFAULT_POLICY_ID = "default:basic_policy"

SCENARIO_MULTIPLIERS: dict[str, float] = {
    "normal": 1.0,
    "drought_30": 0.70,
    "wet_25": 1.25,
}
VALID_SCENARIOS = tuple(SCENARIO_MULTIPLIERS.keys())

# Water density * gravity * overall electromechanical efficiency (85%)
_HYDROPOWER_COEFF_MW = 1000.0 * 9.81 * 0.85 / 1_000_000.0

_SLUG_RE = re.compile(r"[^a-z0-9]+")


def _slug(raw: str, max_len: int = 48) -> str:
    cleaned = _SLUG_RE.sub("-", raw.strip().lower()).strip("-")
    return (cleaned or "asset")[:max_len].strip("-")


def basin_thing_id(basin_code: str) -> str:
    """Return canonical Ditto thing_id for a Kazakhstan hydrographic basin parent Twin."""
    return f"{HYDRO_NAMESPACE}:basin-{_slug(basin_code)}"


def candidate_site_thing_id(site_id: str) -> str:
    """Return deterministic Ditto thing_id for a promoted Candidate Site."""
    return f"{HYDRO_NAMESPACE}:site-{_slug(site_id, max_len=56)}"


def existing_plant_thing_id(feature_id: str, name: str | None = None) -> str:
    """Return deterministic Ditto thing_id for an Existing Plant."""
    base = name or feature_id
    slug = _slug(base, max_len=36)
    fid_slug = _slug(feature_id, max_len=16)
    if fid_slug and fid_slug not in slug:
        return f"{HYDRO_NAMESPACE}:plant-{slug}-{fid_slug}"
    return f"{HYDRO_NAMESPACE}:plant-{slug}"


def normalize_scenario_mode(mode: str | None) -> str:
    if not mode:
        return "normal"
    cleaned = str(mode).strip().lower()
    if cleaned not in SCENARIO_MULTIPLIERS:
        raise ValueError(
            f"Invalid scenario_mode '{mode}'. Expected one of: {', '.join(VALID_SCENARIOS)}"
        )
    return cleaned


@dataclass
class HydroAssetSpec:
    """Runtime hydrological parameters for a live OpenEgiz Hydro Twin."""

    thing_id: str
    name: str
    asset_kind: str  # "existing_plant" | "candidate_site"
    basin_code: str
    parent_id: str
    q_min_m3s: float
    q_avg_m3s: float
    q_max_m3s: float
    q_design_m3s: float
    eco_flow_m3s: float
    net_head_m: float
    svi: float = 1.2
    glacier_presence: int = 0
    turbine_class: str = "Francis"
    swot_visible: bool = False
    swot_baseline_wse_m: float | None = None
    scenario_mode: str = "normal"
    catalog_id: str = ""
    rated_power_mw: float | None = None

    def rated_power_cap_mw(self) -> float:
        """Nameplate power the live twin may not exceed.

        Uses the catalogue capacity when known. Otherwise it is derived the same way the catalogue
        derives it: candidate sites divert design flow minus the environmental flow, while existing
        plants were specified from capacity so their design flow already is the turbine flow.
        """
        if self.rated_power_mw is not None and float(self.rated_power_mw) > 0:
            return float(self.rated_power_mw)
        q_turbine = float(self.q_design_m3s)
        if self.asset_kind == "candidate_site":
            q_turbine = max(0.0, q_turbine - float(self.eco_flow_m3s))
        return _HYDROPOWER_COEFF_MW * q_turbine * float(self.net_head_m)

    def is_glacial_regime(self) -> bool:
        """Glacial mountain rivers peak in summer (Jul-Aug); snowmelt steppe rivers peak in spring."""
        return int(self.glacier_presence or 0) > 0


def _positive_or_none(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def derive_twin_hydro_attributes(record: dict[str, Any]) -> tuple[int, bool, float | None]:
    """Derive (glacier_presence, swot_visible, swot_baseline_wse_m) from real catalog/SWOT attributes.

    Never guesses from basin_code:
    - `glacier_presence` comes from BOKU `river_segments` (`MAX(glacier_presence)` on the site's
      catalog passport) or, for HP:CA Existing Plants without segment rows, from validation typology
      (`mountain_diversion`) or high hydraulic head (>= 150 m).
    - `swot_visible` and `swot_baseline_wse_m` come from `swot_site_audit` and `swot_reaches`.
    """
    if record.get("glacier_presence") is not None:
        glacier_presence = 1 if int(record["glacier_presence"]) > 0 else 0
    elif record.get("kind") == "existing_plant":
        val = record.get("validation") or {}
        head = float(record.get("hydraulic_head_m") or 0.0)
        glacier_presence = 1 if (val.get("typology") == "mountain_diversion" or head >= 150.0) else 0
    else:
        glacier_presence = 0

    swot = record.get("swot") or {}
    swot_visible = bool(swot) and not bool(swot.get("blind_zone", True))
    swot_baseline_wse_m: float | None = None
    if swot_visible:
        reach = swot.get("reach") or {}
        if reach.get("mean_wse_m") is not None:
            swot_baseline_wse_m = round(float(reach["mean_wse_m"]), 3)
        elif record.get("elevation_powerhouse_m") is not None:
            swot_baseline_wse_m = round(float(record["elevation_powerhouse_m"]), 3)

    return glacier_presence, swot_visible, swot_baseline_wse_m


def _seasonal_shape(day_of_year: float, is_glacial: bool, svi: float) -> float:
    """Return normalized seasonal weight in [0, 1] for day_of_year in [1, 365].

    Glacial mountain rivers peak in mid-summer (~day 205, July 24) from alpine ice/snow melt.
    Snowmelt steppe / lowland rivers peak in spring (~day 118, April 28) during spring freshet.
    """
    d = ((float(day_of_year) - 1.0) % 365.0) + 1.0
    if is_glacial:
        peak_day = 205.0
        sigma = 38.0
        secondary_peak = 135.0
        secondary_amp = 0.22
    else:
        peak_day = 118.0
        sigma = 32.0
        secondary_peak = 265.0
        secondary_amp = 0.12

    def _gauss(center: float, width: float) -> float:
        delta = min(abs(d - center), 365.0 - abs(d - center))
        return math.exp(-0.5 * (delta / width) ** 2)

    raw = _gauss(peak_day, sigma) + secondary_amp * _gauss(secondary_peak, sigma * 1.15)
    # Modulate sharpness slightly by BOKU Seasonal Variability Index (SVI)
    sharpness = max(0.75, min(1.5, 0.85 + 0.25 * max(0.2, float(svi))))
    return max(0.0, min(1.0, raw ** sharpness))


def compute_seasonal_telemetry(
    spec: HydroAssetSpec,
    day_of_year: float,
    *,
    scenario_mode: str | None = None,
    prev_energy_mwh: float = 0.0,
    dt_hours: float = 24.0,
) -> dict[str, dict[str, Any]]:
    """Compute plain-JSON Telemetry features for a Hydro Twin on a given day of year."""
    scenario = normalize_scenario_mode(scenario_mode or spec.scenario_mode)
    mult = SCENARIO_MULTIPLIERS[scenario]

    q_min = max(0.05, float(spec.q_min_m3s))
    q_avg = max(q_min, float(spec.q_avg_m3s))
    q_max = max(q_avg * 1.1, float(spec.q_max_m3s))
    q_design = max(0.1, float(spec.q_design_m3s))
    eco_flow = max(0.0, float(spec.eco_flow_m3s))

    w = _seasonal_shape(day_of_year, spec.is_glacial_regime(), spec.svi)
    # Blend q_min -> q_max with realistic mid-range anchored to q_avg
    base_q = q_min + (q_max - q_min) * w
    # Pull gently toward q_avg so annual mean stays close to BOKU q_avg
    mean_factor = (q_avg / max(0.05, q_min + 0.30 * (q_max - q_min)))
    mean_factor = max(0.75, min(1.25, mean_factor))
    discharge = max(0.01, base_q * mean_factor * mult)

    eco_flow_ok = discharge >= eco_flow
    q_available = max(0.0, discharge - eco_flow) if eco_flow_ok else 0.0
    q_turbine = min(q_design, q_available)

    # Slight head adjustment (+/- 2%) with discharge/tailwater stage
    stage_ratio = (discharge / max(0.1, q_avg)) ** 0.35 - 1.0
    net_head = max(1.0, float(spec.net_head_m) * (1.0 + 0.015 * max(-1.0, min(1.5, stage_ratio))))

    power_mw = min(spec.rated_power_cap_mw(), max(0.0, _HYDROPOWER_COEFF_MW * q_turbine * net_head))
    energy_mwh = max(0.0, float(prev_energy_mwh)) + power_mw * max(0.0, float(dt_hours))

    features: dict[str, dict[str, Any]] = {
        "discharge_m3s": {"value": round(discharge, 3), "unit": "m3/s"},
        "net_head_m": {"value": round(net_head, 2), "unit": "m"},
        "power_mw": {"value": round(power_mw, 3), "unit": "MW"},
        "energy_mwh": {"value": round(energy_mwh, 2), "unit": "MWh"},
        "eco_flow_ok": {"value": bool(eco_flow_ok)},
        "scenario_mode": {"value": scenario},
    }

    if spec.swot_visible and spec.swot_baseline_wse_m is not None:
        stage_m = 0.85 * max(-1.5, min(2.5, (discharge / max(0.1, q_avg)) ** 0.4 - 1.0))
        wse_m = float(spec.swot_baseline_wse_m) + stage_m
        features["swot_wse_m"] = {"value": round(wse_m, 2), "unit": "m"}

    return features


def build_basin_twin_definition(basin_code: str) -> dict[str, Any]:
    """Build Eclipse Ditto Thing JSON for a Kazakhstan hydrographic basin parent Twin."""
    labels = BASIN_LABELS.get(basin_code, {"en": basin_code, "kz": basin_code})
    return {
        "policyId": DEFAULT_POLICY_ID,
        "attributes": {
            "name": f"{labels['en']} Basin",
            "name_kz": labels["kz"],
            "_isType": False,
            "kind": "hydro_basin",
            "basin_code": basin_code,
            "country": "KZ",
        },
        "features": {
            "active_twins": {"properties": {"value": 0, "unit": "twins"}},
        },
    }


def _wrap_ditto_features(plain_features: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {feat: {"properties": props} for feat, props in plain_features.items()}


def build_candidate_site_twin_definition(
    site: dict[str, Any],
    *,
    scenario_mode: str = "normal",
    glacier_presence: int = 0,
    swot_visible: bool = False,
    swot_baseline_wse_m: float | None = None,
) -> dict[str, Any]:
    """Build Eclipse Ditto Thing JSON for a planned-asset Candidate Site Twin."""
    scenario = normalize_scenario_mode(scenario_mode)
    intake_lon = float(site.get("intake_lon", 77.0))
    intake_lat = float(site.get("intake_lat", 43.0))
    ph_lon = float(site.get("powerhouse_lon", intake_lon))
    ph_lat = float(site.get("powerhouse_lat", intake_lat))
    mid_lon = round((intake_lon + ph_lon) * 0.5, 5)
    mid_lat = round((intake_lat + ph_lat) * 0.5, 5)
    basin_code = str(site.get("basin_code") or classify_basin(mid_lon, mid_lat))
    parent_id = basin_thing_id(basin_code)
    site_id = str(site["site_id"])
    thing_id = candidate_site_thing_id(site_id)

    net_head = float(site.get("net_head_m") or site.get("gross_head_m") or 40.0)
    q_avg = float(site.get("q_avg_m3s") or site.get("q_design_m3s") or 5.0)
    q_min = float(site.get("q_min_m3s") or max(0.5, q_avg * 0.3))
    q_max = float(site.get("q_max_m3s") or max(q_avg * 2.2, q_min * 2.5))
    q_design = float(site.get("q_design_m3s") or q_avg * 1.4)
    eco_flow = float(site.get("eco_flow_m3s") or max(0.2, q_min * 0.8))
    svi = float(site.get("svi") or 1.3)
    turbine_class = str(site.get("turbine_class") or "Francis")

    spec = HydroAssetSpec(
        thing_id=thing_id,
        name=f"Candidate {site_id}",
        asset_kind="candidate_site",
        basin_code=basin_code,
        parent_id=parent_id,
        q_min_m3s=q_min,
        q_avg_m3s=q_avg,
        q_max_m3s=q_max,
        q_design_m3s=q_design,
        eco_flow_m3s=eco_flow,
        net_head_m=net_head,
        svi=svi,
        glacier_presence=glacier_presence,
        turbine_class=turbine_class,
        swot_visible=swot_visible,
        swot_baseline_wse_m=swot_baseline_wse_m,
        scenario_mode=scenario,
        catalog_id=site_id,
        rated_power_mw=_positive_or_none(site.get("power_mw")),
    )
    initial_telemetry = compute_seasonal_telemetry(spec, day_of_year=150.0, scenario_mode=scenario)

    return {
        "policyId": DEFAULT_POLICY_ID,
        "attributes": {
            "name": f"Candidate {site_id}",
            "_isType": False,
            "_parents": [parent_id],
            "kind": "hydro_planned_asset",
            "asset_status": "planned",
            "site_id": site_id,
            "profile": str(site.get("profile") or "max_sustainable_energy"),
            "backbone_id": int(site.get("backbone_id") or 0),
            "basin_code": basin_code,
            "turbine_class": turbine_class,
            "latitude": mid_lat,
            "longitude": mid_lon,
            "scenario_mode": scenario,
            "hydro_params": {
                "q_min_m3s": round(q_min, 3),
                "q_avg_m3s": round(q_avg, 3),
                "q_max_m3s": round(q_max, 3),
                "q_design_m3s": round(q_design, 3),
                "eco_flow_m3s": round(eco_flow, 3),
                "net_head_m": round(net_head, 2),
                "svi": round(svi, 3),
                "glacier_presence": int(glacier_presence),
                "swot_visible": bool(swot_visible),
                "swot_baseline_wse_m": swot_baseline_wse_m,
                "rated_power_mw": spec.rated_power_mw,
            },
        },
        "features": _wrap_ditto_features(initial_telemetry),
    }


def build_existing_plant_twin_definition(
    plant: dict[str, Any],
    *,
    scenario_mode: str = "normal",
    glacier_presence: int = 0,
    swot_visible: bool = False,
    swot_baseline_wse_m: float | None = None,
    hydro_params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build Eclipse Ditto Thing JSON for an Existing Plant Twin."""
    scenario = normalize_scenario_mode(scenario_mode)
    lon = float(plant.get("longitude") or 77.0)
    lat = float(plant.get("latitude") or 45.0)
    basin_code = str(plant.get("basin_code") or classify_basin(lon, lat, plant.get("basin_name")))
    parent_id = basin_thing_id(basin_code)
    feature_id = str(plant["feature_id"])
    name = str(plant.get("name") or feature_id)
    thing_id = existing_plant_thing_id(feature_id, name)

    cap_mw = float(plant.get("design_capacity_mw") or 25.0)
    head_m = float(plant.get("hydraulic_head_m") or (140.0 if not swot_visible else 42.0))
    # Derive physically consistent design discharge from P = rho * g * eta * Q * H
    inferred_q_design = max(1.0, cap_mw / max(0.001, _HYDROPOWER_COEFF_MW * head_m))
    hp = hydro_params or {}
    q_design = float(hp.get("q_design_m3s") or inferred_q_design)
    q_avg = float(hp.get("q_avg_m3s") or q_design * 0.65)
    q_min = float(hp.get("q_min_m3s") or q_avg * 0.35)
    q_max = float(hp.get("q_max_m3s") or q_avg * 2.4)
    eco_flow = float(hp.get("eco_flow_m3s") or q_min * 0.85)
    svi = float(hp.get("svi") or (1.6 if glacier_presence else 1.25))

    spec = HydroAssetSpec(
        thing_id=thing_id,
        name=name,
        asset_kind="existing_plant",
        basin_code=basin_code,
        parent_id=parent_id,
        q_min_m3s=q_min,
        q_avg_m3s=q_avg,
        q_max_m3s=q_max,
        q_design_m3s=q_design,
        eco_flow_m3s=eco_flow,
        net_head_m=head_m,
        svi=svi,
        glacier_presence=glacier_presence,
        turbine_class="Pelton" if head_m >= 180.0 else ("Kaplan" if head_m <= 25.0 else "Francis"),
        swot_visible=swot_visible,
        swot_baseline_wse_m=swot_baseline_wse_m,
        scenario_mode=scenario,
        catalog_id=feature_id,
        rated_power_mw=cap_mw,
    )
    initial_telemetry = compute_seasonal_telemetry(spec, day_of_year=150.0, scenario_mode=scenario)

    return {
        "policyId": DEFAULT_POLICY_ID,
        "attributes": {
            "name": name,
            "_isType": False,
            "_parents": [parent_id],
            "kind": "hydro_existing_plant",
            "asset_status": "operational" if plant.get("operational_status") == 1 else "planned",
            "feature_id": feature_id,
            "river_name": plant.get("river_name") or "",
            "basin_code": basin_code,
            "design_capacity_mw": cap_mw,
            "latitude": round(lat, 5),
            "longitude": round(lon, 5),
            "scenario_mode": scenario,
            "hydro_params": {
                "q_min_m3s": round(q_min, 3),
                "q_avg_m3s": round(q_avg, 3),
                "q_max_m3s": round(q_max, 3),
                "q_design_m3s": round(q_design, 3),
                "eco_flow_m3s": round(eco_flow, 3),
                "net_head_m": round(head_m, 2),
                "svi": round(svi, 3),
                "glacier_presence": int(glacier_presence),
                "swot_visible": bool(swot_visible),
                "swot_baseline_wse_m": swot_baseline_wse_m,
                "rated_power_mw": spec.rated_power_mw,
            },
        },
        "features": _wrap_ditto_features(initial_telemetry),
    }


def spec_from_ditto_thing(thing: dict[str, Any]) -> HydroAssetSpec | None:
    """Parse a Ditto Thing JSON object into a HydroAssetSpec for the seasonal simulator."""
    thing_id = thing.get("thingId") or ""
    if not thing_id.startswith(f"{HYDRO_NAMESPACE}:"):
        return None
    attrs = thing.get("attributes") or {}
    kind = attrs.get("kind")
    if kind not in ("hydro_existing_plant", "hydro_planned_asset"):
        return None
    hp = attrs.get("hydro_params") or {}
    features = thing.get("features") or {}
    feat_scenario = (
        (features.get("scenario_mode") or {}).get("properties", {}).get("value")
    )
    raw_scenario = attrs.get("scenario_mode") or feat_scenario or "normal"
    try:
        scenario = normalize_scenario_mode(raw_scenario)
    except ValueError:
        scenario = "normal"

    parents = attrs.get("_parents") or []
    basin_code = str(attrs.get("basin_code") or "ili_balkhash")
    return HydroAssetSpec(
        thing_id=thing_id,
        name=str(attrs.get("name") or thing_id),
        asset_kind="existing_plant" if kind == "hydro_existing_plant" else "candidate_site",
        basin_code=basin_code,
        parent_id=parents[0] if parents else basin_thing_id(basin_code),
        q_min_m3s=float(hp.get("q_min_m3s") or 2.0),
        q_avg_m3s=float(hp.get("q_avg_m3s") or 8.0),
        q_max_m3s=float(hp.get("q_max_m3s") or 20.0),
        q_design_m3s=float(hp.get("q_design_m3s") or 12.0),
        eco_flow_m3s=float(hp.get("eco_flow_m3s") or 2.5),
        net_head_m=float(hp.get("net_head_m") or 45.0),
        svi=float(hp.get("svi") or 1.25),
        glacier_presence=int(hp.get("glacier_presence") or 0),
        turbine_class=str(attrs.get("turbine_class") or "Francis"),
        swot_visible=bool(hp.get("swot_visible", False)),
        swot_baseline_wse_m=(
            float(hp["swot_baseline_wse_m"])
            if hp.get("swot_baseline_wse_m") is not None
            else None
        ),
        scenario_mode=scenario,
        catalog_id=str(attrs.get("site_id") or attrs.get("feature_id") or ""),
        rated_power_mw=_positive_or_none(hp.get("rated_power_mw")),
    )
