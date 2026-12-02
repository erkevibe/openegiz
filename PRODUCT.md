# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary users are hydrologists and hydropower project developers conducting pre-feasibility site screening, cascade analysis, and hydraulic/economic evaluation across Kazakhstan's river basins. They work on desktop and laptop screens (including `1440×900` and `1024×768` viewports) during engineering evaluation and stakeholder walkthroughs, requiring immediate access to live spatial and hydraulic data with zero authentication friction.

## Product Purpose

OpenEgiz Hydro Portal turns country-scale hydrological datasets into an interactive 3D engineering workspace for discovering, comparing, validating, and simulating run-of-river and diversion hydropower candidates across Kazakhstan. Success means an engineer can move seamlessly from national basin screening to a specific gorge's elevation profile, 3D diversion cutaway, seasonal hydrological What-If, ground-truth validation, and live Eclipse Ditto Digital Twin promotion inside one coherent tool.

## Positioning

Unlike static GIS atlases or spreadsheet pre-feasibility models, OpenEgiz Hydro unites dynamic-programming non-overlapping cascade optimization across 194,036 river segments, a 68-plant Central Asian ground-truth validation lab, NASA SWOT satellite observability & mountain blind-zone auditing, interactive parametric 3D gorge/turbine cutaways, and one-click promotion of any candidate site into a live telemetry-streaming Digital Twin (`PostGIS + Martin MVT + Eclipse Ditto + TimescaleDB + Grafana`).

## Operating Context

- **Core workflow:** Filter 13,629+ candidate sites by optimization profile (`max_sustainable_energy`, `min_lcoe`, `strict_boku_sustainable`), basin, capacity, net head, LCOE ceiling, risk class, and SWOT visibility → inspect 3D mountain terrain and river cascades → open longitudinal River Profile (CAD) → inspect Site Passport (Overview, 3D Cutaway & What-If, Digital Twin) → validate model accuracy against 68 real plants in Validation Lab → promote candidates to live Twins and test seasonal scenarios (`Normal 1.0x`, `Drought −30%`, `Wet +25%`).
- **Environment:** Runs locally or in Docker Compose (`openegiz-hydro-portal`, port `8088`/`8089`) backed by PostGIS + Martin MVT, with standalone SQLite and offline fixture modes.
- **Zero-gate entry:** No login, registration, or onboarding wall — users land directly on the live 3D Atlas.

## Capabilities and Constraints

- **Architecture & frontend stack:** Zero-build static ES modules (`examples/hydro/portal/static/`), MapLibre GL `4.7.1`, Three.js `0.149.0`, served by FastAPI/Python (`examples/hydro/portal/app.py`).
- **3D Atlas data & tiles:** External free 3D DEM (`raster-dem` Terrarium) and basemap/satellite tiles are permitted in live mode, with automatic graceful fallback when external tile servers are unreachable or headless WebGL is restricted (zero uncaught console/page errors).
- **3D map representation (user-confirmed):** Terrain-anchored diversion corridors and compact 3D head/power columns at powerhouse nodes, with vertical head-drop curtains reserved for focused/selected sites or explicit layer toggle.
- **Languages:** Strict **EN / ҚАЗ** bilingual parity across all UI labels, tooltips, charts, and 3D annotations (zero raw translation keys; no third UI language added in this scope).
- **Scientific honesty:** All LCOE, CAPEX, generation, and What-If outputs must carry clear pre-feasibility disclaimers grounded in the BOKU/Hydro4U + IRENA/Hydro4U + Kazakhstan RES auction reference tariff (`65 USD/MWh`) methodology; never fabricate commercial claims or live plant telemetry.
- **E2E invariants:** Unobstructed map viewport coverage `≥ 75%` default, `≥ 60%` with Site Passport open at `1440×900`, `≥ 55%` at `1024×768`; full `tests/e2e/hydro-e2e.mjs` pass.

## Brand Commitments

- **Product name:** `OpenEgiz Hydro` (keep `translate="no"`).
- **User-confirmed visual binding:** Light engineering-cartographic tone for primary workspace readability (while supporting satellite imagery and high-contrast 3D cutaway inspection).

## Evidence on Hand

- **Spatial & hydrological catalog:** `examples/hydro/data/catalog.sqlite` and live PostGIS/Martin MVT (`194,036` river segments across `6,822` river backbones; `13,629` `max_sustainable_energy` / `1,334` `min_lcoe` candidate sites from BOKU/Hydro4U Zenodo `18258361`).
- **Ground-truth validation:** `68` existing plants (`49` operational, `17` planned/under construction, `2` other) from HP:CA Zenodo `13320645`.
- **Satellite audit:** NASA SWOT Hydrocron observed reaches and mountain-rim blind zones in PostGIS/Martin (`swot_reaches`, `swot_blind_zones`).
- **Offline fixture:** `examples/hydro/fixtures/kazakhstan_fixture.json`.
- **Automated browser tests:** `tests/e2e/hydro-e2e.mjs`.
- **Absences not to fabricate:** No user accounts, no real-time SCADA feeds from third-party utilities (live twins run on OpenEgiz's seasonal hydrological simulator), and no commercial customer testimonials or pricing tiers.

## Product Principles

1. **Map-first spatial clarity:** The 3D mountain terrain and hydrological network own the viewport; analytical chrome appears progressively on demand and recedes when inspecting a gorge.
2. **Engineering honesty over spectacle:** Every 3D form, elevation drop, water level, and metric reflects real site attributes and preserves pre-feasibility uncertainty transparently.
3. **Direct technical manipulation:** Filter, orbit terrain, scrub river profiles, test drought/wet scenarios, and promote twins with zero gatekeeping or multi-step wizard friction.
4. **Equal rigor in EN and ҚАЗ:** Every engineering term, unit, badge, and 3D callout reads natively in both English and Kazakh.

## Accessibility & Inclusion

- Target **WCAG AA** contrast across all HUD controls, data readouts, tables, and charts (including over shaded relief and satellite basemaps).
- Full keyboard navigation, visible `:focus-visible` states, `prefers-reduced-motion` support for map/3D animations, and desktop/laptop readiness at `1440×900` and `1024×768`.
