"""Shared business logic and HTTP route controller for OpenEgiz Hydro Portal."""

from __future__ import annotations

from dataclasses import dataclass
import urllib.parse
from typing import Any, Callable

from examples.hydro.portal.basins import BASIN_CODES
from examples.hydro.portal.repository import (
    HydroRepository,
    SiteFilters,
    validate_profile,
)
from examples.hydro.portal.twin_client import (
    HydroTwinController,
    build_default_twin_controller,
)

VALID_RISK_CLASSES = ("low", "medium", "high")
VALID_GEOJSON_LAYERS = (
    "river_segments",
    "candidate_sites",
    "candidate_site_curtains",
    "existing_plants",
)


@dataclass(frozen=True)
class ApiResponse:
    status: int
    body: dict[str, Any]


def _parse_float(raw: str | None) -> float | None:
    if raw is None or raw == "":
        return None
    return float(raw)


def _parse_int(raw: str | None, default: int | None = None) -> int | None:
    if raw is None or raw == "":
        return default
    return int(raw)


def _parse_bool(raw: str | None) -> bool:
    if raw is None:
        return False
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _first(query: dict[str, list[str]], key: str) -> str | None:
    vals = query.get(key)
    return vals[0] if vals else None


class HydroPortalService:
    """Framework-agnostic portal controller shared by FastAPI (Compose) and stdlib (offline/test)."""

    def __init__(
        self,
        repo: HydroRepository,
        martin_url: str | None = None,
        twin_controller: HydroTwinController | None = None,
    ) -> None:
        self.repo = repo
        self.martin_url = martin_url.rstrip("/") if martin_url else None
        self.twins = twin_controller or build_default_twin_controller(repo)
        self._extension_handlers: dict[str, Callable[[dict[str, list[str]]], ApiResponse]] = {}

    @property
    def tiles_mode(self) -> str:
        return "martin" if self.martin_url else "geojson_fallback"

    def register_get_extension(
        self,
        path: str,
        handler: Callable[[dict[str, list[str]]], ApiResponse],
    ) -> None:
        """Register an extension GET endpoint (used by #88 Validation/SWOT, #89 What-If, #90 Twins)."""
        self._extension_handlers[path] = handler

    def health(self) -> ApiResponse:
        return ApiResponse(
            200,
            {
                "status": "ok",
                "backend": self.repo.backend_name,
                "tiles_mode": self.tiles_mode,
            },
        )

    def summary(self) -> ApiResponse:
        data = self.repo.get_summary()
        data["tiles_mode"] = self.tiles_mode
        return ApiResponse(200, data)

    def parse_site_filters(self, query: dict[str, list[str]]) -> tuple[SiteFilters | None, str | None]:
        profile = _first(query, "profile") or "max_sustainable_energy"
        err = validate_profile(profile)
        if err:
            return None, err

        basin = _first(query, "basin") or None
        if basin and basin not in BASIN_CODES:
            return None, f"Invalid basin '{basin}'. Expected one of: {', '.join(BASIN_CODES)}"

        risk_class = _first(query, "risk_class") or None
        if risk_class and risk_class not in VALID_RISK_CLASSES:
            return None, f"Invalid risk_class '{risk_class}'. Expected one of: {', '.join(VALID_RISK_CLASSES)}"

        try:
            min_power_mw = _parse_float(_first(query, "min_power_mw"))
            min_head_m = _parse_float(_first(query, "min_head_m"))
            max_head_m = _parse_float(_first(query, "max_head_m"))
            max_lcoe = _parse_float(_first(query, "max_lcoe"))
            backbone_id = _parse_int(_first(query, "backbone_id"))
            limit = min(2000, max(1, _parse_int(_first(query, "limit"), 200) or 200))
            offset = max(0, _parse_int(_first(query, "offset"), 0) or 0)
        except ValueError as exc:
            return None, f"Invalid numeric filter parameter: {exc}"

        return (
            SiteFilters(
                profile=profile,
                basin=basin,
                min_power_mw=min_power_mw,
                min_head_m=min_head_m,
                max_head_m=max_head_m,
                max_lcoe=max_lcoe,
                risk_class=risk_class,
                strict_only=_parse_bool(_first(query, "strict_only")),
                backbone_id=backbone_id,
                limit=limit,
                offset=offset,
            ),
            None,
        )

    def list_sites(self, query: dict[str, list[str]]) -> ApiResponse:
        filters, err = self.parse_site_filters(query)
        if err or filters is None:
            return ApiResponse(400, {"error": err or "Invalid filters"})
        return ApiResponse(200, self.repo.list_candidate_sites(filters))

    def site_passport(self, site_id: str) -> ApiResponse:
        passport = self.repo.get_site_passport(site_id)
        if passport is None:
            return ApiResponse(404, {"error": f"Candidate site '{site_id}' not found"})
        return ApiResponse(200, passport)

    def list_plants(self, query: dict[str, list[str]]) -> ApiResponse:
        basin = _first(query, "basin") or None
        if basin and basin not in BASIN_CODES:
            return ApiResponse(400, {"error": f"Invalid basin '{basin}'"})
        try:
            status = _parse_int(_first(query, "status"))
        except ValueError:
            return ApiResponse(400, {"error": "Invalid status parameter"})
        search = _first(query, "search") or None
        return ApiResponse(200, self.repo.list_existing_plants(basin=basin, status=status, search=search))

    def plant_passport(self, feature_id: str) -> ApiResponse:
        passport = self.repo.get_plant_passport(feature_id)
        if passport is None:
            return ApiResponse(404, {"error": f"Existing plant '{feature_id}' not found"})
        return ApiResponse(200, passport)

    def list_backbones(self, query: dict[str, list[str]]) -> ApiResponse:
        profile = _first(query, "profile") or "max_sustainable_energy"
        err = validate_profile(profile)
        if err:
            return ApiResponse(400, {"error": err})
        basin = _first(query, "basin") or None
        if basin and basin not in BASIN_CODES:
            return ApiResponse(400, {"error": f"Invalid basin '{basin}'"})
        try:
            limit = min(100, max(1, _parse_int(_first(query, "limit"), 30) or 30))
        except ValueError:
            return ApiResponse(400, {"error": "Invalid limit parameter"})
        backbones = self.repo.list_backbones(profile=profile, basin=basin, limit=limit)
        return ApiResponse(200, {"profile": profile, "backbones": backbones})

    def backbone_profile(self, backbone_id: int, query: dict[str, list[str]]) -> ApiResponse:
        profile = _first(query, "profile") or "max_sustainable_energy"
        err = validate_profile(profile)
        if err:
            return ApiResponse(400, {"error": err})
        data = self.repo.get_river_backbone_profile(backbone_id=backbone_id, profile=profile)
        if data is None:
            return ApiResponse(404, {"error": f"River backbone {backbone_id} not found"})
        return ApiResponse(200, data)

    def geojson_layer(self, layer: str, query: dict[str, list[str]]) -> ApiResponse:
        if layer not in VALID_GEOJSON_LAYERS:
            return ApiResponse(
                404,
                {"error": f"Unknown layer '{layer}'. Expected one of: {', '.join(VALID_GEOJSON_LAYERS)}"},
            )
        filters, err = self.parse_site_filters(query)
        if err or filters is None:
            return ApiResponse(400, {"error": err or "Invalid filters"})
        return ApiResponse(200, self.repo.get_geojson_layer(layer, filters))

    def dispatch_api_get(self, path: str, query: dict[str, list[str]]) -> ApiResponse | None:
        """Dispatch JSON API GET requests; returns None if path is not an API route."""
        if path in self._extension_handlers:
            return self._extension_handlers[path](query)
        if path == "/health":
            return self.health()
        if path == "/api/summary":
            return self.summary()
        if path == "/api/sites":
            return self.list_sites(query)
        if path.startswith("/api/sites/"):
            site_id = urllib.parse.unquote(path[len("/api/sites/") :].strip("/"))
            if site_id and "/" not in site_id:
                return self.site_passport(site_id)
        if path == "/api/plants":
            return self.list_plants(query)
        if path.startswith("/api/plants/"):
            feature_id = path[len("/api/plants/") :].strip("/")
            if feature_id and "/" not in feature_id:
                return self.plant_passport(feature_id)
        if path == "/api/backbones":
            return self.list_backbones(query)
        if path.startswith("/api/backbones/") and path.endswith("/profile"):
            raw_id = path[len("/api/backbones/") : -len("/profile")].strip("/")
            try:
                backbone_id = int(raw_id)
            except ValueError:
                return ApiResponse(400, {"error": f"Invalid backbone_id '{raw_id}'"})
            return self.backbone_profile(backbone_id, query)
        if path.startswith("/api/geojson/"):
            layer = path[len("/api/geojson/") :].strip("/")
            return self.geojson_layer(layer, query)
        if path == "/api/twins":
            status, body = self.twins.list_twins()
            return ApiResponse(status, body)
        if path.startswith("/api/twins/") and path.endswith("/telemetry"):
            raw_tid = path[len("/api/twins/") : -len("/telemetry")].strip("/")
            thing_id = urllib.parse.unquote(raw_tid)
            if thing_id:
                status, body = self.twins.get_twin_telemetry(thing_id)
                return ApiResponse(status, body)
        return None

    def dispatch_api_post(self, path: str, payload: dict[str, Any] | None) -> ApiResponse | None:
        """Dispatch JSON API POST requests; returns None if path is not a handled POST route."""
        if path.startswith("/api/sites/") and path.endswith("/promote"):
            raw_sid = path[len("/api/sites/") : -len("/promote")].strip("/")
            site_id = urllib.parse.unquote(raw_sid)
            if site_id:
                status, body = self.twins.promote_site(site_id, payload)
                return ApiResponse(status, body)
        if path.startswith("/api/twins/") and path.endswith("/scenario"):
            raw_tid = path[len("/api/twins/") : -len("/scenario")].strip("/")
            thing_id = urllib.parse.unquote(raw_tid)
            if thing_id:
                status, body = self.twins.set_twin_scenario(thing_id, payload or {})
                return ApiResponse(status, body)
        return None
