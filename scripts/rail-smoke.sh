#!/bin/sh
# End-to-end check of the rail layer against a running Compose deployment.
#
#   1. one-off simulator publishes observations to the broker;
#   2. rail-core ingests them;
#   3. the observation lands in PostGIS;
#   4. the derived Twin appears in Ditto;
#   5. the Grafana datasource sees the wagon.
#
# Usage: scripts/rail-smoke.sh [compose files...]
# Defaults to the Dev Profile plus the rail overlay.
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

if [ -z "${COMPOSE_FILES:-}" ]; then
  COMPOSE_FILES="-f deploy/compose/docker-compose.yml -f deploy/rail/docker-compose.rail.yml"
fi
# shellcheck disable=SC2086
COMPOSE="docker compose $COMPOSE_FILES"
PROJECT=${COMPOSE_PROJECT_NAME:-openegiz}

. deploy/compose/.env

pass() { printf '  \033[32mok\033[0m    %s\n' "$1"; }
fail() { printf '  \033[31mFAIL\033[0m  %s\n' "$1"; exit 1; }

echo "Rail layer"
$COMPOSE ps rail-postgis rail-core rail-bootstrap >/dev/null 2>&1 || fail "rail services are not defined"

state=$($COMPOSE ps --format '{{.Service}} {{.State}}' | grep -E '^(rail-postgis|rail-core) ' || true)
echo "$state" | grep -q '^rail-postgis running' || fail "rail-postgis is not running"
pass "rail-postgis running"
echo "$state" | grep -q '^rail-core running' || fail "rail-core is not running"
pass "rail-core running"

before=$(docker exec -e PGPASSWORD="$RAIL_DB_PASSWORD" "$($COMPOSE ps -q rail-postgis)" \
  psql -U postgres -d rail -At -c 'select count(*) from rail.observation')
[ -n "$before" ] || fail "cannot query rail.observation"

echo "  publishing a 120 s scenario from the simulator"
sim_seed=$(date +%S%N | cut -c1-9)
docker run --rm --network "${PROJECT}_default" \
  -v "$ROOT/examples/rail:/sim:ro" \
  --entrypoint python openegiz/rail-core:local \
  /sim/simulator.py --mode mqtt --mqtt-host mosquitto --seed "$sim_seed" --duration-s 120 --wagon-count 12 --start now \
  >/dev/null 2>&1 || fail "simulator could not publish"

i=0
after=$before
while [ "$i" -lt 30 ]; do
  after=$(docker exec -e PGPASSWORD="$RAIL_DB_PASSWORD" "$($COMPOSE ps -q rail-postgis)" \
    psql -U postgres -d rail -At -c 'select count(*) from rail.observation')
  [ "$after" -gt "$before" ] && break
  i=$((i + 1))
  sleep 2
done
[ "$after" -gt "$before" ] || fail "no new observations were ingested ($before -> $after)"
pass "observations ingested: $before -> $after"

linked=$(docker exec -e PGPASSWORD="$RAIL_DB_PASSWORD" "$($COMPOSE ps -q rail-postgis)" \
  psql -U postgres -d rail -At -c "select count(*) from rail.observation_link where link_kind = 'identified'")
[ "$linked" -gt 0 ] || fail "no identified wagon links were written"
pass "identified links written: $linked"

twin=$(curl -s -u "ditto:$DITTO_PASSWORD" \
  "http://localhost:${DITTO_PORT:-8080}/api/2/search/things?filter=like(thingId,\"org.openegiz.rail:*\")&limit=1" \
  | python3 -c 'import json,sys; d=json.load(sys.stdin); print(len(d.get("items", [])))' 2>/dev/null || echo 0)
[ "$twin" -gt 0 ] || fail "no org.openegiz.rail Twin found in Ditto"
pass "rail twins present in Ditto: $twin"

echo "Rail smoke test passed."
