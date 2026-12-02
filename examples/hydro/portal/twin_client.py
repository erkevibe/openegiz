"""OpenEgiz Digital Twin bridge for Hydro Portal (Ditto SDK, TimescaleDB telemetry_latest, Grafana links)."""

from __future__ import annotations

import os
import sys
import urllib.parse
from typing import Any

_REPO_SDK = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "sdk", "python"))
if os.path.isdir(_REPO_SDK) and _REPO_SDK not in sys.path:
    sys.path.insert(0, _REPO_SDK)

from examples.hydro.portal.repository import HydroRepository  # noqa: E402
from examples.hydro.twin.hydrology import (  # noqa: E402
    HYDRO_NAMESPACE,
    basin_thing_id,
    build_basin_twin_definition,
    build_candidate_site_twin_definition,
    candidate_site_thing_id,
    normalize_scenario_mode,
)

GRAFANA_DASHBOARD_UID = "openegiz-example-hydro"
GRAFANA_DASHBOARD_SLUG = "example-hydro"


class DittoTwinAdapter:
    """Thin wrapper around OpenEgizClient for Eclipse Ditto hydro Twin operations."""

    def __init__(
        self,
        ditto_url: str,
        username: str = "ditto",
        password: str = "",
        ca_cert: str = "",
    ) -> None:
        from openegiz import OpenEgizClient

        self._client = OpenEgizClient(
            ditto_url=ditto_url.rstrip("/"),
            username=username,
            password=password,
            ca_cert=ca_cert,
            timeout=15.0,
            retries=3,
            retry_delay=1.0,
        )

    def put_ditto_thing(self, thing_id: str, definition: dict[str, Any]) -> int:
        return self._client.put_ditto_thing(thing_id, definition)

    def get_ditto_thing(self, thing_id: str) -> dict[str, Any] | None:
        from openegiz import OpenEgizError

        encoded = urllib.parse.quote(thing_id, safe=":")
        try:
            _, data = self._client._request("GET", f"/api/2/things/{encoded}", use_ditto=True)
            return data if isinstance(data, dict) else None
        except OpenEgizError as exc:
            if exc.status == 404:
                return None
            raise

    def search_hydro_things(self) -> list[dict[str, Any]]:
        filt = urllib.parse.quote(f'like(thingId,"{HYDRO_NAMESPACE}:*")', safe='()":*')
        _, data = self._client._request(
            "GET",
            f"/api/2/search/things?filter={filt}&option=size(200)",
            use_ditto=True,
        )
        if isinstance(data, dict) and isinstance(data.get("items"), list):
            return data["items"]
        return []

    def patch_scenario(self, thing_id: str, scenario_mode: str) -> None:
        encoded = urllib.parse.quote(thing_id, safe=":")
        self._client._request(
            "PUT",
            f"/api/2/things/{encoded}/attributes/scenario_mode",
            body=scenario_mode,
            use_ditto=True,
        )
        self._client._request(
            "PUT",
            f"/api/2/things/{encoded}/features/scenario_mode/properties/value",
            body=scenario_mode,
            use_ditto=True,
        )


class TimescaleTelemetryReader:
    """Read-only reader for TimescaleDB `telemetry_latest` table (ADR-0009)."""

    def __init__(self, dsn: str) -> None:
        self.dsn = dsn

    def _connect(self) -> Any:
        import psycopg
        from psycopg.rows import dict_row

        return psycopg.connect(self.dsn, row_factory=dict_row, connect_timeout=5)

    @staticmethod
    def _row_to_reading(row: dict[str, Any]) -> dict[str, Any]:
        if row.get("value_num") is not None:
            val: Any = float(row["value_num"])
        elif row.get("value_bool") is not None:
            val = bool(row["value_bool"])
        else:
            val = row.get("value_str")
        ts = row.get("time")
        return {
            "value": val,
            "unit": row.get("unit"),
            "time": ts.isoformat() if hasattr(ts, "isoformat") else str(ts),
        }

    def read_latest_for_prefix(self, prefix: str) -> dict[str, dict[str, dict[str, Any]]]:
        out: dict[str, dict[str, dict[str, Any]]] = {}
        try:
            with self._connect() as conn, conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT thing_id, feature, unit, value_num, value_str, value_bool, time
                    FROM telemetry_latest
                    WHERE thing_id LIKE %s
                    ORDER BY thing_id, feature
                    """,
                    (f"{prefix}%",),
                )
                for row in cur.fetchall():
                    out.setdefault(row["thing_id"], {})[row["feature"]] = self._row_to_reading(row)
        except Exception:
            return {}
        return out

    def read_latest_for_thing(self, thing_id: str) -> dict[str, dict[str, Any]]:
        out: dict[str, dict[str, Any]] = {}
        try:
            with self._connect() as conn, conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT feature, unit, value_num, value_str, value_bool, time
                    FROM telemetry_latest
                    WHERE thing_id = %s
                    ORDER BY feature
                    """,
                    (thing_id,),
                )
                for row in cur.fetchall():
                    out[row["feature"]] = self._row_to_reading(row)
        except Exception:
            return {}
        return out


def build_default_twin_controller(repo: HydroRepository) -> HydroTwinController:
    """Build HydroTwinController from environment variables (Compose or standalone)."""
    ditto_url = os.environ.get("DITTO_URL", "").strip()
    ditto_password = os.environ.get("DITTO_PASSWORD", "").strip()
    ditto: DittoTwinAdapter | None = None
    if ditto_url and ditto_password:
        ditto = DittoTwinAdapter(
            ditto_url=ditto_url,
            username=os.environ.get("DITTO_USER", "ditto"),
            password=ditto_password,
            ca_cert=os.environ.get("DITTO_CA_CERT", ""),
        )

    ts_dsn = os.environ.get("TIMESCALEDB_DSN", "").strip()
    telemetry_reader: TimescaleTelemetryReader | None = (
        TimescaleTelemetryReader(ts_dsn) if ts_dsn else None
    )

    grafana_url = os.environ.get("GRAFANA_PUBLIC_URL", "http://localhost:3000").strip().rstrip("/")
    return HydroTwinController(
        repo=repo,
        ditto=ditto,
        telemetry_reader=telemetry_reader,
        grafana_public_url=grafana_url,
    )


def _extract_ditto_features(thing: dict[str, Any] | None) -> dict[str, dict[str, Any]]:
    if not thing or not isinstance(thing.get("features"), dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for feat, body in thing["features"].items():
        props = body.get("properties") if isinstance(body, dict) else None
        if isinstance(props, dict) and "value" in props:
            out[feat] = {"value": props["value"], "unit": props.get("unit"), "time": None}
    return out


class HydroTwinController:
    """Controller for Promote-to-Twin, live Twins listing, telemetry_latest, and live Scenario switching."""

    def __init__(
        self,
        repo: HydroRepository,
        *,
        ditto: Any = None,
        telemetry_reader: Any = None,
        grafana_public_url: str = "http://localhost:3000",
    ) -> None:
        self.repo = repo
        self.ditto = ditto
        self.telemetry_reader = telemetry_reader
        self.grafana_public_url = grafana_public_url.rstrip("/")

    def links_for_twin(self, thing_id: str | None = None) -> dict[str, str]:
        dash_base = f"{self.grafana_public_url}/d/{GRAFANA_DASHBOARD_UID}/{GRAFANA_DASHBOARD_SLUG}"
        twins_base = f"{self.grafana_public_url}/a/openegiz-app/twins"
        if not thing_id:
            return {
                "grafana_dashboard": dash_base,
                "openegiz_twins_list": twins_base,
            }
        encoded = urllib.parse.quote(thing_id, safe="")
        return {
            "grafana_dashboard": f"{dash_base}?var-thing_id={encoded}",
            "openegiz_twin": f"{twins_base}/{encoded}",
            "openegiz_twins_list": twins_base,
        }

    def promote_site(self, site_id: str, payload: dict[str, Any] | None = None) -> tuple[int, dict[str, Any]]:
        site = self.repo.get_site_passport(site_id)
        if site is None:
            return 404, {"error": f"Candidate site '{site_id}' not found"}

        raw_scenario = (payload or {}).get("scenario_mode", "normal")
        try:
            scenario = normalize_scenario_mode(raw_scenario)
        except ValueError as exc:
            return 400, {"error": str(exc)}

        if self.ditto is None:
            return 503, {
                "error": "Eclipse Ditto backend is not configured (set DITTO_URL and DITTO_PASSWORD)"
            }

        basin_code = site["basin_code"]
        b_tid = basin_thing_id(basin_code)
        tid = candidate_site_thing_id(site_id)
        is_mountain = basin_code in ("ili_balkhash", "chu_talas", "syr_darya")
        defn = build_candidate_site_twin_definition(
            site,
            scenario_mode=scenario,
            glacier_presence=1 if is_mountain else 0,
            swot_visible=not is_mountain,
            swot_baseline_wse_m=None if is_mountain else float(site.get("elevation_powerhouse_m") or 350.0),
        )

        try:
            self.ditto.put_ditto_thing(b_tid, build_basin_twin_definition(basin_code))
            ditto_status = self.ditto.put_ditto_thing(tid, defn)
        except Exception as exc:
            return 502, {"error": f"Failed to upsert Twin in Eclipse Ditto: {exc}"}

        self.repo.set_site_thing_id(site_id, tid)
        return (
            201 if ditto_status == 201 else 200,
            {
                "thing_id": tid,
                "site_id": site_id,
                "basin_thing_id": b_tid,
                "scenario_mode": scenario,
                "ditto_status": ditto_status,
                "promoted": True,
                "links": self.links_for_twin(tid),
            },
        )

    def list_twins(self) -> tuple[int, dict[str, Any]]:
        linked_by_id = {item["thing_id"]: dict(item) for item in self.repo.list_linked_twins()}

        ditto_things: list[dict[str, Any]] = []
        if self.ditto is not None:
            try:
                ditto_things = self.ditto.search_hydro_things()
            except Exception:
                ditto_things = []

        latest_map: dict[str, dict[str, dict[str, Any]]] = {}
        if self.telemetry_reader is not None:
            latest_map = self.telemetry_reader.read_latest_for_prefix(f"{HYDRO_NAMESPACE}:")

        twins_by_id: dict[str, dict[str, Any]] = {}
        for tid, item in linked_by_id.items():
            twins_by_id[tid] = {
                **item,
                "scenario_mode": "normal",
                "telemetry": latest_map.get(tid, {}),
                "links": self.links_for_twin(tid),
            }

        for thing in ditto_things:
            tid = thing.get("thingId") or ""
            attrs = thing.get("attributes") or {}
            kind = attrs.get("kind")
            if kind not in ("hydro_existing_plant", "hydro_planned_asset"):
                continue
            entry = twins_by_id.get(tid) or {
                "thing_id": tid,
                "kind": "existing_plant" if kind == "hydro_existing_plant" else "candidate_site",
                "catalog_id": attrs.get("site_id") or attrs.get("feature_id") or "",
                "name": attrs.get("name") or tid,
                "basin_code": attrs.get("basin_code") or "ili_balkhash",
                "power_mw": attrs.get("design_capacity_mw"),
                "net_head_m": (attrs.get("hydro_params") or {}).get("net_head_m"),
                "longitude": attrs.get("longitude"),
                "latitude": attrs.get("latitude"),
                "links": self.links_for_twin(tid),
            }
            entry["scenario_mode"] = attrs.get("scenario_mode") or "normal"
            entry["asset_status"] = attrs.get("asset_status") or (
                "operational" if kind == "hydro_existing_plant" else "planned"
            )
            merged_tel = _extract_ditto_features(thing)
            merged_tel.update(latest_map.get(tid, {}))
            entry["telemetry"] = merged_tel
            twins_by_id[tid] = entry

        twins = sorted(twins_by_id.values(), key=lambda t: (t.get("kind", ""), t.get("name", "")))
        return (
            200,
            {
                "configured": self.ditto is not None,
                "count": len(twins),
                "twins": twins,
                "links": self.links_for_twin(),
            },
        )

    def get_twin_telemetry(self, thing_id: str) -> tuple[int, dict[str, Any]]:
        thing: dict[str, Any] | None = None
        if self.ditto is not None:
            try:
                thing = self.ditto.get_ditto_thing(thing_id)
            except Exception as exc:
                return 502, {"error": f"Failed to read Twin from Ditto: {exc}"}

        latest: dict[str, dict[str, Any]] = {}
        if self.telemetry_reader is not None:
            latest = self.telemetry_reader.read_latest_for_thing(thing_id)

        if thing is None and not latest:
            return 404, {"error": f"Twin '{thing_id}' not found"}

        attrs = (thing or {}).get("attributes") or {}
        telemetry = _extract_ditto_features(thing)
        telemetry.update(latest)
        scenario_mode = attrs.get("scenario_mode") or (
            telemetry.get("scenario_mode", {}).get("value") if "scenario_mode" in telemetry else "normal"
        )
        return (
            200,
            {
                "thing_id": thing_id,
                "name": attrs.get("name") or thing_id,
                "kind": attrs.get("kind") or "hydro_twin",
                "asset_status": attrs.get("asset_status") or "planned",
                "basin_code": attrs.get("basin_code"),
                "scenario_mode": scenario_mode,
                "telemetry": telemetry,
                "links": self.links_for_twin(thing_id),
            },
        )

    def set_twin_scenario(self, thing_id: str, payload: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        raw_mode = (payload or {}).get("scenario_mode")
        try:
            scenario = normalize_scenario_mode(raw_mode)
        except ValueError as exc:
            return 400, {"error": str(exc)}

        if self.ditto is None:
            return 503, {
                "error": "Eclipse Ditto backend is not configured (set DITTO_URL and DITTO_PASSWORD)"
            }

        try:
            existing = self.ditto.get_ditto_thing(thing_id)
            if existing is None:
                return 404, {"error": f"Twin '{thing_id}' not found in Eclipse Ditto"}
            self.ditto.patch_scenario(thing_id, scenario)
        except Exception as exc:
            return 502, {"error": f"Failed to update scenario in Eclipse Ditto: {exc}"}

        return (
            200,
            {
                "thing_id": thing_id,
                "scenario_mode": scenario,
                "status": "updated",
                "links": self.links_for_twin(thing_id),
            },
        )
