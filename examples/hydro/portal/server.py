"""Pure-stdlib HTTP server for OpenEgiz Hydro Portal (standalone SQLite mode & offline CI tests)."""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from examples.hydro.portal.repository import (
    HydroRepository,
    PostgisHydroRepository,
    SqliteHydroRepository,
)
from examples.hydro.portal.service import HydroPortalService

STATIC_DIR = Path(__file__).resolve().parent / "static"


def _is_safe_subpath(rel_path: str) -> bool:
    return ".." not in rel_path.split("/") and not rel_path.startswith("/")


def create_stdlib_server(
    host: str,
    port: int,
    repo: HydroRepository,
    martin_url: str | None = None,
    static_dir: Path = STATIC_DIR,
    twin_controller: object | None = None,
) -> ThreadingHTTPServer:
    """Create a stdlib ThreadingHTTPServer serving the Hydro Portal API, Martin proxy, and UI."""
    service = HydroPortalService(
        repo=repo,
        martin_url=martin_url,
        twin_controller=twin_controller,  # type: ignore[arg-type]
    )

    class HydroRequestHandler(BaseHTTPRequestHandler):
        def _send_json(self, status: int, payload: dict) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def _proxy_martin(self, tile_subpath: str, raw_query: str) -> None:
            if not service.martin_url:
                self._send_json(503, {"error": "Martin MVT tile backend is not configured"})
                return
            if not _is_safe_subpath(tile_subpath):
                self._send_json(400, {"error": "Invalid tile path"})
                return
            target = f"{service.martin_url}/{tile_subpath}"
            if raw_query:
                target = f"{target}?{raw_query}"
            req = urllib.request.Request(target, method="GET")
            try:
                with urllib.request.urlopen(req, timeout=10) as resp:
                    body = resp.read()
                    self.send_response(resp.status)
                    content_type = resp.headers.get("Content-Type") or "application/octet-stream"
                    self.send_header("Content-Type", content_type)
                    if resp.headers.get("Content-Encoding"):
                        self.send_header("Content-Encoding", resp.headers["Content-Encoding"])
                    self.send_header("Cache-Control", "public, max-age=300")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
            except urllib.error.HTTPError as exc:
                body = exc.read()
                self.send_response(exc.code)
                self.send_header("Content-Type", exc.headers.get("Content-Type") or "text/plain")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except urllib.error.URLError as exc:
                self._send_json(502, {"error": f"Martin proxy upstream error: {exc.reason}"})

        def _serve_static(self, url_path: str) -> None:
            rel = "index.html" if url_path in ("", "/") else url_path.lstrip("/")
            if not _is_safe_subpath(rel):
                self._send_json(400, {"error": "Invalid path"})
                return
            file_path = (static_dir / rel).resolve()
            if not str(file_path).startswith(str(static_dir.resolve())) or not file_path.is_file():
                self._send_json(404, {"error": "Not found"})
                return
            content_type, _ = mimetypes.guess_type(str(file_path))
            data = file_path.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", content_type or "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            query = urllib.parse.parse_qs(parsed.query)

            if path.startswith("/api/tiles/"):
                self._proxy_martin(path[len("/api/tiles/") :], parsed.query)
                return

            api_resp = service.dispatch_api_get(path, query)
            if api_resp is not None:
                self._send_json(api_resp.status, api_resp.body)
                return

            self._serve_static(path)

        def do_POST(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlsplit(self.path)
            length = int(self.headers.get("Content-Length") or "0")
            raw_body = self.rfile.read(length) if length > 0 else b""
            payload = {}
            if raw_body.strip():
                try:
                    payload = json.loads(raw_body.decode("utf-8"))
                except json.JSONDecodeError:
                    self._send_json(400, {"error": "Invalid JSON body"})
                    return
            api_resp = service.dispatch_api_post(parsed.path, payload)
            if api_resp is not None:
                self._send_json(api_resp.status, api_resp.body)
                return
            self._send_json(404, {"error": "Not found"})

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            return

    return ThreadingHTTPServer((host, port), HydroRequestHandler)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run OpenEgiz Hydro Portal (standalone stdlib server).")
    parser.add_argument("--host", default=os.environ.get("HYDRO_PORTAL_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("HYDRO_PORTAL_PORT", "8088")))
    parser.add_argument(
        "--sqlite",
        type=Path,
        default=Path(os.environ.get("HYDRO_CATALOG_SQLITE", "examples/hydro/data/catalog.sqlite")),
    )
    parser.add_argument("--dsn", default=os.environ.get("POSTGIS_DSN", ""))
    parser.add_argument("--martin-url", default=os.environ.get("MARTIN_URL", ""))
    args = parser.parse_args(argv)

    repo: HydroRepository = (
        PostgisHydroRepository(args.dsn) if args.dsn else SqliteHydroRepository(args.sqlite)
    )
    server = create_stdlib_server(
        host=args.host,
        port=args.port,
        repo=repo,
        martin_url=args.martin_url or None,
    )
    print(f"OpenEgiz Hydro Portal listening on http://{args.host}:{args.port} ({repo.backend_name})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
