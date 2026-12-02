/**
 * Site Passport slide-over drawer with clean extension tab hooks for #88, #89, #90.
 */

import { t } from './i18n.js';

function fmt(val, digits = 1, unitKey = null) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) {
    return t('status.missing');
  }
  const num = Number(val).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return unitKey ? `${num} ${t(unitKey)}` : num;
}

function row(labelKey, valueText, valClass = '') {
  return `
    <div class="spec-label">${t(labelKey)}</div>
    <div class="spec-val ${valClass}">${valueText}</div>
  `;
}

function section(titleKey, rowsHtml, extraHtml = '') {
  return `
    <div class="passport-section">
      <div class="passport-section-title">${t(titleKey)}</div>
      <div class="spec-grid">${rowsHtml}</div>
      ${extraHtml}
    </div>
  `;
}

function formatPlantStatus(status) {
  if (status === 1) return t('status.operational');
  if (status === 2) return t('status.planned');
  if (status === 3) return t('status.retired');
  return t('status.missing');
}

export class HydroPassport {
  constructor({ onFlyTo, onOpenBackbone }) {
    this.drawer = document.getElementById('passport-drawer');
    this.badge = document.getElementById('passport-badge');
    this.title = document.getElementById('passport-title');
    this.corePanel = document.getElementById('passport-panel-core');
    this.btnFly = document.getElementById('btn-passport-fly');
    this.btnBackbone = document.getElementById('btn-passport-backbone');
    this.btnClose = document.getElementById('btn-close-passport');
    this.onFlyTo = onFlyTo;
    this.onOpenBackbone = onOpenBackbone;
    this.current = null;
    this.extensionHooks = new Map();

    this.btnClose.addEventListener('click', () => this.close());
    this.btnFly.addEventListener('click', () => this._handleFly());
    this.btnBackbone.addEventListener('click', () => this._handleBackbone());

    this.drawer.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => this.activateTab(btn.dataset.tab));
    });
  }

  registerTabRenderer(tabName, renderFn) {
    this.extensionHooks.set(tabName, renderFn);
  }

  activateTab(tabName) {
    this.drawer.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tabName);
    });
    this.drawer.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `passport-panel-${tabName}`);
    });
    if (this.current && this.extensionHooks.has(tabName)) {
      const panel = document.getElementById(`passport-panel-${tabName}`);
      if (panel) {
        this.extensionHooks.get(tabName)(panel, this.current);
      }
    }
  }

  open(passport) {
    this.current = passport;
    this.drawer.classList.remove('hidden');
    this.render();
    for (const [tabName, fn] of this.extensionHooks.entries()) {
      const panel = document.getElementById(`passport-panel-${tabName}`);
      if (panel) fn(panel, passport);
    }
  }

  close() {
    this.current = null;
    this.drawer.classList.add('hidden');
  }

  render() {
    if (!this.current) return;
    const p = this.current;
    if (p.kind === 'candidate_site') {
      this.badge.className = 'passport-badge';
      this.badge.textContent = t('passport.candidate_badge');
      this.title.textContent = p.site_id;
      this.btnBackbone.classList.remove('hidden');

      const turbineKey = `turbine.${String(p.turbine_class || '').toLowerCase()}`;
      const turbineText = t(turbineKey);
      const riskKey = `filter.risk_${p.risk_class || 'low'}`;

      const html = [
        section(
          'passport.section_hydraulics',
          row('field.gross_head', fmt(p.gross_head_m, 1, 'unit.m')) +
            row('field.net_head', fmt(p.net_head_m, 1, 'unit.m'), 'copper') +
            row('field.friction_loss', fmt(p.friction_loss_m, 1, 'unit.m')) +
            row('field.conveyance_length', fmt(p.conveyance_length_m / 1000, 2, 'unit.km')) +
            row('field.intake_elev', fmt(p.elevation_intake_m, 0, 'unit.m')) +
            row('field.powerhouse_elev', fmt(p.elevation_powerhouse_m, 0, 'unit.m'))
        ),
        section(
          'passport.section_hydrology',
          row('field.q_design', fmt(p.q_design_m3s, 2, 'unit.m3s')) +
            row('field.eco_flow', fmt(p.eco_flow_m3s, 2, 'unit.m3s'), 'teal') +
            row('field.q_turbine', fmt(p.q_turbine_m3s, 2, 'unit.m3s')) +
            row('field.q_avg', fmt(p.q_avg_m3s, 2, 'unit.m3s')) +
            row('field.q_range', `${fmt(p.q_min_m3s, 1)} / ${fmt(p.q_max_m3s, 1, 'unit.m3s')}`) +
            row('field.svi', fmt(p.svi, 2))
        ),
        section(
          'passport.section_generation',
          row('field.power_mw', fmt(p.power_mw, 2, 'unit.mw'), 'copper') +
            row('field.annual_energy', fmt(p.annual_energy_gwh, 2, 'unit.gwh_yr')) +
            row('field.capacity_factor', fmt(p.capacity_factor * 100, 1, 'unit.percent')) +
            row('field.turbine_class', turbineText)
        ),
        section(
          'passport.section_hazards',
          row('field.risk_score', `${fmt(p.feasibility_risk_score, 2)} (${t(riskKey)})`) +
            row('field.landslide_class', String(p.max_landslide_class ?? t('status.missing'))) +
            row('field.pga_class', String(p.max_pga_class ?? t('status.missing'))) +
            row('field.eco_class', String(p.max_ecological_class ?? t('status.missing'))) +
            row('field.dist_road', fmt(p.dist2road_km, 1, 'unit.km')) +
            row('field.dist_pop', fmt(p.dist2population_km, 1, 'unit.km')) +
            row('field.strict_boku', p.strict_boku_eligible ? t('status.yes') : t('status.no'), p.strict_boku_eligible ? 'teal' : '')
        ),
        section(
          'passport.section_economics',
          row('field.capex', fmt(p.capex_usd / 1e6, 2, 'unit.musd')) +
            row('field.capex_kw', fmt(p.capex_per_kw, 0, 'unit.usd_kw')) +
            row('field.opex', fmt(p.opex_usd_yr / 1e6, 2, 'unit.musd')) +
            row('field.lcoe', fmt(p.lcoe_usd_mwh, 1, 'unit.usd_mwh'), 'copper') +
            row('field.payback', fmt(p.simple_payback_yr, 1, 'unit.years')),
          `<div class="prefeasibility-note">${t('passport.prefeasibility_note')}</div>`
        ),
      ].join('');
      this.corePanel.innerHTML = html;
    } else {
      this.badge.className = 'passport-badge existing';
      this.badge.textContent = t('passport.existing_badge');
      this.title.textContent = p.name || p.feature_id;
      this.btnBackbone.classList.add('hidden');

      const basinLabel = p.basin_code ? t(`basin.${p.basin_code}`) : (p.basin_name || t('status.missing'));
      this.corePanel.innerHTML = section(
        'passport.section_plant_specs',
        row('field.river_name', p.river_name || t('status.missing')) +
          row('field.basin_name', basinLabel) +
          row('field.operator', p.operator || t('status.missing')) +
          row('field.status', formatPlantStatus(p.operational_status)) +
          row('field.commissioned', p.year_of_commissioning ? String(p.year_of_commissioning) : t('status.missing')) +
          row('field.design_capacity', fmt(p.design_capacity_mw, 2, 'unit.mw'), 'copper') +
          row('field.annual_energy', fmt(p.annual_generation_gwh, 2, 'unit.gwh_yr')) +
          row('field.hydraulic_head', fmt(p.hydraulic_head_m, 1, 'unit.m')) +
          row('field.dam_height', fmt(p.dam_height_m, 1, 'unit.m')) +
          row('field.reservoir_cap', fmt(p.reservoir_capacity_mcm, 1, 'unit.mcm'))
      );
    }
  }

  _handleFly() {
    if (!this.current) return;
    if (this.current.kind === 'candidate_site') {
      const lon = (this.current.intake_lon + this.current.powerhouse_lon) * 0.5;
      const lat = (this.current.intake_lat + this.current.powerhouse_lat) * 0.5;
      this.onFlyTo?.({ lon, lat, zoom: 11.2, pitch: 58, bearing: -24 });
    } else if (this.current.longitude !== null && this.current.latitude !== null) {
      this.onFlyTo?.({ lon: this.current.longitude, lat: this.current.latitude, zoom: 11.5, pitch: 52, bearing: -15 });
    }
  }

  _handleBackbone() {
    if (this.current?.kind === 'candidate_site') {
      this.onOpenBackbone?.(this.current.backbone_id);
    }
  }
}
