/**
 * 68-Plant Ground-Truth Validation Lab and NASA SWOT Hydrocron / Blind Zone UI (#88).
 * Mounts into `data-extension-slot="view-validation"` and the passport Overview's
 * `data-extension-slot="passport-swot"` accordion.
 */

import { onLangChange, t } from './i18n.js';
import { formatNumber } from './passport.js';

let cachedValidation = null;
let activeScope = 'overall';
let searchQuery = '';
let activeViewContainer = null;
let activePassportPanel = null;
let activePassportData = null;

function esc(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtNum(val, digits = 1) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) {
    return t('status.missing');
  }
  return formatNumber(val, digits);
}

function fmtSigned(val, digits = 1) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) {
    return t('status.missing');
  }
  const n = Number(val);
  const sign = n > 0 ? '+' : '';
  return `${sign}${fmtNum(n, digits)}`;
}

async function fetchValidationReport() {
  if (cachedValidation) return cachedValidation;
  const resp = await fetch('/api/validation');
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} loading /api/validation`);
  }
  cachedValidation = await resp.json();
  return cachedValidation;
}

async function postRefreshSwot(reachId) {
  const resp = await fetch(`/api/swot/reaches/${encodeURIComponent(reachId)}/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} refreshing SWOT reach`);
  }
  return resp.json();
}

function switchToAtlasAndInspectPlant(plant) {
  const portal = window.HydroPortal;
  if (!portal) return;
  portal.showView('atlas');
  portal.selectPlant(plant.feature_id);
}

const AXIS_INK = '#3a4650';
const AXIS_RULE = '#b9b09f';
const GRID_RULE = '#e2dccf';
const PLOT_BG = '#fbfaf6';
const MOUNTAIN_INK = '#0f5c8a';
const LOWLAND_INK = '#3a4650';
const REF_LINE_INK = '#55606a';
const SWOT_INK = '#6b3fa0';
const MONO = 'IBM Plex Mono, ui-monospace, monospace';
const SANS = 'IBM Plex Sans, system-ui, sans-serif';

/** 1 / 2 / 5 x 10^n tick ladder from 0 to a rounded maximum covering `maxVal`. */
function niceAxis(maxVal, target = 4) {
  const raw = Math.max(1e-9, maxVal) / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const err = raw / mag;
  const step = Math.max(1, mag * (err >= 7.07 ? 10 : err >= 3.16 ? 5 : err >= 1.41 ? 2 : 1));
  const top = Math.max(step, Math.ceil((maxVal * 1.04) / step) * step);
  const ticks = [];
  for (let v = 0; v <= top + step * 1e-6; v += step) ticks.push(Math.round(v));
  return { ticks, top };
}

/** SVG user-space width that renders close to 1:1 inside one scatter card. */
function scatterWidthFor(container) {
  const viewW = container?.clientWidth || 1280;
  const inner = Math.min(viewW, 1360) - 48;
  if (viewW <= 900) return Math.round(Math.max(260, Math.min(560, inner - 26)));
  const gap = viewW <= 1240 ? 8 : 12;
  const card = (inner - gap * 2) / 3 - 26;
  return Math.round(Math.max(240, Math.min(520, card)));
}

function buildScatterSvg({ titleKey, unitKey, points, actualKey, predKey, stats, width = 340 }) {
  const height = Math.round(width * 0.56);
  const padR = 12;
  const padT = 8;
  const padB = 32;
  const plotH = height - padT - padB;

  const valid = points.filter(
    (p) => p[actualKey] !== null && p[actualKey] !== undefined && p[predKey] !== null && p[predKey] !== undefined
  );
  const maxVal = Math.max(1, ...valid.map((p) => Math.max(Number(p[actualKey]), Number(p[predKey]))));
  const axis = niceAxis(maxVal, width < 300 ? 3 : 4);
  const niceMax = axis.top;
  // Left margin = rotated axis title (~18px) + widest tick label (11px mono ~ 6.7px/char) + tick gap.
  const longestTick = Math.max(...axis.ticks.map((v) => v.toLocaleString('en-US').length));
  const padL = Math.round(26 + longestTick * 6.7 + 4);
  const plotW = width - padL - padR;

  const sx = (v) => padL + (Math.max(0, Number(v)) / niceMax) * plotW;
  const sy = (v) => padT + plotH - (Math.max(0, Number(v)) / niceMax) * plotH;

  const gridLines = axis.ticks
    .map((val) => {
      const x = (Math.round(sx(val)) + 0.5).toFixed(1);
      const y = (Math.round(sy(val)) + 0.5).toFixed(1);
      const label = formatNumber(val, 0);
      const anchor = val === 0 ? 'start' : val === niceMax ? 'end' : 'middle';
      return `
        <line x1="${padL}" y1="${y}" x2="${padL + plotW}" y2="${y}" stroke="${GRID_RULE}" stroke-width="1" />
        <line x1="${x}" y1="${padT}" x2="${x}" y2="${padT + plotH}" stroke="${GRID_RULE}" stroke-width="1" />
        <line x1="${padL - 4}" y1="${y}" x2="${padL}" y2="${y}" stroke="${AXIS_RULE}" stroke-width="1" />
        <line x1="${x}" y1="${padT + plotH}" x2="${x}" y2="${padT + plotH + 4}" stroke="${AXIS_RULE}" stroke-width="1" />
        <text x="${padL - 7}" y="${Number(y) + 4}" text-anchor="end" font-size="11" fill="${AXIS_INK}" font-family="${MONO}">${label}</text>
        <text x="${x}" y="${padT + plotH + 16}" text-anchor="${anchor}" font-size="11" fill="${AXIS_INK}" font-family="${MONO}">${label}</text>
      `;
    })
    .join('');

  const circles = valid
    .map((p) => {
      const cx = sx(p[actualKey]).toFixed(1);
      const cy = sy(p[predKey]).toFixed(1);
      const mountain = p.typology === 'mountain_diversion';
      const tip = `${p.name}: ${fmtNum(p[actualKey], 1)} → ${fmtNum(p[predKey], 1)} ${t(unitKey)}`;
      const paint = mountain
        ? `fill="${MOUNTAIN_INK}" fill-opacity="0.78" stroke="${PLOT_BG}" stroke-width="1"`
        : `fill="${PLOT_BG}" fill-opacity="0.9" stroke="${LOWLAND_INK}" stroke-width="1.5"`;
      return `<circle class="val-scatter-pt" data-feature-id="${esc(p.feature_id)}" cx="${cx}" cy="${cy}" r="4" ${paint}><title>${esc(tip)}</title></circle>`;
    })
    .join('');

  const st = stats || {};
  const mape = st.mape_pct !== null && st.mape_pct !== undefined ? `${fmtNum(st.mape_pct, 0)}%` : t('status.missing');
  return `
    <figure class="val-plot-card">
      <figcaption class="val-plot-header">
        <span class="val-plot-title">${t(titleKey)}</span>
        <span class="val-plot-count">${t('validation.stat_n', { n: st.n_evaluated ?? valid.length, valid: st.n_valid ?? valid.length })}</span>
      </figcaption>
      <dl class="val-stats">
        <div><dt>${t('validation.stat_mae')}</dt><dd>${fmtNum(st.mae, 1)}</dd></div>
        <div><dt>${t('validation.stat_bias')}</dt><dd>${fmtSigned(st.bias, 1)}</dd></div>
        <div><dt>${t('validation.stat_mape')}</dt><dd>${mape}</dd></div>
        <div><dt>${t('validation.stat_r2')}</dt><dd>${fmtNum(st.r2, 2)}</dd></div>
      </dl>
      <svg class="val-scatter-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(t(titleKey))}">
        <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="${PLOT_BG}" />
        <g shape-rendering="crispEdges">${gridLines}</g>
        <path d="M${padL + 0.5},${padT} V${padT + plotH + 0.5} H${padL + plotW}" fill="none" stroke="${AXIS_RULE}" stroke-width="1" shape-rendering="crispEdges" />
        <line x1="${sx(0).toFixed(1)}" y1="${sy(0).toFixed(1)}" x2="${sx(niceMax).toFixed(1)}" y2="${sy(niceMax).toFixed(1)}" stroke="${REF_LINE_INK}" stroke-width="1.2" stroke-dasharray="4 3" />
        ${circles}
        <text x="${padL + plotW / 2}" y="${height - 3}" text-anchor="middle" font-size="11" font-weight="500" font-family="${SANS}" fill="${AXIS_INK}">${t('validation.axis_actual')}</text>
        <text x="11" y="${padT + plotH / 2}" text-anchor="middle" font-size="11" font-weight="500" font-family="${SANS}" fill="${AXIS_INK}" transform="rotate(-90 11 ${padT + plotH / 2})">${t('validation.axis_predicted')}</text>
      </svg>
    </figure>
  `;
}

function renderValidationView(container) {
  activeViewContainer = container;
  if (!container) return;

  if (!cachedValidation) {
    container.innerHTML = `<div class="val-shell"><div class="val-loading">${t('validation.loading')}</div></div>`;
    fetchValidationReport()
      .then(() => renderValidationView(container))
      .catch((err) => {
        container.innerHTML = `<div class="val-shell"><div class="val-error">${esc(err.message)}</div></div>`;
      });
    return;
  }

  const data = cachedValidation;
  const comp = data.completeness || {};
  const scopeStats = data.summary?.[activeScope] || data.summary?.overall || {};
  const allResiduals = data.residuals || [];

  const filtered = allResiduals.filter((r) => {
    if (activeScope !== 'overall' && r.typology !== activeScope) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const hay = `${r.feature_id} ${r.name || ''} ${r.river_name || ''} ${r.basin_name || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const scatterWidth = scatterWidthFor(container);
  const plotsHtml = [
    ['capacity_mw', 'validation.metric_capacity', 'unit.mw', 'actual_capacity_mw', 'pred_capacity_mw'],
    ['annual_generation_gwh', 'validation.metric_generation', 'unit.gwh_yr', 'actual_generation_gwh', 'pred_generation_gwh'],
    ['hydraulic_head_m', 'validation.metric_head', 'unit.m', 'actual_head_m', 'pred_head_m'],
  ]
    .map(([statKey, titleKey, unitKey, actualKey, predKey]) =>
      buildScatterSvg({
        titleKey,
        unitKey,
        points: filtered,
        actualKey,
        predKey,
        stats: scopeStats[statKey],
        width: scatterWidth,
      })
    )
    .join('');

  const rowsHtml = filtered
    .map((r) => {
      const typKey = r.typology === 'mountain_diversion' ? 'validation.typology_mountain' : 'validation.typology_lowland';
      const typClass = r.typology === 'mountain_diversion' ? 'mountain' : 'lowland';
      const res = Number(r.residual_capacity_mw);
      const resClass = Number.isFinite(res) ? (res < 0 ? 'neg' : 'pos') : '';
      // Plants the model could not locate are excluded from the statistics: grayscale row.
      const excluded = r.matched === false;
      return `
        <tr class="val-row${excluded ? ' is-excluded' : ''}" data-feature-id="${esc(r.feature_id)}" tabindex="0">
          <td class="plant-name">${esc(r.name)}<span class="plant-id" translate="no">${esc(r.feature_id)}</span></td>
          <td class="val-river">${esc(r.river_name || t('status.missing'))}</td>
          <td class="val-typ"><span class="val-typ-tag ${typClass}">${t(typKey)}</span>${excluded ? `<span class="val-match-tag">${t('validation.unmatched')}</span>` : ''}</td>
          <td class="num">${fmtNum(r.actual_capacity_mw, 1)}</td>
          <td class="num">${fmtNum(r.pred_capacity_mw, 1)}</td>
          <td class="num residual ${resClass}">${fmtSigned(r.residual_capacity_mw, 1)}</td>
          <td class="num">${fmtNum(r.actual_generation_gwh, 1)}</td>
          <td class="num">${fmtNum(r.pred_generation_gwh, 1)}</td>
          <td class="num">${fmtNum(r.actual_head_m, 1)}</td>
          <td class="num">${fmtNum(r.pred_head_m, 1)}</td>
          <td class="num">${r.match_distance_km !== null && r.match_distance_km !== undefined ? fmtNum(r.match_distance_km, 1) : t('status.missing')}</td>
        </tr>
      `;
    })
    .join('');

  const total = comp.total_plants ?? 0;
  container.innerHTML = `
    <div class="val-shell">
      <header class="val-header">
        <div class="val-heading">
          <h1 class="val-title">${t('validation.title')}</h1>
          <p class="val-subtitle">${t('validation.coverage_note', {
            total,
            coords: comp.with_coordinates ?? 0,
            capacity: comp.valid_capacity ?? 0,
            generation: comp.valid_generation ?? 0,
            head: comp.valid_head ?? 0,
          })}</p>
        </div>
        <div class="seg" role="group" aria-label="${esc(t('validation.col_typology'))}">
          <button type="button" class="seg-btn val-scope-btn ${activeScope === 'overall' ? 'active' : ''}" aria-pressed="${activeScope === 'overall'}" data-scope="overall">${t('validation.scope_overall')}</button>
          <button type="button" class="seg-btn val-scope-btn ${activeScope === 'mountain_diversion' ? 'active' : ''}" aria-pressed="${activeScope === 'mountain_diversion'}" data-scope="mountain_diversion">${t('validation.typology_mountain')}</button>
          <button type="button" class="seg-btn val-scope-btn ${activeScope === 'lowland_reservoir_ror' ? 'active' : ''}" aria-pressed="${activeScope === 'lowland_reservoir_ror'}" data-scope="lowland_reservoir_ror">${t('validation.typology_lowland')}</button>
        </div>
      </header>

      <p class="val-note">${t('validation.ceiling_note')}</p>

      <div class="val-plots-row">${plotsHtml}</div>

      <div class="val-table-bar">
        <input id="val-search-input" class="survey-input val-search" type="search" name="plant-search" autocomplete="off" spellcheck="false" value="${esc(searchQuery)}" placeholder="${esc(t('validation.search_placeholder'))}" aria-label="${esc(t('validation.search_placeholder'))}" />
        <div class="val-legend">
          <span><i class="val-dot mountain"></i>${t('validation.typology_mountain')}</span>
          <span><i class="val-dot lowland"></i>${t('validation.typology_lowland')}</span>
          <span><i class="val-line-1to1"></i>${t('validation.line_1to1')}</span>
        </div>
        <span class="val-row-count">${t('validation.row_count', { shown: filtered.length, total: allResiduals.length })}</span>
      </div>

      <div class="val-table-wrap">
        <table class="val-table">
          <caption class="sr-only">${t('validation.click_hint')}</caption>
          <thead>
            <tr>
              <th scope="col">${t('validation.col_plant')}</th>
              <th scope="col">${t('field.river_name')}</th>
              <th scope="col">${t('validation.col_typology')}</th>
              <th scope="col" class="num" title="${esc(t('validation.col_act_mw_full'))}">${t('validation.col_act_mw')}</th>
              <th scope="col" class="num" title="${esc(t('validation.col_pred_mw_full'))}">${t('validation.col_pred_mw')}</th>
              <th scope="col" class="num" title="${esc(t('validation.col_res_mw_full'))}">${t('validation.col_res_mw')}</th>
              <th scope="col" class="num" title="${esc(t('validation.col_act_gwh_full'))}">${t('validation.col_act_gwh')}</th>
              <th scope="col" class="num" title="${esc(t('validation.col_pred_gwh_full'))}">${t('validation.col_pred_gwh')}</th>
              <th scope="col" class="num" title="${esc(t('validation.col_act_head_full'))}">${t('validation.col_act_head')}</th>
              <th scope="col" class="num" title="${esc(t('validation.col_pred_head_full'))}">${t('validation.col_pred_head')}</th>
              <th scope="col" class="num" title="${esc(t('validation.col_dist_km_full'))}">${t('validation.col_dist_km')}</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
      <p class="val-hint">${t('validation.click_hint')}</p>
    </div>
  `;

  const byId = new Map(allResiduals.map((r) => [r.feature_id, r]));
  container.querySelectorAll('.val-scope-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeScope = btn.dataset.scope;
      renderValidationView(container);
    });
  });

  const searchInput = container.querySelector('#val-search-input');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      const caret = e.target.selectionStart;
      renderValidationView(container);
      const next = container.querySelector('#val-search-input');
      next?.focus();
      next?.setSelectionRange(caret, caret);
    });
  }

  container.querySelectorAll('.val-scatter-pt, .val-row').forEach((el) => {
    const open = () => {
      const plant = byId.get(el.dataset.featureId);
      if (plant) switchToAtlasAndInspectPlant(plant);
    };
    el.addEventListener('click', open);
    el.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        open();
      }
    });
  });
}

function buildWseSparklineSvg(observations) {
  if (!observations || !observations.length) {
    return `<div class="swot-empty">${t('swot.no_observations')}</div>`;
  }
  const w = 310;
  const h = 104;
  const padL = 42;
  const padR = 10;
  const padT = 10;
  const padB = 20;
  const pw = w - padL - padR;
  const ph = h - padT - padB;

  const vals = observations.map((o) => Number(o.wse_m));
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(0.5, maxV - minV);
  const lo = minV - span * 0.1;
  const hi = maxV + span * 0.1;

  const sx = (i) => padL + (observations.length === 1 ? pw / 2 : (i / (observations.length - 1)) * pw);
  const sy = (v) => padT + ph - ((v - lo) / (hi - lo)) * ph;

  const poly = observations
    .map((o, i) => `${sx(i).toFixed(1)},${sy(Number(o.wse_m)).toFixed(1)}`)
    .join(' ');
  const dots = observations
    .map((o, i) => `<circle cx="${sx(i).toFixed(1)}" cy="${sy(Number(o.wse_m)).toFixed(1)}" r="2.2" fill="${SWOT_INK}"><title>${esc(o.time_str)}: ${fmtNum(o.wse_m, 2)} m</title></circle>`)
    .join('');

  const firstDate = (observations[0].time_str || '').slice(0, 10);
  const lastDate = (observations[observations.length - 1].time_str || '').slice(0, 10);

  return `
    <svg class="swot-sparkline" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(t('swot.wse_series'))}">
      <rect x="${padL}" y="${padT}" width="${pw}" height="${ph}" fill="${PLOT_BG}" stroke="${AXIS_RULE}" stroke-width="1" />
      <polyline points="${poly}" fill="none" stroke="${SWOT_INK}" stroke-width="1.6" />
      ${dots}
      <text x="${padL - 4}" y="${padT + 8}" text-anchor="end" font-size="11" fill="${AXIS_INK}" font-family="${MONO}">${hi.toFixed(1)}</text>
      <text x="${padL - 4}" y="${padT + ph}" text-anchor="end" font-size="11" fill="${AXIS_INK}" font-family="${MONO}">${lo.toFixed(1)}</text>
      <text x="${padL}" y="${h - 4}" text-anchor="start" font-size="11" fill="${AXIS_INK}" font-family="${MONO}">${esc(firstDate)}</text>
      <text x="${padL + pw}" y="${h - 4}" text-anchor="end" font-size="11" fill="${AXIS_INK}" font-family="${MONO}">${esc(lastDate)}</text>
    </svg>
  `;
}

function renderPassportSwotTab(panel, passport, statusBanner = null) {
  activePassportPanel = panel;
  activePassportData = passport;
  if (!panel || !passport) return;

  const swot = passport.swot;
  let swotHtml = '';

  if (!swot || swot.blind_zone) {
    const reasonKey = `swot.reason_${swot?.blind_zone_reason || 'narrow_mountain_channel'}`;
    swotHtml = `
      <div class="swot-blind-card">
        <div class="swot-badge blind">${t('swot.blind_zone_badge')}</div>
        <p class="swot-blind-reason"><strong>${t('swot.reason_label')}:</strong> ${t(reasonKey)}</p>
        <p class="swot-blind-note">${t('swot.blind_zone_note')}</p>
        ${
          swot?.distance_km !== null && swot?.distance_km !== undefined
            ? `<div class="spec-grid"><div class="spec-label">${t('swot.nearest_reach_dist')}</div><div class="spec-val">${fmtNum(swot.distance_km, 1)} ${t('unit.km')}</div></div>`
            : ''
        }
      </div>
    `;
  } else {
    const r = swot.reach || {};
    const obs = swot.observations || [];
    const spanText = r.first_obs_utc && r.last_obs_utc
      ? `${String(r.first_obs_utc).slice(0, 10)} → ${String(r.last_obs_utc).slice(0, 10)}`
      : t('status.missing');
    const sourceKey = r.data_source === 'nasa_hydrocron_live' ? 'swot.source_live' : 'swot.source_cached';

    swotHtml = `
      <div class="swot-observed-card">
        <div class="swot-card-top">
          <span class="swot-badge observed">${t('swot.observed_badge')}</span>
          <button class="action-btn swot-refresh-btn" id="btn-swot-refresh" data-reach-id="${esc(swot.reach_id)}">${t('swot.refresh_btn')}</button>
        </div>
        ${statusBanner ? `<div class="swot-status-msg ${statusBanner.ok ? 'ok' : 'offline'}">${esc(statusBanner.text)}</div>` : ''}
        <div class="spec-grid">
          <div class="spec-label">${t('swot.reach_id')}</div><div class="spec-val">${esc(swot.reach_id)}</div>
          <div class="spec-label">${t('swot.station')}</div><div class="spec-val">${esc(r.river_name || '')} · ${esc(r.station_label || '')}</div>
          <div class="spec-label">${t('swot.pass_count')}</div><div class="spec-val">${r.valid_pass_count ?? 0} / ${r.pass_count ?? 0}</div>
          <div class="spec-label">${t('swot.obs_span')}</div><div class="spec-val">${esc(spanText)}</div>
          <div class="spec-label">${t('swot.mean_wse')}</div><div class="spec-val">${fmtNum(r.mean_wse_m, 2)} ${t('unit.m')}</div>
          <div class="spec-label">${t('swot.mean_width')}</div><div class="spec-val">${fmtNum(r.mean_width_m, 1)} ${t('unit.m')}</div>
          <div class="spec-label">${t('swot.mean_slope')}</div><div class="spec-val">${r.mean_slope !== null && r.mean_slope !== undefined ? Number(r.mean_slope).toExponential(2) : t('status.missing')}</div>
          <div class="spec-label">${t('swot.data_source')}</div><div class="spec-val">${t(sourceKey)}</div>
        </div>
        <div class="swot-chart-label">${t('swot.wse_series')}</div>
        ${buildWseSparklineSvg(obs)}
      </div>
    `;
  }

  let valHtml = '';
  if (passport.kind === 'existing_plant' && passport.validation) {
    const v = passport.validation;
    const typKey = v.typology === 'mountain_diversion' ? 'validation.typology_mountain' : 'validation.typology_lowland';
    valHtml = `
      <div class="passport-section">
        <div class="passport-section-title">${t('validation.passport_section')}</div>
        <div class="spec-grid">
          <div class="spec-label">${t('validation.col_typology')}</div><div class="spec-val">${t(typKey)}</div>
          <div class="spec-label">${t('validation.col_dist_km')}</div><div class="spec-val">${fmtNum(v.match_distance_km, 1)} ${t('unit.km')}</div>
          <div class="spec-label">${t('validation.metric_capacity')}</div><div class="spec-val">${fmtNum(v.actual_capacity_mw, 1)} / ${fmtNum(v.pred_capacity_mw, 1)} ${t('unit.mw')}</div>
          <div class="spec-label">${t('validation.metric_generation')}</div><div class="spec-val">${fmtNum(v.actual_generation_gwh, 1)} / ${fmtNum(v.pred_generation_gwh, 1)} ${t('unit.gwh_yr')}</div>
          <div class="spec-label">${t('validation.metric_head')}</div><div class="spec-val">${fmtNum(v.actual_head_m, 1)} / ${fmtNum(v.pred_head_m, 1)} ${t('unit.m')}</div>
        </div>
      </div>
    `;
  }

  panel.innerHTML = swotHtml + valHtml;

  const refreshBtn = panel.querySelector('#btn-swot-refresh');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', async () => {
      const reachId = refreshBtn.dataset.reachId;
      refreshBtn.disabled = true;
      refreshBtn.textContent = t('swot.refreshing');
      try {
        const res = await postRefreshSwot(reachId);
        if (res.reach && passport.swot) {
          passport.swot.reach = res.reach;
          passport.swot.observations = res.observations || passport.swot.observations;
        }
        renderPassportSwotTab(panel, passport, {
          ok: Boolean(res.refreshed),
          text: res.refreshed ? t('swot.refresh_ok') : (res.message || t('swot.refresh_offline')),
        });
      } catch (err) {
        renderPassportSwotTab(panel, passport, {
          ok: false,
          text: `${t('swot.refresh_offline')} (${err.message})`,
        });
      }
    });
  }
}

export function initValidationAndSwot() {
  if (!window.HydroPortal) return;
  window.HydroPortal.registerTopView('validation', (container) => renderValidationView(container));
  window.HydroPortal.registerPassportTab('swot', (panel, passport) => renderPassportSwotTab(panel, passport));

  // Scatter geometry follows the card width; re-render when the viewport changes.
  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (activeViewContainer && cachedValidation && !activeViewContainer.classList.contains('hidden')) {
        const search = activeViewContainer.querySelector('#val-search-input');
        const hadFocus = search && document.activeElement === search;
        renderValidationView(activeViewContainer);
        if (hadFocus) activeViewContainer.querySelector('#val-search-input')?.focus();
      }
    }, 150);
  });

  onLangChange(() => {
    if (activeViewContainer && !activeViewContainer.classList.contains('hidden')) {
      renderValidationView(activeViewContainer);
    }
    if (activePassportPanel && activePassportData) {
      renderPassportSwotTab(activePassportPanel, activePassportData);
    }
  });
}
