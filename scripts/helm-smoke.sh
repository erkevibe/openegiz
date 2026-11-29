#!/usr/bin/env bash
#
# End-to-end black-box smoke test against a running OpenEgiz Helm v3 release.
# Exercises the full platform contract:
#   - All pods Running & Ready under arbitrary release/namespace names
#   - MongoDB & Extended API services strictly ClusterIP
#   - Ditto health, default policy, Mosquitto connections, and JVM heap headroom
#   - MQTT authentication enforcement when allow_anonymous=false (Production Profile)
#   - MQTT -> Ditto -> Twin Event -> Telegraf -> TimescaleDB (telemetry table)
#   - An authenticated HTTP update produces a Twin Event without Authorization
#   - Grafana health, Plugin Bundle (openegiz-app + ertis-unity-panel),
#     time-series queries, and plugin proxy to Ditto & Extended API (/twins, /types, /policies)
#   - TimescaleDB and 3D Scene PVC persistence across pod restart
#
# Set OIDC=1 to run the Reference IdP Policy checks from inside the cluster.
#
# Usage:
#   RELEASE_NAME=openegiz NAMESPACE=openegiz bash scripts/helm-smoke.sh
#   RELEASE_NAME=e2e-rel NAMESPACE=e2e-ns SECRET_NAME=e2e-creds bash scripts/helm-smoke.sh
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/smoke-lib.sh
. "$ROOT/scripts/smoke-lib.sh"

RELEASE_NAME="${RELEASE_NAME:-openegiz}"
NAMESPACE="${NAMESPACE:-openegiz}"
SECRET_NAME="${SECRET_NAME:-}"

PF_DITTO_PORT="${PF_DITTO_PORT:-18080}"
PF_GRAFANA_PORT="${PF_GRAFANA_PORT:-13000}"
PF_SCENE_PORT="${PF_SCENE_PORT:-18090}"
PF_SCENE_PORT_AFTER="${PF_SCENE_PORT_AFTER:-$((PF_SCENE_PORT + 1))}"

TWIN_ID="org.openegiz:helm-smoke-$(python3 -c 'import uuid; print(uuid.uuid4().hex)')"
SCENE_FILE="helm-smoke-$$.txt"
SCENE_CONTENT="openegiz-pvc-persistence-$$"
FAILED=0
PF_PIDS=()

pass() { printf '  \033[32mok\033[0m    %s\n' "$1"; }
fail() { printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAILED=1; }
check() { local name="$1"; shift; if "$@" >/dev/null 2>&1; then pass "$name"; else fail "$name"; fi; }

check_ditto() {
  local name="$1"; shift
  for _ in $(seq 1 20); do
    if "$@" >/dev/null 2>&1; then pass "$name"; return; fi
    sleep 3
  done
  fail "$name"
}

k() { kubectl -n "$NAMESPACE" "$@"; }
curl_get() { curl -sf "$@"; }
curl_200() { [[ "$(curl_get -o /dev/null -w '%{http_code}' "$@")" == 200 ]]; }
mqtt_client() {
  local client="$1"; shift
  k exec -c mosquitto "$MOSQUITTO_POD" -- "$client" -h localhost ${MQTT_AUTH_ARGS[@]+"${MQTT_AUTH_ARGS[@]}"} "$@"
}

pod_for() {
  k get pods -l "app.kubernetes.io/instance=${RELEASE_NAME},app.kubernetes.io/component=$1" \
    -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true
}

svc_for() {
  k get svc -l "app.kubernetes.io/instance=${RELEASE_NAME},app.kubernetes.io/component=$1" \
    -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true
}

secret_key() {
  k get secret "$SECRET_NAME" -o "jsonpath={.data.$1}" | base64 -d
}

# The smoke-lib.sh Telemetry checks query TimescaleDB as the read-only role
# Grafana uses, over TCP inside the container.
# The password is read from the pod's own environment, so it never appears in
# kubectl arguments or in audited exec request URIs.
telemetry_psql() {
  # shellcheck disable=SC2016 # expanded inside the pod
  k exec -i "$TIMESCALEDB_POD" -- \
    sh -c 'PGPASSWORD="$TELEMETRY_READER_PASSWORD" exec psql -h 127.0.0.1 -U openegiz_reader -d openegiz "$@"' psql "$@" </dev/null
}

oidc_smoke() (
  set -euo pipefail
  local gateway api_deploy issuer oidc_secret ditto extended response
  local admin alice bob twin line
  gateway="$(pod_for ditto-gateway)"
  api_deploy="$(svc_for extended-api)"
  issuer="$(k get deploy "$api_deploy" -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="OIDC_ISSUER")].value}')"
  oidc_secret="$(k get statefulset "$(svc_for grafana)" -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="GF_AUTH_GENERIC_OAUTH_CLIENT_SECRET")].valueFrom.secretKeyRef.name}')"
  if [ -z "$gateway" ] || [ -z "$issuer" ] || [ -z "$oidc_secret" ]; then
    echo "FAIL OIDC smoke requires a Ditto gateway, issuer, and OIDC Secret" >&2
    return 1
  fi
  ditto="http://$(svc_for ditto-nginx):$(k get svc "$(svc_for ditto-nginx)" -o jsonpath='{.spec.ports[0].port}')"
  extended="http://$api_deploy:$(k get svc "$api_deploy" -o jsonpath='{.spec.ports[0].port}')"

  cluster_curl() {
    k exec -i "$gateway" -- curl --silent --show-error --max-time 20 "$@"
  }
  token() {
    SECRET_NAME="$oidc_secret" secret_key "$2" |
      cluster_curl --fail --data-urlencode 'password@-' --data-urlencode "username=$1" \
        -d 'grant_type=password&client_id=openegiz-smoke' \
        "${issuer%/}/protocol/openid-connect/token" |
      jq -er '.access_token | select(type == "string" and length > 0)'
  }
  bearer_curl() {
    local token="$1"
    shift
    printf 'Authorization: Bearer %s\n' "$token" | cluster_curl -H @- "$@"
  }
  expect_status() {
    local expected="$1" description="$2"
    shift 2
    local actual
    actual="$("$@" -o /dev/null -w '%{http_code}')"
    if [ "$actual" != "$expected" ]; then
      echo "FAIL $description (HTTP $actual, expected $expected)" >&2
      return 1
    fi
    pass "$description (HTTP $actual)"
  }

  admin="$(token oe-admin oidc-admin-user-password)"
  alice="$(token alice oidc-alice-password)"
  bob="$(token bob oidc-bob-password)"
  local line1="$TWIN_ID-line-1" line2="$TWIN_ID-line-2"
  cleanup_oidc() {
    for twin in "$line1" "$line2"; do
      bearer_curl "$admin" -X DELETE "$ditto/api/2/things/$twin" -o /dev/null || true
    done
  }
  trap cleanup_oidc EXIT
  # Right after an install Ditto can answer 503 until its shards settle.
  for _ in $(seq 1 60); do
    [ "$(bearer_curl "$admin" -o /dev/null -w '%{http_code}' "$ditto/api/2/policies/default:basic_policy")" = 200 ] && break
    sleep 5
  done
  expect_status 200 "oe-admin reads default Policy" bearer_curl "$admin" "$ditto/api/2/policies/default:basic_policy"
  for line in line-1 line-2; do
    expect_status 201 "oe-admin creates $line Twin" bearer_curl "$admin" -X PUT \
      -H 'Content-Type: application/json' -d "{\"policyId\":\"openegiz.lines:$line\"}" \
      "$ditto/api/2/things/$TWIN_ID-$line"
  done
  expect_status 401 "Ditto rejects anonymous Twin writes" cluster_curl -X PUT \
    -H 'Content-Type: application/json' -d '{"smoke":true}' "$ditto/api/2/things/$line1/attributes"
  expect_status 200 "alice reads line-1" bearer_curl "$alice" "$ditto/api/2/things/$line1"
  expect_status 404 "alice cannot read line-2" bearer_curl "$alice" "$ditto/api/2/things/$line2"
  expect_status 200 "bob reads line-2" bearer_curl "$bob" "$ditto/api/2/things/$line2"
  expect_status 403 "bob cannot write line-2" bearer_curl "$bob" -X PUT \
    -H 'Content-Type: application/json' -d '{"smoke":true}' "$ditto/api/2/things/$line2/attributes"
  expect_status 404 "bob cannot read line-1" bearer_curl "$bob" "$ditto/api/2/things/$line1"
  expect_status 401 "Extended API requires a token" cluster_curl "$extended/api/twins"

  # Connections stay devops-only: no user token reaches them, not even an admin's.
  local devops_pass
  devops_pass="$(secret_key ditto-devops-password)"
  for who in alice bob admin; do
    expect_status 401 "$who's token is refused on Ditto connections" bearer_curl "${!who}" "$ditto/api/2/connections"
    expect_status 401 "$who's token is refused on Extended API connections" bearer_curl "${!who}" "$extended/api/v1/connections"
  done
  expect_status 200 "devops credential lists Ditto connections" \
    cluster_curl -u "devops:$devops_pass" "$ditto/api/2/connections"

  # Grafana: the Identity Proxy is provisioned, and neither it nor the legacy
  # plugin proxy hands Ditto to a session without an IdP token.
  local grafana grafana_pass
  grafana="http://$(svc_for grafana):$(k get svc "$(svc_for grafana)" -o jsonpath='{.spec.ports[0].port}')"
  grafana_pass="$(secret_key grafana-admin-password)"
  expect_status 200 "Grafana has the Identity Proxy datasource" \
    cluster_curl -u "admin:$grafana_pass" "$grafana/api/datasources/uid/openegiz-identity"
  expect_status 401 "legacy plugin proxy gives local admin no Ditto access" \
    cluster_curl -u "admin:$grafana_pass" "$grafana/api/plugin-proxy/openegiz-app/ditto/api/2/search/things"
  expect_status 401 "Identity Proxy refuses local admin without an IdP token" \
    cluster_curl -u "admin:$grafana_pass" "$grafana/api/datasources/uid/openegiz-identity/resources/ditto/api/2/search/things"

  # Wait for both fixtures to enter the index before checking line visibility.
  for _ in $(seq 1 30); do
    if response="$(bearer_curl "$admin" --fail "$extended/api/twins")" &&
      jq -e --arg id1 "$line1" --arg id2 "$line2" \
        '(.items? // .) | map(.thingId) | index($id1) != null and index($id2) != null' <<< "$response" >/dev/null; then
      response="$(bearer_curl "$alice" --fail "$extended/api/twins")"
      jq -e --arg id1 "$line1" --arg id2 "$line2" \
        '(.items? // .) | map(.thingId) | index($id1) != null and index($id2) == null' <<< "$response" >/dev/null
      pass "Extended API lists line-1 for alice and excludes line-2 (HTTP 200)"
      return 0
    fi
    sleep 2
  done
  echo "FAIL Extended API did not index both smoke Twins" >&2
  return 1
)

if [ "${OIDC:-0}" = 1 ]; then
  oidc_smoke
  echo "Helm OIDC smoke test passed."
  exit 0
fi

start_port_forward() {
  local svc="$1" local_port="$2" remote_port="$3"
  kubectl -n "$NAMESPACE" port-forward "svc/$svc" "${local_port}:${remote_port}" >/dev/null 2>&1 &
  local pid=$!
  PF_PIDS+=("$pid")
  for _ in $(seq 1 30); do
    kill -0 "$pid" 2>/dev/null || return 1
    if curl -s -o /dev/null --max-time 2 "http://127.0.0.1:${local_port}/" 2>/dev/null; then
      return 0
    fi
    sleep 1
  done
  return 1
}

cleanup() {
  if [ -n "${DITTO_PASSWORD:-}" ]; then
    curl -s -o /dev/null -u "ditto:$DITTO_PASSWORD" -X DELETE "http://127.0.0.1:${PF_DITTO_PORT}/api/2/things/$TWIN_ID" || true
  fi
  local sp
  sp="$(pod_for scene-server)"
  if [ -n "$sp" ]; then
    k exec -c scene-server "$sp" -- rm -f "/usr/share/nginx/html/build/$SCENE_FILE" >/dev/null 2>&1 || true
  fi
  for pid in ${PF_PIDS[@]+"${PF_PIDS[@]}"}; do
    kill "$pid" >/dev/null 2>&1 || true
  done
}
trap cleanup EXIT

echo "Kubernetes workloads (release=${RELEASE_NAME}, namespace=${NAMESPACE})"

# Discover Secret name automatically if not provided.
if [ -z "$SECRET_NAME" ]; then
  SECRET_NAME="$(k get deploy "$(svc_for ditto-nginx)" \
    -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="DITTO_PASSWORD")].valueFrom.secretKeyRef.name}' 2>/dev/null || true)"
fi
if [ -z "$SECRET_NAME" ]; then
  echo "ERROR: could not determine credentials Secret name for release=${RELEASE_NAME} in namespace=${NAMESPACE}" >&2
  exit 1
fi
pass "resolved credentials secret: $SECRET_NAME"

DITTO_PASSWORD="$(secret_key ditto-password)"
DITTO_DEVOPS_PASSWORD="$(secret_key ditto-devops-password)"
GRAFANA_ADMIN_PASSWORD="$(secret_key grafana-admin-password)"

# Detect whether Mosquitto authentication is enabled in the deployed ConfigMap.
MOSQUITTO_CM="$(svc_for mosquitto)-config"
MQTT_AUTH_ENABLED="false"
if k get cm "$MOSQUITTO_CM" -o jsonpath='{.data.mosquitto\.conf}' 2>/dev/null | grep -q 'allow_anonymous false'; then
  MQTT_AUTH_ENABLED="true"
  MQTT_USERNAME="$(secret_key mqtt-username)"
  MQTT_PASSWORD="$(secret_key mqtt-password)"
fi

for comp in mongodb timescaledb mosquitto telegraf ditto-policies ditto-things ditto-things-search ditto-connectivity ditto-gateway ditto-nginx extended-api grafana scene-server; do
  pod="$(pod_for "$comp")"
  if [ -z "$pod" ]; then
    fail "component $comp pod exists"
    continue
  fi
  ready="$(k get pod "$pod" -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}' 2>/dev/null || true)"
  if [ "$ready" = "True" ]; then
    pass "$comp pod ready ($pod)"
  else
    fail "$comp pod not ready ($pod: Ready=${ready:-?})"
  fi
done

# Verify MongoDB, TimescaleDB and Extended API remain strictly ClusterIP.
for internal_comp in mongodb timescaledb extended-api; do
  svc="$(svc_for "$internal_comp")"
  svc_type="$(k get svc "$svc" -o jsonpath='{.spec.type}' 2>/dev/null || true)"
  if [ "$svc_type" = "ClusterIP" ]; then
    pass "$internal_comp service is strictly ClusterIP ($svc)"
  else
    fail "$internal_comp service type is '${svc_type:-?}', expected ClusterIP"
  fi
done

# Verify 3D Scene server PVC is Bound.
scene_pvc="$(k get pvc -l "app.kubernetes.io/instance=${RELEASE_NAME},app.kubernetes.io/component=scene-server" \
  -o jsonpath='{.items[0].status.phase}' 2>/dev/null || true)"
if [ "$scene_pvc" = "Bound" ]; then
  pass "scene-server PersistentVolumeClaim is Bound"
else
  fail "scene-server PersistentVolumeClaim phase is '${scene_pvc:-missing}', expected Bound"
fi

# Start port-forwards for black-box HTTP checks.
DITTO_SVC="$(svc_for ditto-nginx)"
GRAFANA_SVC="$(svc_for grafana)"
SCENE_SVC="$(svc_for scene-server)"

start_port_forward "$DITTO_SVC" "$PF_DITTO_PORT" 80 || { fail "port-forward to $DITTO_SVC"; exit 1; }
start_port_forward "$GRAFANA_SVC" "$PF_GRAFANA_PORT" 3000 || { fail "port-forward to $GRAFANA_SVC"; exit 1; }
start_port_forward "$SCENE_SVC" "$PF_SCENE_PORT" 80 || { fail "port-forward to $SCENE_SVC"; exit 1; }

DITTO="http://127.0.0.1:${PF_DITTO_PORT}"
GRAFANA="http://127.0.0.1:${PF_GRAFANA_PORT}"
SCENE="http://127.0.0.1:${PF_SCENE_PORT}"

echo "Ditto"
check_ditto "status/health is UP" sh -c "curl -sf -u devops:$DITTO_DEVOPS_PASSWORD $DITTO/status/health | grep -q '\"UP\"'"
check_ditto "default policy exists" curl -sf -u "ditto:$DITTO_PASSWORD" "$DITTO/api/2/policies/default:basic_policy"
for c in mosquitto-source-connection mosquitto-plain-json-source-connection mosquitto-target-connection; do
  check_ditto "connection $c open" sh -c "curl -sf -u devops:$DITTO_DEVOPS_PASSWORD $DITTO/api/2/connections/$c/status | grep -q '\"open\"'"
done
check_ditto "create test twin" curl -sf -u "ditto:$DITTO_PASSWORD" -X PUT -H 'Content-Type: application/json' \
  -d '{"policyId":"default:basic_policy","features":{"smoke":{"properties":{"value":0}}}}' "$DITTO/api/2/things/$TWIN_ID"

echo "Ditto memory"
for comp in ditto-policies ditto-things ditto-things-search ditto-connectivity ditto-gateway; do
  pod="$(pod_for "$comp")"
  heap="" limit=""
  for _ in 1 2 3; do
    heap="$(k exec "$pod" -- curl -s -m 5 localhost:9095/ 2>/dev/null \
      | awk '/^jvm_memory_max_bytes\{region="heap"/ {printf "%d", $2 / 1048576}')" || true
    [ -n "$heap" ] && break
    sleep 3
  done
  limit="$(k exec "$pod" -- sh -c 'cat /sys/fs/cgroup/memory.max 2>/dev/null || cat /sys/fs/cgroup/memory/memory.limit_in_bytes' 2>/dev/null \
    | awk '/^[0-9]+$/ {printf "%d", $1 / 1048576}')" || true
  if [ -z "$heap" ] || [ -z "$limit" ]; then
    fail "$comp: could not read max heap (${heap:-?} MiB) or container limit (${limit:-?} MiB)"
  elif [ $((limit - heap)) -ge 512 ]; then
    pass "$comp: max heap ${heap} MiB leaves $((limit - heap)) MiB of its ${limit} MiB limit"
  else
    fail "$comp: max heap ${heap} MiB leaves $((limit - heap)) MiB of its ${limit} MiB limit (need 512)"
  fi
done

echo "Telemetry loop (MQTT auth=${MQTT_AUTH_ENABLED})"
MOSQUITTO_POD="$(pod_for mosquitto)"
TIMESCALEDB_POD="$(pod_for timescaledb)"

MQTT_AUTH_ARGS=()
if [ "$MQTT_AUTH_ENABLED" = "true" ]; then
  if k exec -c mosquitto "$MOSQUITTO_POD" -- mosquitto_pub -h localhost -t telemetry/anon-check -m '{"test":1}' >/dev/null 2>&1; then
    fail "anonymous MQTT publish was accepted despite allow_anonymous false"
  else
    pass "anonymous MQTT publish rejected"
  fi
  MQTT_AUTH_ARGS=(-u "$MQTT_USERNAME" -P "$MQTT_PASSWORD")
fi

value=$((RANDOM % 1000 + 1))
check_smoke_twin_events "$TWIN_ID" "$value"

echo "Plain-JSON Telemetry loop"
plain_temp="$((RANDOM % 50 + 20)).5"
check_plain_json_telemetry "$TWIN_ID" "$value" "$plain_temp"
mode="mode-$((RANDOM % 1000))"
check "plain-JSON string feature published" publish_string_telemetry "$TWIN_ID" "$mode"

echo "Normalized Telemetry (TimescaleDB)"
check_normalized_telemetry "$TWIN_ID" "$value" "$plain_temp" "$mode"

echo "Grafana & Extended API"
check "API healthy" curl -sf --max-time 15 "$GRAFANA/api/health"
check "OpenEgiz app plugin enabled" sh -c "curl -sf --max-time 15 -u admin:$GRAFANA_ADMIN_PASSWORD $GRAFANA/api/plugins/openegiz-app/settings | grep -q '\"enabled\":true'"
check "glTF panel plugin loaded" curl_200 --max-time 15 -u "admin:$GRAFANA_ADMIN_PASSWORD" "$GRAFANA/api/plugins/openegiz-gltf-panel/settings"
check "Unity panel plugin loaded" curl -sf --max-time 15 -u "admin:$GRAFANA_ADMIN_PASSWORD" "$GRAFANA/api/plugins/ertis-unity-panel/settings"
check "TimescaleDB Telemetry datasource healthy" sh -c "curl -sf --max-time 15 -u admin:$GRAFANA_ADMIN_PASSWORD $GRAFANA/api/datasources/uid/openegiz-telemetry/health | grep -q '\"OK\"'"

PROXY="$GRAFANA/api/plugin-proxy/openegiz-app"
check_ditto "OpenEgiz app reaches Ditto (plugin proxy)" curl -sf --max-time 15 -u "admin:$GRAFANA_ADMIN_PASSWORD" "$PROXY/ditto/api/2/search/things?option=size(1)"
check_ditto "extended API twins via plugin proxy" curl -sf --max-time 15 -u "admin:$GRAFANA_ADMIN_PASSWORD" "$PROXY/extended/api/twins"
check_ditto "extended API types via plugin proxy" curl -sf --max-time 15 -u "admin:$GRAFANA_ADMIN_PASSWORD" "$PROXY/extended/api/types"
check_ditto "extended API policies via plugin proxy" curl -sf --max-time 15 -u "admin:$GRAFANA_ADMIN_PASSWORD" "$PROXY/extended/api/policies"
check "create, read, update, and delete a Twin Type via Grafana's plugin proxy" manage_twin_type "$TWIN_ID-type"
if point_before="$(grafana_telemetry_point "$TWIN_ID" smoke "$value" 2>/dev/null)"; then
  pass "Grafana's openegiz-telemetry datasource returns the MQTT Telemetry point"
else
  fail "Grafana did not return the expected MQTT Telemetry point"
fi
check_grafana_typed_telemetry "$TWIN_ID" "$mode"

echo "3D Scene server PVC persistence"
check "scene-server serves /build/README.md" curl -sf -o /dev/null "$SCENE/build/README.md"

SCENE_POD="$(pod_for scene-server)"
tmp_scene="$(mktemp)"
printf '%s' "$SCENE_CONTENT" > "$tmp_scene"
chmod 0644 "$tmp_scene"
k cp -c scene-server "$tmp_scene" "${SCENE_POD}:/usr/share/nginx/html/build/${SCENE_FILE}"
rm -f "$tmp_scene"

got_before="$(curl -sf "$SCENE/build/${SCENE_FILE}" || true)"
if [ "$got_before" = "$SCENE_CONTENT" ]; then
  pass "uploaded 3D Scene artifact served before restart"
else
  fail "uploaded 3D Scene artifact mismatch before restart (got '${got_before:-?}')"
fi

# Delete the scene-server pod and confirm the PVC retains the uploaded file.
old_uid="$(k get pod "$SCENE_POD" -o jsonpath='{.metadata.uid}')"
k delete pod "$SCENE_POD" --wait=true >/dev/null
for _ in $(seq 1 60); do
  new_uid="$(k get pod "$SCENE_POD" -o jsonpath='{.metadata.uid}' 2>/dev/null || true)"
  new_ready="$(k get pod "$SCENE_POD" -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}' 2>/dev/null || true)"
  if [ -n "$new_uid" ] && [ "$new_uid" != "$old_uid" ] && [ "$new_ready" = "True" ]; then
    break
  fi
  sleep 2
done

# Re-open port-forward after pod recreation.
start_port_forward "$SCENE_SVC" "$PF_SCENE_PORT_AFTER" 80 || fail "re-open port-forward to $SCENE_SVC after restart"
got_after="$(curl -sf "http://127.0.0.1:${PF_SCENE_PORT_AFTER}/build/${SCENE_FILE}" || true)"
if [ "$got_after" = "$SCENE_CONTENT" ]; then
  pass "3D Scene artifact persisted on PVC across pod restart"
else
  fail "3D Scene artifact lost after pod restart (got '${got_after:-?}')"
fi

echo "TimescaleDB persistence"
if k delete pod "$TIMESCALEDB_POD" --wait=true --timeout=180s >/dev/null &&
   k rollout status "statefulset/$(svc_for timescaledb)" --timeout=180s &&
   point_after="$(grafana_telemetry_point "$TWIN_ID" smoke "$value" 2>/dev/null)" &&
   [ "$point_after" = "$point_before" ]; then
  pass "MQTT Telemetry point persisted at the same timestamp across TimescaleDB pod restart"
else
  fail "could not verify Telemetry persistence across TimescaleDB pod restart"
fi

echo
if [ "$FAILED" = 0 ]; then echo "Helm smoke test passed."; else echo "Helm smoke test FAILED."; exit 1; fi
