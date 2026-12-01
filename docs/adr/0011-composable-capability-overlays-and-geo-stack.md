---
status: accepted
---

# Composable Capability Overlays and Geospatial Stack

OpenEgiz stays domain-agnostic at its core (Eclipse Ditto, Mosquitto, Telegraf, TimescaleDB, Extended API, Grafana, and the 3D Scene server) and composes specialized third-party or domain software onto the platform through optional **Capability Overlays**—following the pattern established by the Industrial Gateway overlay (`docker-compose.gateway.yml`) and the Per-User OIDC overlays (`docker-compose.oidc.yml`, `docker-compose.keycloak.yml`). The first domain infrastructure overlay built under this pattern is the reusable **Geospatial Capability Overlay** (`docker-compose.geo.yml`), which adds a dedicated PostGIS database and a Martin MVT vector tile server for geospatial Twin catalogs and high-density vector maps.

## Capability Overlay contract

Every Capability Overlay must satisfy three rules so external software composes cleanly without fragmenting operations or security:

1. **Multi-arch reproducible images (`Offline Bundle` parity, ADR-0004)**: Every upstream container image is pinned to an exact `x.y.z` tag supporting both `linux/amd64` and `linux/arm64`. When an upstream project lacks an official multi-arch image (such as upstream `postgis/postgis`, which publishes `linux/amd64` only), OpenEgiz builds a minimal first-party multi-arch image on an official pinned multi-arch base (`ghcr.io/openegiz-io/postgis:dev` locally, versioned on release), matching the Extended API and Plugin Bundle pattern (ADR-0002).
2. **Unified core Twin and Telemetry bus**: Live operational assets remain **Twins** in Eclipse Ditto, and time-series history continues to flow through MQTT -> Ditto -> Telegraf -> TimescaleDB (ADR-0009). Domain stores introduced by an overlay (spatial catalogs, vector geometries, rasters, optimization outputs) hold domain-specific data and link to core Twins by `thing_id` instead of stuffing static inventory into Ditto or modifying the `telemetry` schema.
3. **Deployment Profile isolation (ADR-0004)**: In the **Dev Profile**, overlay services bind to loopback (`127.0.0.1`) on non-conflicting ports (for example, PostGIS on `:5433` beside TimescaleDB on `:5432`, and Martin on `:3001`). In the **Production Profile**, overlay data stores and internal tile backends publish zero host ports; external browsers reach only reverse-proxied web portals and same-origin proxied tile/API routes.

## Considered Options

- **Replace core `timescaledb` with `timescaledb-ha` (TimescaleDB + PostGIS in one PostgreSQL container)**: Rejected for now. Joining geometry and `telemetry_latest` in a single database is convenient, but `timescaledb-ha` substantially increases the base image footprint for every non-geospatial deployment and reopens ADR-0009's tuned 512 MiB storage footprint. A separate PostGIS container in `docker-compose.geo.yml` keeps the core untouched and independently optional.
- **Keep spatial workloads inside single-use Reference Examples without a shared Geospatial Capability Overlay**: Rejected. Hydropower, mining, water distribution, power grids, and agriculture all share the same spatial storage and vector-tiling needs; placing PostGIS and Martin in a reusable overlay lets every geospatial Reference Example and production deployment build on the same foundation.
- **Use a third-party personal `arm64` PostGIS image instead of a first-party build**: Rejected. Relying on an unofficial individual Docker Hub repository weakens supply-chain guarantees and Offline Bundle provenance compared to a minimal first-party build layered on official multi-arch `postgres`.
- **Build a custom add-on registry CLI and full Helm subchart parity before shipping the first overlay**: Rejected as premature abstraction. Docker Compose overlays already compose cleanly and are validated statically by `check-compose-profiles.py`; Helm chart parity and Per-User OIDC integration for the Geo overlay will follow once the Compose contract is proven end-to-end.

## Consequences

- `docker-compose.geo.yml` is validated alongside existing overlays by `compose-pinned-images.sh` and `check-compose-profiles.py` in `make lint`.
- Reference Examples and user deployments can freely compose specialized software (PostGIS, Martin, future GRASS GIS or ML workers, and dedicated domain web portals) onto OpenEgiz while preserving core stability, Offline Bundle reproducibility, and Production Profile isolation.
- Core `timescaledb`, `init-telemetry.sh`, and ADR-0009 remain completely unchanged.
