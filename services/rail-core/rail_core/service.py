"""Runtime for the rail ingestion service.

Subscribes to the observation tree, feeds every message through the pipeline,
and publishes derived projections. This module is the only place that owns
process lifecycle, configuration from the environment, and broker plumbing; the
domain logic stays in the injected pipeline.
"""

from __future__ import annotations

import json
import logging
import os
import signal
import sys
import time
from datetime import datetime, timezone
from typing import Any, Mapping

from .adapters.mqtt import MqttProjectionPublisher
from .adapters.postgres import PostgresObservationStore
from .pipeline import ObservationPipeline

LOG = logging.getLogger("rail_core.service")

OBSERVATION_TOPIC = "rail/obs/+/+"
DEADLETTER_TOPIC = "rail/deadletter"
STATUS_TOPIC = "rail/status/core"
STATUS_INTERVAL_SECONDS = 30.0


class SystemClock:
    """Wall clock for the running service. Tests inject their own."""

    def now(self) -> datetime:
        return datetime.now(timezone.utc)


class _BootstrapPublisher:
    """Creates the wagon Twin on first use, then delegates to the MQTT publisher.

    Ditto rejects a feature update for a Thing that does not exist, so the very
    first projection of a wagon needs a Thing document. Creation goes through
    the Extended API; a failure is logged and the projection is attempted
    anyway, because a later observation will retry the bootstrap.
    """

    def __init__(
        self,
        inner: Any,
        api_base: str,
        token: str | None = None,
        basic: tuple[str, str] | None = None,
    ) -> None:
        self._inner = inner
        self._api_base = api_base
        self._token = token
        self._basic = basic
        self._seen: set[str] = set()

    def publish(self, wagon_number: str, projection: Mapping[str, Any]) -> None:
        if wagon_number not in self._seen:
            from .adapters.mqtt import publish_thing_bootstrap

            try:
                publish_thing_bootstrap(
                    self._api_base,
                    wagon_number,
                    projection,
                    token=self._token,
                    basic=self._basic,
                )
            except Exception as exc:  # noqa: BLE001 - transport failure must not drop the projection
                LOG.warning("twin bootstrap failed for %s: %s", wagon_number, exc)
            else:
                self._seen.add(wagon_number)
        self._inner.publish(wagon_number, projection)


def _env(name: str, default: str | None = None, *, required: bool = False) -> str:
    value = os.environ.get(name, default)
    if required and not value:
        raise SystemExit(f"rail-core: environment variable {name} is required")
    return value or ""


def open_store() -> PostgresObservationStore:
    import psycopg
    from psycopg.rows import dict_row

    connection = psycopg.connect(
        host=_env("RAIL_PGHOST", "rail-postgis"),
        port=int(_env("RAIL_PGPORT", "5432")),
        dbname=_env("RAIL_PGDATABASE", "rail"),
        user=_env("RAIL_PGUSER", required=True),
        password=_env("RAIL_PGPASSWORD", required=True),
        autocommit=False,
        row_factory=dict_row,
    )
    return PostgresObservationStore(connection)


def build_pipeline() -> tuple[ObservationPipeline, Any]:
    import paho.mqtt.client as mqtt

    store = open_store()
    publisher = MqttProjectionPublisher(
        host=_env("RAIL_MQTT_HOST", "mosquitto"),
        port=int(_env("RAIL_MQTT_PORT", "1883")),
        client_id=_env("RAIL_MQTT_CLIENT_ID", "rail-core"),
    )
    publisher.connect()
    ditto_base = _env("RAIL_DITTO_URL")
    if ditto_base:
        publisher = _BootstrapPublisher(
            publisher,
            ditto_base,
            _env("RAIL_DITTO_TOKEN") or None,
            (_env("RAIL_DITTO_USER"), _env("RAIL_DITTO_PASSWORD"))
            if _env("RAIL_DITTO_USER")
            else None,
        )
    pipeline = ObservationPipeline(
        store=store,
        publisher=publisher,
        clock=SystemClock(),
    )
    return pipeline, store


def _deadletter(client: Any, raw: str, reason: str) -> None:
    client.publish(
        DEADLETTER_TOPIC,
        json.dumps({"reason": reason, "received_at": _iso(datetime.now(timezone.utc)), "raw": raw}),
        qos=1,
    )


def _iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def main() -> int:
    logging.basicConfig(
        level=os.environ.get("RAIL_LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    import paho.mqtt.client as mqtt

    pipeline, store = build_pipeline()

    client = mqtt.Client(
        callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
        client_id=_env("RAIL_MQTT_CLIENT_ID", "rail-core") + "-sub",
        protocol=mqtt.MQTTv311,
    )
    if _env("RAIL_MQTT_USERNAME"):
        client.username_pw_set(_env("RAIL_MQTT_USERNAME"), _env("RAIL_MQTT_PASSWORD"))

    stopped = {"value": False}

    def on_message(_client: Any, _userdata: Any, message: Any) -> None:
        raw = message.payload.decode("utf-8", "replace")
        try:
            document: Mapping[str, Any] = json.loads(raw)
        except json.JSONDecodeError:
            _deadletter(_client, raw, "not_json")
            return
        try:
            result = pipeline.handle_observation(document, datetime.now(timezone.utc))
            store.connection_commit()
        except Exception as exc:  # noqa: BLE001 - one bad message must not stop the service
            store.connection_rollback()
            LOG.exception("observation failed: %s", exc)
            _deadletter(_client, raw, f"pipeline_error: {type(exc).__name__}")
            return
        LOG.info(
            "observation outcome=%s event=%s wagons=%s published=%s",
            result.outcome,
            result.event_id,
            ",".join(result.wagon_numbers) or "-",
            result.published,
        )

    client.on_message = on_message
    client.connect(_env("RAIL_MQTT_HOST", "mosquitto"), int(_env("RAIL_MQTT_PORT", "1883")), keepalive=30)
    client.subscribe(OBSERVATION_TOPIC, qos=1)
    client.loop_start()

    def stop(_signum: int, _frame: Any) -> None:
        stopped["value"] = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    LOG.info("rail-core started, subscribed to %s", OBSERVATION_TOPIC)
    while not stopped["value"]:
        client.publish(
            STATUS_TOPIC,
            json.dumps({"queue_depth": 0, "projection_lag_s": 0.0, "version": _version()}),
            qos=0,
        )
        time.sleep(STATUS_INTERVAL_SECONDS)

    client.loop_stop()
    client.disconnect()
    store.connection_close()
    LOG.info("rail-core stopped")
    return 0


def _version() -> str:
    from . import __version__, MODEL_VERSION

    return f"rail-core/{__version__}+{MODEL_VERSION}"


if __name__ == "__main__":
    sys.exit(main())
