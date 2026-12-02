/**
 * Interactive 12-Month Seasonal Hydrograph & Pre-Feasibility What-If Calculator (#89).
 *
 * Mirrors `examples/hydro/pipeline/hydrograph.py` deterministically in the browser so
 * Hydrological Scenario toggles and economic sliders update KPIs, hydrograph SVG,
 * and the synchronized Three.js 3D cutaway at 60 fps with zero network lag.
 */

import { getLang, t } from './i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const SCENARIO_MULTIPLIERS = {
  normal: 1.0,
  drought_30: 0.7,
  wet_25: 1.25,
};

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_KZ = ['Қаң', 'Ақп', 'Нау', 'Сәу', 'Мам', 'Мау', 'Шіл', 'Там', 'Қыр', 'Қаз', 'Қар', 'Жел'];

const GLACIAL_SHAPE = [0.1, 0.08, 0.15, 0.32, 0.62, 0.86, 1.0, 0.94, 0.58, 0.32, 0.18, 0.12];
const SNOWMELT_SHAPE = [0.18, 0.15, 0.42, 0.94, 1.0, 0.64, 0.38, 0.28, 0.26, 0.3, 0.24, 0.2];

const RHO_G_EFF = 1000.0 * 9.81 * 0.85;
const PLANT_AVAILABILITY = 0.95;
const HOURS_PER_YEAR = 8760.0;
const OPEX_FRACTION = 0.025;
const LIFETIME_YR = 40;
const ECO_STRESS_MARGIN = 1.15;

function capitalRecoveryFactor(wacc, lifetimeYr = LIFETIME_YR) {
  if (wacc <= 0) return 1 / lifetimeYr;
  const f = (1 + wacc) ** lifetimeYr;
  return (wacc * f) / (f - 1);
}

/**
 * Deterministic client-side mirror of `compute_whatif_prefeasibility` in `pipeline/hydrograph.py`.
 */
export function computeWhatIfClient(defaults, controls) {
  const scenario = SCENARIO_MULTIPLIERS[controls.scenario] ? controls.scenario : 'normal';
  const multiplier = SCENARIO_MULTIPLIERS[scenario];

  const qAvg = Math.max(0.05, Number(defaults.q_avg_m3s || 5));
  const qMin = Math.min(qAvg, Math.max(0, Number(defaults.q_min_m3s ?? qAvg * 0.35)));
  const qMax = Math.max(qAvg, Number(defaults.q_max_m3s ?? qAvg * 2.4));
  const svi = Math.max(0.2, Number(defaults.svi || 1.8));
  const ecoFlow = Math.max(0, Number(defaults.eco_flow_m3s || 0));
  const qDesign = Math.max(ecoFlow, Number(defaults.q_design_m3s || qAvg * 1.2));
  const qTurbineCap = Math.max(0, qDesign - ecoFlow);
  const netHead = Math.max(0, Number(defaults.net_head_m || 20));
  const isGlacial = Boolean(defaults.glacier_presence);

  const shape = isGlacial ? GLACIAL_SHAPE : SNOWMELT_SHAPE;
  const shapeMean = shape.reduce((a, b) => a + b, 0) / 12;
  const deltas = shape.map((u) => u - shapeMean);
  const maxPos = Math.max(...deltas);
  const minNeg = Math.min(...deltas);
  const alphaUp = maxPos > 0 ? Math.max(0, qMax - qAvg) / maxPos : 0;
  const alphaDown = minNeg < 0 ? Math.max(0, qAvg - qMin) / -minNeg : 0;
  const sviScale = Math.max(0.35, Math.min(1.0, 0.55 + 0.15 * Math.max(0, svi)));
  const alpha = Math.min(alphaUp, alphaDown) * sviScale;

  const months = [];
  let totalEnergyGwh = 0;
  let ecoCompliantMonths = 0;
  let ecoStressMonths = 0;
  let spillMonths = 0;
  let totalSpillQ = 0;
  let totalDivertedQ = 0;
  let totalRiverQ = 0;

  for (let i = 0; i < 12; i++) {
    const qBase = Math.max(0, qAvg + alpha * deltas[i]);
    const qRiver = qBase * multiplier;
    const ecoOk = qRiver >= ecoFlow - 1e-9;
    const ecoStress = ecoFlow > 0 && qRiver < ecoFlow * ECO_STRESS_MARGIN;
    if (ecoOk) ecoCompliantMonths += 1;
    if (ecoStress) ecoStressMonths += 1;

    const qBypass = Math.min(qRiver, ecoFlow);
    const qAvail = Math.max(0, qRiver - ecoFlow);
    const qDiverted = Math.min(qAvail, qTurbineCap);
    const qSpill = Math.max(0, qAvail - qDiverted);
    if (qSpill > 1e-6) spillMonths += 1;

    const powerMw = (RHO_G_EFF * qDiverted * netHead) / 1e6;
    const energyGwh = (powerMw * DAYS_IN_MONTH[i] * 24 * PLANT_AVAILABILITY) / 1000;

    totalEnergyGwh += energyGwh;
    totalSpillQ += qSpill;
    totalDivertedQ += qDiverted;
    totalRiverQ += qRiver;

    months.push({
      month: i + 1,
      q_river_m3s: qRiver,
      q_bypass_m3s: qBypass,
      q_diverted_m3s: qDiverted,
      q_spill_m3s: qSpill,
      eco_flow_m3s: ecoFlow,
      eco_flow_ok: ecoOk,
      eco_stress: ecoStress,
      power_mw: powerMw,
      energy_gwh: energyGwh,
    });
  }

  const ratedMw = Math.max(0.05, Number(defaults.power_mw || 1));
  const unitCapex = Math.max(500, Number(controls.capex_per_kw || 2400));
  const tariff = Math.max(1, Number(controls.tariff_usd_mwh || 65));
  const wacc = Math.max(0, Number(controls.wacc_pct || 9) / 100);

  const capexUsd = ratedMw * 1000 * unitCapex;
  const opexUsdYr = OPEX_FRACTION * capexUsd;
  const crf = capitalRecoveryFactor(wacc, LIFETIME_YR);
  const annualCostUsd = capexUsd * crf + opexUsdYr;
  const annualMwh = totalEnergyGwh * 1000;
  const capacityFactor = Math.min(1, annualMwh / (ratedMw * HOURS_PER_YEAR));
  const lcoeUsdMwh = annualMwh > 1e-6 ? annualCostUsd / annualMwh : null;
  const annualRevenueUsd = annualMwh * tariff;
  const netCashflowUsd = annualRevenueUsd - opexUsdYr;
  const simplePaybackYr = netCashflowUsd > 1e-6 ? capexUsd / netCashflowUsd : null;
  const npvUsd = crf > 1e-9 ? netCashflowUsd / crf - capexUsd : null;

  // Derived real-time visual state for the 3D gorge cutaway
  const meanDiverted = totalDivertedQ / 12;
  const meanRiver = totalRiverQ / 12;
  const meanSpill = totalSpillQ / 12;
  const turbineSpeedRatio = qTurbineCap > 0 ? Math.min(1.4, Math.max(0.12, (meanDiverted / qTurbineCap) * 1.15)) : 0.2;
  const bypassLevelRatio = ecoFlow > 0 ? Math.min(1.45, Math.max(0.3, (meanRiver / (ecoFlow * 2.2)) * multiplier)) : multiplier;
  const spillRatio = qDesign > 0 ? Math.min(1, meanSpill / Math.max(0.5, qDesign * 0.35)) : 0;

  return {
    scenario,
    multiplier,
    regime: isGlacial ? 'glacial' : 'snowmelt',
    months,
    eco_flow_m3s: ecoFlow,
    q_design_m3s: qDesign,
    economics: {
      rated_power_mw: ratedMw,
      annual_energy_gwh: totalEnergyGwh,
      capacity_factor: capacityFactor,
      capex_usd: capexUsd,
      lcoe_usd_mwh: lcoeUsdMwh,
      simple_payback_yr: simplePaybackYr,
      npv_usd: npvUsd,
      eco_compliant_months: ecoCompliantMonths,
      eco_stress_months: ecoStressMonths,
      eco_compliance_pct: (ecoCompliantMonths / 12) * 100,
      spill_months: spillMonths,
      is_prefeasibility_estimate: true,
    },
    cutawayState: {
      scenario,
      multiplier,
      ecoStress: ecoStressMonths > 0 || scenario === 'drought_30',
      ecoCompliant: ecoCompliantMonths === 12,
      spillRatio,
      turbineSpeedRatio,
      bypassLevelRatio,
    },
  };
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

/** Smallest m x 10^n >= value whose quarters are round numbers (the grid has four lines). */
function niceCeil(value) {
  if (!(value > 0)) return 1;
  const exp = 10 ** Math.floor(Math.log10(value));
  for (const m of [1, 1.2, 1.6, 2, 2.4, 4, 6, 8, 10]) {
    if (m * exp >= value - 1e-12) return m * exp;
  }
  return 10 * exp;
}

/**
 * Y-axis ceiling that does not depend on the active scenario: the normal-year monthly river flow
 * peak x 1.3 (so a wet year still fits), plus room for the eco-flow floor and design flow.
 * Keeping the scale fixed makes drought bars visibly shorter and wet bars visibly taller.
 */
export function hydrographAxisMax(result) {
  const multiplier = Number(result.multiplier) > 0 ? Number(result.multiplier) : 1;
  const normalPeak = Math.max(0, ...result.months.map((m) => m.q_river_m3s / multiplier));
  return niceCeil(Math.max(0.05, normalPeak * 1.3, result.eco_flow_m3s * 1.4, result.q_design_m3s * 1.05));
}

function fmtAxis(q) {
  if (q >= 100) return q.toFixed(0);
  if (q >= 10) return q.toFixed(1).replace(/\.0$/, '');
  if (q >= 1) return q.toFixed(2).replace(/0$/, '').replace(/\.0$/, '');
  return q.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}

export function renderHydrographSvg(container, result, { axisMax = null } = {}) {
  container.innerHTML = '';
  const W = 336;
  const H = 166;
  const pad = { top: 14, right: 10, bottom: 26, left: 36 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const maxQ = Number(axisMax) > 0 ? Number(axisMax) : hydrographAxisMax(result);
  const yOf = (q) => pad.top + plotH - (Math.min(maxQ, Math.max(0, q)) / maxQ) * plotH;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'hydrograph-svg',
    role: 'img',
    'aria-label': t('whatif.hydrograph_title'),
  });

  // Background
  svg.appendChild(
    svgEl('rect', {
      x: pad.left,
      y: pad.top,
      width: plotW,
      height: plotH,
      fill: '#fbfaf6',
      stroke: '#d8d2c5',
      'stroke-width': 1,
    })
  );

  // Environmental Flow compliance floor shaded band
  const ecoY = yOf(result.eco_flow_m3s);
  svg.appendChild(
    svgEl('rect', {
      x: pad.left,
      y: ecoY,
      width: plotW,
      height: Math.max(0, pad.top + plotH - ecoY),
      fill: result.economics.eco_stress_months > 0 ? 'rgba(200, 75, 49, 0.12)' : 'rgba(31, 122, 110, 0.1)',
    })
  );

  // Horizontal grid lines at quarters of the fixed axis
  for (const frac of [0.25, 0.5, 0.75, 1.0]) {
    const qVal = maxQ * frac;
    const y = yOf(qVal);
    svg.appendChild(
      svgEl('line', {
        x1: pad.left,
        y1: y,
        x2: pad.left + plotW,
        y2: y,
        stroke: '#e6e1d6',
        'stroke-width': 0.75,
      })
    );
    const lbl = svgEl('text', {
      x: pad.left - 4,
      y: y + 3,
      fill: '#3a4650',
      'font-size': 10.5,
      'font-family': 'IBM Plex Mono, monospace',
      'text-anchor': 'end',
    });
    lbl.textContent = fmtAxis(qVal);
    svg.appendChild(lbl);
  }

  // Monthly stacked bars: Bypass (teal/red), Diverted (hydro blue), Spillway (translucent hydro blue)
  const monthNames = getLang() === 'kz' ? MONTHS_KZ : MONTHS_EN;
  const colW = plotW / 12;
  const barW = Math.max(8, colW - 6);

  result.months.forEach((m, idx) => {
    const bx = pad.left + idx * colW + (colW - barW) * 0.5;
    const baseLine = pad.top + plotH;

    // Bypass flow bar
    const yBypassTop = yOf(m.q_bypass_m3s);
    svg.appendChild(
      svgEl('rect', {
        x: bx,
        y: yBypassTop,
        width: barW,
        height: Math.max(0, baseLine - yBypassTop),
        fill: m.eco_stress ? '#c84b31' : '#1f7a6e',
        'fill-opacity': 0.78,
      })
    );

    // Diverted turbine flow bar
    const yDivTop = yOf(m.q_bypass_m3s + m.q_diverted_m3s);
    svg.appendChild(
      svgEl('rect', {
        x: bx,
        y: yDivTop,
        width: barW,
        height: Math.max(0, yBypassTop - yDivTop),
        fill: '#0f5c8a',
        'fill-opacity': 0.88,
      })
    );

    // Spillway excess bar
    if (m.q_spill_m3s > 1e-4) {
      const ySpillTop = yOf(m.q_river_m3s);
      svg.appendChild(
        svgEl('rect', {
          x: bx,
          y: ySpillTop,
          width: barW,
          height: Math.max(0, yDivTop - ySpillTop),
          fill: '#0f5c8a',
          'fill-opacity': 0.35,
        })
      );
    }

    // Flow above the fixed scale: the bar is clipped at the frame; a notch marks the overflow.
    if (m.q_river_m3s > maxQ + 1e-9) {
      svg.appendChild(
        svgEl('path', {
          d: `M${bx} ${pad.top + 5} L${bx + barW * 0.5} ${pad.top - 1} L${bx + barW} ${pad.top + 5}`,
          fill: 'none',
          stroke: '#0b4a70',
          'stroke-width': 1.4,
          class: 'hydrograph-overflow',
        })
      );
    }

    // Month tick label
    const mLbl = svgEl('text', {
      x: bx + barW * 0.5,
      y: pad.top + plotH + 12,
      fill: '#3a4650',
      'font-size': 10,
      'font-family': 'IBM Plex Mono, monospace',
      'text-anchor': 'middle',
    });
    mLbl.textContent = monthNames[idx];
    svg.appendChild(mLbl);
  });

  // Environmental Flow dashed floor line
  svg.appendChild(
    svgEl('line', {
      x1: pad.left,
      y1: ecoY,
      x2: pad.left + plotW,
      y2: ecoY,
      stroke: result.economics.eco_stress_months > 0 ? '#c84b31' : '#1f7a6e',
      'stroke-dasharray': '4,2',
      'stroke-width': 1.4,
    })
  );

  // Q_eco label
  const ecoTag = svgEl('text', {
    x: pad.left + plotW - 3,
    y: Math.max(pad.top + 9, ecoY - 3),
    fill: result.economics.eco_stress_months > 0 ? '#a63a22' : '#17665c',
    'font-size': 10.5,
    'font-weight': 700,
    'font-family': 'IBM Plex Mono, monospace',
    'text-anchor': 'end',
    // Paper halo keeps the label legible where it crosses the bars.
    stroke: '#fbfaf6',
    'stroke-width': 3,
    'stroke-linejoin': 'round',
    'paint-order': 'stroke',
  });
  ecoTag.textContent = `Qeco ${result.eco_flow_m3s.toFixed(result.eco_flow_m3s < 1 ? 2 : 1)} ${t('unit.m3s')}`;
  svg.appendChild(ecoTag);

  container.appendChild(svg);
}
