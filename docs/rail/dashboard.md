# Rail Overview dashboard

`deploy/rail/grafana/rail-dashboard.json` is the provisioned model of the
`rail-overview` dashboard (uid `rail-overview`) for the operator surface
described in [ADR-0012](../../adr/0012-rail-ui-inside-grafana.md).

## What it shows

A read-only snapshot of the rail layer: wagons with an open projected state,
their status, track, chainage, confidence and open conflicts; sensor health and
24h detection volume; observation volume per hour; coverage gaps per track; and
anonymous detections awaiting identity resolution. Every panel reads the
read-only PostgreSQL datasource `openegiz-rail` (`rail_reader`, database `rail`);
no panel writes.

SQL targets these read models and tables:

- `rail.v_wagon_current` — wagons, confirmed count, conflicts count
- `rail.v_sensor_health` — sensor inventory and recent activity
- `rail.v_coverage_segment` — per-track detections and gap class
- `rail.observation` — hourly volume and unidentified detections

The views are the ones created by `services/rail-geo/sql/003_views.sql`; they
already carry their own 24h windows, so no template variables or transformations
are needed. The Wagons and Sensors tables are deliberately **not** filtered by
the dashboard time range: they are snapshots, and stale wagons and dead sensors
must stay visible even when they fall outside the selected window. Only the two
`rail.observation` panels apply `$__timeFilter`.

## Import

`deploy/rail/bootstrap-grafana.sh` runs as the one-shot `rail-grafana` Compose
service. It creates the datasource if it is missing and then posts this file,
wrapped as `{"dashboard": <json>, "overwrite": true}`, to
`POST /api/dashboards/db`. The file is mounted into that container at
`/rail-dashboard.json` by `deploy/rail/docker-compose.rail.yml`.

## Changing it

Edit the JSON, keep it a complete dashboard model (uid, title, panels, no
`__inputs`), and re-run the bootstrap job so Grafana receives the new version:

```bash
docker compose -f deploy/compose/docker-compose.yml \
               -f deploy/rail/docker-compose.rail.yml \
               up -d --force-recreate rail-grafana
```

`overwrite: true` replaces the dashboard with that uid; manual edits made in the
Grafana UI are lost on the next run. Panel ids stay unique and sequential, and
`gridPos` rectangles must not overlap (24-column grid).

## Bucketing note

The rail store is `postgis/postgis:16-3.4` with `timescaledb: false` on the
datasource, so `time_bucket()` is not available. The volume panel therefore uses
`date_trunc('hour', observed_at)` and is titled "Observations per hour". If the
store ever gains TimescaleDB, switching back is one line —
`time_bucket('15 minutes', observed_at)` — and the panel title should follow.
