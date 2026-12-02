/**
 * Site Passport Engineering Suite Orchestrator (#89).
 *
 * Mounts inside `data-extension-slot="passport-cutaway"` via `window.HydroPortal.registerPassportTab`
 * and synchronizes:
 *   1. Three.js Parametric 3D Gorge & Diversion Cutaway (`cutaway3d.js`)
 *   2. 12-Month Seasonal Hydrograph & Pre-Feasibility What-If Calculator (`whatif.js`)
 *   3. Logarithmic H-Q Turbine Selection Chart (`hq_chart.js`)
 */

import { HydroCutaway3D } from './cutaway3d.js';
import { HydroHqChart } from './hq_chart.js';
import { onLangChange, t } from './i18n.js';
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

function fmtNum(val, digits = 1) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) {
    return t('status.missing');
  }
  return Number(val).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

class PassportEngineeringSuite {
  constructor() {
    this.panel = null;
    this.passport = null;
    this.cutaway = null;
    this.hqChart = null;
    this.hqContext = null;
    this.controls = {
      scenario: 'normal',
      tariff_usd_mwh: 65,
      capex_per_kw: 2400,
      wacc_pct: 9.0,
    };
    this._currentKey = null;
    this._twinScenarios = new Map();

    onLangChange(() => {
      if (this.panel && this.passport) {
        this._renderStructure();
        this._recomputeAndSync();
      }
    });

    window.addEventListener('hydro:scenario-changed', (evt) => {
      const detail = evt?.detail || {};
      const scenario = detail.scenario;
      if (!['normal', 'drought_30', 'wet_25'].includes(scenario)) return;
      if (detail.siteId) this._twinScenarios.set(detail.siteId, scenario);
      if (detail.thingId) this._twinScenarios.set(detail.thingId, scenario);

      if (!this.passport) return;
      const activeSiteKey = this.passport.site_id || this.passport.feature_id || null;
      const activeThingId = this.passport.twin?.thing_id || this.passport.thing_id || null;
      const matchesSite = Boolean(detail.siteId && activeSiteKey && detail.siteId === activeSiteKey);
      const matchesThing = Boolean(detail.thingId && activeThingId && detail.thingId === activeThingId);
      if (!matchesSite && !matchesThing) return;

      this.controls.scenario = scenario;
      if (this.panel) {
        this.panel.querySelectorAll('.scen-btn[data-scenario]').forEach((b) => {
          b.classList.toggle('active', b.dataset.scenario === scenario);
        });
        this._recomputeAndSync();
      }
    });
  }

  async renderInto(panel, passport) {
    this.panel = panel;
    this.passport = passport;
    const eng = passport?.engineering;
    if (!eng) {
      panel.innerHTML = `<p class="ext-placeholder">${t('engineering.unavailable')}</p>`;
      return;
    }

    const siteKey = passport.site_id || passport.feature_id;
    const thingId = passport.twin?.thing_id || passport.thing_id || null;
    const syncedScenario =
      (siteKey && this._twinScenarios.get(siteKey)) ||
      (thingId && this._twinScenarios.get(thingId)) ||
      null;
    const isNewSite = siteKey !== this._currentKey;
    if (isNewSite) {
      this._currentKey = siteKey;
      this.controls = {
        scenario: syncedScenario || 'normal',
        tariff_usd_mwh: Math.round(eng.defaults.tariff_usd_mwh || 65),
        capex_per_kw: Math.round(eng.defaults.capex_per_kw || 2400),
        wacc_pct: Number((eng.defaults.wacc_pct || 9.0).toFixed(1)),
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

  _renderStructure() {
    if (!this.panel || !this.passport?.engineering) return;
    const eng = this.passport.engineering;
    const cp = eng.cutaway_params;
    const turbineLabel = t(`turbine.${String(cp.turbine_class || 'francis').toLowerCase()}`);
    const regimeKey = eng.defaults.glacier_presence ? 'whatif.regime_glacial' : 'whatif.regime_snowmelt';

    this.cutaway?.dispose();

    this.panel.innerHTML = `
      <div class="eng-suite" data-testid="passport-engineering-suite">
        <!-- 1. Hydrological Scenario Toggle -->
        <div class="eng-block">
          <div class="eng-block-header">
            <span class="passport-section-title">${t('cutaway.title')}</span>
            <span class="eng-eco-badge" id="eng-eco-badge"></span>
          </div>

          <div class="scenario-toggle" role="group" aria-label="${t('whatif.scenario_label')}">
            <button type="button" class="scen-btn${this.controls.scenario === 'normal' ? ' active' : ''}" data-scenario="normal">${t('whatif.scenario_normal')}</button>
            <button type="button" class="scen-btn${this.controls.scenario === 'drought_30' ? ' active' : ''}" data-scenario="drought_30">${t('whatif.scenario_drought')}</button>
            <button type="button" class="scen-btn${this.controls.scenario === 'wet_25' ? ' active' : ''}" data-scenario="wet_25">${t('whatif.scenario_wet')}</button>
          </div>

          <div class="cutaway-viewport" id="eng-cutaway-viewport"></div>

          <div class="cutaway-meta-strip">
            <span>${t('cutaway.meta_head', { head: fmtNum(cp.net_head_m, 0) })}</span>
            <span>${t('cutaway.meta_slope', { slope: fmtNum(cp.slope_deg, 1) })}</span>
            <span>${t('cutaway.meta_length', { km: fmtNum(cp.conveyance_length_m / 1000, 2) })}</span>
            <span class="copper">${turbineLabel}</span>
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
              <span class="wkpi-val copper" id="wkpi-lcoe">—</span>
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

    // Mount 3D Cutaway
    const cutawayHost = this.panel.querySelector('#eng-cutaway-viewport');
    this.cutaway = new HydroCutaway3D(cutawayHost);
    this.cutaway.mount(cp, null);

    // Mount H-Q Chart
    const hqHost = this.panel.querySelector('#eng-hq-host');
    this.hqChart = new HydroHqChart(hqHost, {
      onSelectSite: (id) => window.HydroPortal?.selectSite?.(id),
      onSelectPlant: (id) => window.HydroPortal?.selectPlant?.(id),
    });
    this.hqChart.render(this.hqContext, eng.hq_point);

    // Wire scenario toggle buttons
    this.panel.querySelectorAll('.scen-btn[data-scenario]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.controls.scenario = btn.dataset.scenario;
        this.panel.querySelectorAll('.scen-btn[data-scenario]').forEach((b) => {
          b.classList.toggle('active', b.dataset.scenario === this.controls.scenario);
        });
        this._recomputeAndSync();
      });
    });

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
      this.controls = {
        scenario: 'normal',
        tariff_usd_mwh: Math.round(eng.defaults.tariff_usd_mwh || 65),
        capex_per_kw: Math.round(eng.defaults.capex_per_kw || 2400),
        wacc_pct: Number((eng.defaults.wacc_pct || 9.0).toFixed(1)),
      };
      this._renderStructure();
      this._recomputeAndSync();
    });
  }

  _recomputeAndSync() {
    if (!this.panel || !this.passport?.engineering) return;
    const eng = this.passport.engineering;
    const defaults = {
      ...eng.defaults,
      ...eng.cutaway_params,
    };
    const result = computeWhatIfClient(defaults, this.controls);

    // 1. Update 3D cutaway live
    this.cutaway?.updateScenario(result.cutawayState);

    // 2. Update Eco-Flow status badge
    const ecoBadge = this.panel.querySelector('#eng-eco-badge');
    if (ecoBadge) {
      if (result.cutawayState.ecoStress) {
        ecoBadge.className = 'eng-eco-badge stress';
        ecoBadge.textContent = t('cutaway.eco_stress');
      } else if (result.scenario === 'wet_25') {
        ecoBadge.className = 'eng-eco-badge wet';
        ecoBadge.textContent = t('cutaway.spill_active');
      } else {
        ecoBadge.className = 'eng-eco-badge ok';
        ecoBadge.textContent = t('cutaway.eco_ok');
      }
    }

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
      'copper'
    );
    set(
      'wkpi-payback',
      econ.simple_payback_yr !== null ? `${fmtNum(econ.simple_payback_yr, 1)} ${t('unit.years')}` : t('status.missing')
    );
    set(
      'wkpi-npv',
      econ.npv_usd !== null ? `${fmtNum(econ.npv_usd / 1e6, 2)} ${t('unit.musd')}` : t('status.missing'),
      econ.npv_usd !== null && econ.npv_usd >= 0 ? 'teal' : 'copper'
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
    return true;
  }
  return false;
}

if (!attachToPortal()) {
  // Poll briefly during initial bootstrap until `window.HydroPortal` is exposed by app.js
  let attempts = 0;
  const timer = window.setInterval(() => {
    attempts += 1;
    if (attachToPortal() || attempts > 80) {
      window.clearInterval(timer);
    }
  }, 25);
}
