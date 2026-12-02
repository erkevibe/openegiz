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
import { basinShort, HydroPassport } from './passport.js';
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
  'btn-cam-tianshan': { lon: 78.6, lat: 43.1, zoom: 7.4, pitch: 58, bearing: -25 },
  'btn-cam-altai': { lon: 84.1, lat: 49.4, zoom: 7.4, pitch: 56, bearing: -15 },
};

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
  return Number(n || 0).toLocaleString('en-US');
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

  async function selectSite(siteId, { fly = true } = {}) {
    const data = await getSitePassport(siteId);
    state.selectedPassport = data;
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
    const data = await getPlantPassport(featureId);
    state.selectedPassport = data;
    passport.open(data);
    if (fly) passport.focusOnMap({ close: false });
    cadProfile.setSelectedSite(null);
    notifyState();
  }

  hydroMap = new HydroMap({
    containerId: 'map-canvas',
    tilesMode: state.summary.tiles_mode,
    onSelectSite: (id) => selectSite(id),
    onSelectPlant: (id) => selectPlant(id),
  });

  cadProfile = new HydroCadProfile({
    onHoverSegment: (seg) => hydroMap.setHoverCursor(seg.mid_lon, seg.mid_lat),
    onLeave: () => hydroMap.setHoverCursor(null, null),
    onSelectStep: (step) => selectSite(step.site_id),
  });

  passport = new HydroPassport({
    onFlyTo: (opts) => hydroMap.flyTo(opts),
    onOpenBackbone: (backboneId) => {
      const isShowing = !cadEl.classList.contains('hidden') && state.activeBackboneId === backboneId;
      if (isShowing) setCadOpen(false);
      else selectBackbone(backboneId);
    },
    onOpen: () => {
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
  const setPitchMode = (is3d) => {
    hydroMap.setPitch(is3d ? 52 : 0);
    syncPitchButtons(is3d);
  };
  $('btn-cam-2d').addEventListener('click', () => setPitchMode(false));
  $('btn-cam-3d').addEventListener('click', () => setPitchMode(true));
  for (const [id, preset] of Object.entries(CAMERA_PRESETS)) {
    $(id).addEventListener('click', () => {
      // Presets carry their own pitch; a separate easeTo would cancel the flight.
      hydroMap.flyTo(preset);
      syncPitchButtons(true);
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
  });

  initValidationAndSwot();
  await refreshFilteredData();
  document.body.dataset.ready = 'true';
}

bootstrap().catch((err) => {
  console.error('Hydro Portal bootstrap error:', err);
});
