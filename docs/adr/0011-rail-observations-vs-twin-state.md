---
status: accepted
---

# Rail: split raw observations from Twin state

The rail project must answer "where is this wagon now, and how sure are we" from noisy, partial and contradictory sources: cameras, RFID readers, GNSS telemetry, track scales, DAS, X-Ray complexes, manual input and legacy КТЖ systems. OpenEgiz today has exactly one place to put data — a Twin feature and the `telemetry` hypertable that records every Twin Event. Using it as the observation store would mean one Ditto write per sensor event, no place for provenance, no way to keep an unconfirmed detection, and one row per scalar property in `telemetry`.

The numbers make the choice for us. A camera at a sorting station can emit thousands of detections per hour; the КТЖ fleet is on the order of 10^5 wagons. A per-event Twin write would put Ditto's search index, MongoDB and Telegraf on the hot path of every detection, and no schema would carry `source`, `observed_at`, `confidence` or a media reference.

## Decision

Two separate stores with one direction of flow.

1. **Observations are append-only records in rail storage.** `rail-core` writes every normalized detection to a PostGIS-backed `observation` table (hypertable if available, plain partitioned table otherwise) plus the untouched raw payload in object storage. An observation is never updated or deleted by ingestion. It carries source identity, source reliability, observed time with a clock-quality marker, claimed wagon number with candidates, kinematics, location, evidence references and provenance.
2. **Ditto holds only the projection.** After fusion and identity resolution, `rail-core` publishes a *derived state* to the wagon Twin: `status`, `position`, `identity`, `last_seen`, `confidence`, `conflicts`. The projection is idempotent, versioned and safe to rebuild from observations at any time. A wagon Twin is a view, not a source of truth.
3. **The Twin projection is the only rail write path into OpenEgiz.** Nothing writes rail Twins except the projection writer in `rail-core`, identified as one MQTT client with its own Ditto Policy. Operator actions (confirm, reject, assign) arrive through `rail-api`, are appended as observations of type `manual`/`confirmation`, and reach the Twin the same way as any other observation.
4. **History of movement lives in rail storage**, not in `telemetry`. Grafana panels for rail read the rail datasource; the `openegiz-telemetry` datasource stays for genuine telemetry (temperature, mileage counters) coming from a wagon device.

## Consequences

- Rebuild is a first-class operation: drop the projection, replay observations, compare Twins. This is also the regression test for the fusion model.
- Two stores must be backed up together; a Twin without observations is a bug, and a consistency job must detect it.
- Grafana's generic `telemetry` view shows only the latest projected state per wagon. Movement history panels bind to the rail datasource, which needs its own read-only role.
- Ditto Policies now govern *state*, not evidence. Access to the underlying observation log is a separate grant, enforced by `rail-api`.
- The 200 000-Twin benchmark still matters for the projection, but it is no longer on the ingest path, which removes the main scaling risk from the architecture.
