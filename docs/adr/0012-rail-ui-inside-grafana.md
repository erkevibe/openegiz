---
status: accepted
---

# Rail: operator UI lives inside Grafana

The rail product needs a map-centric operator console: wagon search, a Twin card with provenance and conflicts, movement history playback, a sensor inventory and a coverage-gap analysis. Building a separate web application would duplicate authentication, provisioning, i18n and the whole deployment story, and would give КТЖ two places to log into.

Grafana 12 is already the operator surface of OpenEgiz, ships ru-RU and kk-KZ locales in the first-party app plugin, and — as established in [ADR-0010](0010-per-user-oidc-and-ditto-policy-enforcement.md) — is the only supported path for carrying a signed-in user's IdP token to a backend. The map therefore becomes a panel plugin and the entity pages become app plugin pages.

## Decision

1. **`rail-map` is a first-party Grafana panel plugin** in the same Plugin Bundle as `openegiz-app` and `openegiz-gltf-panel`. Rendering uses MapLibre GL JS; track, station, sensor and Twin layers are served as clustered GeoJSON and vector tiles by `rail-geo`, never as a full GeoJSON dump of the fleet.
2. **Entity pages are added to `openegiz-app`**: Wagons, wagon detail, Sensors, Coverage. They reuse the existing wizard/form/service patterns and add `rail` keys to `src/locales/{en-US,ru-RU,kk-KZ}/openegiz-app.json`.
3. **Reads go through a PostgreSQL datasource.** A dedicated Grafana datasource with a read-only role points at the rail database (PostGIS). Panels, variables and coverage charts use plain SQL. The datasource is provisioned, never created by hand.
4. **Writes go through `rail-api` behind the Identity Proxy.** `rail-api` is reached as a resource of the `openegiz-identity-datasource` backend (`rail/…`), which forwards the user's own access token. Per-user authorisation is enforced in `rail-api` against the IdP groups and in Ditto Policies against `oidc:group:*` subjects. No rail write path uses a shared credential.
5. **Unsigned plugin loading is explicit.** `rail-map` is added to `allow_loading_unsigned_plugins` in the Compose Grafana config, to `packaging/grafana-plugins/install-plugins.sh`, and to `verify_bundle.py`, following [ADR-0005](0005-first-party-grafana-app-plugin.md) and [ADR-0007](0007-gltf-3d-scene-panel.md).
6. **Live updates use Grafana Live**, fed by a small `rail-stream` bridge that subscribes to the MQTT projection topics. If the live channel proves unreliable at fleet scale, panels fall back to a configurable refresh interval — no separate websocket stack.

## Considered options

- **Standalone React/MapLibre application**: rejected for duplicated auth and deployment. Revisit only if Grafana's panel API blocks the map UX (deep links, timeline scrubbing) after the M0 spike.
- **A GeoJSON panel with client-side clustering only**: rejected above ~5 000 wagons; the browser cannot hold the fleet plus history.
- **A Grafana datasource plugin for rail**: rejected as unnecessary until SQL plus `rail-api` proves insufficient. Datasource backends are Go and cost more to build than a provisioned PostgreSQL datasource.

## Consequences

- The map cannot do client-side routing outside app pages; deep links to a wagon use app page query parameters.
- Panels must degrade gracefully when the tile service is unavailable: draw the wagon layer from clusters and a static track outline.
- Every rail UI change ships through the Grafana plugin build, which is slower than a standalone frontend. Budget for that in the release process.
