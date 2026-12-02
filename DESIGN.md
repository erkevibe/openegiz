---
name: OpenEgiz Hydro Portal
description: Map-first 3D hydropower survey workbench for Kazakhstan's river basins, drawn as a light engineering-cartographic sheet.
colors:
  paper: "#f6f4ee"
  paper-raised: "#fbfaf6"
  paper-sunk: "#ece8df"
  hud-bg: "rgba(246, 244, 238, 0.9)"
  rule: "#d8d2c5"
  rule-strong: "#b9b09f"
  rule-faint: "#e6e1d6"
  ink: "#18222b"
  ink-2: "#3a4650"
  ink-3: "#55606a"
  on-accent: "#ffffff"
  hydro: "#0f5c8a"
  hydro-ink: "#0b4a70"
  hydro-soft: "rgba(15, 92, 138, 0.1)"
  copper: "#c84b31"
  copper-ink: "#a63a22"
  copper-soft: "rgba(200, 75, 49, 0.12)"
  teal: "#1f7a6e"
  teal-ink: "#17665c"
  teal-soft: "rgba(31, 122, 110, 0.1)"
  ochre: "#9a6b2f"
  ochre-ink: "#7d5420"
  ochre-soft: "rgba(154, 107, 47, 0.12)"
  violet: "#6b3fa0"
  violet-soft: "rgba(107, 63, 160, 0.14)"
  muted-gray: "#8a8f93"
  hud-bg-satellite: "rgba(246, 244, 238, 0.96)"
  rule-satellite: "#b9b09f"
  rule-strong-satellite: "#8f8676"
typography:
  headline:
    fontFamily: "IBM Plex Sans, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "20px"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.01em"
  title:
    fontFamily: "IBM Plex Sans, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "18px"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.01em"
  title-small:
    fontFamily: "IBM Plex Sans, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    letterSpacing: "-0.005em"
  body:
    fontFamily: "IBM Plex Sans, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
  body-small:
    fontFamily: "IBM Plex Sans, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "13px"
    fontWeight: 500
  label:
    fontFamily: "IBM Plex Sans, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "12px"
    fontWeight: 500
  data-figure:
    fontFamily: "IBM Plex Mono, ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "18px"
    fontWeight: 500
    letterSpacing: "-0.02em"
    fontFeature: "tnum"
  data:
    fontFamily: "IBM Plex Mono, ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "13px"
    fontWeight: 500
    fontFeature: "tnum"
  data-small:
    fontFamily: "IBM Plex Mono, ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "12px"
    fontWeight: 400
    fontFeature: "tnum"
rounded:
  radius-1: "2px"
  radius-2: "3px"
  radius-3: "4px"
  dot: "50%"
spacing:
  sp-1: "4px"
  sp-2: "8px"
  sp-3: "12px"
  sp-4: "16px"
  sp-5: "24px"
components:
  top-bar:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    height: "48px"
    padding: "0 16px"
  nav-tab:
    backgroundColor: "transparent"
    textColor: "{colors.ink-2}"
    typography: "{typography.body}"
    padding: "2px 12px 0"
  nav-tab-active:
    textColor: "{colors.hydro-ink}"
  lang-button:
    backgroundColor: "transparent"
    textColor: "{colors.ink-2}"
    typography: "{typography.label}"
    rounded: "{rounded.radius-1}"
    height: "26px"
  lang-button-active:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper-raised}"
  hud-plate:
    backgroundColor: "{colors.hud-bg}"
    textColor: "{colors.ink}"
    rounded: "{rounded.radius-2}"
  seg-button:
    backgroundColor: "transparent"
    textColor: "{colors.ink-2}"
    typography: "{typography.body-small}"
    rounded: "{rounded.radius-1}"
    padding: "0 10px"
    height: "28px"
  seg-button-active:
    backgroundColor: "{colors.hydro}"
    textColor: "{colors.on-accent}"
  button-primary:
    backgroundColor: "{colors.copper}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.radius-1}"
    padding: "0 16px"
    height: "40px"
  button-primary-hover:
    backgroundColor: "{colors.copper-ink}"
  button-secondary:
    backgroundColor: "{colors.paper-raised}"
    textColor: "{colors.ink}"
    typography: "{typography.body-small}"
    rounded: "{rounded.radius-1}"
    padding: "0 16px"
    height: "34px"
  button-secondary-hover:
    backgroundColor: "{colors.paper}"
  text-button-active:
    backgroundColor: "{colors.hydro-soft}"
    textColor: "{colors.hydro-ink}"
  input-field:
    backgroundColor: "{colors.paper-raised}"
    textColor: "{colors.ink}"
    typography: "{typography.data}"
    rounded: "{rounded.radius-1}"
    padding: "0 8px"
    height: "32px"
  status-badge:
    backgroundColor: "{colors.paper-raised}"
    textColor: "{colors.ink-2}"
    typography: "{typography.label}"
    rounded: "{rounded.radius-1}"
    padding: "0 7px"
    height: "22px"
  status-badge-teal:
    backgroundColor: "{colors.teal-soft}"
    textColor: "{colors.teal-ink}"
  status-badge-ochre:
    backgroundColor: "{colors.ochre-soft}"
    textColor: "{colors.ochre-ink}"
  status-badge-copper:
    backgroundColor: "{colors.copper-soft}"
    textColor: "{colors.copper-ink}"
  status-badge-violet:
    backgroundColor: "{colors.violet}"
    textColor: "{colors.on-accent}"
  kpi-cell:
    backgroundColor: "{colors.paper-raised}"
    textColor: "{colors.ink}"
    typography: "{typography.data-figure}"
    padding: "7px 10px 8px"
  hover-tooltip:
    backgroundColor: "{colors.paper-raised}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.radius-2}"
    padding: "7px 10px 8px"
  callout-tag:
    backgroundColor: "{colors.paper-raised}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.radius-1}"
    padding: "2px 6px"
  table-header:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink-2}"
    typography: "{typography.label}"
  passport-drawer:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    width: "384px"
  river-profile-drawer:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    height: "248px"
  theater-dialog:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.radius-3}"
---

# Design System: OpenEgiz Hydro Portal

## Overview

**Creative North Star: "The Alpine Survey Sheet"**

The portal is a hydrographic survey sheet laid over live 3D mountain terrain. The direction is "Swisstopo Alpine Survey": warm mineral rag-paper, engraved 1px datum hairlines, slate-graphite ink, glacial hydro-blue for water and navigation, and a single copper-vermilion reserved for what the engineer has selected or must not miss. The map owns the viewport. Every other surface is either a small ruled plate floating at a corner of the map or a paper drawer that slides in on demand and recedes when the engineer goes back to the terrain.

Density is high but disciplined. Figures sit in IBM Plex Mono with tabular numerals on strict right-aligned columns; labels sit in IBM Plex Sans. Structure comes from hairline rules and flush ruled grids, not from cards, fills or shadows. Corners are sharp engineering radii (2–4px). The interface stays light even over satellite imagery: plates become more opaque and their rules darken, but they never turn dark.

Rejected: generic rounded SaaS map cards and dark tactical sci-fi HUDs. The product binding from PRODUCT.md applies everywhere: a light engineering-cartographic tone for the workspace, with satellite imagery and a high-contrast 3D cutaway as supported modes, and strict EN / ҚАЗ parity.

**Key Characteristics:**
- Full-bleed 3D Terrarium terrain; chrome is small and sits at the four corners.
- Warm paper surfaces (#f6f4ee family) and 1px hairline rules instead of elevation.
- One sparse accent (copper) for selection, elevation callouts, the primary call-to-action and eco-flow stress.
- Hydro-blue carries water, active navigation, links and focus.
- Monospace tabular figures for every data readout; sans for every label.
- Sharp 2–4px radii; dots are the only round shapes.
- Excluded or inactive rows are greyed out but stay usable.

## Colors

A warm mineral-paper neutral system with two working hues (hydro-blue for water and interaction, copper for selection and stress) and three semantic status hues (teal for OK, ochre for warnings, violet for SWOT).

### Primary
- **Glacial Hydro-Blue** (hydro): Rivers on the map, the active nav tab underline, the active segmented button fill, links, checkbox accent, slider thumbs, the caret and the focus ring. **Deep Glacial Ink** (hydro-ink) is its text-on-paper and hover form. **Hydro Wash** (hydro-soft) tints active rows, open triggers and selected backbone items.

### Secondary
- **Copper Vermilion** (copper): The primary call-to-action fill (promote to twin), the selected or hovered river-profile step, the selected H-Q point, intake-elevation and net-head callout pins, the eco-flow stress badge, the focused-corridor glow and the map hover-cursor point. **Burnt Copper** (copper-ink) is its text form (KPI values flagged as critical, error feedback) and the CTA hover. **Copper Wash** (copper-soft) backs stress badges and selected profile steps.

### Tertiary
- **Survey Teal** (teal / teal-ink / teal-soft): Compliant and healthy states: eco-flow OK badge, live twin pill dot, bypass flow, Kaplan envelope.
- **Field Ochre** (ochre / ochre-ink / ochre-soft): Warnings and no-go: excluded river segments, high-risk badges, offline notices, the pre-feasibility note background, negative residuals, Turgo envelope.
- **Satellite Violet** (violet / violet-soft): NASA SWOT only: observed reaches (solid), mountain blind zones (dashed outline over the soft fill), the SWOT observed badge.

### Neutral
- **Mineral Rag-Paper** (paper): Top bar, drawers, workspaces, the theater dialog, table headers.
- **Raised Paper** (paper-raised): Inputs, KPI and readout cells, table bodies, tooltips, callout tags, plot backgrounds.
- **Sunk Paper** (paper-sunk): Map background under every tile, the cutaway stage, hover fills, wells and placeholders.
- **Survey Glass** (hud-bg): Floating HUD plates, always with `backdrop-filter: blur(12px)`.
- **Datum Hairline** (rule): The 1px structural rule on every plate, grid and divider. **Strong Datum** (rule-strong): drawer edges, table header rule, hover borders, scrollbar thumb. **Faint Datum** (rule-faint): row separators inside lists and spec grids.
- **Slate-Graphite Ink** (ink): Primary text and figures; the active language button fill. **Secondary Ink** (ink-2) and **Meta Ink** (ink-3): labels, units and metadata. Both pass AA (at least 4.5:1) on paper.
- **Muted Gray** (muted-gray): Dashed borders, tag outlines and grayscale swatches on excluded and inactive roster rows. It is 3.1:1 on paper-raised, so it is never used for text: the text in those rows is ink-3 (6.2:1).
- **On-Accent White** (on-accent): Text on hydro, copper and violet fills.

### Satellite overrides
When the map shows satellite imagery, `<html data-basemap="satellite">` swaps four tokens on `:root[data-basemap="satellite"]`. Survey Glass becomes hud-bg-satellite (more opaque), rule becomes rule-satellite, and rule-strong becomes rule-strong-satellite. The two shadows also firm up: `--shadow-hud: 0 1px 2px rgba(0, 0, 0, 0.25), 0 10px 28px rgba(0, 0, 0, 0.35)` and `--shadow-edge: 0 1px 3px rgba(0, 0, 0, 0.35)`. Basemap buttons carry `data-basemap-option`, never `data-basemap`, so they never match the selector.

### Named Rules
**The Copper Rule.** Copper means "selected, measured drop, act here, or stressed", and nothing else. It is allowed on the active selection, elevation and head callouts, the single primary CTA, and eco-flow stress. A label, a turbine name, a KPI value such as capacity or LCOE, or a plain high-risk status is never copper: high risk is an ochre badge, a negative What-If NPV is ochre-ink, and the turbine name in the cutaway meta strip is forced back to hydro-ink. On a typical screen copper covers well under 10% of the surface.

**The Water Is Blue Rule.** Anything that is water or "you are here in the UI" is hydro-blue: rivers, the active tab, the pressed segment, the focus ring. Status meaning goes to teal, ochre and violet, never to hydro.

**The Grey Is Absence Rule.** Muted gray and grayscale filters only signal "no model match" or "no telemetry yet". Text in these rows drops to ink-3 (still AA) with a lighter name weight; muted gray stays on rules and tags. These rows stay clickable and keep their layout.

## Typography

**Display Font:** none. The system has no display tier; the map is the hero.
**Body Font:** IBM Plex Sans (variable 100–700, with system-ui, -apple-system, Segoe UI, sans-serif)
**Label/Mono Font:** IBM Plex Mono 400 / 500 (with ui-monospace, SFMono-Regular, Menlo, monospace)

Both families are self-hosted (`/fonts/`, Latin + Cyrillic + Cyrillic-ext subsets, `font-display: swap`, SIL OFL in `fonts/OFL.txt`), so every Kazakh letter (Ә Ғ Қ Ң Ө Ұ Ү Һ І) renders in the same face as Latin.

**Character:** A technical grotesque paired with its own monospace. The sans labels, the mono measures, and the pairing reads like a surveyor's datasheet.

### Hierarchy
- **Headline** (600, 20px, 1.25, -0.01em): Workspace titles (Validation Lab, Digital Twins).
- **Title** (600, 18px, 1.25, -0.01em, `text-wrap: balance`): Site Passport title. Drops to 16px for KPI values below 1240px.
- **Title Small** (600, 16px): Theater dialog title. Sheet, drawer and section titles use 14px / 600.
- **Body** (400, 14px, 1.45): Base text, nav tabs (500; 600 when active). Long prose such as the twin description is capped at 75ch.
- **Body Small** (500, 13px): Buttons, segmented controls, layer rows, spec labels, table cells.
- **Label** (500–600, 12px): Field labels, KPI labels, badges, tabs below 1240px, tooltip body, section titles (600). This is the HTML floor: no HTML text below 12px. SVG chart text may go to 10–11px, never below 10px.
- **Data Figure** (Plex Mono 500, 18px, -0.02em, tabular): Passport KPI values. Units after them drop to Plex Sans 12px in ink-2.
- **Data** (Plex Mono 500, 13px, tabular): Spec values, What-If KPIs, theater readouts, validation stats, inputs. Twin telemetry values use 14px.
- **Data Small** (Plex Mono 400, 12px, tabular): Telemetry strip, scale label, meta lines, IDs. Counts that read as a sentence ("68 of 68 plants", "n = 60 of 67") and the theater subtitle are sans with tabular numerals.

### Named Rules
**The Tabular Figures Rule.** Every number a user reads or compares uses `font-variant-numeric: tabular-nums`, and numeric table columns are right-aligned in mono, with the header in sans. Charts set it on the whole SVG.

**The Mono Is For Measures Rule.** Plex Mono is for figures, coordinates, IDs and units-bearing values only. Labels, titles and prose are never mono.

**The EN / ҚАЗ Rule.** Every visible string goes through an i18n key with an equal Kazakh Cyrillic counterpart (343 keys in each file). Units are localised too (МВт, м, км, м³/с, USD/МВт·сағ, USD/кВт). There is no third language and no Russian. Layouts must hold the longer Kazakh strings at 1024px; the product name keeps `translate="no"`. In ҚАЗ, figures formatted by the passport, Validation, Twins and River Profile (`formatNumber` in `passport.js`) group thousands with a narrow no-break space (2 344.0); the decimal point stays "." in both languages.

## Layout

The layout is a fixed workbench: a 48px top bar (grid of brand | centred view tabs | language switch) over a full-bleed map (`#map-canvas`, absolute, inset 0). Everything else floats or docks.

- **Floating HUD clusters** sit 12px (sp-3) from the map edges. Top-left: Filters + Objective; the filter sheet (304px wide) drops below it. Top-right: the camera cluster (2D/3D, Relief/Topo/Satellite, KZ/Tian Shan/Altai presets, zoom) wraps into rows when space is short. Bottom-left: the result summary, Top Rivers popover (352px) and telemetry strip. Bottom-right: the Layers popover (320px).
- **Docked drawers**: the Site Passport docks right (384px; 320px below 1240px) and the HUD clusters shift left by its width. The River Profile drawer docks bottom (248px; 224px below 1240px) and the bottom HUD lifts above it. The MapLibre attribution sits 52px from the bottom so it clears the Layers button.
- **Secondary workspaces** (Validation, Twins) are scrolling paper pages, max width 1280–1360px, padded 20/18px top and 24px sides. Validation shows three scatter cards in a 3-column grid (one column below 900px).
- **Spacing rhythm**: 4 / 8 / 12 / 16 / 24px (sp-1…sp-5), with tight 2px gaps inside segmented groups and 6–7px internal padding on compact cells.
- **Coverage budget**: the map must stay at least 75% unobstructed by default (1440×900 and 1024×768), at least 60% with the passport open at 1440×900, and at least 55% at 1024×768.
- **Breakpoints**: at 1240px the passport and profile shrink, the region presets and the "Objective" prefix hide while the passport is open, the camera controls regroup into a two-row block, and the validation table packs tighter. At 900px the brand title hides, the camera cluster stacks and the validation plots go single-column.

**The Map Owns The Viewport Rule.** New chrome must justify its area against the coverage budget. If it isn't needed right now, it stays closed.

## Elevation & Depth

The system is flat with hairlines. Depth comes from 1px rules, tonal paper steps (sunk, base, raised) and the frosted HUD glass, not from stacked shadows. Shadows are small and structural, and only edges get them.

### Shadow Vocabulary
- **Edge** (`box-shadow: 0 1px 2px rgba(24, 34, 43, 0.1)`): every floating HUD plate, the hover tooltip and popovers. Paired with a 1px rule border.
- **Drawer** (`box-shadow: -10px 0 24px -16px rgba(24, 34, 43, 0.28)`): the Site Passport's left edge only.
- **Dialog** (`box-shadow: 0 1px 2px rgba(24, 34, 43, 0.08), 0 8px 24px rgba(24, 34, 43, 0.1)`, token `--shadow-hud`): the cutaway theater dialog only, over a backdrop of `rgba(24, 34, 43, 0.55)` with a 4px blur.
- Satellite mode strengthens Edge and Dialog (see Colors → Satellite overrides).

### Named Rules
**The Hairline Before Shadow Rule.** A surface is separated by a 1px rule first. A wide soft shadow under a 1px border is not used on HUD plates; only the dialog carries the wide shadow.

**The Glass Is For Floating Rule.** `backdrop-filter: blur(12px)` (hud-blur) belongs only to plates that float over the map or 3D stage. Docked drawers are solid paper.

## Shapes

Sharp engineering corners: 2px (radius-1) for buttons, inputs, badges, chips and grid frames; 3px (radius-2) for floating plates, segmented groups, cards and tooltips; 4px (radius-3) for the dialog and scrollbar thumbs. Nothing is rounder than 4px except true dots (50%): plant swatches, callout dots, validation points, the live pulse. Hairline elements such as swatch bars and slider tracks use 1px. The slider thumb is a 12×16px square-shouldered block with an inset hydro ring. The scale bar is an open-topped 48px ink bracket. Curtain swatches are square (0 radius).

## Components

### Top Bar
Quiet paper strip with a datum line underneath. 48px tall, paper, 1px rule bottom border. The brand mark is a 22px ink-framed square with a hydro river curve and a copper stepped head-drop line, next to "OpenEgiz Hydro" (14px / 600, `translate="no"`). View tabs are full-height text buttons: ink-2, hover shows ink plus a rule-strong underline, active shows hydro-ink / 600 plus a 2px hydro underline. The language switch (EN | ҚАЗ) is a 2px-padded raised group; the active button is solid ink with paper-raised text.

### Floating HUD Plates
Frosted survey glass, ruled and tight. hud-bg plus 12px blur, 1px rule border, radius-2, Edge shadow. Pill triggers (Filters, Layers, Top Rivers) are 34px tall. A pill that floats on the map (`.pill-btn.float-surface`, e.g. Layers) carries the HUD fill and blur itself, since the bare `.pill-btn` is transparent; over satellite imagery its ink label stays above 13:1. When open they get a hydro-soft tint layered over the opaque HUD fill, so they stay legible over imagery, and the chevron rotates 180°. The active-filter count is a 18px hydro chip in mono.

### Segmented Controls
Used for 2D/3D, basemap, region presets, scenarios and camera presets. A 2px-padded group (rule border, radius-2, paper-raised or HUD glass) of 28px buttons (13px / 500, radius-1). Hover: paper-sunk. Active or `aria-pressed="true"`: solid hydro with white text. Compact variants (cutaway camera bar) drop to 24px and 12px with 5px side padding. The compact bar never wraps: when the Kazakh labels do not fit a 1024px passport it scrolls sideways inside itself, and a scroll-linked edge fade marks the side that has more presets. Scenario toggles (Normal / Drought −30% / Wet +25%) are a 3-column grid of the same buttons.

### Buttons
- **Primary** (copper, 40px, 14px / 600, radius-1): only "Promote to Digital Twin". Hover: copper-ink.
- **Secondary / action** (paper-raised, rule border, 34px, 13px / 500): hover darkens the border to rule-strong on paper.
- **Text button** (32px): bordered raised button; `.active` / `.strong` take a hydro border and hydro-ink text (active adds hydro-soft).
- **Icon button** (30×30px, transparent): hover shows paper-sunk plus a rule border.
- **Link button**: hydro, 1px underline at 3px offset.

### Layers Popover Rows
A 320px HUD popover of 32px rows laid out as checkbox (16px) | swatch (22px) | label. Hover: paper-sunk. Unchecked rows fade to ink-2 and their swatch goes grayscale at 40% opacity. The first row is always Terrain (a 3D relief swatch). Other swatches mirror the map: 3px hydro river bar, 4px copper cascade bar, 7×15px hydro→copper head-column gradient, ink plant dot with paper ring, ochre excluded bar, violet SWOT bar, and dashed violet blind-zone box.

### Telemetry Strip + Scale Bar
One compact non-interactive HUD row: Lat / Lon / Elev cells (key in ink-3 sans, value in ink mono, right-aligned with min-widths 7.5ch / 6ch so digits never jump). After a rule divider comes the scale bar: an open-topped ink bracket (≤ 96px, nice 1/2/5×10ⁿ distances) plus a mono label. Labels are 12px; line-height 1.

### Hover Tooltip
A raised paper card (rule-strong border, radius-2, Edge shadow, 168–260px wide, `pointer-events: none`) placed by transform. The title (13px / 600) leads and the kind follows it as an ink-3 meta line, never above it; and a rule-topped two-column `dl` holds ink-2 keys and right-aligned mono values. The CSS adds no offset; the caller's transform includes it.

### Site Passport Datasheet
A solid paper drawer with a rule-strong left edge and the Drawer shadow. The whole drawer scrolls; the tabs and footer are sticky.
- **Header**: the 18px balanced title leads, sharing its row with the close button; nothing sits above it. Beneath it a meta line carries the type badge (existing plants only, hydro wash; candidate titles already say "candidate") and the subtitle.
- **KPI matrix**: a ruled 2×2 grid. The cells are flush and the 1px gaps show the rule colour through, so the grid draws its own hairlines. Each cell is paper-raised with a 12px ink-3 label and an 18px mono figure plus unit. Exactly four cells.
- **Status badges**: 22px, sharp, 12px. Teal (compliant), ochre / ochre-solid (risk, no-go), copper (stress only), violet solid (SWOT observed), violet dashed (blind zone).
- **Tabs**: text tabs on a shared baseline rule; active is hydro-ink / 600 with a 2px hydro underline.
- **Accordions**: native `details` with a rule bottom border, 40px summary (13px / 600), and a hairline chevron that rotates from 45° to −135°. Hover turns hydro-ink.
- **Spec grid**: label | mono value rows on rule-faint separators, values right-aligned.
- **Pre-feasibility note**: ochre-soft ground, rule border, 12px ink-2.
- **Footer**: sticky, rule-topped; the copper primary CTA, then two equal text buttons (one is "Focus on Map").

### Cutaway Stage, Theater Dialog and Callout Pins
- **Compact stage**: a 240px viewport on a paper-sunk stage (rule border, radius-2) with a camera bar overlaid at the bottom: compact glass segmented presets (Overview / Intake / Turbine / Section) and a 28px expand icon button. Grab and grabbing cursors.
- **Theater dialog**: native `<dialog>` at `100vw/100vh − 48px` (−32px below 1240px), paper, rule-strong border, radius-3, Dialog shadow, dimmed and blurred backdrop. `display: none` when closed, flex column when open. The head has title + sans sub (tabular numerals), scenario segments and the eco badge. The stage has a glass toolbar centred at the bottom (camera presets + callouts toggle) and a 256px glass readout `dl` at the top-right, with ink-2 terms and right-aligned 13px mono values on rule rows.
- **Callout pins**: a 0×0 anchor at `translate(x, y)` with an 8px current-colour dot ringed in paper-raised. The tag sits 12px to the right on a raised paper ticket (rule-strong border, radius-1) with an 8px leader line, ink-2 key and mono value. Colour: ink by default; copper for intake elevation, net head and eco-flow under stress; teal for compliant eco-flow. `.is-hidden` fades to 0. `.flip` (pins near the right stage edge) mirrors the ticket 12px to the left of the dot with the leader on its right. There is never text inside the WebGL scene.

### River Profile Drawer
A bottom-docked paper drawer (rule-strong top edge). The 38px header has the title, mono meta and a hydro-ink mono cursor readout; the idle hint in the same slot is prose, so it is sans ink-3, ellipsized with the full sentence in its title. When a profile has no-go ranges, a small ruled key at the plot's top-right shows the hatch swatch with its label. The SVG profile shows a shaded fill under the elevation curve, a hairline grid with tick marks, and kilometre ticks only at whole or half numbers. Cascade steps are hydro-soft boxes with hydro outlines and hydro-ink paths and powerhouse squares. Hover or selection turns a step copper (copper-soft box, copper stroke at 1.5 / 2.2px, copper-ink label). Steps are keyboard-focusable; cursor lines ignore pointer events.

### Validation Scatter + Residual Table
Three scatter cards (paper-raised, rule border, radius-2). Each has a title, a count, and a 4-column stats strip ruled top and bottom with rule-faint dividers. The card is a size container: in ҚАЗ the strip becomes 2×2 once the card is narrower than 400px (any language below 260px), and stat labels wrap at word boundaries. The axes are sized to the card so tick text stays about 11px. Mountain plants are filled hydro dots, lowland plants are open ink-2 rings, and the 1:1 line is dashed ink-3. Hover or focus grows a point to r=6 with an ink stroke. The residual table follows the shared data-table system: paper header with a rule-strong bottom rule, rule-faint rows, right-aligned mono numbers, whole-row hydro-soft hover, and an inset 2px focus outline. Negative residuals are ochre-ink and positive ones hydro-ink. Unmatched plants are greyed out (ink-3 text, grayscale typology tag with a muted-gray border) and carry a dashed "Not located" tag, but stay clickable. To fit 1024px in both languages, header labels wrap and carry the full term in `title`, and the plant, river and typology cells wrap too.

### Twins Roster
A workspace table in the same data-table system, with 9px × 12px cells. The name is 600 ink, a meta line is 12px ink-2, IDs are mono copy-chips, and numbers are right-aligned with sans units. Status pills: teal wash (ok), teal live dot, copper outline wash (alert), dashed muted (no telemetry). Inactive rows switch their text to ink-3 and their pills and chips go grayscale. ID chips are capped at 240px (200px below 1240px) and ellipsized, with the full ID in `title`. Below 1240px the Grafana and OpenEgiz links stack under the "View on Atlas" button. The passport Twin tab shows live readouts as a ruled 2-column grid (the same flush-cell technique as the KPI matrix, 14px mono values).

### Inputs / Fields
32px, paper-raised, rule border, radius-1, mono 13px with tabular numerals (selects use sans). Hover: rule-strong border. Focus: hydro border with the outline pulled to 0 offset. Placeholders are ink-3. Range sliders use a 3px rule track (rule-strong on hover; Firefox progress in hydro) and the square hydro-ringed thumb.

### Map Cartography (signature)
- **Basemaps**: Relief (Esri World Shaded Relief, desaturated, opacity 0.55), Topo (Esri Light Gray base, keyless, no baked labels) and Satellite (Esri World Imagery). Each has a matching label overlay. All are background-filled with paper-sunk (`#ece8df`) so data layers render cleanly when tiles fail. External tiles load through a worker so offline mode is silent.
- **Terrain**: Terrarium DEM at 1.8× exaggeration, with a sky / horizon / fog haze in pale blue-grey and paper tones. Two hillshades approximate multidirectional relief: primary from 315° (strength 0.6 relief / 0.66 topo / 0.1 satellite) and fill from 225° (0.24 / 0.26 / 0). Strength ramps up with zoom so the steppe stays light.
- **Rivers**: hydro lines whose width follows mean discharge (0.7px at 0.5 m³/s up to 5.2px at 400 m³/s), with a paper casing from zoom 6. On satellite they turn a lighter `#4d9bcf`, are thinned to 0.55× at national zoom and get a dark casing that fades in with zoom. Excluded segments go ochre when shown.
- **Diversion corridors**: coloured by net head on a hydro→copper ramp (0 m blue, 20 m slate-blue, 55 m sand, 110 m copper, 260 m deep copper), interpolated in Lab, over a paper casing (dark on satellite). The focused corridor gets a blurred copper glow. The active river backbone shows as a paper casing plus a translucent hydro-ink band beneath its corridors.
- **Head columns**: compact 3D powerhouse extrusions from zoom 5.6 on the same head ramp. Height = base + k × net head, with factor and cap shrinking as zoom grows (80 + 16·h capped at 4000 m at z6, down to 10 + 1.8·h capped at 600 m at z13), so they stay markers rather than spikes.
- **Head curtains**: translucent copper vertical drops, shown only for the focused site and the active backbone's cascade (or by explicit toggle). Height = gross head × terrain exaggeration, capped at 1500 m, opacity 0.4–0.5 with a vertical gradient.
- **Existing plants**: ink-ringed (1.6px) translucent paper circles with a paper halo, radius 6–13px by installed capacity.
- **SWOT**: observed reaches are solid violet at 3.4px; blind zones are a violet-soft fill with a dashed outline. Both are hidden by default.
- Paint transitions are 0ms (draped terrain textures would freeze mid-transition).

### 3D Cutaway Rendering (signature)
A parametric gorge, weir, penstock and powerhouse built from real site attributes (gross/net head, conveyance length, slope, design / turbine / eco flow, turbine class). Three.js r149: sRGB output, ACES Filmic tone mapping at exposure 1.08, PCF soft shadows (updated on demand), a 30° FOV damped orbit camera, and a procedural PMREM studio environment (sky / horizon / ground gradient plus warm and cool light panels) lighting canvas-generated PBR materials (concrete, strata, cobble, steel). The stage clear colour matches paper-sunk in compact mode and a slightly deeper paper (`#e3ded3`) in the theater. Scenarios change the water, not the colours: Drought −30% lowers the level, Wet +25% opens the spillway and raises the head slightly, and eco-stress is shown through the copper callout and badge. Camera presets: overview / intake / turbine / section / reset. When WebGL is missing, a projected Canvas2D drawing of the same model is used and the five callout anchors are still emitted.

### Motion
Transitions are 160ms on `cubic-bezier(0.16, 1, 0.3, 1)` and only touch colour, border, opacity and transform (chevrons). Map flights: 1100ms; pitch changes: 450–600ms; zoom steps: 300ms. Under `prefers-reduced-motion: reduce`, CSS transitions and animations are capped at 1ms, map flights and eases become instant (duration 0), and the cutaway snaps camera presets and scenario visuals instead of easing.

### Accessibility
WCAG AA everywhere. ink-2 and ink-3 are at least 4.5:1 on paper. HUD meta text measures 4.67:1 on relief and 5.35:1 on satellite over a black worst case. The focus ring is a 2px hydro outline at 2px offset (inset −2px inside rows, tabs and lists; 0 on fields and segment buttons). Every control is keyboard-reachable, including profile steps, validation rows and scatter points. Selection is `rgba(15, 92, 138, 0.2)`, the caret is hydro, scrollbars are thin with a rule-strong thumb, and touch-action is set to manipulation.

## Do's and Don'ts

### Do:
- **Do** take every colour, size, radius and spacing from the `:root` tokens in `examples/hydro/portal/static/styles.css`. Map and chart code that can't read CSS variables mirrors the same hex values.
- **Do** separate surfaces with 1px rule hairlines and flush ruled grids (gap 1px over a rule background).
- **Do** set numbers in Plex Mono with `tabular-nums`, right-aligned, with units in 12px sans ink-2.
- **Do** keep floating chrome on hud-bg glass with blur(12px), a rule border, radius-2 and the Edge shadow, and check it against the satellite override.
- **Do** keep copper for the active selection, elevation / head callouts, the single primary CTA and eco-flow stress.
- **Do** grey out (muted-gray, grayscale) excluded or inactive rows while keeping them clickable.
- **Do** add every visible string to both `i18n/en.json` and `i18n/kz.json` with Kazakh Cyrillic units.
- **Do** honour `prefers-reduced-motion` in CSS, map camera calls and the cutaway.

### Don't:
- **Don't** use radii above 4px or pill shapes; only true dots are round.
- **Don't** use dark HUD plates or a dark theme over the map, even on satellite.
- **Don't** use copper for labels, decoration, generic warnings or plain high-risk status (use ochre).
- **Don't** put a wide soft shadow under a 1px-bordered HUD plate.
- **Don't** set HTML text below 12px, or SVG chart text below 10px.
- **Don't** draw text inside the WebGL cutaway scene; use HTML callout pins.
- **Don't** add a third UI language or any Russian strings.
- **Don't** open drawers or curtains by default; the map stays at least 75% unobstructed.
