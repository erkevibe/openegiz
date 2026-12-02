/**
 * OpenEgiz Hydro Portal main controller and public extension API (#88, #89, #90).
 *
 * Atlas information architecture (progressive disclosure):
 *   Layer 0  full-bleed map + four quiet floating controls (filters/objective, camera,
 *            result summary/top rivers, layers & legend)
 *   Layer 1  filter sheet, opened on demand and collapsed whenever a passport opens
 *   Layer 2  Site Passport inspector and longitudinal river profile drawer, opened on selection
 */

import {
  getBackboneProfile,
  getBackbones,
  getPlantPassport,
  getSitePassport,
  getSites,
  getSummary,
} from './api.js';
import { initI18n, onLangChange, setLang, t, tn } from './i18n.js';
import { HydroMap } from './map.js';
import { basinShort, formatNumber, HydroPassport } from './passport.js';
import { HydroCadProfile } from './profile.js';
import { initValidationAndSwot } from './validation.js';

const FILTER_FIELDS = [
  ['filter-basin', 'basin'],
  ['filter-min-power', 'min_power_mw'],
  ['filter-min-head', 'min_head_m'],
  ['filter-max-head', 'max_head_m'],
  ['filter-max-lcoe', 'max_lcoe'],
  ['filter-risk', 'risk_class'],
  ['filter-swot-visibility', 'swot_visibility'],
];

const LAYER_TOGGLES = [
  ['toggle-terrain', 'showTerrain'],
  ['toggle-rivers', 'showRivers'],
  ['toggle-cascades', 'showCascades'],
  ['toggle-curtains', 'showCurtains'],
  ['toggle-existing', 'showExisting'],
  ['toggle-excluded', 'showExcluded'],
  ['toggle-swot-reaches', 'showSwotReaches'],
  ['toggle-blind-zones', 'showBlindZones'],
];

const CAMERA_PRESETS = {
  'btn-cam-kz': { lon: 74.5, lat: 46.8, zoom: 4.9, pitch: 46, bearing: -12 },
  // Centred just south of the Zailiyskiy Alatau crest so the view runs from the Almaty piedmont over
  // the gorges, across the Chilik valley and Kungey Alatau to Issyk-Kul.
  'btn-cam-tianshan': { lon: 77.15, lat: 42.97, zoom: 9.0, pitch: 62, bearing: 168 },
  // Looks north-east up the Bukhtarma reservoir arm into the Altai valleys.
  'btn-cam-altai': { lon: 84.6, lat: 49.35, zoom: 8.2, pitch: 60, bearing: 35 },
};

const BASEMAP_OPTIONS = ['relief', 'topo', 'satellite'];
const BASEMAP_STORAGE_KEY = 'openegiz_hydro_basemap';
/** Gap between the cursor and the hover tooltip, and the minimum margin to the map edge (px). */
const TOOLTIP_OFFSET = 14;
const TOOLTIP_MARGIN = 8;

function readStoredBasemap() {
  try {
    const v = window.localStorage?.getItem(BASEMAP_STORAGE_KEY);
    return BASEMAP_OPTIONS.includes(v) ? v : null;
  } catch {
    return null;
  }
}

function storeBasemap(name) {
  try {
    window.localStorage?.setItem(BASEMAP_STORAGE_KEY, name);
  } catch {
    // Storage may be blocked (private mode); the choice then lasts for this page only.
  }
}

const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

/** 2314.4 -> "2 314" (no-break space grouping, as on survey sheets). */
function fmtGrouped(n) {
  return formatNumber(Math.round(Number(n)), 0);
}

function fmtFixed(n, digits) {
  return Number(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function fmtCoord(value, posKey, negKey) {
  return `${Math.abs(value).toFixed(4)}° ${t(value >= 0 ? posKey : negKey)}`;
}

function fmtPlantStatus(status) {
  const s = Number(status);
  if (s === 1) return t('status.operational');
  if (s === 2) return t('status.planned');
  if (s === 3) return t('status.retired');
  return t('status.missing');
}

const state = {
  summary: null,
  filters: {
    profile: 'max_sustainable_energy',
    basin: '',
    min_power_mw: '',
    min_head_m: '',
    max_head_m: '',
    max_lcoe: '',
    risk_class: '',
    swot_visibility: '',
    strict_only: false,
  },
  backbones: [],
  activeBackboneId: null,
  activeBackboneProfile: null,
  selectedPassport: null,
  lastSitesResp: null,
  activeView: 'atlas',
};

const stateListeners = new Set();
const topViewRenderers = new Map();
const $ = (id) => document.getElementById(id);

function notifyState() {
  for (const fn of stateListeners) {
    fn(state);
  }
}

function fmtInt(n) {
  return formatNumber(Number(n || 0), 0);
}

function updateSummary() {
  const resp = state.lastSitesResp;
  if (!resp) return;
  const mw = Number(resp.total_power_mw || 0);
  const gwh = Number(resp.total_annual_energy_gwh || 0);
  const power = mw >= 1000 ? `${(mw / 1000).toFixed(1)} ${t('unit.gw')}` : `${mw.toFixed(0)} ${t('unit.mw')}`;
  const energy =
    gwh >= 1000 ? `${(gwh / 1000).toFixed(1)} ${t('unit.twh_yr')}` : `${gwh.toFixed(0)} ${t('unit.gwh_yr')}`;
  $('atlas-summary').textContent = `${tn('atlas.sites', resp.total_matching, { n: fmtInt(resp.total_matching) })} · ${power} · ${energy}`;
}

function activeFilterCount() {
  return FILTER_FIELDS.filter(([, key]) => state.filters[key] !== '' && state.filters[key] !== null).length;
}

function updateFilterCount() {
  const n = activeFilterCount();
  const badge = $('filter-count');
  badge.textContent = n > 0 ? String(n) : '';
  badge.classList.toggle('hidden', n === 0);
  $('btn-filters').classList.toggle('has-active', n > 0);
}

/** Floating Atlas panels are mutually exclusive: opening one closes the others. */
const floatingPanels = new Set();

/**
 * Small disclosure controller: a trigger button toggles a panel, keeps aria-expanded in sync,
 * and (for light-dismiss popovers) closes on outside click.
 */
function createDisclosure(trigger, panel, { lightDismiss = true, onChange = null } = {}) {
  const ctl = {
    isOpen: () => !panel.classList.contains('hidden'),
    set(open) {
      if (open === ctl.isOpen()) return;
      if (open) {
        for (const other of floatingPanels) if (other !== ctl) other.close();
      }
      panel.classList.toggle('hidden', !open);
      trigger.setAttribute('aria-expanded', String(open));
      onChange?.(open);
    },
    open: () => ctl.set(true),
    close: () => ctl.set(false),
    toggle: () => ctl.set(!ctl.isOpen()),
  };
  floatingPanels.add(ctl);
  trigger.addEventListener('click', () => ctl.toggle());
  if (lightDismiss) {
    document.addEventListener('pointerdown', (ev) => {
      if (ctl.isOpen() && !panel.contains(ev.target) && !trigger.contains(ev.target)) ctl.close();
    });
  }
  return ctl;
}

async function bootstrap() {
  const initialLang = await initI18n();
  const syncLangButtons = (lang) => {
    document.querySelectorAll('.lang-btn').forEach((b) => {
      const on = b.dataset.lang === lang;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  };
  syncLangButtons(initialLang);
  document.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      setLang(btn.dataset.lang);
      syncLangButtons(btn.dataset.lang);
    });
  });

  state.summary = await getSummary();

  const atlasEl = $('view-atlas');
  const cadEl = $('cad-plane');
  const drawerEl = $('passport-drawer');
  let hydroMap = null;
  let cadProfile = null;
  let passport = null;

  // ---- Floating disclosures -------------------------------------------------
  const filterSheet = createDisclosure($('btn-filters'), $('filter-sheet'), {
    lightDismiss: false,
    onChange: (open) => {
      atlasEl.classList.toggle('filters-open', open);
      if (open) $('filter-basin').focus({ preventScroll: true });
    },
  });
  const riversPopover = createDisclosure($('btn-rivers'), $('rivers-popover'));
  const layersPopover = createDisclosure($('btn-layers'), $('layers-popover'));
  const disclosures = [
    [layersPopover, $('btn-layers')],
    [riversPopover, $('btn-rivers')],
    [filterSheet, $('btn-filters')],
  ];
  $('btn-close-filters').addEventListener('click', () => {
    filterSheet.close();
    $('btn-filters').focus();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    for (const [ctl, trigger] of disclosures) {
      if (ctl.isOpen()) {
        ctl.close();
        trigger.focus();
        ev.preventDefault();
        return;
      }
    }
  });

  // ---- Layer 2: river profile drawer ---------------------------------------
  function setCadOpen(open) {
    cadEl.classList.toggle('hidden', !open);
    atlasEl.classList.toggle('cad-open', open);
    passport?.setProfileOpen(open);
    hydroMap?.setPadding({ bottom: open ? cadEl.offsetHeight : 0 });
    if (open) {
      window.requestAnimationFrame(() => cadProfile.render());
    } else {
      state.activeBackboneId = null;
      state.activeBackboneProfile = null;
      hydroMap?.setActiveBackbone(null);
      renderBackboneList();
    }
  }
  $('btn-close-cad').addEventListener('click', () => setCadOpen(false));

  function renderBackboneList() {
    const container = $('backbone-list');
    container.innerHTML = '';
    if (!state.backbones.length) {
      const empty = document.createElement('p');
      empty.className = 'popover-empty';
      empty.textContent = t('filter.no_backbones');
      container.appendChild(empty);
      return;
    }
    for (const bb of state.backbones) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `backbone-item${bb.backbone_id === state.activeBackboneId ? ' active' : ''}`;
      const main = document.createElement('span');
      main.className = 'backbone-item-main';
      main.textContent = t('filter.backbone_item', {
        basin: basinShort(bb.basin_code),
        length: Math.round(bb.total_length_km).toLocaleString('en-US'),
      });
      const ref = document.createElement('span');
      ref.className = 'backbone-item-ref';
      ref.translate = false;
      ref.textContent = `#${bb.backbone_id}`;
      const sub = document.createElement('span');
      sub.className = 'backbone-item-sub';
      sub.textContent = `${tn('atlas.sites', bb.site_count, { n: fmtInt(bb.site_count) })} · ${bb.total_power_mw.toFixed(0)} ${t('unit.mw')} · ${fmtInt(Math.round(bb.total_annual_energy_gwh))} ${t('unit.gwh_yr')}`;
      btn.append(main, ref, sub);
      btn.addEventListener('click', () => {
        riversPopover.close();
        selectBackbone(bb.backbone_id, { fly: bb });
      });
      container.appendChild(btn);
    }
  }

  async function selectBackbone(backboneId, { fly = null, open = true } = {}) {
    state.activeBackboneId = backboneId;
    const prof = await getBackboneProfile(backboneId, state.filters.profile);
    if (state.activeBackboneId !== backboneId) return;
    state.activeBackboneProfile = prof;
    hydroMap.setActiveBackbone(prof);
    cadProfile.setProfile(prof, state.selectedPassport?.site_id || null);
    if (open) setCadOpen(true);
    renderBackboneList();
    if (fly) {
      hydroMap.flyTo({
        lon: fly.center_lon ?? prof.center_lon,
        lat: fly.center_lat ?? prof.center_lat,
        zoom: 8.6,
        pitch: 52,
        bearing: -18,
      });
    }
    notifyState();
  }

  const warnSelect = (err) => console.warn('Hydro selection failed:', err);

  async function selectSite(siteId, { fly = true } = {}) {
    dismissHover();
    const data = await getSitePassport(siteId);
    state.selectedPassport = data;
    hydroMap.setFocusedSite(siteId);
    passport.open(data);
    if (fly) passport.focusOnMap({ close: false });
    if (!cadEl.classList.contains('hidden')) {
      if (data.backbone_id !== state.activeBackboneId) {
        await selectBackbone(data.backbone_id);
      } else {
        cadProfile.setSelectedSite(siteId);
      }
    }
    notifyState();
  }

  async function selectPlant(featureId, { fly = true } = {}) {
    dismissHover();
    const data = await getPlantPassport(featureId);
    state.selectedPassport = data;
    hydroMap.setFocusedSite(null);
    passport.open(data);
    if (fly) passport.focusOnMap({ close: false });
    cadProfile.setSelectedSite(null);
    notifyState();
  }

  // ---- Map telemetry (cursor position, ground elevation, scale ruler) -------
  const teleLat = $('tele-lat');
  const teleLon = $('tele-lon');
  const teleElev = $('tele-elev');
  const telemetryEl = $('map-telemetry');
  let lastCursor = null;
  let lastScale = null;

  function renderCursor() {
    const c = lastCursor;
    if (!c || !isNum(c.lat) || !isNum(c.lon)) {
      teleLat.textContent = '—';
      teleLon.textContent = '—';
      teleElev.textContent = '—';
      telemetryEl.title = t('atlas.tele_idle');
      return;
    }
    telemetryEl.removeAttribute('title');
    teleLat.textContent = fmtCoord(Number(c.lat), 'atlas.tele_north', 'atlas.tele_south');
    teleLon.textContent = fmtCoord(Number(c.lon), 'atlas.tele_east', 'atlas.tele_west');
    teleElev.textContent = isNum(c.elevation_m) ? `${fmtGrouped(c.elevation_m)} ${t('unit.m')}` : '—';
  }

  function renderScale() {
    const s = lastScale;
    const rule = $('map-scale-rule');
    const label = $('map-scale-label');
    if (!s || !isNum(s.distance_m) || !isNum(s.width_px)) {
      label.textContent = '—';
      return;
    }
    rule.style.width = `${Math.max(8, Math.round(Number(s.width_px)))}px`;
    const d = Number(s.distance_m);
    label.textContent = d >= 1000 ? `${fmtGrouped(d / 1000)} ${t('unit.km')}` : `${fmtGrouped(d)} ${t('unit.m')}`;
  }

  // ---- Map hover tooltip -----------------------------------------------------
  const mapCanvasEl = $('map-canvas');
  const tooltipEl = $('map-hover-tooltip');
  let lastHover = null;
  let mapDragging = false;
  // True while the camera flies programmatically: features slide under a still cursor, so a
  // tooltip anchored to the last pointer position would point at the wrong place.
  let mapFlying = false;
  // Feature whose tooltip was dismissed by a selection; it stays quiet until the pointer leaves it.
  let dismissedHoverKey = null;

  function hideTooltip() {
    tooltipEl.classList.add('hidden');
    tooltipEl.removeAttribute('data-kind');
  }

  const hoverKey = (info) => (info ? `${info.kind}:${info.id}` : null);

  /** Drop the hover tooltip for good (selection, passport open, flight start). */
  function dismissHover() {
    if (lastHover) dismissedHoverKey = hoverKey(lastHover);
    lastHover = null;
    hideTooltip();
  }

  function tooltipRows(info) {
    const p = info.props || {};
    const rows = [];
    const add = (key, value) => rows.push([t(key), value]);
    if (info.kind === 'plant') {
      add('atlas.hover_capacity', isNum(p.design_capacity_mw) ? `${fmtFixed(p.design_capacity_mw, 1)} ${t('unit.mw')}` : t('status.missing'));
      add('atlas.hover_status', fmtPlantStatus(p.status ?? p.operational_status));
      return rows;
    }
    add('atlas.hover_head', isNum(p.net_head_m) ? `${fmtGrouped(p.net_head_m)} ${t('unit.m')}` : t('status.missing'));
    add('atlas.hover_power', isNum(p.power_mw) ? `${fmtFixed(p.power_mw, 1)} ${t('unit.mw')}` : t('status.missing'));
    if (isNum(p.annual_energy_gwh)) {
      const gwh = Number(p.annual_energy_gwh);
      add('atlas.hover_energy', `${fmtFixed(gwh, gwh < 100 ? 1 : 0)} ${t('unit.gwh_yr')}`);
    }
    if (isNum(p.lcoe_usd_mwh)) add('atlas.hover_lcoe', `${fmtFixed(p.lcoe_usd_mwh, 1)} ${t('unit.usd_mwh')}`);
    return rows;
  }

  function tooltipTitle(info) {
    const p = info.props || {};
    if (info.kind === 'plant') return p.name || p.alt_name || info.id || t('atlas.hover_plant');
    // Same heading the Site Passport uses for a candidate site.
    if (p.basin_code && isNum(p.power_mw)) {
      return t('passport.site_title', { basin: basinShort(p.basin_code), mw: fmtFixed(p.power_mw, 1) });
    }
    if (p.basin_code && isNum(p.net_head_m)) {
      return `${basinShort(p.basin_code)} · ${fmtGrouped(p.net_head_m)} ${t('unit.m')}`;
    }
    return t('atlas.hover_site');
  }

  function renderTooltip() {
    const info = lastHover;
    if (!info || mapDragging || mapFlying || state.activeView !== 'atlas') {
      hideTooltip();
      return;
    }
    tooltipEl.replaceChildren();
    const kind = document.createElement('span');
    kind.className = 'tip-kind';
    kind.textContent = t(info.kind === 'plant' ? 'atlas.hover_plant' : 'atlas.hover_site');
    const title = document.createElement('strong');
    title.className = 'tip-title';
    title.textContent = tooltipTitle(info);
    const grid = document.createElement('dl');
    grid.className = 'tip-grid';
    for (const [label, value] of tooltipRows(info)) {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = value;
      grid.append(dt, dd);
    }
    const hint = document.createElement('span');
    hint.className = 'tip-hint';
    hint.textContent = t('atlas.hover_open');
    // Title first; the kind reads as a meta line beneath it, never as a label above the heading.
    tooltipEl.append(title, kind, grid, hint);
    tooltipEl.dataset.kind = info.kind;
    tooltipEl.classList.remove('hidden');
    positionTooltip(info);
  }

  function positionTooltip(info) {
    // Hover coordinates are relative to the map container; the tooltip lives in the atlas view.
    const atlasRect = atlasEl.getBoundingClientRect();
    const mapRect = mapCanvasEl.getBoundingClientRect();
    const ox = mapRect.left - atlasRect.left;
    const oy = mapRect.top - atlasRect.top;
    const w = tooltipEl.offsetWidth;
    const h = tooltipEl.offsetHeight;
    // Keep clear of the passport drawer when it is open.
    const rightEdge = atlasEl.classList.contains('passport-open') ? drawerEl.getBoundingClientRect().left - mapRect.left : mapRect.width;
    let x = info.x + TOOLTIP_OFFSET;
    let y = info.y + TOOLTIP_OFFSET;
    if (x + w > rightEdge - TOOLTIP_MARGIN) x = info.x - TOOLTIP_OFFSET - w;
    if (y + h > mapRect.height - TOOLTIP_MARGIN) y = info.y - TOOLTIP_OFFSET - h;
    x = Math.max(TOOLTIP_MARGIN, Math.min(x, rightEdge - w - TOOLTIP_MARGIN));
    y = Math.max(TOOLTIP_MARGIN, Math.min(y, mapRect.height - h - TOOLTIP_MARGIN));
    tooltipEl.style.transform = `translate(${Math.round(x + ox)}px, ${Math.round(y + oy)}px)`;
  }

  mapCanvasEl.addEventListener('pointerdown', () => {
    mapDragging = true;
    hideTooltip();
  });
  window.addEventListener('pointerup', () => {
    mapDragging = false;
  });

  hydroMap = new HydroMap({
    containerId: 'map-canvas',
    tilesMode: state.summary.tiles_mode,
    // Fire-and-forget selections: a dropped request must not surface as an uncaught rejection.
    onSelectSite: (id) => selectSite(id).catch(warnSelect),
    onSelectPlant: (id) => selectPlant(id).catch(warnSelect),
    onHover: (info) => {
      const key = hoverKey(info);
      if (key !== dismissedHoverKey) dismissedHoverKey = null;
      lastHover = dismissedHoverKey ? null : info;
      renderTooltip();
    },
    onCursor: (c) => {
      lastCursor = c;
      renderCursor();
    },
    onScale: (s) => {
      lastScale = s;
      renderScale();
    },
  });
  renderCursor();

  // ---- Basemap switcher (restored from the previous visit) -------------------
  const basemapButtons = [...document.querySelectorAll('[data-basemap-option]')];
  function applyBasemap(name, { persist = true } = {}) {
    if (!BASEMAP_OPTIONS.includes(name)) return;
    hydroMap.setBasemap(name);
    document.documentElement.dataset.basemap = name;
    for (const btn of basemapButtons) {
      const on = btn.dataset.basemapOption === name;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    }
    if (persist) storeBasemap(name);
  }
  applyBasemap(readStoredBasemap() || 'relief', { persist: false });
  for (const btn of basemapButtons) {
    btn.addEventListener('click', () => applyBasemap(btn.dataset.basemapOption));
  }

  cadProfile = new HydroCadProfile({
    onHoverSegment: (seg) => hydroMap.setHoverCursor(seg.mid_lon, seg.mid_lat),
    onLeave: () => hydroMap.setHoverCursor(null, null),
    onSelectStep: (step) => selectSite(step.site_id).catch(warnSelect),
  });

  passport = new HydroPassport({
    onFlyTo: (opts) => hydroMap.flyTo(opts),
    onOpenBackbone: (backboneId) => {
      const isShowing = !cadEl.classList.contains('hidden') && state.activeBackboneId === backboneId;
      if (isShowing) setCadOpen(false);
      else selectBackbone(backboneId);
    },
    onOpen: () => {
      dismissHover();
      // Keep the map readable at 1024 px: the passport replaces the filter sheet.
      filterSheet.close();
      riversPopover.close();
      layersPopover.close();
      atlasEl.classList.add('passport-open');
      hydroMap.setPadding({ right: drawerEl.offsetWidth });
      passport.setProfileOpen(!cadEl.classList.contains('hidden') && state.activeBackboneId === state.selectedPassport?.backbone_id);
    },
    onClose: () => {
      state.selectedPassport = null;
      hydroMap.setFocusedSite(null);
      atlasEl.classList.remove('passport-open');
      hydroMap.setPadding({ right: 0 });
      cadProfile.setSelectedSite(null);
      notifyState();
    },
  });

  // Public extension API for #88 (Validation/SWOT), #89 (3D Cutaway/What-If), #90 (Twin Promotion)
  // Exposed before the map finishes loading so extension modules can register immediately.
  window.HydroPortal = {
    getState: () => state,
    onStateChange: (fn) => {
      stateListeners.add(fn);
      return () => stateListeners.delete(fn);
    },
    registerPassportTab: (tabName, renderFn) => passport.registerTabRenderer(tabName, renderFn),
    registerTopView: (viewName, renderFn) => topViewRenderers.set(viewName, renderFn),
    showView,
    flyTo: (opts) => hydroMap.flyTo(opts),
    getMap: () => hydroMap,
    selectSite,
    selectPlant,
    selectBackbone: (backboneId, flyTarget = null) => selectBackbone(backboneId, { fly: flyTarget }),
    setLayerVisibility: (flags) => {
      hydroMap.setLayerVisibility(flags);
      const vis = hydroMap.getLayerVisibility();
      for (const [id, key] of LAYER_TOGGLES) $(id).checked = vis[key];
    },
  };
  window.dispatchEvent(new CustomEvent('hydro:portal-ready'));

  // The map loads in the background; filters, summary and views work without waiting for WebGL.
  hydroMap
    .init()
    .then(() => {
      document.body.dataset.mapReady = 'true';
      // Programmatic flights (no originalEvent) hide the tooltip until the camera settles.
      const map = hydroMap.map;
      if (map?.on) {
        map.on('movestart', (e) => {
          if (e?.originalEvent) return;
          mapFlying = true;
          dismissHover();
        });
        map.on('moveend', () => {
          mapFlying = false;
        });
      }
    })
    .catch((err) => console.warn('Hydro map init failed:', err));

  // Reflect the map's calm defaults in the Layers popover.
  const visibility = hydroMap.getLayerVisibility();
  for (const [id, key] of LAYER_TOGGLES) {
    const input = $(id);
    input.checked = visibility[key];
    input.addEventListener('change', () => hydroMap.setLayerVisibility({ [key]: input.checked }));
  }

  async function refreshFilteredData() {
    updateFilterCount();
    const [sitesResp, bbResp] = await Promise.all([
      getSites({ ...state.filters, limit: 1 }),
      getBackbones({ profile: state.filters.profile, basin: state.filters.basin, limit: 12 }),
    ]);
    state.lastSitesResp = sitesResp;
    state.backbones = bbResp.backbones || [];
    updateSummary();
    renderBackboneList();
    hydroMap.applyFilters(state.filters);

    if (state.activeBackboneId !== null && !cadEl.classList.contains('hidden')) {
      // Cascade steps depend on the objective, so reload the open profile.
      await selectBackbone(state.activeBackboneId);
    }
    notifyState();
  }

  // ---- Objective (single source of truth for the optimization profile) -----
  const profileSelect = $('filter-profile');
  profileSelect.value = state.filters.profile;
  profileSelect.addEventListener('change', () => {
    state.filters.profile = profileSelect.value;
    refreshFilteredData();
  });

  // ---- Filter sheet inputs ---------------------------------------------------
  for (const [id, key] of FILTER_FIELDS) {
    $(id).addEventListener('change', (ev) => {
      state.filters[key] = ev.target.value;
      refreshFilteredData();
    });
  }
  $('btn-reset-filters').addEventListener('click', () => {
    for (const [id, key] of FILTER_FIELDS) {
      state.filters[key] = '';
      $(id).value = '';
    }
    refreshFilteredData();
  });

  // ---- Top view navigation ---------------------------------------------------
  function showView(target) {
    if (!['atlas', 'validation', 'twins'].includes(target)) return;
    state.activeView = target;
    document.querySelectorAll('.nav-btn[data-view]').forEach((b) => {
      const on = b.dataset.view === target;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    for (const v of ['atlas', 'validation', 'twins']) {
      $(`view-${v}`)?.classList.toggle('hidden', v !== target);
    }
    for (const [ctl] of disclosures) ctl.close();
    dismissHover();
    if (target === 'atlas') {
      hydroMap.resize();
    } else if (topViewRenderers.has(target)) {
      topViewRenderers.get(target)($(`view-${target}`), state);
    }
  }
  document.querySelectorAll('.nav-btn[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => showView(btn.dataset.view));
  });

  // ---- Camera cluster --------------------------------------------------------
  const syncPitchButtons = (is3d) => {
    $('btn-cam-3d').classList.toggle('active', is3d);
    $('btn-cam-2d').classList.toggle('active', !is3d);
    $('btn-cam-3d').setAttribute('aria-pressed', String(is3d));
    $('btn-cam-2d').setAttribute('aria-pressed', String(!is3d));
  };
  const setViewMode = (mode) => {
    hydroMap.setViewMode(mode);
    syncPitchButtons(hydroMap.getViewMode() === '3d');
  };
  syncPitchButtons(hydroMap.getViewMode() === '3d');
  $('btn-cam-2d').addEventListener('click', () => setViewMode('2d'));
  $('btn-cam-3d').addEventListener('click', () => setViewMode('3d'));
  for (const [id, preset] of Object.entries(CAMERA_PRESETS)) {
    $(id).addEventListener('click', () => {
      // Regional presets are oblique views: leave flat 2D first. The flight carries its own pitch
      // and cancels the mode switch's ease, so only one camera move is visible.
      if (hydroMap.getViewMode() !== '3d') setViewMode('3d');
      hydroMap.flyTo(preset);
    });
  }
  $('btn-zoom-in').addEventListener('click', () => hydroMap.zoomBy(1));
  $('btn-zoom-out').addEventListener('click', () => hydroMap.zoomBy(-1));

  // Re-render dynamic chrome on EN <-> KZ toggle (extension modules re-render themselves).
  onLangChange(() => {
    renderBackboneList();
    cadProfile.render();
    passport.render();
    updateSummary();
    renderCursor();
    renderScale();
    renderTooltip();
  });

  initValidationAndSwot();
  await refreshFilteredData();
  document.body.dataset.ready = 'true';
}

bootstrap().catch((err) => {
  console.error('Hydro Portal bootstrap error:', err);
});
