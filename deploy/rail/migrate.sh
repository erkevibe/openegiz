#!/bin/sh
# One-shot rail schema migration. Applies services/rail-geo/sql in order, then
# gives the least-privilege group roles a login and a password so Grafana and
# the rail services can use them. Safe to re-run: every migration is idempotent.
set -eu

: "${PGHOST:?}"
: "${PGUSER:=postgres}"
: "${PGDATABASE:=rail}"

export PGPASSWORD="${POSTGRES_PASSWORD:?}"

echo "rail-migrate: waiting for $PGHOST"
i=0
until pg_isready -q -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE"; do
  i=$((i + 1))
  [ "$i" -gt 60 ] && { echo "rail-migrate: database not ready" >&2; exit 1; }
  sleep 2
done

for file in 001_schema 002_roles 003_views; do
  echo "rail-migrate: applying $file"
  psql -v ON_ERROR_STOP=1 -q -f "/sql/$file.sql"
done

if [ "${RAIL_SEED:-0}" = "1" ]; then
  echo "rail-migrate: applying 004_seed_almaty"
  psql -v ON_ERROR_STOP=1 -q -f /sql/004_seed_almaty.sql
fi

# Roles are created as NOLOGIN groups. Deployment decides who may log in.
psql -v ON_ERROR_STOP=1 -q -v reader_password="${RAIL_READER_PASSWORD:-}" \
  -v ingest_password="${RAIL_INGEST_PASSWORD:-}" \
  -v api_password="${RAIL_API_PASSWORD:-}" <<'SQL'
ALTER ROLE rail_reader LOGIN PASSWORD :'reader_password';
ALTER ROLE rail_ingest LOGIN PASSWORD :'ingest_password';
ALTER ROLE rail_api LOGIN PASSWORD :'api_password';
SQL

echo "rail-migrate: done"
