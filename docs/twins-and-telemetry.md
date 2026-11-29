# Twins and Telemetry

This guide uses the [Example Oven](../examples/oven/) Twin IDs. Start the [Dev Profile](docker-compose.md#dev-profile), or replace the URLs and credentials with those for your deployment.

## Create a Twin

In Grafana, open **OpenEgiz → Twins → New twin** and choose Policy `default:basic_policy`. When using the Ditto HTTP API directly, the resource path uses the Ditto term `things`.

```bash
. deploy/compose/.env
curl --fail-with-body -u "ditto:$DITTO_PASSWORD" \
  -X PUT -H 'Content-Type: application/json' \
  --data '{"policyId":"default:basic_policy","attributes":{"name":"Oven 01"}}' \
  "http://localhost:$DITTO_PORT/api/2/things/org.openegiz:oven-01"
```

Use a Policy to control which subjects can read or write the Twin. A Twin Type is a reusable definition of the attributes and features shared by a class of Twins.

## Publish Telemetry

Send a [Ditto protocol](https://eclipse.dev/ditto/protocol-overview.html) command to an MQTT topic under `telemetry/#`, such as `telemetry/oven-01`. The message's `topic` field identifies the Twin and operation in Ditto.

```json
{
  "topic": "org.openegiz/oven-01/things/twin/commands/modify",
  "path": "/features",
  "value": {
    "temperature": { "properties": { "value": 182.5, "unit": "°C" } },
    "power_kw": { "properties": { "value": 3.2, "unit": "kW" } }
  }
}
```

Publish the JSON with your MQTT client or use `make generate-data` to create the Example Oven Twins and stream Telemetry. The `/features` operation replaces the whole features object, so include each feature that should remain. Every Twin Event path — a whole-`features` modify, a single-property merge, or a `/features/F/properties/value` update — is stored the same way: one record per feature, named after the feature, with the unit attached even when the update carries only a value.

Connect to `localhost:1883` without authentication in the Dev Profile. For the Production Profile, use the broker credentials and the configured TCP or TLS listener. See the [Compose](docker-compose.md#production-profile) and [Helm](kubernetes.md#production-profile) instructions.

## Read current state and history

- Read the latest features in the OpenEgiz app or `GET /api/2/things/org.openegiz:oven-01/features` on the Ditto API.
- Subscribe to `openegiz/twin/events/org.openegiz/oven-01` for Twin Events.
- In Grafana, select the provisioned `openegiz-telemetry` datasource (PostgreSQL on TimescaleDB). History is in the `telemetry` table with the columns `time`, `thing_id`, `feature`, `parent`, `unit`, `value_num`, `value_str`, and `value_bool`; `telemetry_latest` holds the latest record per Twin and feature. For example:

  ```sql
  SELECT time, value_num AS temperature
  FROM telemetry
  WHERE thing_id = 'org.openegiz:oven-01' AND feature = 'temperature' AND $__timeFilter(time)
  ORDER BY time
  ```

  Allow for Telegraf's 10-second flush interval.

See the [Example Mine](../examples/mine/) for multiple Twins and a provisioned dashboard, or run `make smoke` to check the complete pipeline.
