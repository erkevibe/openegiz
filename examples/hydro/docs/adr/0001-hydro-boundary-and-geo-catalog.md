---
status: accepted
---

# Hydro Reference Example boundary and Geospatial Capability Overlay usage

OpenEgiz Hydro lives as a self-contained Reference Example under `examples/hydro/` (started via `make example-hydro`) layered on top of OpenEgiz's reusable **Geospatial Capability Overlay** (`docker-compose.geo.yml`, [ADR-0011](../../../docs/adr/0011-composable-capability-overlays-and-geo-stack.md)). River Segments (~194,000 rows across Kazakhstan) and synthesized Candidate Sites live in PostGIS and are served at 60 fps as MVT vector tiles through Martin; only Existing Plants and user-promoted Candidate Sites become Twins in Eclipse Ditto.

## Considered Options

- **Ingest all ~194,000 River Segments as Ditto Twins**: Rejected. River Segments are static geospatial inventory, not live assets; storing hundreds of thousands of non-telemetry documents in Ditto degrades search and violates the Twin domain model.
- **Serve ~194,000 River Segments directly as raw GeoJSON from Python without PostGIS/Martin**: Rejected for the interactive map runtime. Raw GeoJSON forces coarse simplification or browser lag at national scale; composing PostGIS and Martin via ADR-0011 gives smooth vector tiling across all zoom levels while showcasing OpenEgiz's modular architecture.
- **Write pipeline outputs only to PostGIS with no intermediate local artifact**: Rejected. A two-phase offline-build pipeline (reproducible fetch/optimization -> compact local SQLite/GeoPackage artifact -> idempotent PostGIS load on `make example-hydro`) keeps offline CI tests in `make lint` and standalone R&D workflows fast and Docker-free while respecting ADR-0004.
- **Include GRASS GIS DEM routing in v1**: Deferred. The 2026 BOKU Central Asia dataset already provides pre-computed river topology, elevations, slopes, and discharges for 194,036 Kazakhstan segments; GRASS GIS (`r.green.hydro`) can be composed later as an additional analytical stage on top of PostGIS if custom raster DEM routing is needed.
- **Grafana-only UI without a dedicated Hydro Portal**: Rejected. Country-wide 3D terrain exploration, synced longitudinal river profiles, interactive Three.js parametric site cutaways, 68-plant validation plots, pre-feasibility sliders, and one-click Twin promotion exceed Grafana's panel model. Grafana instead focuses on live operational Telemetry dashboards (`Example Hydro`) and Twin management in `openegiz-app`.

## Consequences

- `make example-hydro` composes the core OpenEgiz stack + `docker-compose.geo.yml` (PostGIS + Martin) + `deploy/compose/docker-compose.example-hydro.yml` (data loader, Hydro Portal, Twin setup, seasonal simulator, and Grafana dashboard).
- Promoted Candidate Sites reuse the standard OpenEgiz path (`MQTT -> Ditto -> Telegraf -> TimescaleDB -> Grafana`) as planned-asset Twins, linked to their spatial catalog record by `thing_id`.
- Raw 98 MB external Zenodo datasets remain out of git; a compact offline fixture keeps `make lint` and unit/contract tests completely offline and reproducible.
