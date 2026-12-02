# Changelog

This file records notable changes to OpenEgiz. It follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Normalized Telemetry schema ([ADR-0009](docs/adr/0009-normalized-telemetry-on-timescaledb.md)). Each Twin Event becomes Telemetry Records in the TimescaleDB table `telemetry`, with explicit `thing_id`, `feature`, `parent`, and `unit` dimensions and typed `value_num`, `value_str`, and `value_bool` columns. The latest value of each feature is kept in `telemetry_latest`.
- Units defined on a Twin are attached to every record, including plain-JSON updates that carry only a value.
- `scripts/migrate-influx-history.py` converts a v2.0.0 InfluxDB export into the new schema.
- Twin detail page streams live Twin state from Eclipse Ditto (SSE through Grafana's plugin proxy, polling fallback) and shows Telemetry history sparklines per numeric feature.
- Guided Twin Type -> Twin creation wizard with resumable creation steps.
- "Connect a device" drawer with plain-JSON MQTT, Python SDK, and CLI snippets for each Twin; payload-mapping status and an in-browser payload preview on the Connections page.
- English, Russian, and Kazakh interface, with a plugin-scoped language override for Kazakh (ADR-0008).
- First-party glTF/three.js 3D Scene panel `openegiz-gltf-panel` in the Plugin Bundle, with declarative Twin bindings, click-to-select, and a sample Pump Station dashboard (ADR-0007). The Unity panel stays available.
- Browser E2E suite for these flows with screenshots for review.
- Per-User OIDC Auth Mode for the Production Profile in Compose and Helm ([ADR-0010](docs/adr/0010-per-user-oidc-and-ditto-policy-enforcement.md)): Grafana signs users in through an OIDC provider, the new Identity Proxy (a Go backend datasource in the app plugin package) forwards each user's token to Ditto and the Extended API, and Ditto enforces group-based Policies per user. Includes the optional Keycloak Reference IdP, group-based Policy templates, OIDC smoke checks and a two-user browser E2E.
- Extended API OIDC mode (`OIDC_ENABLED`): verifies access tokens against the issuer's keys and calls Ditto with the caller's token.
- Reusable Geospatial Capability Overlay (`deploy/compose/docker-compose.geo.yml` and `docker-compose.geo.prod.yml`) adding PostGIS 17-3.5 and Martin 0.16.0 MVT vector tile serving ([ADR-0011](docs/adr/0011-composable-capability-overlays-and-geo-stack.md)).
- OpenEgiz Hydro Reference Example (`examples/hydro/`, `make hydro-data`, `make example-hydro`, `make e2e-hydro`): Kazakhstan hydropower screening pipeline across 194,036 BOKU/Hydro4U river segments and 68 HP:CA existing plants, 60 fps 3D MapLibre atlas + synced CAD longitudinal profile, 68-plant ground-truth validation lab and NASA SWOT Hydrocron satellite audit / Blind Zone overlay, parametric Three.js 3D gorge cutaway with 12-month seasonal What-If pre-feasibility calculator and H–Q turbine envelopes, live Digital Twin promotion + 365-day seasonal MQTT simulator (`org.openegiz.hydro:*`), and bilingual EN/ҚАЗ interface (`#84`–`#91`).

### Changed

- **Breaking:** TimescaleDB 2.32 (PostgreSQL 17) replaces InfluxDB 2 in the Dev and Production Profiles and in the Helm chart. Grafana uses the PostgreSQL datasource `openegiz-telemetry`, and the Example Mine dashboard, the 3D Scene guide, and the smoke tests use SQL. No Flux remains. See the [migration guide](MIGRATION.md).
- Telegraf writes as an insert-only role, and Grafana reads as a read-only role.
- The Grafana app plugin ID is now `openegiz-app` (was `ertis-opentwins-app`). See the [upgrade steps](MIGRATION.md#grafana-app-plugin-id-ertis-opentwins-app--openegiz-app) (ADR-0006).
- Ditto Connections (the Connections page and the `dittodevops` proxy route) now require the Grafana Admin role in both Auth Modes; Editors no longer see them.

### Security

- Ditto nginx no longer forwards a client-supplied `x-ditto-pre-authenticated` header from its unauthenticated locations. A crafted path (`..%2F` into `/api/2/connections`) could otherwise reach Ditto as the `ditto` service subject without credentials through the Production Profile's `/ditto/*` route. nginx also rejects that name in query strings and only skips Basic auth for a real `Bearer` scheme. Existing Compose stacks must recreate `ditto-nginx` after upgrading (`up -d --force-recreate ditto-nginx`), because Compose does not restart a container for a changed mounted file.
- Ditto's built-in `google` token issuer is disabled in every profile, so Google-signed tokens no longer authenticate at Ditto.

## [2.0.0] - 2026-11-25

### Added

- Production Profile for Compose with Caddy HTTPS, authenticated MQTT, and an optional MQTTS listener.
- Self-contained Helm v3 chart with TLS Ingress support, externally managed credentials, and persistent storage for 3D Scenes.
- Tag-driven releases with multi-architecture Extended API and Plugin Bundle images and an OCI Helm chart.
- Checksum-verified Offline Bundle export and restore for Docker, containerd, and k3s.
- Example Mine and Example Oven Reference Examples, plus English deployment, security, and migration guides.

### Changed

- Adopted the Extended API into the repository and packaged the Grafana plugins in a reproducible Plugin Bundle.
- Pinned the upgraded stack, including Eclipse Ditto 3.8, MongoDB 8.0, and Grafana 12.
- Changed the Twin Event topic prefix and InfluxDB organization to `openegiz` and the Grafana datasource UID to `openegiz-influxdb`. See the [migration guide](MIGRATION.md) for the v2 breaking changes.

### Removed

- Legacy Helm subcharts, host-specific defaults, and educational material. The [v1 archive](https://github.com/openegiz-io/openegiz-v1-archive/tree/v1.0.4) preserves the historical snapshot.

[Unreleased]: https://github.com/openegiz-io/openegiz/compare/v2.0.0...main
[2.0.0]: https://github.com/openegiz-io/openegiz/releases/tag/v2.0.0
