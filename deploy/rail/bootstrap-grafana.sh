#!/bin/sh
# One-shot: provision the read-only rail datasource and the rail dashboard.
#
# The Grafana service bind-mounts /etc/grafana/provisioning read-only, so a rail
# file cannot be mounted into it from an overlay. Both objects are created
# through the API, which keeps the platform mount untouched and is idempotent:
# the datasource is looked up by UID, the dashboard is posted with overwrite.
set -eu

: "${GRAFANA_URL:?}"
: "${GRAFANA_USER:?}"
: "${GRAFANA_PASSWORD:?}"
: "${RAIL_READER_PASSWORD:?}"
: "${RAIL_POSTGIS_HOST:?}"

uid="openegiz-rail"
url="$GRAFANA_URL/api/datasources/uid/$uid"

i=0
status=""
while [ "$i" -lt 40 ]; do
  status=$(curl --silent --output /dev/null --write-out '%{http_code}' \
    --user "$GRAFANA_USER:$GRAFANA_PASSWORD" "$url" || true)
  if [ "$status" = "200" ] || [ "$status" = "404" ]; then
    break
  fi
  i=$((i + 1))
  sleep 3
done

if [ "$status" = "200" ]; then
  echo "rail-grafana: datasource $uid already exists"
elif [ "$status" = "404" ]; then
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
  created=$(printf '%s' "$body" | curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
    --user "$GRAFANA_USER:$GRAFANA_PASSWORD" \
    -X POST -H 'Content-Type: application/json' --data-binary @- "$GRAFANA_URL/api/datasources")
  case "$created" in
    200|201) echo "rail-grafana: created datasource $uid" ;;
    *) echo "rail-grafana: datasource POST returned $created" >&2; exit 1 ;;
  esac
else
  echo "rail-grafana: Grafana did not answer (last status ${status:-none})" >&2
  exit 1
fi

if [ -f /rail-dashboard.json ]; then
  body=$(printf '{"dashboard":%s,"overwrite":true,"message":"rail bootstrap"}' "$(cat /rail-dashboard.json)")
  imported=$(printf '%s' "$body" | curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
    --user "$GRAFANA_USER:$GRAFANA_PASSWORD" \
    -X POST -H 'Content-Type: application/json' --data-binary @- "$GRAFANA_URL/api/dashboards/db")
  case "$imported" in
    200) echo "rail-grafana: imported dashboard rail-overview" ;;
    *) echo "rail-grafana: dashboard POST returned $imported" >&2; exit 1 ;;
  esac
fi
