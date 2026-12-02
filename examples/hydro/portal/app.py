"""FastAPI ASGI application for OpenEgiz Hydro Portal (Docker Compose & production runtime)."""

import os
from pathlib import Path
from typing import Any, Optional

from examples.hydro.portal.repository import (
    HydroRepository,
    PostgisHydroRepository,
    SqliteHydroRepository,
)
from examples.hydro.portal.service import HydroPortalService

STATIC_DIR = Path(__file__).resolve().parent / "static"


def _build_default_repository() -> HydroRepository:
    dsn = os.environ.get("POSTGIS_DSN", "").strip()
    if dsn:
        return PostgisHydroRepository(dsn)
    sqlite_path = Path(
        os.environ.get("HYDRO_CATALOG_SQLITE", "examples/hydro/data/catalog.sqlite")
    )
    return SqliteHydroRepository(sqlite_path)


def create_fastapi_app(
    repo: Optional[HydroRepository] = None,
    martin_url: Optional[str] = None,
    static_dir: Path = STATIC_DIR,
) -> Any:
    """Create the FastAPI Hydro Portal application with same-origin Martin MVT proxy."""
    import httpx
    from fastapi import FastAPI, Request, Response
    from fastapi.responses import JSONResponse
    from fastapi.staticfiles import StaticFiles

    resolved_repo = repo or _build_default_repository()
    resolved_martin = (
        martin_url if martin_url is not None else os.environ.get("MARTIN_URL", "").strip() or None
    )
    service = HydroPortalService(repo=resolved_repo, martin_url=resolved_martin)

    app = FastAPI(
        title="OpenEgiz Hydro Portal",
        version="1.0.0",
        docs_url="/api/docs",
        openapi_url="/api/openapi.json",
    )
    # Expose service & repository on app.state so #88/#89/#90 routers can attach cleanly
    app.state.hydro_service = service
    app.state.hydro_repo = resolved_repo

    def _query_dict(request: Request) -> dict[str, list[str]]:
        out: dict[str, list[str]] = {}
        for k, v in request.query_params.multi_items():
            out.setdefault(k, []).append(v)
        return out

    @app.get("/health")
    def health() -> JSONResponse:
        resp = service.health()
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/summary")
    def api_summary() -> JSONResponse:
        resp = service.summary()
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/sites")
    def api_sites(request: Request) -> JSONResponse:
        resp = service.list_sites(_query_dict(request))
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/sites/{site_id}")
    def api_site_passport(site_id: str) -> JSONResponse:
        resp = service.site_passport(site_id)
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/plants")
    def api_plants(request: Request) -> JSONResponse:
        resp = service.list_plants(_query_dict(request))
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/plants/{feature_id}")
    def api_plant_passport(feature_id: str) -> JSONResponse:
        resp = service.plant_passport(feature_id)
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/backbones")
    def api_backbones(request: Request) -> JSONResponse:
        resp = service.list_backbones(_query_dict(request))
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/backbones/{backbone_id}/profile")
    def api_backbone_profile(backbone_id: int, request: Request) -> JSONResponse:
        resp = service.backbone_profile(backbone_id, _query_dict(request))
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/geojson/{layer}")
    def api_geojson(layer: str, request: Request) -> JSONResponse:
        resp = service.geojson_layer(layer, _query_dict(request))
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/validation")
    def api_validation() -> JSONResponse:
        resp = service.validation_report()
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/swot/reaches")
    def api_swot_reaches() -> JSONResponse:
        resp = service.list_swot_reaches()
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/swot/reaches/{reach_id}")
    def api_swot_reach_detail(reach_id: str) -> JSONResponse:
        resp = service.swot_reach_detail(reach_id)
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.post("/api/swot/reaches/{reach_id}/refresh")
    def api_swot_reach_refresh(reach_id: str) -> JSONResponse:
        resp = service.refresh_swot_reach(reach_id)
        return JSONResponse(status_code=resp.status, content=resp.body)
    @app.get("/api/engineering/hq-context")
    def api_engineering_hq_context(request: Request) -> JSONResponse:
        resp = service.engineering_hq_context(_query_dict(request))
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.get("/api/engineering/whatif")
    def api_engineering_whatif(request: Request) -> JSONResponse:
        resp = service.engineering_whatif(_query_dict(request))
        return JSONResponse(status_code=resp.status, content=resp.body)

    @app.post("/api/sites/{site_id:path}/promote")
    async def api_promote_site(site_id: str, request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            body = {}
        status, content = service.twins.promote_site(site_id, body if isinstance(body, dict) else {})
        return JSONResponse(status_code=status, content=content)

    @app.get("/api/twins")
    def api_list_twins() -> JSONResponse:
        status, content = service.twins.list_twins()
        return JSONResponse(status_code=status, content=content)

    @app.get("/api/twins/{thing_id:path}/telemetry")
    def api_twin_telemetry(thing_id: str) -> JSONResponse:
        status, content = service.twins.get_twin_telemetry(thing_id)
        return JSONResponse(status_code=status, content=content)

    @app.post("/api/twins/{thing_id:path}/scenario")
    async def api_twin_scenario(thing_id: str, request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            body = {}
        status, content = service.twins.set_twin_scenario(
            thing_id, body if isinstance(body, dict) else {}
        )
        return JSONResponse(status_code=status, content=content)

    @app.get("/api/tiles/{tile_path:path}")
    async def api_tiles_proxy(tile_path: str, request: Request) -> Response:
        if not service.martin_url:
            return JSONResponse(
                status_code=503,
                content={"error": "Martin MVT tile backend is not configured"},
            )
        if ".." in tile_path.split("/") or tile_path.startswith("/"):
            return JSONResponse(status_code=400, content={"error": "Invalid tile path"})

        target = f"{service.martin_url}/{tile_path}"
        if request.url.query:
            target = f"{target}?{request.url.query}"
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                upstream = await client.get(target)
        except httpx.HTTPError as exc:
            return JSONResponse(
                status_code=502,
                content={"error": f"Martin proxy upstream error: {exc}"},
            )

        # httpx automatically decompresses gzip/br responses into `upstream.content`,
        # so forwarding `Content-Encoding` would cause browsers to fail with
        # ERR_CONTENT_DECODING_FAILED.
        headers: dict[str, str] = {"Cache-Control": "public, max-age=300"}
        return Response(
            content=upstream.content,
            status_code=upstream.status_code,
            media_type=upstream.headers.get("content-type", "application/x-protobuf"),
            headers=headers,
        )

    if static_dir.is_dir():
        app.mount("/", StaticFiles(directory=str(static_dir), html=True), name="static")

    return app


def get_asgi_app() -> Any:
    return create_fastapi_app()
