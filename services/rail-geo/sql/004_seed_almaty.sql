-- Demo topology near Almaty, mirroring examples/rail/network.geojson: one
-- 1.99 km line, two stations, one yard, four segments and three sensors.
-- Coordinates, station codes and chainage values come from that fixture;
-- this file does not edit it.
--
-- The fixture labels its four segments with track_id KZ-ALM-T101..T104 and
-- measures chainage along the line (Almaty-2 sits at 1600.7 m). This schema
-- stores the line as one rail.track with a single chainage origin and the four
-- segments as rail.track_edge rows in running order, so a fixture segment id
-- maps to an edge sequence. rail-core rewrites observation.track_id to the
-- canonical track after snapping.
--
-- The seed is idempotent: rows are matched on their natural keys and skipped
-- when they already exist, and length_m is recomputed from the geometry on
-- every run. Re-running never overwrites edited rows; drop the schema to
-- re-seed from scratch.
--
-- Node and edge ids are fixed small integers for readability. The sequences are
-- advanced to max(id) at the end so later imports do not collide. In a database
-- that already holds a real topology, ids 1-5 may be taken: the demo rows are
-- then skipped and the edges attach to the existing nodes.

BEGIN;

SET LOCAL search_path = public;
SET LOCAL client_min_messages = warning;

INSERT INTO rail.track (id, network_code, name, geometry, chainage_origin_m, calibration_state)
VALUES (
  'KZ-ALM-L1',
  'KZ-ALM',
  'Almaty-1 - Almaty-2 - Zhetysu depot',
  ST_GeogFromText('SRID=4326;LINESTRING(76.9000 43.2000, 76.9050 43.2030, 76.9090 43.2070, 76.9140 43.2100, 76.9180 43.2120)'),
  0,
  'uncalibrated'
)
ON CONFLICT (id) DO NOTHING;

-- Display names follow the brief (Almaty-1, Almaty-2, Zhetysu depot); the
-- fixture uses Almaty A, Almaty B and Almaty yard 1 for the same codes.
INSERT INTO rail.station (code, name, kind, geometry, polygon)
VALUES
  ('ST-ALM-A', 'Almaty-1', 'station',
   ST_GeogFromText('SRID=4326;POINT(76.9000 43.2000)'), NULL),
  ('ST-ALM-B', 'Almaty-2', 'station',
   ST_GeogFromText('SRID=4326;POINT(76.9140 43.2100)'), NULL),
  ('YD-ALM-01', 'Zhetysu depot', 'depot',
   ST_GeogFromText('SRID=4326;POINT(76.9180 43.2120)'),
   ST_GeogFromText('SRID=4326;POLYGON((76.9170 43.2115, 76.9190 43.2115, 76.9190 43.2125, 76.9170 43.2125, 76.9170 43.2115))'))
ON CONFLICT (code) DO NOTHING;

-- Graph vertices named by the fixture: station boundaries at both stations,
-- junctions where the segment geometry changes direction, buffer stop at the
-- yard throat.
INSERT INTO rail.track_node (id, track_id, kind, geometry)
VALUES
  (1, 'KZ-ALM-L1', 'station_boundary', ST_GeogFromText('SRID=4326;POINT(76.9000 43.2000)')),
  (2, 'KZ-ALM-L1', 'junction',         ST_GeogFromText('SRID=4326;POINT(76.9050 43.2030)')),
  (3, 'KZ-ALM-L1', 'junction',         ST_GeogFromText('SRID=4326;POINT(76.9090 43.2070)')),
  (4, 'KZ-ALM-L1', 'station_boundary', ST_GeogFromText('SRID=4326;POINT(76.9140 43.2100)')),
  (5, 'KZ-ALM-L1', 'buffer_stop',      ST_GeogFromText('SRID=4326;POINT(76.9180 43.2120)'))
ON CONFLICT (id) DO NOTHING;

INSERT INTO rail.track_edge (id, track_id, seq, from_node, to_node, geometry, allowed_direction)
VALUES
  (1, 'KZ-ALM-L1', 1, 1, 2,
   ST_GeogFromText('SRID=4326;LINESTRING(76.9000 43.2000, 76.9050 43.2030)'),
   'both'),
  (2, 'KZ-ALM-L1', 2, 2, 3,
   ST_GeogFromText('SRID=4326;LINESTRING(76.9050 43.2030, 76.9090 43.2070)'),
   'both'),
  (3, 'KZ-ALM-L1', 3, 3, 4,
   ST_GeogFromText('SRID=4326;LINESTRING(76.9090 43.2070, 76.9140 43.2100)'),
   'both'),
  (4, 'KZ-ALM-L1', 4, 4, 5,
   ST_GeogFromText('SRID=4326;LINESTRING(76.9140 43.2100, 76.9180 43.2120)'),
   'both')
ON CONFLICT (id) DO NOTHING;

-- Three of the simulator's six sources, at the chainage the fixture declares.
-- The sensor point is interpolated from the track so the inventory and the
-- geometry cannot drift apart.
INSERT INTO rail.sensor (id, type, name, geometry, track_id, chainage_m,
                         coverage_radius_m, vendor, installed_at, health, last_seen)
SELECT v.id, v.type, v.name,
       ST_LineInterpolatePoint(t.geometry::geometry,
                               least(v.chainage_m / ST_Length(t.geometry), 1.0::double precision))::geography,
       t.id, v.chainage_m, v.radius,
       'Demo Devices', v.installed_at, v.health, v.last_seen
  FROM rail.track t
  CROSS JOIN (VALUES
    ('rfid-alm-a-01', 'rfid', 'Almaty-1 approach RFID',
     120.0::double precision, 40.0::double precision,
     timestamptz '2025-06-01 00:00:00+00', 'ok', now() - interval '2 hours'),
    ('cam-alm-b-01', 'cv', 'Almaty-2 platform camera',
     1560.0::double precision, 80.0::double precision,
     timestamptz '2025-05-20 00:00:00+00', 'degraded', now() - interval '26 hours'),
    ('scale-yard-01', 'weight', 'Zhetysu yard scale',
     1750.0::double precision, 25.0::double precision,
     timestamptz '2025-07-15 00:00:00+00', 'ok', now() - interval '10 minutes')
  ) AS v(id, type, name, chainage_m, radius, installed_at, health, last_seen)
 WHERE t.id = 'KZ-ALM-L1'
ON CONFLICT (id) DO NOTHING;

-- Derived measurements: track and edge length from the imported geometry.
-- Chainage comes from the fixture, which is why calibration_state stays
-- uncalibrated.
UPDATE rail.track t
   SET length_m = round(ST_Length(t.geometry)::numeric, 1)::double precision
 WHERE t.id = 'KZ-ALM-L1';

UPDATE rail.track_edge e
   SET length_m = round(ST_Length(e.geometry)::numeric, 1)::double precision
 WHERE e.track_id = 'KZ-ALM-L1';

SELECT setval(pg_get_serial_sequence('rail.track_node', 'id'),
              (SELECT coalesce(max(id), 1) FROM rail.track_node));
SELECT setval(pg_get_serial_sequence('rail.track_edge', 'id'),
              (SELECT coalesce(max(id), 1) FROM rail.track_edge));

COMMIT;
