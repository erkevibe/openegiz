"""Command-line interface for the OpenEgiz Python SDK."""

from __future__ import annotations

import argparse
import json
import os
import sys
from typing import Any, Sequence

from .client import OpenEgizClient, OpenEgizError
from .telemetry import MqttConfig, TelemetryPublisher


def _load_json_arg(raw: str) -> Any:
    if raw.startswith("@"):
        with open(raw[1:], encoding="utf-8") as fh:
            return json.load(fh)
    return json.loads(raw)


def _client_from_args(args: argparse.Namespace) -> OpenEgizClient:
    return OpenEgizClient(
        extended_api_url=args.extended_api_url,
        ditto_url=args.ditto_url,
        username=args.ditto_user,
        password=args.ditto_password,
        bearer_token=args.auth_token,
        ca_cert=args.ca_cert,
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="openegiz",
        description="OpenEgiz CLI for Twin Types, Twins, Policies, and plain-JSON Telemetry",
    )
    parser.add_argument(
        "--extended-api-url",
        default=os.environ.get("OPENEGIZ_EXTENDED_API_URL", "http://127.0.0.1:8085"),
    )
    parser.add_argument(
        "--ditto-url",
        default=os.environ.get("DITTO_URL", "http://127.0.0.1:8080"),
    )
    parser.add_argument("--ditto-user", default=os.environ.get("DITTO_USER", "ditto"))
    parser.add_argument("--ditto-password", default=os.environ.get("DITTO_PASSWORD", ""))
    parser.add_argument("--auth-token", default=os.environ.get("EXTENDED_API_AUTH_TOKEN", ""))
    parser.add_argument("--ca-cert", default=os.environ.get("DITTO_CA_CERT", ""))

    sub = parser.add_subparsers(dest="resource", required=True)

    # twins
    twins = sub.add_parser("twins", help="Manage Digital Twins")
    twins_sub = twins.add_subparsers(dest="action", required=True)
    twins_sub.add_parser("list", help="List root Twins")
    p_get = twins_sub.add_parser("get", help="Get Twin by ID")
    p_get.add_argument("twin_id")
    p_put = twins_sub.add_parser("put", help="Create or update a Twin")
    p_put.add_argument("twin_id")
    p_put.add_argument("--data", required=True, help="JSON string or @path/to/file.json")
    p_del = twins_sub.add_parser("delete", help="Delete a Twin")
    p_del.add_argument("twin_id")
    p_del.add_argument("--children", action="store_true", help="Also delete child Twins")
    p_apply = twins_sub.add_parser("apply-file", help="Upsert Twins from a JSON map file")
    p_apply.add_argument("file")

    # types
    types = sub.add_parser("types", help="Manage Twin Types")
    types_sub = types.add_subparsers(dest="action", required=True)
    p_tl = types_sub.add_parser("list", help="List Twin Types")
    p_tl.add_argument("--all", action="store_true", dest="include_all")
    p_tg = types_sub.add_parser("get", help="Get Twin Type by ID")
    p_tg.add_argument("type_id")
    p_tp = types_sub.add_parser("put", help="Create or update a Twin Type")
    p_tp.add_argument("type_id")
    p_tp.add_argument("--data", required=True, help="JSON string or @path/to/file.json")
    p_ti = types_sub.add_parser("instantiate", help="Instantiate a Twin from a Twin Type")
    p_ti.add_argument("type_id")
    p_ti.add_argument("twin_id")
    p_ti.add_argument("--data", default="{}", help="Optional JSON overrides")
    p_td = types_sub.add_parser("delete", help="Delete a Twin Type")
    p_td.add_argument("type_id")

    # policies
    policies = sub.add_parser("policies", help="Inspect Policies")
    policies_sub = policies.add_subparsers(dest="action", required=True)
    policies_sub.add_parser("list", help="List accessible Policy IDs")
    p_pg = policies_sub.add_parser("get", help="Get Policy by ID")
    p_pg.add_argument("policy_id")

    # telemetry
    telemetry = sub.add_parser("telemetry", help="Publish Telemetry over MQTT")
    tel_sub = telemetry.add_subparsers(dest="action", required=True)
    p_pub = tel_sub.add_parser("publish", help="Publish Telemetry for a Twin")
    p_pub.add_argument("thing_id", help="Twin ID (e.g. org.openegiz:pump-01)")
    p_pub.add_argument("--data", required=True, help="JSON object of features or @file.json")
    p_pub.add_argument("--mqtt-host", default=os.environ.get("MQTT_HOST", "localhost"))
    p_pub.add_argument("--mqtt-port", type=int, default=int(os.environ.get("MQTT_PORT", "1883")))
    p_pub.add_argument("--mqtt-username", default=os.environ.get("MQTT_USERNAME", ""))
    p_pub.add_argument("--mqtt-password", default=os.environ.get("MQTT_PASSWORD", ""))
    p_pub.add_argument("--mqtt-tls", action="store_true")
    p_pub.add_argument("--mqtt-ca-certs", default=os.environ.get("MQTT_CA_CERTS", ""))
    p_pub.add_argument("--ditto-protocol", action="store_true", help="Use legacy Ditto protocol envelope")
    p_pub.add_argument("--dry-run", action="store_true", help="Print topic and payload without connecting")

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    try:
        if args.resource == "telemetry" and args.action == "publish":
            features = _load_json_arg(args.data)
            if not isinstance(features, dict):
                raise ValueError("Telemetry --data must be a JSON object")
            cfg = MqttConfig(
                host=args.mqtt_host,
                port=args.mqtt_port,
                username=args.mqtt_username,
                password=args.mqtt_password,
                tls=args.mqtt_tls,
                ca_certs=args.mqtt_ca_certs,
            )
            pub = TelemetryPublisher(cfg)
            if args.dry_run:
                topic, payload = pub.publish(
                    args.thing_id,
                    features,
                    plain_json=not args.ditto_protocol,
                    dry_run=True,
                )
                print(f"{topic} {payload}")
                return 0
            with pub:
                topic, payload = pub.publish(
                    args.thing_id,
                    features,
                    plain_json=not args.ditto_protocol,
                    wait=True,
                )
            print(f"published {topic} {payload}")
            return 0

        client = _client_from_args(args)
        out: Any = None
        if args.resource == "twins":
            if args.action == "list":
                out = client.list_twins()
            elif args.action == "get":
                out = client.get_twin(args.twin_id)
            elif args.action == "put":
                _, out = client.upsert_twin(args.twin_id, _load_json_arg(args.data))
            elif args.action == "delete":
                _, out = client.delete_twin(args.twin_id, include_children=args.children)
            elif args.action == "apply-file":
                out = client.apply_twins_file(args.file)
        elif args.resource == "types":
            if args.action == "list":
                out = client.list_types(include_children=args.include_all)
            elif args.action == "get":
                out = client.get_type(args.type_id)
            elif args.action == "put":
                _, out = client.upsert_type(args.type_id, _load_json_arg(args.data))
            elif args.action == "instantiate":
                _, out = client.instantiate_type(args.type_id, args.twin_id, _load_json_arg(args.data))
            elif args.action == "delete":
                _, out = client.delete_type(args.type_id)
        elif args.resource == "policies":
            if args.action == "list":
                out = client.list_policies()
            elif args.action == "get":
                out = client.get_policy(args.policy_id)

        if out is not None:
            print(json.dumps(out, indent=2))
        return 0
    except (OpenEgizError, ValueError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
