#!/usr/bin/env bash
# Black-box checks shared by Compose and Helm smoke. The caller provides
# curl_get, mqtt_client, pass, fail, and telemetry_psql (psql against the
# deployment's TimescaleDB `openegiz` database, taking psql arguments).

ditto_http() { curl_get --max-time 15 -u "ditto:$DITTO_PASSWORD" "$@"; }
grafana_http() { curl_get --max-time 15 -u "admin:$GRAFANA_ADMIN_PASSWORD" "$@"; }

observe_twin_event() (
  local twin_id="$1" path="$2" value_json="$3" topic event_file sub_pid
  shift 3
  topic="openegiz/twin/events/${twin_id%%:*}/${twin_id#*:}"
  event_file="$(mktemp)" || exit 1
  # The retained version message confirms that the same client is subscribed
  # before we perform the update. MQTT v5 also exposes any user properties.
  mqtt_client mosquitto_sub -V mqttv5 -q 1 -F '%j' -C 2 -W 30 \
    -t "$topic" -t '$SYS/broker/version' >"$event_file" 2>/dev/null &
  sub_pid=$!
  trap 'kill "$sub_pid" 2>/dev/null || true; wait "$sub_pid" 2>/dev/null || true; rm -f "$event_file"' EXIT
  for _ in $(seq 1 40); do
    [ -s "$event_file" ] && break
    sleep 0.25
  done
  [ -s "$event_file" ] || exit 1
  "$@" >/dev/null 2>&1 || exit 1
  wait "$sub_pid" || exit 1

  # Keep the capture private, including on failure.
  python3 - "$event_file" "$topic" "$path" "$value_json" <<'PY'
import json
import sys

filename, topic, path, value_json = sys.argv[1:]
expected = json.loads(value_json)
with open(filename, encoding="utf-8") as capture:
    for line in capture:
        packet = json.loads(line)
        if packet["topic"] != topic:
            continue
        event = json.loads(packet["payload"])
        if event.get("path") == path and event.get("value") == expected:
            headers = event.get("headers", {})
            properties = packet.get("properties", {}).get("user-properties", {})
            sys.exit(any(key.lower() == "authorization" for key in (*headers, *properties)))
sys.exit(1)
PY
)

check_smoke_twin_events() {
  local twin_id="$1" value="$2" msg got=""
  local thing_url="$DITTO/api/2/things/$1" path="/features/smoke/properties/value"
  msg=$(printf '{"topic":"%s/%s/things/twin/commands/modify","path":"%s","value":%s}' \
    "${twin_id%%:*}" "${twin_id#*:}" "$path" "$value")
  check "MQTT update produces a matching Twin Event on openegiz/#" \
    observe_twin_event "$twin_id" "$path" "$value" mqtt_client mosquitto_pub -t telemetry/smoke -m "$msg"

  for _ in $(seq 1 15); do
    got="$(ditto_http "$thing_url$path" || true)"
    [ "$got" = "$value" ] && break
    sleep 1
  done
  if [ "$got" = "$value" ]; then
    pass "MQTT -> Ditto updated the twin"
  else
    fail "MQTT -> Ditto did not store the expected twin value"
  fi

  # An attribute update is a Twin Event without Telemetry: the normalizer
  # must ignore it (asserted by check_normalized_telemetry).
  local marker_path="/attributes/smokeHttp" marker='{"authorizationCheck":"http-update"}'
  check "Authenticated HTTP update produces a matching Twin Event without Authorization" \
    observe_twin_event "$twin_id" "$marker_path" "$marker" ditto_http \
    -X PUT -H 'Content-Type: application/json' -d "$marker" "$thing_url$marker_path"
}

check_plain_json_telemetry() {
  local twin_id="$1" existing_smoke_val="$2" temp_val="$3"
  local ns="${twin_id%%:*}" name="${twin_id#*:}"
  local topic="devices/${ns}/${name}/telemetry"
  local thing_url="$DITTO/api/2/things/$twin_id"
  local ok=0

  # 1. Partial single-feature scalar plain-JSON update
  mqtt_client mosquitto_pub -t "$topic" -m "{\"temperature\":${temp_val}}" >/dev/null 2>&1 || {
    fail "plain-JSON single-feature MQTT publish failed"
    return
  }

  for _ in $(seq 1 15); do
    if ditto_http "$thing_url/features" | python3 -c '
import json, sys
features = json.load(sys.stdin)
temp = features.get("temperature", {}).get("properties", {}).get("value")
smoke = features.get("smoke", {}).get("properties", {}).get("value")
sys.exit(0 if (temp == float(sys.argv[1]) and smoke == int(sys.argv[2])) else 1)
' "$temp_val" "$existing_smoke_val" 2>/dev/null; then
      ok=1
      break
    fi
    sleep 1
  done
  if [ "$ok" = 1 ]; then
    pass "plain-JSON partial single-feature update stored temperature and preserved existing features"
  else
    fail "plain-JSON partial single-feature update did not preserve Ditto Twin state"
  fi

  # 2. Second partial single-feature object update (value + unit)
  ok=0
  mqtt_client mosquitto_pub -t "$topic" -m '{"pressure":{"value":3.14,"unit":"bar"}}' >/dev/null 2>&1 || {
    fail "plain-JSON structured single-feature MQTT publish failed"
    return
  }
  for _ in $(seq 1 15); do
    if ditto_http "$thing_url/features" | python3 -c '
import json, sys
features = json.load(sys.stdin)
temp = features.get("temperature", {}).get("properties", {}).get("value")
pres = features.get("pressure", {}).get("properties", {})
sys.exit(0 if (temp == float(sys.argv[1]) and pres.get("value") == 3.14 and pres.get("unit") == "bar") else 1)
' "$temp_val" 2>/dev/null; then
      ok=1
      break
    fi
    sleep 1
  done
  if [ "$ok" = 1 ]; then
    pass "plain-JSON second partial update stored pressure with unit and preserved temperature"
  else
    fail "plain-JSON second partial update did not preserve sibling features"
  fi
}

# Prints the rows of a SQL query against the normalized `telemetry` schema as
# unaligned, "|"-separated text without a header.
telemetry_rows() {
  telemetry_psql -X -A -t -F '|' -v ON_ERROR_STOP=1 -c "$1"
}

# wait_telemetry SQL REGEX PASS_MSG FAIL_MSG: polls for up to 60 s (Telegraf
# flushes every 10 s) until the query's output matches REGEX.
wait_telemetry() {
  local sql="$1" pattern="$2" pass_msg="$3" fail_msg="$4"
  for _ in $(seq 1 30); do
    if telemetry_rows "$sql" 2>/dev/null | grep -qE "$pattern"; then
      pass "$pass_msg"
      return
    fi
    sleep 2
  done
  fail "$fail_msg"
}

# Publishes a string-valued plain-JSON feature (an operating mode).
publish_string_telemetry() {
  local twin_id="$1" mode="$2"
  mqtt_client mosquitto_pub -t "devices/${twin_id%%:*}/${twin_id#*:}/telemetry" \
    -m "{\"mode\":\"${mode}\"}" >/dev/null 2>&1
}

# Asserts the normalized records (ADR-0009) written for the smoke Twin by
# check_smoke_twin_events, check_plain_json_telemetry, and
# publish_string_telemetry.
check_normalized_telemetry() {
  local twin_id="$1" value="$2" temp_val="$3" mode="$4"
  local where="thing_id = '$twin_id' AND time > now() - interval '10 minutes'"
  wait_telemetry "SELECT value_num FROM telemetry WHERE $where AND feature = 'smoke' ORDER BY time DESC LIMIT 1" \
    "^${value}$" \
    "Ditto protocol Telemetry stored as feature 'smoke' (value_num $value)" \
    "Ditto protocol value $value did not reach the telemetry table within 60 s"
  wait_telemetry "SELECT value_num, coalesce(unit, '-') FROM telemetry WHERE $where AND feature = 'temperature' ORDER BY time DESC LIMIT 1" \
    "^${temp_val}\|-$" \
    "plain-JSON scalar update stored as feature 'temperature' (value_num $temp_val, no unit)" \
    "plain-JSON temperature $temp_val did not reach the telemetry table within 60 s"
  wait_telemetry "SELECT value_num, unit FROM telemetry WHERE $where AND feature = 'pressure' ORDER BY time DESC LIMIT 1" \
    '^3\.14\|bar$' \
    "plain-JSON structured update stored as feature 'pressure' with unit 'bar'" \
    "plain-JSON pressure 3.14 bar did not reach the telemetry table within 60 s"
  wait_telemetry "SELECT value_str, value_num IS NULL FROM telemetry WHERE $where AND feature = 'mode' ORDER BY time DESC LIMIT 1" \
    "^${mode}\|t$" \
    "string Telemetry stored in value_str (feature 'mode' = $mode)" \
    "string Telemetry '$mode' did not reach value_str within 60 s"
  wait_telemetry "SELECT value_num, unit FROM telemetry_latest WHERE thing_id = '$twin_id' AND feature = 'pressure'" \
    '^3\.14\|bar$' \
    "telemetry_latest holds the latest pressure with its unit" \
    "telemetry_latest does not hold the latest pressure"
  if [ "$(telemetry_rows "SELECT count(*) FROM telemetry WHERE thing_id = '$twin_id' AND (feature LIKE 'smokeHttp%' OR feature LIKE 'value%')" 2>/dev/null)" = 0 ]; then
    pass "attribute-only Twin Events produce no Telemetry records"
  else
    fail "unexpected Telemetry records from attribute-only Twin Events"
  fi
}

# grafana_telemetry_point TWIN FEATURE VALUE: queries the provisioned
# openegiz-telemetry datasource through Grafana's /api/ds/query exactly as a
# dashboard panel would, and prints the epoch-ms timestamp of the point equal
# to VALUE.
grafana_telemetry_point() {
  local query
  query="$(python3 - "$1" "$2" <<'PY'
import json
import sys

sql = (
    "SELECT time, value_num AS value FROM telemetry "
    f"WHERE thing_id = '{sys.argv[1]}' AND feature = '{sys.argv[2]}' "
    "AND $__timeFilter(time) ORDER BY time"
)
print(json.dumps({
    "from": "now-1h",
    "to": "now",
    "queries": [{
        "refId": "A",
        "datasource": {"uid": "openegiz-telemetry", "type": "grafana-postgresql-datasource"},
        "rawSql": sql,
        "format": "time_series",
        "rawQuery": True,
        "editorMode": "code",
    }],
}))
PY
)" || return 1
  grafana_http -H 'Content-Type: application/json' -d "$query" "$GRAFANA/api/ds/query" |
    python3 -c '
import json
import sys

expected = float(sys.argv[1])
result = json.load(sys.stdin)["results"]["A"]
if result.get("status") != 200 or result.get("error"):
    sys.exit(1)
for frame in result.get("frames", []):
    fields = frame["schema"].get("fields", [])
    values = frame["data"]["values"]
    types = [field.get("type") for field in fields]
    if "time" not in types or "number" not in types:
        continue
    times = values[types.index("time")]
    numbers = values[types.index("number")]
    for timestamp, value in zip(times, numbers):
        if value is not None and abs(value - expected) < 1e-9 and timestamp is not None:
            print(timestamp)
            sys.exit(0)
sys.exit(1)
' "$3"
}

# grafana_feature_row TWIN FEATURE: queries the openegiz-telemetry datasource
# through Grafana's /api/ds/query (table format) and prints the latest
# "<value>|<unit>" of the feature, whatever its value column.
grafana_feature_row() {
  local query
  query="$(python3 - "$1" "$2" <<'PY'
import json
import sys

sql = (
    "SELECT coalesce(value_num::text, value_str, value_bool::text) AS value, "
    "coalesce(unit, '') AS unit FROM telemetry "
    f"WHERE thing_id = '{sys.argv[1]}' AND feature = '{sys.argv[2]}' "
    "AND $__timeFilter(time) ORDER BY time DESC LIMIT 1"
)
print(json.dumps({
    "from": "now-1h",
    "to": "now",
    "queries": [{
        "refId": "A",
        "datasource": {"uid": "openegiz-telemetry", "type": "grafana-postgresql-datasource"},
        "rawSql": sql,
        "format": "table",
        "rawQuery": True,
        "editorMode": "code",
    }],
}))
PY
)" || return 1
  grafana_http -H 'Content-Type: application/json' -d "$query" "$GRAFANA/api/ds/query" |
    python3 -c '
import json
import sys

result = json.load(sys.stdin)["results"]["A"]
if result.get("status") != 200 or result.get("error"):
    sys.exit(1)
values = result["frames"][0]["data"]["values"]
if not values or not values[0]:
    sys.exit(1)
print(f"{values[0][0]}|{values[1][0]}")
'
}

# Asserts, through the Grafana datasource (not psql), that a unit-carrying
# numeric feature and a string feature of the smoke Twin are queryable.
check_grafana_typed_telemetry() {
  local twin_id="$1" mode="$2"
  check "Grafana returns plain-JSON pressure with its unit (3.14|bar)" \
    sh -c '[ "$1" = "3.14|bar" ]' _ "$(grafana_feature_row "$twin_id" pressure 2>/dev/null)"
  check "Grafana returns the string feature value ($mode)" \
    sh -c '[ "$1" = "$2|" ]' _ "$(grafana_feature_row "$twin_id" mode 2>/dev/null)" "$mode"
}

twin_type_has_name() {
  grafana_http "$1" | python3 -c '
import json
import sys

twin_type = json.load(sys.stdin)
sys.exit(not (twin_type["thingId"] == sys.argv[1] and twin_type["attributes"]["name"] == sys.argv[2]))
' "$2" "$3"
}

manage_twin_type() (
  local type_id="$1" url="$PROXY/extended/api/types/$1" status
  # A known ID makes cleanup possible even when a write times out.
  trap 'grafana_http -X DELETE "$url" >/dev/null 2>&1 ||
    ditto_http -X DELETE "$DITTO/api/2/things/$type_id" >/dev/null 2>&1 || true' EXIT
  grafana_http -X PUT -H 'Content-Type: application/json' \
    -d '{"policyId":"default:basic_policy","attributes":{"name":"Smoke Type"}}' "$url" >/dev/null || exit 1
  twin_type_has_name "$url" "$type_id" "Smoke Type" || exit 1
  grafana_http -X PATCH -H 'Content-Type: application/json' \
    -d '{"attributes":{"name":"Updated Smoke Type"}}' "$url" >/dev/null || exit 1
  twin_type_has_name "$url" "$type_id" "Updated Smoke Type" || exit 1
  grafana_http -X DELETE "$url" >/dev/null || exit 1
  status="$(grafana_http -o /dev/null -w '%{http_code}' "$url" || true)"
  [ "$status" = 404 ] || exit 1
  trap - EXIT
)
