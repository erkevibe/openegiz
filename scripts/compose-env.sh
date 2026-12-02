#!/usr/bin/env bash
#
# Create deploy/compose/.env with fresh random credentials on first run.
# Existing credentials are never overwritten: the services keep their state in
# Docker volumes, and regenerating passwords under them would lock you out.
# If an older .env is missing newer keys (e.g. Production Profile / MQTT auth
# variables), only the missing keys are appended.
#
set -euo pipefail

ENV_FILE="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/deploy/compose/.env}"

# `head` closing the pipe early makes `tr` die of SIGPIPE, which pipefail
# would turn into a fatal error, hence the `|| true`.
rand() {
  local s
  s="$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c "${1:-24}")" || true
  [ "${#s}" -eq "${1:-24}" ] || { echo "failed to generate a random value" >&2; exit 1; }
  printf '%s' "$s"
}
b64() { printf '%s' "$1" | base64 | tr -d '\n'; }

PROD_DEFAULTS=(
  "OPENEGIZ_DOMAIN=localhost"
  "OPENEGIZ_PROD_BIND=0.0.0.0"
  "CADDY_TLS=internal"
  "HTTP_PORT=80"
  "HTTPS_PORT=443"
  "MQTTS_ENABLED=false"
  "MQTTS_PORT=8883"
  "MQTT_USERNAME=openegiz"
)

append_if_missing() {
  local key="$1" value="$2"
  if ! grep -qE "^${key}=" "$ENV_FILE"; then
    # A hand-edited file may lack a final newline: never glue the new key
    # onto the last value.
    if [ -s "$ENV_FILE" ] && [ "$(tail -c 1 "$ENV_FILE" | od -An -c | tr -d ' ')" != '\n' ]; then
      printf '\n' >>"$ENV_FILE"
    fi
    printf '%s=%s\n' "$key" "$value" >>"$ENV_FILE"
    return 0
  fi
  return 1
}

env_value() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1; }

# Per-User OIDC Auth Mode (ADR-0010), off by default. The issuer is derived from
# KEYCLOAK_PORT, and the endpoint URLs from the issuer, as they stand in the file
# when a key is first written; later edits do not rewrite the derived keys.
# Sets oidc_added=1 if it appended anything.
append_oidc_defaults() {
  oidc_added=0
  local entry issuer
  if ! grep -qE '^OIDC_ENABLED=' "$ENV_FILE"; then
    cat >>"$ENV_FILE" <<'ENV'

# --- Per-User OIDC Auth Mode (ADR-0010, needs make up-prod) ----------------
# OIDC_BUNDLED_IDP=true starts the Reference IdP (Keycloak, plain HTTP on
# KEYCLOAK_BIND): localhost and CI only. For an external issuer set it to false
# and set OIDC_ISSUER (https), OIDC_AUTH_URL, OIDC_TOKEN_URL, OIDC_API_URL,
# OIDC_CLIENT_ID, OIDC_CLIENT_SECRET and OIDC_AUDIENCE to your provider's values.
# OIDC_DITTO_PROTOCOL only applies to the Reference IdP; Ditto always uses https
# for an external issuer, which therefore must be served over https.
# With the Reference IdP, change KEYCLOAK_PORT and the port in the OIDC_*
# URLs together. Its realm, client secret and users are imported once.
ENV
  fi
  for entry in \
    "OIDC_ENABLED=false" \
    "OIDC_BUNDLED_IDP=true" \
    "KEYCLOAK_PORT=8180" \
    "KEYCLOAK_BIND=127.0.0.1"; do
    append_if_missing "${entry%%=*}" "${entry#*=}" && oidc_added=1 || true
  done
  append_if_missing OIDC_ISSUER "http://keycloak.localhost:$(env_value KEYCLOAK_PORT)/realms/openegiz" && oidc_added=1 || true
  issuer="$(env_value OIDC_ISSUER)"
  issuer="${issuer%/}"
  for entry in \
    "OIDC_CLIENT_ID=openegiz-grafana" \
    "OIDC_CLIENT_SECRET=$(rand 32)" \
    "OIDC_AUTH_URL=$issuer/protocol/openid-connect/auth" \
    "OIDC_TOKEN_URL=$issuer/protocol/openid-connect/token" \
    "OIDC_API_URL=$issuer/protocol/openid-connect/userinfo" \
    'OIDC_SCOPES="openid profile email groups"' \
    "OIDC_AUDIENCE=openegiz-grafana" \
    "OIDC_DITTO_PROTOCOL=http" \
    "KEYCLOAK_ADMIN_PASSWORD=$(rand)" \
    "OIDC_ADMIN_USER_PASSWORD=$(rand)" \
    "OIDC_ALICE_PASSWORD=$(rand)" \
    "OIDC_BOB_PASSWORD=$(rand)"; do
    append_if_missing "${entry%%=*}" "${entry#*=}" && oidc_added=1 || true
  done
}

if [ -f "$ENV_FILE" ]; then
  umask 077
  # umask only affects new files: keep an older, more permissive .env private
  # before appending generated secrets to it.
  chmod 600 "$ENV_FILE"
  added=0
  for entry in "${PROD_DEFAULTS[@]}"; do
    key="${entry%%=*}"
    val="${entry#*=}"
    append_if_missing "$key" "$val" && added=1 || true
  done
  append_if_missing MQTT_PASSWORD "$(rand)" && added=1 || true
  # v2.1 Telemetry storage (ADR-0009): TimescaleDB replaces InfluxDB 2.
  append_if_missing TIMESCALEDB_PORT 5432 && added=1 || true
  append_if_missing TIMESCALEDB_PASSWORD "$(rand 32)" && added=1 || true
  append_if_missing TELEMETRY_WRITER_PASSWORD "$(rand)" && added=1 || true
  append_if_missing TELEMETRY_READER_PASSWORD "$(rand)" && added=1 || true
  # Geospatial Capability Overlay (ADR-0011): PostGIS + Martin MVT tile server.
  append_if_missing POSTGIS_PORT 5433 && added=1 || true
  append_if_missing POSTGIS_PASSWORD "$(rand 32)" && added=1 || true
  append_if_missing MARTIN_PORT 3001 && added=1 || true
  append_oidc_defaults
  if [ "$added" -eq 1 ] || [ "$oidc_added" -eq 1 ]; then
    echo "Updated $ENV_FILE with missing settings (Production Profile, Telemetry storage)."
  fi
  exit 0
fi

ditto_password="$(rand)"
devops_password="$(rand)"

umask 077
cat >"$ENV_FILE" <<ENV
# Generated by scripts/compose-env.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ).
# Never commit this file. Delete it only together with the volumes
# (make clean), otherwise the services keep the old passwords.

# --- Dev Profile network ---------------------------------------------------
# 127.0.0.1 keeps the Dev Profile private to this machine (MQTT and the
# Extended API have no authentication in Dev). Set 0.0.0.0 to expose Dev on
# your LAN, or use the Production Profile (make up-prod) for TLS and auth.
OPENEGIZ_BIND=127.0.0.1
OPENEGIZ_PUBLIC_HOST=localhost
GRAFANA_PORT=3000
DITTO_PORT=8080
EXTENDED_API_PORT=8085
UNITY_PORT=8090
TIMESCALEDB_PORT=5432
POSTGIS_PORT=5433
MARTIN_PORT=3001
MQTT_PORT=1883

# --- credentials (grafana admin, ditto ditto/devops, timescaledb, postgis, mqtt) ----
GRAFANA_ADMIN_PASSWORD=$(rand)
DITTO_PASSWORD=${ditto_password}
DITTO_DEVOPS_PASSWORD=${devops_password}
DITTO_BASIC_AUTH=$(b64 "ditto:${ditto_password}")
DITTO_DEVOPS_BASIC_AUTH=$(b64 "devops:${devops_password}")
TIMESCALEDB_PASSWORD=$(rand 32)
TELEMETRY_WRITER_PASSWORD=$(rand)
TELEMETRY_READER_PASSWORD=$(rand)
POSTGIS_PASSWORD=$(rand 32)

# --- Production Profile (make up-prod) -------------------------------------
# OPENEGIZ_DOMAIN: hostname served by Caddy (localhost or a public/private DNS
# name). CADDY_TLS: 'internal' for Caddy's local CA (localhost/private hosts),
# or an email address (e.g. ops@example.com) for automatic Let's Encrypt ACME.
# For optional MQTTS on port 8883, place ca.crt, server.crt, and server.key in
# deploy/compose/mosquitto/certs/ (or set MQTTS_CERTS_DIR) and set MQTTS_ENABLED=true.
ENV

for entry in "${PROD_DEFAULTS[@]}"; do
  printf '%s\n' "$entry" >>"$ENV_FILE"
done
printf 'MQTT_PASSWORD=%s\n' "$(rand)" >>"$ENV_FILE"
append_oidc_defaults

echo "Created $ENV_FILE with new random credentials."
