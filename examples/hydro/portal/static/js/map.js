/**
 * Upper 3D MapLibre GL terrain canvas with Martin MVT vector tiles,
 * discharge-scaled rivers, 3D vertical head curtains, and offline fallback.
 */

import { getGeojsonLayer } from './api.js';

const KZ_CENTER = [74.5, 46.8];

function buildKazakhstanFilterExpression(filters) {
  const expr = ['all', ['==', ['get', 'profile'], filters.profile || 'max_sustainable_energy']];
  if (filters.basin) {
    expr.push(['==', ['get', 'basin_code'], filters.basin]);
  }
  if (filters.min_power_mw !== null && filters.min_power_mw !== '' && filters.min_power_mw !== undefined) {
    expr.push(['>=', ['get', 'power_mw'], Number(filters.min_power_mw)]);
  }
  if (filters.min_head_m !== null && filters.min_head_m !== '' && filters.min_head_m !== undefined) {
    expr.push(['>=', ['get', 'net_head_m'], Number(filters.min_head_m)]);
  }
  if (filters.max_head_m !== null && filters.max_head_m !== '' && filters.max_head_m !== undefined) {
    expr.push(['<=', ['get', 'net_head_m'], Number(filters.max_head_m)]);
  }
  if (filters.max_lcoe !== null && filters.max_lcoe !== '' && filters.max_lcoe !== undefined) {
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

export class HydroMap {
  constructor({ containerId, tilesMode, onSelectSite, onSelectPlant }) {
    this.container = document.getElementById(containerId);
    this.tilesMode = tilesMode;
    this.onSelectSite = onSelectSite;
    this.onSelectPlant = onSelectPlant;
    this.map = null;
    this.fallbackMode = false;
    this.activeFilters = { profile: 'max_sustainable_energy' };
    this.showExisting = true;
    this.showCurtains = true;
    this.showSwotReaches = true;
    this.showBlindZones = true;
  }

  _buildBlindZoneHatchImage() {
    const size = 16;
    const data = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        const diag = (x + y) % 8;
        if (diag === 0 || diag === 1) {
          // Orbital-violet technical diagonal hatching (#6b3fa0)
          data[idx] = 107;
          data[idx + 1] = 63;
          data[idx + 2] = 160;
          data[idx + 3] = 135;
        } else {
          data[idx] = 107;
          data[idx + 1] = 63;
          data[idx + 2] = 160;
          data[idx + 3] = 18;
        }
      }
    }
    return { width: size, height: size, data };
  }

  async init() {
    if (!window.maplibregl) {
      this._initSvgFallback();
      return;
    }

    const origin = window.location.origin;
    const useMartin = this.tilesMode === 'martin';

    const sources = {
      hover_cursor: {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      },
      active_backbone: {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      },
    };

    if (useMartin) {
      sources.river_segments = {
        type: 'vector',
        tiles: [`${origin}/api/tiles/river_segments/{z}/{x}/{y}`],
        minzoom: 0,
        maxzoom: 14,
      };
      sources.candidate_sites = {
        type: 'vector',
        tiles: [`${origin}/api/tiles/candidate_sites/{z}/{x}/{y}`],
        minzoom: 0,
        maxzoom: 14,
      };
      sources.candidate_site_curtains = {
        type: 'vector',
        tiles: [`${origin}/api/tiles/candidate_site_curtains/{z}/{x}/{y}`],
        minzoom: 0,
        maxzoom: 14,
      };
      sources.existing_plants = {
        type: 'vector',
        tiles: [`${origin}/api/tiles/existing_plants/{z}/{x}/{y}`],
        minzoom: 0,
        maxzoom: 14,
      };
      sources.swot_reaches = {
        type: 'vector',
        tiles: [`${origin}/api/tiles/swot_reaches/{z}/{x}/{y}`],
        minzoom: 0,
        maxzoom: 14,
      };
      sources.swot_blind_zones = {
        type: 'vector',
        tiles: [`${origin}/api/tiles/swot_blind_zones/{z}/{x}/{y}`],
        minzoom: 0,
        maxzoom: 14,
      };
    } else {
      sources.river_segments = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
      sources.candidate_sites = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
      sources.candidate_site_curtains = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
      sources.existing_plants = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
      sources.swot_reaches = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
      sources.swot_blind_zones = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
    }

    const layerRef = (name) => (useMartin ? { 'source-layer': name } : {});

    const style = {
      version: 8,
      name: 'OpenEgiz Vertical Water',
      sources,
      layers: [
        {
          id: 'background-steppe',
          type: 'background',
          paint: { 'background-color': '#ece8df' },
        },
        {
          id: 'swot-blind-zones-outline',
          type: 'line',
          source: 'swot_blind_zones',
          ...layerRef('swot_blind_zones'),
          paint: {
            'line-color': '#6b3fa0',
            'line-width': 1.3,
            'line-dasharray': [4, 3],
            'line-opacity': 0.78,
          },
        },
        {
          id: 'river-segments-line',
          type: 'line',
          source: 'river_segments',
          ...layerRef('river_segments'),
          paint: {
            'line-color': [
              'case',
              ['==', ['get', 'is_excluded'], true],
              '#9a6b2f',
              '#184e77',
            ],
            'line-opacity': 0.8,
            'line-width': [
              'interpolate',
              ['linear'],
              ['coalesce', ['get', 'q_avg_m3s'], 1],
              0.5, 0.7,
              5, 1.3,
              25, 2.2,
              100, 3.6,
              400, 5.2,
            ],
          },
        },
        {
          id: 'swot-reaches-line',
          type: 'line',
          source: 'swot_reaches',
          ...layerRef('swot_reaches'),
          paint: {
            'line-color': '#6b3fa0',
            'line-width': 3.4,
            'line-opacity': 0.9,
          },
        },
        {
          id: 'active-backbone-glow',
          type: 'line',
          source: 'active_backbone',
          paint: {
            'line-color': '#184e77',
            'line-width': 4.5,
            'line-opacity': 0.95,
          },
        },
        {
          id: 'candidate-sites-line',
          type: 'line',
          source: 'candidate_sites',
          ...layerRef('candidate_sites'),
          paint: {
            'line-color': '#c84b31',
            'line-width': 2.6,
            'line-opacity': 0.92,
          },
        },
        {
          id: 'candidate-head-curtains',
          type: 'fill-extrusion',
          source: 'candidate_site_curtains',
          ...layerRef('candidate_site_curtains'),
          paint: {
            'fill-extrusion-color': [
              'interpolate',
              ['linear'],
              ['coalesce', ['get', 'net_head_m'], 20],
              15, '#2a6f97',
              80, '#d97736',
              220, '#c84b31',
              450, '#8f2414',
            ],
            'fill-extrusion-height': ['*', ['coalesce', ['get', 'gross_head_m'], 20], 18],
            'fill-extrusion-base': 0,
            'fill-extrusion-opacity': 0.85,
          },
        },
        {
          id: 'existing-plants-circle',
          type: 'circle',
          source: 'existing_plants',
          ...layerRef('existing_plants'),
          paint: {
            'circle-radius': [
              'interpolate',
              ['linear'],
              ['coalesce', ['get', 'design_capacity_mw'], 5],
              1, 4.5,
              50, 6.5,
              300, 9.5,
            ],
            'circle-color': '#172026',
            'circle-stroke-color': '#fafbfd',
            'circle-stroke-width': 1.5,
          },
        },
        {
          id: 'hover-cursor-point',
          type: 'circle',
          source: 'hover_cursor',
          paint: {
            'circle-radius': 6.5,
            'circle-color': '#c84b31',
            'circle-stroke-color': '#ffffff',
            'circle-stroke-width': 2,
          },
        },
      ],
    };

    try {
      this.map = new window.maplibregl.Map({
        container: this.container,
        style,
        center: KZ_CENTER,
        zoom: 4.9,
        pitch: 46,
        bearing: -12,
        maxPitch: 75,
        attributionControl: false,
      });
    } catch {
      this._initSvgFallback();
      return;
    }

    this.map.on('error', () => {
      // Suppress transient tile fetch errors cleanly in offline environments.
    });

    await new Promise((resolve) => {
      this.map.once('load', resolve);
    });

    if (!this.map.hasImage('swot-blind-hatch')) {
      this.map.addImage('swot-blind-hatch', this._buildBlindZoneHatchImage());
    }
    if (!this.map.getLayer('swot-blind-zones-fill')) {
      this.map.addLayer(
        {
          id: 'swot-blind-zones-fill',
          type: 'fill',
          source: 'swot_blind_zones',
          ...layerRef('swot_blind_zones'),
          paint: {
            'fill-pattern': 'swot-blind-hatch',
            'fill-opacity': 0.85,
          },
        },
        'swot-blind-zones-outline'
      );
    }

    this._wireInteractions();
    if (!useMartin) {
      await this.refreshGeojsonFallback(this.activeFilters);
    } else {
      this.applyFilters(this.activeFilters);
    }
  }

  _wireInteractions() {
    if (!this.map) return;

    const clickSite = (e) => {
      const feat = e.features?.[0];
      if (feat?.properties?.site_id) {
        this.onSelectSite?.(feat.properties.site_id);
      }
    };
    this.map.on('click', 'candidate-head-curtains', clickSite);
    this.map.on('click', 'candidate-sites-line', clickSite);

    this.map.on('click', 'existing-plants-circle', (e) => {
      const feat = e.features?.[0];
      if (feat?.properties?.feature_id) {
        this.onSelectPlant?.(feat.properties.feature_id);
      }
    });

    for (const layer of ['candidate-head-curtains', 'candidate-sites-line', 'existing-plants-circle']) {
      this.map.on('mouseenter', layer, () => {
        this.map.getCanvas().style.cursor = 'pointer';
      });
      this.map.on('mouseleave', layer, () => {
        this.map.getCanvas().style.cursor = '';
      });
    }
  }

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
    if (!this.map) return;
    this.map.getSource('river_segments')?.setData(rivers);
    this.map.getSource('candidate_sites')?.setData(sites);
    this.map.getSource('candidate_site_curtains')?.setData(curtains);
    this.map.getSource('existing_plants')?.setData(plants);
    this.map.getSource('swot_reaches')?.setData(swotReaches);
    this.map.getSource('swot_blind_zones')?.setData(blindZones);
  }

  applyFilters(filters) {
    this.activeFilters = { ...filters };
    if (this.tilesMode !== 'martin') {
      this.refreshGeojsonFallback(filters);
      return;
    }
    if (!this.map) return;
    const expr = buildKazakhstanFilterExpression(filters);
    this.map.setFilter('candidate-sites-line', expr);
    this.map.setFilter('candidate-head-curtains', expr);
    if (filters.basin) {
      this.map.setFilter('existing-plants-circle', ['==', ['get', 'basin_code'], filters.basin]);
    } else {
      this.map.setFilter('existing-plants-circle', null);
    }
  }

  setLayerVisibility({ showExisting, showCurtains, showSwotReaches, showBlindZones }) {
    if (showExisting !== undefined) this.showExisting = showExisting;
    if (showCurtains !== undefined) this.showCurtains = showCurtains;
    if (showSwotReaches !== undefined) this.showSwotReaches = showSwotReaches;
    if (showBlindZones !== undefined) this.showBlindZones = showBlindZones;
    if (!this.map) return;
    this.map.setLayoutProperty(
      'existing-plants-circle',
      'visibility',
      this.showExisting ? 'visible' : 'none'
    );
    this.map.setLayoutProperty(
      'candidate-head-curtains',
      'visibility',
      this.showCurtains ? 'visible' : 'none'
    );
    if (this.map.getLayer('swot-reaches-line')) {
      this.map.setLayoutProperty(
        'swot-reaches-line',
        'visibility',
        this.showSwotReaches ? 'visible' : 'none'
      );
    }
    for (const bzLayer of ['swot-blind-zones-fill', 'swot-blind-zones-outline']) {
      if (this.map.getLayer(bzLayer)) {
        this.map.setLayoutProperty(
          bzLayer,
          'visibility',
          this.showBlindZones ? 'visible' : 'none'
        );
      }
    }
  }

  setActiveBackbone(profileData) {
    if (!this.map || !profileData?.segments?.length) return;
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
    if (!this.map) return;
    const src = this.map.getSource('hover_cursor');
    if (!src) return;
    if (lon === null || lat === null) {
      src.setData({ type: 'FeatureCollection', features: [] });
      return;
    }
    src.setData({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [lon, lat] },
          properties: {},
        },
      ],
    });
  }

  flyTo({ lon, lat, zoom = 10.5, pitch = 56, bearing = -20 }) {
    if (!this.map) return;
    this.map.flyTo({
      center: [lon, lat],
      zoom,
      pitch,
      bearing,
      duration: 900,
    });
  }

  setPitch(pitch) {
    if (!this.map) return;
    this.map.easeTo({ pitch, duration: 450 });
  }

  _initSvgFallback() {
    this.fallbackMode = true;
    this.container.innerHTML = '<svg class="map-fallback-svg" id="map-fallback-svg" viewBox="0 0 800 420"></svg>';
  }

  _renderSvgFallback(rivers, sites, plants, swotReaches = null, blindZones = null) {
    const svg = document.getElementById('map-fallback-svg');
    if (!svg) return;
    const projX = (lon) => ((lon - 46) / (88 - 46)) * 760 + 20;
    const projY = (lat) => (1 - (lat - 40) / (56 - 40)) * 380 + 20;
    const parts = [
      '<defs><pattern id="svg-blind-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="8" stroke="#6b3fa0" stroke-width="1.4" stroke-opacity="0.55" /></pattern></defs>',
    ];
    for (const f of blindZones?.features || []) {
      const ring = f.geometry?.coordinates?.[0] || [];
      const pts = ring.map(([x, y]) => `${projX(x).toFixed(1)},${projY(y).toFixed(1)}`).join(' ');
      if (pts) parts.push(`<polygon points="${pts}" fill="url(#svg-blind-hatch)" stroke="#6b3fa0" stroke-width="1" stroke-dasharray="3 2" />`);
    }
    for (const f of rivers.features || []) {
      const pts = (f.geometry.coordinates || []).map(([x, y]) => `${projX(x).toFixed(1)},${projY(y).toFixed(1)}`).join(' ');
      if (pts) parts.push(`<polyline points="${pts}" fill="none" stroke="#184e77" stroke-width="1.2" opacity="0.6" />`);
    }
    for (const f of swotReaches?.features || []) {
      const pts = (f.geometry.coordinates || []).map(([x, y]) => `${projX(x).toFixed(1)},${projY(y).toFixed(1)}`).join(' ');
      if (pts) parts.push(`<polyline points="${pts}" fill="none" stroke="#6b3fa0" stroke-width="2.6" opacity="0.9" />`);
    }
    for (const f of sites.features || []) {
      const coords = f.geometry.coordinates || [];
      if (coords.length >= 2) {
        const [x1, y1] = coords[0];
        const [x2, y2] = coords[coords.length - 1];
        parts.push(
          `<line x1="${projX(x1).toFixed(1)}" y1="${projY(y1).toFixed(1)}" x2="${projX(x2).toFixed(1)}" y2="${projY(y2).toFixed(1)}" stroke="#c84b31" stroke-width="2.5" data-site-id="${f.properties.site_id}" />`
        );
      }
    }
    for (const f of plants.features || []) {
      const [x, y] = f.geometry.coordinates || [];
      parts.push(
        `<circle cx="${projX(x).toFixed(1)}" cy="${projY(y).toFixed(1)}" r="4" fill="#172026" stroke="#ffffff" stroke-width="1" data-feature-id="${f.properties.feature_id}" />`
      );
    }
    svg.innerHTML = parts.join('');
  }
}
