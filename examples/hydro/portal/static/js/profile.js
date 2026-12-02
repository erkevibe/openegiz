/**
 * On-demand longitudinal river profile drawer (elevation x km), synchronized with the map.
 */

import { t, tn } from './i18n.js';
import { formatNumber } from './passport.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const AXIS_INK = '#3a4650';
const AXIS_RULE = '#b9b09f';
const GRID_RULE = '#e2dccf';
const GUIDE_RULE = '#ebe6db';
const RIVER_INK = '#0f5c8a';
const NO_GO_INK = '#9a6b2f';
const AXIS_FONT = 'IBM Plex Mono, ui-monospace, monospace';
const LABEL_FONT = 'IBM Plex Sans, system-ui, sans-serif';

/**
 * Round tick values on a 1 / 2 / 5 x 10^n ladder covering [min, max] (d3-style step choice).
 * `minStep` floors the step so labels never need more precision than the axis can show.
 */
export function niceTicks(min, max, target = 5, minStep = 0) {
  const span = Math.max(1e-9, max - min);
  const raw = span / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const err = raw / mag;
  const step = Math.max(minStep, mag * (err >= 7.07 ? 10 : err >= 3.16 ? 5 : err >= 1.41 ? 2 : 1));
  const start = Math.ceil(min / step) * step;
  const ticks = [];
  for (let v = start; v <= max + step * 1e-6; v += step) {
    ticks.push(Number(v.toFixed(6)));
  }
  return { ticks, step };
}

function fmtTick(v, step) {
  const digits = step < 1 ? Math.min(2, Math.ceil(-Math.log10(step))) : 0;
  return formatNumber(v, digits);
}

function el(tag, attrs = {}, textContent = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  if (textContent !== null) node.textContent = textContent;
  return node;
}

export class HydroCadProfile {
  constructor({ onHoverSegment, onLeave, onSelectStep }) {
    this.svg = document.getElementById('cad-svg');
    this.metaEl = document.getElementById('cad-backbone-meta');
    this.readoutEl = document.getElementById('cad-readout');
    this.onHoverSegment = onHoverSegment;
    this.onLeave = onLeave;
    this.onSelectStep = onSelectStep;
    this.data = null;
    this.selectedSiteId = null;

    window.addEventListener('resize', () => {
      if (this.data) this.render();
    });
  }

  setProfile(profileData, selectedSiteId = null) {
    this.data = profileData;
    this.selectedSiteId = selectedSiteId;
    this.render();
  }

  setSelectedSite(siteId) {
    this.selectedSiteId = siteId;
    if (this.data) this.render();
  }

  render() {
    this.svg.innerHTML = '';
    if (!this.data || !this.data.segments || this.data.segments.length === 0) {
      this.metaEl.textContent = '';
      this._setReadout(t('cad.empty'), true);
      return;
    }

    const d = this.data;
    const stepCount = (d.cascade_steps || []).length;
    this.metaEl.textContent = `${t('cad.backbone_meta', {
      id: d.backbone_id,
      length: d.total_length_km.toFixed(1),
      elev_max: formatNumber(Math.round(d.max_elevation_m), 0),
      elev_min: formatNumber(Math.round(d.min_elevation_m), 0),
    })} · ${tn('cad.steps', stepCount)}`;
    this._setReadout(t('cad.hover_hint'), true);

    const rect = this.svg.getBoundingClientRect();
    const width = Math.max(480, Math.round(rect.width || 960));
    const height = Math.max(150, Math.round(rect.height || 200));
    this.svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

    const pad = { top: 14, right: 20, bottom: 34, left: 64 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;
    const baseY = height - pad.bottom;

    const maxKm = Math.max(1, d.total_length_km);
    const yScale = niceTicks(d.min_elevation_m, d.max_elevation_m, 4, 1);
    const elevMin = Math.floor(d.min_elevation_m / yScale.step) * yScale.step;
    const elevMax = Math.max(elevMin + yScale.step, Math.ceil(d.max_elevation_m / yScale.step) * yScale.step);
    const yTickValues = niceTicks(elevMin, elevMax, 4, 1).ticks;
    // Kilometre labels stay integers or halves.
    const xScale = niceTicks(0, maxKm, Math.max(3, Math.round(plotW / 140)), 0.5);

    const xOf = (km) => pad.left + (km / maxKm) * plotW;
    const yOf = (elev) => pad.top + (1 - (elev - elevMin) / (elevMax - elevMin)) * plotH;

    // Definitions: no-go hatching + vertical shading under the longitudinal curve
    const defs = el('defs');
    const pattern = el('pattern', {
      id: 'profile-excl-hatch',
      width: 6,
      height: 6,
      patternUnits: 'userSpaceOnUse',
      patternTransform: 'rotate(45)',
    });
    pattern.appendChild(
      el('line', { x1: 0, y1: 0, x2: 0, y2: 6, stroke: NO_GO_INK, 'stroke-width': 1.25, 'stroke-opacity': 0.5 })
    );
    defs.appendChild(pattern);
    const shade = el('linearGradient', { id: 'profile-terrain-shade', x1: 0, y1: 0, x2: 0, y2: 1 });
    shade.appendChild(el('stop', { offset: '0%', 'stop-color': '#c9bfab', 'stop-opacity': 0.9 }));
    shade.appendChild(el('stop', { offset: '55%', 'stop-color': '#ddd6c8', 'stop-opacity': 0.7 }));
    shade.appendChild(el('stop', { offset: '100%', 'stop-color': '#ece8df', 'stop-opacity': 0.35 }));
    defs.appendChild(shade);
    this.svg.appendChild(defs);

    // Hairline grid: elevation rules (horizontal) + kilometre guides (vertical)
    const gridGroup = el('g', { 'shape-rendering': 'crispEdges' });
    const tickText = (attrs, text) =>
      el('text', { fill: AXIS_INK, 'font-family': AXIS_FONT, 'font-size': 11, ...attrs }, text);

    for (const elevVal of yTickValues) {
      const y = Math.round(yOf(elevVal)) + 0.5;
      gridGroup.appendChild(el('line', { x1: pad.left, y1: y, x2: width - pad.right, y2: y, stroke: GRID_RULE, 'stroke-width': 1 }));
      gridGroup.appendChild(el('line', { x1: pad.left - 4, y1: y, x2: pad.left, y2: y, stroke: AXIS_RULE, 'stroke-width': 1 }));
      gridGroup.appendChild(tickText({ x: pad.left - 7, y: y + 4, 'text-anchor': 'end' }, fmtTick(elevVal, yScale.step)));
    }

    for (const kmVal of xScale.ticks) {
      const x = Math.round(xOf(kmVal)) + 0.5;
      gridGroup.appendChild(el('line', { x1: x, y1: pad.top, x2: x, y2: baseY, stroke: GUIDE_RULE, 'stroke-width': 1 }));
      gridGroup.appendChild(el('line', { x1: x, y1: baseY, x2: x, y2: baseY + 4, stroke: AXIS_RULE, 'stroke-width': 1 }));
      gridGroup.appendChild(tickText({ x, y: baseY + 16, 'text-anchor': 'middle' }, fmtTick(kmVal, xScale.step)));
    }

    // Axis frame (left + baseline)
    gridGroup.appendChild(
      el('path', {
        d: `M${pad.left + 0.5},${pad.top} V${Math.round(baseY) + 0.5} H${width - pad.right}`,
        fill: 'none',
        stroke: AXIS_RULE,
        'stroke-width': 1,
      })
    );

    // Axis titles
    gridGroup.appendChild(
      el(
        'text',
        {
          x: pad.left + plotW / 2,
          y: height - 3,
          'text-anchor': 'middle',
          fill: AXIS_INK,
          'font-family': LABEL_FONT,
          'font-size': 11,
          'font-weight': 500,
        },
        t('cad.axis_distance')
      )
    );
    gridGroup.appendChild(
      el(
        'text',
        {
          x: 13,
          y: pad.top + plotH / 2,
          'text-anchor': 'middle',
          fill: AXIS_INK,
          'font-family': LABEL_FONT,
          'font-size': 11,
          'font-weight': 500,
          transform: `rotate(-90 13 ${pad.top + plotH / 2})`,
        },
        t('cad.axis_elevation')
      )
    );
    this.svg.appendChild(gridGroup);

    // Excluded ranges (diagonal hatching)
    const exclGroup = el('g');
    for (const ex of d.excluded_ranges || []) {
      const x1 = xOf(ex.dist_start_km);
      const x2 = Math.max(x1 + 3, xOf(ex.dist_end_km));
      const r = el('rect', {
        x: x1,
        y: pad.top,
        width: x2 - x1,
        height: plotH,
        fill: 'url(#profile-excl-hatch)',
        stroke: NO_GO_INK,
        'stroke-opacity': 0.3,
        'stroke-width': 0.75,
      });
      const reasonKey = `cad.excl_${ex.reason}`;
      r.appendChild(
        el(
          'title',
          {},
          `${t(reasonKey)} (${formatNumber(ex.dist_start_km, 1)}–${formatNumber(ex.dist_end_km, 1)} ${t('unit.km')})`
        )
      );
      exclGroup.appendChild(r);
    }
    this.svg.appendChild(exclGroup);

    // Shaded terrain section + river longitudinal curve
    const pts = [];
    for (const seg of d.segments) {
      pts.push([xOf(seg.dist_start_km), yOf(seg.elevation_up_m)]);
      pts.push([xOf(seg.dist_end_km), yOf(seg.elevation_down_m)]);
    }
    const lineD = pts.map(([x, y], idx) => `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const areaD = `${lineD} L${pts[pts.length - 1][0].toFixed(1)},${baseY.toFixed(1)} L${pts[0][0].toFixed(1)},${baseY.toFixed(1)} Z`;

    this.svg.appendChild(el('path', { d: areaD, fill: 'url(#profile-terrain-shade)' }));
    this.svg.appendChild(
      el('path', { d: lineD, fill: 'none', stroke: RIVER_INK, 'stroke-width': 1.8, 'stroke-linejoin': 'round' })
    );

    // Non-overlapping Candidate Cascade steps (intake -> conveyance -> powerhouse).
    // Colours live in styles.css (.cad-step-hit) so hover/selected states stay in one place.
    const stepsGroup = el('g');
    for (const step of d.cascade_steps || []) {
      const x1 = xOf(step.dist_start_km);
      const x2 = Math.max(x1 + 4, xOf(step.dist_end_km));
      const yIntake = yOf(step.elevation_intake_m);
      const yPower = yOf(step.elevation_powerhouse_m);
      const isSelected = step.site_id === this.selectedSiteId;
      const tip = t('cad.step_tooltip', {
        site_id: step.site_id,
        head: formatNumber(step.net_head_m, 0),
        mw: formatNumber(step.power_mw, 1),
        gwh: formatNumber(step.annual_energy_gwh, 1),
      });

      const g = el('g', {
        class: `cad-step-hit${isSelected ? ' is-selected' : ''}`,
        'data-site-id': step.site_id,
        tabindex: 0,
        role: 'button',
        'aria-label': tip,
      });
      g.appendChild(el('title', {}, tip));

      // Step box spanning the head drop
      g.appendChild(
        el('rect', {
          class: 'step-box',
          x: x1,
          y: Math.min(yIntake, yPower),
          width: x2 - x1,
          height: Math.max(4, Math.abs(yPower - yIntake)),
          fill: 'rgba(15, 92, 138, 0.10)',
          stroke: RIVER_INK,
        })
      );

      // Horizontal conveyance + vertical head drop polyline
      g.appendChild(
        el('path', {
          class: 'step-path',
          d: `M${x1.toFixed(1)},${yIntake.toFixed(1)} L${x2.toFixed(1)},${yIntake.toFixed(1)} L${x2.toFixed(1)},${yPower.toFixed(1)}`,
          fill: 'none',
          stroke: '#0b4a70',
        })
      );

      // Intake dot
      g.appendChild(
        el('circle', {
          class: 'step-intake',
          cx: x1,
          cy: yIntake,
          r: isSelected ? 3.5 : 2.5,
          fill: RIVER_INK,
          stroke: '#fbfaf6',
          'stroke-width': 1,
        })
      );

      // Powerhouse square
      g.appendChild(
        el('rect', { class: 'step-house', x: x2 - 3, y: yPower - 3, width: 6, height: 6, fill: '#0b4a70' })
      );

      if (x2 - x1 >= 40) {
        g.appendChild(
          el(
            'text',
            {
              class: 'step-label',
              x: (x1 + x2) / 2,
              y: Math.max(pad.top + 10, yIntake - 5),
              'text-anchor': 'middle',
              fill: '#18222b',
              'font-family': AXIS_FONT,
              'font-size': 11,
              'font-weight': 500,
            },
            `${formatNumber(step.power_mw, 1)} ${t('unit.mw')}`
          )
        );
      }

      const select = () => {
        this.selectedSiteId = step.site_id;
        this.render();
        this.onSelectStep?.(step);
      };
      g.addEventListener('click', (ev) => {
        ev.stopPropagation();
        select();
      });
      g.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          select();
        }
      });

      stepsGroup.appendChild(g);
    }
    this.svg.appendChild(stepsGroup);

    if ((d.excluded_ranges || []).length) {
      this._appendNoGoLegend(width - pad.right - 6, pad.top + 6.5);
    }

    // Crosshair cursor + hit overlay for bidirectional map sync (cursor never intercepts clicks)
    const crosshair = el('line', {
      class: 'cad-cursor',
      x1: pad.left,
      y1: pad.top,
      x2: pad.left,
      y2: baseY,
      stroke: '#18222b',
      'stroke-width': 1,
      'stroke-dasharray': '3,3',
      visibility: 'hidden',
    });
    const cursorDot = el('circle', {
      class: 'cad-cursor',
      cx: pad.left,
      cy: pad.top,
      r: 4,
      fill: '#18222b',
      stroke: '#fbfaf6',
      'stroke-width': 1.5,
      visibility: 'hidden',
    });
    this.svg.appendChild(crosshair);
    this.svg.appendChild(cursorDot);

    const overlay = el('rect', {
      x: pad.left,
      y: pad.top,
      width: plotW,
      height: plotH,
      fill: 'transparent',
      style: 'pointer-events: all;',
    });

    overlay.addEventListener('mousemove', (ev) => {
      const box = this.svg.getBoundingClientRect();
      const px = ((ev.clientX - box.left) / box.width) * width;
      const km = Math.max(0, Math.min(maxKm, ((px - pad.left) / plotW) * maxKm));
      const seg = this._findSegmentAtKm(km);
      if (!seg) return;

      const cx = xOf(seg.dist_mid_km);
      const midElev = (seg.elevation_up_m + seg.elevation_down_m) * 0.5;
      const cy = yOf(midElev);
      crosshair.setAttribute('x1', cx);
      crosshair.setAttribute('x2', cx);
      crosshair.setAttribute('visibility', 'visible');
      cursorDot.setAttribute('cx', cx);
      cursorDot.setAttribute('cy', cy);
      cursorDot.setAttribute('visibility', 'visible');

      this._setReadout(
        t('cad.cursor_readout', {
          km: formatNumber(seg.dist_mid_km, 1),
          elev: formatNumber(Math.round(midElev), 0),
          q: formatNumber(seg.q_avg_m3s, 1),
        }),
        false
      );
      this.onHoverSegment?.(seg);
    });

    overlay.addEventListener('mouseleave', () => {
      crosshair.setAttribute('visibility', 'hidden');
      cursorDot.setAttribute('visibility', 'hidden');
      this._setReadout(t('cad.hover_hint'), true);
      this.onLeave?.();
    });

    // Place overlay behind step click targets by inserting before stepsGroup
    this.svg.insertBefore(overlay, stepsGroup);
  }

  /** Idle instructions render as prose (sans); live cursor readouts stay mono numerals. */
  _setReadout(text, isHint) {
    this.readoutEl.textContent = text;
    this.readoutEl.classList.toggle('is-hint', isHint);
    // The readout ellipsizes in a narrow drawer; keep the full sentence reachable.
    if (isHint) this.readoutEl.title = text;
    else this.readoutEl.removeAttribute('title');
  }

  /** Compact key for the no-go hatching, anchored to the plot's top-right corner. */
  _appendNoGoLegend(right, top) {
    const g = el('g', { class: 'cad-legend', 'pointer-events': 'none' });
    const box = el('rect', { y: top, height: 20, fill: '#fbfaf6', 'fill-opacity': 0.92, stroke: AXIS_RULE, 'stroke-width': 1 });
    const swatch = el('rect', {
      y: top + 5,
      width: 12,
      height: 10,
      fill: 'url(#profile-excl-hatch)',
      stroke: NO_GO_INK,
      'stroke-opacity': 0.6,
      'stroke-width': 0.75,
    });
    const label = el('text', { y: top + 14, fill: AXIS_INK, 'font-family': LABEL_FONT, 'font-size': 11 }, t('cad.legend_nogo'));
    g.append(box, swatch, label);
    this.svg.appendChild(g);
    // Measured when the drawer is laid out; a character estimate covers a hidden drawer.
    const textW = Math.ceil(label.getComputedTextLength?.() || label.textContent.length * 6.1);
    const boxW = 6 + 12 + 6 + textW + 7;
    const x0 = Math.round(right - boxW) + 0.5;
    box.setAttribute('x', x0);
    box.setAttribute('width', boxW);
    swatch.setAttribute('x', x0 + 6);
    label.setAttribute('x', x0 + 24);
  }

  _findSegmentAtKm(km) {
    const segs = this.data?.segments || [];
    for (const s of segs) {
      if (km >= s.dist_start_km && km <= s.dist_end_km) return s;
    }
    return segs[segs.length - 1] || null;
  }
}
