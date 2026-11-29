#!/usr/bin/env bash
# Automated end-to-end verification of the simulated OPC UA -> Telegraf gateway
# -> plain-JSON MQTT -> Eclipse Ditto -> TimescaleDB pipeline.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/compose-lib.sh
. "$ROOT/scripts/compose-lib.sh"

compose_resolve_profile "${1:-}"

set -a
# shellcheck disable=SC1091
. "$ROOT/deploy/compose/.env"
set +a

compose_build_args
compose_prod_base_url

CURL_TLS_ARGS=()
CA_CERT=""
if [ "$PROFILE" = "prod" ]; then
  DITTO="${BASE_URL}/ditto"
  CURL_TLS_ARGS+=(--resolve "${DOMAIN}:${HTTPS_PORT}:127.0.0.1")
  if [ "${CADDY_TLS:-internal}" = "internal" ]; then
    CA_CERT="$(mktemp)"
    trap 'rm -f "$CA_CERT"' EXIT
    compose_extract_caddy_ca "$CA_CERT" 20
    CURL_TLS_ARGS+=(--cacert "$CA_CERT")
  fi
else
  DITTO="http://127.0.0.1:${DITTO_PORT}"
fi

THING="org.openegiz.opcua:pump-01"
START_TS="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

echo "Checking OPC UA Twin state in Ditto ($THING)..."
ditto_ok=0
for _ in $(seq 1 30); do
  if curl ${CURL_TLS_ARGS[@]+"${CURL_TLS_ARGS[@]}"} -sf --max-time 10 \
      -u "ditto:${DITTO_PASSWORD}" "${DITTO}/api/2/things/${THING}/features" \
      | python3 -c '
import json, sys
f = json.load(sys.stdin)
t = f.get("temperature_c", {}).get("properties", {}).get("value", 0)
p = f.get("pressure_bar", {}).get("properties", {}).get("value", 0)
fl = f.get("flow_m3h", {}).get("properties", {}).get("value", 0)
sys.exit(0 if (t > 10 and p > 1 and fl > 50) else 1)
' 2>/dev/null; then
    ditto_ok=1
    break
  fi
  sleep 2
done

if [ "$ditto_ok" != 1 ]; then
  echo "FAIL: OPC UA readings did not update Ditto Twin $THING within 60 s" >&2
  exit 1
fi
echo "ok    OPC UA -> Telegraf -> MQTT -> Ditto updated $THING"

echo "Checking fresh OPC UA Telemetry records in TimescaleDB (since $START_TS)..."
for feature in temperature_c pressure_bar flow_m3h; do
  sql="SELECT count(*) FROM telemetry WHERE thing_id = '$THING' AND feature = '$feature' AND time >= '$START_TS'"
  feature_ok=0
  for _ in $(seq 1 30); do
    # shellcheck disable=SC2016 # the password is expanded inside the container
    if "${COMPOSE[@]}" exec -T timescaledb \
        sh -c 'PGPASSWORD="$TELEMETRY_READER_PASSWORD" exec psql -h 127.0.0.1 -U openegiz_reader -d openegiz "$@"' psql \
        -X -A -t -c "$sql" </dev/null 2>/dev/null \
        | grep -qE '^[1-9][0-9]*$'; then
      feature_ok=1
      break
    fi
    sleep 2
  done
  if [ "$feature_ok" != 1 ]; then
    echo "FAIL: OPC UA feature $feature did not reach the telemetry table within 60 s" >&2
    exit 1
  fi
  echo "ok    TimescaleDB stored feature $feature for $THING"
done

echo "OPC UA gateway verification passed."
