/**
 * Full-bleed MapLibre GL atlas: Terrarium DEM terrain with hillshade and sky haze,
 * switchable raster basemaps (relief / topo / satellite), Martin MVT or GeoJSON data
 * layers (discharge-scaled rivers, head-coloured diversion corridors, compact 3D
 * powerhouse columns, focused head curtains, existing plants), hover / cursor / scale
 * telemetry callbacks, and an SVG fallback when WebGL or MapLibre is unavailable.
 *
 * Calm defaults: SWOT reaches, SWOT blind zones and no-go highlighting start hidden;
 * head curtains render only for the focused site and the active backbone's cascade.
 * External raster / DEM tiles are optional: every data layer renders over the
 * #ece8df background when they fail, and init() never waits on them for more than 8 s.
 */

import { getGeojsonLayer } from './api.js';

const KZ_CENTER = [74.5, 46.8];
const DEG = Math.PI / 180;
const EARTH_CIRCUMFERENCE_M = 40075016.686;
const TERRAIN_EXAGGERATION = 1.8;
const LOAD_SAFETY_TIMEOUT_MS = 8000;
const STYLE_SAFETY_TIMEOUT_MS = 20000;
const COLUMN_CAP = 4000;
const WEDGE_SLICES = 24;
const CURTAIN_CAP_M = 1500;
const COLUMN_MIN_ZOOM = 5.6;
const SCALE_MAX_PX = 96;
const PICK_PAD_PX = 4;

// Palette (mirrors the CSS tokens; map paint cannot read CSS variables).
const C = {
  paper: '#f6f4ee',
  paperSunk: '#ece8df',
  ink: '#18222b',
  hydro: '#0f5c8a',
  hydroInk: '#0b4a70',
  copper: '#c84b31',
  copperInk: '#a63a22',
  copperDeep: '#7f2714',
  ochre: '#9a6b2f',
  violet: '#6b3fa0',
  night: '#0b141a',
};

const TILE_URLS = {
  dem: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
  relief: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Shaded_Relief/MapServer/tile/{z}/{y}/{x}',
  // Carto raster styles answer keyless requests with "API KEY REQUIRED" watermark tiles (independent
  // of Referer / Origin), so topo and label overlays use keyless Esri services instead. The topo base
  // carries no baked-in labels: draped label rasters turn unreadable once the camera pitches or rotates.
  topo: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
  satellite: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  labels: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
  labelsImagery:
    'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
};

// ---- Optional external tiles ------------------------------------------------
// External DEM / basemap tiles are fetched by a dedicated worker through a custom
// MapLibre protocol. Offline or flaky networks then degrade to the plain paper
// background without per-tile browser console noise; same-origin data tiles are
// untouched. Without Worker / Blob support the plain https URLs are used.
const EXT_PROTOCOL = 'hydro-ext';
const extTiles = { ready: null, worker: null, seq: 0, pending: new Map() };

const EXT_WORKER_SOURCE = `
const controllers = new Map();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function load(id, url, ctrl) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch(url, { signal: ctrl.signal, mode: 'cors', credentials: 'omit' });
      if (!resp.ok) return { id, ok: false };
      const buf = await resp.arrayBuffer();
      return { id, ok: true, buf, cacheControl: resp.headers.get('Cache-Control'), expires: resp.headers.get('Expires') };
    } catch (err) {
      if (ctrl.signal.aborted || attempt === 1) return { id, ok: false };
      await pause(400);
    }
  }
  return { id, ok: false };
}
self.onmessage = async (ev) => {
  const { id, url, cancel } = ev.data || {};
  if (cancel) {
    controllers.get(id)?.abort();
    controllers.delete(id);
    return;
  }
  const ctrl = new AbortController();
  controllers.set(id, ctrl);
  const res = await load(id, url, ctrl);
  controllers.delete(id);
  if (res.ok) self.postMessage(res, [res.buf]);
  else self.postMessage(res);
};
`;

function registerExternalTileProtocol() {
  if (extTiles.ready !== null) return extTiles.ready;
  extTiles.ready = false;
  const gl = window.maplibregl;
  if (!gl?.addProtocol || typeof Worker === 'undefined' || typeof Blob === 'undefined') return false;
  try {
    const blobUrl = URL.createObjectURL(new Blob([EXT_WORKER_SOURCE], { type: 'text/javascript' }));
    extTiles.worker = new Worker(blobUrl);
  } catch {
    return false;
  }
  extTiles.worker.onmessage = (ev) => {
    const { id, ok, buf, cacheControl, expires } = ev.data || {};
    const entry = extTiles.pending.get(id);
    if (!entry) return;
    extTiles.pending.delete(id);
    if (ok) entry.resolve({ data: buf, cacheControl: cacheControl || undefined, expires: expires || undefined });
    else entry.reject(new Error('External tile unavailable'));
  };
  gl.addProtocol(EXT_PROTOCOL, (params, abortController) =>
    new Promise((resolve, reject) => {
      const id = ++extTiles.seq;
      extTiles.pending.set(id, { resolve, reject });
      abortController?.signal?.addEventListener(
        'abort',
        () => {
          if (!extTiles.pending.delete(id)) return;
          extTiles.worker.postMessage({ id, cancel: true });
          reject(new Error('AbortError'));
        },
        { once: true }
      );
      extTiles.worker.postMessage({ id, url: params.url.replace(`${EXT_PROTOCOL}://`, 'https://') });
    })
  );
  extTiles.ready = true;
  return true;
}

function extUrl(url) {
  return extTiles.ready ? url.replace(/^https:\/\//, `${EXT_PROTOCOL}://`) : url;
}

const ATTRIB = {
  esri: '© <a href="https://www.esri.com/" target="_blank" rel="noopener">Esri</a>',
  dem: '<a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">Mapzen / AWS Terrain Tiles</a>',
};

const BASEMAPS = ['relief', 'topo', 'satellite'];

// Per-basemap paint: raster grading, hillshade strength, label overlay and halo treatment.
const BASEMAP_PAINT = {
  relief: {
    raster: 'basemap-relief',
    labels: 'basemap-labels',
    hillshade: 0.6,
    hillshadeFill: 0.24,
    riverColor: C.hydro,
    riverOpacity: 0.85,
    riverCasing: { color: C.paper, opacity: 0.7, minzoom: 6 },
    corridorCasing: { color: C.paper, opacity: 0.85 },
    plantHalo: C.paper,
  },
  topo: {
    raster: 'basemap-topo',
    labels: 'basemap-labels',
    hillshade: 0.66,
    hillshadeFill: 0.26,
    riverColor: C.hydro,
    riverOpacity: 0.85,
    riverCasing: { color: C.paper, opacity: 0.7, minzoom: 6 },
    corridorCasing: { color: C.paper, opacity: 0.85 },
    plantHalo: C.paper,
  },
  satellite: {
    raster: 'basemap-satellite',
    labels: 'basemap-labels-imagery',
    hillshade: 0.1,
    hillshadeFill: 0,
    riverColor: '#4d9bcf',
    // The light river blue dominates imagery at national scale; it gains weight as the camera closes in.
    riverOpacity: ['interpolate', ['linear'], ['zoom'], 4, 0.42, 7, 0.85, 10, 0.92],
    riverWidthScale: 0.55,
    // Dark casing fades in with zoom: at national scale it would merge the dense network into one mass.
    riverCasing: { color: C.night, opacity: ['interpolate', ['linear'], ['zoom'], 4, 0.12, 6.5, 0.4, 9, 0.6], minzoom: 0 },
    corridorCasing: { color: C.night, opacity: 0.6 },
    plantHalo: C.paper,
  },
};

// Net-head ramp: low-head reaches stay in the hydro-blue family, high-head drops turn copper.
const HEAD_STOPS = [
  [0, '#2c6e96'],
  [20, '#4f7488'],
  [55, '#a8794f'],
  [110, C.copper],
  [260, C.copperDeep],
];

// Translucent copper used for head-drop slices (focused wedge and cascade curtains).
const CURTAIN_COLOR = ['interpolate', ['linear'], ['coalesce', ['get', 'gross_head_m'], 20], 20, '#c46a3c', 150, '#b9472b', 400, C.copperInk];

/** Cascade curtain height: gross head at the terrain's vertical scale, capped. */
function curtainHeight(factor) {
  return ['min', ['*', ['coalesce', ['get', 'gross_head_m'], 0], factor], CURTAIN_CAP_M];
}

function headRamp(prop = 'net_head_m') {
  const expr = ['interpolate-lab', ['linear'], ['coalesce', ['get', prop], 0]];
  for (const [stop, color] of HEAD_STOPS) expr.push(stop, color);
  return expr;
}

/** Hillshade strength ramps up with zoom so the national steppe view stays light and mountains gain relief. */
function hillshadeStrength(peak) {
  return peak > 0 ? ['interpolate', ['linear'], ['zoom'], 4, peak * 0.6, 9, peak] : 0;
}

function riverColorExpression(showExcluded, baseColor = C.hydro) {
  return showExcluded ? ['case', ['==', ['get', 'is_excluded'], true], C.ochre, baseColor] : baseColor;
}

const RIVER_WIDTH = [
  'interpolate',
  ['linear'],
  ['coalesce', ['get', 'q_avg_m3s'], 1],
  0.5, 0.7,
  5, 1.3,
  25, 2.2,
  100, 3.6,
  400, 5.2,
];

/** River width thinned at national zoom by `scale` (1 = unchanged), reaching full width from zoom 8. */
function riverWidth(scale = 1, base = RIVER_WIDTH) {
  if (scale === 1) return base;
  return ['interpolate', ['linear'], ['zoom'], 4, ['*', base.slice(), scale], 8, base.slice()];
}

const RIVER_CASING_WIDTH = [
  'interpolate',
  ['linear'],
  ['coalesce', ['get', 'q_avg_m3s'], 1],
  0.5, 2.1,
  5, 2.9,
  25, 3.9,
  100, 5.6,
  400, 7.4,
];

const BACKBONE_CASING_WIDTH = ['interpolate', ['linear'], ['zoom'], 5, 9, 8, 13, 12, 19];
const BACKBONE_GLOW_WIDTH = ['interpolate', ['linear'], ['zoom'], 5, 6, 8, 9, 12, 13];

const CORRIDOR_WIDTH = ['interpolate', ['linear'], ['zoom'], 4, 1.5, 7, 2.3, 10, 3.6, 13, 6];
const CORRIDOR_CASING_WIDTH = ['interpolate', ['linear'], ['zoom'], 4, 2.6, 7, 4, 10, 5.8, 13, 9];
const CORRIDOR_FOCUS_WIDTH = ['interpolate', ['linear'], ['zoom'], 4, 7, 8, 10, 12, 16];

// Column height (m) grows with net head; the factor and cap shrink with zoom so columns stay compact
// markers instead of spikes when the camera gets close.
const columnHeightStop = (base, perMeterHead, cap) => [
  'min',
  ['+', base, ['*', ['coalesce', ['get', 'net_head_m'], 0], perMeterHead]],
  cap,
];
const COLUMN_HEIGHT = [
  'interpolate',
  ['linear'],
  ['zoom'],
  6, columnHeightStop(80, 16, 4000),
  9, columnHeightStop(40, 10, 2600),
  11, columnHeightStop(20, 4.5, 1300),
  13, columnHeightStop(10, 1.8, 600),
];

const isSet = (v) => v !== null && v !== '' && v !== undefined;

function buildKazakhstanFilterExpression(filters) {
  const expr = ['all', ['==', ['get', 'profile'], filters.profile || 'max_sustainable_energy']];
  if (filters.basin) {
    expr.push(['==', ['get', 'basin_code'], filters.basin]);
  }
  if (isSet(filters.min_power_mw)) {
    expr.push(['>=', ['get', 'power_mw'], Number(filters.min_power_mw)]);
  }
  if (isSet(filters.min_head_m)) {
    expr.push(['>=', ['get', 'net_head_m'], Number(filters.min_head_m)]);
  }
  if (isSet(filters.max_head_m)) {
    expr.push(['<=', ['get', 'net_head_m'], Number(filters.max_head_m)]);
  }
  if (isSet(filters.max_lcoe)) {
    expr.push(['<=', ['get', 'lcoe_usd_mwh'], Number(filters.max_lcoe)]);
  }
  if (filters.risk_class) {
    expr.push(['==', ['get', 'risk_class'], filters.risk_class]);
  }
  if (filters.strict_only) {
    expr.push(['==', ['get', 'strict_boku_eligible'], 1]);
  }
  return expr;
}

/** JS mirror of buildKazakhstanFilterExpression, used to pre-filter powerhouse columns before capping. */
function siteMatchesFilters(p, filters) {
  if (p.profile !== (filters.profile || 'max_sustainable_energy')) return false;
  if (filters.basin && p.basin_code !== filters.basin) return false;
  const num = (v) => (typeof v === 'number' ? v : Number.NaN);
  if (isSet(filters.min_power_mw) && !(num(p.power_mw) >= Number(filters.min_power_mw))) return false;
  if (isSet(filters.min_head_m) && !(num(p.net_head_m) >= Number(filters.min_head_m))) return false;
  if (isSet(filters.max_head_m) && !(num(p.net_head_m) <= Number(filters.max_head_m))) return false;
  if (isSet(filters.max_lcoe) && !(num(p.lcoe_usd_mwh) <= Number(filters.max_lcoe))) return false;
  if (filters.risk_class && p.risk_class !== filters.risk_class) return false;
  if (filters.strict_only && Number(p.strict_boku_eligible) !== 1) return false;
  return true;
}

const SITE_PROP_KEYS = [
  'site_id',
  'profile',
  'basin_code',
  'net_head_m',
  'gross_head_m',
  'power_mw',
  'annual_energy_gwh',
  'lcoe_usd_mwh',
  'turbine_class',
  'risk_class',
  'strict_boku_eligible',
];

const HOVER_SITE_KEYS = [
  'site_id',
  'net_head_m',
  'gross_head_m',
  'power_mw',
  'annual_energy_gwh',
  'lcoe_usd_mwh',
  'turbine_class',
  'risk_class',
  'basin_code',
];

function pick(obj, keys) {
  const out = {};
  for (const k of keys) out[k] = obj?.[k] ?? null;
  return out;
}

function metersPerPixel(lat, zoom) {
  return (EARTH_CIRCUMFERENCE_M * Math.cos(lat * DEG)) / (512 * 2 ** zoom);
}

/** Initial great-circle bearing A -> B in degrees clockwise from north. */
function bearingBetween([lon1, lat1], [lon2, lat2]) {
  const p1 = lat1 * DEG;
  const p2 = lat2 * DEG;
  const dl = (lon2 - lon1) * DEG;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return Math.atan2(y, x) / DEG;
}

function distanceMeters([lon1, lat1], [lon2, lat2]) {
  const dLat = (lat2 - lat1) * DEG;
  const dLon = (lon2 - lon1) * DEG;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Resample a lon/lat polyline into n + 1 points equally spaced along its length, each with a unit
 * normal (lon/lat degrees per metre already applied) averaged from the neighbouring directions.
 */
function resampleRibbon(coords, n) {
  const kx = 111320 * Math.cos(coords[0][1] * DEG);
  const ky = 110574;
  const pts = coords.map(([x, y]) => [x * kx, y * ky]);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = cum[cum.length - 1];
  if (!(total > 0)) return null;
  const out = [];
  let j = 0;
  for (let k = 0; k <= n; k++) {
    const target = (total * k) / n;
    while (j < pts.length - 2 && cum[j + 1] < target) j++;
    const span = cum[j + 1] - cum[j] || 1;
    const t = Math.min(1, Math.max(0, (target - cum[j]) / span));
    out.push([pts[j][0] + (pts[j + 1][0] - pts[j][0]) * t, pts[j][1] + (pts[j + 1][1] - pts[j][1]) * t]);
  }
  return {
    lengthM: total,
    points: out.map((p, k) => {
      const a = out[Math.max(0, k - 1)];
      const b = out[Math.min(n, k + 1)];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return { lon: p[0] / kx, lat: p[1] / ky, nx: -(b[1] - a[1]) / len / kx, ny: (b[0] - a[0]) / len / ky };
    }),
  };
}

const normBearing = (b) => ((((b + 180) % 360) + 360) % 360) - 180;

/** Flat-top hexagon ring (closed) of circumradius rMeters around lon/lat. */
function hexagonRing(lon, lat, rMeters) {
  const dLat = rMeters / 111320;
  const dLon = rMeters / (111320 * Math.max(0.2, Math.cos(lat * DEG)));
  const ring = [];
  for (let i = 0; i < 6; i++) {
    const a = (i * 60) * DEG;
    ring.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  ring.push(ring[0]);
  return ring;
}

function niceScale(lat, zoom) {
  const mpp = metersPerPixel(lat, zoom);
  if (!Number.isFinite(mpp) || mpp <= 0) return null;
  const maxM = mpp * SCALE_MAX_PX;
  const pow = 10 ** Math.floor(Math.log10(maxM));
  let nice = pow;
  for (const m of [5, 2, 1]) {
    if (m * pow <= maxM) {
      nice = m * pow;
      break;
    }
  }
  return { distance_m: nice, width_px: Math.max(1, Math.round(nice / mpp)) };
}

const EMPTY_FC = { type: 'FeatureCollection', features: [] };
const NONE_FILTER = ['==', ['get', 'site_id'], '\u0000'];

const prefersReducedMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

export class HydroMap {
  constructor({ containerId, tilesMode, onSelectSite, onSelectPlant, onHover, onCursor, onScale }) {
    this.container = document.getElementById(containerId);
    this.tilesMode = tilesMode;
    this.onSelectSite = onSelectSite;
    this.onSelectPlant = onSelectPlant;
    this.onHover = onHover;
    this.onCursor = onCursor;
    this.onScale = onScale;
    this.map = null;
    this.ready = false;
    this.pendingBackbone = null;
    this.fallbackMode = false;
    this.activeFilters = { profile: 'max_sustainable_energy' };
    this.showTerrain = true;
    this.showRivers = true;
    this.showCascades = true;
    this.showExisting = true;
    this.showCurtains = true;
    this.showExcluded = false;
    this.showSwotReaches = false;
    this.showBlindZones = false;
    this.padding = { top: 0, right: 0, bottom: 0, left: 0 };
    this.basemap = 'relief';
    this.viewMode = '3d';
    this.focusedSiteId = null;
    this.backboneSiteIds = [];
    this._fallbackSites = null;
    this._columnsDirty = false;
    this._columnsTimer = 0;
    this._columnsKey = '';
    this._moveRaf = 0;
    this._pendingMove = null;
    this._hoverKey = null;
    this._viewModeToken = 0;
    this._labelsShown = undefined;
    this._focusSite = null;
    this._wedgeQuality = null;
  }

  _buildBlindZoneHatchImage() {
    const size = 16;
    const data = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        const diag = (x + y) % 8;
        // Violet (#6b3fa0) diagonal hatch on a faint violet wash.
        data[idx] = 107;
        data[idx + 1] = 63;
        data[idx + 2] = 160;
        data[idx + 3] = diag === 0 || diag === 1 ? 135 : 18;
      }
    }
    return { width: size, height: size, data };
  }

  /** Anti-aliased survey diamond: ink core with a paper rim, drawn at 2x for crisp icons. */
  _buildPlantDiamondImage() {
    const size = 40;
    const c = (size - 1) / 2;
    const rOuter = size * 0.47;
    const rInner = size * 0.3;
    const data = new Uint8Array(size * size * 4);
    const paper = [246, 244, 238];
    const ink = [24, 34, 43];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const d = Math.abs(x - c) + Math.abs(y - c);
        const idx = (y * size + x) * 4;
        const outerA = Math.max(0, Math.min(1, rOuter - d + 0.5));
        const innerA = Math.max(0, Math.min(1, rInner - d + 0.5));
        const rgb = innerA > 0 ? ink.map((v, i) => Math.round(v * innerA + paper[i] * (1 - innerA))) : paper;
        data[idx] = rgb[0];
        data[idx + 1] = rgb[1];
        data[idx + 2] = rgb[2];
        data[idx + 3] = Math.round(outerA * 255);
      }
    }
    return { width: size, height: size, data };
  }

  _buildStyle(useMartin) {
    const origin = window.location.origin;
    const vector = (name) => ({
      type: 'vector',
      tiles: [`${origin}/api/tiles/${name}/{z}/{x}/{y}`],
      minzoom: 0,
      maxzoom: 14,
    });
    const geojson = () => ({ type: 'geojson', data: EMPTY_FC });
    const dataSource = useMartin ? vector : geojson;

    const sources = {
      'terrain-dem': {
        type: 'raster-dem',
        tiles: [extUrl(TILE_URLS.dem)],
        encoding: 'terrarium',
        tileSize: 256,
        maxzoom: 15,
        attribution: ATTRIB.dem,
      },
      // Separate DEM instance for hillshade (sharing the terrain source degrades both).
      'hillshade-dem': {
        type: 'raster-dem',
        tiles: [extUrl(TILE_URLS.dem)],
        encoding: 'terrarium',
        tileSize: 256,
        maxzoom: 15,
        attribution: ATTRIB.dem,
      },
      'basemap-relief': { type: 'raster', tiles: [extUrl(TILE_URLS.relief)], tileSize: 256, maxzoom: 13, attribution: ATTRIB.esri },
      'basemap-topo': { type: 'raster', tiles: [extUrl(TILE_URLS.topo)], tileSize: 256, maxzoom: 16, attribution: ATTRIB.esri },
      'basemap-satellite': {
        type: 'raster',
        tiles: [extUrl(TILE_URLS.satellite)],
        tileSize: 256,
        maxzoom: 18,
        attribution: ATTRIB.esri,
      },
      'basemap-labels': { type: 'raster', tiles: [extUrl(TILE_URLS.labels)], tileSize: 256, maxzoom: 16, attribution: ATTRIB.esri },
      'basemap-labels-imagery': {
        type: 'raster',
        tiles: [extUrl(TILE_URLS.labelsImagery)],
        tileSize: 256,
        maxzoom: 19,
        attribution: ATTRIB.esri,
      },
      hover_cursor: geojson(),
      active_backbone: geojson(),
      // Extrusions on terrain are lifted by the DEM of the tile that draws them; a tile buffer would
      // redraw edge features from the neighbouring tile with a wrong elevation, so buffers stay at 0.
      'powerhouse-columns': { type: 'geojson', data: EMPTY_FC, buffer: 0 },
      'focused-head-wedge': { type: 'geojson', data: EMPTY_FC, buffer: 0 },
      river_segments: dataSource('river_segments'),
      candidate_sites: dataSource('candidate_sites'),
      candidate_site_curtains: dataSource('candidate_site_curtains'),
      existing_plants: dataSource('existing_plants'),
      swot_reaches: dataSource('swot_reaches'),
      swot_blind_zones: dataSource('swot_blind_zones'),
    };

    const ref = (name) => (useMartin ? { 'source-layer': name } : {});
    const bm = BASEMAP_PAINT[this.basemap];
    const rasterVis = (id) => ({ visibility: bm.raster === id ? 'visible' : 'none' });

    const layers = [
      { id: 'background-steppe', type: 'background', paint: { 'background-color': C.paperSunk } },
      {
        id: 'basemap-relief',
        type: 'raster',
        source: 'basemap-relief',
        layout: rasterVis('basemap-relief'),
        paint: {
          'raster-opacity': 0.55,
          'raster-saturation': -0.45,
          'raster-contrast': -0.04,
          'raster-brightness-min': 0.2,
          'raster-fade-duration': 0,
        },
      },
      {
        id: 'basemap-topo',
        type: 'raster',
        source: 'basemap-topo',
        layout: rasterVis('basemap-topo'),
        paint: {
          'raster-opacity': 0.72,
          'raster-saturation': -0.2,
          'raster-contrast': 0.06,
          'raster-brightness-max': 0.97,
          'raster-fade-duration': 0,
        },
      },
      {
        id: 'basemap-satellite',
        type: 'raster',
        source: 'basemap-satellite',
        layout: rasterVis('basemap-satellite'),
        paint: {
          'raster-saturation': -0.18,
          'raster-contrast': 0.04,
          'raster-brightness-max': 0.94,
          'raster-fade-duration': 0,
        },
      },
      // Two stacked hillshades: a primary NW light and a weaker SW fill, approximating multidirectional relief.
      {
        id: 'hillshade-fill',
        type: 'hillshade',
        source: 'hillshade-dem',
        paint: {
          'hillshade-illumination-direction': 225,
          'hillshade-illumination-anchor': 'map',
          'hillshade-exaggeration': hillshadeStrength(bm.hillshadeFill),
          'hillshade-shadow-color': '#4a5d70',
          'hillshade-highlight-color': 'rgba(255, 246, 228, 0)',
          'hillshade-accent-color': 'rgba(0, 0, 0, 0)',
        },
      },
      {
        id: 'hillshade-primary',
        type: 'hillshade',
        source: 'hillshade-dem',
        paint: {
          'hillshade-illumination-direction': 315,
          'hillshade-illumination-anchor': 'map',
          'hillshade-exaggeration': hillshadeStrength(bm.hillshade),
          'hillshade-shadow-color': '#28435e',
          'hillshade-highlight-color': '#fdf3dd',
          'hillshade-accent-color': '#3f372f',
        },
      },
      {
        id: 'basemap-labels',
        type: 'raster',
        source: 'basemap-labels',
        layout: { visibility: bm.labels === 'basemap-labels' ? 'visible' : 'none' },
        paint: { 'raster-opacity': 0.85, 'raster-fade-duration': 0 },
      },
      {
        id: 'basemap-labels-imagery',
        type: 'raster',
        source: 'basemap-labels-imagery',
        layout: { visibility: bm.labels === 'basemap-labels-imagery' ? 'visible' : 'none' },
        paint: { 'raster-opacity': 0.9, 'raster-fade-duration': 0 },
      },
      {
        id: 'swot-blind-zones-outline',
        type: 'line',
        source: 'swot_blind_zones',
        ...ref('swot_blind_zones'),
        paint: {
          'line-color': C.violet,
          'line-width': 1.3,
          'line-dasharray': [4, 3],
          'line-opacity': 0.78,
        },
      },
      {
        id: 'river-segments-casing',
        type: 'line',
        source: 'river_segments',
        ...ref('river_segments'),
        minzoom: bm.riverCasing.minzoom,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': bm.riverCasing.color,
          'line-opacity': bm.riverCasing.opacity,
          'line-width': riverWidth(bm.riverWidthScale, RIVER_CASING_WIDTH),
        },
      },
      {
        id: 'river-segments-line',
        type: 'line',
        source: 'river_segments',
        ...ref('river_segments'),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': riverColorExpression(this.showExcluded, bm.riverColor),
          'line-opacity': bm.riverOpacity,
          'line-width': riverWidth(bm.riverWidthScale),
        },
      },
      {
        id: 'swot-reaches-line',
        type: 'line',
        source: 'swot_reaches',
        ...ref('swot_reaches'),
        paint: { 'line-color': C.violet, 'line-width': 3.4, 'line-opacity': 0.9 },
      },
      {
        id: 'active-backbone-casing',
        type: 'line',
        source: 'active_backbone',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': C.paper, 'line-width': BACKBONE_CASING_WIDTH, 'line-opacity': 0.92 },
      },
      // Wide translucent halo under the cascade corridors: the selected river reads as one band while
      // its corridors (drawn above) keep their head colours.
      {
        id: 'active-backbone-glow',
        type: 'line',
        source: 'active_backbone',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': C.hydroInk, 'line-width': BACKBONE_GLOW_WIDTH, 'line-opacity': 0.5 },
      },
      {
        id: 'candidate-sites-casing',
        type: 'line',
        source: 'candidate_sites',
        ...ref('candidate_sites'),
        minzoom: 5.5,
        layout: { 'line-cap': 'round' },
        paint: {
          'line-color': bm.corridorCasing.color,
          'line-opacity': bm.corridorCasing.opacity,
          'line-width': CORRIDOR_CASING_WIDTH,
        },
      },
      {
        id: 'candidate-sites-focus',
        type: 'line',
        source: 'candidate_sites',
        ...ref('candidate_sites'),
        filter: NONE_FILTER,
        layout: { 'line-cap': 'round' },
        paint: {
          'line-color': C.copper,
          'line-opacity': 0.45,
          'line-width': CORRIDOR_FOCUS_WIDTH,
          'line-blur': 3,
        },
      },
      {
        id: 'candidate-sites-line',
        type: 'line',
        source: 'candidate_sites',
        ...ref('candidate_sites'),
        layout: { 'line-cap': 'round' },
        paint: {
          'line-color': headRamp('net_head_m'),
          'line-opacity': 0.95,
          'line-width': CORRIDOR_WIDTH,
        },
      },
      {
        id: 'candidate-head-curtains',
        type: 'fill-extrusion',
        source: 'candidate_site_curtains',
        ...ref('candidate_site_curtains'),
        filter: NONE_FILTER,
        layout: { visibility: 'none' },
        paint: {
          'fill-extrusion-color': CURTAIN_COLOR,
          'fill-extrusion-height': curtainHeight(TERRAIN_EXAGGERATION),
          'fill-extrusion-base': 0,
          'fill-extrusion-opacity': 0.4,
          'fill-extrusion-vertical-gradient': true,
        },
      },
      // Focused-site head drop: thin slices along intake -> powerhouse, each lifted by the terrain under
      // its own centroid, topped at the headwater level (powerhouse ground + gross head).
      {
        id: 'focused-head-wedge',
        type: 'fill-extrusion',
        source: 'focused-head-wedge',
        layout: { visibility: 'none' },
        paint: {
          'fill-extrusion-color': CURTAIN_COLOR,
          'fill-extrusion-height': ['get', 'h'],
          'fill-extrusion-base': 0,
          'fill-extrusion-opacity': 0.5,
          'fill-extrusion-vertical-gradient': true,
        },
      },
      {
        id: 'powerhouse-columns-3d',
        type: 'fill-extrusion',
        source: 'powerhouse-columns',
        minzoom: COLUMN_MIN_ZOOM,
        paint: {
          'fill-extrusion-color': headRamp('net_head_m'),
          'fill-extrusion-height': COLUMN_HEIGHT,
          'fill-extrusion-base': 0,
          'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], COLUMN_MIN_ZOOM, 0, 6.4, 0.9],
          'fill-extrusion-vertical-gradient': true,
        },
      },
      {
        id: 'existing-plants-halo',
        type: 'circle',
        source: 'existing_plants',
        ...ref('existing_plants'),
        paint: {
          'circle-radius': this._plantRadius(),
          'circle-color': 'rgba(0, 0, 0, 0)',
          'circle-stroke-color': bm.plantHalo,
          'circle-stroke-width': 4,
          'circle-stroke-opacity': 0.9,
        },
      },
      {
        id: 'existing-plants-circle',
        type: 'circle',
        source: 'existing_plants',
        ...ref('existing_plants'),
        paint: {
          'circle-radius': this._plantRadius(),
          'circle-color': 'rgba(246, 244, 238, 0.55)',
          'circle-stroke-color': C.ink,
          'circle-stroke-width': 1.6,
        },
      },
      {
        id: 'hover-cursor-point',
        type: 'circle',
        source: 'hover_cursor',
        paint: {
          'circle-radius': 6.5,
          'circle-color': C.copper,
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2,
        },
      },
    ];

    // Paint changes apply instantly: with terrain on, draped line / fill layers are cached as textures
    // when a change starts, so an animated transition would freeze at its first (old) value.
    return { version: 8, name: 'OpenEgiz Hydro Atlas', transition: { duration: 0, delay: 0 }, sources, layers };
  }

  _plantRadius() {
    return ['interpolate', ['linear'], ['coalesce', ['get', 'design_capacity_mw'], 5], 1, 6, 50, 7.5, 300, 10.5, 1500, 13];
  }

  async init() {
    if (!window.maplibregl) {
      this._initSvgFallback();
      return;
    }

    const useMartin = this.tilesMode === 'martin';
    registerExternalTileProtocol();
    try {
      this.map = new window.maplibregl.Map({
        container: this.container,
        style: this._buildStyle(useMartin),
        center: KZ_CENTER,
        zoom: 4.9,
        pitch: 46,
        bearing: -12,
        maxPitch: 75,
        attributionControl: false,
      });
    } catch {
      this.map = null;
      this._initSvgFallback();
      return;
    }

    // Tile fetch failures (offline / air-gapped) are expected; a listener stops MapLibre logging them.
    this.map.on('error', () => {});

    const map = this.map;
    const delay = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
    let styleReady = false;
    const loaded = new Promise((resolve) => map.once('load', resolve));
    const styleLoaded = new Promise((resolve) => map.once('style.load', resolve));
    styleLoaded.then(() => (styleReady = true));
    loaded.then(() => (styleReady = true));

    await Promise.race([styleLoaded, loaded, delay(STYLE_SAFETY_TIMEOUT_MS)]);
    if (!styleReady) {
      // Style never parsed (lost context etc.): resolve so the rest of the portal is not blocked.
      return;
    }
    try {
      await this._onStyleReady(useMartin);
    } catch (err) {
      console.warn('Hydro map setup incomplete:', err);
    }
    await Promise.race([loaded, delay(LOAD_SAFETY_TIMEOUT_MS)]);
  }

  async _onStyleReady(useMartin) {
    const map = this.map;
    const ref = (name) => (useMartin ? { 'source-layer': name } : {});

    if (!map.hasImage('swot-blind-hatch')) map.addImage('swot-blind-hatch', this._buildBlindZoneHatchImage());
    if (!map.hasImage('plant-diamond')) map.addImage('plant-diamond', this._buildPlantDiamondImage(), { pixelRatio: 2 });

    if (!map.getLayer('swot-blind-zones-fill')) {
      map.addLayer(
        {
          id: 'swot-blind-zones-fill',
          type: 'fill',
          source: 'swot_blind_zones',
          ...ref('swot_blind_zones'),
          paint: { 'fill-pattern': 'swot-blind-hatch', 'fill-opacity': 0.85 },
        },
        'swot-blind-zones-outline'
      );
    }
    if (!map.getLayer('existing-plants-core')) {
      map.addLayer(
        {
          id: 'existing-plants-core',
          type: 'symbol',
          source: 'existing_plants',
          ...ref('existing_plants'),
          layout: {
            'icon-image': 'plant-diamond',
            'icon-size': ['interpolate', ['linear'], ['coalesce', ['get', 'design_capacity_mw'], 5], 1, 0.5, 300, 0.72, 1500, 0.85],
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
            'icon-pitch-alignment': 'viewport',
            'icon-rotation-alignment': 'viewport',
          },
        },
        'hover-cursor-point'
      );
    }

    if (typeof map.setSky === 'function') {
      try {
        map.setSky({
          'sky-color': '#c9d5dd',
          'horizon-color': '#efe8da',
          'fog-color': '#ebe5d8',
          'sky-horizon-blend': 0.6,
          'horizon-fog-blend': 0.45,
          'fog-ground-blend': 0.22,
          'atmosphere-blend': 0,
        });
      } catch {
        // Sky is decorative; older runtimes without full sky support keep the paper background.
      }
    }

    try {
      map.addControl(new window.maplibregl.AttributionControl({ compact: true }), 'bottom-right');
      this._tuneAttribution();
    } catch {
      // Attribution control is optional chrome.
    }

    this.ready = true;
    this._applyTerrain();
    this._applyBasemapPaint();
    this._wireInteractions();
    this.setLayerVisibility({});
    this._applyFocusFilters();
    if (this.pendingBackbone) this.setActiveBackbone(this.pendingBackbone);
    this._emitScale();

    if (!useMartin) {
      try {
        await this.refreshGeojsonFallback(this.activeFilters);
      } catch (err) {
        console.warn('Hydro map GeoJSON layers unavailable:', err);
      }
    } else {
      this.applyFilters(this.activeFilters);
    }
  }

  /**
   * Collapse the compact attribution to its info button and lift it clear of the Layers button.
   * MapLibre expands it when the first attribution text arrives, so collapse once after that and
   * then leave the toggle to the user.
   */
  _tuneAttribution() {
    const el = this.container.querySelector('.maplibregl-ctrl-attrib');
    if (!el) return;
    el.style.margin = '0 14px 58px 0';
    const collapse = () => {
      if (el.classList.contains('maplibregl-attrib-empty')) return false;
      el.classList.remove('maplibregl-compact-show');
      el.removeAttribute('open');
      return true;
    };
    const onData = () => {
      if (collapse()) this.map.off('sourcedata', onData);
    };
    this.map.on('sourcedata', onData);
  }

  _wireInteractions() {
    const map = this.map;
    if (!map) return;

    map.on('click', (e) => {
      const hit = this._pick(e.point, PICK_PAD_PX + 1);
      if (!hit) return;
      const props = hit.feature.properties || {};
      if (hit.kind === 'plant' && props.feature_id) this.onSelectPlant?.(props.feature_id);
      else if (hit.kind === 'site' && props.site_id) this.onSelectSite?.(props.site_id);
    });

    map.on('mousemove', (e) => {
      this._pendingMove = e;
      if (!this._moveRaf) this._moveRaf = window.requestAnimationFrame(() => this._flushMove());
    });

    map.on('mouseout', () => {
      this._pendingMove = null;
      if (this._moveRaf) window.cancelAnimationFrame(this._moveRaf);
      this._moveRaf = 0;
      this.onCursor?.(null);
      this._setHover(null);
    });

    map.on('moveend', (e) => {
      this._emitScale();
      this._markColumnsDirty();
      if (!e.originalEvent) window.setTimeout(() => this._releaseElevationFreeze(), 250);
    });
    map.on('resize', () => this._emitScale());

    map.on('sourcedata', (e) => {
      if (!e.tile) return;
      if (e.sourceId === 'candidate_sites') this._markColumnsDirty();
      else if (e.sourceId === 'terrain-dem' && this.focusedSiteId && this._wedgeQuality !== 'dem') this._markColumnsDirty();
    });
    map.on('move', () => this._syncLabelVisibility());
  }

  _flushMove() {
    this._moveRaf = 0;
    const e = this._pendingMove;
    if (!e || !this.map) return;
    const { lng, lat } = e.lngLat;
    this.onCursor?.({ lon: lng, lat, elevation_m: this._elevationAt(e.lngLat) });

    if (e.originalEvent?.buttons) {
      this._setHover(null);
      return;
    }
    const hit = this._pick(e.point, PICK_PAD_PX);
    if (!hit) {
      this._setHover(null);
      return;
    }
    const raw = hit.feature.properties || {};
    if (hit.kind === 'plant') {
      this._setHover({
        kind: 'plant',
        id: raw.feature_id,
        x: e.point.x,
        y: e.point.y,
        props: { ...raw, status: raw.status ?? raw.operational_status ?? null },
      });
    } else {
      this._setHover({ kind: 'site', id: raw.site_id, x: e.point.x, y: e.point.y, props: pick(raw, HOVER_SITE_KEYS) });
    }
  }

  _setHover(info) {
    const key = info ? `${info.kind}:${info.id}` : null;
    if (!info && this._hoverKey === null) return;
    this._hoverKey = key;
    if (this.map) this.map.getCanvas().style.cursor = info ? 'pointer' : '';
    this.onHover?.(info);
  }

  /** Absolute ground elevation (m, un-exaggerated) under a point, or null without active terrain. */
  _elevationAt(lngLat) {
    const map = this.map;
    const terrain = map?.getTerrain?.();
    if (!terrain || typeof map.queryTerrainElevation !== 'function') return null;
    const rel = map.queryTerrainElevation(lngLat);
    if (!Number.isFinite(rel)) return null;
    const base = Number(map.transform?.elevation) || 0;
    const exaggeration = Number(terrain.exaggeration) || 1;
    const abs = (rel + base) / exaggeration;
    // An exact zero means the DEM tile under the cursor is not loaded yet.
    if (!Number.isFinite(abs) || abs === 0) return null;
    return Math.round(abs);
  }

  _pickLayers() {
    const ids = [
      'existing-plants-circle',
      'powerhouse-columns-3d',
      'focused-head-wedge',
      'candidate-head-curtains',
      'candidate-sites-line',
    ];
    return ids.filter((id) => this.map.getLayer(id) && this.map.getLayoutProperty(id, 'visibility') !== 'none');
  }

  _pick(point, pad) {
    if (!this.map || !this.ready) return null;
    const layers = this._pickLayers();
    if (!layers.length) return null;
    let feats;
    try {
      feats = this.map.queryRenderedFeatures(
        [
          [point.x - pad, point.y - pad],
          [point.x + pad, point.y + pad],
        ],
        { layers }
      );
    } catch {
      return null;
    }
    if (!feats.length) return null;
    for (const id of layers) {
      const feature = feats.find((f) => f.layer?.id === id);
      if (feature) return { kind: id === 'existing-plants-circle' ? 'plant' : 'site', layerId: id, feature };
    }
    return null;
  }

  _emitScale() {
    if (!this.map || !this.onScale) return;
    const s = niceScale(this.map.getCenter().lat, this.map.getZoom());
    if (s) this.onScale(s);
  }

  // ---- Powerhouse columns ---------------------------------------------------

  /**
   * Debounced rebuild after camera moves or candidate tile arrivals. A timer is used instead of the
   * map 'idle' event, which never fires while slow external tiles are still pending.
   */
  _markColumnsDirty() {
    this._columnsDirty = true;
    window.clearTimeout(this._columnsTimer);
    this._columnsTimer = window.setTimeout(() => {
      if (!this.map) return;
      if (this.map.isMoving()) {
        this._markColumnsDirty();
        return;
      }
      this._columnsDirty = false;
      this._rebuildColumns();
      if (this.focusedSiteId) this._rebuildFocusWedge();
    }, 250);
  }

  /** Collect candidate sites (properties only) from loaded tiles or the GeoJSON fallback. */
  _collectColumnSites() {
    const map = this.map;
    const filters = this.activeFilters;
    const byId = new Map();
    if (this.tilesMode === 'martin') {
      let feats = [];
      try {
        feats = map.querySourceFeatures('candidate_sites', {
          sourceLayer: 'candidate_sites',
          filter: buildKazakhstanFilterExpression(filters),
        });
      } catch {
        return [];
      }
      for (const f of feats) {
        const p = f.properties;
        if (!p?.site_id || byId.has(p.site_id)) continue;
        let lon = Number(p.powerhouse_lon);
        let lat = Number(p.powerhouse_lat);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
          // Tile-clipped lines may end at a tile edge; the last vertex is only a fallback.
          const coords = f.geometry?.type === 'LineString' ? f.geometry.coordinates : null;
          const last = coords?.[coords.length - 1];
          if (!last) continue;
          [lon, lat] = last;
        }
        byId.set(p.site_id, { lon, lat, props: pick(p, SITE_PROP_KEYS) });
      }
    } else {
      for (const f of this._fallbackSites?.features || []) {
        const p = f.properties || {};
        if (!p.site_id || byId.has(p.site_id) || !siteMatchesFilters(p, filters)) continue;
        const coords = f.geometry?.coordinates || [];
        const last = coords[coords.length - 1];
        if (!last) continue;
        byId.set(p.site_id, { lon: last[0], lat: last[1], props: pick(p, SITE_PROP_KEYS) });
      }
    }
    return [...byId.values()];
  }

  _rebuildColumns() {
    const map = this.map;
    if (!map || !this.ready) return;
    const src = map.getSource('powerhouse-columns');
    if (!src) return;
    const zoom = map.getZoom();
    if (zoom < COLUMN_MIN_ZOOM - 0.2 || !this.showCurtains) {
      if (this._columnsKey !== 'empty') {
        src.setData(EMPTY_FC);
        this._columnsKey = 'empty';
      }
      return;
    }
    let sites = this._collectColumnSites();
    if (sites.length > COLUMN_CAP) {
      sites.sort((a, b) => (b.props.net_head_m || 0) - (a.props.net_head_m || 0));
      sites = sites.slice(0, COLUMN_CAP);
    }
    // Footprints keep a minimum on-screen size, so they are rebuilt per half zoom level.
    const bucket = Math.round(zoom * 2) / 2;
    const key = `${bucket}|${sites.length}|${sites.length ? sites[0].props.site_id + sites[sites.length - 1].props.site_id : ''}|${sites.reduce((acc, s) => acc + (s.props.power_mw || 0), 0).toFixed(3)}`;
    if (key === this._columnsKey) return;
    this._columnsKey = key;

    const features = sites.map(({ lon, lat, props }) => {
      const power = Math.max(0, Number(props.power_mw) || 0);
      const head = Math.max(0, Number(props.net_head_m) || 0);
      // Low-head columns shrink to roughly the corridor width so only high-head sites stand out.
      const headScale = Math.min(1, Math.max(0.45, 0.4 + head / 110));
      const halfPx = Math.min(6, 1.4 + 0.9 * Math.sqrt(power)) * headScale;
      const specR = Math.min(200, 60 + 18 * Math.sqrt(power));
      const r = Math.max(specR, halfPx * metersPerPixel(lat, bucket));
      return {
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [hexagonRing(lon, lat, r)] },
        properties: props,
      };
    });
    src.setData({ type: 'FeatureCollection', features });
  }

  // ---- Data refresh & filters -------------------------------------------------

  async refreshGeojsonFallback(filters) {
    this.activeFilters = { ...filters };
    const [rivers, sites, curtains, plants, swotReaches, blindZones] = await Promise.all([
      getGeojsonLayer('river_segments', { limit: 1500 }),
      getGeojsonLayer('candidate_sites', { ...filters, limit: 1000 }),
      getGeojsonLayer('candidate_site_curtains', { ...filters, limit: 1000 }),
      getGeojsonLayer('existing_plants', { basin: filters.basin }),
      getGeojsonLayer('swot_reaches'),
      getGeojsonLayer('swot_blind_zones'),
    ]);

    if (this.fallbackMode) {
      this._renderSvgFallback(rivers, sites, plants, swotReaches, blindZones);
      return;
    }
    if (!this.map || !this.ready) return;
    this._fallbackSites = sites;
    this.map.getSource('river_segments')?.setData(rivers);
    this.map.getSource('candidate_sites')?.setData(sites);
    this.map.getSource('candidate_site_curtains')?.setData(curtains);
    this.map.getSource('existing_plants')?.setData(plants);
    this.map.getSource('swot_reaches')?.setData(swotReaches);
    this.map.getSource('swot_blind_zones')?.setData(blindZones);
    this._columnsKey = '';
    this._rebuildColumns();
  }

  applyFilters(filters) {
    this.activeFilters = { ...filters };
    if (this.tilesMode !== 'martin' || this.fallbackMode) {
      this.refreshGeojsonFallback(filters).catch((err) => console.warn('Hydro map layers unavailable:', err));
      return;
    }
    if (!this.map || !this.ready) return;
    const expr = buildKazakhstanFilterExpression(filters);
    this.map.setFilter('candidate-sites-line', expr);
    this.map.setFilter('candidate-sites-casing', expr);
    if (filters.basin) {
      const basinFilter = ['==', ['get', 'basin_code'], filters.basin];
      this.map.setFilter('existing-plants-circle', basinFilter);
      this.map.setFilter('existing-plants-halo', basinFilter);
      if (this.map.getLayer('existing-plants-core')) this.map.setFilter('existing-plants-core', basinFilter);
    } else {
      this.map.setFilter('existing-plants-circle', null);
      this.map.setFilter('existing-plants-halo', null);
      if (this.map.getLayer('existing-plants-core')) this.map.setFilter('existing-plants-core', null);
    }
    this._applyFocusFilters();
    this._columnsKey = '';
    this._rebuildColumns();
  }

  /**
   * Site ids drawn by the tiled curtain layer: the active backbone cascade, plus the focused site until
   * its terrain-sliced wedge is available (the wedge then replaces its tiled curtain).
   */
  _curtainSiteIds() {
    const ids = new Set(this.backboneSiteIds);
    if (this.focusedSiteId) {
      if (this._wedgeQuality) ids.delete(this.focusedSiteId);
      else ids.add(this.focusedSiteId);
    }
    return [...ids];
  }

  /** Intake / powerhouse coordinates and gross head of a candidate, from loaded tiles or GeoJSON. */
  _focusSiteGeometry(id) {
    if (this._focusSite?.site_id === id) return this._focusSite;
    let site = null;
    if (this.tilesMode === 'martin' && !this.fallbackMode) {
      let feats = [];
      try {
        feats = this.map.querySourceFeatures('candidate_sites', {
          sourceLayer: 'candidate_sites',
          filter: ['==', ['get', 'site_id'], id],
        });
      } catch {
        feats = [];
      }
      const p = feats[0]?.properties;
      if (p) {
        const intake = [Number(p.intake_lon), Number(p.intake_lat)];
        const powerhouse = [Number(p.powerhouse_lon), Number(p.powerhouse_lat)];
        if ([...intake, ...powerhouse].every(Number.isFinite)) site = { intake, powerhouse, props: p };
      }
    } else {
      const f = this._fallbackSites?.features?.find((x) => x.properties?.site_id === id);
      const coords = f?.geometry?.type === 'LineString' ? f.geometry.coordinates : null;
      if (coords?.length >= 2) site = { intake: coords[0], powerhouse: coords[coords.length - 1], props: f.properties };
    }
    if (!site) return null;
    const gross = Number(site.props.gross_head_m) || Number(site.props.net_head_m) || 0;
    this._focusSite = { site_id: id, intake: site.intake, powerhouse: site.powerhouse, gross, props: pick(site.props, SITE_PROP_KEYS) };
    return this._focusSite;
  }

  /**
   * River-following corridor polyline for the focused site. Tiles clip lines at their edges, so the
   * most detailed loaded piece whose ends match the intake and powerhouse is used; otherwise the
   * straight intake -> powerhouse chord.
   */
  _focusPath(site) {
    const chord = [site.intake, site.powerhouse];
    let lines = [];
    if (this.tilesMode === 'martin' && !this.fallbackMode) {
      try {
        lines = this.map
          .querySourceFeatures('candidate_sites', {
            sourceLayer: 'candidate_sites',
            filter: ['==', ['get', 'site_id'], site.site_id],
          })
          .flatMap((f) =>
            f.geometry?.type === 'LineString' ? [f.geometry.coordinates] : f.geometry?.type === 'MultiLineString' ? f.geometry.coordinates : []
          );
      } catch {
        lines = [];
      }
    } else {
      const f = this._fallbackSites?.features?.find((x) => x.properties?.site_id === site.site_id);
      if (f?.geometry?.type === 'LineString') lines = [f.geometry.coordinates];
    }
    const tol = Math.max(60, 0.05 * distanceMeters(site.intake, site.powerhouse));
    let best = null;
    for (const c of lines) {
      if (!c || c.length < 2) continue;
      const err = distanceMeters(c[0], site.intake) + distanceMeters(c[c.length - 1], site.powerhouse);
      if (err <= tol && (!best || c.length > best.length)) best = c;
    }
    return best || chord;
  }

  /**
   * Rebuild the focused head-drop wedge. With terrain samples the top is a level headwater line at
   * powerhouse ground + gross head (slices over a ridge collapse to zero: the conveyance tunnels);
   * without them the slices rise linearly from the intake to the full gross head at the powerhouse.
   */
  _rebuildFocusWedge() {
    const map = this.map;
    const src = map?.getSource('focused-head-wedge');
    if (!src || !this.ready) return;
    const site = this.focusedSiteId && this.showCurtains ? this._focusSiteGeometry(this.focusedSiteId) : null;
    const prevQuality = this._wedgeQuality;
    if (!site || !(site.gross > 0)) {
      if (prevQuality !== null) src.setData(EMPTY_FC);
      this._wedgeQuality = null;
      if (prevQuality !== null) this._applyFocusFilters();
      return;
    }
    const terrainOn = Boolean(map.getTerrain?.());
    const vScale = terrainOn ? TERRAIN_EXAGGERATION : 1;
    const path = this._focusPath(site);
    const straight = resampleRibbon(path, 1);
    if (!straight) return;
    // Few, long slices keep the headwater top edge continuous; a thin ribbon reads as a sheet, not a slab.
    const n = Math.max(10, Math.min(32, Math.round(straight.lengthM / 100)));
    const ribbon = resampleRibbon(path, n);
    const half = Math.max(6, Math.min(18, ribbon.lengthM * 0.005));
    const groundPh = terrainOn ? this._elevationAt({ lng: site.powerhouse[0], lat: site.powerhouse[1] }) : null;
    const top = groundPh !== null ? groundPh + site.gross : null;
    let sampled = top !== null;
    const features = [];
    const pts = ribbon.points;
    const left = (p) => [p.lon + p.nx * half, p.lat + p.ny * half];
    const right = (p) => [p.lon - p.nx * half, p.lat - p.ny * half];
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const tm = (i + 0.5) / n;
      let h = site.gross * tm;
      if (top !== null) {
        const g = this._elevationAt({ lng: (a.lon + b.lon) / 2, lat: (a.lat + b.lat) / 2 });
        if (g === null) sampled = false;
        else h = Math.max(0, top - g);
      }
      // Near-zero slices would lie flat on the ground as slivers; leave a clean gap (tunnel) instead.
      if (h < Math.max(6, site.gross * 0.1)) continue;
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [[left(a), left(b), right(b), right(a), left(a)]] },
        properties: { ...site.props, h: Math.min(CURTAIN_CAP_M * 2, Math.round(h * vScale)) },
      });
    }
    src.setData({ type: 'FeatureCollection', features });
    this._wedgeQuality = sampled ? 'dem' : 'linear';
    if (prevQuality === null) this._applyFocusFilters();
  }

  _applyFocusFilters() {
    const map = this.map;
    if (!map || !this.ready) return;
    const ids = this._curtainSiteIds();
    const idFilter = ids.length ? ['in', ['get', 'site_id'], ['literal', ids]] : NONE_FILTER;
    const base = this.tilesMode === 'martin' ? buildKazakhstanFilterExpression(this.activeFilters) : null;
    if (map.getLayer('candidate-head-curtains')) {
      map.setFilter('candidate-head-curtains', base ? ['all', base, idFilter] : idFilter);
    }
    if (map.getLayer('candidate-sites-focus')) {
      map.setFilter('candidate-sites-focus', this.focusedSiteId ? ['==', ['get', 'site_id'], this.focusedSiteId] : NONE_FILTER);
    }
    if (map.getLayer('powerhouse-columns-3d')) {
      const ramp = headRamp('net_head_m');
      map.setPaintProperty(
        'powerhouse-columns-3d',
        'fill-extrusion-color',
        this.focusedSiteId ? ['case', ['==', ['get', 'site_id'], this.focusedSiteId], '#e0623f', ramp] : ramp
      );
    }
    this._syncLayerVisibility();
  }

  // ---- Visibility, basemap, terrain, view mode -------------------------------

  getLayerVisibility() {
    return {
      showTerrain: this.showTerrain,
      showRivers: this.showRivers,
      showCascades: this.showCascades,
      showCurtains: this.showCurtains,
      showExisting: this.showExisting,
      showExcluded: this.showExcluded,
      showSwotReaches: this.showSwotReaches,
      showBlindZones: this.showBlindZones,
    };
  }

  setLayerVisibility(next = {}) {
    const known = this.getLayerVisibility();
    const prevCurtains = this.showCurtains;
    for (const [key, val] of Object.entries(next)) {
      if (val !== undefined && key in known) this[key] = Boolean(val);
    }
    if (!this.map || !this.ready) return;
    this._syncLayerVisibility();
    const bm = BASEMAP_PAINT[this.basemap];
    if (this.map.getLayer('river-segments-line')) {
      this.map.setPaintProperty('river-segments-line', 'line-color', riverColorExpression(this.showExcluded, bm.riverColor));
    }
    this._applyTerrain();
    if (prevCurtains !== this.showCurtains) {
      this._columnsKey = '';
      this._rebuildColumns();
      this._rebuildFocusWedge();
    }
  }

  _syncLayerVisibility() {
    const map = this.map;
    if (!map || !this.ready) return;
    const curtainsOn = this.showCurtains && this._curtainSiteIds().length > 0;
    const layerFlags = [
      ['river-segments-casing', this.showRivers],
      ['river-segments-line', this.showRivers],
      ['candidate-sites-casing', this.showCascades],
      ['candidate-sites-line', this.showCascades],
      ['candidate-sites-focus', this.showCascades && Boolean(this.focusedSiteId)],
      ['candidate-head-curtains', curtainsOn],
      ['focused-head-wedge', this.showCurtains && Boolean(this.focusedSiteId)],
      ['powerhouse-columns-3d', this.showCurtains],
      ['existing-plants-halo', this.showExisting],
      ['existing-plants-circle', this.showExisting],
      ['existing-plants-core', this.showExisting],
      ['swot-reaches-line', this.showSwotReaches],
      ['swot-blind-zones-fill', this.showBlindZones],
      ['swot-blind-zones-outline', this.showBlindZones],
    ];
    for (const [layerId, visible] of layerFlags) {
      if (!map.getLayer(layerId)) continue;
      const value = visible ? 'visible' : 'none';
      if (map.getLayoutProperty(layerId, 'visibility') !== value) map.setLayoutProperty(layerId, 'visibility', value);
    }
  }

  _applyTerrain() {
    const map = this.map;
    if (!map || !this.ready || typeof map.setTerrain !== 'function') return;
    const want = this.viewMode === '3d' && this.showTerrain;
    const has = Boolean(map.getTerrain?.());
    if (want === has) return;
    try {
      map.setTerrain(want ? { source: 'terrain-dem', exaggeration: TERRAIN_EXAGGERATION } : null);
    } catch {
      // Terrain is an enhancement; the flat map stays fully functional without it.
    }
    const vScale = map.getTerrain?.() ? TERRAIN_EXAGGERATION : 1;
    if (map.getLayer('candidate-head-curtains')) {
      map.setPaintProperty('candidate-head-curtains', 'fill-extrusion-height', curtainHeight(vScale));
    }
    if (this.focusedSiteId) this._rebuildFocusWedge();
  }

  _applyBasemapPaint() {
    const map = this.map;
    if (!map || !this.ready) return;
    const bm = BASEMAP_PAINT[this.basemap];
    const setVis = (id, on) => {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    };
    for (const name of BASEMAPS) setVis(`basemap-${name}`, BASEMAP_PAINT[name].raster === bm.raster);
    // undefined (not null) forces a sync even when the new basemap shows no labels at all.
    this._labelsShown = undefined;
    this._syncLabelVisibility();
    setVis('hillshade-primary', bm.hillshade > 0);
    setVis('hillshade-fill', bm.hillshadeFill > 0);
    if (map.getLayer('hillshade-primary')) {
      map.setPaintProperty('hillshade-primary', 'hillshade-exaggeration', hillshadeStrength(bm.hillshade));
    }
    if (map.getLayer('hillshade-fill')) {
      map.setPaintProperty('hillshade-fill', 'hillshade-exaggeration', hillshadeStrength(bm.hillshadeFill));
    }
    if (map.getLayer('river-segments-casing')) {
      map.setPaintProperty('river-segments-casing', 'line-color', bm.riverCasing.color);
      map.setPaintProperty('river-segments-casing', 'line-opacity', bm.riverCasing.opacity);
      map.setPaintProperty('river-segments-casing', 'line-width', riverWidth(bm.riverWidthScale, RIVER_CASING_WIDTH));
      map.setLayerZoomRange('river-segments-casing', bm.riverCasing.minzoom, 24);
    }
    if (map.getLayer('river-segments-line')) {
      map.setPaintProperty('river-segments-line', 'line-color', riverColorExpression(this.showExcluded, bm.riverColor));
      map.setPaintProperty('river-segments-line', 'line-opacity', bm.riverOpacity);
      map.setPaintProperty('river-segments-line', 'line-width', riverWidth(bm.riverWidthScale));
    }
    if (map.getLayer('candidate-sites-casing')) {
      map.setPaintProperty('candidate-sites-casing', 'line-color', bm.corridorCasing.color);
      map.setPaintProperty('candidate-sites-casing', 'line-opacity', bm.corridorCasing.opacity);
    }
    if (map.getLayer('existing-plants-halo')) {
      map.setPaintProperty('existing-plants-halo', 'circle-stroke-color', bm.plantHalo);
    }
  }

  /**
   * Raster label tiles rotate and stretch with the map, so they are shown only while the camera is
   * close to north-up and either nearly flat or at national scale; on pitched regional terrain they
   * would read upside-down, smeared across relief, or as oversized placeholder tiles while loading.
   */
  _syncLabelVisibility() {
    const map = this.map;
    if (!map || !this.ready) return;
    const bm = BASEMAP_PAINT[this.basemap];
    const pitch = map.getPitch();
    const legible = Math.abs(normBearing(map.getBearing())) <= 50 && (pitch <= 20 || (pitch <= 55 && map.getZoom() < 7.5));
    const shown = legible ? bm.labels : null;
    if (shown === this._labelsShown) return;
    this._labelsShown = shown;
    for (const id of ['basemap-labels', 'basemap-labels-imagery']) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', shown === id ? 'visible' : 'none');
    }
  }

  setBasemap(name) {
    if (!BASEMAPS.includes(name)) return;
    this.basemap = name;
    this._applyBasemapPaint();
  }

  getBasemap() {
    return this.basemap;
  }

  setViewMode(mode) {
    if (mode !== '2d' && mode !== '3d') return;
    this.viewMode = mode;
    const map = this.map;
    if (!map) return;
    const duration = prefersReducedMotion() ? 0 : 600;
    const token = ++this._viewModeToken;
    if (mode === '2d') {
      this._applyTerrain();
      map.easeTo({ pitch: 0, bearing: 0, duration });
      const lockPitch = () => {
        if (this._viewModeToken === token && this.viewMode === '2d') map.setMaxPitch(0);
      };
      if (duration === 0) lockPitch();
      else map.once('moveend', lockPitch);
    } else {
      map.setMaxPitch(75);
      this._applyTerrain();
      map.easeTo({ pitch: 52, duration });
    }
  }

  getViewMode() {
    return this.viewMode;
  }

  setFocusedSite(siteId) {
    const id = siteId || null;
    if (id !== this.focusedSiteId) {
      this._focusSite = null;
      this._wedgeQuality = null;
      this.map?.getSource('focused-head-wedge')?.setData(EMPTY_FC);
    }
    this.focusedSiteId = id;
    this._applyFocusFilters();
    if (id) this._rebuildFocusWedge();
  }

  setActiveBackbone(profileData) {
    this.pendingBackbone = profileData;
    this.backboneSiteIds = (profileData?.cascade_steps || []).map((s) => s.site_id).filter(Boolean);
    if (!this.map || !this.ready) return;
    this._applyFocusFilters();
    if (!profileData?.segments?.length) {
      this.map.getSource('active_backbone')?.setData(EMPTY_FC);
      return;
    }
    const coords = profileData.segments.map((s) => [s.mid_lon, s.mid_lat]);
    this.map.getSource('active_backbone')?.setData({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: coords },
          properties: { backbone_id: profileData.backbone_id },
        },
      ],
    });
  }

  setHoverCursor(lon, lat) {
    if (!this.map || !this.ready) return;
    const src = this.map.getSource('hover_cursor');
    if (!src) return;
    if (lon === null || lat === null) {
      src.setData(EMPTY_FC);
      return;
    }
    src.setData({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: {} }],
    });
  }

  /** Screen-space insets (px) covered by overlays such as the Site Passport or the profile drawer. */
  setPadding(padding) {
    this.padding = { ...this.padding, ...padding };
  }

  /**
   * Camera flight. With alongLine = [[intakeLon, intakeLat], [powerhouseLon, powerhouseLat]] the bearing is
   * derived from the diversion so the corridor runs up the screen, slightly off-axis, with the intake (uphill)
   * end farther from the camera. In 2D mode pitch and bearing stay flat / north-up.
   */
  flyTo({ lon, lat, zoom, pitch, bearing, alongLine } = {}) {
    const map = this.map;
    if (!map) return;
    const line = Array.isArray(alongLine) && alongLine.length >= 2 ? alongLine.map((p) => [Number(p[0]), Number(p[1])]) : null;
    const lineOk = line && line.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    let cLon = Number(lon);
    let cLat = Number(lat);
    if ((!Number.isFinite(cLon) || !Number.isFinite(cLat)) && lineOk) {
      cLon = (line[0][0] + line[1][0]) / 2;
      cLat = (line[0][1] + line[1][1]) / 2;
    }
    if (!Number.isFinite(cLon) || !Number.isFinite(cLat)) return;

    let targetZoom = Number.isFinite(Number(zoom)) ? Number(zoom) : 10.5;
    let targetPitch = Number.isFinite(Number(pitch)) ? Number(pitch) : 56;
    let targetBearing = Number.isFinite(Number(bearing)) ? Number(bearing) : -20;

    if (lineOk) {
      const diversion = bearingBetween(line[0], line[1]);
      // Look back up the diversion (powerhouse -> intake) slightly off-axis. Diversions follow their
      // valley, so a small offset keeps the line of sight along the gorge instead of into its walls.
      const current = map.getBearing();
      const options = [normBearing(diversion + 180 - 25), normBearing(diversion + 180 + 25)];
      const delta = (b) => Math.abs(normBearing(b - current));
      targetBearing = delta(options[0]) <= delta(options[1]) ? options[0] : options[1];
      targetPitch = Number.isFinite(Number(pitch)) ? Math.min(62, Math.max(55, Number(pitch))) : 58;
      if (!Number.isFinite(Number(zoom))) {
        const lengthM = Math.max(300, distanceMeters(line[0], line[1]));
        const pad = this.padding;
        const usableW = Math.max(240, this.container.clientWidth - (pad.left || 0) - (pad.right || 0));
        const z = Math.log2((0.4 * usableW * EARTH_CIRCUMFERENCE_M * Math.cos(cLat * DEG)) / (512 * lengthM));
        targetZoom = Math.min(13.3, Math.max(8, z));
      }
    }

    if (this.viewMode === '2d') {
      targetPitch = 0;
      targetBearing = 0;
    }

    map.flyTo({
      center: [cLon, cLat],
      zoom: targetZoom,
      pitch: Math.min(75, Math.max(0, targetPitch)),
      bearing: targetBearing,
      padding: { ...this.padding },
      duration: prefersReducedMotion() ? 0 : 1100,
      essential: false,
    });
  }

  /**
   * MapLibre 4.7.1 freezes the camera-centre elevation at the start of every programmatic flyTo/easeTo
   * and only unfreezes it after a user drag. A flight into mountains whose DEM tiles were not loaded at
   * take-off therefore keeps aiming kilometres below the target. Releasing the freeze after the camera
   * settles lets the render loop re-sample the DEM at the centre, so the target ends up centred.
   */
  _releaseElevationFreeze() {
    const map = this.map;
    if (!map?.getTerrain?.() || map.isMoving() || map._elevationFreeze !== true) return;
    map._elevationFreeze = false;
    map.triggerRepaint();
  }

  setPitch(pitch) {
    if (!this.map) return;
    this.map.easeTo({ pitch, duration: prefersReducedMotion() ? 0 : 450 });
  }

  zoomBy(delta) {
    if (!this.map) return;
    this.map.easeTo({ zoom: this.map.getZoom() + delta, duration: prefersReducedMotion() ? 0 : 300 });
  }

  resize() {
    this.map?.resize();
  }

  // ---- SVG fallback (no MapLibre / no WebGL) ---------------------------------

  _initSvgFallback() {
    this.fallbackMode = true;
    this.container.innerHTML = '<svg class="map-fallback-svg" id="map-fallback-svg" viewBox="0 0 800 420"></svg>';
    // Filters applied before init found no SVG yet; draw the current selection now.
    this.refreshGeojsonFallback(this.activeFilters).catch((err) => console.warn('Hydro map layers unavailable:', err));
  }

  _renderSvgFallback(rivers, sites, plants, swotReaches = null, blindZones = null) {
    const svg = document.getElementById('map-fallback-svg');
    if (!svg) return;
    const projX = (lon) => ((lon - 46) / (88 - 46)) * 760 + 20;
    const projY = (lat) => (1 - (lat - 40) / (56 - 40)) * 380 + 20;
    const parts = [
      `<defs><pattern id="svg-blind-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="8" stroke="${C.violet}" stroke-width="1.4" stroke-opacity="0.55" /></pattern></defs>`,
    ];
    for (const f of this.showBlindZones ? blindZones?.features || [] : []) {
      const ring = f.geometry?.coordinates?.[0] || [];
      const pts = ring.map(([x, y]) => `${projX(x).toFixed(1)},${projY(y).toFixed(1)}`).join(' ');
      if (pts) parts.push(`<polygon points="${pts}" fill="url(#svg-blind-hatch)" stroke="${C.violet}" stroke-width="1" stroke-dasharray="3 2" />`);
    }
    for (const f of this.showRivers ? rivers.features || [] : []) {
      const pts = (f.geometry.coordinates || []).map(([x, y]) => `${projX(x).toFixed(1)},${projY(y).toFixed(1)}`).join(' ');
      if (pts) parts.push(`<polyline points="${pts}" fill="none" stroke="${C.hydro}" stroke-width="1.2" opacity="0.6" />`);
    }
    for (const f of this.showSwotReaches ? swotReaches?.features || [] : []) {
      const pts = (f.geometry.coordinates || []).map(([x, y]) => `${projX(x).toFixed(1)},${projY(y).toFixed(1)}`).join(' ');
      if (pts) parts.push(`<polyline points="${pts}" fill="none" stroke="${C.violet}" stroke-width="2.6" opacity="0.9" />`);
    }
    for (const f of this.showCascades ? sites.features || [] : []) {
      const coords = f.geometry.coordinates || [];
      if (coords.length >= 2) {
        const [x1, y1] = coords[0];
        const [x2, y2] = coords[coords.length - 1];
        parts.push(
          `<line x1="${projX(x1).toFixed(1)}" y1="${projY(y1).toFixed(1)}" x2="${projX(x2).toFixed(1)}" y2="${projY(y2).toFixed(1)}" stroke="${C.copper}" stroke-width="2.5" data-site-id="${f.properties.site_id}" />`
        );
      }
    }
    for (const f of this.showExisting ? plants.features || [] : []) {
      const [x, y] = f.geometry.coordinates || [];
      const cx = projX(x);
      const cy = projY(y);
      parts.push(
        `<path d="M${cx.toFixed(1)} ${(cy - 4.5).toFixed(1)}L${(cx + 4.5).toFixed(1)} ${cy.toFixed(1)}L${cx.toFixed(1)} ${(cy + 4.5).toFixed(1)}L${(cx - 4.5).toFixed(1)} ${cy.toFixed(1)}Z" fill="${C.ink}" stroke="${C.paper}" stroke-width="1.2" data-feature-id="${f.properties.feature_id}" />`
      );
    }
    svg.innerHTML = parts.join('');
  }
}
