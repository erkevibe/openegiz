/**
 * 68-Plant Ground-Truth Validation Lab and NASA SWOT Hydrocron / Blind Zone UI (#88).
 * Mounts cleanly into `data-extension-slot="view-validation"` and `data-extension-slot="passport-swot"`.
 */

import { onLangChange, t } from './i18n.js';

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
  return Number(val).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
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
  const atlasBtn = document.querySelector('.nav-btn[data-view="atlas"]');
  if (atlasBtn) atlasBtn.click();
  if (window.HydroPortal) {
    if (plant.longitude !== null && plant.latitude !== null) {
      window.HydroPortal.flyTo({
        lon: Number(plant.longitude),
        lat: Number(plant.latitude),
        zoom: 11.2,
        pitch: 54,
        bearing: -18,
      });
    }
    window.HydroPortal.selectPlant(plant.feature_id);
  }
}

function buildScatterSvg({ titleKey, unitKey, points, actualKey, predKey }) {
  const width = 340;
  const height = 228;
  const padL = 48;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const valid = points.filter(
    (p) => p[actualKey] !== null && p[actualKey] !== undefined && p[predKey] !== null && p[predKey] !== undefined
  );
  const maxVal = Math.max(
    1,
    ...valid.map((p) => Math.max(Number(p[actualKey]), Number(p[predKey])))
  );
  const niceMax = Math.ceil(maxVal * 1.12);

  const sx = (v) => padL + (Math.max(0, Number(v)) / niceMax) * plotW;
  const sy = (v) => padT + plotH - (Math.max(0, Number(v)) / niceMax) * plotH;

  const ticks = [0, 0.25, 0.5, 0.75, 1.0];
  const gridLines = ticks
    .map((f) => {
      const val = niceMax * f;
      const x = sx(val).toFixed(1);
      const y = sy(val).toFixed(1);
      const label = val >= 100 ? Math.round(val) : val.toFixed(0);
      return `
        <line x1="${padL}" y1="${y}" x2="${padL + plotW}" y2="${y}" stroke="#dce2e7" stroke-width="1" />
        <line x1="${x}" y1="${padT}" x2="${x}" y2="${padT + plotH}" stroke="#eceff2" stroke-width="1" />
        <text x="${padL - 6}" y="${Number(y) + 3}" text-anchor="end" font-size="9.5" fill="#6c7a86" font-family="var(--font-mono)">${label}</text>
        <text x="${x}" y="${padT + plotH + 13}" text-anchor="middle" font-size="9.5" fill="#6c7a86" font-family="var(--font-mono)">${label}</text>
      `;
    })
    .join('');

  const circles = valid
    .map((p) => {
      const cx = sx(p[actualKey]).toFixed(1);
      const cy = sy(p[predKey]).toFixed(1);
      const fill = p.typology === 'mountain_diversion' ? '#c84b31' : '#184e77';
      const tip = `${p.name} (${p.feature_id}): ${fmtNum(p[actualKey], 1)} vs ${fmtNum(p[predKey], 1)} ${t(unitKey)}`;
      return `<circle class="val-scatter-pt" data-feature-id="${esc(p.feature_id)}" cx="${cx}" cy="${cy}" r="4.3" fill="${fill}" fill-opacity="0.82" stroke="#fafbfd" stroke-width="1"><title>${esc(tip)}</title></circle>`;
    })
    .join('');

  return `
    <div class="val-plot-card">
      <div class="val-plot-header">
        <span class="val-plot-title">${t(titleKey)}</span>
        <span class="val-plot-count">n = ${valid.length}</span>
      </div>
      <svg class="val-scatter-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(t(titleKey))}">
        <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#fafbfd" stroke="#c7d0d7" stroke-width="1" />
        ${gridLines}
        <line x1="${sx(0).toFixed(1)}" y1="${sy(0).toFixed(1)}" x2="${sx(niceMax).toFixed(1)}" y2="${sy(niceMax).toFixed(1)}" stroke="#6b3fa0" stroke-width="1.2" stroke-dasharray="4 3" />
        ${circles}
        <text x="${padL + plotW / 2}" y="${height - 4}" text-anchor="middle" font-size="10" fill="#4a5863">${t('validation.axis_actual')} (${t(unitKey)})</text>
        <text x="12" y="${padT + plotH / 2}" text-anchor="middle" font-size="10" fill="#4a5863" transform="rotate(-90 12 ${padT + plotH / 2})">${t('validation.axis_predicted')} (${t(unitKey)})</text>
      </svg>
    </div>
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

  const metricDefs = [
    { key: 'capacity_mw', label: 'validation.metric_capacity', unit: 'unit.mw' },
    { key: 'annual_generation_gwh', label: 'validation.metric_generation', unit: 'unit.gwh_yr' },
    { key: 'hydraulic_head_m', label: 'validation.metric_head', unit: 'unit.m' },
  ];

  const metricCardsHtml = metricDefs
    .map((m) => {
      const st = scopeStats[m.key] || {};
      return `
        <div class="val-metric-card">
          <div class="val-metric-title">${t(m.label)}</div>
          <div class="val-metric-grid">
            <div><span class="val-k">${t('validation.stat_evaluated')}</span><span class="val-v">${st.n_evaluated ?? 0} / ${st.n_valid ?? 0}</span></div>
            <div><span class="val-k">${t('validation.stat_mae')}</span><span class="val-v">${fmtNum(st.mae, 1)} ${t(m.unit)}</span></div>
            <div><span class="val-k">${t('validation.stat_mape')}</span><span class="val-v">${st.mape_pct !== null && st.mape_pct !== undefined ? `${fmtNum(st.mape_pct, 1)}%` : t('status.missing')}</span></div>
            <div><span class="val-k">${t('validation.stat_bias')}</span><span class="val-v">${fmtSigned(st.bias, 1)} ${t(m.unit)}</span></div>
            <div><span class="val-k">${t('validation.stat_r2')}</span><span class="val-v">${fmtNum(st.r2, 3)}</span></div>
          </div>
        </div>
      `;
    })
    .join('');

  const plotsHtml =
    buildScatterSvg({
      titleKey: 'validation.metric_capacity',
      unitKey: 'unit.mw',
      points: filtered,
      actualKey: 'actual_capacity_mw',
      predKey: 'pred_capacity_mw',
    }) +
    buildScatterSvg({
      titleKey: 'validation.metric_generation',
      unitKey: 'unit.gwh_yr',
      points: filtered,
      actualKey: 'actual_generation_gwh',
      predKey: 'pred_generation_gwh',
    }) +
    buildScatterSvg({
      titleKey: 'validation.metric_head',
      unitKey: 'unit.m',
      points: filtered,
      actualKey: 'actual_head_m',
      predKey: 'pred_head_m',
    });

  const rowsHtml = filtered
    .map((r) => {
      const typKey = r.typology === 'mountain_diversion' ? 'validation.typology_mountain' : 'validation.typology_lowland';
      const typClass = r.typology === 'mountain_diversion' ? 'mountain' : 'lowland';
      return `
        <tr class="val-row" data-feature-id="${esc(r.feature_id)}">
          <td class="mono">${esc(r.feature_id)}</td>
          <td class="plant-name">${esc(r.name)}</td>
          <td>${esc(r.river_name || t('status.missing'))}</td>
          <td><span class="val-typ-tag ${typClass}">${t(typKey)}</span></td>
          <td class="mono num">${fmtNum(r.actual_capacity_mw, 1)}</td>
          <td class="mono num">${fmtNum(r.pred_capacity_mw, 1)}</td>
          <td class="mono num">${fmtSigned(r.residual_capacity_mw, 1)}</td>
          <td class="mono num">${fmtNum(r.actual_generation_gwh, 1)}</td>
          <td class="mono num">${fmtNum(r.pred_generation_gwh, 1)}</td>
          <td class="mono num">${fmtNum(r.actual_head_m, 1)}</td>
          <td class="mono num">${fmtNum(r.pred_head_m, 1)}</td>
          <td class="mono num">${r.match_distance_km !== null && r.match_distance_km !== undefined ? fmtNum(r.match_distance_km, 1) : t('status.missing')}</td>
        </tr>
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="val-shell">
      <div class="val-header">
        <div>
          <h2 class="val-title">${t('validation.title')}</h2>
          <p class="val-subtitle">${t('validation.subtitle')}</p>
        </div>
        <div class="val-controls">
          <div class="segmented-control" role="group">
            <button class="seg-btn val-scope-btn ${activeScope === 'overall' ? 'active' : ''}" data-scope="overall">${t('validation.scope_overall')}</button>
            <button class="seg-btn val-scope-btn ${activeScope === 'mountain_diversion' ? 'active' : ''}" data-scope="mountain_diversion">${t('validation.typology_mountain')}</button>
            <button class="seg-btn val-scope-btn ${activeScope === 'lowland_reservoir_ror' ? 'active' : ''}" data-scope="lowland_reservoir_ror">${t('validation.typology_lowland')}</button>
          </div>
        </div>
      </div>

      <div class="val-completeness-strip">
        <div class="val-comp-cell"><span>${t('validation.comp_total')}</span><strong>${comp.total_plants ?? 0}</strong></div>
        <div class="val-comp-cell"><span>${t('validation.comp_coords')}</span><strong>${comp.with_coordinates ?? 0} / ${comp.total_plants ?? 0}</strong></div>
        <div class="val-comp-cell"><span>${t('validation.comp_capacity')}</span><strong>${comp.valid_capacity ?? 0} / ${comp.total_plants ?? 0}</strong></div>
        <div class="val-comp-cell"><span>${t('validation.comp_generation')}</span><strong>${comp.valid_generation ?? 0} / ${comp.total_plants ?? 0}</strong></div>
        <div class="val-comp-cell"><span>${t('validation.comp_head')}</span><strong>${comp.valid_head ?? 0} / ${comp.total_plants ?? 0}</strong></div>
      </div>

      <div class="val-ceiling-note">
        <strong>${t('validation.ceiling_label')}:</strong> ${t('validation.ceiling_note')}
      </div>

      <div class="val-metrics-row">${metricCardsHtml}</div>

      <div class="val-plots-row">${plotsHtml}</div>

      <div class="val-legend-bar">
        <span><i class="val-dot mountain"></i>${t('validation.typology_mountain')}</span>
        <span><i class="val-dot lowland"></i>${t('validation.typology_lowland')}</span>
        <span><i class="val-line-1to1"></i>${t('validation.line_1to1')}</span>
        <span class="val-click-hint">${t('validation.click_hint')}</span>
      </div>

      <div class="val-table-bar">
        <input id="val-search-input" class="survey-input val-search" type="text" value="${esc(searchQuery)}" placeholder="${esc(t('validation.search_placeholder'))}" />
        <span class="val-row-count">${filtered.length} / ${allResiduals.length}</span>
      </div>

      <div class="val-table-wrap">
        <table class="val-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>${t('validation.col_plant')}</th>
              <th>${t('field.river_name')}</th>
              <th>${t('validation.col_typology')}</th>
              <th class="num">${t('validation.col_act_mw')}</th>
              <th class="num">${t('validation.col_pred_mw')}</th>
              <th class="num">${t('validation.col_res_mw')}</th>
              <th class="num">${t('validation.col_act_gwh')}</th>
              <th class="num">${t('validation.col_pred_gwh')}</th>
              <th class="num">${t('validation.col_act_head')}</th>
              <th class="num">${t('validation.col_pred_head')}</th>
              <th class="num">${t('validation.col_dist_km')}</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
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
      renderValidationView(container);
    });
  }

  container.querySelectorAll('.val-scatter-pt, .val-row').forEach((el) => {
    el.addEventListener('click', () => {
      const plant = byId.get(el.dataset.featureId);
      if (plant) switchToAtlasAndInspectPlant(plant);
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
    .map((o, i) => `<circle cx="${sx(i).toFixed(1)}" cy="${sy(Number(o.wse_m)).toFixed(1)}" r="2.2" fill="#6b3fa0"><title>${esc(o.time_str)}: ${fmtNum(o.wse_m, 2)} m</title></circle>`)
    .join('');

  const firstDate = (observations[0].time_str || '').slice(0, 10);
  const lastDate = (observations[observations.length - 1].time_str || '').slice(0, 10);

  return `
    <svg class="swot-sparkline" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(t('swot.wse_series'))}">
      <rect x="${padL}" y="${padT}" width="${pw}" height="${ph}" fill="#fafbfd" stroke="#c7d0d7" stroke-width="1" />
      <polyline points="${poly}" fill="none" stroke="#6b3fa0" stroke-width="1.6" />
      ${dots}
      <text x="${padL - 4}" y="${padT + 8}" text-anchor="end" font-size="9" fill="#6c7a86" font-family="var(--font-mono)">${hi.toFixed(1)}</text>
      <text x="${padL - 4}" y="${padT + ph}" text-anchor="end" font-size="9" fill="#6c7a86" font-family="var(--font-mono)">${lo.toFixed(1)}</text>
      <text x="${padL}" y="${h - 4}" text-anchor="start" font-size="9" fill="#6c7a86" font-family="var(--font-mono)">${esc(firstDate)}</text>
      <text x="${padL + pw}" y="${h - 4}" text-anchor="end" font-size="9" fill="#6c7a86" font-family="var(--font-mono)">${esc(lastDate)}</text>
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
      <div class="passport-section" style="margin-top: 12px;">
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

  onLangChange(() => {
    if (activeViewContainer && !activeViewContainer.classList.contains('hidden')) {
      renderValidationView(activeViewContainer);
    }
    if (activePassportPanel && activePassportData) {
      renderPassportSwotTab(activePassportPanel, activePassportData);
    }
  });
}
