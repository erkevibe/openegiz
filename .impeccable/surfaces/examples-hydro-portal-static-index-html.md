---
version: 1
slug: "examples-hydro-portal-static-index-html"
primary_target: "examples/hydro/portal/static/index.html"
related_targets: ["examples/hydro/portal/static/styles.css","examples/hydro/portal/static/js/map.js","examples/hydro/portal/static/js/cutaway3d.js"]
---

# Surface Brief — OpenEgiz Hydro Portal

- **Scope:** `examples/hydro/portal/static/index.html` (Atlas, Site Passport, River Profile, Validation Lab, Twins)
- **Visitor mode:** `operate`
- **Build path:** `code-led` (Operate surface)
- **Audience & job:** Hydrologists and hydropower project developers screening 13,629+ Kazakhstan candidate sites, evaluating 3D terrain & elevation profiles, running seasonal hydrological What-Ifs, checking 68-plant validation & NASA SWOT observability, and promoting candidates to live OpenEgiz Digital Twins.
- **Constraints:** Zero-build ES modules (`maplibre-gl@4.7.1`, `three@0.149.0`), strict EN / ҚАЗ parity, WCAG AA contrast, zero auth wall, unobstructed map coverage `>= 75%` default / `>= 60%` passport at `1440x900` / `>= 55%` at `1024x768`, graceful offline/headless fallback with 0 console errors.
- **Signature move:** Real 3D mountain-terrain hydropower cartography (Swisstopo alpine relief + Terrarium DEM + sky atmosphere) paired with warm mineral-paper `1px`-ruled translucent survey plates and an expandable studio PBR 3D gorge/turbine cutaway.
- **Disciplines carried into this direction:**
  - *Magnitude-first visual encoding:* 3D powerhouse column height and river width convey capacity hierarchy without floating text clutter.
  - *Micro-density hairline tabular alignment:* River Profile elevation ticks, H-Q charts, and Validation residual tables pack monospace figures on strict vertical guides.
  - *Whole-cell roster discipline:* Validation and Twins rows act as self-contained identity units with muted grayscale treatment for excluded or inactive sites.

## Direction contract

- **THESIS:** OpenEgiz Hydro owns the precision and authority of a Swisstopo alpine hydrographic survey sheet mounted over live 3D Kazakhstan mountain terrain, refusing generic rounded SaaS map cards and dark tactical sci-fi HUDs.
- **OWN-WORLD:** Warm mineral rag-paper ground (`#f6f4ee`) and translucent frosted survey glass (`rgba(246, 244, 238, 0.90)` with `backdrop-filter: blur(12px)`), engraved `1px` structural datum hairlines (`#d8d2c5`), deep slate-graphite ink (`#18222b`), glacial hydro-blue (`#0f5c8a`) for rivers and active navigation, and copper-vermilion (`#c84b31`) strictly for active selection, elevation callouts, primary promotion CTA, and eco-flow stress; sharp `2–4px` engineering radii, tabular monospace numerics, and adaptive high-contrast HUD styling over Satellite imagery.
- **STORY:** An engineer lands directly on 3D mountain basins, immediately reads real alpine topography and discharge-scaled rivers, filters or clicks any diversion corridor to inspect its terrain-grounded elevation drop, opens a tightly ruled Site Passport datasheet with a live PBR 3D gorge/turbine cutaway and seasonal What-If, verifies residuals against 68 real plants, and promotes a viable site into a live Digital Twin.
- **FIRST VIEWPORT:** A single 48px warm-mineral top bar (OpenEgiz Hydro mark, Atlas/Validation/Twins tabs, EN|ҚАЗ switch) over a full-bleed 3D Terrarium DEM relief map of Kazakhstan; compact ruled HUD clusters at the four corners (top-left Filters + Objective; top-right 2D/3D, Basemap Relief/Topo/Satellite, KZ/Tian Shan/Altai presets, Zoom; bottom-left live totals + Top Rivers + live coordinates/scale readout; bottom-right Layers popover); Site Passport and River Profile stay closed until invoked, leaving >= 75% unobstructed terrain.
- **FORM:** Swisstopo Alpine Survey, candidate 1 of 7, `seed:8a0434f46174842e`.
- **FINISH:** unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
