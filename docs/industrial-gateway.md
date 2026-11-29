# Plain-JSON Telemetry & Industrial Gateway (OPC UA / Modbus)

OpenEgiz v2.1 adds a plain-JSON Telemetry ingestion path alongside the existing
Eclipse Ditto protocol connection (`telemetry/#`), plus an optional Telegraf
gateway overlay for polling OPC UA and Modbus TCP equipment.

## 1. Plain-JSON Telemetry Path

Both Docker Compose (`deploy/compose/init/setup.sh`) and the Helm chart
(`charts/openegiz/templates/init-job.yaml`) automatically provision:

- `mosquitto-source-connection` — legacy Ditto protocol on `telemetry/#` (preserved for full v2.0.0 backward compatibility)
- `mosquitto-plain-json-source-connection` — plain-JSON JavaScript payload mapper on `devices/+/+/telemetry`

### Topic & Payload Format

Publish any flat or structured JSON object to:

```
devices/<namespace>/<thing-name>/telemetry
```

Examples for Twin `org.openegiz:pump-01` (topic `devices/org.openegiz/pump-01/telemetry`):

```json
{"temperature_c": 48.5}
```

```json
{"temperature_c": 48.5, "pressure_bar": {"value": 4.2, "unit": "bar"}}
```

### Partial Single-Feature Updates

The JavaScript payload mapper translates each message into an Eclipse Ditto
`merge` command (`things/twin/commands/merge`, `path: "/features"`,
`content-type: application/merge-patch+json`):

- Sibling features on the Twin are preserved without resending them.
- Ditto emits a `things.events:merged` Twin Event with `/features` structure, so
  Telegraf flattens fields as `value_<feature>_properties_value` in InfluxDB
  (preventing single-property updates from collapsing into a generic `value`
  field).

## 2. Optional Telegraf Gateway Overlay (OPC UA & Modbus)

The overlay at `deploy/compose/docker-compose.gateway.yml` runs the same pinned
multi-arch Telegraf image as the core stack (`docker.io/library/telegraf:1.40.3-alpine`)
and automatically uses anonymous MQTT in the Dev Profile or `MQTT_USERNAME` /
`MQTT_PASSWORD` in the Production Profile.

```bash
# Dev Profile
docker compose -f deploy/compose/docker-compose.yml \
  -f deploy/compose/docker-compose.gateway.yml up -d

# Production Profile (authenticated MQTT)
docker compose -f deploy/compose/docker-compose.yml \
  -f deploy/compose/docker-compose.prod.yml \
  -f deploy/compose/docker-compose.gateway.yml up -d
```

Edit `deploy/compose/telegraf/telegraf-gateway.conf` (or set `OPCUA_ENDPOINT`,
`OPCUA_NAMESPACE`, `OPCUA_THING_NAME`) to point at your plant-floor OPC UA
endpoint, or uncomment the `[[inputs.modbus]]` block to poll Modbus TCP
holding registers.

## 3. Simulated OPC UA Reference Example

To verify the full OPC UA -> Telegraf -> MQTT -> Ditto -> InfluxDB loop locally
without physical hardware:

```bash
make up
make example-opcua
make verify-opcua-gateway
```
