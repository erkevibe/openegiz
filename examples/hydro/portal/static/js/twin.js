/**
 * OpenEgiz Hydro Portal — Digital Twin panel & Twins workspace (#90).
 * Mounts into data-extension-slot="passport-twin" and data-extension-slot="view-twins"
 * via window.HydroPortal.
 */

import { onLangChange, t } from './i18n.js';

const SCENARIOS = [
  { id: 'normal', key: 'twin.scenario_normal' },
  { id: 'drought_30', key: 'twin.scenario_drought' },
  { id: 'wet_25', key: 'twin.scenario_wet' },
];

async function apiJson(url, opts = {}) {
  const resp = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `HTTP ${resp.status}`);
  }
  return data;
}

function esc(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtNum(reading, digits = 2) {
  if (!reading || reading.value === null || reading.value === undefined) {
    return t('status.missing');
  }
  const num = Number(reading.value);
  if (Number.isNaN(num)) return esc(reading.value);
  return num.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function ecoFlowHtml(reading) {
  if (!reading || reading.value === null || reading.value === undefined) {
    return `<span class="twin-pill muted">${t('status.missing')}</span>`;
  }
  const ok = Boolean(reading.value);
  return ok
    ? `<span class="twin-pill ok">${t('twin.eco_ok')}</span>`
    : `<span class="twin-pill alert">${t('twin.eco_deficit')}</span>`;
}

function renderTelemetryGrid(tel) {
  const swotVal = tel?.swot_wse_m
    ? `${fmtNum(tel.swot_wse_m, 2)} ${t('unit.m')}`
    : t('twin.swot_blind_short');
  return `
    <div class="spec-grid twin-telemetry-grid">
      <div class="spec-label">${t('twin.tel_power')}</div>
      <div class="spec-val copper">${fmtNum(tel?.power_mw, 2)} ${t('unit.mw')}</div>
      <div class="spec-label">${t('twin.tel_discharge')}</div>
      <div class="spec-val">${fmtNum(tel?.discharge_m3s, 2)} ${t('unit.m3s')}</div>
      <div class="spec-label">${t('twin.tel_net_head')}</div>
      <div class="spec-val">${fmtNum(tel?.net_head_m, 1)} ${t('unit.m')}</div>
      <div class="spec-label">${t('twin.tel_energy')}</div>
      <div class="spec-val">${fmtNum(tel?.energy_mwh, 1)} ${t('twin.unit_mwh')}</div>
      <div class="spec-label">${t('twin.tel_eco_flow')}</div>
      <div class="spec-val">${ecoFlowHtml(tel?.eco_flow_ok)}</div>
      <div class="spec-label">${t('twin.tel_swot_wse')}</div>
      <div class="spec-val">${swotVal}</div>
    </div>
  `;
}

let lastPassportContainer = null;
let lastPassportData = null;
let lastWorkspaceContainer = null;

async function renderPassportTwinTab(container, passport) {
  lastPassportContainer = container;
  lastPassportData = passport;
  if (!container || !passport) return;

  const thingId = passport?.twin?.thing_id || null;

  if (!thingId) {
    if (passport.kind !== 'candidate_site') {
      container.innerHTML = `
        <div class="twin-card">
          <div class="twin-status-row">
            <span class="twin-pill muted">${t('twin.status_unlinked')}</span>
          </div>
          <p class="twin-desc">${t('twin.plant_unlinked_desc')}</p>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <div class="twin-card">
        <div class="twin-status-row">
          <span class="twin-pill muted">${t('twin.status_not_promoted')}</span>
        </div>
        <p class="twin-desc">${t('twin.promote_desc')}</p>
        <button class="action-btn primary twin-promote-btn" id="btn-promote-twin" type="button">
          ${t('twin.promote_btn')}
        </button>
        <div class="twin-feedback" id="twin-promote-feedback"></div>
      </div>
    `;

    const btn = container.querySelector('#btn-promote-twin');
    const feedback = container.querySelector('#twin-promote-feedback');
    btn?.addEventListener('click', async () => {
      btn.disabled = true;
      feedback.textContent = t('twin.promoting');
      feedback.className = 'twin-feedback';
      try {
        const res = await apiJson(
          `/api/sites/${encodeURIComponent(passport.site_id)}/promote`,
          { method: 'POST', body: JSON.stringify({ scenario_mode: 'normal' }) }
        );
        passport.thing_id = res.thing_id;
        passport.twin = { thing_id: res.thing_id, promoted: true };
        await renderPassportTwinTab(container, passport);
      } catch (err) {
        btn.disabled = false;
        feedback.textContent = err.message;
        feedback.className = 'twin-feedback error';
      }
    });
    return;
  }

  container.innerHTML = `
    <div class="twin-card">
      <div class="twin-status-row">
        <span class="twin-pill ok">${t('twin.status_live')}</span>
        <code class="twin-id-code">${esc(thingId)}</code>
      </div>
      <div class="twin-loading">${t('twin.loading_telemetry')}</div>
    </div>
  `;

  let data = null;
  let loadError = null;
  try {
    data = await apiJson(`/api/twins/${encodeURIComponent(thingId)}/telemetry`);
  } catch (err) {
    loadError = err.message;
  }

  const scenarioMode = data?.scenario_mode || 'normal';
  const links = data?.links || {};
  const scenarioButtons = SCENARIOS.map(
    (s) => `
      <button
        type="button"
        class="seg-btn${s.id === scenarioMode ? ' active' : ''}"
        data-twin-scenario="${s.id}"
      >${t(s.key)}</button>
    `
  ).join('');

  container.innerHTML = `
    <div class="twin-card">
      <div class="twin-status-row">
        <span class="twin-pill ok">${t('twin.status_live')}</span>
        <code class="twin-id-code">${esc(thingId)}</code>
      </div>

      <div class="passport-section">
        <div class="passport-section-title">${t('twin.scenario_title')}</div>
        <div class="segmented-control twin-scenario-bar">${scenarioButtons}</div>
        <div class="twin-feedback" id="twin-scenario-feedback"></div>
      </div>

      <div class="passport-section">
        <div class="twin-section-head">
          <div class="passport-section-title">${t('twin.telemetry_title')}</div>
          <button type="button" class="text-btn" id="btn-twin-refresh">${t('twin.refresh_btn')}</button>
        </div>
        ${loadError ? `<div class="twin-feedback error">${esc(loadError)}</div>` : renderTelemetryGrid(data?.telemetry)}
      </div>

      <div class="twin-links">
        ${links.grafana_dashboard ? `<a class="action-btn primary" href="${esc(links.grafana_dashboard)}" target="_blank" rel="noopener">${t('twin.open_grafana')}</a>` : ''}
        ${links.openegiz_twin ? `<a class="action-btn" href="${esc(links.openegiz_twin)}" target="_blank" rel="noopener">${t('twin.open_app')}</a>` : ''}
      </div>
    </div>
  `;

  container.querySelector('#btn-twin-refresh')?.addEventListener('click', () => {
    renderPassportTwinTab(container, passport);
  });

  const feedback = container.querySelector('#twin-scenario-feedback');
  container.querySelectorAll('[data-twin-scenario]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextMode = btn.dataset.twinScenario;
      feedback.textContent = t('twin.updating_scenario');
      feedback.className = 'twin-feedback';
      try {
        await apiJson(`/api/twins/${encodeURIComponent(thingId)}/scenario`, {
          method: 'POST',
          body: JSON.stringify({ scenario_mode: nextMode }),
        });
        window.dispatchEvent(
          new CustomEvent('hydro:scenario-changed', {
            detail: {
              scenario: nextMode,
              siteId: passport.site_id || passport.feature_id || null,
              thingId,
            },
          })
        );
        await renderPassportTwinTab(container, passport);
      } catch (err) {
        feedback.textContent = err.message;
        feedback.className = 'twin-feedback error';
      }
    });
  });
}

async function renderTwinsWorkspace(container) {
  lastWorkspaceContainer = container;
  if (!container) return;

  container.innerHTML = `
    <div class="ext-card twin-workspace-card">
      <div class="twin-workspace-head">
        <div>
          <h2>${t('twin.workspace_title')}</h2>
          <p class="twin-desc">${t('twin.workspace_subtitle')}</p>
        </div>
        <div class="twin-workspace-actions">
          <button type="button" class="action-btn" id="btn-twins-ws-refresh">${t('twin.refresh_btn')}</button>
        </div>
      </div>
      <div class="twin-loading">${t('twin.loading_telemetry')}</div>
    </div>
  `;

  let payload;
  try {
    payload = await apiJson('/api/twins');
  } catch (err) {
    container.innerHTML = `<div class="ext-card"><div class="twin-feedback error">${esc(err.message)}</div></div>`;
    return;
  }

  const twins = payload.twins || [];
  const globalLinks = payload.links || {};
  const rowsHtml = twins.length
    ? twins
        .map((tw) => {
          const tel = tw.telemetry || {};
          const basinText = tw.basin_code ? t(`basin.${tw.basin_code}`) : t('status.missing');
          const kindText =
            tw.kind === 'existing_plant'
              ? t('passport.existing_badge')
              : t('passport.candidate_badge');
          const options = SCENARIOS.map(
            (s) =>
              `<option value="${s.id}"${s.id === (tw.scenario_mode || 'normal') ? ' selected' : ''}>${t(s.key)}</option>`
          ).join('');
          return `
            <tr>
              <td>
                <div class="twin-row-name">${esc(tw.name || tw.thing_id)}</div>
                <code class="twin-id-code">${esc(tw.thing_id)}</code>
              </td>
              <td>${esc(kindText)}</td>
              <td>${esc(basinText)}</td>
              <td class="num">${fmtNum(tel.power_mw, 2)} ${t('unit.mw')}</td>
              <td class="num">${fmtNum(tel.discharge_m3s, 2)} ${t('unit.m3s')}</td>
              <td>${ecoFlowHtml(tel.eco_flow_ok)}</td>
              <td>
                <select class="survey-select twin-inline-scenario" data-thing-id="${esc(tw.thing_id)}" data-catalog-id="${esc(tw.catalog_id || '')}">
                  ${options}
                </select>
              </td>
              <td class="twin-row-links">
                ${tw.links?.grafana_dashboard ? `<a class="text-btn" href="${esc(tw.links.grafana_dashboard)}" target="_blank" rel="noopener">${t('twin.grafana_short')}</a>` : ''}
                ${tw.links?.openegiz_twin ? `<a class="text-btn" href="${esc(tw.links.openegiz_twin)}" target="_blank" rel="noopener">${t('twin.app_short')}</a>` : ''}
              </td>
            </tr>
          `;
        })
        .join('')
    : `<tr><td colspan="8" class="twin-empty">${t('twin.empty_portfolio')}</td></tr>`;

  container.innerHTML = `
    <div class="ext-card twin-workspace-card">
      <div class="twin-workspace-head">
        <div>
          <h2>${t('twin.workspace_title')} (${twins.length})</h2>
          <p class="twin-desc">${t('twin.workspace_subtitle')}</p>
        </div>
        <div class="twin-workspace-actions">
          ${globalLinks.grafana_dashboard ? `<a class="action-btn primary" href="${esc(globalLinks.grafana_dashboard)}" target="_blank" rel="noopener">${t('twin.open_grafana')}</a>` : ''}
          ${globalLinks.openegiz_twins_list ? `<a class="action-btn" href="${esc(globalLinks.openegiz_twins_list)}" target="_blank" rel="noopener">${t('twin.open_app')}</a>` : ''}
          <button type="button" class="action-btn" id="btn-twins-ws-refresh">${t('twin.refresh_btn')}</button>
        </div>
      </div>

      <div class="twin-table-wrap">
        <table class="twin-table">
          <thead>
            <tr>
              <th>${t('twin.col_twin')}</th>
              <th>${t('twin.col_kind')}</th>
              <th>${t('twin.col_basin')}</th>
              <th>${t('twin.tel_power')}</th>
              <th>${t('twin.tel_discharge')}</th>
              <th>${t('twin.tel_eco_flow')}</th>
              <th>${t('twin.scenario_title')}</th>
              <th>${t('twin.col_links')}</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelector('#btn-twins-ws-refresh')?.addEventListener('click', () => {
    renderTwinsWorkspace(container);
  });

  container.querySelectorAll('.twin-inline-scenario').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const tid = sel.dataset.thingId;
      const nextMode = sel.value;
      sel.disabled = true;
      try {
        await apiJson(`/api/twins/${encodeURIComponent(tid)}/scenario`, {
          method: 'POST',
          body: JSON.stringify({ scenario_mode: nextMode }),
        });
        window.dispatchEvent(
          new CustomEvent('hydro:scenario-changed', {
            detail: {
              scenario: nextMode,
              siteId: sel.dataset.catalogId || null,
              thingId: tid,
            },
          })
        );
      } finally {
        sel.disabled = false;
      }
    });
  });
}

function attachToPortal() {
  if (!window.HydroPortal) {
    setTimeout(attachToPortal, 50);
    return;
  }
  window.HydroPortal.registerPassportTab('twin', renderPassportTwinTab);
  window.HydroPortal.registerTopView('twins', renderTwinsWorkspace);
  onLangChange(() => {
    if (lastPassportContainer && lastPassportData) {
      renderPassportTwinTab(lastPassportContainer, lastPassportData);
    }
    if (lastWorkspaceContainer && !lastWorkspaceContainer.classList.contains('hidden')) {
      renderTwinsWorkspace(lastWorkspaceContainer);
    }
  });
}

attachToPortal();
