---
status: accepted
---

# Normalized Telemetry schema on TimescaleDB

OpenEgiz stores Telemetry history as **Telemetry Records** in one TimescaleDB hypertable, `telemetry`, and queries it with standard PostgreSQL SQL through Grafana's built-in PostgreSQL datasource (UID `openegiz-telemetry`). This replaces InfluxDB 2, the flattened `mqtt_consumer` measurement, and every Flux query. It supersedes the InfluxDB parts of [ADR-0003](0003-self-contained-helm-chart.md) and [ADR-0004](0004-two-profile-security-and-offline-independence.md); their topology, profile, and offline rules still apply to the new store.

## Schema

Telegraf reads every Twin Event from `openegiz/twin/events/#` as raw JSON. A Starlark processor ([`normalize-twin-events.star`](../../charts/openegiz/files/telemetry/normalize-twin-events.star)) turns each event into one Telemetry Record per measured feature property. [`init-telemetry.sh`](../../charts/openegiz/files/telemetry/init-telemetry.sh) creates the schema. Both files live in the Helm chart and are mounted by Compose, so the two deployment methods cannot drift.

| Column | Type | Meaning |
|---|---|---|
| `time` | `timestamptz` | The Twin Event's timestamp, or Telegraf's receive time if the event has none |
| `thing_id` | `text` | Twin ID, for example `org.openegiz:oven-01` |
| `feature` | `text` | Feature ID, for example `temperature` (see naming below) |
| `parent` | `text`, nullable | The Twin's `attributes._parents` (several parents are joined with `,`) |
| `unit` | `text`, nullable | The property's `unit`, such as `°C`, `kW`, or `bar` |
| `value_num` | `double precision`, nullable | Numeric value |
| `value_str` | `text`, nullable | String value. Arrays are stored as JSON text |
| `value_bool` | `boolean`, nullable | Boolean value |

Exactly one `value_*` column is set in each record, so numeric and string Telemetry for the same feature never collide on a type. The index `(thing_id, feature, time DESC)` serves the usual "one feature of one Twin over a time range" query. Chunks span 7 days.

Normalization rules:

- A scalar `properties.value` of feature `F` becomes feature `F`. Any other property path below `properties` is appended with `/`, so `properties.quality` gives `F/quality`, an object-valued `properties.value.x` gives `F/value/x`, and `properties.pos.x` gives `F/pos/x`. Ditto forbids `/` in feature IDs and JSON keys, so the mapping is reversible and never collides with a real feature.
- A `unit` string applies to its sibling `value` subtree. On a node without `value`, it applies to all children of that node. A `timestamp` at the `properties` root or next to a `value` is source metadata and is not stored. NUL characters are removed from strings because PostgreSQL `text` cannot store them.
- If the event does not carry a unit, as with a plain-JSON merge patch that only sets `value`, the unit comes from the Twin's current state. The `mosquitto-target` connection adds `features/*/properties/unit` to each event as `extraFields`, so units defined on the Twin or its Twin Type appear in every record.
- Events at any depth (`/`, `/features`, `/features/F`, `/features/F/properties`, and `/features/F/properties/...`) produce the same records. Created, modified, and merged events are stored. Deletions, attribute-only changes, `desiredProperties`, live messages, and `null` values produce nothing.

`telemetry_latest` holds the **last observed** record for each `(thing_id, feature)`: the newest by `time`, with a later arrival winning a tie. A row-level insert trigger on `telemetry` keeps it up to date. 3D Scenes, status tables, and sparklines read the current value from it without scanning history. It is not the Twin's current state. Deleting a feature or a Twin in Ditto leaves its last row in place, so queries that must hide stale rows should filter on `time` or on the Twin IDs they show. Ditto is the source of truth for current state. At the expected volume (tens of Twins, about 1 Hz per feature), the per-row upsert costs one small index update. A statement-level trigger with a transition table would batch this, but TimescaleDB does not reliably support transition tables on hypertables, so we did not use one.

Roles provide least privilege. `openegiz_writer` (Telegraf) can only insert into and read `telemetry`. `openegiz_reader` (Grafana) can only select from both tables, defaults to read-only transactions, and has a 60 s statement timeout. The trigger function runs as the `NOLOGIN` role `openegiz_latest_owner`, which can write only `telemetry_latest`, with `search_path = pg_catalog, pg_temp` and schema-qualified names. `PUBLIC` has no `CONNECT`, `TEMP`, or `CREATE` rights. The `postgres` superuser is used only for initialization and administration. The init script runs in one transaction and reads passwords with `\getenv`, so they never appear in process arguments. A `CHECK` constraint enforces exactly one `value_*` column per record.

## Query surface

These queries are written in PostgreSQL SQL with Grafana macros:

```sql
-- One feature of one Twin (time series panel)
SELECT time, value_num AS "temperature"
FROM telemetry
WHERE thing_id = 'org.openegiz:oven-01' AND feature = 'temperature' AND $__timeFilter(time)
ORDER BY time;

-- One feature across Twins, one series per Twin, downsampled to the panel interval
SELECT time_bucket('$__interval', time) AS time, thing_id AS metric, last(value_num, time) AS value
FROM telemetry
WHERE thing_id LIKE 'org.openegiz.mine:truck-%' AND feature = 'speed' AND $__timeFilter(time)
GROUP BY 1, 2 ORDER BY 1;

-- Current value and unit of every feature of a Twin (status, sparkline header, 3D Scene)
SELECT feature, coalesce(value_num::text, value_str, value_bool::text) AS value, unit, time
FROM telemetry_latest WHERE thing_id = 'org.openegiz:oven-01';
```

## Storage engine evaluation

We evaluated TimescaleDB 2.32.1 on PostgreSQL 17 (`timescale/timescaledb:2.32.1-pg17`) and InfluxDB 3 Core 3.12.3 (`influxdb:3.12.3-core`). Both ran on the same arm64 host with a 512 MiB container limit and loaded the same synthetic normalized data. The time-boxed benchmark is summarized in [Benchmark](#benchmark).

| Criterion | TimescaleDB | InfluxDB 3 Core |
|---|---|---|
| Official `linux/amd64` + `linux/arm64` images | Yes | Yes |
| Query language | PostgreSQL SQL, plus `time_bucket`, `first`, `last`, and other TimescaleDB functions | SQL (DataFusion) and InfluxQL |
| Grafana 12 datasource | Built-in PostgreSQL datasource with a TimescaleDB mode, SQL code editor, and visual query builder (GA) | Built-in InfluxDB datasource in SQL mode over Flight SQL (gRPC) |
| Telegraf output | `outputs.postgresql` with explicit columns | `outputs.influxdb_v2` (v2 write API compatibility) |
| Long time ranges on one node | No engine-imposed limit | Higher-generation Parquet compaction is Enterprise-only. Core's `--query-file-limit` (default 432 files) rejects or slows long-range history queries |
| Typed values | Fixed column types; numeric and string use separate columns | Fixed field types per table; separate fields needed as well |
| Latest-value table, roles, read-only Grafana user | Trigger-maintained table, standard PostgreSQL roles | Last-value cache. Core has an operator token and named admin tokens, but no scoped read-only database tokens |
| Backup and restore | `pg_dump` / `pg_restore`, or a volume snapshot of a stopped instance | Stopped instance or consistent snapshot, or InfluxData's ordered object-store copy procedure |
| Offline Bundle | One pinned image, no runtime downloads | One pinned image, no runtime downloads |
| License | TimescaleDB Community image (Timescale License for its non-Apache features). Self-hosting is free; offering it as a hosted DBaaS is not | MIT / Apache-2.0 |

### Benchmark

Both engines held the same 4.32 M normalized rows: 50 Twins × 10 features (8 numeric with units, 2 strings), one sample every 10 s for 24 h. Each ran alone on an arm64 host under `--memory 512m`, with default settings. Full method, commands, and verbatim errors are in [the benchmark notes](../notes-timeseries-benchmark.md).

| 512 MiB limit | TimescaleDB 2.32.1-pg17 | InfluxDB 3 Core 3.12.3 |
|---|---|---|
| Idle / peak during load / after queries (MiB) | 37 / 173 / 165, no swap | 32 / 512 (at the cap) + 152 swap / 502 + 152 swap |
| Without swap | Not needed | OOM-killed during the 24 h load. It loaded only with `--wal-files-per-snapshot 30`, then four of the five queries OOM-killed it. The largest set that passed every query was 6 h (1.08 M rows), at 511 MiB |
| Load (COPY / line protocol, one client) | 16.6 s | 215.9 s (client-paced, not its maximum) |
| Disk | 1.9 GB (1.0 GB WAL), 29 MB table after columnstore compression | 343 MB (316 MB WAL) |
| Q1 latest per feature, one Twin (ms) | 0.4 | 43.1 |
| Q2 one feature, one Twin, 1 h raw (ms) | 0.7 | 12.0 |
| Q3 one feature, 50 Twins, 24 h in 5 min buckets (ms) | 409 (56 compressed) | 35.7 |
| Q4 latest of every feature, all Twins (ms) | 5.3 | Failed 5/5: `Resources exhausted: Memory Exhausted while SpillPool`. A `GROUP BY` rewrite took 45 ms |
| Q5 one feature, one Twin, 24 h raw (ms) | 4.0 | 29.1 |
| Restart persistence | Yes | Yes |
| arm64 image size | 1.74 GB | 0.46 GB |

TimescaleDB stayed within a third of its limit and answered the dashboard and 3D Scene query shapes (Q1, Q2, Q4, Q5) in single-digit milliseconds. InfluxDB 3 Core was faster at the wide aggregate (Q3), but needed swap to hold one day of this data within the quickstart budget and could not run the latest-value query. TimescaleDB's costs are a larger image (more Offline Bundle space) and more disk for WAL and uncompressed chunks.

## Decision

We adopt **TimescaleDB**. Both engines publish official amd64 and arm64 images and work offline, but only TimescaleDB served the benchmark within the 512 MiB budget without swap. The other deciding factors are the Grafana integration (the most mature SQL datasource in Grafana, with a query builder for dashboard authors), unrestricted long-range history queries on a single node, standard PostgreSQL roles for a read-only Grafana user, and portable SQL and tooling (`psql`, `pg_dump`). The PostgreSQL datasource lets the Example Mine's status tables and 3D Scene queries pivot with ordinary `GROUP BY ... FILTER` instead of the Flux `pivot()` pattern.

## Considered Options

- **InfluxDB 3 Core**: Rejected. In the benchmark it needed swap to hold one day of Telemetry under 512 MiB and failed the latest-value query. Core omits compaction, which is reserved for InfluxDB 3 Enterprise, and its query file limit makes multi-week dashboard ranges unreliable on a single node. It has no read-only tokens, so Grafana would hold an admin credential. It would still be the closest engine for existing InfluxDB operators.
- **Stay on InfluxDB 2 with InfluxQL instead of Flux**: Rejected. InfluxDB 2 is in maintenance, and InfluxQL over the v1 compatibility API would still need the flattened, regex-filtered field names.
- **TimescaleDB `-oss` (Apache-2.0-only) image**: Not chosen for now. It lacks columnstore compression and SkipScan, which long-lived edge deployments will want. The schema uses only Apache-2.0 features (hypertables, `time_bucket`, `first`/`last`), so a fresh deployment can use the `-oss` tag instead. For an existing database, use `pg_dump` and `pg_restore` rather than swapping the image in place.
- **One table per feature or a wide table per Twin**: Rejected. New features would require schema changes, and dashboards would depend on the column layout of each Twin Type.
- **A `property` column instead of `F/P` feature names**: Rejected. Every query would need an extra filter for the common `properties.value` convention.

## Consequences

- No Flux remains. Dashboards, smoke tests, Reference Examples, and 3D Scene documentation use SQL on `openegiz-telemetry`.
- Telemetry is stored with explicit `thing_id`, `feature`, `parent`, and `unit` dimensions. The fields `originator`, `correlationId`, and `idSimulationRun`, which the flattened layout stored as tags, are no longer recorded.
- Compose (Dev and Production Profiles) and Helm run the same pinned `timescale/timescaledb:2.32.1-pg17` image with a persistent volume. The Production Profile publishes no database port (Compose) and uses a `ClusterIP` Service only (Helm), as required by ADR-0004.
- Upgrading from v2.0.0 is a breaking storage change. History stays in the old InfluxDB volume, which can be exported (see [MIGRATION.md](../../MIGRATION.md)). There is no automatic backfill.
- The `openegiz-app` plugin and other consumers should read history from `telemetry` and current values from `telemetry_latest` through the `openegiz-telemetry` datasource. Neither the column names nor the feature naming rules may change without a new ADR.
