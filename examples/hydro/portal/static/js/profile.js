/**
 * On-demand longitudinal river profile drawer (elevation x km), synchronized with the map.
 */

import { t, tn } from './i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const AXIS_INK = '#3d4a55';
const AXIS_FONT = 'IBM Plex Mono, ui-monospace, monospace';

/** Round tick values on a 1 / 2 / 5 x 10^n ladder covering [min, max] (d3-style step choice). */
export function niceTicks(min, max, target = 5) {
  const span = Math.max(1e-9, max - min);
  const raw = span / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const err = raw / mag;
  const step = mag * (err >= 7.07 ? 10 : err >= 3.16 ? 5 : err >= 1.41 ? 2 : 1);
  const start = Math.ceil(min / step) * step;
  const ticks = [];
  for (let v = start; v <= max + step * 1e-6; v += step) {
    ticks.push(Number(v.toFixed(6)));
  }
  return { ticks, step };
}

function fmtTick(v, step) {
  const digits = step < 1 ? Math.min(2, Math.ceil(-Math.log10(step))) : 0;
  return v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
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
      this.readoutEl.textContent = t('cad.empty');
      return;
    }

    const d = this.data;
    const stepCount = (d.cascade_steps || []).length;
    this.metaEl.textContent = `${t('cad.backbone_meta', {
      id: d.backbone_id,
      length: d.total_length_km.toFixed(1),
      elev_max: Math.round(d.max_elevation_m).toLocaleString('en-US'),
      elev_min: Math.round(d.min_elevation_m).toLocaleString('en-US'),
    })} · ${tn('cad.steps', stepCount)}`;
    this.readoutEl.textContent = t('cad.hover_hint');

    const rect = this.svg.getBoundingClientRect();
    const width = Math.max(480, Math.round(rect.width || 960));
    const height = Math.max(150, Math.round(rect.height || 200));
    this.svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

    const pad = { top: 14, right: 20, bottom: 34, left: 64 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const maxKm = Math.max(1, d.total_length_km);
    const yScale = niceTicks(d.min_elevation_m, d.max_elevation_m, 4);
    const elevMin = Math.floor(d.min_elevation_m / yScale.step) * yScale.step;
    const elevMax = Math.max(elevMin + yScale.step, Math.ceil(d.max_elevation_m / yScale.step) * yScale.step);
    const yTickValues = niceTicks(elevMin, elevMax, 4).ticks;
    const xScale = niceTicks(0, maxKm, Math.max(3, Math.round(plotW / 140)));

    const xOf = (km) => pad.left + (km / maxKm) * plotW;
    const yOf = (elev) => pad.top + (1 - (elev - elevMin) / (elevMax - elevMin)) * plotH;

    // Hatching pattern for excluded ranges
    const defs = el('defs');
    const pattern = el('pattern', {
      id: 'cad-excl-hatch',
      width: 6,
      height: 6,
      patternUnits: 'userSpaceOnUse',
      patternTransform: 'rotate(45)',
    });
    pattern.appendChild(
      el('line', {
        x1: 0,
        y1: 0,
        x2: 0,
        y2: 6,
        stroke: '#9a6b2f',
        'stroke-width': 1.5,
        'stroke-opacity': 0.55,
      })
    );
    defs.appendChild(pattern);
    this.svg.appendChild(defs);

    // Drafting gridlines (Y elevation + X km)
    const gridGroup = el('g');
    for (const elevVal of yTickValues) {
      const y = yOf(elevVal);
      gridGroup.appendChild(
        el('line', {
          x1: pad.left,
          y1: y,
          x2: width - pad.right,
          y2: y,
          stroke: '#dce2e7',
          'stroke-width': 1,
        })
      );
      gridGroup.appendChild(
        el(
          'text',
          {
            x: pad.left - 7,
            y: y + 4,
            'text-anchor': 'end',
            fill: AXIS_INK,
            'font-family': AXIS_FONT,
            'font-size': 11,
          },
          fmtTick(elevVal, yScale.step)
        )
      );
    }

    for (const kmVal of xScale.ticks) {
      const x = xOf(kmVal);
      gridGroup.appendChild(
        el('line', {
          x1: x,
          y1: pad.top,
          x2: x,
          y2: height - pad.bottom,
          stroke: '#edf1f4',
          'stroke-width': 1,
        })
      );
      gridGroup.appendChild(
        el(
          'text',
          {
            x,
            y: height - pad.bottom + 15,
            'text-anchor': 'middle',
            fill: AXIS_INK,
            'font-family': AXIS_FONT,
            'font-size': 11,
          },
          fmtTick(kmVal, xScale.step)
        )
      );
    }

    // Axis titles
    gridGroup.appendChild(
      el(
        'text',
        {
          x: pad.left + plotW / 2,
          y: height - 3,
          'text-anchor': 'middle',
          fill: AXIS_INK,
          'font-size': 11,
          'font-weight': 600,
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
          'font-size': 11,
          'font-weight': 600,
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
        fill: 'url(#cad-excl-hatch)',
        stroke: '#9a6b2f',
        'stroke-opacity': 0.35,
        'stroke-width': 0.75,
      });
      const reasonKey = `cad.excl_${ex.reason}`;
      r.appendChild(el('title', {}, `${t(reasonKey)} (${ex.dist_start_km.toFixed(1)}–${ex.dist_end_km.toFixed(1)} km)`));
      exclGroup.appendChild(r);
    }
    this.svg.appendChild(exclGroup);

    // Terrain area + river longitudinal curve
    const pts = [];
    for (const seg of d.segments) {
      pts.push([xOf(seg.dist_start_km), yOf(seg.elevation_up_m)]);
      pts.push([xOf(seg.dist_end_km), yOf(seg.elevation_down_m)]);
    }
    const lineD = pts.map(([x, y], idx) => `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const areaD = `${lineD} L${pts[pts.length - 1][0].toFixed(1)},${(height - pad.bottom).toFixed(1)} L${pts[0][0].toFixed(1)},${(height - pad.bottom).toFixed(1)} Z`;

    this.svg.appendChild(
      el('path', {
        d: areaD,
        fill: '#e6e2d8',
        'fill-opacity': 0.65,
      })
    );
    this.svg.appendChild(
      el('path', {
        d: lineD,
        fill: 'none',
        stroke: '#184e77',
        'stroke-width': 1.8,
      })
    );

    // Non-overlapping Candidate Cascade steps (intake -> conveyance -> powerhouse)
    const stepsGroup = el('g');
    for (const step of d.cascade_steps || []) {
      const x1 = xOf(step.dist_start_km);
      const x2 = Math.max(x1 + 4, xOf(step.dist_end_km));
      const yIntake = yOf(step.elevation_intake_m);
      const yPower = yOf(step.elevation_powerhouse_m);
      const isSelected = step.site_id === this.selectedSiteId;

      const g = el('g', { class: 'cad-step-hit', 'data-site-id': step.site_id });
      g.appendChild(
        el(
          'title',
          {},
          t('cad.step_tooltip', {
            site_id: step.site_id,
            head: step.net_head_m.toFixed(0),
            mw: step.power_mw.toFixed(1),
            gwh: step.annual_energy_gwh.toFixed(1),
          })
        )
      );

      // Step highlight box
      g.appendChild(
        el('rect', {
          x: x1,
          y: Math.min(yIntake, yPower),
          width: x2 - x1,
          height: Math.max(4, Math.abs(yPower - yIntake)),
          fill: isSelected ? 'rgba(200, 75, 49, 0.30)' : 'rgba(200, 75, 49, 0.14)',
          stroke: '#c84b31',
          'stroke-width': isSelected ? 1.8 : 1,
        })
      );

      // Horizontal conveyance + vertical head drop polyline
      g.appendChild(
        el('path', {
          d: `M${x1.toFixed(1)},${yIntake.toFixed(1)} L${x2.toFixed(1)},${yIntake.toFixed(1)} L${x2.toFixed(1)},${yPower.toFixed(1)}`,
          fill: 'none',
          stroke: '#c84b31',
          'stroke-width': isSelected ? 2.4 : 1.6,
        })
      );

      // Intake dot
      g.appendChild(
        el('circle', {
          cx: x1,
          cy: yIntake,
          r: isSelected ? 3.5 : 2.5,
          fill: '#184e77',
          stroke: '#ffffff',
          'stroke-width': 1,
        })
      );

      // Powerhouse square
      g.appendChild(
        el('rect', {
          x: x2 - 3,
          y: yPower - 3,
          width: 6,
          height: 6,
          fill: '#c84b31',
          stroke: '#ffffff',
          'stroke-width': 1,
        })
      );

      if (x2 - x1 >= 40) {
        g.appendChild(
          el(
            'text',
            {
              x: (x1 + x2) / 2,
              y: Math.max(pad.top + 10, yIntake - 4),
              'text-anchor': 'middle',
              fill: '#172026',
              'font-family': AXIS_FONT,
              'font-size': 11,
              'font-weight': 600,
            },
            `${step.power_mw.toFixed(1)} MW`
          )
        );
      }

      g.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.selectedSiteId = step.site_id;
        this.render();
        this.onSelectStep?.(step);
      });

      stepsGroup.appendChild(g);
    }
    this.svg.appendChild(stepsGroup);

    // Drafting crosshair cursor + hit overlay for bidirectional map sync
    const crosshair = el('line', {
      x1: pad.left,
      y1: pad.top,
      x2: pad.left,
      y2: height - pad.bottom,
      stroke: '#172026',
      'stroke-width': 1,
      'stroke-dasharray': '3,3',
      visibility: 'hidden',
    });
    const cursorDot = el('circle', {
      cx: pad.left,
      cy: pad.top,
      r: 4,
      fill: '#c84b31',
      stroke: '#ffffff',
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

      this.readoutEl.textContent = t('cad.cursor_readout', {
        km: seg.dist_mid_km.toFixed(1),
        elev: Math.round(midElev),
        q: seg.q_avg_m3s.toFixed(1),
      });
      this.onHoverSegment?.(seg);
    });

    overlay.addEventListener('mouseleave', () => {
      crosshair.setAttribute('visibility', 'hidden');
      cursorDot.setAttribute('visibility', 'hidden');
      this.readoutEl.textContent = t('cad.hover_hint');
      this.onLeave?.();
    });

    // Place overlay behind step click targets by inserting before stepsGroup
    this.svg.insertBefore(overlay, stepsGroup);
  }

  _findSegmentAtKm(km) {
    const segs = this.data?.segments || [];
    for (const s of segs) {
      if (km >= s.dist_start_km && km <= s.dist_end_km) return s;
    }
    return segs[segs.length - 1] || null;
  }
}
