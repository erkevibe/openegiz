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
# rail_core is the ingestion service identity: it appends evidence and reads the
# window it needs, so it is a member of both the ingest and the reader groups.
psql -v ON_ERROR_STOP=1 -q <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rail_core') THEN
    CREATE ROLE rail_core NOLOGIN;
  END IF;
END $$;
GRANT rail_ingest, rail_reader, rail_api TO rail_core;
SQL

psql -v ON_ERROR_STOP=1 -q -v reader_password="${RAIL_READER_PASSWORD:-}" \
  -v ingest_password="${RAIL_INGEST_PASSWORD:-}" \
  -v api_password="${RAIL_API_PASSWORD:-}" \
  -v core_password="${RAIL_CORE_PASSWORD:-}" <<'SQL'
ALTER ROLE rail_reader LOGIN PASSWORD :'reader_password';
ALTER ROLE rail_ingest LOGIN PASSWORD :'ingest_password';
ALTER ROLE rail_api LOGIN PASSWORD :'api_password';
ALTER ROLE rail_core LOGIN PASSWORD :'core_password';
SQL

echo "rail-migrate: done"
