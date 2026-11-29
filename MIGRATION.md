# Migration guide

## Migrate from OpenEgiz v2.0.0 to v2.1

v2.1 renames the Grafana app plugin ID to `openegiz-app` (see [below](#grafana-app-plugin-id-ertis-opentwins-app--openegiz-app)) and replaces InfluxDB 2 and Flux with TimescaleDB and a normalized Telemetry schema ([ADR-0009](docs/adr/0009-normalized-telemetry-on-timescaledb.md)). Twins, Policies, Twin Types, MQTT topics, and Grafana's own data are unchanged. Telemetry history is not moved automatically. The v2.0.0 InfluxDB volume stays on disk until you delete it, and you can export it and optionally import it into the new schema as described below.

### What changed

| Contract | v2.0.0 | v2.1 |
|---|---|---|
| Time-series store | InfluxDB 2 (`influxdb` service or StatefulSet), organization `openegiz`, bucket `default` | TimescaleDB (`timescaledb` service or StatefulSet), database `openegiz` |
| Schema | Measurement `mqtt_consumer`, tag `thingId`, fields such as `value_temperature_properties_value`, units as unrelated fields | Table `telemetry` with columns `time`, `thing_id`, `feature`, `parent`, `unit`, `value_num`, `value_str`, `value_bool`, plus `telemetry_latest` |
| Query language | Flux | PostgreSQL SQL with Grafana macros |
| Grafana datasource | `openegiz-influxdb` (InfluxDB, Flux) | `openegiz-telemetry` (PostgreSQL). The old datasource is deleted at startup |
| Compose credentials (`deploy/compose/.env`) | `INFLUXDB_ADMIN_PASSWORD`, `INFLUXDB_TOKEN`, `INFLUXDB_PORT` | `TIMESCALEDB_PASSWORD`, `TELEMETRY_WRITER_PASSWORD`, `TELEMETRY_READER_PASSWORD`, `TIMESCALEDB_PORT`. `make up` appends the missing keys and keeps the old ones |
| Helm credentials | `influxdb-admin-password`, `influxdb-token` | `timescaledb-password`, `telemetry-writer-password`, `telemetry-reader-password` (values `credentials.timescaledbPassword`, `credentials.telemetryWriterPassword`, `credentials.telemetryReaderPassword`) |
| Twin Event enrichment | `extraFields=thingId,attributes/_parents,features/idSimulationRun/properties/value` | `extraFields=thingId,attributes/_parents,features/*/properties/unit` |
| Recorded tags | `originator`, `correlationId`, `idSimulationRun` | Not recorded |

### Upgrade

1. **Back up.** Take the usual MongoDB and Grafana backups. Note the v2.0.0 `INFLUXDB_TOKEN` from `deploy/compose/.env`, or the `influxdb-token` key of the Helm Secret.
2. **Update credentials for Helm.** Add the three new keys to your values file or `existingSecret` before running `helm upgrade`. The chart fails fast without them. Compose generates them on `make up` / `make up-prod`.
3. **Upgrade.** Use `make up` / `make up-prod` with Compose, or `helm upgrade` with Helm. Compose keeps the old `influxdb-data` and `influxdb-config` volumes as orphans. `make up` runs with `--remove-orphans`, which removes containers only, never volumes. A Helm upgrade deletes the InfluxDB StatefulSet but keeps its PersistentVolumeClaim (`data-<release>-influxdb-0`).
4. **Update your dashboards.** Change custom dashboards from `openegiz-influxdb` to `openegiz-telemetry` and rewrite their Flux queries as SQL. The provisioned Example Mine dashboard has already been converted. Common rewrites:

   | Flux | SQL |
   |---|---|
   | `filter(fn: (r) => r.thingId == "T" and r._field == "value_F_properties_value")` | `WHERE thing_id = 'T' AND feature = 'F' AND $__timeFilter(time)` |
   | `r.thingId =~ /^org\.openegiz\.mine:truck-/` | `thing_id LIKE 'org.openegiz.mine:truck-%'` |
   | `aggregateWindow(every: v.windowPeriod, fn: last)` grouped by Twin | `SELECT time_bucket('$__interval', time) AS time, thing_id AS metric, last(value_num, time) AS value ... GROUP BY 1, 2` |
   | `last()` + `pivot()` per Twin | `SELECT thing_id, max(value_num) FILTER (WHERE feature = 'F') AS "F" ... FROM telemetry_latest GROUP BY thing_id` |
   | String fields filtered with `types.isType(...)` | `value_str` |

5. **Update 3D Scene receivers.** Unity scenes that parse `value_<feature>_properties_value` keys now receive the column names chosen in the panel's SQL query (see the [3D Scene guide](docs/3d-scenes.md)).
6. **Verify.** Run `make smoke` or `make helm-smoke`. Both publish Ditto protocol and plain-JSON Telemetry and check the normalized records in TimescaleDB and through Grafana.

### Keep or import v2.0.0 history

The v2.0.0 data stays readable as long as its volume or PVC exists. Never open the original volume with a different InfluxDB version: a newer server rewrites the stored tokens on first start, and an older one erases them. Copy the volumes first, then read the copy with the image v2.0.0 shipped, `influxdb:2.7.12-alpine`. The Compose volumes are named `<project>_influxdb-data` and `<project>_influxdb-config` (by default with the `openegiz_` prefix):

```bash
. deploy/compose/.env   # INFLUXDB_TOKEN from v2.0.0
for v in data config; do
  docker volume create "openegiz-v20-influxdb-$v"
  docker run --rm -v "openegiz_influxdb-$v:/from:ro" -v "openegiz-v20-influxdb-$v:/to" \
    docker.io/library/alpine:3.22.2 cp -a /from/. /to/
done
docker run -d --name openegiz-influx-v20 \
  -v openegiz-v20-influxdb-data:/var/lib/influxdb2 -v openegiz-v20-influxdb-config:/etc/influxdb2 \
  docker.io/library/influxdb:2.7.12-alpine
# Wait until "docker exec openegiz-influx-v20 influx ping" succeeds, then:
docker exec openegiz-influx-v20 influx backup /tmp/v20-backup --token "$INFLUXDB_TOKEN"
docker cp openegiz-influx-v20:/tmp/v20-backup ./influxdb-v20-backup   # archive this
docker exec openegiz-influx-v20 influx query --org openegiz --token "$INFLUXDB_TOKEN" --raw \
  'from(bucket: "default") |> range(start: 0) |> filter(fn: (r) => r._measurement == "mqtt_consumer")' \
  > influx-v20.csv
docker rm -f openegiz-influx-v20
```

For Kubernetes, snapshot or clone the retained PVC and run the same `influx` commands with `influxdb:2.7.12-alpine` in a temporary pod that mounts the clone. For large histories, export one month at a time by changing `range()`.

To import the export into the new schema, convert it and copy it into `telemetry`. The `telemetry_latest` trigger runs on these inserts as well:

```bash
python3 scripts/migrate-influx-history.py influx-v20.csv > telemetry-v20.csv
docker compose -p openegiz -f deploy/compose/docker-compose.yml exec -T timescaledb \
  psql -U postgres -d openegiz \
  -c "\copy telemetry (time, thing_id, feature, parent, unit, value_num, value_str, value_bool) FROM STDIN WITH (FORMAT csv, HEADER true)" \
  < telemetry-v20.csv
```

The converter maps each `value_<feature>_properties_value` field to feature `<feature>` and each `value_<feature>_properties_<property>` field to `<feature>/<property>`. Matching `..._properties_unit` fields become the `unit` of the value recorded at the same time. v2.0.0 stored a single-property update under the generic field `value`, which does not record the feature name. The converter skips those points and reports how many it skipped. Delete the old volumes (`docker volume rm openegiz_influxdb-data openegiz_influxdb-config`) or the PVC only after you have archived and verified the backup.

### Grafana app plugin ID: `ertis-opentwins-app` → `openegiz-app`

| Contract | v2.0.0 | v2.1 |
|---|---|---|
| App plugin ID | `ertis-opentwins-app` | `openegiz-app` |
| App pages | `/a/ertis-opentwins-app/...` | `/a/openegiz-app/...` |
| Plugin proxy routes | `/api/plugin-proxy/ertis-opentwins-app/{ditto,dittodevops,extended}/...` | `/api/plugin-proxy/openegiz-app/{ditto,dittodevops,extended}/...` |
| Unity 3D Scene panel | `ertis-unity-panel` | Unchanged; the new glTF 3D Scene panel is `openegiz-gltf-panel` |

Grafana keys app settings, navigation, and proxy routes by plugin ID, so the old ID stops resolving after the upgrade. One-time steps:

1. **Compose and Helm with the shipped provisioning: nothing to do.** The Plugin Bundle installs `openegiz-app`, deletes a stale `ertis-opentwins-app` directory from the plugins volume, and the provisioning file (`deploy/compose/grafana/provisioning/plugins/openegiz-app.yaml`, or the Helm `grafana` ConfigMap) enables the new ID with the Ditto and Extended API settings. Run `make up` / `make up-prod` or `helm upgrade` as usual, then `make smoke` / `make helm-smoke`.
2. **Custom provisioning or `grafana.ini`.** Replace `ertis-opentwins-app` with `openegiz-app` in your `apps:` provisioning (`type:`), `[plugins] allow_loading_unsigned_plugins`, and `[navigation.app_sections]`, and add the new glTF 3D Scene panel `openegiz-gltf-panel` to `allow_loading_unsigned_plugins`.
3. **Settings entered in the UI.** If you configured the app on its Config page instead of provisioning it, open **Administration → Plugins → OpenEgiz → Configuration** and enter the Ditto and Extended API URLs and credentials again; Grafana does not carry them over to the new ID.
4. **Links and scripts.** Update bookmarks, dashboard links, and scripts that call `/a/ertis-opentwins-app` or `/api/plugin-proxy/ertis-opentwins-app`. Dashboards that use the Unity panel need no change.
5. **Leftover settings row (optional).** Grafana keeps the old, now unused, `ertis-opentwins-app` row in its `plugin_setting` table. It is harmless; delete it with `DELETE FROM plugin_setting WHERE plugin_id = 'ertis-opentwins-app';` if you want a clean database.

Run these steps in the same maintenance window as the Telemetry storage upgrade above.

## Migrate from OpenEgiz v1.x to v2.0.0

Use a new v2 deployment alongside v1. The [read-only v1 archive](https://github.com/openegiz-io/openegiz-v1-archive/tree/v1.0.4) contains the old deployment and examples. The v2 chart is a new chart with different resource names, services, and storage. Treat the move as a data migration and keep the old deployment available until verification is complete.

### Before you start

1. Record the v1 versions, credentials, endpoints, MQTT clients, and datasource settings. Take database backups or consistent volume snapshots. Export Grafana dashboards, your Ditto Policies and Twin documents, connection settings, and any 3D Scene files. List all Twin IDs using paginated Ditto searches and export each Twin and each referenced Policy. Store the exports and secrets securely.
2. Decide which Twin IDs should stay the same. If changing any IDs or namespaces, prepare a mapping for dashboards, historical tags, Telemetry publishers, Twin references, and 3D Scene object names.
3. Start v2 with new volumes or in a new Kubernetes namespace. If running Compose alongside the old stack on the same host, pick free host ports and an independent Compose project or use a separate host. See [Compose](docs/docker-compose.md) or [Kubernetes](docs/kubernetes.md).

### What changed

| Contract | v1.x | v2.0.0 |
|---|---|---|
| MQTT Twin Events | `opentwins/#` | `openegiz/#` for Twin Events and `telemetry/#` for incoming commands |
| InfluxDB organization | `opentwins` | `openegiz` with bucket `default` |
| Grafana InfluxDB datasource UID | `opentwins-influxdb` in Compose or the UID assigned by legacy Grafana | `openegiz-influxdb` |
| Grafana plugin identifiers | `ertis-opentwins-app`, `ertis-unity-panel` | Same IDs, shipped by the Plugin Bundle |
| Helm | Legacy `opentwins` chart and host-oriented NodePorts | `openegiz` Helm v3 chart, release-derived names, ClusterIP Services and optional TLS Ingress |
| Compose ingress | Ditto and scene servers on separate local ports | Production overlay under `deploy/compose/` routes Ditto under `/ditto` and scene files under `/build` through Caddy |
| Integrations | Optional legacy Hono, Kafka, Kafka-ML, and Hermes components | Use the MQTT and HTTP interfaces for v2 integrations |

### Move state and switch clients

1. **Policies and Twins.** Review old Policy subjects against the v2 identities, including `nginx:ditto` for the default Telemetry connection. Restore custom Policies with the Ditto v2 Policies API first, then create the Twins with their `policyId` through the Ditto Things API. Preserve writable attributes and features and omit server-managed fields from the input. Leave the new baseline `default:basic_policy` and generated MQTT connections in place unless you intentionally customize them. Recreate custom connection settings with the v2 URLs and credentials.
2. **Telemetry history.** Export old series in a format that preserves timestamps, measurement names, fields, and tags such as `thingId`. Import to the v2 `openegiz` organization and the appropriate bucket, normally `default`. Validate counts, time ranges, and sample points in Grafana. A restored v1 InfluxDB volume can still contain the old organization and token. Use an isolated restore to retrieve or migrate that data. To reuse MongoDB data files directly, first upgrade them using MongoDB's supported major-version sequence.
3. **Grafana and 3D Scenes.** Import custom dashboards and update datasource UIDs, bucket names, and Twin ID filters. Copy the scene files into `build/` for Compose or upload them to the Kubernetes PVC using the [3D Scene guide](docs/3d-scenes.md). Update external scene file URLs to the new endpoints.
4. **Publishers and subscribers.** Point publishers at the new broker and set MQTT authentication for the Production Profile. Switch subscribers and downstream rules to `openegiz/#`. Update direct Ditto HTTP and WebSocket URLs. For normal Grafana access use its provisioned proxy.
5. **Verify and cut over.** Run `make smoke` for Compose or `make helm-smoke` for Kubernetes. Check migrated Twin IDs, Policies, historical queries, dashboards, and scenes. Pause writes for the final export or delta transfer, then switch producers, consumers, and user-facing DNS together. Preserve the v1 volumes and backups until the v2 deployment has been accepted. For rollback, redirect clients to v1 and account for any writes that occurred after the cutover.

An Offline Bundle archives deployable artifacts. Runtime state, configuration, and credentials need their own backups.
