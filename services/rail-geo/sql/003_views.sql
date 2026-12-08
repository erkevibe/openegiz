-- Read models for the operator dashboards (Grafana SQL panels, ADR-0012).
--
-- These are ordinary views, not materialized views: they run on dashboard
-- refresh and rely on the indexes from 001_schema.sql. Every time window is
-- parameterless (now() - 24 hours) so Grafana panels need no variables, and
-- the thresholds in v_coverage_segment are provisional until the M3 coverage
-- analysis replaces them.
--
-- Run after 001_schema.sql and 002_roles.sql.

BEGIN;

SET LOCAL search_path = public;
SET LOCAL client_min_messages = warning;

-- Current state per wagon. DISTINCT ON is a guard: the writer should keep at
-- most one open interval per wagon, but a dashboard must not duplicate a wagon
-- if a merge leaves two open rows for a moment.
CREATE OR REPLACE VIEW rail.v_wagon_current
WITH (security_invoker = true) AS
WITH current_state AS (
  SELECT DISTINCT ON (h.wagon_number)
         h.wagon_number,
         h.status,
         h.track_id,
         h.chainage_m,
         h.point,
         h.confidence,
         h.valid_from
    FROM rail.wagon_state_history h
   WHERE h.valid_to IS NULL
   ORDER BY h.wagon_number, h.valid_from DESC
),
contested AS (
  -- Detections from the last 24 hours that support this wagon and at least one
  -- other identified candidate at the same time. One count per observation.
  SELECT l.wagon_number, count(*)::integer AS conflicts_count
    FROM rail.observation_link l
   WHERE l.link_kind = 'identified'
     AND l.created_at > now() - interval '24 hours'
     AND EXISTS (
       SELECT 1
         FROM rail.observation_link o
        WHERE o.observation_id = l.observation_id
          AND o.link_kind = 'identified'
          AND o.wagon_number <> l.wagon_number
     )
   GROUP BY l.wagon_number
)
SELECT c.wagon_number,
       c.status,
       c.track_id,
       c.chainage_m,
       ST_Y(c.point::geometry) AS lat,
       ST_X(c.point::geometry) AS lon,
       c.confidence,
       c.valid_from AS last_seen,
       coalesce(k.conflicts_count, 0) AS conflicts_count
  FROM current_state c
  LEFT JOIN contested k ON k.wagon_number = c.wagon_number;

COMMENT ON VIEW rail.v_wagon_current IS
  'Latest projected state per wagon for the rail-map panel. last_seen is the start of the open interval; conflicts_count is contested detections in the last 24 hours.';

-- Observation density per track over a fixed 24h window. Gap classes:
--   blind  0 observations,   thin 1-9,   none 10 or more.
-- A thin 6 km demo line and a 60 km mainline are not comparable; the M3
-- analysis replaces these absolute counts with a per-kilometre threshold.
CREATE OR REPLACE VIEW rail.v_coverage_segment
WITH (security_invoker = true) AS
WITH tracks AS (
  SELECT t.id,
         coalesce(t.length_m,
                  round(ST_Length(t.geometry)::numeric, 1)::double precision) AS length_m
    FROM rail.track t
),
counts AS (
  SELECT o.track_id, count(*) AS observation_count
    FROM rail.observation o
   WHERE o.observed_at > now() - interval '24 hours'
     AND o.track_id IS NOT NULL
   GROUP BY o.track_id
)
SELECT t.id AS track_id,
       t.length_m,
       coalesce(c.observation_count, 0)::bigint AS observation_count,
       CASE
         WHEN coalesce(c.observation_count, 0) = 0 THEN 'blind'
         WHEN c.observation_count < 10 THEN 'thin'
         ELSE 'none'
       END AS gap_class
  FROM tracks t
  LEFT JOIN counts c ON c.track_id = t.id;

COMMENT ON VIEW rail.v_coverage_segment IS
  'Observations per track in the last 24 hours and the resulting gap class (none, thin, blind). length_m falls back to geometry length when the track has not been measured.';

-- Sensor inventory joined with recent activity. hours_since_seen is NULL until
-- the sensor reports for the first time; detections_24h counts observations by
-- source_id, so a sensor that reports under a different id shows zero.
CREATE OR REPLACE VIEW rail.v_sensor_health
WITH (security_invoker = true) AS
SELECT s.id,
       s.type,
       s.health,
       s.last_seen,
       round(EXTRACT(EPOCH FROM (now() - s.last_seen)) / 3600.0, 1) AS hours_since_seen,
       d.detections_24h
  FROM rail.sensor s
  LEFT JOIN LATERAL (
    SELECT count(*)::bigint AS detections_24h
      FROM rail.observation o
     WHERE o.source_id = s.id
       AND o.observed_at > now() - interval '24 hours'
  ) d ON true;

COMMENT ON VIEW rail.v_sensor_health IS
  'Sensor health and 24h detection volume for the coverage dashboard. A sensor with zero detections and a stale last_seen is a candidate blind spot.';

-- Explicit grants, because the views are created after 002_roles.sql ran its
-- blanket grant on the schema. Guarded so the file can be replayed alone.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rail_reader') THEN
    GRANT SELECT ON rail.v_wagon_current, rail.v_coverage_segment,
                    rail.v_sensor_health TO rail_reader;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rail_api') THEN
    GRANT SELECT ON rail.v_wagon_current, rail.v_coverage_segment,
                    rail.v_sensor_health TO rail_api;
  END IF;
END
$$;

COMMIT;
