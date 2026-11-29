# OpenEgiz Python SDK & CLI

Minimal, dependency-light Python SDK and CLI for interacting with OpenEgiz:

- **HTTP client (`OpenEgizClient`):** Uses only the Python standard library (`urllib`) to manage Twin Types, Twins, and Policies via the versioned Extended API (`/api/v1/*`) and Eclipse Ditto (`/api/2/*`).
- **MQTT Telemetry publisher (`TelemetryPublisher`):** Publishes plain-JSON Telemetry to `devices/<namespace>/<name>/telemetry` by default (preserving feature names on partial single-feature updates), with optional `--ditto-protocol` support for legacy `telemetry/#` envelopes.

## Installation

```bash
# HTTP client + CLI only (zero third-party dependencies)
pip install ./sdk/python

# With MQTT Telemetry publishing (adds paho-mqtt>=2.0)
pip install "./sdk/python[mqtt]"
```

## Quick examples

### Python API

```python
from openegiz import MqttConfig, OpenEgizClient, TelemetryPublisher

client = OpenEgizClient(extended_api_url="http://127.0.0.1:8085")
client.upsert_type("org.openegiz:pump-type", {
    "policyId": "default:basic_policy",
    "attributes": {"name": "Centrifugal Pump"},
    "features": {"temperature": {"properties": {"value": 0}}},
})
client.instantiate_type("org.openegiz:pump-type", "org.openegiz:pump-01")

with TelemetryPublisher(MqttConfig(host="127.0.0.1", port=1883)) as pub:
    # Partial single-feature plain-JSON update (preserves sibling features)
    pub.publish("org.openegiz:pump-01", {"temperature": 42.5})
```

### CLI

```bash
python -m openegiz policies list
python -m openegiz twins list
python -m openegiz telemetry publish org.openegiz:pump-01 --data '{"temperature": 42.5}'
```
