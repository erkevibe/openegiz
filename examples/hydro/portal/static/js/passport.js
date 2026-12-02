/**
 * Site Passport: right slide-over inspector for one Candidate Site or Existing Plant.
 *
 * Layout (top to bottom): human-readable heading + copyable raw ID chip, four headline
 * KPI tiles, status badges, three tabs (Overview / 3D Cutaway & What-If / Digital Twin),
 * and a sticky footer with the single primary action (Promote to Twin / Open Live Twin).
 * Extension modules render tab content through `registerTabRenderer` (#88, #89, #90).
 */

import { promoteSite } from './api.js';
import { getLang, t } from './i18n.js';

/**
 * Locale-aware number text shared by the passport, Validation, Twins and River Profile views.
 * EN groups thousands with commas; KZ groups with a narrow no-break space (U+202F). The decimal
 * point stays "." in both languages so figures match the rest of the portal.
 */
export function formatNumber(val, digits = 0) {
  const text = Number(val).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return getLang() === 'kz' ? text.replace(/,/g, '\u202f') : text;
}

function esc(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isNum(val) {
  return val !== null && val !== undefined && val !== '' && !Number.isNaN(Number(val));
}

function num(val, digits = 1) {
  if (!isNum(val)) return t('status.missing');
  return formatNumber(val, digits);
}

function fmt(val, digits = 1, unitKey = null) {
  if (!isNum(val)) return t('status.missing');
  return unitKey ? `${num(val, digits)} ${t(unitKey)}` : num(val, digits);
}

/** Basin label without the parenthetical mountain-range note, e.g. "Ili–Balkhash". */
export function basinShort(code) {
  if (!code) return '';
  return t(`basin.${code}`).split(' (')[0];
}

function row(labelKey, valueText, valClass = '') {
  return `
    <div class="spec-label">${t(labelKey)}</div>
    <div class="spec-val ${valClass}">${valueText}</div>
  `;
}

function kpiTile(labelKey, value, digits, unitKey, accent = '') {
  return `
    <div class="kpi-tile ${accent}">
      <span class="kpi-tile-label">${t(labelKey)}</span>
      <span class="kpi-tile-value">${num(value, digits)}${isNum(value) && unitKey ? `<span class="kpi-tile-unit">${t(unitKey)}</span>` : ''}</span>
    </div>
  `;
}

function badge(text, tone = '') {
  return `<span class="status-badge ${tone}">${esc(text)}</span>`;
}

function formatPlantStatus(status) {
  if (status === 1) return t('status.operational');
  if (status === 2) return t('status.planned');
  if (status === 3) return t('status.retired');
  return t('status.missing');
}

export class HydroPassport {
  constructor({ onFlyTo, onOpenBackbone, onOpen, onClose }) {
    this.drawer = document.getElementById('passport-drawer');
    this.badge = document.getElementById('passport-badge');
    this.title = document.getElementById('passport-title');
    this.subtitle = document.getElementById('passport-subtitle');
    this.idChip = document.getElementById('passport-id');
    this.kpis = document.getElementById('passport-kpis');
    this.badges = document.getElementById('passport-badges');
    this.corePanel = document.getElementById('passport-core-content');
    this.swotDetails = document.getElementById('passport-swot-details');
    this.btnFly = document.getElementById('btn-passport-fly');
    this.btnBackbone = document.getElementById('btn-passport-backbone');
    this.btnPrimary = document.getElementById('btn-passport-primary');
    this.feedback = document.getElementById('passport-feedback');
    this.btnClose = document.getElementById('btn-close-passport');
    this.onFlyTo = onFlyTo;
    this.onOpenBackbone = onOpenBackbone;
    this.onOpen = onOpen;
    this.onClose = onClose;
    this.current = null;
    this.activeTab = 'core';
    this.openSections = new Set();
    this.extensionHooks = new Map();
    this.promoting = false;

    this.btnClose.addEventListener('click', () => this.close());
    this.btnFly.addEventListener('click', () => this.focusOnMap({ close: true }));
    this.btnBackbone.addEventListener('click', () => this._handleBackbone());
    this.btnPrimary.addEventListener('click', () => this._handlePrimary());
    this.idChip.addEventListener('click', () => this._copyId());

    this.drawer.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => this.activateTab(btn.dataset.tab));
      btn.addEventListener('keydown', (ev) => this._handleTabKey(ev));
    });

    // Remember which accordions the user opened so switching sites keeps their reading position.
    this.drawer.addEventListener(
      'toggle',
      (ev) => {
        const el = ev.target;
        if (!(el instanceof HTMLDetailsElement) || !el.dataset.section) return;
        if (el.open) this.openSections.add(el.dataset.section);
        else this.openSections.delete(el.dataset.section);
      },
      true
    );
    this.swotDetails.dataset.section = 'swot';

    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && this.isOpen() && !ev.defaultPrevented && this.drawer.contains(document.activeElement)) {
        this.close();
      }
    });
  }

  registerTabRenderer(tabName, renderFn) {
    this.extensionHooks.set(tabName, renderFn);
  }

  isOpen() {
    return !this.drawer.classList.contains('hidden');
  }

  _handleTabKey(ev) {
    const tabs = [...this.drawer.querySelectorAll('.tab-btn')];
    const idx = tabs.indexOf(ev.currentTarget);
    let next = null;
    if (ev.key === 'ArrowRight') next = tabs[(idx + 1) % tabs.length];
    if (ev.key === 'ArrowLeft') next = tabs[(idx - 1 + tabs.length) % tabs.length];
    if (next) {
      ev.preventDefault();
      next.focus();
      this.activateTab(next.dataset.tab);
    }
  }

  activateTab(tabName) {
    this.activeTab = tabName;
    this.drawer.querySelectorAll('.tab-btn').forEach((b) => {
      const on = b.dataset.tab === tabName;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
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
    const wasOpen = this.isOpen();
    this.current = passport;
    this.promoting = false;
    this.feedback.textContent = '';
    this.feedback.className = 'passport-feedback';
    this.drawer.classList.remove('hidden');
    this.render();
    // Inline slots (e.g. SWOT inside Overview) render now; tab panels render lazily on activation.
    for (const [tabName, fn] of this.extensionHooks.entries()) {
      const panel = document.getElementById(`passport-panel-${tabName}`);
      if (panel && !panel.classList.contains('tab-panel')) fn(panel, passport);
    }
    this.activateTab(this.activeTab);
    // The whole drawer scrolls (tabs and footer are sticky); start each site at the top.
    this.drawer.scrollTop = 0;
    this.onOpen?.(passport, wasOpen);
  }

  close() {
    if (!this.isOpen()) return;
    this.current = null;
    this.drawer.classList.add('hidden');
    this.onClose?.();
  }

  setProfileOpen(isOpen) {
    this.btnBackbone.setAttribute('aria-expanded', String(Boolean(isOpen)));
    this.btnBackbone.classList.toggle('active', Boolean(isOpen));
  }

  render() {
    if (!this.current) return;
    const p = this.current;
    if (p.kind === 'candidate_site') {
      this._renderCandidate(p);
    } else {
      this._renderPlant(p);
    }
    this.idChip.textContent = p.site_id || p.feature_id || '';
    this._renderPrimary();
    this.corePanel.querySelectorAll('details[data-section]').forEach((d) => {
      d.open = this.openSections.has(d.dataset.section);
    });
    this.swotDetails.open = this.openSections.has('swot');
  }

  _swotBadge(p) {
    if (!p.swot) return '';
    return p.swot.blind_zone
      ? badge(t('swot.blind_zone_badge'), 'violet-outline')
      : badge(t('swot.observed_badge'), 'violet');
  }

  _renderCandidate(p) {
    // The heading already names the site a candidate; the kind badge is shown for plants only.
    this.badge.className = 'passport-badge';
    this.badge.textContent = '';
    this.title.textContent = t('passport.site_title', {
      basin: basinShort(p.basin_code),
      mw: num(p.power_mw, 1),
    });
    this.subtitle.textContent = t('passport.site_subtitle', {
      id: p.backbone_id,
      order: p.cascade_order ?? '—',
    });
    this.btnBackbone.classList.remove('hidden');

    this.kpis.innerHTML =
      kpiTile('field.power_mw', p.power_mw, 1, 'unit.mw') +
      kpiTile('field.annual_energy', p.annual_energy_gwh, Number(p.annual_energy_gwh) < 100 ? 1 : 0, 'unit.gwh_yr') +
      kpiTile('field.lcoe', p.lcoe_usd_mwh, 1, 'unit.usd_mwh') +
      kpiTile('field.net_head', p.net_head_m, 1, 'unit.m');

    const turbineText = t(`turbine.${String(p.turbine_class || '').toLowerCase()}`);
    // Copper is reserved for selection and eco-stress; risk uses the warning (ochre) scale.
    const riskTone = p.risk_class === 'high' ? 'ochre-solid' : p.risk_class === 'medium' ? 'ochre' : 'teal';
    this.badges.innerHTML = [
      p.turbine_class ? badge(t('passport.turbine_badge', { turbine: turbineText }), 'neutral') : '',
      this._swotBadge(p),
      badge(t(`filter.risk_${p.risk_class || 'low'}`), riskTone),
      p.strict_boku_eligible ? badge(t('passport.boku_badge'), 'teal-outline') : '',
    ].join('');

    const section = (key, titleKey, rowsHtml, extraHtml = '') => `
      <details class="spec-accordion" data-section="${key}">
        <summary>${t(titleKey)}</summary>
        <div class="accordion-body">
          <div class="spec-grid">${rowsHtml}</div>
          ${extraHtml}
        </div>
      </details>
    `;

    this.corePanel.innerHTML = [
      section(
        'hydraulics',
        'passport.section_hydraulics',
        row('field.gross_head', fmt(p.gross_head_m, 1, 'unit.m')) +
          row('field.friction_loss', fmt(p.friction_loss_m, 1, 'unit.m')) +
          row('field.conveyance_length', fmt(isNum(p.conveyance_length_m) ? p.conveyance_length_m / 1000 : null, 2, 'unit.km')) +
          row('field.intake_elev', fmt(p.elevation_intake_m, 0, 'unit.m')) +
          row('field.powerhouse_elev', fmt(p.elevation_powerhouse_m, 0, 'unit.m')) +
          row('field.q_design', fmt(p.q_design_m3s, 2, 'unit.m3s')) +
          row('field.eco_flow', fmt(p.eco_flow_m3s, 2, 'unit.m3s'), 'teal') +
          row('field.q_turbine', fmt(p.q_turbine_m3s, 2, 'unit.m3s')) +
          row('field.q_avg', fmt(p.q_avg_m3s, 2, 'unit.m3s')) +
          row('field.q_range', `${fmt(p.q_min_m3s, 1)} / ${fmt(p.q_max_m3s, 1, 'unit.m3s')}`) +
          row('field.svi', fmt(p.svi, 2)) +
          row('field.capacity_factor', fmt(isNum(p.capacity_factor) ? p.capacity_factor * 100 : null, 1, 'unit.percent'))
      ),
      section(
        'hazards',
        'passport.section_hazards',
        row('field.risk_score', `${fmt(p.feasibility_risk_score, 1)} (${t(`filter.risk_${p.risk_class || 'low'}`)})`) +
          row('field.landslide_class', esc(p.max_landslide_class ?? t('status.missing'))) +
          row('field.pga_class', esc(p.max_pga_class ?? t('status.missing'))) +
          row('field.eco_class', esc(p.max_ecological_class ?? t('status.missing'))) +
          row('field.dist_road', fmt(p.dist2road_km, 1, 'unit.km')) +
          row('field.dist_pop', fmt(p.dist2population_km, 1, 'unit.km')) +
          row('field.strict_boku', p.strict_boku_eligible ? t('status.yes') : t('status.no'), p.strict_boku_eligible ? 'teal' : '')
      ),
      section(
        'economics',
        'passport.section_economics',
        row('field.capex', fmt(isNum(p.capex_usd) ? p.capex_usd / 1e6 : null, 1, 'unit.musd')) +
          row('field.capex_kw', fmt(p.capex_per_kw, 0, 'unit.usd_kw')) +
          row('field.opex', fmt(isNum(p.opex_usd_yr) ? p.opex_usd_yr / 1e6 : null, 2, 'unit.musd')) +
          row('field.payback', fmt(p.simple_payback_yr, 1, 'unit.years')),
        `<p class="fine-note">${t('passport.prefeasibility_note')}</p>`
      ),
    ].join('');
  }

  _renderPlant(p) {
    this.badge.className = 'passport-badge existing';
    this.badge.textContent = t('passport.existing_badge');
    this.title.textContent = p.name || p.feature_id;
    const basinLabel = p.basin_code ? basinShort(p.basin_code) : p.basin_name || '';
    this.subtitle.textContent = [p.river_name, basinLabel].filter(Boolean).join(' · ');
    this.btnBackbone.classList.add('hidden');

    this.kpis.innerHTML =
      kpiTile('field.design_capacity', p.design_capacity_mw, 1, 'unit.mw') +
      kpiTile('field.annual_energy', p.annual_generation_gwh, Number(p.annual_generation_gwh) < 100 ? 1 : 0, 'unit.gwh_yr') +
      kpiTile('field.hydraulic_head', p.hydraulic_head_m, 0, 'unit.m') +
      `<div class="kpi-tile"><span class="kpi-tile-label">${t('field.commissioned')}</span><span class="kpi-tile-value">${p.year_of_commissioning ? esc(p.year_of_commissioning) : t('status.missing')}</span></div>`;

    const statusTone = p.operational_status === 1 ? 'teal' : 'neutral';
    this.badges.innerHTML = [badge(formatPlantStatus(p.operational_status), statusTone), this._swotBadge(p)].join('');

    this.corePanel.innerHTML = `
      <details class="spec-accordion" data-section="plant">
        <summary>${t('passport.section_plant_specs')}</summary>
        <div class="accordion-body">
          <div class="spec-grid">
            ${row('field.river_name', esc(p.river_name || t('status.missing')))}
            ${row('field.basin_name', esc(basinLabel || t('status.missing')))}
            ${row('field.operator', esc(p.operator || t('status.missing')))}
            ${row('field.dam_height', fmt(p.dam_height_m, 1, 'unit.m'))}
            ${row('field.reservoir_cap', fmt(p.reservoir_capacity_mcm, 1, 'unit.mcm'))}
          </div>
        </div>
      </details>
    `;
  }

  _thingId() {
    return this.current?.twin?.thing_id || null;
  }

  _renderPrimary() {
    const p = this.current;
    const btn = this.btnPrimary;
    btn.disabled = this.promoting;
    if (this._thingId()) {
      btn.textContent = t('passport.cta_open_twin');
      btn.classList.remove('hidden');
    } else if (p?.kind === 'candidate_site') {
      btn.textContent = this.promoting ? t('twin.promoting') : t('twin.promote_btn');
      btn.classList.remove('hidden');
    } else {
      btn.classList.add('hidden');
    }
  }

  async _handlePrimary() {
    const p = this.current;
    if (!p) return;
    if (this._thingId()) {
      this.activateTab('twin');
      return;
    }
    if (p.kind !== 'candidate_site' || this.promoting) return;
    this.promoting = true;
    this.feedback.textContent = '';
    this.feedback.className = 'passport-feedback';
    this._renderPrimary();
    try {
      const res = await promoteSite(p.site_id, 'normal');
      if (this.current !== p) return;
      p.thing_id = res.thing_id;
      p.twin = { thing_id: res.thing_id, promoted: true };
      this.promoting = false;
      this._renderPrimary();
      this.activateTab('twin');
    } catch (err) {
      if (this.current !== p) return;
      this.promoting = false;
      this._renderPrimary();
      this.feedback.textContent = err.message;
      this.feedback.className = 'passport-feedback error';
    }
  }

  async _copyId() {
    const text = this.idChip.textContent;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      this.idChip.classList.add('copied');
      this.idChip.setAttribute('data-copied', t('passport.copied'));
      window.setTimeout(() => this.idChip.classList.remove('copied'), 1200);
    } catch {
      // Clipboard may be unavailable on insecure origins; the ID stays selectable.
    }
  }

  /**
   * Fly to the selection; `close` frames the gorge itself, otherwise the surrounding valley.
   * Candidate sites pass the intake -> powerhouse line so the map can orient the camera
   * across the diversion (the fixed bearing is only a fallback).
   */
  focusOnMap({ close = true } = {}) {
    const p = this.current;
    if (!p) return;
    const zoom = close ? 11.2 : 9.6;
    if (p.kind === 'candidate_site') {
      const coords = [p.intake_lon, p.intake_lat, p.powerhouse_lon, p.powerhouse_lat].map(Number);
      if (!coords.every(Number.isFinite)) return;
      const [intakeLon, intakeLat, houseLon, houseLat] = coords;
      this.onFlyTo?.({
        lon: (intakeLon + houseLon) * 0.5,
        lat: (intakeLat + houseLat) * 0.5,
        zoom,
        pitch: close ? 58 : 50,
        bearing: -24,
        alongLine: [
          [intakeLon, intakeLat],
          [houseLon, houseLat],
        ],
      });
    } else if (isNum(p.longitude) && isNum(p.latitude)) {
      this.onFlyTo?.({ lon: Number(p.longitude), lat: Number(p.latitude), zoom, pitch: 50, bearing: -15 });
    }
  }

  _handleBackbone() {
    if (this.current?.kind === 'candidate_site') {
      this.onOpenBackbone?.(this.current.backbone_id);
    }
  }
}
