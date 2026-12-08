---
status: accepted
---

# Rail: a separate PostGIS store for network topology and observations

Nothing in OpenEgiz is geographic. Ditto stores arbitrary JSON, so a coordinate can live in a feature, but there is no spatial index, no distance or containment query, no way to ask "which wagons are inside this polygon" or "which track segment is this point on". The `telemetry` table keeps `value_num`, `value_str` and `value_bool` only, so a position becomes two unrelated rows and every spatial query turns into application code.

The railway network is a graph with a linear reference system — track, kilometre and picket — and the entire product depends on snapping noisy detections onto it. That is a PostGIS problem, not a document-store problem.

## Decision

1. **A dedicated PostgreSQL 16 + PostGIS 3.4 instance** (`postgis/postgis:16-3.4`, already pinned in the deployment) holds:
   - `rail.track`, `rail.track_node`, `rail.track_edge`: the directed network graph with geometry and a calibrated linear reference (chainage);
   - `rail.station`, `rail.polygon`: stations, depots, yards and operator polygons;
   - `rail.sensor`, `rail.sensor_coverage`: sensor inventory and its coverage geometry;
   - `rail.observation`: append-only detections with a geography point, a snapped track reference and evidence pointers;
   - `rail.wagon_state_history`: the movement timeline derived from fused observations.
2. **The `openegiz` TimescaleDB instance is untouched.** No extension is assumed in `timescale/timescaledb:2.32.1-pg17`; rail geometry never lands there. This keeps upstream image pins valid and makes the rail store independently backupable and restorable.
3. **Access is role-separated**: `rail_ingest` (insert observations), `rail_reader` (read-only, used by the Grafana datasource), `rail_api` (read/write state, no schema changes). Migrations run as an owner role from a one-shot job, in the same style as the existing `init` service.
4. **Geometry is authoritative in the rail store, not in Twins.** A Twin carries `track_id`, `chainage_m` and a rounded coordinate for display; queries about space go to PostGIS.
5. **Tiles and clusters are produced by `rail-geo`**, not by Grafana. It exposes MVT endpoints through the Identity Proxy or the PostgreSQL datasource, depending on the spike result.

## Considered options

- **PostGIS inside the existing TimescaleDB container**: rejected while the pinned image does not ship the extension. Revisit if upstream switches to `timescaledb-ha`, which would save one container.
- **MongoDB (Ditto's own store) for observations**: rejected — no spatial index, no SQL, and it would put rail history inside the platform's private storage.
- **A time-series-only store with application-side geospatial logic**: rejected; snapping, coverage and polygon queries would be reimplemented in every service.

## Consequences

- One more stateful service to back up, monitor and license-review. Acceptable: КТЖ deployments are on-prem and already run PostgreSQL.
- Two databases means two migration chains and a hard rule that no rail transaction spans both. Cross-store consistency is eventual and verified by a reconciliation job.
- Network topology needs a calibration procedure per region — importing track geometry is not the same as calibrating chainage.
