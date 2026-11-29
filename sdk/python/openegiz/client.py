"""HTTP client for the OpenEgiz Extended API (/api/v1) and Eclipse Ditto API (/api/2)."""

from __future__ import annotations

import base64
import json
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any


class OpenEgizError(RuntimeError):
    """Raised when an OpenEgiz HTTP API call fails."""

    def __init__(self, message: str, status: int | None = None, body: Any = None) -> None:
        super().__init__(message)
        self.status = status
        self.body = body


class OpenEgizClient:
    """Dependency-free HTTP client for OpenEgiz Extended API v1 and Eclipse Ditto.

    Supports Basic auth (Ditto / Extended API), Bearer token auth (Extended API),
    custom CA certificates (Production Profile internal TLS), and bounded retries
    on transient 408/5xx/network errors.
    """

    def __init__(
        self,
        extended_api_url: str = "http://127.0.0.1:8085",
        *,
        ditto_url: str = "http://127.0.0.1:8080",
        username: str = "ditto",
        password: str = "",
        bearer_token: str = "",
        ca_cert: str = "",
        timeout: float = 30.0,
        retries: int = 3,
        retry_delay: float = 1.0,
    ) -> None:
        self.extended_api_url = extended_api_url.rstrip("/")
        self.ditto_url = ditto_url.rstrip("/")
        self.username = username
        self.password = password
        self.bearer_token = bearer_token
        self.timeout = timeout
        self.retries = max(1, retries)
        self.retry_delay = retry_delay
        self._ssl_context = ssl.create_default_context(cafile=ca_cert) if ca_cert else None

    def _auth_header(self, use_ditto: bool = False) -> str | None:
        if use_ditto:
            if self.username and self.password:
                encoded = base64.b64encode(f"{self.username}:{self.password}".encode("utf-8")).decode("ascii")
                return f"Basic {encoded}"
            return None
        if self.bearer_token:
            return f"Bearer {self.bearer_token}"
        return None

    def _request(
        self,
        method: str,
        path: str,
        *,
        body: Any = None,
        use_ditto: bool = False,
        content_type: str = "application/json",
    ) -> tuple[int, Any]:
        base = self.ditto_url if use_ditto else self.extended_api_url
        url = f"{base}{path}"
        headers = {"Accept": "application/json"}
        auth = self._auth_header(use_ditto=use_ditto)
        if auth:
            headers["Authorization"] = auth

        data: bytes | None = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = content_type

        # Restrict automatic retries to idempotent methods so non-idempotent
        # writes (POST/PATCH) are never replayed after an ambiguous timeout.
        max_attempts = self.retries if method.upper() in ("GET", "PUT", "DELETE", "HEAD", "OPTIONS") else 1
        last_exc: Exception | None = None
        for attempt in range(max_attempts):
            req = urllib.request.Request(url, data=data, method=method, headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=self.timeout, context=self._ssl_context) as resp:
                    raw = resp.read().decode("utf-8")
                    parsed = json.loads(raw) if raw.strip() else None
                    return resp.status, parsed
            except urllib.error.HTTPError as exc:
                raw = exc.read().decode("utf-8", errors="replace")
                try:
                    parsed_err: Any = json.loads(raw) if raw.strip() else raw
                except json.JSONDecodeError:
                    parsed_err = raw
                if exc.code in (408, 429) or exc.code >= 500:
                    last_exc = OpenEgizError(f"{method} {url} failed with HTTP {exc.code}: {parsed_err}", exc.code, parsed_err)
                    if attempt + 1 < max_attempts:
                        time.sleep(self.retry_delay)
                        continue
                raise OpenEgizError(
                    f"{method} {url} failed with HTTP {exc.code}: {parsed_err}",
                    status=exc.code,
                    body=parsed_err,
                ) from exc
            except (urllib.error.URLError, TimeoutError) as exc:
                last_exc = exc
                if attempt + 1 < max_attempts:
                    time.sleep(self.retry_delay)
                    continue
                raise OpenEgizError(f"{method} {url} failed: {exc}") from exc

        raise OpenEgizError(f"{method} {url} failed: {last_exc}")

    # -- OpenAPI & Health ---------------------------------------------------

    def health(self) -> dict[str, Any]:
        _, data = self._request("GET", "/health")
        return data

    def openapi_spec(self) -> dict[str, Any]:
        _, data = self._request("GET", "/api/v1/openapi.json")
        return data

    # -- Twins (Extended API v1) --------------------------------------------

    def list_twins(self, option: str = "") -> Any:
        query = f"?option={urllib.parse.quote(option, safe='(),')}" if option else ""
        _, data = self._request("GET", f"/api/v1/twins{query}")
        return data

    def get_twin(self, twin_id: str) -> dict[str, Any]:
        _, data = self._request("GET", f"/api/v1/twins/{urllib.parse.quote(twin_id, safe=':')}")
        return data

    def upsert_twin(self, twin_id: str, definition: dict[str, Any]) -> tuple[int, Any]:
        return self._request("PUT", f"/api/v1/twins/{urllib.parse.quote(twin_id, safe=':')}", body=definition)

    def patch_twin(self, twin_id: str, patch: dict[str, Any]) -> tuple[int, Any]:
        return self._request("PATCH", f"/api/v1/twins/{urllib.parse.quote(twin_id, safe=':')}", body=patch)

    def delete_twin(self, twin_id: str, *, include_children: bool = False) -> tuple[int, Any]:
        suffix = "/children" if include_children else ""
        return self._request("DELETE", f"/api/v1/twins/{urllib.parse.quote(twin_id, safe=':')}{suffix}")

    # -- Twin Types (Extended API v1) ---------------------------------------

    def list_types(self, *, include_children: bool = False, option: str = "") -> Any:
        path = "/api/v1/types/all" if include_children else "/api/v1/types"
        query = f"?option={urllib.parse.quote(option, safe='(),')}" if option else ""
        _, data = self._request("GET", f"{path}{query}")
        return data

    def get_type(self, type_id: str) -> dict[str, Any]:
        _, data = self._request("GET", f"/api/v1/types/{urllib.parse.quote(type_id, safe=':')}")
        return data

    def upsert_type(self, type_id: str, definition: dict[str, Any]) -> tuple[int, Any]:
        return self._request("PUT", f"/api/v1/types/{urllib.parse.quote(type_id, safe=':')}", body=definition)

    def instantiate_type(
        self,
        type_id: str,
        twin_id: str,
        overrides: dict[str, Any] | None = None,
    ) -> tuple[int, Any]:
        tid = urllib.parse.quote(type_id, safe=":")
        wid = urllib.parse.quote(twin_id, safe=":")
        return self._request("POST", f"/api/v1/types/{tid}/create/{wid}", body=overrides or {})

    def delete_type(self, type_id: str) -> tuple[int, Any]:
        return self._request("DELETE", f"/api/v1/types/{urllib.parse.quote(type_id, safe=':')}")

    # -- Policies (Extended API v1, Ditto-backed) ---------------------------

    def list_policies(self) -> list[str]:
        _, data = self._request("GET", "/api/v1/policies")
        return data

    def get_policy(self, policy_id: str) -> dict[str, Any]:
        _, data = self._request("GET", f"/api/v1/policies/{urllib.parse.quote(policy_id, safe=':')}")
        return data

    # -- Direct Ditto Thing upsert (for Reference Example JSON fixtures) ----

    def put_ditto_thing(self, thing_id: str, definition: dict[str, Any]) -> int:
        """Idempotently PUT a Twin directly to Eclipse Ditto (/api/2/things/{id})."""
        status, _ = self._request(
            "PUT",
            f"/api/2/things/{urllib.parse.quote(thing_id, safe=':')}",
            body=definition,
            use_ditto=True,
        )
        return status

    def apply_twins_file(self, path: str, *, use_ditto: bool = True) -> dict[str, int]:
        """Load a JSON map of `{thing_id: definition}` and upsert each Twin in file order."""
        with open(path, encoding="utf-8") as fh:
            twins = json.load(fh)
        results: dict[str, int] = {}
        for thing_id, definition in twins.items():
            if use_ditto:
                results[thing_id] = self.put_ditto_thing(thing_id, definition)
            else:
                status, _ = self.upsert_twin(thing_id, definition)
                results[thing_id] = status
        return results
