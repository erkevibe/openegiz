#!/usr/bin/env python3
"""Unit tests for compose-env.sh and Reference Example MQTT auth / TLS CLI seams."""

import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COMPOSE_ENV_SH = os.path.join(ROOT, "scripts", "compose-env.sh")
MINE_SIM = os.path.join(ROOT, "examples", "mine", "simulator.py")
OVEN_GEN = os.path.join(ROOT, "examples", "oven", "data_generator.py")
SETUP_TWINS = os.path.join(ROOT, "examples", "mine", "setup_twins.py")


def parse_env(path: str) -> dict[str, str]:
    data: dict[str, str] = {}
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, v = s.split("=", 1)
            data[k] = v
    return data


class TestComposeEnv(unittest.TestCase):
    def test_fresh_env_contains_dev_and_prod_keys(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            env_path = os.path.join(tmp, ".env")
            proc = subprocess.run(
                ["bash", COMPOSE_ENV_SH, env_path],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            values = parse_env(env_path)
            for key in (
                "OPENEGIZ_BIND",
                "OPENEGIZ_PUBLIC_HOST",
                "GRAFANA_ADMIN_PASSWORD",
                "DITTO_PASSWORD",
                "DITTO_DEVOPS_PASSWORD",
                "TIMESCALEDB_PASSWORD",
                "TELEMETRY_WRITER_PASSWORD",
                "TELEMETRY_READER_PASSWORD",
                "POSTGIS_PORT",
                "POSTGIS_PASSWORD",
                "MARTIN_PORT",
                "MQTT_USERNAME",
                "MQTT_PASSWORD",
                "OPENEGIZ_DOMAIN",
                "OPENEGIZ_PROD_BIND",
                "CADDY_TLS",
                "HTTP_PORT",
                "HTTPS_PORT",
                "MQTTS_ENABLED",
                "MQTTS_PORT",
            ):
                self.assertIn(key, values, f"missing key {key} in generated .env")
            self.assertEqual(values["MQTT_USERNAME"], "openegiz")
            self.assertGreaterEqual(len(values["MQTT_PASSWORD"]), 24)
            self.assertEqual(values["POSTGIS_PORT"], "5433")
            self.assertEqual(values["MARTIN_PORT"], "3001")
            self.assertGreaterEqual(len(values["POSTGIS_PASSWORD"]), 24)
            self.assertEqual(values["OPENEGIZ_DOMAIN"], "localhost")
            self.assertEqual(values["CADDY_TLS"], "internal")
            self.assertEqual(values["MQTTS_ENABLED"], "false")

    def test_existing_env_is_not_overwritten(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            env_path = os.path.join(tmp, ".env")
            subprocess.run(["bash", COMPOSE_ENV_SH, env_path], check=True)
            before = parse_env(env_path)
            subprocess.run(["bash", COMPOSE_ENV_SH, env_path], check=True)
            after = parse_env(env_path)
            self.assertEqual(before, after)

    def test_legacy_env_is_upgraded_without_changing_existing_passwords(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            env_path = os.path.join(tmp, ".env")
            with open(env_path, "w", encoding="utf-8") as fh:
                fh.write(
                    "OPENEGIZ_BIND=127.0.0.1\n"
                    "DITTO_PASSWORD=existing-secret-123\n"
                    "GRAFANA_ADMIN_PASSWORD=existing-grafana-456\n"
                )
            proc = subprocess.run(
                ["bash", COMPOSE_ENV_SH, env_path],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            values = parse_env(env_path)
            self.assertEqual(values["DITTO_PASSWORD"], "existing-secret-123")
            self.assertEqual(values["GRAFANA_ADMIN_PASSWORD"], "existing-grafana-456")
            self.assertEqual(values["MQTT_USERNAME"], "openegiz")
            self.assertGreaterEqual(len(values["MQTT_PASSWORD"]), 24)
            self.assertEqual(values["POSTGIS_PORT"], "5433")
            self.assertEqual(values["MARTIN_PORT"], "3001")
            self.assertGreaterEqual(len(values["POSTGIS_PASSWORD"]), 24)
            self.assertEqual(values["OPENEGIZ_DOMAIN"], "localhost")
            self.assertEqual(values["CADDY_TLS"], "internal")


class TestComposeOidcEnv(unittest.TestCase):
    def generate(self, initial: str | None = None) -> dict[str, str]:
        with tempfile.TemporaryDirectory() as tmp:
            env_path = os.path.join(tmp, ".env")
            if initial is not None:
                with open(env_path, "w", encoding="utf-8") as fh:
                    fh.write(initial)
            subprocess.run(["bash", COMPOSE_ENV_SH, env_path], check=True, capture_output=True)
            return parse_env(env_path)

    def test_oidc_defaults_are_off_with_random_secrets(self) -> None:
        values = self.generate()
        self.assertEqual(values["OIDC_ENABLED"], "false")
        self.assertEqual(values["OIDC_BUNDLED_IDP"], "true")
        self.assertEqual(values["KEYCLOAK_BIND"], "127.0.0.1")
        issuer = "http://keycloak.localhost:8180/realms/openegiz"
        self.assertEqual(values["OIDC_ISSUER"], issuer)
        self.assertEqual(values["OIDC_TOKEN_URL"], issuer + "/protocol/openid-connect/token")
        self.assertEqual(values["OIDC_SCOPES"], '"openid profile email groups"')
        self.assertEqual(values["OIDC_AUDIENCE"], "openegiz-grafana")
        secrets = [
            values[key]
            for key in (
                "OIDC_CLIENT_SECRET",
                "KEYCLOAK_ADMIN_PASSWORD",
                "OIDC_ADMIN_USER_PASSWORD",
                "OIDC_ALICE_PASSWORD",
                "OIDC_BOB_PASSWORD",
            )
        ]
        self.assertEqual(len(set(secrets)), len(secrets))
        self.assertTrue(all(len(secret) >= 24 for secret in secrets))

    def test_issuer_and_endpoints_follow_existing_keys(self) -> None:
        values = self.generate("KEYCLOAK_PORT=18175\n")
        self.assertEqual(values["OIDC_ISSUER"], "http://keycloak.localhost:18175/realms/openegiz")
        self.assertTrue(values["OIDC_AUTH_URL"].startswith(values["OIDC_ISSUER"] + "/"))
        values = self.generate("OIDC_ENABLED=true\nOIDC_ISSUER=https://idp.example.test/realms/plant\n")
        self.assertEqual(values["OIDC_ENABLED"], "true")
        self.assertEqual(
            values["OIDC_API_URL"], "https://idp.example.test/realms/plant/protocol/openid-connect/userinfo"
        )

    def overlays(self, env: dict[str, str], file_text: str) -> str:
        """Compose files the scripts select for a Production Profile .env."""
        with tempfile.TemporaryDirectory() as tmp:
            env_path = os.path.join(tmp, ".env")
            with open(env_path, "w", encoding="utf-8") as fh:
                fh.write(file_text)
            script = (
                f'set -eu; ROOT="{ROOT}"; . "$ROOT/scripts/compose-lib.sh"; compose_load_env "{env_path}"; '
                'PROFILE=prod; compose_build_args; printf "%s " "${COMPOSE[@]}"'
            )
            clean = {k: v for k, v in os.environ.items() if not k.startswith("OIDC_")}
            proc = subprocess.run(
                ["bash", "-c", script], capture_output=True, text=True, check=True, env={**clean, **env}
            )
            return proc.stdout

    def test_oidc_overlays_follow_env_file_and_environment(self) -> None:
        off = self.overlays({}, "OIDC_ENABLED=false\nOIDC_BUNDLED_IDP=true\n")
        self.assertNotIn("docker-compose.oidc.yml", off)
        self.assertNotIn("docker-compose.keycloak.yml", off)
        forced = self.overlays({"OIDC_ENABLED": "true"}, "OIDC_ENABLED=false\nOIDC_BUNDLED_IDP=true\n")
        self.assertIn("docker-compose.oidc.yml", forced)
        self.assertIn("docker-compose.keycloak.yml", forced)
        external = self.overlays({}, "OIDC_ENABLED=true\nOIDC_BUNDLED_IDP=false\n")
        self.assertIn("docker-compose.oidc.yml", external)
        self.assertNotIn("docker-compose.keycloak.yml", external)


class TestReferenceExampleCLIs(unittest.TestCase):
    def test_mine_simulator_accepts_mqtt_auth_and_tls_flags(self) -> None:
        proc = subprocess.run(
            [
                sys.executable,
                MINE_SIM,
                "--dry-run",
                "--steps",
                "1",
                "--mqtt-username",
                "openegiz",
                "--mqtt-password",
                "secret",
                "--mqtt-tls",
                "--mqtt-ca-certs",
                "/tmp/ca.crt",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("org.openegiz.mine/truck-01", proc.stdout)

    def test_oven_generator_help_documents_mqtt_auth_and_tls_flags(self) -> None:
        proc = subprocess.run(
            [sys.executable, OVEN_GEN, "--help"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        for flag in ("--mqtt-username", "--mqtt-password", "--mqtt-tls", "--mqtt-ca-certs"):
            self.assertIn(flag, proc.stdout)

    def test_setup_twins_supports_ditto_ca_cert_env(self) -> None:
        with open(SETUP_TWINS, encoding="utf-8") as fh:
            src = fh.read()
        self.assertIn("DITTO_CA_CERT", src)

    def test_init_setup_urlencodes_special_mqtt_credentials(self) -> None:
        setup_sh = os.path.join(ROOT, "deploy", "compose", "init", "setup.sh")
        # Extract and run the urlencode function via POSIX sh to verify
        # URI/JSON/sed-breaking characters are percent-encoded safely.
        script = (
            f'eval "$(sed -n "/^urlencode()/,/^}}/p" "{setup_sh}")"\n'
            'urlencode "user|name@host:p&ss\\\"/?#%"\n'
        )
        proc = subprocess.run(["sh", "-c", script], capture_output=True, text=True, check=False)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(proc.stdout, "user%7Cname%40host%3Ap%26ss%22%2F%3F%23%25")


if __name__ == "__main__":
    unittest.main(verbosity=2)
