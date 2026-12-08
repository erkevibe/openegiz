"""MQTT projection publisher and a minimal Twin bootstrap.

paho-mqtt is imported behind a guard so rail_core still imports without it. The
payload is the plain-JSON feature object the OpenEgiz SDK writes to
``devices/<namespace>/<name>/telemetry``; the SDK sends partial feature updates,
so only the six contract features are published and never the whole Thing
document (ADR-0011, contracts/rail/asyncapi.yaml).

The bootstrap helper creates a missing Twin through the Extended API with the
standard library only. It is deliberately small: GET, and POST when the GET is a
404. It is not a general purpose client.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Mapping

try:
    import paho.mqtt.client as mqtt
except ImportError:  # pragma: no cover - exercised only without the driver
    mqtt = None

NAMESPACE = "org.openegiz.rail"
TOPIC_TEMPLATE = "devices/" + NAMESPACE + "/wagon-{number}/telemetry"
DEFAULT_CLIENT_ID = "openegiz-rail-core-projection"
QOS = 1

PUBLISHED_FEATURES = frozenset(
    {"status", "position", "identity", "last_seen", "confidence", "conflicts"}
)


def telemetry_topic(wagon_number: str) -> str:
    """Return the plain-JSON telemetry topic for an eight-digit wagon number."""
    if len(wagon_number) != 8 or not wagon_number.isdigit():
        raise ValueError(f"wagon_number must be 8 digits, got {wagon_number!r}")
    return TOPIC_TEMPLATE.format(number=wagon_number)


def thing_id(wagon_number: str) -> str:
    """Return the Twin ID of a wagon per ADR-0015."""
    return f"{NAMESPACE}:wagon-{wagon_number}"


def _require_paho() -> None:
    if mqtt is None:
        raise RuntimeError("paho-mqtt is not installed; pip install paho-mqtt")


class MqttProjectionPublisher:
    """Publishes derived projections to the wagon telemetry topics.

    The client id is stable so Ditto's connection, the broker ACL and the
    projection Policy all see one writer. ``connect`` must be called once; the
    caller closes the publisher with :meth:`close`.
    """

    def __init__(
        self,
        host: str = "127.0.0.1",
        port: int = 1883,
        *,
        client_id: str = DEFAULT_CLIENT_ID,
        username: str | None = None,
        password: str | None = None,
        tls: bool = False,
        ca_certs: str | None = None,
    ) -> None:
        self.host = host
        self.port = port
        self.client_id = client_id
        self._username = username
        self._password = password
        self._tls = tls
        self._ca_certs = ca_certs
        self._client: Any = None

    def connect(self, *, keepalive: int = 30) -> None:
        """Connect to the broker and start the network loop."""
        _require_paho()
        client = mqtt.Client(
            callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
            client_id=self.client_id,
            protocol=mqtt.MQTTv311,
        )
        if self._username:
            client.username_pw_set(self._username, self._password)
        if self._tls:
            client.tls_set(ca_certs=self._ca_certs)
        client.connect(self.host, self.port, keepalive=keepalive)
        client.loop_start()
        self._client = client

    def publish(self, wagon_number: str, projection: Mapping[str, Any]) -> None:
        """Publish the six features of one projection at QoS 1."""
        if self._client is None:
            raise RuntimeError("publisher is not connected; call connect() first")
        features = projection.get("features")
        if not isinstance(features, Mapping):
            raise ValueError("projection has no features object")
        published = set(features)
        if published != PUBLISHED_FEATURES:
            raise ValueError(
                "projection must carry exactly "
                f"{sorted(PUBLISHED_FEATURES)}, got {sorted(published)}"
            )
        payload = json.dumps(dict(features), sort_keys=True)
        info = self._client.publish(telemetry_topic(wagon_number), payload, qos=QOS)
        if getattr(info, "rc", 0) != 0:
            raise ConnectionError(f"publish to wagon {wagon_number} failed, rc={info.rc}")
        info.wait_for_publish(timeout=10)

    def close(self) -> None:
        """Stop the network loop and disconnect."""
        if self._client is not None:
            self._client.loop_stop()
            self._client.disconnect()
            self._client = None


def _request(url: str, token: str | None, data: bytes | None = None) -> urllib.request.Request:
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    method = "POST" if data is not None else "GET"
    return urllib.request.Request(url, data=data, headers=headers, method=method)


def publish_thing_bootstrap(
    api_base: str,
    wagon_number: str,
    projection: Mapping[str, Any],
    *,
    token: str | None = None,
    timeout: float = 10.0,
) -> bool:
    """Create the wagon Twin through the Extended API when it does not exist.

    Returns True when a Twin was created, False when it already existed. Only a
    404 falls through to creation; any other HTTP error propagates.
    """
    base = api_base.rstrip("/")
    twin = thing_id(wagon_number)
    lookup = f"{base}/api/v1/twins/{urllib.parse.quote(twin, safe='')}"
    try:
        with urllib.request.urlopen(_request(lookup, token), timeout=timeout) as response:
            if response.status == 200:
                return False
    except urllib.error.HTTPError as exc:
        if exc.code != 404:
            raise
    body = json.dumps({"thingId": twin, **projection}, sort_keys=True).encode("utf-8")
    create = _request(f"{base}/api/v1/twins", token, body)
    with urllib.request.urlopen(create, timeout=timeout) as response:
        return response.status in (200, 201)
