# OPC UA Industrial Gateway Reference Example

Demonstrates bridging plant-floor OPC UA equipment into OpenEgiz without custom
Ditto protocol glue code:

```
opcua-simulator (asyncua, port 4840)
  -> telegraf-gateway (inputs.opcua -> outputs.mqtt plain-JSON)
  -> Mosquitto (devices/org.openegiz.opcua/pump-01/telemetry)
  -> Eclipse Ditto (mosquitto-plain-json-source-connection -> merge /features)
  -> TimescaleDB (telemetry table) & Grafana
```

## Quickstart

Start OpenEgiz (Dev Profile or Production Profile), then start the OPC UA
Reference Example:

```bash
make up          # or: make up-prod
make example-opcua
```

Verify Telemetry is flowing into Ditto and the TimescaleDB `telemetry` table:

```bash
make verify-opcua-gateway
```

Stop the simulator and gateway (Twin and historical series remain):

```bash
make example-opcua-stop
```

See [docs/industrial-gateway.md](../../docs/industrial-gateway.md) for adapting
`deploy/compose/telegraf/telegraf-gateway.conf` to real OPC UA servers or
Modbus TCP PLCs.
