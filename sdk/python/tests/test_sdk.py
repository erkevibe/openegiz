"""Unit tests for the OpenEgiz Python SDK & CLI (stdlib only)."""

from __future__ import annotations

import http.server
import io
import json
import os
import sys
import tempfile
import threading
import unittest
from contextlib import redirect_stdout

SDK_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if SDK_ROOT not in sys.path:
    sys.path.insert(0, SDK_ROOT)

from openegiz import (  # noqa: E402
    MqttConfig,
    OpenEgizClient,
    OpenEgizError,
    TelemetryPublisher,
    build_ditto_modify_envelope,
    plain_json_topic,
)
from openegiz.cli import main as cli_main  # noqa: E402


class _StubHandler(http.server.BaseHTTPRequestHandler):
    recorded: list[tuple[str, str, str | None, dict | None]] = []

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        pass

    def _handle(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length).decode("utf-8") if length else ""
        body = json.loads(raw) if raw else None
        self.recorded.append((self.command, self.path, self.headers.get("Authorization"), body))

        if self.path == "/health":
            self._send(200, {"status": "ok"})
        elif self.path == "/api/v1/policies":
            self._send(200, ["default:basic_policy"])
        elif self.path == "/api/v1/twins":
            self._send(200, [{"thingId": "org.openegiz:pump-01"}])
        elif self.path == "/api/v1/types/flaky:type/create/flaky:twin":
            self._send(503, {"error": "temporary outage"})
        elif self.path.startswith("/api/v1/types/") and "/create/" in self.path:
            self._send(200, {"thingId": "org.openegiz:pump-01"})
        elif self.path.startswith("/api/2/things/"):
            self._send(201, {"thingId": self.path.rsplit("/", 1)[-1]})
        elif self.path == "/api/v1/twins/missing:twin":
            self._send(404, {"error": "not found"})
        else:
            self._send(200, {"ok": True})

    def _send(self, status: int, payload: object) -> None:
        encoded = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    do_GET = _handle
    do_PUT = _handle
    do_POST = _handle
    do_PATCH = _handle
    do_DELETE = _handle


class TestOpenEgizSdk(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _StubHandler)
        cls.base_url = f"http://127.0.0.1:{cls.server.server_port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self) -> None:
        _StubHandler.recorded.clear()

    def test_plain_json_topic_and_validation(self) -> None:
        self.assertEqual(plain_json_topic("org.openegiz:pump-01"), "devices/org.openegiz/pump-01/telemetry")
        with self.assertRaises(ValueError):
            plain_json_topic("missing-colon")
        with self.assertRaises(ValueError):
            plain_json_topic("bad/ns:name")

    def test_ditto_modify_envelope_formatting(self) -> None:
        env = build_ditto_modify_envelope(
            "org.openegiz:pump-01",
            {"temperature": 42.5, "pressure": {"value": 3.1, "unit": "bar"}},
        )
        self.assertEqual(env["topic"], "org.openegiz/pump-01/things/twin/commands/modify")
        self.assertEqual(env["path"], "/features")
        self.assertEqual(env["value"]["temperature"], {"properties": {"value": 42.5}})
        self.assertEqual(env["value"]["pressure"], {"properties": {"value": 3.1, "unit": "bar"}})

    def test_telemetry_publisher_dry_payload(self) -> None:
        pub = TelemetryPublisher(MqttConfig(host="localhost", port=1883))
        with self.assertRaises(RuntimeError):
            pub.publish("org.openegiz:pump-01", {"temperature": 42.5}, plain_json=True)

        topic, payload = pub.publish("org.openegiz:pump-01", {"temperature": 42.5}, plain_json=True, dry_run=True)
        self.assertEqual(topic, "devices/org.openegiz/pump-01/telemetry")
        self.assertEqual(json.loads(payload), {"temperature": 42.5})

        legacy_topic, legacy_payload = pub.publish(
            "org.openegiz:pump-01",
            {"temperature": 42.5},
            plain_json=False,
            dry_run=True,
        )
        self.assertEqual(legacy_topic, "telemetry/org.openegiz:pump-01")
        self.assertEqual(json.loads(legacy_payload)["path"], "/features")

    def test_client_http_operations_and_bearer_auth(self) -> None:
        client = OpenEgizClient(
            extended_api_url=self.base_url,
            ditto_url=self.base_url,
            bearer_token="secret-tok",
            username="ditto",
            password="pw",
        )
        self.assertEqual(client.list_policies(), ["default:basic_policy"])
        self.assertEqual(_StubHandler.recorded[-1][2], "Bearer secret-tok")

        status, _ = client.instantiate_type("org.openegiz:pump-type", "org.openegiz:pump-01", {"attributes": {"name": "P1"}})
        self.assertEqual(status, 200)

        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as tf:
            json.dump({"org.openegiz:pump-01": {"policyId": "default:basic_policy"}}, tf)
            twins_file = tf.name
        try:
            res = client.apply_twins_file(twins_file)
            self.assertEqual(res, {"org.openegiz:pump-01": 201})
            self.assertTrue((_StubHandler.recorded[-1][2] or "").startswith("Basic "))
        finally:
            os.unlink(twins_file)

        with self.assertRaises(OpenEgizError) as ctx:
            client.get_twin("missing:twin")
        self.assertEqual(ctx.exception.status, 404)

    def test_cli_telemetry_dry_run_and_policies_list(self) -> None:
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = cli_main([
                "telemetry",
                "publish",
                "org.openegiz:pump-01",
                "--data",
                '{"temperature": 25.0}',
                "--dry-run",
            ])
        self.assertEqual(rc, 0)
        self.assertIn("devices/org.openegiz/pump-01/telemetry", buf.getvalue())

        buf2 = io.StringIO()
        with redirect_stdout(buf2):
            rc2 = cli_main(["--extended-api-url", self.base_url, "policies", "list"])
        self.assertEqual(rc2, 0)
        self.assertEqual(json.loads(buf2.getvalue()), ["default:basic_policy"])

    def test_post_does_not_retry_and_publish_timeout_raises(self) -> None:
        client = OpenEgizClient(extended_api_url=self.base_url, retries=3, retry_delay=0.01)
        with self.assertRaises(OpenEgizError) as ctx:
            client.instantiate_type("flaky:type", "flaky:twin")
        self.assertEqual(ctx.exception.status, 503)
        self.assertEqual(len(_StubHandler.recorded), 1)

        class _PendingInfo:
            rc = 0
            def wait_for_publish(self, timeout: float = 5) -> None:
                pass
            def is_published(self) -> bool:
                return False

        class _StubMqtt:
            def publish(self, topic: str, payload: str, qos: int = 0) -> _PendingInfo:
                return _PendingInfo()

        pub = TelemetryPublisher(MqttConfig(host="localhost", port=1883))
        pub._client = _StubMqtt()
        with self.assertRaises(TimeoutError):
            pub.publish("org.openegiz:pump-01", {"temperature": 25.0}, wait=True)


if __name__ == "__main__":
    unittest.main(verbosity=2)
