# Finish review — OpenEgiz Hydro Portal (feat/hydro)

Surface: `examples/hydro/portal/static/index.html` (Atlas, Site Passport, River Profile, Validation, Twins).
Reviewed against `PRODUCT.md`, `.impeccable/surfaces/examples-hydro-portal-static-index-html.md`,
`craft-floor.md`, `operate.md`, `DESIGN.md` and `impeccable detect --json --changed`.

## Verdict

Shipped after two critic cycles. Every blocker found in either cycle is fixed and re-verified on the live
container (`http://127.0.0.1:8089`).

- `impeccable detect --json --changed`: `[]`
- `tests/e2e/hydro-e2e.mjs` against the live container: 91 checks pass, 0 console / 0 page errors;
  unobstructed map 89.6% default / 64.4% passport at 1440x900, 85.5% / 56.4% at 1024x768.
- `examples/hydro/tests/*`: all 7 modules pass.

## Cycle 1 — 9 blockers (all fixed, confirmed by the cycle-2 critic)

1. Layers pill illegible over satellite (fill was overridden to transparent).
2. Map hover tooltip persisted after a site was selected programmatically.
3. ҚАЗ Validation stat labels collided at 1024 px.
4. Validation residual table and Twins roster clipped at 1440/1024 in EN and ҚАЗ.
5. Decorative copper on the passport Capacity KPI.
6. Excluded / inactive roster text below 4.5:1 (muted gray used for text).
7. Live Digital Twin power exceeded rated capacity (twin used design flow without the eco-flow deduction);
   fixed with a rated-power clamp in `examples/hydro/twin/hydrology.py` plus a regression test.
8. What-If hydrograph rescaled per scenario, hiding the Drought/Wet difference; now a fixed Normal-based axis.
9. Callout tags clipped at the 3D stage edge; tags now flip/shift around edges and chrome.

## Cycle 2 — 5 blockers (all fixed)

1. ҚАЗ Drought scenario button broke mid-word (`overflow-wrap: anywhere`).
2. ҚАЗ What-If KPI label ellipsized without a tooltip; labels now wrap.
3. H-Q chart x tick "0.1" overlapped the y-axis origin label.
4. Callout dot hidden under the theater readout panel left a tag pointing at nothing; such pins now hide.
5. Kind badge / tooltip kind line sat above the heading (eyebrow ban); title now leads, kind follows as meta.

Also fixed during the build: the twin image installed the SDK without its `[mqtt]` extra, so a fresh build
crash-looped (`examples/hydro/twin/Dockerfile`).

## Remaining polish (not blocking)

- Selected site is hard to spot on mountain views where copper head columns are dense; add a distinct
  selection ring/pin or cap the head ramp below full copper.
- Mono still used for a few non-measure words: cutaway meta strip labels ("Net H", "Slope", runner name),
  runner name in the theater readouts, and the words in the Atlas summary line.
- ҚАЗ data proper names stay in their source spelling (Shulbinsk, Bukhtarma, Kapchagay, "Almaty HPP-1", river
  typo "Illi") while Validation prose uses Kazakh exonyms; needs a ҚАЗ gazetteer for dataset names.
- Validation at 1024 ҚАЗ: the Annual Generation card title wraps to two lines, so its stats strip sits lower than
  its neighbours; reserve two title lines or align strips to a shared baseline.
- Twin Grafana link text carries the dashboard name "(Example Hydro)" in English inside the ҚАЗ string.
- Compact cutaway: scenario changes are now visible but small at ~350x230 (1–2.6% of pixels change); the
  meta-strip readout ("Q … −30% · E … −16%") carries the numbers. Dedicated i18n keys
  (`whatif.delta_flow`, `whatif.delta_energy`) would replace the bare Q/E symbols.
- River Profile no-go key overlaps the hatched area at the right edge on some backbones.
- Tile-boundary clipping makes the focused-site head wedge follow the straight intake→powerhouse chord
  instead of river bends on some corridors.

## Screenshot provenance

QA captures (33 PNGs, 1440x900 and 1024x768) are generated locally into `.impeccable/review/` by a Playwright
script driving the live container with SwiftShader WebGL; that folder is git-ignored. Basemap imagery in the
captures: Esri World Shaded Relief / World Imagery / World Light Gray, AWS Terrain Tiles (Mapzen Terrarium).
No raster ships with the portal beyond the self-hosted IBM Plex fonts (SIL OFL 1.1, `static/fonts/OFL.txt`).
