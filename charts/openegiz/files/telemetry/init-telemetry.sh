#!/bin/sh
# Creates the normalized Telemetry schema (ADR-0009) in TimescaleDB.
#
# Single source of truth for Docker Compose (mounted from this chart into
# /docker-entrypoint-initdb.d) and the Helm chart (ConfigMap via .Files.Get).
# The image's entrypoint runs it once, on an empty data directory, as the
# superuser against $POSTGRES_DB. It runs in one transaction, so a failure
# leaves no partial schema (the healthcheck looks for telemetry_latest, which
# is created last). Every statement is idempotent, so it can also be re-run
# by hand with the same environment variables set.
#
# Environment:
#   POSTGRES_USER, POSTGRES_DB         set by the image entrypoint
#   TELEMETRY_WRITER_PASSWORD          password for openegiz_writer (Telegraf)
#   TELEMETRY_READER_PASSWORD          password for openegiz_reader (Grafana)
# Passwords are read with \getenv, so they never appear in process arguments.
set -eu

: "${TELEMETRY_WRITER_PASSWORD:?TELEMETRY_WRITER_PASSWORD is required}"
: "${TELEMETRY_READER_PASSWORD:?TELEMETRY_READER_PASSWORD is required}"

psql -v ON_ERROR_STOP=1 --no-psqlrc --single-transaction \
  --username "${POSTGRES_USER:-postgres}" --dbname "${POSTGRES_DB:-openegiz}" <<'SQL'
\getenv writer_password TELEMETRY_WRITER_PASSWORD
\getenv reader_password TELEMETRY_READER_PASSWORD
-- Keep role DDL (which carries passwords) out of the server log.
SET LOCAL log_statement = 'none';
SET LOCAL log_min_error_statement = 'panic';

CREATE EXTENSION IF NOT EXISTS timescaledb;

-- One Telemetry Record per measured feature property per Twin Event.
-- Exactly one value_* column is set, so numeric and string Telemetry never
-- collide on a type.
CREATE TABLE IF NOT EXISTS public.telemetry (
  time       timestamptz      NOT NULL,
  thing_id   text             NOT NULL,
  feature    text             NOT NULL,
  parent     text,
  unit       text,
  value_num  double precision,
  value_str  text,
  value_bool boolean,
  CONSTRAINT telemetry_one_value CHECK (num_nonnulls(value_num, value_str, value_bool) = 1)
);
SELECT create_hypertable('public.telemetry', by_range('time', INTERVAL '7 days'), if_not_exists => TRUE);
CREATE INDEX IF NOT EXISTS telemetry_thing_feature_time_idx
  ON public.telemetry (thing_id, feature, time DESC);
-- One feature across many Twins (thing_id LIKE 'prefix%' or a parent
-- filter), as in the Example Mine fleet panels.
CREATE INDEX IF NOT EXISTS telemetry_feature_time_idx
  ON public.telemetry (feature, time DESC);
CREATE INDEX IF NOT EXISTS telemetry_parent_time_idx
  ON public.telemetry (parent, time DESC) WHERE parent IS NOT NULL;

-- Roles. NOLOGIN owner of the latest-value trigger function, so the
-- function runs with exactly the privileges it needs and not as superuser.
SELECT 'CREATE ROLE openegiz_latest_owner NOLOGIN'
  WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'openegiz_latest_owner') \gexec
SELECT 'CREATE ROLE openegiz_writer LOGIN'
  WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'openegiz_writer') \gexec
SELECT 'CREATE ROLE openegiz_reader LOGIN'
  WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'openegiz_reader') \gexec
SELECT format('ALTER ROLE openegiz_writer PASSWORD %L', :'writer_password') \gexec
SELECT format('ALTER ROLE openegiz_reader PASSWORD %L', :'reader_password') \gexec

-- Last observed value of every (thing_id, feature): 3D Scene and status
-- queries read it without scanning history. It is the newest record by
-- time (a later arrival wins a tie); deleting a feature on the Twin does not
-- remove its row here.
CREATE TABLE IF NOT EXISTS public.telemetry_latest (
  thing_id   text             NOT NULL,
  feature    text             NOT NULL,
  time       timestamptz      NOT NULL,
  parent     text,
  unit       text,
  value_num  double precision,
  value_str  text,
  value_bool boolean,
  PRIMARY KEY (thing_id, feature)
) WITH (fillfactor = 80);
GRANT SELECT, INSERT, UPDATE ON public.telemetry_latest TO openegiz_latest_owner;
GRANT USAGE ON SCHEMA public TO openegiz_latest_owner;

CREATE OR REPLACE FUNCTION public.telemetry_latest_upsert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO public.telemetry_latest AS l
    (thing_id, feature, time, parent, unit, value_num, value_str, value_bool)
  VALUES
    (NEW.thing_id, NEW.feature, NEW.time, NEW.parent, NEW.unit,
     NEW.value_num, NEW.value_str, NEW.value_bool)
  ON CONFLICT (thing_id, feature) DO UPDATE SET
    time = EXCLUDED.time, parent = EXCLUDED.parent, unit = EXCLUDED.unit,
    value_num = EXCLUDED.value_num, value_str = EXCLUDED.value_str,
    value_bool = EXCLUDED.value_bool
  WHERE l.time <= EXCLUDED.time;
  RETURN NULL;
END
$$;
ALTER FUNCTION public.telemetry_latest_upsert() OWNER TO openegiz_latest_owner;
REVOKE ALL ON FUNCTION public.telemetry_latest_upsert() FROM PUBLIC;

DROP TRIGGER IF EXISTS telemetry_latest_upsert ON public.telemetry;
CREATE TRIGGER telemetry_latest_upsert AFTER INSERT ON public.telemetry
  FOR EACH ROW EXECUTE FUNCTION public.telemetry_latest_upsert();

-- Least privilege: Telegraf only appends, Grafana only reads. Nobody but
-- the two login roles may connect or create temporary tables.
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database()) \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO openegiz_writer, openegiz_reader', current_database()) \gexec
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO openegiz_writer, openegiz_reader;
-- Telegraf's postgresql output reads the table's columns before COPY.
GRANT SELECT, INSERT ON public.telemetry TO openegiz_writer;
GRANT SELECT ON public.telemetry, public.telemetry_latest TO openegiz_reader;
ALTER ROLE openegiz_reader SET default_transaction_read_only = on;
ALTER ROLE openegiz_reader SET statement_timeout = '60s';
ALTER ROLE openegiz_writer SET statement_timeout = '60s';
ALTER ROLE openegiz_writer SET idle_in_transaction_session_timeout = '60s';
SQL
