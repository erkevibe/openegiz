/**
 * Site Passport Engineering Suite Orchestrator (#89).
 *
 * Mounts inside `data-extension-slot="passport-cutaway"` via `window.HydroPortal.registerPassportTab`
 * and synchronizes:
 *   1. Three.js Parametric 3D Gorge & Diversion Cutaway (`cutaway3d.js`): a compact instance in the
 *      passport plus an on-demand full-screen instance in the native `#cutaway-modal` dialog
 *   2. 12-Month Seasonal Hydrograph & Pre-Feasibility What-If Calculator (`whatif.js`)
 *   3. Logarithmic H-Q Turbine Selection Chart (`hq_chart.js`)
 *
 * One scenario value (`controls.scenario`) drives the compact buttons, the dialog buttons, both
 * cutaways and the What-If figures. Digital Twin scenario changes arrive as `hydro:scenario-changed`;
 * local changes are re-announced with `source: 'whatif'` and ignored by this module's own listener,
 * so the event never loops.
 */

import { HydroCutaway3D } from './cutaway3d.js';
import { HydroHqChart } from './hq_chart.js';
import { onLangChange, t } from './i18n.js';
import { basinShort, formatNumber } from './passport.js';
import { computeWhatIfClient, renderHydrographSvg } from './whatif.js';

const hqContextCache = new Map();

async function fetchHqContext(profile) {
  const key = profile || 'max_sustainable_energy';
  if (hqContextCache.has(key)) {
    return hqContextCache.get(key);
  }
  try {
    const resp = await fetch(`/api/engineering/hq-context?profile=${encodeURIComponent(key)}`);
    if (!resp.ok) return null;
    const data = await resp.json();
    hqContextCache.set(key, data);
    return data;
  } catch {
    return null;
  }
}

const SCENARIOS = ['normal', 'drought_30', 'wet_25'];
const CALLOUT_ORDER = ['intakeElev', 'netHead', 'penstockLen', 'powerhouse', 'ecoFlow'];
const CALLOUT_KEYS = {
  intakeElev: 'cutaway.callout_intake',
  netHead: 'cutaway.callout_net_head',
  penstockLen: 'cutaway.callout_penstock',
  powerhouse: 'cutaway.callout_powerhouse',
  ecoFlow: 'cutaway.callout_ecoflow',
};
const COMPACT_PRESETS = [
  ['overview', 'cutaway.cam_overview'],
  ['intake', 'cutaway.cam_intake'],
  ['turbine', 'cutaway.cam_turbine'],
  ['section', 'cutaway.cam_section'],
];

/** Pin tag geometry (px), matching `.callout-tag`: offset from the dot, half height, edge margin. */
const TAG_GAP = 12;
const TAG_HALF_H = 11;
const EDGE_MARGIN = 6;

const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

function esc(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 1842.3 -> "1,842" (EN) / "1 842" (KZ, narrow no-break space) via the shared formatter. */
function fmtGrouped(val) {
  if (!isNum(val)) return t('status.missing');
  return formatNumber(Math.round(Number(val)), 0);
}

function withUnit(text, unitKey) {
  return text === t('status.missing') ? text : `${text} ${t(unitKey)}`;
}

function fmtNum(val, digits = 1) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) {
    return t('status.missing');
  }
  return formatNumber(val, digits);
}

function overlaps(a, b) {
  return a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
}

/** Chrome floating over a cutaway stage (camera bar, readouts) in the callout layer's coordinates. */
function pinObstacles(layer) {
  const stage = layer.closest('.cutaway-stage, .theater-stage');
  if (!stage) return [];
  const base = layer.getBoundingClientRect();
  const nodes = stage.querySelectorAll('.cutaway-stage-bar, .theater-toolbar, .theater-readouts');
  const out = [];
  for (const el of nodes) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    out.push({ l: r.left - base.left, r: r.right - base.left, t: r.top - base.top, b: r.bottom - base.top });
  }
  return out;
}

/** Mark one preset as active (aria-pressed) in a camera preset bar; null clears the bar. */
function syncPresetButtons(bar, active) {
  bar?.querySelectorAll('[data-cam-preset]').forEach((b) => {
    const on = active !== null && b.dataset.camPreset === active;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

/**
 * Report manual camera moves on a cutaway host: orbit drag, wheel zoom and arrow keys leave every
 * preset (null); double-click, Home and 0 return the camera to the overview preset.
 */
function watchManualCamera(host, onPreset) {
  host.addEventListener('pointermove', (e) => {
    if (e.buttons) onPreset(null);
  });
  host.addEventListener('wheel', () => onPreset(null), { passive: true });
  host.addEventListener('dblclick', () => onPreset('overview'));
  host.addEventListener('keydown', (e) => {
    if (e.key === 'Home' || e.key === '0') onPreset('overview');
    else if (/^(Arrow|PageUp|PageDown)|^[-+=_]$/.test(e.key)) onPreset(null);
  });
}

class PassportEngineeringSuite {
  constructor() {
    this.panel = null;
    this.passport = null;
    // Compact cutaway: the instance and its container node survive panel re-renders (language
    // switch, What-If reset) so the WebGL context and compiled shaders are reused.
    this.cutaway = null;
    this.cutawayHost = null;
    this.cutawayKey = null;
    this.theater = null;
    this.theaterCallouts = null;
    this.hqChart = null;
    this.hqContext = null;
    this.lastResult = null;
    this.controls = {
      scenario: 'normal',
      tariff_usd_mwh: 65,
      capex_per_kw: 2400,
      wacc_pct: 9.0,
    };
    this._currentKey = null;
    this._twinScenarios = new Map();
    this._modalWired = false;
    // Active camera preset per instance ('overview' after mount/reset, null after a manual orbit).
    this.compactPreset = 'overview';

    onLangChange(() => {
      if (this.panel && this.passport?.engineering) {
        this._renderStructure();
        this._recomputeAndSync();
      }
      if (this._theaterOpen()) this._renderTheaterText();
    });

    window.addEventListener('hydro:scenario-changed', (evt) => {
      const detail = evt?.detail || {};
      // Our own announcements carry source 'whatif'; reacting to them would only repeat the work.
      if (detail.source === 'whatif') return;
      const scenario = detail.scenario;
      if (!SCENARIOS.includes(scenario)) return;
      if (detail.siteId) this._twinScenarios.set(detail.siteId, scenario);
      if (detail.thingId) this._twinScenarios.set(detail.thingId, scenario);

      if (!this.passport) return;
      const activeSiteKey = this._siteKey(this.passport);
      const activeThingId = this._thingId(this.passport);
      const matchesSite = Boolean(detail.siteId && activeSiteKey && detail.siteId === activeSiteKey);
      const matchesThing = Boolean(detail.thingId && activeThingId && detail.thingId === activeThingId);
      if (!matchesSite && !matchesThing) return;
      this._setScenario(scenario, { announce: false });
    });
  }

  _siteKey(passport) {
    return passport?.site_id || passport?.feature_id || null;
  }

  _thingId(passport) {
    return passport?.twin?.thing_id || passport?.thing_id || null;
  }

  /** Portal state hook: free WebGL contexts once the passport closes or moves on without this tab. */
  onPortalState(state) {
    const selected = state?.selectedPassport || null;
    if (!selected) {
      this._release();
      this.passport = null;
      return;
    }
    // When this tab is visible, renderInto already re-mounted for the new selection.
    if (this.cutaway && this._siteKey(selected) !== this.cutawayKey) this._release();
  }

  _release() {
    const dlg = document.getElementById('cutaway-modal');
    if (dlg?.open) dlg.close();
    this._disposeTheater();
    this.cutaway?.dispose();
    this.cutaway = null;
    this.cutawayHost = null;
    this.cutawayKey = null;
  }

  async renderInto(panel, passport) {
    this.panel = panel;
    this.passport = passport;
    const eng = passport?.engineering;
    if (!eng) {
      this._release();
      panel.innerHTML = `<p class="ext-placeholder">${t('engineering.unavailable')}</p>`;
      return;
    }

    const siteKey = this._siteKey(passport);
    const thingId = this._thingId(passport);
    const syncedScenario =
      (siteKey && this._twinScenarios.get(siteKey)) ||
      (thingId && this._twinScenarios.get(thingId)) ||
      null;
    const isNewSite = siteKey !== this._currentKey;
    if (isNewSite) {
      this._currentKey = siteKey;
      this.controls = {
        scenario: syncedScenario || 'normal',
        ...this._defaultEconomics(eng),
      };
    } else if (syncedScenario) {
      this.controls.scenario = syncedScenario;
    }

    const profile = window.HydroPortal?.getState?.()?.filters?.profile || 'max_sustainable_energy';
    this._renderStructure();
    this._recomputeAndSync();

    // Load national H-Q context asynchronously and update chart without blocking 3D cutaway
    const ctx = await fetchHqContext(profile);
    if (ctx && this.hqChart && this.passport === passport) {
      this.hqContext = ctx;
      this.hqChart.render(ctx, eng.hq_point);
    }
  }

  _defaultEconomics(eng) {
    return {
      tariff_usd_mwh: Math.round(eng.defaults.tariff_usd_mwh || 65),
      capex_per_kw: Math.round(eng.defaults.capex_per_kw || 2400),
      wacc_pct: Number((eng.defaults.wacc_pct || 9.0).toFixed(1)),
    };
  }

  _mountParams() {
    const p = this.passport;
    const params = { ...(p?.engineering?.cutaway_params || {}) };
    if (isNum(p?.elevation_intake_m)) params.elevation_intake_m = Number(p.elevation_intake_m);
    if (isNum(p?.elevation_powerhouse_m)) params.elevation_powerhouse_m = Number(p.elevation_powerhouse_m);
    return params;
  }

  _scenarioButtons() {
    const btn = (id, key) => {
      const on = this.controls.scenario === id;
      return `<button type="button" class="scen-btn${on ? ' active' : ''}" data-scenario="${id}" aria-pressed="${on}">${t(key)}</button>`;
    };
    return [
      btn('normal', 'whatif.scenario_normal'),
      btn('drought_30', 'whatif.scenario_drought'),
      btn('wet_25', 'whatif.scenario_wet'),
    ].join('');
  }

  _renderStructure() {
    if (!this.panel || !this.passport?.engineering) return;
    const eng = this.passport.engineering;
    const cp = eng.cutaway_params;
    const turbineLabel = t(`turbine.${String(cp.turbine_class || 'francis').toLowerCase()}`);
    const regimeKey = eng.defaults.glacier_presence ? 'whatif.regime_glacial' : 'whatif.regime_snowmelt';
    const presetButtons = COMPACT_PRESETS.map(([name, key]) => {
      const on = this.compactPreset === name;
      return `<button type="button" class="seg-btn${on ? ' active' : ''}" data-cam-preset="${name}" aria-pressed="${on}">${t(key)}</button>`;
    }).join('');

    this.panel.innerHTML = `
      <div class="eng-suite" data-testid="passport-engineering-suite">
        <!-- 1. Hydrological scenario + compact 3D cutaway -->
        <div class="eng-block">
          <div class="eng-block-header">
            <span class="passport-section-title">${t('cutaway.title')}</span>
            <span class="eng-eco-badge" id="eng-eco-badge"></span>
          </div>

          <div class="scenario-toggle" role="group" aria-label="${esc(t('whatif.scenario_label'))}">
            ${this._scenarioButtons()}
          </div>

          <div class="cutaway-stage" id="eng-cutaway-stage">
            <div class="cutaway-viewport" id="eng-cutaway-viewport"></div>
            <div class="cutaway-callouts" id="eng-cutaway-callouts" aria-hidden="true"></div>
            <div class="cutaway-stage-bar">
              <div class="seg cutaway-cam-presets compact" role="group" aria-label="${esc(t('cutaway.camera_group'))}">
                ${presetButtons}
              </div>
              <button type="button" class="icon-btn cutaway-expand" id="btn-expand-cutaway" aria-haspopup="dialog" aria-controls="cutaway-modal" aria-label="${esc(t('cutaway.expand'))}" title="${esc(t('cutaway.expand'))}">
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M8.5 1.5h4v4M5.5 12.5h-4v-4M12.5 1.5 8 6M1.5 12.5 6 8" fill="none" stroke="currentColor" stroke-width="1.4" /></svg>
              </button>
            </div>
          </div>

          <div class="cutaway-meta-strip">
            <span>${t('cutaway.meta_head', { head: fmtNum(cp.net_head_m, 0) })}</span>
            <span>${t('cutaway.meta_slope', { slope: fmtNum(cp.slope_deg, 1) })}</span>
            <span>${t('cutaway.meta_length', { km: fmtNum(cp.conveyance_length_m / 1000, 2) })}</span>
            <span class="copper">${turbineLabel}</span>
            <span class="cutaway-scenario-flow" id="eng-scenario-flow"></span>
            <span class="cutaway-scenario-energy" id="eng-scenario-energy"></span>
          </div>
          <div class="cutaway-hint">${t('cutaway.orbit_hint')}</div>
        </div>

        <!-- 2. 12-Month Seasonal Hydrograph & What-If Calculator -->
        <div class="eng-block">
          <div class="eng-block-header">
            <span class="passport-section-title">${t('whatif.hydrograph_title')}</span>
            <span class="eng-regime-tag">${t(regimeKey)}</span>
          </div>

          <div class="hydrograph-host" id="eng-hydrograph-host"></div>

          <div class="hydrograph-legend">
            <span><i class="hleg-swatch hleg-diverted"></i>${t('whatif.legend_diverted')}</span>
            <span><i class="hleg-swatch hleg-bypass"></i>${t('whatif.legend_bypass')}</span>
            <span><i class="hleg-swatch hleg-spill"></i>${t('whatif.legend_spill')}</span>
          </div>

          <div class="whatif-controls">
            <div class="whatif-header-row">
              <span class="passport-section-title">${t('whatif.calculator_title')}</span>
              <button type="button" class="text-btn" id="eng-whatif-reset">${t('whatif.reset')}</button>
            </div>

            <label class="slider-row">
              <div class="slider-label-row">
                <span>${t('whatif.tariff_label')}</span>
                <span class="slider-val" id="val-tariff">${this.controls.tariff_usd_mwh} ${t('unit.usd_mwh')}</span>
              </div>
              <input id="slider-tariff" type="range" min="30" max="130" step="1" value="${this.controls.tariff_usd_mwh}" />
            </label>

            <label class="slider-row">
              <div class="slider-label-row">
                <span>${t('whatif.capex_label')}</span>
                <span class="slider-val" id="val-capex">${this.controls.capex_per_kw} ${t('unit.usd_kw')}</span>
              </div>
              <input id="slider-capex" type="range" min="1200" max="5500" step="50" value="${this.controls.capex_per_kw}" />
            </label>

            <label class="slider-row">
              <div class="slider-label-row">
                <span>${t('whatif.wacc_label')}</span>
                <span class="slider-val" id="val-wacc">${this.controls.wacc_pct.toFixed(1)} ${t('unit.percent')}</span>
              </div>
              <input id="slider-wacc" type="range" min="4" max="16" step="0.5" value="${this.controls.wacc_pct}" />
            </label>
          </div>

          <div class="whatif-kpi-grid" id="eng-whatif-kpis">
            <div class="wkpi">
              <span class="wkpi-label">${t('whatif.kpi_energy')}</span>
              <span class="wkpi-val" id="wkpi-energy">—</span>
            </div>
            <div class="wkpi">
              <span class="wkpi-label">${t('whatif.kpi_cf')}</span>
              <span class="wkpi-val" id="wkpi-cf">—</span>
            </div>
            <div class="wkpi">
              <span class="wkpi-label">${t('whatif.kpi_lcoe')}</span>
              <span class="wkpi-val" id="wkpi-lcoe">—</span>
            </div>
            <div class="wkpi">
              <span class="wkpi-label">${t('whatif.kpi_payback')}</span>
              <span class="wkpi-val" id="wkpi-payback">—</span>
            </div>
            <div class="wkpi">
              <span class="wkpi-label">${t('whatif.kpi_npv')}</span>
              <span class="wkpi-val" id="wkpi-npv">—</span>
            </div>
            <div class="wkpi">
              <span class="wkpi-label">${t('whatif.kpi_ecoflow')}</span>
              <span class="wkpi-val" id="wkpi-ecoflow">—</span>
            </div>
          </div>

          <div class="prefeasibility-note">${t('whatif.prefeasibility_disclaimer')}</div>
        </div>

        <!-- 3. Logarithmic H-Q Turbine Selection Chart -->
        <div class="eng-block">
          <div class="eng-block-header">
            <span class="passport-section-title">${t('hq.title')}</span>
            <span class="eng-hq-coord">H ${fmtNum(eng.hq_point.net_head_m, 1)} ${t('unit.m')} · Q ${fmtNum(eng.hq_point.q_turbine_m3s, 2)} ${t('unit.m3s')}</span>
          </div>
          <div class="hq-host" id="eng-hq-host"></div>
          <div class="hq-legend">
            <span><i class="hq-dot-active"></i>${t('hq.legend_selected')}</span>
            <span><i class="hq-dot-site"></i>${t('hq.legend_sites')}</span>
            <span><i class="hq-dot-plant"></i>${t('hq.legend_plants')}</span>
          </div>
        </div>
      </div>
    `;

    this._mountCompactCutaway();

    // Mount H-Q Chart
    const hqHost = this.panel.querySelector('#eng-hq-host');
    this.hqChart = new HydroHqChart(hqHost, {
      onSelectSite: (id) => window.HydroPortal?.selectSite?.(id),
      onSelectPlant: (id) => window.HydroPortal?.selectPlant?.(id),
    });
    this.hqChart.render(this.hqContext, eng.hq_point);

    // Scenario buttons (shared state with the expanded view and the Digital Twin)
    this.panel.querySelectorAll('.scen-btn[data-scenario]').forEach((btn) => {
      btn.addEventListener('click', () => this._setScenario(btn.dataset.scenario));
    });

    // Compact camera presets drive only the compact instance.
    const compactBar = this.panel.querySelector('.cutaway-stage .cutaway-cam-presets');
    compactBar?.querySelectorAll('[data-cam-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.cutaway?.setCameraPreset(btn.dataset.camPreset);
        this.compactPreset = btn.dataset.camPreset === 'reset' ? 'overview' : btn.dataset.camPreset;
        syncPresetButtons(compactBar, this.compactPreset);
      });
    });
    this.panel.querySelector('#btn-expand-cutaway')?.addEventListener('click', () => this._openTheater());

    // Wire What-If sliders
    const bindSlider = (id, key, valId, unitKey, digits = 0) => {
      const input = this.panel.querySelector(`#${id}`);
      const out = this.panel.querySelector(`#${valId}`);
      if (!input) return;
      input.addEventListener('input', () => {
        this.controls[key] = Number(input.value);
        if (out) {
          out.textContent = `${Number(input.value).toFixed(digits)} ${t(unitKey)}`;
        }
        this._recomputeAndSync();
      });
    };
    bindSlider('slider-tariff', 'tariff_usd_mwh', 'val-tariff', 'unit.usd_mwh', 0);
    bindSlider('slider-capex', 'capex_per_kw', 'val-capex', 'unit.usd_kw', 0);
    bindSlider('slider-wacc', 'wacc_pct', 'val-wacc', 'unit.percent', 1);

    // Reset button
    this.panel.querySelector('#eng-whatif-reset')?.addEventListener('click', () => {
      const scenarioChanged = this.controls.scenario !== 'normal';
      this.controls = { scenario: 'normal', ...this._defaultEconomics(eng) };
      this._renderStructure();
      this._recomputeAndSync();
      this._syncScenarioButtons();
      if (scenarioChanged) this._announceScenario();
    });
  }

  _mountCompactCutaway() {
    const slot = this.panel.querySelector('#eng-cutaway-viewport');
    if (!slot) return;
    const siteKey = this._siteKey(this.passport);
    if (this.cutaway && this.cutawayHost) {
      // Re-attach the live viewport (canvas + WebGL context) in place of the fresh placeholder.
      slot.replaceWith(this.cutawayHost);
      if (this.cutawayKey !== siteKey) {
        this.cutaway.mount(this._mountParams(), null);
        this.cutawayKey = siteKey;
        this.compactPreset = 'overview';
        syncPresetButtons(this.panel.querySelector('.cutaway-stage .cutaway-cam-presets'), 'overview');
      }
      return;
    }
    this.cutawayHost = slot;
    this.compactPreset = 'overview';
    watchManualCamera(slot, (preset) => {
      this.compactPreset = preset;
      syncPresetButtons(this.panel?.querySelector('.cutaway-stage .cutaway-cam-presets'), preset);
    });
    this.cutaway = new HydroCutaway3D(slot, {
      variant: 'compact',
      onCallouts: (list) => this._renderPins(this.panel?.querySelector('#eng-cutaway-callouts'), list),
    });
    this.cutaway.mount(this._mountParams(), null);
    this.cutawayKey = siteKey;
  }

  _setScenario(scenario, { announce = true } = {}) {
    if (!SCENARIOS.includes(scenario)) return;
    const changed = scenario !== this.controls.scenario;
    this.controls.scenario = scenario;
    this._syncScenarioButtons();
    this._recomputeAndSync();
    if (announce && changed) this._announceScenario();
  }

  _announceScenario() {
    if (!this.passport) return;
    window.dispatchEvent(
      new CustomEvent('hydro:scenario-changed', {
        detail: {
          scenario: this.controls.scenario,
          siteId: this._siteKey(this.passport),
          thingId: this._thingId(this.passport),
          source: 'whatif',
        },
      })
    );
  }

  _syncScenarioButtons() {
    const scenario = this.controls.scenario;
    const sync = (btn, value) => {
      const on = value === scenario;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    };
    this.panel?.querySelectorAll('.scen-btn[data-scenario]').forEach((b) => sync(b, b.dataset.scenario));
    document.querySelectorAll('.theater-scen-btn[data-theater-scenario]').forEach((b) => sync(b, b.dataset.theaterScenario));
  }

  // ----- expanded (theater) view -------------------------------------------

  _theaterOpen() {
    return Boolean(document.getElementById('cutaway-modal')?.open);
  }

  _wireModal() {
    if (this._modalWired) return;
    const dlg = document.getElementById('cutaway-modal');
    if (!dlg) return;
    this._modalWired = true;
    document.getElementById('cutaway-modal-close')?.addEventListener('click', () => this._closeTheater());
    // A click whose target is the dialog itself and lands outside its box hit the backdrop.
    dlg.addEventListener('click', (ev) => {
      if (ev.target !== dlg) return;
      const r = dlg.getBoundingClientRect();
      const inside = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
      if (!inside) this._closeTheater();
    });
    // The native 'close' event is queued and can lag behind busy WebGL frames, so Escape ('cancel')
    // releases the expanded instance right away; 'close' remains the catch-all (dlg.close() calls).
    dlg.addEventListener('cancel', () => this._onTheaterClosed());
    dlg.addEventListener('close', () => {
      this._onTheaterClosed();
      this._restoreFocus();
    });
    dlg.querySelectorAll('.theater-scen-btn[data-theater-scenario]').forEach((btn) => {
      btn.addEventListener('click', () => this._setScenario(btn.dataset.theaterScenario));
    });
    const theaterBar = dlg.querySelector('.cutaway-cam-presets');
    theaterBar?.querySelectorAll('[data-cam-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.camPreset;
        this.theater?.setCameraPreset(name);
        syncPresetButtons(theaterBar, name === 'reset' ? 'overview' : name);
      });
    });
    const theaterCanvas = document.getElementById('cutaway-modal-canvas');
    if (theaterCanvas) watchManualCamera(theaterCanvas, (preset) => syncPresetButtons(theaterBar, preset));
    const toggle = document.getElementById('toggle-cutaway-callouts');
    toggle?.addEventListener('change', () => {
      document.getElementById('cutaway-modal-callouts')?.classList.toggle('hidden', !toggle.checked);
      this.theater?.setCalloutsVisible(toggle.checked);
    });
  }

  _openTheater() {
    if (!this.passport?.engineering) return;
    this._wireModal();
    const dlg = document.getElementById('cutaway-modal');
    if (!dlg || dlg.open) return;
    this.cutaway?.setPaused(true);
    this._syncScenarioButtons();
    // A fresh expanded instance starts at the overview camera.
    syncPresetButtons(dlg.querySelector('.cutaway-cam-presets'), 'overview');
    const layer = document.getElementById('cutaway-modal-callouts');
    const showPins = document.getElementById('toggle-cutaway-callouts')?.checked !== false;
    layer.replaceChildren();
    layer.classList.toggle('hidden', !showPins);
    this.theaterCallouts = null;
    this._renderTheaterText();
    this._renderEcoBadge(document.getElementById('cutaway-modal-eco'));
    dlg.showModal();

    // Mount after showModal so the stage has its laid-out size.
    this.theater = new HydroCutaway3D(document.getElementById('cutaway-modal-canvas'), {
      variant: 'theater',
      onCallouts: (list) => {
        this.theaterCallouts = list;
        this._renderPins(layer, list);
      },
    });
    this.theater.mount(this._mountParams(), this.lastResult?.cutawayState || null);
    if (!showPins) this.theater.setCalloutsVisible(false);
  }

  _disposeTheater() {
    this.theater?.dispose();
    this.theater = null;
    this.theaterCallouts = null;
    document.getElementById('cutaway-modal-callouts')?.replaceChildren();
  }

  _closeTheater() {
    const dlg = document.getElementById('cutaway-modal');
    if (dlg?.open) dlg.close();
    this._onTheaterClosed();
    this._restoreFocus();
  }

  /** Idempotent: dispose the expanded instance and resume the compact one. */
  _onTheaterClosed() {
    if (!this.theater) return;
    this._disposeTheater();
    this.cutaway?.setPaused(false);
  }

  /**
   * The dialog restores focus to the element that opened it; after a language switch that button
   * was re-rendered, so focus would stay in the closed dialog or fall back to <body>. Hand it to the
   * current Expand button instead.
   */
  _restoreFocus() {
    const active = document.activeElement;
    const dlg = document.getElementById('cutaway-modal');
    if (active && active !== document.body && active.isConnected && !dlg?.contains(active)) return;
    const trigger = this.panel?.querySelector('#btn-expand-cutaway');
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  }

  _renderTheaterText() {
    const p = this.passport;
    const cp = p?.engineering?.cutaway_params;
    if (!cp) return;
    const sub = document.getElementById('cutaway-modal-sub');
    if (sub) sub.textContent = this._siteHeading(p);
    const dl = document.getElementById('cutaway-modal-readouts');
    if (dl) {
      const stress = Boolean(this.lastResult?.cutawayState?.ecoStress);
      const turbine = t(`turbine.${String(cp.turbine_class || 'francis').toLowerCase()}`);
      const rows = [
        ['cutaway.readout_gross_head', withUnit(fmtGrouped(cp.gross_head_m), 'unit.m')],
        ['cutaway.readout_net_head', withUnit(fmtGrouped(cp.net_head_m), 'unit.m')],
        ['cutaway.readout_design_flow', withUnit(fmtNum(cp.q_design_m3s, 2), 'unit.m3s')],
        ['cutaway.readout_turbine_flow', withUnit(fmtNum(cp.q_turbine_m3s, 2), 'unit.m3s')],
        ['cutaway.readout_eco_flow', withUnit(fmtNum(cp.eco_flow_m3s, 2), 'unit.m3s'), stress ? 'copper' : ''],
        ['cutaway.readout_turbine', turbine],
        [
          'cutaway.readout_conveyance',
          withUnit(fmtNum(isNum(cp.conveyance_length_m) ? cp.conveyance_length_m / 1000 : null, 2), 'unit.km'),
        ],
        ['cutaway.readout_slope', isNum(cp.slope_deg) ? `${fmtNum(cp.slope_deg, 1)}°` : t('status.missing')],
      ];
      dl.replaceChildren(
        ...rows.map(([key, value, cls]) => {
          const row = document.createElement('div');
          const dt = document.createElement('dt');
          dt.textContent = t(key);
          const dd = document.createElement('dd');
          dd.textContent = value;
          if (cls) dd.className = cls;
          row.append(dt, dd);
          return row;
        })
      );
    }
    if (this.theaterCallouts) {
      this._renderPins(document.getElementById('cutaway-modal-callouts'), this.theaterCallouts, { force: true });
    }
  }

  /** Same heading + subtitle the Site Passport shows, built from data so it follows the language. */
  _siteHeading(p) {
    if (p.kind === 'candidate_site') {
      return [
        t('passport.site_title', { basin: basinShort(p.basin_code), mw: fmtNum(p.power_mw, 1) }),
        t('passport.site_subtitle', { id: p.backbone_id, order: p.cascade_order ?? t('status.missing') }),
      ].join(' · ');
    }
    const basin = p.basin_code ? basinShort(p.basin_code) : p.basin_name || '';
    return [p.name || p.feature_id, p.river_name, basin].filter(Boolean).join(' · ');
  }

  _calloutValue(id) {
    const p = this.passport;
    const cp = p?.engineering?.cutaway_params || {};
    switch (id) {
      case 'intakeElev':
        return withUnit(fmtGrouped(p?.elevation_intake_m), 'unit.m');
      case 'netHead':
        return withUnit(fmtGrouped(cp.net_head_m), 'unit.m');
      case 'penstockLen':
        return withUnit(fmtNum(isNum(cp.conveyance_length_m) ? cp.conveyance_length_m / 1000 : null, 2), 'unit.km');
      case 'powerhouse': {
        if (isNum(p?.elevation_powerhouse_m)) return withUnit(fmtGrouped(p.elevation_powerhouse_m), 'unit.m');
        const mw = p?.power_mw ?? p?.design_capacity_mw;
        return withUnit(fmtNum(mw, 1), 'unit.mw');
      }
      case 'ecoFlow':
        return withUnit(fmtNum(cp.eco_flow_m3s, 2), 'unit.m3s');
      default:
        return t('status.missing');
    }
  }

  /**
   * Place HTML pins at the projected anchors; text is refreshed only when it changes. A tag that
   * would run past the stage edge (or into chrome floating over the stage) flips to the dot's left,
   * and tags near the top or bottom edge are nudged back inside.
   */
  _renderPins(layer, list, { force = false } = {}) {
    if (!layer || !Array.isArray(list)) return;
    const stress = Boolean(this.lastResult?.cutawayState?.ecoStress);
    const stageW = layer.clientWidth;
    const stageH = layer.clientHeight;
    const obstacles = pinObstacles(layer);
    // An anchor hidden under floating chrome (readouts, toolbar) would leave a tag pointing at nothing.
    const underChrome = (c) => obstacles.some((o) => c.x >= o.l && c.x <= o.r && c.y >= o.t && c.y <= o.b);
    const shown = (c) => c.visible && !underChrome(c);
    // Visible dots are obstacles for every other pin's tag; placed tags join the list as we go.
    const dots = list
      .filter((c) => shown(c) && CALLOUT_KEYS[c.id])
      .map((c) => ({ id: c.id, l: c.x - 6, r: c.x + 6, t: c.y - 6, b: c.y + 6 }));
    const placed = [];
    for (const c of list) {
      if (!CALLOUT_KEYS[c.id]) continue;
      let pin = layer.querySelector(`.callout-pin[data-callout="${c.id}"]`);
      let textChanged = force;
      if (!pin) {
        pin = document.createElement('div');
        pin.className = 'callout-pin';
        pin.dataset.callout = c.id;
        pin.innerHTML =
          '<span class="callout-dot"></span><span class="callout-tag"><span class="callout-key"></span><span class="callout-val"></span></span>';
        const order = CALLOUT_ORDER.indexOf(c.id);
        const next = [...layer.children].find((el) => CALLOUT_ORDER.indexOf(el.dataset.callout) > order);
        layer.insertBefore(pin, next || null);
        textChanged = true;
      }
      const x = Math.round(c.x);
      const y = Math.round(c.y);
      pin.style.transform = `translate(${x}px, ${y}px)`;
      pin.classList.toggle('is-hidden', !shown(c));
      pin.classList.toggle('stress', c.id === 'ecoFlow' && stress);
      const key = t(CALLOUT_KEYS[c.id]);
      const val = this._calloutValue(c.id);
      const keyEl = pin.querySelector('.callout-key');
      const valEl = pin.querySelector('.callout-val');
      if (textChanged || keyEl.textContent !== key) {
        keyEl.textContent = key;
        textChanged = true;
      }
      if (textChanged || valEl.textContent !== val) {
        valEl.textContent = val;
        textChanged = true;
      }
      const tag = pin.querySelector('.callout-tag');
      // Measure only when the text changed: offsetWidth forces layout.
      if (textChanged || !pin._tagW) pin._tagW = tag.offsetWidth;
      if (shown(c) && stageW > 0) {
        const blockers = obstacles.concat(placed, dots.filter((d) => d.id !== c.id));
        placed.push(this._placeTag(pin, tag, x, y, pin._tagW, stageW, stageH, blockers));
      }
    }
  }

  /** Choose the first clear side for a tag (right, left, then shifted a row down or up); returns its box. */
  _placeTag(pin, tag, x, y, tagW, stageW, stageH, obstacles) {
    const rowH = TAG_HALF_H * 2 + 2;
    // Keep the tag inside the stage vertically before trying sides.
    let baseDy = 0;
    if (y - TAG_HALF_H < EDGE_MARGIN) baseDy = EDGE_MARGIN - (y - TAG_HALF_H);
    else if (y + TAG_HALF_H > stageH - EDGE_MARGIN) baseDy = stageH - EDGE_MARGIN - (y + TAG_HALF_H);
    const boxFor = (flip, dy) => {
      const l = flip ? x - TAG_GAP - tagW : x + TAG_GAP;
      return { l, r: l + tagW, t: y - TAG_HALF_H + dy, b: y + TAG_HALF_H + dy };
    };
    const inStage = (b) => b.l >= EDGE_MARGIN && b.r <= stageW - EDGE_MARGIN && b.t >= 0 && b.b <= stageH;
    const clear = (b) => inStage(b) && !obstacles.some((o) => overlaps(b, o));
    const candidates = [
      [false, baseDy],
      [true, baseDy],
      [false, baseDy + rowH],
      [true, baseDy + rowH],
      [false, baseDy - rowH],
      [true, baseDy - rowH],
    ];
    let choice = candidates.find(([flip, dy]) => clear(boxFor(flip, dy)));
    if (!choice) {
      // Nothing is clear: stay on the row, on whichever side keeps the tag inside the stage.
      choice = [!inStage(boxFor(false, baseDy)) && (inStage(boxFor(true, baseDy)) || x > stageW - x), baseDy];
    }
    const [flip, dy] = choice;
    pin.classList.toggle('flip', flip);
    const translate = dy ? `0 ${Math.round(dy)}px` : '';
    if (tag.style.translate !== translate) tag.style.translate = translate;
    return boxFor(flip, dy);
  }

  _renderEcoBadge(el) {
    const result = this.lastResult;
    if (!el || !result) return;
    if (result.cutawayState.ecoStress) {
      el.className = 'eng-eco-badge stress';
      el.textContent = t('cutaway.eco_stress');
    } else if (result.scenario === 'wet_25') {
      el.className = 'eng-eco-badge wet';
      el.textContent = t('cutaway.spill_active');
    } else {
      el.className = 'eng-eco-badge ok';
      el.textContent = t('cutaway.eco_ok');
    }
  }

  /** Mean river flow and annual energy for the active scenario, with the change against normal. */
  _renderScenarioReadout(defaults, result) {
    const flowEl = this.panel?.querySelector('#eng-scenario-flow');
    const energyEl = this.panel?.querySelector('#eng-scenario-energy');
    if (!flowEl || !energyEl) return;
    const meanQ = result.months.reduce((sum, m) => sum + m.q_river_m3s, 0) / 12;
    const energy = result.economics.annual_energy_gwh;
    const isNormal = result.scenario === 'normal';
    const base = isNormal ? result : computeWhatIfClient(defaults, { ...this.controls, scenario: 'normal' });
    const baseEnergy = base.economics.annual_energy_gwh;
    const pct = (now, ref) => {
      if (!(ref > 0)) return '';
      const d = Math.round(((now - ref) / ref) * 100);
      if (d === 0) return ` ±0${t('unit.percent')}`;
      return ` ${d > 0 ? '+' : '\u2212'}${Math.abs(d)}${t('unit.percent')}`;
    };
    flowEl.textContent = `Q ${fmtNum(meanQ, meanQ < 10 ? 2 : 1)} ${t('unit.m3s')}${isNormal ? '' : pct(result.multiplier, 1)}`;
    energyEl.textContent = `E ${fmtNum(energy, energy < 100 ? 2 : 0)} ${t('unit.gwh_yr')}${isNormal ? '' : pct(energy, baseEnergy)}`;
  }

  _recomputeAndSync() {
    if (!this.panel || !this.passport?.engineering) return;
    const eng = this.passport.engineering;
    const defaults = {
      ...eng.defaults,
      ...eng.cutaway_params,
    };
    const result = computeWhatIfClient(defaults, this.controls);
    this.lastResult = result;

    // 1. Update both 3D cutaways live
    this.cutaway?.updateScenario(result.cutawayState);
    this.theater?.updateScenario(result.cutawayState);

    // 2. Update Eco-Flow status badges (passport + expanded view)
    this._renderEcoBadge(this.panel.querySelector('#eng-eco-badge'));
    if (this._theaterOpen()) {
      this._renderEcoBadge(document.getElementById('cutaway-modal-eco'));
      this._renderTheaterText();
    }

    // 2b. Scenario effect in numbers next to the compact stage (mean river flow, annual energy)
    this._renderScenarioReadout(defaults, result);

    // 3. Render 12-month hydrograph SVG
    const hydroHost = this.panel.querySelector('#eng-hydrograph-host');
    if (hydroHost) {
      renderHydrographSvg(hydroHost, result);
    }

    // 4. Update recomputed What-If KPIs
    const econ = result.economics;
    const set = (id, text, extraClass = null) => {
      const el = this.panel.querySelector(`#${id}`);
      if (!el) return;
      el.textContent = text;
      if (extraClass !== null) {
        el.className = `wkpi-val ${extraClass}`;
      }
    };

    set('wkpi-energy', `${fmtNum(econ.annual_energy_gwh, 2)} ${t('unit.gwh_yr')}`);
    set('wkpi-cf', `${fmtNum(econ.capacity_factor * 100, 1)} ${t('unit.percent')}`);
    set(
      'wkpi-lcoe',
      econ.lcoe_usd_mwh !== null ? `${fmtNum(econ.lcoe_usd_mwh, 1)} ${t('unit.usd_mwh')}` : t('status.missing'),
      ''
    );
    set(
      'wkpi-payback',
      econ.simple_payback_yr !== null ? `${fmtNum(econ.simple_payback_yr, 1)} ${t('unit.years')}` : t('status.missing')
    );
    set(
      'wkpi-npv',
      econ.npv_usd !== null ? `${fmtNum(econ.npv_usd / 1e6, 2)} ${t('unit.musd')}` : t('status.missing'),
      econ.npv_usd !== null && econ.npv_usd >= 0 ? 'teal' : 'ochre'
    );
    set(
      'wkpi-ecoflow',
      `${econ.eco_compliant_months}/12 (${fmtNum(econ.eco_compliance_pct, 0)}%)`,
      econ.eco_stress_months > 0 ? 'copper' : 'teal'
    );
  }
}

const suite = new PassportEngineeringSuite();

function attachToPortal() {
  if (window.HydroPortal?.registerPassportTab) {
    window.HydroPortal.registerPassportTab('cutaway', (panel, passport) => {
      suite.renderInto(panel, passport);
    });
    window.HydroPortal.onStateChange?.((state) => suite.onPortalState(state));
    return true;
  }
  return false;
}

if (!attachToPortal()) {
  // app.js announces the extension API once it is exposed.
  window.addEventListener('hydro:portal-ready', attachToPortal, { once: true });
}
