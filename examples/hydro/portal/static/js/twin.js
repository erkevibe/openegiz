/**
 * OpenEgiz Hydro Portal — Digital Twin panel & Twins workspace (#90).
 * Mounts into data-extension-slot="passport-twin" and data-extension-slot="view-twins"
 * via window.HydroPortal.
 */

import { onLangChange, t } from './i18n.js';
import { basinShort, formatNumber } from './passport.js';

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
  return formatNumber(num, digits);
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

function hasReading(reading) {
  return Boolean(reading) && reading.value !== null && reading.value !== undefined;
}

function telCell(labelKey, valueHtml, unitText = '') {
  return `
    <div class="tel-cell">
      <span class="tel-label">${t(labelKey)}</span>
      <span class="tel-val">${valueHtml}${unitText ? `<span class="tel-unit">${unitText}</span>` : ''}</span>
    </div>
  `;
}

/** Live readouts as a ruled 2-column matrix (same grammar as the passport KPI tiles). */
function renderTelemetryGrid(tel) {
  const swot = hasReading(tel?.swot_wse_m)
    ? telCell('twin.tel_swot_wse', fmtNum(tel.swot_wse_m, 2), t('unit.m'))
    : telCell('twin.tel_swot_wse', `<span class="twin-pill muted">${t('twin.swot_blind_short')}</span>`);
  return `
    <div class="twin-telemetry-grid">
      ${telCell('twin.tel_power', fmtNum(tel?.power_mw, 2), hasReading(tel?.power_mw) ? t('unit.mw') : '')}
      ${telCell('twin.tel_discharge', fmtNum(tel?.discharge_m3s, 2), hasReading(tel?.discharge_m3s) ? t('unit.m3s') : '')}
      ${telCell('twin.tel_net_head', fmtNum(tel?.net_head_m, 1), hasReading(tel?.net_head_m) ? t('unit.m') : '')}
      ${telCell('twin.tel_energy', fmtNum(tel?.energy_mwh, 1), hasReading(tel?.energy_mwh) ? t('twin.unit_mwh') : '')}
      ${telCell('twin.tel_eco_flow', ecoFlowHtml(tel?.eco_flow_ok))}
      ${swot}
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

    // The single Promote action lives in the passport's sticky footer.
    container.innerHTML = `
      <div class="twin-card">
        <div class="twin-status-row">
          <span class="twin-pill muted">${t('twin.status_not_promoted')}</span>
        </div>
        <p class="twin-desc">${t('twin.promote_desc')}</p>
      </div>
    `;
    return;
  }

  container.innerHTML = `
    <div class="twin-card">
      <div class="twin-status-row">
        <span class="twin-pill ok live">${t('twin.status_live')}</span>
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
        <span class="twin-pill ok live">${t('twin.status_live')}</span>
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
        ${links.grafana_dashboard ? `<a class="action-btn" href="${esc(links.grafana_dashboard)}" target="_blank" rel="noopener">${t('twin.open_grafana')}</a>` : ''}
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
          <h1 class="ws-title">${t('twin.workspace_title')}</h1>
          <p class="twin-desc">${t('twin.workspace_subtitle')}</p>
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
          const basinText = tw.basin_code ? basinShort(tw.basin_code) : t('status.missing');
          const isPlant = tw.kind === 'existing_plant';
          const kindText = isPlant ? t('passport.existing_badge') : t('passport.candidate_badge');
          const title = isPlant
            ? tw.name || tw.thing_id
            : t('passport.site_title', {
                basin: basinShort(tw.basin_code),
                mw: formatNumber(Number(tw.power_mw ?? tel.power_mw?.value ?? 0), 1),
              });
          const options = SCENARIOS.map(
            (s) =>
              `<option value="${s.id}"${s.id === (tw.scenario_mode || 'normal') ? ' selected' : ''}>${t(s.key)}</option>`
          ).join('');
          const inactive = !hasReading(tel.power_mw);
          const numCell = (reading, digits, unitKey) =>
            hasReading(reading)
              ? `${fmtNum(reading, digits)}<span class="twin-num-unit">${t(unitKey)}</span>`
              : t('status.missing');
          return `
            <tr class="twin-row${inactive ? ' is-inactive' : ''}">
              <td>
                <div class="twin-row-name">${esc(title)}</div>
                <div class="twin-row-meta">${esc(kindText)} · ${esc(basinText)}</div>
                <button type="button" class="id-chip twin-copy-id" translate="no" title="${esc(tw.thing_id)}&#10;${esc(t('passport.copy_id'))}" data-copy="${esc(tw.thing_id)}">${esc(tw.thing_id)}</button>
              </td>
              <td class="num">${numCell(tel.power_mw, 2, 'unit.mw')}</td>
              <td class="num">${numCell(tel.discharge_m3s, 2, 'unit.m3s')}</td>
              <td>${ecoFlowHtml(tel.eco_flow_ok)}</td>
              <td>
                <select class="survey-select twin-inline-scenario" aria-label="${esc(t('twin.scenario_title'))}" data-thing-id="${esc(tw.thing_id)}" data-catalog-id="${esc(tw.catalog_id || '')}">
                  ${options}
                </select>
              </td>
              <td>
                <div class="twin-row-links">
                  ${tw.catalog_id ? `<button type="button" class="text-btn strong twin-view-atlas" data-kind="${esc(tw.kind)}" data-catalog-id="${esc(tw.catalog_id)}">${t('twin.view_on_atlas')}</button>` : ''}
                  ${tw.links?.grafana_dashboard ? `<a class="link-btn" href="${esc(tw.links.grafana_dashboard)}" target="_blank" rel="noopener">${t('twin.grafana_short')}</a>` : ''}
                  ${tw.links?.openegiz_twin ? `<a class="link-btn" href="${esc(tw.links.openegiz_twin)}" target="_blank" rel="noopener">${t('twin.app_short')}</a>` : ''}
                </div>
              </td>
            </tr>
          `;
        })
        .join('')
    : `<tr><td colspan="6" class="twin-empty">${t('twin.empty_portfolio')}</td></tr>`;

  container.innerHTML = `
    <div class="ext-card twin-workspace-card">
      <div class="twin-workspace-head">
        <div>
          <h1 class="ws-title">${t('twin.workspace_title')} <span class="ws-count">${twins.length}</span></h1>
          <p class="twin-desc">${t('twin.workspace_subtitle')}</p>
        </div>
        <div class="twin-workspace-actions">
          ${globalLinks.openegiz_twins_list ? `<a class="action-btn" href="${esc(globalLinks.openegiz_twins_list)}" target="_blank" rel="noopener">${t('twin.open_app')}</a>` : ''}
          <button type="button" class="action-btn" id="btn-twins-ws-refresh">${t('twin.refresh_btn')}</button>
        </div>
      </div>

      <div class="twin-table-wrap">
        <table class="twin-table">
          <thead>
            <tr>
              <th scope="col">${t('twin.col_twin')}</th>
              <th scope="col" class="num">${t('twin.tel_power')}</th>
              <th scope="col" class="num">${t('twin.tel_discharge')}</th>
              <th scope="col">${t('twin.tel_eco_flow')}</th>
              <th scope="col">${t('twin.scenario_title')}</th>
              <th scope="col">${t('twin.col_links')}</th>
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

  container.querySelectorAll('.twin-view-atlas').forEach((btn) => {
    btn.addEventListener('click', () => {
      const portal = window.HydroPortal;
      if (!portal) return;
      portal.showView('atlas');
      if (btn.dataset.kind === 'existing_plant') portal.selectPlant(btn.dataset.catalogId);
      else portal.selectSite(btn.dataset.catalogId);
    });
  });

  container.querySelectorAll('.twin-copy-id').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copy);
        btn.classList.add('copied');
        btn.setAttribute('data-copied', t('passport.copied'));
        window.setTimeout(() => btn.classList.remove('copied'), 1200);
      } catch {
        // Clipboard unavailable (insecure origin); the ID text stays selectable.
      }
    });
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
