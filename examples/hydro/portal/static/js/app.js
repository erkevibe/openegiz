/**
 * OpenEgiz Hydro Portal main controller and public extension API (#88, #89, #90).
 */

import {
  getBackboneProfile,
  getBackbones,
  getPlantPassport,
  getSitePassport,
  getSites,
  getSummary,
} from './api.js';
import { initI18n, onLangChange, setLang, t } from './i18n.js';
import { HydroMap } from './map.js';
import { HydroPassport } from './passport.js';
import { HydroCadProfile } from './profile.js';
import { initValidationAndSwot } from './validation.js';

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
};

const stateListeners = new Set();
const topViewRenderers = new Map();

function notifyState() {
  for (const fn of stateListeners) {
    fn(state);
  }
}

function updateKpiStrip(summary, sitesResp) {
  const fmtInt = (n) => Number(n || 0).toLocaleString('en-US');
  document.getElementById('kpi-segments').textContent = fmtInt(summary?.counts?.river_segments);
  document.getElementById('kpi-plants').textContent = fmtInt(summary?.counts?.existing_plants);
  document.getElementById('kpi-sites').textContent = fmtInt(sitesResp?.total_matching);

  const mw = Number(sitesResp?.total_power_mw || 0);
  const gwh = Number(sitesResp?.total_annual_energy_gwh || 0);
  document.getElementById('kpi-power').textContent = `${mw.toLocaleString('en-US', {
    maximumFractionDigits: 1,
  })} ${t('unit.mw')}`;
  document.getElementById('kpi-energy').textContent =
    gwh >= 1000
      ? `${(gwh / 1000).toFixed(2)} ${t('unit.twh_yr')}`
      : `${gwh.toFixed(1)} ${t('unit.gwh_yr')}`;

  const badge = document.getElementById('tile-mode-badge');
  const tileKey = summary?.tiles_mode === 'martin' ? 'stats.tiles_martin' : 'stats.tiles_fallback';
  badge.setAttribute('data-i18n', tileKey);
  badge.textContent = t(tileKey);
}

function renderBackboneList(onSelectBackbone) {
  const container = document.getElementById('backbone-list');
  container.innerHTML = '';
  if (!state.backbones.length) {
    const empty = document.createElement('div');
    empty.className = 'backbone-item-sub';
    empty.style.padding = '10px';
    empty.textContent = t('filter.no_backbones');
    container.appendChild(empty);
    return;
  }

  for (const bb of state.backbones) {
    const btn = document.createElement('button');
    btn.className = `backbone-item${bb.backbone_id === state.activeBackboneId ? ' active' : ''}`;
    btn.innerHTML = `
      <span class="backbone-item-main">${t('filter.backbone_item', {
        id: bb.backbone_id,
        sites: bb.site_count,
        mw: bb.total_power_mw.toFixed(1),
      })}</span>
      <span class="backbone-item-sub">${t(`basin.${bb.basin_code}`)} · ${bb.total_length_km.toFixed(1)} ${t('unit.km')} · ${bb.total_annual_energy_gwh.toFixed(1)} ${t('unit.gwh_yr')}</span>
    `;
    btn.addEventListener('click', () => onSelectBackbone(bb.backbone_id, bb));
    container.appendChild(btn);
  }
}

async function bootstrap() {
  const initialLang = await initI18n();
  document.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.lang === initialLang);
    btn.addEventListener('click', () => {
      setLang(btn.dataset.lang);
      document.querySelectorAll('.lang-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.lang === btn.dataset.lang);
      });
    });
  });

  state.summary = await getSummary();

  let hydroMap = null;
  let cadProfile = null;
  let passport = null;

  async function selectBackbone(backboneId, flyTarget = null) {
    state.activeBackboneId = backboneId;
    const prof = await getBackboneProfile(backboneId, state.filters.profile);
    state.activeBackboneProfile = prof;
    cadProfile.setProfile(prof, state.selectedPassport?.site_id || null);
    hydroMap.setActiveBackbone(prof);
    renderBackboneList(selectBackbone);
    if (flyTarget) {
      hydroMap.flyTo({
        lon: flyTarget.center_lon ?? prof.center_lon,
        lat: flyTarget.center_lat ?? prof.center_lat,
        zoom: 9.2,
        pitch: 52,
        bearing: -18,
      });
    }
    notifyState();
  }

  async function selectSite(siteId) {
    const data = await getSitePassport(siteId);
    state.selectedPassport = data;
    passport.open(data);
    if (data.backbone_id !== state.activeBackboneId) {
      await selectBackbone(data.backbone_id);
    } else {
      cadProfile.setSelectedSite(siteId);
    }
    notifyState();
  }

  async function selectPlant(featureId) {
    const data = await getPlantPassport(featureId);
    state.selectedPassport = data;
    passport.open(data);
    notifyState();
  }

  hydroMap = new HydroMap({
    containerId: 'map-canvas',
    tilesMode: state.summary.tiles_mode,
    onSelectSite: selectSite,
    onSelectPlant: selectPlant,
  });

  cadProfile = new HydroCadProfile({
    onHoverSegment: (seg) => hydroMap.setHoverCursor(seg.mid_lon, seg.mid_lat),
    onLeave: () => hydroMap.setHoverCursor(null, null),
    onSelectStep: async (step) => {
      const lon = (step.intake_lon + step.powerhouse_lon) * 0.5;
      const lat = (step.intake_lat + step.powerhouse_lat) * 0.5;
      hydroMap.flyTo({ lon, lat, zoom: 11.4, pitch: 58, bearing: -24 });
      await selectSite(step.site_id);
    },
  });

  passport = new HydroPassport({
    onFlyTo: (opts) => hydroMap.flyTo(opts),
    onOpenBackbone: (backboneId) => selectBackbone(backboneId, {}),
  });

  await hydroMap.init();

  async function refreshFilteredData() {
    const [sitesResp, bbResp] = await Promise.all([
      getSites({ ...state.filters, limit: 200 }),
      getBackbones({ profile: state.filters.profile, basin: state.filters.basin, limit: 25 }),
    ]);
    state.backbones = bbResp.backbones || [];
    updateKpiStrip(state.summary, sitesResp);
    renderBackboneList(selectBackbone);
    hydroMap.applyFilters(state.filters);

    if (state.backbones.length > 0) {
      const stillPresent = state.backbones.some((b) => b.backbone_id === state.activeBackboneId);
      const targetId = stillPresent ? state.activeBackboneId : state.backbones[0].backbone_id;
      await selectBackbone(targetId);
    } else {
      state.activeBackboneId = null;
      state.activeBackboneProfile = null;
      cadProfile.setProfile(null);
    }
    notifyState();
  }

  // Optimization Profile switcher
  document.querySelectorAll('.seg-btn[data-profile]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filters.profile = btn.dataset.profile;
      document.querySelectorAll('.seg-btn[data-profile]').forEach((b) => {
        b.classList.toggle('active', b.dataset.profile === state.filters.profile);
      });
      refreshFilteredData();
    });
  });

  // Top view navigation (Atlas / Validation Lab #88 / Twins #90)
  document.querySelectorAll('.nav-btn[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.view;
      document.querySelectorAll('.nav-btn[data-view]').forEach((b) => {
        b.classList.toggle('active', b.dataset.view === target);
      });
      for (const v of ['atlas', 'validation', 'twins']) {
        document.getElementById(`view-${v}`)?.classList.toggle('hidden', v !== target);
      }
      if (topViewRenderers.has(target)) {
        topViewRenderers.get(target)(document.getElementById(`view-${target}`), state);
      }
    });
  });

  // Filter inputs
  const bindInput = (id, key, isCheckbox = false) => {
    const node = document.getElementById(id);
    if (!node) return;
    node.addEventListener('change', () => {
      state.filters[key] = isCheckbox ? node.checked : node.value;
      refreshFilteredData();
    });
  };
  bindInput('filter-basin', 'basin');
  bindInput('filter-min-power', 'min_power_mw');
  bindInput('filter-min-head', 'min_head_m');
  bindInput('filter-max-head', 'max_head_m');
  bindInput('filter-max-lcoe', 'max_lcoe');
  bindInput('filter-risk', 'risk_class');
  bindInput('filter-swot-visibility', 'swot_visibility');
  bindInput('filter-strict', 'strict_only', true);

  document.getElementById('toggle-existing')?.addEventListener('change', (e) => {
    hydroMap.setLayerVisibility({ showExisting: e.target.checked });
  });
  document.getElementById('toggle-curtains')?.addEventListener('change', (e) => {
    hydroMap.setLayerVisibility({ showCurtains: e.target.checked });
  });
  document.getElementById('toggle-swot-reaches')?.addEventListener('change', (e) => {
    hydroMap.setLayerVisibility({ showSwotReaches: e.target.checked });
  });
  document.getElementById('toggle-blind-zones')?.addEventListener('change', (e) => {
    hydroMap.setLayerVisibility({ showBlindZones: e.target.checked });
  });

  document.getElementById('btn-reset-filters')?.addEventListener('click', () => {
    state.filters.basin = '';
    state.filters.min_power_mw = '';
    state.filters.min_head_m = '';
    state.filters.max_head_m = '';
    state.filters.max_lcoe = '';
    state.filters.risk_class = '';
    state.filters.swot_visibility = '';
    state.filters.strict_only = false;
    document.getElementById('filter-basin').value = '';
    document.getElementById('filter-min-power').value = '';
    document.getElementById('filter-min-head').value = '';
    document.getElementById('filter-max-head').value = '';
    document.getElementById('filter-max-lcoe').value = '';
    document.getElementById('filter-risk').value = '';
    document.getElementById('filter-swot-visibility').value = '';
    document.getElementById('filter-strict').checked = false;
    refreshFilteredData();
  });

  // Camera presets
  document.getElementById('btn-cam-2d')?.addEventListener('click', () => {
    hydroMap.setPitch(0);
    document.getElementById('btn-cam-2d').classList.add('active');
    document.getElementById('btn-cam-3d').classList.remove('active');
  });
  document.getElementById('btn-cam-3d')?.addEventListener('click', () => {
    hydroMap.setPitch(52);
    document.getElementById('btn-cam-3d').classList.add('active');
    document.getElementById('btn-cam-2d').classList.remove('active');
  });
  document.getElementById('btn-cam-kz')?.addEventListener('click', () => {
    hydroMap.flyTo({ lon: 74.5, lat: 46.8, zoom: 4.9, pitch: 46, bearing: -12 });
  });
  document.getElementById('btn-cam-tianshan')?.addEventListener('click', () => {
    hydroMap.flyTo({ lon: 78.6, lat: 43.1, zoom: 7.4, pitch: 58, bearing: -25 });
  });
  document.getElementById('btn-cam-altai')?.addEventListener('click', () => {
    hydroMap.flyTo({ lon: 84.1, lat: 49.4, zoom: 7.4, pitch: 56, bearing: -15 });
  });

  // Re-render dynamic views on EN <-> KZ toggle
  onLangChange(() => {
    renderBackboneList(selectBackbone);
    cadProfile.render();
    passport.render();
    getSites({ ...state.filters, limit: 1 }).then((r) => updateKpiStrip(state.summary, r));
  });

  // Public extension API for #88 (Validation/SWOT), #89 (3D Cutaway/What-If), #90 (Twin Promotion)
  window.HydroPortal = {
    getState: () => state,
    onStateChange: (fn) => {
      stateListeners.add(fn);
      return () => stateListeners.delete(fn);
    },
    registerPassportTab: (tabName, renderFn) => passport.registerTabRenderer(tabName, renderFn),
    registerTopView: (viewName, renderFn) => topViewRenderers.set(viewName, renderFn),
    flyTo: (opts) => hydroMap.flyTo(opts),
    selectSite,
    selectPlant,
    selectBackbone,
  };

  initValidationAndSwot();
  await refreshFilteredData();
}

bootstrap().catch((err) => {
  console.error('Hydro Portal bootstrap error:', err);
});
