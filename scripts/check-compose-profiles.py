#!/usr/bin/env python3
"""Static contract checks for OpenEgiz Docker Compose Deployment Profiles.

Validates via `docker compose ... config --format json`:
  1. Dev Profile (`docker-compose.yml`): localhost quickstart, no Caddy, MongoDB internal-only.
  2. Production Profile (`docker-compose.yml` + `docker-compose.prod.yml`):
     - Caddy is the single HTTP/HTTPS entrypoint (ports 80 and 443).
     - MongoDB, TimescaleDB, Extended API, Grafana, Ditto nginx, and Unity publish zero host ports.
     - Mosquitto publishes MQTT (1883) with auth enabled and authenticated healthcheck.
     - Telegraf and init receive MQTT credentials; Grafana is configured for HTTPS reverse proxy.
  3. Production Profile + MQTTS overlay (`docker-compose.mqtts.yml`):
     - Mosquitto enables MQTTS, mounts `/mosquitto/certs`, and publishes port 8883.
     - Internal-only services still publish zero host ports.
  4. Production Profile + Example Mine overlay (`examples/mine/compose.yml`):
     - Valid merged config and `mine-simulator` receives MQTT credentials.
  6. Per-User OIDC overlays (`docker-compose.oidc.yml`, `docker-compose.keycloak.yml`):
     - Grafana holds no shared Ditto credential; the OIDC app file empties every stored one.
     - The Extended API gets no `ditto` password; it and MongoDB publish no host ports.
     - Ditto trusts the configured issuer, not `google`, and keeps https without the Reference IdP.
     - The Reference IdP binds to loopback unless KEYCLOAK_BIND says otherwise.
  5. Release images: both profiles consume the versioned images without build contexts.
  7. Ditto nginx follows a recreated gateway to its new address.
"""

import json
import os
import subprocess
import sys


ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COMPOSE_DIR = os.path.join(ROOT, "deploy", "compose")
BASE_FILE = os.path.join(COMPOSE_DIR, "docker-compose.yml")
PROD_FILE = os.path.join(COMPOSE_DIR, "docker-compose.prod.yml")
MQTTS_FILE = os.path.join(COMPOSE_DIR, "docker-compose.mqtts.yml")
RELEASE_FILE = os.path.join(COMPOSE_DIR, "docker-compose.release.yml")
GATEWAY_FILE = os.path.join(COMPOSE_DIR, "docker-compose.gateway.yml")
GEO_FILE = os.path.join(COMPOSE_DIR, "docker-compose.geo.yml")
GEO_PROD_FILE = os.path.join(COMPOSE_DIR, "docker-compose.geo.prod.yml")
GEO_RELEASE_FILE = os.path.join(COMPOSE_DIR, "docker-compose.geo.release.yml")
HYDRO_FILE = os.path.join(COMPOSE_DIR, "docker-compose.example-hydro.yml")
HYDRO_PROD_FILE = os.path.join(COMPOSE_DIR, "docker-compose.example-hydro.prod.yml")
MINE_FILE = os.path.join(ROOT, "examples", "mine", "compose.yml")
OPCUA_FILE = os.path.join(ROOT, "examples", "opcua", "compose.yml")
OIDC_FILE = os.path.join(COMPOSE_DIR, "docker-compose.oidc.yml")
KEYCLOAK_FILE = os.path.join(COMPOSE_DIR, "docker-compose.keycloak.yml")
OIDC_APP_PROVISIONING = os.path.join(COMPOSE_DIR, "grafana", "provisioning-oidc", "openegiz-app.yaml")

TEST_ENV = {
    "OPENEGIZ_BIND": "127.0.0.1",
    "OPENEGIZ_PUBLIC_HOST": "localhost",
    "OPENEGIZ_DOMAIN": "twins.example.test",
    "OPENEGIZ_PROD_BIND": "0.0.0.0",
    "CADDY_TLS": "internal",
    "HTTP_PORT": "80",
    "HTTPS_PORT": "443",
    "GRAFANA_PORT": "3000",
    "DITTO_PORT": "8080",
    "EXTENDED_API_PORT": "8085",
    "UNITY_PORT": "8090",
    "TIMESCALEDB_PORT": "5432",
    "POSTGIS_PORT": "5433",
    "POSTGIS_DB": "openegiz_geo",
    "POSTGIS_USER": "openegiz_geo",
    "POSTGIS_PASSWORD": "test-postgis-password",
    "MARTIN_PORT": "3001",
    "MQTT_PORT": "1883",
    "MQTTS_PORT": "8883",
    "MQTTS_ENABLED": "false",
    "GRAFANA_ADMIN_PASSWORD": "test-grafana-password",
    "DITTO_PASSWORD": "test-ditto-password",
    "DITTO_DEVOPS_PASSWORD": "test-devops-password",
    "DITTO_BASIC_AUTH": "ZGl0dG86dGVzdC1kaXR0by1wYXNzd29yZA==",
    "DITTO_DEVOPS_BASIC_AUTH": "ZGV2b3BzOnRlc3QtZGV2b3BzLXBhc3N3b3Jk",
    "TIMESCALEDB_PASSWORD": "test-timescaledb-password",
    "TELEMETRY_WRITER_PASSWORD": "test-telemetry-writer-password",
    "TELEMETRY_READER_PASSWORD": "test-telemetry-reader-password",
    "MQTT_USERNAME": "openegiz",
    "MQTT_PASSWORD": "test-mqtt-password",
    # Empty selects the compose default, whatever a local .env says.
    "KEYCLOAK_BIND": "",
    "KEYCLOAK_PORT": "8180",
    "OIDC_ISSUER": "http://keycloak.localhost:8180/realms/openegiz",
    "OIDC_CLIENT_ID": "openegiz-grafana",
    "OIDC_CLIENT_SECRET": "test-oidc-client-secret",
    "OIDC_AUTH_URL": "http://keycloak.localhost:8180/realms/openegiz/protocol/openid-connect/auth",
    "OIDC_TOKEN_URL": "http://keycloak.localhost:8180/realms/openegiz/protocol/openid-connect/token",
    "OIDC_API_URL": "http://keycloak.localhost:8180/realms/openegiz/protocol/openid-connect/userinfo",
    "OIDC_SCOPES": "openid profile email groups",
    "OIDC_AUDIENCE": "openegiz-grafana",
    "OIDC_DITTO_PROTOCOL": "http",
    "KEYCLOAK_ADMIN_PASSWORD": "test-keycloak-password",
    "OIDC_ADMIN_USER_PASSWORD": "test-oe-admin-password",
    "OIDC_ALICE_PASSWORD": "test-alice-password",
    "OIDC_BOB_PASSWORD": "test-bob-password",
}

PROD_INTERNAL_ONLY_SERVICES = (
    "mongodb",
    "timescaledb",
    "extended-api",
    "grafana",
    "ditto-nginx",
    "unity",
)


def compose_config(files: list[str], extra_env: dict[str, str] | None = None) -> dict:
    cmd = ["docker", "compose"]
    for path in files:
        if not os.path.isfile(path):
            raise AssertionError(f"missing compose file: {os.path.relpath(path, ROOT)}")
        cmd.extend(["-f", path])
    cmd.extend(["config", "--format", "json"])

    env = os.environ.copy()
    env.update(TEST_ENV)
    if extra_env:
        env.update(extra_env)

    proc = subprocess.run(cmd, cwd=ROOT, env=env, capture_output=True, text=True)
    if proc.returncode != 0:
        raise AssertionError(
            f"`{' '.join(cmd)}` failed (exit {proc.returncode}):\n{proc.stderr.strip()}"
        )
    return json.loads(proc.stdout)


def published_targets(service: dict) -> set[int]:
    ports = service.get("ports") or []
    return {int(p["target"]) for p in ports}


def service_env(service: dict) -> dict[str, str]:
    raw = service.get("environment") or {}
    if isinstance(raw, dict):
        return {k: "" if v is None else str(v) for k, v in raw.items()}
    result: dict[str, str] = {}
    for item in raw:
        if "=" in item:
            k, v = item.split("=", 1)
            result[k] = v
    return result


def check_dev_profile() -> None:
    cfg = compose_config([BASE_FILE])
    services = cfg["services"]

    assert "caddy" not in services, "Dev Profile must not include caddy"
    assert not services["mongodb"].get("ports"), "Dev Profile mongodb must not publish host ports"
    for name in ("extended-api", "grafana-plugins"):
        assert services[name].get("build"), f"Dev Profile must build {name} from source"

    for name, expected_port in (
        ("grafana", 3000),
        ("ditto-nginx", 80),
        ("extended-api", 8080),
        ("timescaledb", 5432),
        ("mosquitto", 1883),
        ("unity", 80),
    ):
        ports = services[name].get("ports") or []
        assert any(
            int(p["target"]) == expected_port and p.get("host_ip") == "127.0.0.1"
            for p in ports
        ), f"Dev Profile {name} must bind port {expected_port} on 127.0.0.1, got: {ports}"

    telegraf_env = service_env(services["telegraf"])
    assert telegraf_env.get("MQTT_USERNAME", "") == "", "Dev Profile telegraf must use anonymous MQTT"
    assert telegraf_env.get("MQTT_PASSWORD", "") == "", "Dev Profile telegraf must use anonymous MQTT"


def check_prod_profile() -> None:
    cfg = compose_config([BASE_FILE, PROD_FILE])
    services = cfg["services"]

    assert "caddy" in services, "Production Profile must define caddy service"
    caddy_targets = published_targets(services["caddy"])
    assert caddy_targets == {80, 443}, f"Production Profile caddy must publish 80 & 443, got: {caddy_targets}"

    for name in PROD_INTERNAL_ONLY_SERVICES:
        ports = services[name].get("ports") or []
        assert not ports, f"Production Profile {name} must not publish host ports, got: {ports}"

    mosquitto = services["mosquitto"]
    assert published_targets(mosquitto) == {1883}, (
        f"Production Profile mosquitto without MQTTS must publish only 1883, got: {published_targets(mosquitto)}"
    )
    mosq_env = service_env(mosquitto)
    assert mosq_env.get("MQTT_USERNAME") == "openegiz", "mosquitto must receive MQTT_USERNAME"
    assert mosq_env.get("MQTT_PASSWORD") == "test-mqtt-password", "mosquitto must receive MQTT_PASSWORD"
    hc = " ".join(mosquitto.get("healthcheck", {}).get("test") or [])
    assert "-u" in hc and "-P" in hc, f"Production Profile mosquitto healthcheck must authenticate, got: {hc}"

    for name in ("telegraf", "init"):
        env = service_env(services[name])
        assert env.get("MQTT_USERNAME") == "openegiz", f"Production Profile {name} must receive MQTT_USERNAME"
        assert env.get("MQTT_PASSWORD") == "test-mqtt-password", f"Production Profile {name} must receive MQTT_PASSWORD"
    assert service_env(services["init"]).get("MQTT_AUTH_ENABLED") == "true", (
        "Production Profile init must set MQTT_AUTH_ENABLED=true"
    )

    grafana_env = service_env(services["grafana"])
    assert grafana_env.get("GF_SERVER_DOMAIN") == "twins.example.test", "Grafana must set GF_SERVER_DOMAIN"
    assert grafana_env.get("GF_SERVER_ROOT_URL", "").startswith("https://"), (
        f"Grafana GF_SERVER_ROOT_URL must use https://, got: {grafana_env.get('GF_SERVER_ROOT_URL')}"
    )
    assert grafana_env.get("GF_SECURITY_COOKIE_SECURE") == "true", (
        "Production Profile Grafana must set GF_SECURITY_COOKIE_SECURE=true"
    )


def check_prod_mqtts_overlay() -> None:
    cfg = compose_config([BASE_FILE, PROD_FILE, MQTTS_FILE], {"MQTTS_ENABLED": "true"})
    services = cfg["services"]

    for name in PROD_INTERNAL_ONLY_SERVICES:
        ports = services[name].get("ports") or []
        assert not ports, f"Production+MQTTS {name} must not publish host ports, got: {ports}"

    mosquitto = services["mosquitto"]
    assert published_targets(mosquitto) == {1883, 8883}, (
        f"Production+MQTTS mosquitto must publish 1883 and 8883, got: {published_targets(mosquitto)}"
    )
    assert service_env(mosquitto).get("MQTTS_ENABLED") == "true", "MQTTS overlay must set MQTTS_ENABLED=true"
    targets = {v.get("target") for v in (mosquitto.get("volumes") or []) if isinstance(v, dict)}
    assert "/mosquitto/certs" in targets, f"MQTTS overlay must mount /mosquitto/certs, got: {targets}"


def check_prod_with_example_mine() -> None:
    cfg = compose_config([BASE_FILE, PROD_FILE, MINE_FILE])
    sim_env = service_env(cfg["services"]["mine-simulator"])
    assert sim_env.get("MQTT_USERNAME") == "openegiz", "mine-simulator must receive MQTT_USERNAME in prod"
    assert sim_env.get("MQTT_PASSWORD") == "test-mqtt-password", "mine-simulator must receive MQTT_PASSWORD in prod"


def check_prod_with_opcua_gateway() -> None:
    cfg = compose_config([BASE_FILE, PROD_FILE, GATEWAY_FILE, OPCUA_FILE])
    services = cfg["services"]
    gw_env = service_env(services["telegraf-gateway"])
    assert gw_env.get("MQTT_USERNAME") == "openegiz", "telegraf-gateway must receive MQTT_USERNAME in prod"
    assert gw_env.get("MQTT_PASSWORD") == "test-mqtt-password", "telegraf-gateway must receive MQTT_PASSWORD in prod"
    assert not services["telegraf-gateway"].get("ports"), "telegraf-gateway must not publish host ports"
    assert not services["opcua-simulator"].get("ports"), "opcua-simulator must not publish host ports"


def check_oidc_common(services: dict) -> None:
    for name in PROD_INTERNAL_ONLY_SERVICES:
        ports = services[name].get("ports") or []
        assert not ports, f"OIDC {name} must not publish host ports, got: {ports}"

    grafana = services["grafana"]
    env = service_env(grafana)
    for key in ("DITTO_PASSWORD", "DITTO_BASIC_AUTH", "DITTO_DEVOPS_BASIC_AUTH"):
        assert env.get(key) == "", f"OIDC Grafana must blank {key}"
    secrets = (TEST_ENV["DITTO_PASSWORD"], TEST_ENV["DITTO_BASIC_AUTH"], TEST_ENV["DITTO_DEVOPS_BASIC_AUTH"])
    leaked = [k for k, v in env.items() if any(secret in v for secret in secrets)]
    assert not leaked, f"OIDC Grafana still holds a Ditto Basic credential in: {leaked}"
    assert env.get("DITTO_DEVOPS_PASSWORD") == "test-devops-password", "Identity Proxy needs the devops password"
    assert env.get("GF_AUTH_GENERIC_OAUTH_ENABLED") == "true"
    assert env.get("GF_AUTH_GENERIC_OAUTH_USE_PKCE") == "true"
    assert env.get("GF_AUTH_GENERIC_OAUTH_ALLOW_ASSIGN_GRAFANA_ADMIN") == "false"
    assert env.get("GF_AUTH_OAUTH_ALLOW_INSECURE_EMAIL_LOOKUP") == "false"
    mounts = {v.get("target"): v.get("source", "") for v in grafana.get("volumes") or []}
    for target in (
        "/etc/grafana/provisioning/plugins/openegiz-app.yaml",
        "/etc/grafana/provisioning/datasources/openegiz-identity.yaml",
    ):
        assert "provisioning-oidc" in mounts.get(target, ""), f"OIDC Grafana must mount {target}"
        placeholder = os.path.join(COMPOSE_DIR, "grafana", target.removeprefix("/etc/grafana/"))
        assert os.path.isfile(placeholder), f"read-only provisioning needs the base file {placeholder}"

    with open(OIDC_APP_PROVISIONING, encoding="utf-8") as fh:
        app = fh.read()
    for key in ("dittoPassword", "dittoBasicAuth", "dittoDevopsPassword", "dittoDevopsBasicAuth"):
        assert f'      {key}: ""\n' in app, f"OIDC app provisioning must set {key} to an empty string"

    extended = service_env(services["extended-api"])
    assert extended.get("OIDC_ENABLED") == "true"
    assert extended.get("OIDC_AUDIENCE") == "openegiz-grafana", "Extended API needs OIDC_AUDIENCE"
    assert extended.get("DITTO_PASSWORD_API") == "", "Extended API must not hold the shared ditto credential"
    assert service_env(services["init"]).get("OIDC_ENABLED") == "true"

    command = " ".join(services["gateway"].get("command") or [])
    for fragment in (
        "openid-connect-issuers.oidc.issuer=",
        "oidc.auth-subjects.0=user:{{ jwt:sub }}",
        "oidc.auth-subjects.1=group:{{ jwt:groups }}",
        "openid-connect-issuers.google.issuer=disabled.invalid",
    ):
        assert fragment in command, f"OIDC gateway command must set {fragment}"


def check_oidc_external_issuer() -> None:
    services = compose_config([BASE_FILE, PROD_FILE, OIDC_FILE])["services"]
    check_oidc_common(services)
    assert "keycloak" not in services, "an external issuer must not start the Reference IdP"
    assert "OAUTH_PROTOCOL" not in service_env(services["gateway"]), (
        "without the Reference IdP Ditto must keep OAUTH_PROTOCOL=https"
    )


def check_oidc_reference_idp() -> None:
    services = compose_config([BASE_FILE, PROD_FILE, OIDC_FILE, KEYCLOAK_FILE])["services"]
    check_oidc_common(services)
    keycloak = services["keycloak"]
    ports = keycloak.get("ports") or []
    assert [(p.get("host_ip"), int(p["published"]), int(p["target"])) for p in ports] == [
        ("127.0.0.1", 8180, 8180)
    ], f"Reference IdP must publish only loopback:8180 by default, got: {ports}"
    aliases = keycloak["networks"]["default"].get("aliases") or []
    assert "keycloak.localhost" in aliases, "containers must resolve the issuer host to Keycloak"
    assert service_env(services["gateway"]).get("OAUTH_PROTOCOL") == "http"
    assert services["grafana"]["depends_on"]["keycloak"]["condition"] == "service_healthy"


def check_dev_geo_overlay() -> None:
    cfg = compose_config([BASE_FILE, GEO_FILE])
    services = cfg["services"]

    for name in ("postgis", "martin"):
        assert name in services, f"Geospatial Capability Overlay must define {name}"
        assert services[name].get("healthcheck"), f"Geospatial Capability Overlay {name} must define a healthcheck"

    postgis = services["postgis"]
    assert postgis["image"] == "ghcr.io/openegiz-io/postgis:dev", (
        f"Dev Profile postgis must use first-party :dev image, got: {postgis['image']}"
    )
    assert postgis.get("build"), "Dev Profile postgis must build from local packaging/postgis"
    pg_ports = postgis.get("ports") or []
    assert any(
        int(p["published"]) == 5433 and int(p["target"]) == 5432 and p.get("host_ip") == "127.0.0.1"
        for p in pg_ports
    ), f"Dev Profile postgis must bind 127.0.0.1:5433->5432, got: {pg_ports}"

    martin = services["martin"]
    assert martin["image"].startswith("ghcr.io/maplibre/martin:"), (
        f"martin must use official ghcr.io/maplibre/martin image, got: {martin['image']}"
    )
    martin_ports = martin.get("ports") or []
    assert any(
        int(p["published"]) == 3001 and int(p["target"]) == 3000 and p.get("host_ip") == "127.0.0.1"
        for p in martin_ports
    ), f"Dev Profile martin must bind 127.0.0.1:3001->3000, got: {martin_ports}"
    martin_env = service_env(martin)
    assert "@postgis:5432/" in martin_env.get("DATABASE_URL", ""), (
        f"martin DATABASE_URL must target postgis:5432, got: {martin_env.get('DATABASE_URL')}"
    )
    assert martin["depends_on"]["postgis"]["condition"] == "service_healthy", (
        "martin must depend on postgis being service_healthy"
    )

    # Core TimescaleDB (ADR-0009) must remain untouched alongside PostGIS.
    ts_ports = services["timescaledb"].get("ports") or []
    assert any(
        int(p["published"]) == 5432 and int(p["target"]) == 5432 and p.get("host_ip") == "127.0.0.1"
        for p in ts_ports
    ), f"Core timescaledb port must remain 127.0.0.1:5432, got: {ts_ports}"


def check_prod_geo_overlay() -> None:
    cfg = compose_config([BASE_FILE, PROD_FILE, GEO_FILE, GEO_PROD_FILE])
    services = cfg["services"]

    for name in (*PROD_INTERNAL_ONLY_SERVICES, "postgis", "martin"):
        ports = services[name].get("ports") or []
        assert not ports, f"Production+Geo {name} must not publish host ports, got: {ports}"


def check_dev_example_hydro() -> None:
    cfg = compose_config([BASE_FILE, GEO_FILE, HYDRO_FILE])
    services = cfg["services"]

    for name in ("hydro-loader", "hydro-portal", "hydro-seed", "hydro-simulator"):
        assert name in services, f"Example Hydro overlay must define {name}"

    # Single-build rule: loader builds hydro-portal image, seed builds hydro-twin image
    assert services["hydro-loader"].get("build"), "hydro-loader must build hydro-portal image"
    assert "build" not in services["hydro-portal"], "hydro-portal must reuse hydro-loader image (single-build rule)"
    assert services["hydro-portal"].get("pull_policy") == "never", "hydro-portal must set pull_policy: never"
    assert services["hydro-seed"].get("build"), "hydro-seed must build hydro-twin image"
    assert "build" not in services["hydro-simulator"], "hydro-simulator must reuse hydro-seed image (single-build rule)"
    assert services["hydro-simulator"].get("pull_policy") == "never", "hydro-simulator must set pull_policy: never"

    portal_ports = services["hydro-portal"].get("ports") or []
    assert any(
        int(p["published"]) == 8088 and int(p["target"]) == 8088 and p.get("host_ip") == "127.0.0.1"
        for p in portal_ports
    ), f"Dev Example Hydro hydro-portal must bind 127.0.0.1:8088->8088, got: {portal_ports}"
    assert services["hydro-portal"].get("healthcheck"), "hydro-portal must define a healthcheck"

    mounts = {v.get("target"): v.get("source", "") for v in (services["grafana"].get("volumes") or []) if isinstance(v, dict)}
    assert "/var/lib/grafana/example-dashboards/example-hydro.json" in mounts, (
        f"Example Hydro must mount example-hydro.json into Grafana, got: {mounts}"
    )


def check_prod_example_hydro() -> None:
    cfg = compose_config([BASE_FILE, PROD_FILE, GEO_FILE, GEO_PROD_FILE, HYDRO_FILE, HYDRO_PROD_FILE])
    services = cfg["services"]

    for name in (
        *PROD_INTERNAL_ONLY_SERVICES,
        "postgis",
        "martin",
        "hydro-loader",
        "hydro-portal",
        "hydro-seed",
        "hydro-simulator",
    ):
        ports = services[name].get("ports") or []
        assert not ports, f"Production+Hydro {name} must not publish host ports, got: {ports}"

    sim_env = service_env(services["hydro-simulator"])
    assert sim_env.get("MQTT_USERNAME") == "openegiz", "hydro-simulator must receive MQTT_USERNAME in prod"
    assert sim_env.get("MQTT_PASSWORD") == "test-mqtt-password", "hydro-simulator must receive MQTT_PASSWORD in prod"
    portal_env = service_env(services["hydro-portal"])
    assert portal_env.get("GRAFANA_PUBLIC_URL", "").startswith("https://"), (
        f"Production hydro-portal GRAFANA_PUBLIC_URL must use https://, got: {portal_env.get('GRAFANA_PUBLIC_URL')}"
    )


def check_release_images() -> None:
    for overlays in ([], [PROD_FILE, MQTTS_FILE, MINE_FILE]):
        services = compose_config(
            [BASE_FILE, RELEASE_FILE, *overlays],
            {"OPENEGIZ_RELEASE": "2.0.0-rc.1", "MQTTS_ENABLED": "true"},
        )["services"]
        for name in ("extended-api", "grafana-plugins"):
            assert services[name]["image"] == f"ghcr.io/openegiz-io/{name}:2.0.0-rc.1"
            assert "build" not in services[name], f"{name} must be pulled or loaded as a release image"
        assert "postgis" not in services, "Core release overlay must not inject postgis without geo overlay"

    for overlays in ([GEO_FILE, GEO_RELEASE_FILE], [PROD_FILE, GEO_FILE, GEO_PROD_FILE, GEO_RELEASE_FILE]):
        services = compose_config(
            [BASE_FILE, RELEASE_FILE, *overlays],
            {"OPENEGIZ_RELEASE": "2.0.0-rc.1"},
        )["services"]
        assert services["postgis"]["image"] == "ghcr.io/openegiz-io/postgis:2.0.0-rc.1"
        assert "build" not in services["postgis"], "postgis must be pulled or loaded as a release image"


def check_ditto_nginx_follows_the_gateway() -> None:
    """Switching the Auth Mode recreates the gateway but not nginx."""
    with open(os.path.join(COMPOSE_DIR, "ditto", "nginx.conf"), encoding="utf-8") as conf:
        directives = [line.strip() for line in conf if not line.strip().startswith("#")]
    assert any(line.startswith("resolver 127.0.0.11 ") for line in directives), "nginx needs Docker's DNS"
    servers = [line for line in directives if line.startswith("server gateway:")]
    assert servers == ["server gateway:8080 resolve;"], f"gateway must be re-resolved: {servers}"
    assert any(line.startswith("zone ditto-gateway ") for line in directives), "`resolve` needs a shared zone"


def main() -> int:
    checks = [
        ("dev profile", check_dev_profile),
        ("production profile", check_prod_profile),
        ("production + mqtts overlay", check_prod_mqtts_overlay),
        ("production + example-mine overlay", check_prod_with_example_mine),
        ("production + opcua gateway overlay", check_prod_with_opcua_gateway),
        ("dev + geospatial capability overlay", check_dev_geo_overlay),
        ("production + geospatial capability overlay", check_prod_geo_overlay),
        ("dev + example-hydro overlay", check_dev_example_hydro),
        ("production + example-hydro overlay", check_prod_example_hydro),
        ("per-user OIDC + external issuer", check_oidc_external_issuer),
        ("per-user OIDC + Reference IdP", check_oidc_reference_idp),
        ("release images (dev and production)", check_release_images),
        ("ditto nginx follows a recreated gateway", check_ditto_nginx_follows_the_gateway),
    ]
    failed = 0
    for label, fn in checks:
        try:
            fn()
            print(f"ok   compose profile check: {label}")
        except AssertionError as exc:
            print(f"FAIL compose profile check: {label}: {exc}", file=sys.stderr)
            failed += 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
