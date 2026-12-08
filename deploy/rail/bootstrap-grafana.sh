#!/bin/sh
# One-shot: provision the read-only rail datasource in Grafana.
#
# The Grafana service bind-mounts /etc/grafana/provisioning read-only, so a rail
# file cannot be mounted into it from an overlay. Creating the datasource through
# the API keeps the platform mount untouched and is idempotent by UID.
set -eu

: "${GRAFANA_URL:?}"
: "${GRAFANA_USER:?}"
: "${GRAFANA_PASSWORD:?}"
: "${RAIL_READER_PASSWORD:?}"
: "${RAIL_POSTGIS_HOST:?}"

uid="openegiz-rail"
url="$GRAFANA_URL/api/datasources/uid/$uid"

i=0
while [ "$i" -lt 40 ]; do
  status=$(curl --silent --output /dev/null --write-out '%{http_code}' \
    --user "$GRAFANA_USER:$GRAFANA_PASSWORD" "$url" || true)
  [ "$status" = "200" ] || [ "$status" = "404" ] && break
  i=$((i + 1))
  sleep 3
done

if [ "${status:-}" = "200" ]; then
  echo "rail-grafana: datasource $uid already exists"
  exit 0
fi
if [ "${status:-}" != "404" ]; then
  echo "rail-grafana: Grafana did not answer (last status ${status:-none})" >&2
  exit 1
fi

body=$(cat <<JSON
{
  "uid": "$uid",
  "name": "rail",
  "type": "postgres",
  "access": "proxy",
  "url": "$RAIL_POSTGIS_HOST:5432",
  "user": "rail_reader",
  "isDefault": false,
  "jsonData": {
    "database": "rail",
    "sslmode": "disable",
    "postgresVersion": 1600,
    "timescaledb": false,
    "maxOpenConns": 10,
    "maxIdleConns": 2,
    "connMaxLifetime": 14400
  },
  "secureJsonData": {
    "password": "$RAIL_READER_PASSWORD"
  }
}
JSON
)

status=$(printf '%s' "$body" | curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
  --user "$GRAFANA_USER:$GRAFANA_PASSWORD" \
  -X POST -H 'Content-Type: application/json' --data-binary @- "$GRAFANA_URL/api/datasources")

case "$status" in
  200|201) echo "rail-grafana: created datasource $uid" ;;
  *) echo "rail-grafana: POST returned $status" >&2; exit 1 ;;
esac

if [ -f /rail-dashboard.json ]; then
  body=$(printf '{"dashboard":%s,"overwrite":true,"message":"rail bootstrap"}' "$(cat /rail-dashboard.json)")
  status=$(printf '%s' "$body" | curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
    --user "$GRAFANA_USER:$GRAFANA_PASSWORD" \
    -X POST -H 'Content-Type: application/json' --data-binary @- "$GRAFANA_URL/api/dashboards/db")
  case "$status" in
    200) echo "rail-grafana: imported dashboard rail-overview" ;;
    *) echo "rail-grafana: dashboard POST returned $status" >&2; exit 1 ;;
  esac
fi
