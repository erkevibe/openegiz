#!/usr/bin/env python3
"""
Telemetry generator for the OpenEgiz Oven Reference Example (oven-01, oven-02).

Publishes simulated electrical Telemetry via MQTT (Mosquitto) using the OpenEgiz
Python SDK's plain-JSON Telemetry path (devices/<namespace>/<name>/telemetry).
Features: voltage_v, current_a, active_power_kw, power_factor.
"""

import argparse
import math
import os
import random
import signal
import sys
import time
from datetime import datetime, timezone

_REPO_SDK = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "sdk", "python"))
if os.path.isdir(_REPO_SDK) and _REPO_SDK not in sys.path:
    sys.path.insert(0, _REPO_SDK)

from openegiz import MqttConfig, TelemetryPublisher, plain_json_topic  # noqa: E402

# ── Default configuration ────────────────────────────────────────────
DEFAULT_MQTT_HOST = "localhost"
DEFAULT_MQTT_PORT = 1883
DEFAULT_THING_IDS = [
    "org.openegiz:oven-01",
    "org.openegiz:oven-02",
]
DEFAULT_INTERVAL = 5  # seconds


# ── Realistic value simulation ───────────────────────────────────────

class OvenSimulator:
    """Simulates realistic electrical parameters for an industrial oven."""

    def __init__(self):
        self._step = 0
        self._base_voltage = 220.0
        self._base_current = 20.0
        self._base_pf = 0.92
        self._cycle_period = 60

    def generate(self) -> dict:
        """Generate one set of readings."""
        self._step += 1
        t = self._step
        phase = (2 * math.pi * t) / self._cycle_period

        voltage = self._base_voltage + random.gauss(0, 2.0)
        voltage = round(max(200.0, min(240.0, voltage)), 2)

        cycle_factor = 0.5 + 0.5 * math.sin(phase)
        current = 8.0 + cycle_factor * 37.0 + random.gauss(0, 1.5)
        current = round(max(5.0, min(50.0, current)), 2)

        pf = self._base_pf + 0.05 * cycle_factor + random.gauss(0, 0.01)
        pf = round(max(0.75, min(0.99, pf)), 3)

        active_power = round((voltage * current * pf) / 1000.0, 3)

        return {
            "voltage_v": voltage,
            "current_a": current,
            "active_power_kw": active_power,
            "power_factor": pf,
        }


def build_feature_payload(readings: dict) -> dict:
    """Attach UTC timestamps to each feature reading for plain-JSON or Ditto ingestion."""
    now = datetime.now(timezone.utc).isoformat()
    return {
        feat_name: {"value": feat_value, "timestamp": now}
        for feat_name, feat_value in readings.items()
    }


def main():
    parser = argparse.ArgumentParser(
        description="OpenEgiz Oven Reference Example telemetry generator",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  python3 data_generator.py
  python3 data_generator.py --interval 2
  python3 data_generator.py --mqtt-host 127.0.0.1 --mqtt-port 1883 --steps 1
        """,
    )
    parser.add_argument(
        "--mqtt-host",
        default=os.environ.get("MQTT_HOST", DEFAULT_MQTT_HOST),
        help=f"MQTT broker host (default: {DEFAULT_MQTT_HOST})",
    )
    parser.add_argument(
        "--mqtt-port",
        type=int,
        default=int(os.environ.get("MQTT_PORT", str(DEFAULT_MQTT_PORT))),
        help=f"MQTT broker port (default: {DEFAULT_MQTT_PORT})",
    )
    parser.add_argument(
        "--mqtt-username",
        default=os.environ.get("MQTT_USERNAME", ""),
        help="MQTT username for authenticated brokers (env: MQTT_USERNAME)",
    )
    parser.add_argument(
        "--mqtt-password",
        default=os.environ.get("MQTT_PASSWORD", ""),
        help="MQTT password for authenticated brokers (env: MQTT_PASSWORD)",
    )
    parser.add_argument(
        "--mqtt-tls",
        action="store_true",
        default=os.environ.get("MQTT_TLS", "").strip().lower() in ("1", "true", "yes"),
        help="enable TLS / MQTTS when connecting to the broker (env: MQTT_TLS=true)",
    )
    parser.add_argument(
        "--mqtt-ca-certs",
        default=os.environ.get("MQTT_CA_CERTS", ""),
        help="path to CA bundle for MQTTS verification (env: MQTT_CA_CERTS)",
    )
    parser.add_argument(
        "--ditto-protocol",
        action="store_true",
        help="publish legacy Ditto protocol envelopes instead of plain JSON",
    )
    parser.add_argument(
        "--thing-ids",
        nargs="+",
        default=DEFAULT_THING_IDS,
        help=f"Ditto Twin IDs (default: {' '.join(DEFAULT_THING_IDS)})",
    )
    parser.add_argument(
        "--interval",
        type=float,
        default=DEFAULT_INTERVAL,
        help=f"Publish interval in seconds (default: {DEFAULT_INTERVAL})",
    )
    parser.add_argument(
        "--steps",
        type=int,
        default=0,
        help="Stop after N publish rounds (0 = run forever)",
    )

    args = parser.parse_args()

    mqtt_cfg = MqttConfig(
        host=args.mqtt_host,
        port=args.mqtt_port,
        username=args.mqtt_username,
        password=args.mqtt_password,
        tls=args.mqtt_tls,
        ca_certs=args.mqtt_ca_certs,
    )
    twins = [{"id": thing_id, "simulator": OvenSimulator()} for thing_id in args.thing_ids]

    running = True

    def signal_handler(sig, frame):
        nonlocal running
        print("\nStopping oven telemetry generator...")
        running = False

    signal.signal(signal.SIGINT, signal_handler)
    signal.signal(signal.SIGTERM, signal_handler)

    publisher = TelemetryPublisher(mqtt_cfg, client_id=f"openegiz-oven-sim-{os.getpid()}")
    try:
        publisher.connect()
    except ConnectionError as exc:
        print(f"Failed to connect to MQTT broker: {exc}", file=sys.stderr)
        sys.exit(1)

    print(f"\nStreaming telemetry for {len(twins)} oven Twins:")
    for twin in twins:
        topic = f"telemetry/{twin['id']}" if args.ditto_protocol else plain_json_topic(twin["id"])
        print(f"  {twin['id']} -> {topic}")
    print(f"Interval: {args.interval}s")
    header = f"{'Time':<10} {'Twin':<25} {'Volt (V)':<10} {'Curr (A)':<10} {'Power (kW)':<12} {'PF':<8}"
    print("-" * len(header))
    print(header)
    print("-" * len(header))

    rounds = 0
    count = 0
    try:
        while running:
            ts = datetime.now().strftime("%H:%M:%S")
            for twin in twins:
                readings = twin["simulator"].generate()
                payload = build_feature_payload(readings)
                publisher.publish(
                    twin["id"],
                    payload,
                    plain_json=not args.ditto_protocol,
                    wait=True,
                )
                count += 1
                print(
                    f"{ts:<10} "
                    f"{twin['id']:<25} "
                    f"{readings['voltage_v']:<10} "
                    f"{readings['current_a']:<10} "
                    f"{readings['active_power_kw']:<12} "
                    f"{readings['power_factor']:<8}"
                )

            rounds += 1
            if args.steps and rounds >= args.steps:
                break
            time.sleep(args.interval)
    finally:
        publisher.close()
        print(f"\nPublished {count} telemetry message(s).")


if __name__ == "__main__":
    main()
