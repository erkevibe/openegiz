/**
 * Interactive Logarithmic Head vs Discharge (H-Q) Turbine Selection Chart (#89).
 *
 * Displays operating envelopes for Pelton, Turgo, Francis, and Kaplan turbines,
 * plots Kazakhstan's Candidate Sites and Existing Plants as background context,
 * and highlights the active site.
 */

import { t } from './i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const Q_MIN = 0.1;
const Q_MAX = 1000.0;
const H_MIN = 2.0;
const H_MAX = 1000.0;

const FALLBACK_ENVELOPES = [
  {
    turbine_class: 'Pelton',
    color: '#c84b31',
    label_point: [1.0, 360.0],
    polygon: [
      [0.1, 100.0],
      [5.0, 100.0],
      [5.0, 200.0],
      [1000.0, 200.0],
      [1000.0, 1000.0],
      [0.1, 1000.0],
    ],
  },
  {
    turbine_class: 'Turgo',
    color: '#9a6b2f',
    label_point: [1.3, 72.0],
    polygon: [
      [0.1, 50.0],
      [8.0, 50.0],
      [8.0, 200.0],
      [5.0, 200.0],
      [5.0, 100.0],
      [0.1, 100.0],
    ],
  },
  {
    turbine_class: 'Francis',
    color: '#184e77',
    label_point: [45.0, 95.0],
    polygon: [
      [0.1, 30.0],
      [15.0, 30.0],
      [15.0, 50.0],
      [1000.0, 50.0],
      [1000.0, 200.0],
      [8.0, 200.0],
      [8.0, 50.0],
      [0.1, 50.0],
    ],
  },
  {
    turbine_class: 'Kaplan',
    color: '#1f7a6e',
    label_point: [80.0, 11.0],
    polygon: [
      [0.1, 2.0],
      [1000.0, 2.0],
      [1000.0, 50.0],
      [15.0, 50.0],
      [15.0, 30.0],
      [0.1, 30.0],
    ],
  },
];

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export class HydroHqChart {
  constructor(container, { onSelectSite, onSelectPlant } = {}) {
    this.container = container;
    this.onSelectSite = onSelectSite;
    this.onSelectPlant = onSelectPlant;
    this.context = null;
    this.activePoint = null;
  }

  render(hqContext, activePoint) {
    this.context = hqContext || this.context;
    this.activePoint = activePoint || this.activePoint;
    this.container.innerHTML = '';

    const W = 336;
    const H = 228;
    const pad = { top: 14, right: 14, bottom: 34, left: 40 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const logQMin = Math.log10(Q_MIN);
    const logQMax = Math.log10(Q_MAX);
    const logHMin = Math.log10(H_MIN);
    const logHMax = Math.log10(H_MAX);

    const xOf = (q) => {
      const cq = clamp(Number(q || Q_MIN), Q_MIN, Q_MAX);
      return pad.left + ((Math.log10(cq) - logQMin) / (logQMax - logQMin)) * plotW;
    };
    const yOf = (h) => {
      const ch = clamp(Number(h || H_MIN), H_MIN, H_MAX);
      return pad.top + plotH - ((Math.log10(ch) - logHMin) / (logHMax - logHMin)) * plotH;
    };

    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      class: 'hq-svg',
      role: 'img',
      'aria-label': t('hq.title'),
    });

    // Plot background
    svg.appendChild(
      svgEl('rect', {
        x: pad.left,
        y: pad.top,
        width: plotW,
        height: plotH,
        fill: '#fafbfd',
        stroke: '#c7d0d7',
        'stroke-width': 1,
      })
    );

    // 1. Turbine operating envelope polygons
    const envelopes = this.context?.envelopes?.length ? this.context.envelopes : FALLBACK_ENVELOPES;
    for (const env of envelopes) {
      const pts = env.polygon.map(([q, h]) => `${xOf(q).toFixed(1)},${yOf(h).toFixed(1)}`).join(' ');
      svg.appendChild(
        svgEl('polygon', {
          points: pts,
          fill: env.color,
          'fill-opacity': 0.11,
          stroke: env.color,
          'stroke-opacity': 0.55,
          'stroke-width': 1,
        })
      );

      const [lq, lh] = env.label_point;
      const lbl = svgEl('text', {
        x: xOf(lq).toFixed(1),
        y: yOf(lh).toFixed(1),
        fill: env.color,
        'font-size': 10.5,
        'font-weight': 700,
        'font-family': 'IBM Plex Mono, monospace',
        'text-anchor': 'middle',
      });
      lbl.textContent = t(`turbine.${env.turbine_class.toLowerCase()}`);
      svg.appendChild(lbl);
    }

    // 2. Logarithmic grid lines & tick labels
    const qTicks = [0.1, 1, 10, 100, 1000];
    for (const qt of qTicks) {
      const x = xOf(qt);
      svg.appendChild(
        svgEl('line', {
          x1: x,
          y1: pad.top,
          x2: x,
          y2: pad.top + plotH,
          stroke: '#dce2e7',
          'stroke-width': 0.75,
        })
      );
      const tx = svgEl('text', {
        x,
        y: pad.top + plotH + 12,
        fill: '#3d4a55',
        'font-size': 10,
        'font-family': 'IBM Plex Mono, monospace',
        'text-anchor': 'middle',
      });
      tx.textContent = String(qt);
      svg.appendChild(tx);
    }

    const hTicks = [2, 10, 30, 50, 100, 200, 1000];
    for (const ht of hTicks) {
      const y = yOf(ht);
      svg.appendChild(
        svgEl('line', {
          x1: pad.left,
          y1: y,
          x2: pad.left + plotW,
          y2: y,
          stroke: '#dce2e7',
          'stroke-width': 0.75,
        })
      );
      const ty = svgEl('text', {
        x: pad.left - 5,
        y: y + 3,
        fill: '#3d4a55',
        'font-size': 10,
        'font-family': 'IBM Plex Mono, monospace',
        'text-anchor': 'end',
      });
      ty.textContent = String(ht);
      svg.appendChild(ty);
    }

    // Axis titles
    const xTitle = svgEl('text', {
      x: pad.left + plotW * 0.5,
      y: H - 5,
      fill: '#172026',
      'font-size': 10.5,
      'font-weight': 600,
      'text-anchor': 'middle',
    });
    xTitle.textContent = t('hq.axis_discharge');
    svg.appendChild(xTitle);

    const yTitle = svgEl('text', {
      x: 11,
      y: pad.top + plotH * 0.5,
      fill: '#172026',
      'font-size': 10.5,
      'font-weight': 600,
      'text-anchor': 'middle',
      transform: `rotate(-90 11 ${(pad.top + plotH * 0.5).toFixed(1)})`,
    });
    yTitle.textContent = t('hq.axis_head');
    svg.appendChild(yTitle);

    // 3. Background Candidate Sites (Prussian blue dots)
    const sites = this.context?.candidate_sites || [];
    for (const s of sites) {
      const cx = xOf(s.q_turbine_m3s);
      const cy = yOf(s.net_head_m);
      const dot = svgEl('circle', {
        cx: cx.toFixed(1),
        cy: cy.toFixed(1),
        r: 2.3,
        fill: '#184e77',
        'fill-opacity': 0.48,
        class: 'hq-point-hit',
      });
      const tip = svgEl('title');
      tip.textContent = `${s.site_id} · H=${s.net_head_m}m · Q=${s.q_turbine_m3s}m³/s (${s.turbine_class})`;
      dot.appendChild(tip);
      if (this.onSelectSite) {
        dot.addEventListener('click', () => this.onSelectSite(s.site_id));
      }
      svg.appendChild(dot);
    }

    // 4. Background Existing Plants (graphite diamonds)
    const plants = this.context?.existing_plants || [];
    for (const p of plants) {
      const px = xOf(p.q_turbine_m3s);
      const py = yOf(p.net_head_m);
      const r = 3.6;
      const diamond = svgEl('polygon', {
        points: `${px},${py - r} ${px + r},${py} ${px},${py + r} ${px - r},${py}`,
        fill: '#172026',
        stroke: '#ffffff',
        'stroke-width': 0.7,
        'fill-opacity': 0.8,
        class: 'hq-point-hit',
      });
      const tip = svgEl('title');
      tip.textContent = `${p.name || p.feature_id} · H=${p.net_head_m}m · Q≈${p.q_turbine_m3s}m³/s (${p.turbine_class})`;
      diamond.appendChild(tip);
      if (this.onSelectPlant) {
        diamond.addEventListener('click', () => this.onSelectPlant(p.feature_id));
      }
      svg.appendChild(diamond);
    }

    // 5. Active selected site/plant crosshair + copper-vermilion marker
    if (this.activePoint) {
      const ax = xOf(this.activePoint.q_turbine_m3s);
      const ay = yOf(this.activePoint.net_head_m);

      svg.appendChild(
        svgEl('line', {
          x1: pad.left,
          y1: ay,
          x2: ax,
          y2: ay,
          stroke: '#c84b31',
          'stroke-dasharray': '3,2',
          'stroke-width': 1,
        })
      );
      svg.appendChild(
        svgEl('line', {
          x1: ax,
          y1: ay,
          x2: ax,
          y2: pad.top + plotH,
          stroke: '#c84b31',
          'stroke-dasharray': '3,2',
          'stroke-width': 1,
        })
      );
      svg.appendChild(
        svgEl('circle', {
          cx: ax,
          cy: ay,
          r: 7.5,
          fill: 'rgba(200, 75, 49, 0.2)',
          stroke: '#c84b31',
          'stroke-width': 1.2,
        })
      );
      svg.appendChild(
        svgEl('circle', {
          cx: ax,
          cy: ay,
          r: 3.6,
          fill: '#c84b31',
          stroke: '#ffffff',
          'stroke-width': 1.2,
        })
      );
    }

    this.container.appendChild(svg);
  }
}
