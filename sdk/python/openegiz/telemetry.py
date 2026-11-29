"""MQTT Telemetry publisher supporting plain-JSON and legacy Ditto-protocol paths."""

from __future__ import annotations

from dataclasses import dataclass
import json
import os
import random
import threading
import time
from typing import Any


@dataclass(frozen=True)
class MqttConfig:
    """Connection settings for the OpenEgiz Mosquitto broker."""

    host: str = "localhost"
    port: int = 1883
    username: str = ""
    password: str = ""
    tls: bool = False
    ca_certs: str = ""


def plain_json_topic(thing_id: str) -> str:
    """Return the plain-JSON MQTT topic `devices/<namespace>/<name>/telemetry`."""
    if ":" not in thing_id:
        raise ValueError(f"thing_id must be '<namespace>:<name>', got {thing_id!r}")
    namespace, name = thing_id.split(":", 1)
    if not namespace or not name or "/" in namespace or "/" in name:
        raise ValueError(f"invalid thing_id {thing_id!r}")
    return f"devices/{namespace}/{name}/telemetry"


def build_ditto_modify_envelope(thing_id: str, features: dict[str, Any]) -> dict[str, Any]:
    """Build a legacy Eclipse Ditto protocol `modify` envelope for `/features`."""
    if ":" not in thing_id:
        raise ValueError(f"thing_id must be '<namespace>:<name>', got {thing_id!r}")
    namespace, name = thing_id.split(":", 1)
    ditto_features: dict[str, Any] = {}
    for feat_name, raw in features.items():
        if isinstance(raw, dict):
            if "properties" in raw and isinstance(raw["properties"], dict):
                ditto_features[feat_name] = raw
            else:
                ditto_features[feat_name] = {"properties": raw}
        else:
            ditto_features[feat_name] = {"properties": {"value": raw}}
    return {
        "topic": f"{namespace}/{name}/things/twin/commands/modify",
        "path": "/features",
        "value": ditto_features,
    }


class TelemetryPublisher:
    """Publishes Telemetry for one or more Twins over MQTT (plain-JSON by default)."""

    def __init__(
        self,
        config: MqttConfig,
        *,
        client_id: str | None = None,
        connect_retries: int = 15,
        retry_delay: float = 2.0,
    ) -> None:
        self.config = config
        self.client_id = client_id or f"openegiz-sdk-{os.getpid()}-{random.randint(1000, 9999)}"
        self.connect_retries = max(1, connect_retries)
        self.retry_delay = retry_delay
        self._client: Any = None
        self._connected = threading.Event()
        self._connect_error: list[Any] = []

    def connect(self) -> None:
        import paho.mqtt.client as mqtt

        self._connected.clear()
        self._connect_error.clear()

        def on_connect(_client: Any, _userdata: Any, _flags: Any, reason_code: Any, _properties: Any = None) -> None:
            ok = reason_code == 0 or (hasattr(reason_code, "value") and reason_code.value == 0)
            if not ok:
                self._connect_error.append(reason_code)
            self._connected.set()

        client = mqtt.Client(
            callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
            client_id=self.client_id,
            protocol=mqtt.MQTTv5,
        )
        client.on_connect = on_connect
        if self.config.username:
            client.username_pw_set(self.config.username, self.config.password)
        if self.config.tls:
            client.tls_set(ca_certs=self.config.ca_certs or None)

        last_exc: Exception | None = None
        for attempt in range(self.connect_retries):
            try:
                client.connect(self.config.host, self.config.port, keepalive=30)
                break
            except OSError as exc:
                last_exc = exc
                if attempt + 1 < self.connect_retries:
                    time.sleep(self.retry_delay)
        else:
            raise ConnectionError(f"Could not reach MQTT broker {self.config.host}:{self.config.port}: {last_exc}")

        client.loop_start()
        if not self._connected.wait(timeout=15) or self._connect_error:
            client.loop_stop()
            client.disconnect()
            raise ConnectionError(
                f"MQTT connection/auth failed for {self.config.host}:{self.config.port}: "
                f"{self._connect_error or 'timeout'}"
            )
        self._client = client

    def publish(
        self,
        thing_id: str,
        features: dict[str, Any],
        *,
        plain_json: bool = True,
        qos: int = 0,
        wait: bool = False,
        dry_run: bool = False,
    ) -> tuple[str, str]:
        """Publish Telemetry for `thing_id`.

        When `plain_json=True` (default), publishes flat or structured feature JSON
        to `devices/<namespace>/<name>/telemetry`.
        When `plain_json=False`, wraps features in a Ditto protocol `modify` envelope
        and publishes to `telemetry/<thing_id>`.
        """
        if plain_json:
            topic = plain_json_topic(thing_id)
            payload = json.dumps(features)
        else:
            topic = f"telemetry/{thing_id}"
            payload = json.dumps(build_ditto_modify_envelope(thing_id, features))

        if dry_run:
            return topic, payload
        if self._client is None:
            raise RuntimeError("TelemetryPublisher is not connected; call connect() first or pass dry_run=True")

        info = self._client.publish(topic, payload, qos=qos)
        if getattr(info, "rc", 0) != 0:
            raise ConnectionError(f"MQTT publish to {topic} failed with rc={info.rc}")
        if wait:
            info.wait_for_publish(timeout=5)
            if not info.is_published():
                raise TimeoutError(f"MQTT publish to {topic} timed out before completion")
        return topic, payload

    def close(self) -> None:
        if self._client is not None:
            self._client.loop_stop()
            self._client.disconnect()
            self._client = None

    def __enter__(self) -> TelemetryPublisher:
        self.connect()
        return self

    def __exit__(self, *_exc: Any) -> None:
        self.close()
