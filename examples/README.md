# Reference Examples

Four self-contained industrial Reference Examples ship with OpenEgiz to demonstrate and verify end-to-end Telemetry ingestion (plain-JSON and OPC UA via Telegraf), Twin state management via the Python SDK, geospatial Capability Overlays (PostGIS + Martin), time-series history in the TimescaleDB `telemetry` table, and Grafana dashboards:

| Example | What it demonstrates | Command |
|---|---|---|
| [mine/](mine/) | **Example Mine**: open-pit haul cycle (excavator, two haul trucks, crusher) using the Python SDK + plain-JSON Telemetry and Grafana dashboard | `make example-mine` |
| [oven/](oven/) | **Example Oven**: minimal two-oven electrical Telemetry publisher using the Python SDK + plain-JSON Telemetry over MQTT | `make generate-data` |
| [opcua/](opcua/) | **Example OPC UA**: simulated industrial pump (`asyncua`) bridged by the Telegraf OPC UA / Modbus gateway overlay into plain-JSON MQTT | `make example-opcua` |
| [hydro/](hydro/) | **Example Hydro**: Kazakhstan 3D hydropower atlas on the Geospatial Capability Overlay (PostGIS + Martin MVT), EN/ҚАЗ 3D portal, 68-plant validation, SWOT Blind Zones, and live seasonal Twin simulation | `make example-hydro` |

The Python examples share [`requirements.txt`](requirements.txt) and the lightweight [`sdk/python`](../sdk/python/) package:

```bash
python3 -m venv examples/.venv
examples/.venv/bin/pip install -r examples/requirements.txt
examples/.venv/bin/pip install --no-deps ./sdk/python
```

By default, all examples target the Docker Compose stack (`MQTT_PORT=1883`, `DITTO_URL=http://localhost:8080`, credentials from `deploy/compose/.env`).
