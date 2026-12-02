# OpenEgiz Hydro — Kazakhstan Hydropower Atlas & Digital Twin Reference Example

*Русская версия: [README.ru.md](README.ru.md)* · *Қазақша қысқаша шолу төменде*

**OpenEgiz Hydro** is a country-scale geospatial digital twin Reference Example for Kazakhstan hydropower siting, cascade optimization, satellite observability auditing, and live seasonal Twin simulation. It is the first domain workload built on OpenEgiz's reusable **Geospatial Capability Overlay** (`PostGIS + Martin MVT`, [ADR-0011](../../docs/adr/0011-composable-capability-overlays-and-geo-stack.md)).

```text
Zenodo (BOKU/Hydro4U + HP:CA) + NASA SWOT Hydrocron
   │
   ▼  make hydro-data (Phase 1: offline build + DP cascade optimizer + invariant check)
examples/hydro/data/catalog.sqlite
   │
   ▼  make example-hydro (Phase 2: idempotent PostGIS load + starter Twins)
PostGIS ──▶ Martin MVT ──▶ Hydro Portal (:8088, EN/ҚАЗ 3D Atlas + CAD Profile + 3D Cutaway)
                                │  Promote Candidate Site / Switch Hydrological Scenario
                                ▼
hydro-simulator ──MQTT──▶ Eclipse Ditto (org.openegiz.hydro:*) ──▶ Telegraf ──▶ TimescaleDB ──▶ Grafana
```

## Prerequisites

- Docker with Compose v2.20+ (v2.24.4+ for release tags), Git, Make, and at least 6 GiB memory for Docker (`linux/amd64` and `linux/arm64` supported).
- Python 3.10+ (standard library only; no native GDAL build required) to run `make hydro-data` or standalone SQLite exploration.

## 1. Build the Kazakhstan Catalog (`make hydro-data`)

Fetch the open Zenodo datasets with SHA-256 checksum verification, run non-overlapping diversion cascade dynamic programming across all 194,036 Kazakhstan River Segments under three Optimization Profiles, execute the 68-plant ground-truth validation benchmark, run the NASA SWOT Hydrocron observability audit, and verify all mathematical invariants:

```bash
make hydro-data
```

Raw multi-megabyte GeoPackages and the generated `examples/hydro/data/catalog.sqlite` (~111 MB) stay out of git. If you skip `make hydro-data`, `make example-hydro` automatically falls back to the committed offline fixture (`examples/hydro/fixtures/kazakhstan_fixture.json`) so quickstarts and air-gapped environments still work.

## 2. Run the Full OpenEgiz Hydro Stack (`make example-hydro`)

From the repository root:

```bash
make example-hydro
```

This brings up the core OpenEgiz stack (if not already running), layers the Geospatial Capability Overlay (`deploy/compose/docker-compose.geo.yml`), idempotently loads the Kazakhstan spatial catalog into PostGIS, seeds starter Twins (`org.openegiz.hydro:*`) in Eclipse Ditto, starts the accelerated 365-day seasonal hydrological simulator, starts the **EN / ҚАЗ Hydro Portal**, and provisions the `Example Hydro` Grafana dashboard.

- **Hydro Portal**: `http://localhost:8088` (3D MapLibre terrain over Martin MVT tiles, permanent lower CAD longitudinal river profile, Three.js 3D gorge cutaway, H–Q turbine envelope chart, 12-month What-If hydrograph, 68-Plant Validation Lab, SWOT Blind Zone hatching, and one-click **Promote to OpenEgiz Twin**).
- **Grafana Dashboard**: `http://localhost:3000` → **Dashboards → OpenEgiz Examples → Example Hydro** (`uid: openegiz-example-hydro`, backed by `openegiz-telemetry`).
- **Twins Explorer**: Grafana → **OpenEgiz → Twins** (filter `org.openegiz.hydro:*`).

Lifecycle and verification commands:

```bash
make smoke               # Full live stack + Martin MVT + Hydro Portal + Promote + Drought -30% Telemetry check
make e2e-hydro           # Headless Playwright browser/WebGL E2E suite for Hydro Portal
make example-hydro-stop  # Stop hydro-simulator and hydro-portal (PostGIS catalog, Twins, and Telemetry stay)
make down                # Stop the entire stack, keep volumes
make clean               # Stop the stack and remove volumes, .env, and overlay markers
```

## 3. Standalone SQLite Exploration (No Docker Required)

You can inspect the built Kazakhstan catalog or the offline fixture directly with Python's standard library HTTP server:

```bash
python3 -m examples.hydro.portal.server \
  --sqlite examples/hydro/data/catalog.sqlite \
  --port 8088
```

In standalone mode, the portal serves GeoJSON layers, CAD longitudinal profiles, Site Passports, Three.js 3D cutaways, What-If calculations, and the 68-Plant Validation Lab directly from SQLite (Twin promotion and live TimescaleDB Telemetry require the full Compose stack).

## Architecture & Capability Overlay Boundary (ADR-0011)

Per [ADR-0011](../../docs/adr/0011-composable-capability-overlays-and-geo-stack.md) and [Hydro ADR-0001](docs/adr/0001-hydro-boundary-and-geo-catalog.md):

- **Core platform unchanged**: Core TimescaleDB ([ADR-0009](../../docs/adr/0009-normalized-telemetry-on-timescaledb.md)), Eclipse Ditto, Mosquitto, Telegraf, and Grafana plugins remain domain-agnostic and unmodified.
- **Dedicated Geospatial Capability Overlay**: PostGIS (`ghcr.io/openegiz-io/postgis:dev`, multi-arch) and Martin (`ghcr.io/maplibre/martin:1.4.0`, multi-arch) run as an opt-in Compose layer. In the Dev Profile they bind loopback on non-conflicting ports (`5433` and `3001`); in the Production Profile (`docker-compose.geo.prod.yml` + `docker-compose.example-hydro.prod.yml`), PostGIS, Martin, and `hydro-portal` publish **zero host ports**.
- **Clean Twin boundary**: The 194,036 static River Segments and Candidate Cascades live in PostGIS and stream as 60 fps MVT vector tiles via Martin and the Hydro Portal's same-origin `/api/tiles/*` proxy. Only Existing Plants and user-promoted Candidate Sites become live Ditto Twins, linked to PostGIS by `thing_id`.
- See [examples/hydro/GLOSSARY.md](GLOSSARY.md) for domain terminology.

## Verified Kazakhstan Catalog Statistics

Built from BOKU/Hydro4U (Zenodo `18258361`, CC-BY-4.0, EPSG:4326) and HP:CA (Zenodo `13320645`), verified with **0 invariant violations** (zero segment overlaps, monotonic elevations, zero hard-exclusion violations across ecological class 3, lakes, glaciers, and occupied HP zones):

- **River Segments**: `194,036` across `6,822` River Backbones
- **Existing Plants (HP:CA)**: `68` (`49` operational, `17` planned/under construction, `2` other)

| Optimization Profile | Candidate Sites | Cascade Backbones | Total Capacity (MW) | Annual Generation (TWh/yr) | Weighted LCOE (USD/MWh) | Mean Net Head (m) |
|---|---:|---:|---:|---:|---:|---:|
| `max_sustainable_energy` | 13,629 | 1,208 | 6,161.2 | 39.36 | 201.0 | 25.0 |
| `min_lcoe` | 1,334 | 411 | 4,958.6 | 31.73 | 69.2 | 129.8 |
| `strict_boku_sustainable` | 1,624 | 179 | 1,306.8 | 8.52 | 95.2 | 25.5 |

## Honest 68-Plant Validation Benchmark

The Validation Lab evaluates the BOKU/Hydro4U river-segment model against all 68 Existing Plants in Kazakhstan **without imputing HP:CA `-9999` sentinel values** (`60/68` have coordinates and match a river segment; valid non-sentinel fields exist for `67/68` capacity, `46/68` annual generation, and `28/68` hydraulic head):

| Scope | Matched Plants | Capacity MAE (MW) | Capacity Bias (MW) | Generation MAE (GWh/yr) | Head MAE (m) |
|---|---:|---:|---:|---:|---:|
| Overall (`68` plants) | 60 | 45.4 | −42.1 | 166.1 (`n=46`) | 95.9 (`n=28`) |
| Mountain diversion (`52` plants) | 44 | 12.2 | −7.7 | 56.3 (`n=32`) | 120.5 (`n=21`) |
| Lowland reservoir / RoR (`16` plants) | 16 | 136.6 | −136.6 | 417.2 (`n=14`) | 21.9 (`n=7`) |

**Why errors diverge by typology**: BOKU/Hydro4U models ~1 km natural river-segment slopes and diversion hydraulics without artificial dam walls or multi-year reservoir storage. Large lowland reservoir dams such as Bukhtarma (`675 MW`) and Shulbinsk (`702 MW`) therefore exhibit large negative bias under natural-slope diversion physics, while steep mountain diversion plants track much closer in absolute MW (`MAE 12.2 MW`, median absolute error `4.0 MW`).

## NASA SWOT Satellite Observability & Blind Zones

The NASA SWOT Hydrocron audit compares Kazakhstan's river network against the SWORD river database:

- **Observed SWOT Reaches**: `12` wide lowland/steppe reaches with `2,059` real satellite passes (`wse`, `width`, `slope`), covering `6/68` Existing Plants.
- **SWOT Blind Zones**: `4` explicitly hatched mountain-rim zones (Northern Tian Shan & Zailiysky Alatau, Dzungarian Alatau, Western Tian Shan & Karatau, Kazakhstan Altai & Tarbagatai), where narrow steep gorges fall below SWOT's ~50 m channel-width observability threshold. All `16,587` high-head Candidate Sites (across profiles) and `62/68` Existing Plants lie in SWOT Blind Zones — demonstrating transparently why spaceborne altimetry complements but cannot replace ground hydrometric gauges in Central Asian mountain gorges.

## Pre-Feasibility & Model Limitations

- Economic outputs (CAPEX, OPEX, LCOE, NPV, simple payback) use transparent parametric IRENA/Hydro4U scaling with a `65 USD/MWh` Kazakhstan RES auction reference tariff, `9%` WACC, and `40`-year lifetime. They are **pre-feasibility screening estimates**, not bankable engineering or grid-connection studies.
- Seasonal hydrology uses BOKU `q_min`, `q_avg`, `q_max`, `SVI`, and `glacier_presence` to synthesize glacial summer-peak vs. snowmelt spring-peak regimes and `normal` / `drought_30` / `wet_25` scenarios, not site-specific multi-decade gauge records.

---

## Қысқаша шолу (Қазақша)

**OpenEgiz Hydro** — Қазақстанның су-энергетикалық әлеуетін талдауға, каскадтарды оңтайландыруға және цифрлық егіздерді (Twin) нақты уақытта модельдеуге арналған ашық геокеңістіктік үлгі (Reference Example).

- **Геокеңістіктік қабат (ADR-0011)**: OpenEgiz ядросын (`Eclipse Ditto`, `Mosquitto`, `Telegraf`, `TimescaleDB`, `Grafana`) өзгертпей, оның үстіне көпархитектуралы `PostGIS` және `Martin` векторлық тайл сервері қосылады.
- **Қазақстан деректері**: BOKU/Hydro4U (`194 036` өзен сегменті, `6 822` өзен арнасы) және HP:CA (`68` қолданыстағы СЭС) ашық деректері негізінде 3 оңтайландыру профилі бойынша қиылыспайтын каскадтар есептеледі (`0` инвариант бұзушылығы).
- **EN / ҚАЗ порталы (`http://localhost:8088`)**: 3D бедер картасы, синхрондалған бойлық CAD профилі, Three.js 3D шатқал қимасы, H–Q турбина диаграммасы, 12 айлық гидрограф және «What-If» (Қалыпты / Құрғақшылық −30% / Сулы +25%) есептегіші, 68 СЭС валидация зертханасы, NASA SWOT соқыр аймақтары және бір батырмамен **OpenEgiz Twin**-ге көтеру мүмкіндігі.
- **Іске қосу**: каталогты құру үшін `make hydro-data`, толық стекті іске қосу үшін `make example-hydro`, тексеру үшін `make smoke` және `make e2e-hydro` пәрмендерін орындаңыз.
