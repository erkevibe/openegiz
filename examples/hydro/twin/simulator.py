#!/usr/bin/env python3
"""Accelerated 365-day seasonal hydrological simulator for OpenEgiz Hydro Twins.

Dynamically discovers all starter Twins and newly Promoted Twins under
`org.openegiz.hydro:*` from Eclipse Ditto without container restarts, reflects
each asset's real BOKU seasonal parameters (glacial summer peak vs snowmelt
spring peak) and active Hydrological Scenario (`normal`, `drought_30`, `wet_25`),
and publishes plain-JSON Telemetry over Mosquitto MQTT into Ditto -> Telegraf ->
TimescaleDB -> Grafana.
"""

from __future__ import annotations

import argparse
import logging
import os
import signal
import sys
import time
import urllib.parse
from typing import Any

_REPO_SDK = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "sdk", "python"))
if os.path.isdir(_REPO_SDK) and _REPO_SDK not in sys.path:
    sys.path.insert(0, _REPO_SDK)

from openegiz import MqttConfig, OpenEgizClient, OpenEgizError, TelemetryPublisher  # noqa: E402

from examples.hydro.twin.hydrology import (  # noqa: E402
    HYDRO_NAMESPACE,
    HydroAssetSpec,
    compute_seasonal_telemetry,
    spec_from_ditto_thing,
)

log = logging.getLogger("hydro-sim")


class HydroSimulator:
    """Stateful accelerated 365-day seasonal simulator for dynamic OpenEgiz Hydro Twins."""

    def __init__(self, start_day: float = 105.0) -> None:
        self.day_of_year: float = float(start_day)
        self.specs: dict[str, HydroAssetSpec] = {}
        self.energy_mwh: dict[str, float] = {}

    def sync_from_things(self, things: list[dict[str, Any]]) -> tuple[list[str], list[str]]:
        """Reconcile active Twin specs from Eclipse Ditto search results.

        Returns `(added_ids, scenario_changed_ids)`.
        """
        added: list[str] = []
        changed: list[str] = []
        seen: set[str] = set()

        for thing in things:
            spec = spec_from_ditto_thing(thing)
            if spec is None:
                continue
            seen.add(spec.thing_id)
            prev = self.specs.get(spec.thing_id)
            if prev is None:
                added.append(spec.thing_id)
                self.energy_mwh.setdefault(spec.thing_id, 0.0)
            elif prev.scenario_mode != spec.scenario_mode:
                changed.append(spec.thing_id)
            self.specs[spec.thing_id] = spec

        for removed_id in set(self.specs.keys()) - seen:
            self.specs.pop(removed_id, None)

        return added, changed

    def step_and_snapshot(self, dt_days: float) -> dict[str, dict[str, dict[str, Any]]]:
        """Advance simulated day_of_year by `dt_days` and compute Telemetry for every active Twin."""
        self.day_of_year = ((self.day_of_year - 1.0 + float(dt_days)) % 365.0) + 1.0
        dt_hours = max(0.0, float(dt_days)) * 24.0
        snapshots: dict[str, dict[str, dict[str, Any]]] = {}

        for thing_id, spec in sorted(self.specs.items()):
            prev_energy = self.energy_mwh.get(thing_id, 0.0)
            features = compute_seasonal_telemetry(
                spec,
                self.day_of_year,
                scenario_mode=spec.scenario_mode,
                prev_energy_mwh=prev_energy,
                dt_hours=dt_hours,
            )
            self.energy_mwh[thing_id] = float(features["energy_mwh"]["value"])
            snapshots[thing_id] = features
        return snapshots


def discover_hydro_things(ditto_client: OpenEgizClient) -> list[dict[str, Any]]:
    """Query Eclipse Ditto for all Twins in the `org.openegiz.hydro` namespace."""
    filt = urllib.parse.quote(f'like(thingId,"{HYDRO_NAMESPACE}:*")', safe='()":*')
    _, data = ditto_client._request(
        "GET",
        f"/api/2/search/things?filter={filt}&option=size(200)",
        use_ditto=True,
    )
    if isinstance(data, dict) and isinstance(data.get("items"), list):
        return data["items"]
    return []


def _env_flag(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in ("1", "true", "yes")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mqtt-host", default=os.environ.get("MQTT_HOST", "localhost"))
    parser.add_argument("--mqtt-port", type=int, default=int(os.environ.get("MQTT_PORT", "1883")))
    parser.add_argument("--mqtt-username", default=os.environ.get("MQTT_USERNAME", ""))
    parser.add_argument("--mqtt-password", default=os.environ.get("MQTT_PASSWORD", ""))
    parser.add_argument("--mqtt-tls", action="store_true", default=_env_flag("MQTT_TLS"))
    parser.add_argument("--mqtt-ca-certs", default=os.environ.get("MQTT_CA_CERTS", ""))
    parser.add_argument("--ditto-url", default=os.environ.get("DITTO_URL", "http://localhost:8080"))
    parser.add_argument("--ditto-user", default=os.environ.get("DITTO_USER", "ditto"))
    parser.add_argument("--ditto-password", default=os.environ.get("DITTO_PASSWORD", ""))
    parser.add_argument("--ditto-ca-cert", default=os.environ.get("DITTO_CA_CERT", ""))
    parser.add_argument(
        "--interval",
        type=float,
        default=float(os.environ.get("HYDRO_SIM_INTERVAL_SEC", "2.0")),
        help="Real seconds between Telemetry publishes (default 2.0)",
    )
    parser.add_argument(
        "--days-per-sec",
        type=float,
        default=float(os.environ.get("HYDRO_SIM_DAYS_PER_SEC", "1.0")),
        help="Simulated hydrological days per real second (default 1.0)",
    )
    parser.add_argument(
        "--discovery-interval",
        type=float,
        default=float(os.environ.get("HYDRO_SIM_DISCOVERY_INTERVAL_SEC", "5.0")),
        help="Real seconds between Eclipse Ditto discovery polls (default 5.0)",
    )
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--steps", type=int, default=0)
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    ditto_client = OpenEgizClient(
        ditto_url=args.ditto_url.rstrip("/"),
        username=args.ditto_user,
        password=args.ditto_password,
        ca_cert=args.ditto_ca_cert,
        retries=5,
        retry_delay=1.5,
    )
    cfg = MqttConfig(
        host=args.mqtt_host,
        port=args.mqtt_port,
        username=args.mqtt_username,
        password=args.mqtt_password,
        tls=args.mqtt_tls,
        ca_certs=args.mqtt_ca_certs,
    )
    publisher = TelemetryPublisher(cfg, client_id=f"openegiz-hydro-sim-{os.getpid()}", connect_retries=30)

    if not args.dry_run:
        try:
            publisher.connect()
        except ConnectionError as exc:
            log.error("%s", exc)
            return 1
        scheme = "mqtts" if args.mqtt_tls else "mqtt"
        log.info(
            "hydro simulator connected to %s://%s:%s (interval=%.1fs, %.2f sim-days/s)",
            scheme,
            args.mqtt_host,
            args.mqtt_port,
            args.interval,
            args.days_per_sec,
        )

    sim = HydroSimulator()
    stop = False

    def _on_signal(*_a: Any) -> None:
        nonlocal stop
        stop = True

    signal.signal(signal.SIGINT, _on_signal)
    signal.signal(signal.SIGTERM, _on_signal)

    last_discovery = 0.0
    published = 0
    try:
        while not stop:
            now = time.monotonic()
            if now - last_discovery >= args.discovery_interval or not sim.specs:
                try:
                    things = discover_hydro_things(ditto_client)
                    added, changed = sim.sync_from_things(things)
                    if added:
                        log.info("enrolled %d hydro twin(s): %s", len(added), ", ".join(added))
                    if changed:
                        log.info("scenario updated on %d twin(s): %s", len(changed), ", ".join(changed))
                    last_discovery = now
                except OpenEgizError as exc:
                    log.warning("ditto discovery poll failed: %s", exc)

            snapshots = sim.step_and_snapshot(args.interval * args.days_per_sec)
            for thing_id, features in snapshots.items():
                topic, payload = publisher.publish(
                    thing_id,
                    features,
                    plain_json=True,
                    dry_run=args.dry_run,
                )
                if args.dry_run:
                    print(f"{topic} {payload}")

            published += 1
            if published % 30 == 0 and snapshots:
                total_mw = sum(float(f["power_mw"]["value"]) for f in snapshots.values())
                log.info(
                    "day %5.1f/365 | %d active hydro twins | fleet %.2f MW",
                    sim.day_of_year,
                    len(snapshots),
                    total_mw,
                )

            if args.steps and published >= args.steps:
                break
            time.sleep(args.interval)
    finally:
        publisher.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
