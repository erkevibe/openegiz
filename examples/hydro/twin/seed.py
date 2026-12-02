#!/usr/bin/env python3
"""Idempotently seed 4-5 diverse Kazakhstan Hydro starter Twins into Eclipse Ditto and link thing_id in PostGIS."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

_REPO_SDK = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "sdk", "python"))
if os.path.isdir(_REPO_SDK) and _REPO_SDK not in sys.path:
    sys.path.insert(0, _REPO_SDK)

from openegiz import OpenEgizClient, OpenEgizError  # noqa: E402

from examples.hydro.portal.repository import (  # noqa: E402
    HydroRepository,
    PostgisHydroRepository,
    SiteFilters,
    SqliteHydroRepository,
)
from examples.hydro.twin.hydrology import (  # noqa: E402
    basin_thing_id,
    build_basin_twin_definition,
    build_candidate_site_twin_definition,
    build_existing_plant_twin_definition,
    candidate_site_thing_id,
    derive_twin_hydro_attributes,
    existing_plant_thing_id,
)


def select_starter_portfolio(repo: HydroRepository) -> dict[str, list[dict[str, Any]]]:
    """Select 4-5 diverse Kazakhstan Twins using real catalog & SWOT audit attributes:
    - 1-2 large SWOT-visible lowland/reservoir Existing Plants
    - 1 mountain diversion / SWOT blind-zone Existing Plant
    - 2 top optimizer Candidate Sites (preferring distinct basins)
    """
    plants = repo.list_existing_plants().get("plants", [])
    sites = repo.list_candidate_sites(
        SiteFilters(profile="max_sustainable_energy", limit=50)
    ).get("sites", [])

    enriched_plants: list[dict[str, Any]] = []
    for p in plants:
        passport = repo.get_plant_passport(p["feature_id"]) or {"kind": "existing_plant", **p}
        glacier_presence, swot_visible, swot_wse = derive_twin_hydro_attributes(passport)
        enriched_plants.append(
            {
                "plant": passport,
                "swot_visible": swot_visible,
                "swot_baseline_wse_m": swot_wse,
                "glacier_presence": glacier_presence,
            }
        )

    selected_plants: list[dict[str, Any]] = []
    used_plant_ids: set[str] = set()

    # 1. Pick up to 2 large SWOT-visible lowland/reservoir plants (largest capacity or reservoir storage)
    by_capacity = sorted(
        enriched_plants,
        key=lambda item: (
            1 if item["swot_visible"] else 0,
            float(item["plant"].get("design_capacity_mw") or 0.0),
            float(item["plant"].get("reservoir_capacity_mcm") or 0.0),
        ),
        reverse=True,
    )
    for item in by_capacity:
        if len(selected_plants) >= 2:
            break
        p = item["plant"]
        cap = float(p.get("design_capacity_mw") or 0.0)
        res = float(p.get("reservoir_capacity_mcm") or 0.0)
        if item["swot_visible"] and (cap >= 80.0 or res >= 50.0 or len(selected_plants) == 0):
            selected_plants.append(item)
            used_plant_ids.add(p["feature_id"])
    if not selected_plants and by_capacity:
        selected_plants.append(by_capacity[0])
        used_plant_ids.add(by_capacity[0]["plant"]["feature_id"])

    # 2. Pick 1 mountain diversion Existing Plant (SWOT blind zone / mountain typology / highest head)
    mountain_candidates = [
        item
        for item in enriched_plants
        if item["plant"]["feature_id"] not in used_plant_ids
    ]
    mountain_candidates.sort(
        key=lambda item: (
            1 if not item["swot_visible"] else 0,
            int(item["glacier_presence"]),
            float(item["plant"].get("hydraulic_head_m") or 0.0),
        ),
        reverse=True,
    )
    if mountain_candidates:
        mp = mountain_candidates[0]
        selected_plants.append(mp)
        used_plant_ids.add(mp["plant"]["feature_id"])

    # 3. Pick 2 top optimizer Candidate Sites (aiming for 5 total Twins, or 4 if fewer plants)
    target_sites = max(2, 5 - len(selected_plants))
    selected_sites: list[dict[str, Any]] = []
    seen_basins: set[str] = set()
    for s in sites:
        if len(selected_sites) >= target_sites:
            break
        if s["basin_code"] not in seen_basins or len(sites) <= target_sites:
            selected_sites.append(s)
            seen_basins.add(s["basin_code"])
    if len(selected_sites) < target_sites:
        chosen_ids = {s["site_id"] for s in selected_sites}
        for s in sites:
            if len(selected_sites) >= target_sites:
                break
            if s["site_id"] not in chosen_ids:
                selected_sites.append(s)
                chosen_ids.add(s["site_id"])

    # Cap total portfolio to 5 Twins
    total_budget = 5
    if len(selected_plants) + len(selected_sites) > total_budget:
        selected_sites = selected_sites[: max(1, total_budget - len(selected_plants))]

    return {"plants": selected_plants, "sites": selected_sites}


def seed_starter_twins(repo: HydroRepository, ditto_client: Any) -> dict[str, Any]:
    """Idempotently create basin parent Twins and 4-5 starter Hydro Twins in Ditto, and link thing_id in repo."""
    portfolio = select_starter_portfolio(repo)

    basin_codes: list[str] = []
    for item in portfolio["plants"]:
        bc = item["plant"]["basin_code"]
        if bc not in basin_codes:
            basin_codes.append(bc)
    for s in portfolio["sites"]:
        bc = s["basin_code"]
        if bc not in basin_codes:
            basin_codes.append(bc)

    basin_results: list[dict[str, Any]] = []
    for bc in basin_codes:
        b_tid = basin_thing_id(bc)
        status = ditto_client.put_ditto_thing(b_tid, build_basin_twin_definition(bc))
        basin_results.append({"thing_id": b_tid, "basin_code": bc, "status": status})

    asset_results: list[dict[str, Any]] = []
    for item in portfolio["plants"]:
        plant = item["plant"]
        tid = existing_plant_thing_id(plant["feature_id"], plant.get("name"))
        defn = build_existing_plant_twin_definition(
            plant,
            swot_visible=item["swot_visible"],
            swot_baseline_wse_m=item["swot_baseline_wse_m"],
            glacier_presence=item["glacier_presence"],
        )
        status = ditto_client.put_ditto_thing(tid, defn)
        repo.set_plant_thing_id(plant["feature_id"], tid)
        asset_results.append(
            {
                "thing_id": tid,
                "kind": "existing_plant",
                "catalog_id": plant["feature_id"],
                "basin_code": plant["basin_code"],
                "swot_visible": item["swot_visible"],
                "status": status,
            }
        )

    for site in portfolio["sites"]:
        tid = candidate_site_thing_id(site["site_id"])
        passport = repo.get_site_passport(site["site_id"]) or site
        glacier_presence, swot_visible, swot_wse = derive_twin_hydro_attributes(passport)
        defn = build_candidate_site_twin_definition(
            passport,
            glacier_presence=glacier_presence,
            swot_visible=swot_visible,
            swot_baseline_wse_m=swot_wse,
        )
        status = ditto_client.put_ditto_thing(tid, defn)
        repo.set_site_thing_id(site["site_id"], tid)
        asset_results.append(
            {
                "thing_id": tid,
                "kind": "candidate_site",
                "catalog_id": site["site_id"],
                "basin_code": site["basin_code"],
                "glacier_presence": glacier_presence,
                "swot_visible": swot_visible,
                "status": status,
            }
        )

    return {"basin_twins": basin_results, "asset_twins": asset_results}


def _build_repo() -> HydroRepository:
    dsn = os.environ.get("POSTGIS_DSN", "").strip()
    if dsn:
        return PostgisHydroRepository(dsn)
    sqlite_path = Path(
        os.environ.get("HYDRO_CATALOG_SQLITE", "examples/hydro/data/catalog.sqlite")
    )
    return SqliteHydroRepository(sqlite_path)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ditto-url", default=os.environ.get("DITTO_URL", "http://localhost:8080"))
    parser.add_argument("--ditto-user", default=os.environ.get("DITTO_USER", "ditto"))
    parser.add_argument("--ditto-password", default=os.environ.get("DITTO_PASSWORD", ""))
    parser.add_argument("--ditto-ca-cert", default=os.environ.get("DITTO_CA_CERT", ""))
    args = parser.parse_args(argv)

    if not args.ditto_password:
        print("FAILED   DITTO_PASSWORD is required", file=sys.stderr)
        return 1

    repo = _build_repo()
    client = OpenEgizClient(
        ditto_url=args.ditto_url.rstrip("/"),
        username=args.ditto_user,
        password=args.ditto_password,
        ca_cert=args.ditto_ca_cert,
        retries=20,
        retry_delay=3.0,
    )
    try:
        summary = seed_starter_twins(repo, client)
    except (OpenEgizError, OSError) as exc:
        print(f"FAILED   {exc}", file=sys.stderr)
        return 1

    print(json.dumps(summary, indent=2))
    print(
        f"{len(summary['basin_twins'])} basin twins and "
        f"{len(summary['asset_twins'])} hydro asset twins ready in {args.ditto_url}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
