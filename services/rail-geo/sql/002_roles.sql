-- Least-privilege roles for the rail store (ADR-0014).
--
-- The roles are NOLOGIN groups. The deployment grants LOGIN and a password (or
-- membership in the group) to the actual service accounts, so a migration never
-- carries a secret. Run this file after 001_schema.sql and before the services
-- connect; re-running is safe.
--
--   rail_ingest  append evidence, read topology
--   rail_reader  read-only, used by the Grafana datasource
--   rail_api     read everything, maintain state and sensor inventory
--
-- Append-only is a grant decision, not a convention: rail_ingest has INSERT on
-- rail.observation and rail.observation_link and nothing else, and no role has
-- UPDATE or DELETE on them.

BEGIN;

SET LOCAL search_path = public;
SET LOCAL client_min_messages = warning;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rail_ingest') THEN
    CREATE ROLE rail_ingest NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rail_reader') THEN
    CREATE ROLE rail_reader NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rail_api') THEN
    CREATE ROLE rail_api NOLOGIN;
  END IF;
END
$$;

COMMENT ON ROLE rail_ingest IS
  'Append-only writer for rail.observation and rail.observation_link; reads topology but never state.';
COMMENT ON ROLE rail_reader IS
  'Read-only role for Grafana and read models. Cannot write any rail table.';
COMMENT ON ROLE rail_api IS
  'Reads everything; may append to rail.wagon_state_history and maintain rail.sensor.';

-- Database-level access. The rail store is a dedicated instance (ADR-0014), so
-- PUBLIC loses CONNECT and only the three roles plus the owner can attach.
DO $$
BEGIN
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO rail_ingest, rail_reader, rail_api',
                 current_database());
END
$$;

REVOKE ALL ON SCHEMA rail FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA rail FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA rail FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA rail FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- rail_ingest
-- ---------------------------------------------------------------------------

GRANT USAGE ON SCHEMA rail TO rail_ingest;
GRANT INSERT ON rail.observation, rail.observation_link TO rail_ingest;
-- Column-level SELECT so INSERT ... RETURNING event_id works without exposing
-- the evidence columns to the writer.
GRANT SELECT (event_id) ON rail.observation TO rail_ingest;
GRANT SELECT ON rail.track, rail.track_edge, rail.track_node,
                rail.station, rail.sensor TO rail_ingest;

-- ---------------------------------------------------------------------------
-- rail_reader
-- ---------------------------------------------------------------------------

GRANT USAGE ON SCHEMA rail TO rail_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA rail TO rail_reader;

ALTER ROLE rail_reader SET default_transaction_read_only = on;
ALTER ROLE rail_reader SET statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- rail_api
-- ---------------------------------------------------------------------------

GRANT USAGE ON SCHEMA rail TO rail_api;
GRANT SELECT ON ALL TABLES IN SCHEMA rail TO rail_api;
GRANT INSERT, UPDATE ON rail.wagon_state_history TO rail_api;
GRANT INSERT, UPDATE ON rail.sensor TO rail_api;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA rail TO rail_api;

ALTER ROLE rail_api SET statement_timeout = '60s';
ALTER ROLE rail_api SET idle_in_transaction_session_timeout = '60s';

-- ---------------------------------------------------------------------------
-- Writer timeouts
-- ---------------------------------------------------------------------------

ALTER ROLE rail_ingest SET statement_timeout = '30s';
ALTER ROLE rail_ingest SET idle_in_transaction_session_timeout = '30s';

-- ---------------------------------------------------------------------------
-- Objects created by later migrations
-- ---------------------------------------------------------------------------

-- 003_views.sql runs as the same owner, so the read models created there are
-- covered by these defaults and inherit SELECT for the two readers.
ALTER DEFAULT PRIVILEGES IN SCHEMA rail
  GRANT SELECT ON TABLES TO rail_reader, rail_api;
ALTER DEFAULT PRIVILEGES IN SCHEMA rail
  GRANT SELECT ON SEQUENCES TO rail_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA rail
  GRANT USAGE, SELECT ON SEQUENCES TO rail_api;

COMMIT;
