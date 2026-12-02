/**
 * Same-origin REST API client for OpenEgiz Hydro Portal.
 */

function buildQuery(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === null || v === undefined || v === '' || v === false) continue;
    sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

async function fetchJson(url) {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} for ${url}`);
  }
  return resp.json();
}

export function getSummary() {
  return fetchJson('/api/summary');
}

export function getSites(filters) {
  return fetchJson(`/api/sites${buildQuery(filters)}`);
}

export function getSitePassport(siteId) {
  return fetchJson(`/api/sites/${encodeURIComponent(siteId)}`);
}

export function getPlants(params = {}) {
  return fetchJson(`/api/plants${buildQuery(params)}`);
}

export function getPlantPassport(featureId) {
  return fetchJson(`/api/plants/${encodeURIComponent(featureId)}`);
}

export function getBackbones(params = {}) {
  return fetchJson(`/api/backbones${buildQuery(params)}`);
}

export function getBackboneProfile(backboneId, profile) {
  return fetchJson(`/api/backbones/${encodeURIComponent(backboneId)}/profile${buildQuery({ profile })}`);
}

export async function promoteSite(siteId, scenarioMode = 'normal') {
  const resp = await fetch(`/api/sites/${encodeURIComponent(siteId)}/promote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scenario_mode: scenarioMode }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `HTTP ${resp.status}`);
  }
  return data;
}

export function getGeojsonLayer(layer, filters = {}) {
  return fetchJson(`/api/geojson/${encodeURIComponent(layer)}${buildQuery(filters)}`);
}
