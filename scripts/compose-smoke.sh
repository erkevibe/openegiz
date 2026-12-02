#!/usr/bin/env bash
#
# End-to-end check of a running compose stack (Dev or Production Profile).
# Exercises the full loop the platform exists for:
#   MQTT (Ditto protocol and plain JSON) -> Ditto twin -> Twin Event ->
#   Telegraf -> normalized TimescaleDB `telemetry` table -> Grafana datasource
# plus Grafana provisioning, the Extended API, the 3D Scene server, and
# Reference Examples. In Production Profile (--prod or deploy/compose/.prod),
# also verifies Caddy HTTPS/TLS routing (Grafana, Ditto HTTP/WS, 3D Scene),
# HTTP->HTTPS redirect, MQTT authentication (anonymous rejection + auth success),
# and closed host ports for storage and backend services.
# In Per-User OIDC Auth Mode (OIDC_ENABLED=true, ADR-0010), the shared plugin
# proxy checks are replaced by the per-user checks in compose-smoke-oidc.sh.
# Pass --restart in CI to stop and start the active profile and verify durability.
# Test Twins and the Twin Type fixture are deleted at the end.
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/compose-lib.sh
. "$ROOT/scripts/compose-lib.sh"
# shellcheck source=scripts/smoke-lib.sh
. "$ROOT/scripts/smoke-lib.sh"

compose_resolve_profile "${1:-}"

compose_load_env "$ROOT/deploy/compose/.env"

compose_build_args
compose_prod_base_url
PROJECT="${COMPOSE_PROJECT_NAME:-openegiz}"
OIDC=""
if [ "$PROFILE" = "prod" ] && [ "${OIDC_ENABLED:-false}" = "true" ]; then
  OIDC=yes
fi

HOST=127.0.0.1

CURL_TLS_ARGS=()
CA_CERT=""
MQTT_CLI_AUTH=()

if [ "$PROFILE" = "prod" ]; then
  DITTO="${BASE_URL}/ditto"
  GRAFANA="${BASE_URL}"
  UNITY_URL="${BASE_URL}/build/README.md"
  CURL_TLS_ARGS+=(--resolve "${DOMAIN}:${HTTPS_PORT}:127.0.0.1")
  MQTT_CLI_AUTH=(-u "$MQTT_USERNAME" -P "$MQTT_PASSWORD")
else
  DITTO="http://$HOST:$DITTO_PORT"
  GRAFANA="http://$HOST:$GRAFANA_PORT"
  UNITY_URL="http://$HOST:$UNITY_PORT/build/README.md"
fi

THING="org.openegiz:smoke-test-$(python3 -c 'import uuid; print(uuid.uuid4().hex)')"
OVEN_CLEANUP=()
HYDRO_CLEANUP=()
FAILED=0

pass() { printf '  \033[32mok\033[0m    %s\n' "$1"; }
fail() { printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAILED=1; }
check() { local name="$1"; shift; if "$@" >/dev/null 2>&1; then pass "$name"; else fail "$name"; fi; }

curl_get() { curl ${CURL_TLS_ARGS[@]+"${CURL_TLS_ARGS[@]}"} -sf "$@"; }
curl_grep() { local pat="$1"; shift; curl_get "$@" | grep -q "$pat"; }
curl_200() { [[ "$(curl_get -o /dev/null -w '%{http_code}' "$@")" == 200 ]]; }
mqtt_client() {
  local client="$1"; shift
  "${COMPOSE[@]}" exec -T mosquitto "$client" -h localhost ${MQTT_CLI_AUTH[@]+"${MQTT_CLI_AUTH[@]}"} "$@" </dev/null
}

# For reads from Ditto: right after start, while its JVMs warm up and the
# Example Mine simulator starts, Ditto answers 503 "Please retry" for a few
# seconds at a time. Retry for up to a minute before calling it a failure.
check_ditto() {
  local name="$1"; shift
  for _ in $(seq 1 20); do
    if "$@" >/dev/null 2>&1; then pass "$name"; return; fi
    sleep 3
  done
  fail "$name"
}

# The smoke-lib.sh Telemetry checks query TimescaleDB as the read-only role
# Grafana uses, over TCP inside the container. The password is taken from the
# container's own environment, so it never appears in command arguments.
telemetry_psql() {
  # shellcheck disable=SC2016 # expanded inside the container
  "${COMPOSE[@]}" exec -T timescaledb \
    sh -c 'PGPASSWORD="$TELEMETRY_READER_PASSWORD" exec psql -h 127.0.0.1 -U openegiz_reader -d openegiz "$@"' psql "$@" </dev/null
}

run_oven_generator() {
  local py=""
  local extra_args=()
  if [ "$PROFILE" = "prod" ]; then
    extra_args+=(--mqtt-username "$MQTT_USERNAME" --mqtt-password "$MQTT_PASSWORD")
  fi
  if python3 -c "import paho.mqtt.client as m; assert hasattr(m, 'CallbackAPIVersion')" >/dev/null 2>&1; then
    py="python3"
  elif [ -x "$ROOT/examples/.venv/bin/python" ] && \
       "$ROOT/examples/.venv/bin/python" -c "import paho.mqtt.client as m; assert hasattr(m, 'CallbackAPIVersion')" >/dev/null 2>&1; then
    py="$ROOT/examples/.venv/bin/python"
  elif docker image inspect openegiz/example-mine:local >/dev/null 2>&1; then
    docker run --rm --network "${PROJECT}_default" -v "$ROOT/examples/oven:/oven:ro" \
      openegiz/example-mine:local python /oven/data_generator.py --mqtt-host mosquitto --mqtt-port 1883 ${extra_args[@]+"${extra_args[@]}"} --steps 1 >/dev/null 2>&1
    return $?
  else
    python3 -m venv "$ROOT/examples/.venv" >/dev/null 2>&1 && \
      "$ROOT/examples/.venv/bin/pip" install --quiet --disable-pip-version-check -r "$ROOT/examples/requirements.txt" >/dev/null 2>&1 || return 1
    py="$ROOT/examples/.venv/bin/python"
  fi
  "$py" "$ROOT/examples/oven/data_generator.py" --mqtt-host "$HOST" --mqtt-port "$MQTT_PORT" ${extra_args[@]+"${extra_args[@]}"} --steps 1 >/dev/null 2>&1
}

container_has_host_ports() {
  local svc="$1" cid
  cid="$("${COMPOSE[@]}" ps -q "$svc")"
  [ -n "$cid" ] || return 0
  python3 -c '
import json, subprocess, sys
out = subprocess.check_output(["docker", "inspect", "--format", "{{json .NetworkSettings.Ports}}", sys.argv[1]], text=True)
ports = json.loads(out) or {}
bound = [k for k, v in ports.items() if v]
sys.exit(0 if bound else 1)
' "$cid"
}

tcp_port_open() {
  python3 -c '
import socket, sys
s = socket.socket()
s.settimeout(1.0)
try:
    s.connect(("127.0.0.1", int(sys.argv[1])))
except OSError:
    sys.exit(1)
finally:
    s.close()
' "$1"
}

check_http_redirect() {
  local hdrs
  hdrs="$(curl -sS -I --max-time 5 -H "Host: $DOMAIN" "http://127.0.0.1:$HTTP_PORT/" 2>/dev/null || true)"
  printf '%s' "$hdrs" | grep -qiE '^HTTP/[0-9.]+ 30[18]' && printf '%s' "$hdrs" | grep -qiE '^location: https://'
}

check_ditto_ws() {
  local first_line
  first_line="$(curl ${CURL_TLS_ARGS[@]+"${CURL_TLS_ARGS[@]}"} --http1.1 -sS -i --max-time 2 \
    -u "ditto:$DITTO_PASSWORD" \
    -H "Connection: Upgrade" \
    -H "Upgrade: websocket" \
    -H "Sec-WebSocket-Version: 13" \
    -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" \
    "$DITTO/ws/2" 2>/dev/null | head -n 1 || true)"
  printf '%s' "$first_line" | grep -q "101"
}

cleanup() {
  curl ${CURL_TLS_ARGS[@]+"${CURL_TLS_ARGS[@]}"} -s -o /dev/null -u "ditto:$DITTO_PASSWORD" -X DELETE "$DITTO/api/2/things/$THING" || true
  for oven_id in ${OVEN_CLEANUP[@]+"${OVEN_CLEANUP[@]}"}; do
    curl ${CURL_TLS_ARGS[@]+"${CURL_TLS_ARGS[@]}"} -s -o /dev/null -u "ditto:$DITTO_PASSWORD" -X DELETE "$DITTO/api/2/things/$oven_id" || true
  done
  for hydro_id in ${HYDRO_CLEANUP[@]+"${HYDRO_CLEANUP[@]}"}; do
    curl ${CURL_TLS_ARGS[@]+"${CURL_TLS_ARGS[@]}"} -s -o /dev/null -u "ditto:$DITTO_PASSWORD" -X DELETE "$DITTO/api/2/things/$hydro_id" || true
    "${COMPOSE[@]}" -f "$ROOT/deploy/compose/docker-compose.geo.yml" exec -T postgis \
      sh -c 'psql -U "${POSTGRES_USER:-openegiz_geo}" -d "${POSTGRES_DB:-openegiz_geo}" -XAtc "UPDATE candidate_sites SET thing_id = NULL WHERE thing_id = '\''$1'\''"' _ "$hydro_id" >/dev/null 2>&1 || true
  done
  [ -n "$CA_CERT" ] && rm -f "$CA_CERT" || true
  [ -n "${OIDC_TMP:-}" ] && rm -rf "$OIDC_TMP" || true
}
trap cleanup EXIT

if [ "$PROFILE" = "prod" ] && [ "${CADDY_TLS:-internal}" = "internal" ]; then
  CA_CERT="$(mktemp)"
  if compose_extract_caddy_ca "$CA_CERT" 20; then
    CURL_TLS_ARGS+=(--cacert "$CA_CERT")
  else
    fail "could not extract Caddy local root CA"
  fi
fi

echo "Profile: $PROFILE${OIDC:+ (Per-User OIDC Auth Mode)}"
echo "Containers"
init_exit=$("${COMPOSE[@]}" ps -a --format '{{.Service}} {{.ExitCode}}' | awk '$1=="init"{print $2}')
if [ "$init_exit" = "0" ]; then pass "init job finished (policy + connections)"; else fail "init job exit code: ${init_exit:-not run}"; fi
# The Plugin Bundle init container must have copied both plugins and exited.
plugins_exit=$("${COMPOSE[@]}" ps -a --format '{{.Service}} {{.ExitCode}}' | awk '$1=="grafana-plugins"{print $2}')
if [ "$plugins_exit" = "0" ]; then pass "plugin bundle image installed the plugins"; else fail "grafana-plugins init exit code: ${plugins_exit:-not run}"; fi
unhealthy=$("${COMPOSE[@]}" ps --format '{{.Service}} {{.Health}}' | awk '$2!="" && $2!="healthy"{print $1}')
if [ -z "$unhealthy" ]; then pass "all health-checked services healthy"; else fail "not healthy: $(echo "$unhealthy")"; fi

if [ "$PROFILE" = "prod" ]; then
  echo "Production TLS & Network Isolation"
  check "HTTP ($HTTP_PORT) redirects to HTTPS" check_http_redirect
  check_ditto "Ditto WebSocket (/ditto/ws/2) upgrades over HTTPS" check_ditto_ws
  for svc in mongodb timescaledb extended-api grafana ditto-nginx unity; do
    if container_has_host_ports "$svc"; then
      fail "$svc has published host ports in Production Profile"
    else
      pass "$svc publishes no host ports"
    fi
  done
  for pair in "mongodb:27017" "timescaledb:$TIMESCALEDB_PORT" "extended-api:$EXTENDED_API_PORT"; do
    svc="${pair%%:*}"
    port="${pair#*:}"
    if tcp_port_open "$port"; then
      fail "$svc host port $port is unexpectedly accepting connections"
    else
      pass "$svc host port $port is closed"
    fi
  done

  echo "Production MQTT Auth"
  anon_pub_out="$("${COMPOSE[@]}" exec -T mosquitto mosquitto_pub -h localhost -t telemetry/anon-smoke -m '{}' 2>&1)" && anon_pub_rc=0 || anon_pub_rc=$?
  if [ "$anon_pub_rc" -ne 0 ] && printf '%s' "$anon_pub_out" | grep -qi 'not authori'; then
    pass "anonymous MQTT publish rejected (not authorised)"
  else
    fail "anonymous MQTT publish was not rejected by auth (rc=$anon_pub_rc: $anon_pub_out)"
  fi
  # Subscribe to retained $SYS/broker/version so an erroneously allowed anonymous
  # client would receive a message immediately rather than timing out.
  anon_sub_out="$("${COMPOSE[@]}" exec -T mosquitto mosquitto_sub -h localhost -t '$SYS/broker/version' -C 1 -W 5 2>&1)" && anon_sub_rc=0 || anon_sub_rc=$?
  if [ "$anon_sub_rc" -ne 0 ] && printf '%s' "$anon_sub_out" | grep -qi 'not authori'; then
    pass "anonymous MQTT subscribe rejected (not authorised)"
  else
    fail "anonymous MQTT subscribe was not rejected by auth (rc=$anon_sub_rc: $anon_sub_out)"
  fi
fi

echo "Ditto"
check_ditto "status/health is UP" curl_grep '"UP"' -u "devops:$DITTO_DEVOPS_PASSWORD" "$DITTO/status/health"
check_ditto "default policy exists" curl_get -u "ditto:$DITTO_PASSWORD" "$DITTO/api/2/policies/default:basic_policy"
for c in mosquitto-source-connection mosquitto-plain-json-source-connection mosquitto-target-connection; do
  check_ditto "connection $c open" curl_grep '"open"' -u "devops:$DITTO_DEVOPS_PASSWORD" "$DITTO/api/2/connections/$c/status"
done
check_ditto "create test twin" curl_get -u "ditto:$DITTO_PASSWORD" -X PUT -H 'Content-Type: application/json' \
  -d '{"policyId":"default:basic_policy","features":{"smoke":{"properties":{"value":0}}}}' "$DITTO/api/2/things/$THING"

# Each Ditto JVM needs about 300 MiB besides its heap (metaspace, JIT code, GC
# structures, threads), more as it runs; the compose file gives it 512. With
# less room the kernel kills the JVM once the heap has grown under load,
# 5-60 minutes into a run (docker reports exit 137 and OOMKilled=false). The heap size comes from the JVM itself, so
# this also catches a JVM that cannot see its container limit and sizes the
# heap from the host's memory (JDK 17.0.8 on kernels without the cgroup v1
# memory controller, such as the 6.12 kernel of recent Docker Desktop).
echo "Ditto memory"
for svc in policies things things-search connectivity gateway; do
  heap="" limit=""
  for _ in 1 2 3; do
    heap=$("${COMPOSE[@]}" exec -T "$svc" curl -s -m 5 localhost:9095/ 2>/dev/null \
      | awk '/^jvm_memory_max_bytes\{region="heap"/ {printf "%d", $2 / 1048576}') || true
    [ -n "$heap" ] && break
    sleep 3
  done
  limit=$("${COMPOSE[@]}" exec -T "$svc" sh -c 'cat /sys/fs/cgroup/memory.max 2>/dev/null || cat /sys/fs/cgroup/memory/memory.limit_in_bytes' 2>/dev/null \
    | awk '/^[0-9]+$/ {printf "%d", $1 / 1048576}') || true
  if [ -z "$heap" ] || [ -z "$limit" ]; then
    fail "$svc: could not read max heap (${heap:-?} MiB) or container limit (${limit:-?} MiB)"
  elif [ $((limit - heap)) -ge 512 ]; then
    pass "$svc: max heap ${heap} MiB leaves $((limit - heap)) MiB of its ${limit} MiB limit"
  else
    fail "$svc: max heap ${heap} MiB leaves $((limit - heap)) MiB of its ${limit} MiB limit (need 512)"
  fi
done

echo "Telemetry loop"
value=$((RANDOM % 1000 + 1))
check_smoke_twin_events "$THING" "$value"

echo "Plain-JSON Telemetry loop"
plain_temp="$((RANDOM % 50 + 20)).5"
check_plain_json_telemetry "$THING" "$value" "$plain_temp"
mode="mode-$((RANDOM % 1000))"
check "plain-JSON string feature published" publish_string_telemetry "$THING" "$mode"

echo "Normalized Telemetry (TimescaleDB)"
check_normalized_telemetry "$THING" "$value" "$plain_temp" "$mode"

echo "Grafana"
check "API healthy" curl_get "$GRAFANA/api/health"
check "OpenEgiz app plugin enabled" curl_grep '"enabled":true' -u "admin:$GRAFANA_ADMIN_PASSWORD" "$GRAFANA/api/plugins/openegiz-app/settings"
check "glTF panel plugin loaded" curl_200 -u "admin:$GRAFANA_ADMIN_PASSWORD" "$GRAFANA/api/plugins/openegiz-gltf-panel/settings"
check "Unity panel plugin loaded" curl_get -u "admin:$GRAFANA_ADMIN_PASSWORD" "$GRAFANA/api/plugins/ertis-unity-panel/settings"
check "Telemetry datasource healthy" curl_grep '"OK"' -u "admin:$GRAFANA_ADMIN_PASSWORD" "$GRAFANA/api/datasources/uid/openegiz-telemetry/health"
# The OpenEgiz app reaches Ditto and the Extended API only through Grafana,
# from inside the Grafana container: with the shared credential on its plugin
# proxy routes, or in Per-User OIDC Auth Mode as the signed-in user.
PROXY="$GRAFANA/api/plugin-proxy/openegiz-app"
if [ -z "$OIDC" ]; then
  check_ditto "OpenEgiz app reaches Ditto (plugin proxy)" curl_get -u "admin:$GRAFANA_ADMIN_PASSWORD" "$PROXY/ditto/api/2/search/things?option=size(1)"
  # The real Extended API resources, exactly the routes the app's Twins, Types
  # and Policies pages call. A bare root check would pass even with the API
  # half-broken (express answers 404 on /).
  check_ditto "extended API twins via plugin proxy" curl_get -u "admin:$GRAFANA_ADMIN_PASSWORD" "$PROXY/extended/api/twins"
  check_ditto "extended API types via plugin proxy" curl_get -u "admin:$GRAFANA_ADMIN_PASSWORD" "$PROXY/extended/api/types"
  check_ditto "extended API policies via plugin proxy" curl_get -u "admin:$GRAFANA_ADMIN_PASSWORD" "$PROXY/extended/api/policies"
  check "create, read, update, and delete a Twin Type via Grafana's plugin proxy" manage_twin_type "$THING-type"
fi
if point_before="$(grafana_telemetry_point "$THING" smoke "$value" 2>/dev/null)"; then
  pass "Grafana's openegiz-telemetry datasource returns the MQTT Telemetry point"
else
  fail "Grafana did not return the expected MQTT Telemetry point"
fi
check_grafana_typed_telemetry "$THING" "$mode"

if [ -n "$OIDC" ]; then
  # shellcheck source=scripts/compose-smoke-oidc.sh
  . "$ROOT/scripts/compose-smoke-oidc.sh"
  run_oidc_checks
fi

if [ "${1:-}" = "--restart" ] && [ "$FAILED" = 0 ]; then
  echo "Compose restart persistence"
  up_target=up
  [ "$PROFILE" != "prod" ] || up_target=up-prod
  # Startup prints the generated login credentials, so keep its output private.
  if ! make -C "$ROOT" down >/dev/null 2>&1 || ! make -C "$ROOT" "$up_target" >/dev/null 2>&1; then
    fail "could not restart the Compose $PROFILE profile"
    exit 1
  fi
  # This smoke Twin is independent of Example Mine setup. No write or MQTT
  # publish to it occurs after restart, so the old state and point must survive.
  if [ "$(ditto_http --retry 3 --retry-delay 1 "$DITTO/api/2/things/$THING/features/smoke/properties/value" || true)" = "$value" ]; then
    pass "Twin state persisted across Compose restart"
  else
    fail "Twin state was lost across Compose restart"
  fi
  if point_after="$(grafana_telemetry_point "$THING" smoke "$value" 2>/dev/null)" && [ "$point_after" = "$point_before" ]; then
    pass "The pre-restart Telemetry point persisted at the same timestamp"
  else
    fail "The pre-restart Telemetry point was lost across Compose restart"
  fi
fi

echo "Extended API and 3D Scene"
if [ "$PROFILE" = "dev" ]; then
  check_ditto "extended API twins (direct port)" curl_get "http://$HOST:$EXTENDED_API_PORT/api/twins"
fi
check "3D Scene server serves build/" curl_get -o /dev/null "$UNITY_URL"

echo "Example Oven"
for oven_id in org.openegiz:oven-01 org.openegiz:oven-02; do
  if ! curl_get -u "ditto:$DITTO_PASSWORD" "$DITTO/api/2/things/$oven_id" >/dev/null 2>&1; then
    OVEN_CLEANUP+=("$oven_id")
  fi
done
check "create oven twins from examples/oven/twins.json" env \
  DITTO_URL="$DITTO" DITTO_PASSWORD="$DITTO_PASSWORD" DITTO_CA_CERT="$CA_CERT" TWINS_FILE="$ROOT/examples/oven/twins.json" \
  python3 "$ROOT/examples/mine/setup_twins.py"

oven_start=$(date -u +%Y-%m-%dT%H:%M:%SZ)
if run_oven_generator; then
  pass "oven generator published telemetry round"
else
  fail "oven generator failed to publish telemetry"
fi

wait_telemetry "SELECT count(*), max(unit) FROM telemetry WHERE thing_id = 'org.openegiz:oven-01' AND feature = 'voltage_v' AND time >= '$oven_start'" \
  '^[1-9][0-9]*\|V$' \
  "oven value-only updates get the unit defined on the Twin (V)" \
  "no fresh Example Oven Telemetry in the telemetry table since $oven_start"

if "${COMPOSE[@]}" ps -a --format '{{.Service}}' 2>/dev/null | grep -qx mine-setup || \
   docker ps -a --format '{{.Names}}' | grep -q "^${PROJECT}-mine-simulator-"; then
  echo "Example Mine"
  for twin in mine-01 excavator-01 truck-01 truck-02 crusher-01; do
    check_ditto "twin org.openegiz.mine:$twin exists" curl_get -u "ditto:$DITTO_PASSWORD" "$DITTO/api/2/things/org.openegiz.mine:$twin"
  done
  wait_telemetry "SELECT count(*), max(unit) FROM telemetry WHERE thing_id = 'org.openegiz.mine:truck-01' AND feature = 'route_position' AND time > now() - interval '2 minutes'" \
    '^[1-9][0-9]*\|km$' \
    "simulator Telemetry reaches the telemetry table" \
    "no Example Mine Telemetry in the telemetry table for the last 2 minutes"
  wait_telemetry "SELECT value_str FROM telemetry_latest WHERE thing_id = 'org.openegiz.mine:truck-01' AND feature = 'state'" \
    '^[a-z_]+$' \
    "truck state (string feature) is in telemetry_latest" \
    "truck state missing from telemetry_latest"
  # Same query the app's Twins page sends.
  mine_search="api/2/search/things?filter=ne(attributes/_isType,true)&fields=thingId&option=size(200)"
  if [ -z "$OIDC" ]; then
    check_ditto "Twins UI lists the Example Mine twins" curl_grep 'org.openegiz.mine:truck-01' -u "admin:$GRAFANA_ADMIN_PASSWORD" "$PROXY/ditto/$mine_search"
  elif [ "${OIDC_BUNDLED_IDP:-true}" = "true" ]; then
    check_ditto "Twins UI lists the Example Mine twins for alice" curl_grep 'org.openegiz.mine:truck-01' -b "$OIDC_TMP/jar-alice" "$IDENTITY/ditto/$mine_search"
  fi
  check "dashboard provisioned" curl_get -u "admin:$GRAFANA_ADMIN_PASSWORD" "$GRAFANA/api/dashboards/uid/openegiz-example-mine"
fi

if [ -f "$ROOT/deploy/compose/.example-hydro" ] || \
   docker ps -a --format '{{.Names}}' | grep -q "^${PROJECT}-hydro-portal-"; then
  echo "Example Hydro"
  HYDRO_PORTAL="http://$HOST:${HYDRO_PORTAL_PORT:-8088}"
  MARTIN_URL="http://$HOST:${MARTIN_PORT:-3001}"

  if [ "$PROFILE" = "prod" ]; then
    HYDRO_COMPOSE_ARGS=(-f "$ROOT/deploy/compose/docker-compose.geo.yml" -f "$ROOT/deploy/compose/docker-compose.geo.prod.yml" -f "$ROOT/deploy/compose/docker-compose.example-hydro.yml" -f "$ROOT/deploy/compose/docker-compose.example-hydro.prod.yml")
    for svc in postgis martin hydro-portal; do
      if "${COMPOSE[@]}" "${HYDRO_COMPOSE_ARGS[@]}" ps -q "$svc" | xargs -r docker inspect --format '{{json .NetworkSettings.Ports}}' | python3 -c 'import json, sys; ports = json.loads(sys.stdin.read() or "{}") or {}; sys.exit(0 if any(ports.values()) else 1)'; then
        fail "$svc has published host ports in Production Profile"
      else
        pass "$svc publishes no host ports"
      fi
    done
  else
    # 1. Martin MVT tile serving from PostGIS
    check "Martin serves river_segments MVT tile (HTTP 200)" curl_200 "$MARTIN_URL/river_segments/4/11/5"
    check "Martin serves candidate_sites MVT tile (HTTP 200)" curl_200 "$MARTIN_URL/candidate_sites/4/11/5"

    # 2. Hydro Portal REST endpoints + same-origin MVT tile proxy
    check "Hydro Portal /health" curl_200 "$HYDRO_PORTAL/health"
    check "Hydro Portal /api/summary" curl_200 "$HYDRO_PORTAL/api/summary"
    check "Hydro Portal /api/sites" curl_200 "$HYDRO_PORTAL/api/sites?limit=10"
    check "Hydro Portal /api/validation" curl_200 "$HYDRO_PORTAL/api/validation"
    check "Hydro Portal /api/swot/reaches" curl_200 "$HYDRO_PORTAL/api/swot/reaches"
    check "Hydro Portal same-origin MVT tile proxy (river_segments)" curl_200 "$HYDRO_PORTAL/api/tiles/river_segments/4/11/5"
    check "Hydro Portal same-origin MVT tile proxy (candidate_sites)" curl_200 "$HYDRO_PORTAL/api/tiles/candidate_sites/4/11/5"

    hydro_sites_json="$(curl_get "$HYDRO_PORTAL/api/sites?limit=50" 2>/dev/null || true)"
    hydro_backbone_id="$(printf '%s' "$hydro_sites_json" | python3 -c 'import json, sys; d = json.loads(sys.stdin.read() or "{}"); sites = d.get("sites", []); print(sites[0]["backbone_id"] if sites else "")' 2>/dev/null || true)"
    if [ -n "$hydro_backbone_id" ]; then
      check "Hydro Portal /api/backbones/$hydro_backbone_id/profile" curl_200 "$HYDRO_PORTAL/api/backbones/$hydro_backbone_id/profile"
    else
      fail "Hydro Portal returned no candidate sites to resolve a backbone profile"
    fi

    # 3. Starter Twins in Ditto, openegiz-app Twin search, and Extended API
    check_ditto "starter Hydro Twins exist in Ditto (org.openegiz.hydro:*)" curl_grep 'org.openegiz.hydro:' -u "ditto:$DITTO_PASSWORD" \
      "$DITTO/api/2/search/things?filter=like(thingId,%22org.openegiz.hydro:*%22)&option=size(50)"
    hydro_search="api/2/search/things?filter=ne(attributes/_isType,true)&fields=thingId&option=size(200)"
    if [ -z "$OIDC" ]; then
      check_ditto "openegiz-app Twin search lists Hydro Twins" curl_grep 'org.openegiz.hydro:' -u "admin:$GRAFANA_ADMIN_PASSWORD" "$PROXY/ditto/$hydro_search"
      check_ditto "Extended API lists Hydro Twins" curl_grep 'org.openegiz.hydro:' -u "admin:$GRAFANA_ADMIN_PASSWORD" "$PROXY/extended/api/twins"
    fi

    # 4. One-click Candidate Site promotion -> live Ditto Twin -> MQTT -> TimescaleDB Telemetry
    hydro_promo_site="$(printf '%s' "$hydro_sites_json" | python3 -c 'import json, sys; d = json.loads(sys.stdin.read() or "{}"); unlinked = [s["site_id"] for s in d.get("sites", []) if not s.get("thing_id")]; print(unlinked[0] if unlinked else "")' 2>/dev/null || true)"
    if [ -n "$hydro_promo_site" ]; then
      hydro_promo_resp="$(curl -sf -X POST -H 'Content-Type: application/json' -d '{"scenario_mode":"normal"}' "$HYDRO_PORTAL/api/sites/$hydro_promo_site/promote" 2>/dev/null || true)"
      hydro_promo_twin="$(printf '%s' "$hydro_promo_resp" | python3 -c 'import json, sys; d = json.loads(sys.stdin.read() or "{}"); print(d.get("thing_id", ""))' 2>/dev/null || true)"
      if [ -n "$hydro_promo_twin" ]; then
        HYDRO_CLEANUP+=("$hydro_promo_twin")
        pass "promoted Candidate Site $hydro_promo_site -> $hydro_promo_twin"
        check_ditto "promoted Twin exists in Ditto" curl_grep '"asset_status":"planned"' -u "ditto:$DITTO_PASSWORD" "$DITTO/api/2/things/$hydro_promo_twin"
        wait_telemetry "SELECT count(*) FROM telemetry WHERE thing_id = '$hydro_promo_twin' AND feature = 'power_mw' AND time > now() - interval '2 minutes'" \
          '^[1-9][0-9]*$' \
          "promoted Twin seasonal Telemetry reaches TimescaleDB telemetry table" \
          "no seasonal Telemetry for promoted Twin $hydro_promo_twin in telemetry table"
        wait_telemetry "SELECT value_num FROM telemetry_latest WHERE thing_id = '$hydro_promo_twin' AND feature = 'power_mw'" \
          '^[0-9]+(\.[0-9]+)?$' \
          "promoted Twin power_mw is present in telemetry_latest" \
          "promoted Twin power_mw missing from telemetry_latest"

        power_normal="$(telemetry_psql -Atc "SELECT value_num FROM telemetry_latest WHERE thing_id = '$hydro_promo_twin' AND feature = 'power_mw'" 2>/dev/null | tr -d '[:space:]' || true)"

        # 5. Live Hydrological Scenario switch (normal -> drought_30)
        if curl -sf -X POST -H 'Content-Type: application/json' -d '{"scenario_mode":"drought_30"}' "$HYDRO_PORTAL/api/twins/$hydro_promo_twin/scenario" >/dev/null 2>&1; then
          pass "switched Twin $hydro_promo_twin scenario normal -> drought_30"
          wait_telemetry "SELECT value_str FROM telemetry_latest WHERE thing_id = '$hydro_promo_twin' AND feature = 'scenario_mode'" \
            '^drought_30$' \
            "drought_30 scenario_mode propagated to telemetry_latest" \
            "scenario_mode did not update to drought_30 in telemetry_latest"
          wait_telemetry "SELECT value_bool FROM telemetry_latest WHERE thing_id = '$hydro_promo_twin' AND feature = 'eco_flow_ok'" \
            '^(t|f)$' \
            "eco_flow_ok boolean feature updated in telemetry_latest" \
            "eco_flow_ok missing from telemetry_latest"
          power_drought="$(telemetry_psql -Atc "SELECT value_num FROM telemetry_latest WHERE thing_id = '$hydro_promo_twin' AND feature = 'power_mw'" 2>/dev/null | tr -d '[:space:]' || true)"
          if python3 -c '
import sys
pn, pd = float(sys.argv[1]), float(sys.argv[2])
sys.exit(0 if pn >= 0.0 and pd >= 0.0 and (pd != pn or pn == 0.0) else 1)
' "${power_normal:-}" "${power_drought:-}" 2>/dev/null; then
            pass "power_mw responded to drought_30 (${power_normal} MW -> ${power_drought} MW)"
          else
            fail "power_mw did not respond cleanly on normal -> drought_30 (before=${power_normal:-?}, after=${power_drought:-?})"
          fi
        else
          fail "failed to switch Hydrological Scenario to drought_30 for $hydro_promo_twin"
        fi
      else
        fail "promoting Candidate Site $hydro_promo_site did not return a thing_id"
      fi
    else
      fail "could not find an unpromoted Candidate Site for smoke promotion test"
    fi
  fi

  # 6. Example Hydro Grafana dashboard provisioned and queries openegiz-telemetry cleanly
  check "Example Hydro Grafana dashboard provisioned" curl_get -u "admin:$GRAFANA_ADMIN_PASSWORD" "$GRAFANA/api/dashboards/uid/openegiz-example-hydro"
  hydro_ds_query='{"queries":[{"refId":"A","datasource":{"type":"grafana-postgresql-datasource","uid":"openegiz-telemetry"},"format":"table","rawQuery":true,"rawSql":"SELECT count(*) AS cnt FROM telemetry_latest WHERE thing_id LIKE '\''org.openegiz.hydro:%'\''"}]}'
  check "Example Hydro dashboard datasource query executes cleanly on openegiz-telemetry" \
    curl_grep '"frames"' -u "admin:$GRAFANA_ADMIN_PASSWORD" -H 'Content-Type: application/json' -d "$hydro_ds_query" "$GRAFANA/api/ds/query"
fi

echo
if [ $FAILED = 0 ]; then echo "Smoke test passed."; else echo "Smoke test FAILED."; exit 1; fi
