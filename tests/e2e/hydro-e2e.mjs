#!/usr/bin/env node
/**
 * Playwright headless browser E2E test suite for the OpenEgiz Hydro Portal (#91).
 *
 * Verifies the canvas-first, progressive-disclosure Atlas against a live portal:
 *   1. Load with zero console/page errors: single-row header (no KPI strip, no debug
 *      badge), full-bleed MapLibre canvas, profile drawer / passport / filter sheet /
 *      popovers all closed, calm default layers (SWOT + no-go off), >= 75% of the
 *      1440x900 viewport left to the map.
 *   2. Layers popover: legend rows are the layer toggles (SWOT reaches, blind zones).
 *   3. Filter sheet: active-filter count badge, Reset.
 *   4. Top Rivers popover -> river profile drawer with rounded ticks and correct
 *      "N cascade step(s)" grammar; close button hides it.
 *   5. Selecting a cascade step opens the Site Passport (human heading, raw ID chip,
 *      4 KPI tiles incl. LCOE, sticky primary CTA) and auto-collapses the filter sheet;
 *      >= 60% map with the passport open; River Profile toggles the drawer.
 *   6. Passport tabs: 3D Cutaway & What-If (Three.js canvas, H-Q, hydrograph, live
 *      What-If), Digital Twin, Overview SWOT & Validation accordion.
 *   7. Validation view: no Atlas chrome, stats merged into scatter cards, residual
 *      table above the fold, row click opens the plant on the Atlas.
 *   8. Twins view: human titles, no stack prose, View on Atlas opens the passport.
 *   9. EN <-> KZ switch with zero raw translation keys.
 *  10. 1024x768: >= 55% map with the passport open; filter sheet collapses.
 *  Also: basemap switcher (relief/topo/satellite) with aria-pressed + html[data-basemap],
 *  3D terrain toggle, cursor telemetry + scale ruler, and the expanded cutaway dialog
 *  (camera presets, scenario sync with the passport, engineering callout pins).
 *  Screenshots go to SCREENSHOT_DIR for visual QA.
 */

import fs from 'node:fs';
import path from 'node:path';
import { launchChromium, saveScreenshot } from './browser.mjs';

const HYDRO_PORTAL_URL = (process.env.HYDRO_PORTAL_URL || 'http://127.0.0.1:8088').replace(/\/$/, '');
const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR || path.resolve('tests/e2e/screenshots');

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
  console.log(`  ok   ${msg}`);
}

const RAW_I18N_KEY_RE =
  /\b(?:app|nav|atlas|profile|stats|filter|basin|camera|legend|cad|passport|ext|cutaway|whatif|hq|swot|val|validation|twin|status|unit|turbine|field|engineering)\.[a-z][a-z0-9_]+\b/;

// Floating chrome that covers the map; the rest of the viewport is unobstructed map.
const MAP_OVERLAYS = [
  '.top-bar',
  '.map-toolbar',
  '#filter-sheet',
  '.camera-cluster',
  '.summary-pill',
  '#rivers-popover',
  '#layers-popover',
  '#btn-layers',
  '#cad-plane',
  '#passport-drawer',
  '#map-telemetry',
  '#map-hover-tooltip',
];

async function unobstructedMapPct(page) {
  return page.evaluate((selectors) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rects = selectors
      .flatMap((s) => [...document.querySelectorAll(s)])
      .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none')
      .map((el) => el.getBoundingClientRect());
    let free = 0;
    let total = 0;
    for (let y = 2; y < vh; y += 6) {
      for (let x = 2; x < vw; x += 6) {
        total += 1;
        if (!rects.some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) free += 1;
      }
    }
    return Math.round((free / total) * 1000) / 10;
  }, MAP_OVERLAYS);
}

async function checkNoRawTranslationKeys(page, label) {
  const rawMatch = await page.evaluate((patternSrc) => {
    const re = new RegExp(patternSrc);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent) continue;
      if (parent.closest('script, style, .hidden')) continue;
      const style = window.getComputedStyle(parent);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const txt = (node.textContent || '').trim();
      if (!txt) continue;
      const m = txt.match(re);
      if (m) return `${m[0]} in "${txt.slice(0, 80)}"`;
    }
    return null;
  }, RAW_I18N_KEY_RE.source);
  assert(!rawMatch, `${label}: zero raw translation keys${rawMatch ? ` (found ${rawMatch})` : ''}`);
}

const isHidden = (page, selector) =>
  page.evaluate((sel) => {
    const el = document.querySelector(sel);
    return !el || el.classList.contains('hidden') || el.getClientRects().length === 0;
  }, selector);

async function openPortal(context, pageErrors, consoleErrors, tileResponses = null) {
  const page = await context.newPage();
  page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  if (tileResponses) {
    page.on('response', (resp) => {
      if (resp.url().includes('/api/tiles/')) tileResponses.push({ url: resp.url(), status: resp.status() });
    });
  }
  await page.goto(HYDRO_PORTAL_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const startedAt = Date.now();
  await page.waitForSelector('body[data-ready="true"]', { state: 'attached', timeout: 30000 });
  await page.waitForSelector('body[data-map-ready="true"]', { state: 'attached', timeout: 45000 });
  console.log(`  ..   portal + map ready after ${Date.now() - startedAt} ms`);
  await page.waitForFunction(
    () => {
      const el = document.getElementById('atlas-summary');
      return el && /\d/.test(el.textContent || '');
    },
    { timeout: 30000 }
  );
  await page.waitForTimeout(2000);
  return page;
}

const WEBGL_ARGS = [
  '--enable-webgl',
  '--ignore-gpu-blocklist',
  '--use-gl=angle',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
];

async function run() {
  console.log(`Hydro Portal URL:   ${HYDRO_PORTAL_URL}`);
  console.log(`Screenshot dir:     ${SCREENSHOT_DIR}`);

  let browser = await launchChromium(WEBGL_ARGS);

  const pageErrors = [];
  const consoleErrors = [];
  const tileResponses = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const page = await openPortal(context, pageErrors, consoleErrors, tileResponses);

    // 1. Calm Layer 0
    const summary = (await page.locator('#atlas-summary').textContent()).trim();
    assert(/sites?\b/.test(summary) && /GW|MW/.test(summary), `Result summary populated ("${summary}")`);

    const headerBox = await page.locator('.top-bar').boundingBox();
    assert(headerBox && headerBox.height <= 49, `Single-row header (${Math.round(headerBox?.height || 0)} px)`);
    assert(
      (await page.locator('.kpi-strip, #tile-mode-badge, .brand-subtitle, .profile-switcher').count()) === 0,
      'No KPI strip, debug tile badge, subtitle, or header profile bar'
    );
    assert((await page.locator('#filter-strict').count()) === 0, 'Redundant Strict BOKU checkbox removed (Objective is the single source)');
    const objectiveOptions = await page.locator('#filter-profile option').count();
    assert(objectiveOptions === 3, `Objective dropdown offers ${objectiveOptions} optimization profiles`);

    const mapCanvasBox = await page.locator('#map-canvas canvas').first().boundingBox();
    assert(
      mapCanvasBox && mapCanvasBox.width >= 1400 && mapCanvasBox.height >= 840,
      `Full-bleed MapLibre canvas (${Math.round(mapCanvasBox?.width || 0)}x${Math.round(mapCanvasBox?.height || 0)})`
    );
    for (const [sel, label] of [
      ['#cad-plane', 'River profile drawer'],
      ['#passport-drawer', 'Site Passport'],
      ['#filter-sheet', 'Filter sheet'],
      ['#layers-popover', 'Layers popover'],
      ['#rivers-popover', 'Top Rivers popover'],
    ]) {
      assert(await isHidden(page, sel), `${label} closed on first load`);
    }
    assert(
      !(await page.locator('#toggle-swot-reaches').isChecked()) &&
        !(await page.locator('#toggle-blind-zones').isChecked()) &&
        !(await page.locator('#toggle-excluded').isChecked()),
      'SWOT reaches, SWOT blind zones and no-go highlighting start OFF'
    );
    const atlasMapPct = await unobstructedMapPct(page);
    assert(atlasMapPct >= 75, `Unobstructed map on default Atlas at 1440x900: ${atlasMapPct}% (>= 75%)`);

    if (tileResponses.length > 0) {
      const okTiles = tileResponses.filter((r) => r.status === 200 || r.status === 204).length;
      assert(okTiles > 0, `Martin same-origin MVT tile proxy returned ${okTiles}/${tileResponses.length} 200/204 tiles`);
    }

    await checkNoRawTranslationKeys(page, 'Atlas EN');
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-01-atlas-en.png', { fullPage: false });

    // 1b. Terrain toggle, cursor telemetry + scale ruler, basemap switcher
    assert(
      (await page.locator('#toggle-terrain').count()) === 1 && (await page.locator('#toggle-terrain').isChecked()),
      '3D terrain layer toggle exists and starts ON'
    );
    assert(await page.locator('#map-telemetry').isVisible(), 'Cursor telemetry strip is visible');
    await page.waitForFunction(
      () => /^\d[\d\u00a0\u202f ,.]*\s(km|m)$/.test((document.getElementById('map-scale-label')?.textContent || '').trim()),
      { timeout: 10000 }
    );
    const scaleLabel = (await page.locator('#map-scale-label').textContent()).trim();
    const scaleRuleW = (await page.locator('#map-scale-rule').boundingBox())?.width || 0;
    assert(
      /^\d[\d\u00a0\u202f ,.]*\s(km|m)$/.test(scaleLabel) && scaleRuleW >= 8 && scaleRuleW <= 100,
      `Scale ruler reads "${scaleLabel}" over ${Math.round(scaleRuleW)} px`
    );
    await page.mouse.move(700, 500);
    await page.waitForFunction(() => /\d+\.\d{4}°/.test(document.getElementById('tele-lat')?.textContent || ''), {
      timeout: 5000,
    });
    const teleLat = (await page.locator('#tele-lat').textContent()).trim();
    const teleLon = (await page.locator('#tele-lon').textContent()).trim();
    assert(/^\d+\.\d{4}° N$/.test(teleLat) && /^\d+\.\d{4}° E$/.test(teleLon), `Cursor telemetry reads ${teleLat} / ${teleLon}`);
    await page.mouse.move(720, 20);
    await page.waitForTimeout(200);
    assert(await isHidden(page, '#map-hover-tooltip'), 'Map hover tooltip hidden when the cursor leaves the map');

    const basemapState = () =>
      page.evaluate(() => ({
        root: document.documentElement.dataset.basemap,
        pressed: [...document.querySelectorAll('[data-basemap-option]')]
          .filter((b) => b.getAttribute('aria-pressed') === 'true')
          .map((b) => b.dataset.basemapOption),
      }));
    const bmStart = await basemapState();
    assert(bmStart.root === 'relief' && bmStart.pressed.join() === 'relief', 'Relief basemap is the pressed default');
    await page.locator('#btn-basemap-satellite').click();
    await page.waitForSelector('html[data-basemap="satellite"]', { state: 'attached', timeout: 5000 });
    const bmSat = await basemapState();
    assert(
      bmSat.pressed.join() === 'satellite' && (await page.locator('#btn-basemap-satellite').getAttribute('aria-pressed')) === 'true',
      'Satellite basemap: html[data-basemap="satellite"] and only its button aria-pressed'
    );
    await page.waitForTimeout(1500);
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-01b-atlas-satellite.png', { fullPage: false });
    await page.locator('#btn-basemap-relief').click();
    await page.waitForSelector('html[data-basemap="relief"]', { state: 'attached', timeout: 5000 });
    const bmBack = await basemapState();
    assert(bmBack.pressed.join() === 'relief', 'Back to the Relief basemap');

    // 2. Layers & Legend popover: each legend row is its layer toggle
    await page.locator('#btn-layers').click();
    assert(!(await isHidden(page, '#layers-popover')), 'Layers popover opens from [Layers]');
    assert(
      (await page.locator('#btn-layers').getAttribute('aria-expanded')) === 'true',
      'Layers trigger reports aria-expanded="true"'
    );
    await page.locator('#toggle-blind-zones').check();
    await page.locator('#toggle-swot-reaches').check();
    await page.waitForTimeout(400);
    assert(
      (await page.locator('#toggle-blind-zones').isChecked()) && (await page.locator('#toggle-swot-reaches').isChecked()),
      'SWOT blind zones & reaches toggled ON from the legend rows'
    );
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-02-layers-swot-on.png', { fullPage: false });
    await page.locator('#toggle-blind-zones').uncheck();
    await page.locator('#toggle-swot-reaches').uncheck();
    await page.keyboard.press('Escape');
    assert(await isHidden(page, '#layers-popover'), 'Escape closes the Layers popover');

    // 3. Filter sheet with active-filter count
    await page.locator('#btn-filters').click();
    assert(!(await isHidden(page, '#filter-sheet')), 'Filter sheet opens on demand');
    await page.locator('#filter-min-power').fill('1');
    await page.locator('#filter-min-power').dispatchEvent('change');
    await page.waitForFunction(() => document.getElementById('filter-count')?.textContent === '1', { timeout: 10000 });
    assert(true, 'Filters trigger shows "1" active filter');
    await page.locator('#btn-reset-filters').click();
    await page.waitForFunction(() => document.getElementById('filter-count')?.classList.contains('hidden'), {
      timeout: 10000,
    });
    assert(true, 'Reset clears the active-filter count');

    // 4. Top Rivers -> river profile drawer
    await page.locator('#btn-rivers').click();
    await page.waitForSelector('#backbone-list .backbone-item', { timeout: 15000 });
    const firstRiver = (await page.locator('#backbone-list .backbone-item-main').first().textContent()).trim();
    assert(!/Backbone #/i.test(firstRiver) && /\p{L}{3,}/u.test(firstRiver), `Top Rivers uses human labels ("${firstRiver}")`);
    await page.locator('#backbone-list .backbone-item').first().click();
    await page.waitForFunction(() => !document.getElementById('cad-plane').classList.contains('hidden'), { timeout: 15000 });
    await page.waitForSelector('#cad-svg .cad-step-hit', { timeout: 15000 });
    await page.waitForTimeout(1500);
    const cadMeta = (await page.locator('#cad-backbone-meta').textContent()).trim();
    assert(
      /\b1 cascade step\b|\b\d+ cascade steps\b/.test(cadMeta) && !/\b1 cascade steps\b/.test(cadMeta),
      `River profile meta uses correct step grammar ("${cadMeta}")`
    );
    const tickLabels = await page.locator('#cad-svg text').allTextContents();
    const numericTicks = tickLabels.map((s) => s.replace(/,/g, '')).filter((s) => /^\d+(\.\d+)?$/.test(s));
    assert(
      numericTicks.length >= 4 && numericTicks.every((s) => !/\.\d*[1-9]\d*$/.test(s) || /\.5$/.test(s)),
      `River profile axis ticks are rounded (${numericTicks.slice(0, 6).join(', ')}...)`
    );
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-03-river-profile.png', { fullPage: false });

    // 5. Cascade step -> Site Passport (filter sheet auto-collapses)
    await page.locator('#btn-filters').click();
    assert(!(await isHidden(page, '#filter-sheet')), 'Filter sheet re-opened before selecting a site');
    await page.locator('#cad-svg .cad-step-hit').first().click({ force: true });
    await page.waitForFunction(() => !document.getElementById('passport-drawer').classList.contains('hidden'), {
      timeout: 15000,
    });
    await page.waitForTimeout(1200);
    assert(await isHidden(page, '#filter-sheet'), 'Filter sheet auto-collapses when the passport opens');

    const passportTitle = (await page.locator('#passport-title').textContent()).trim();
    const passportId = (await page.locator('#passport-id').textContent()).trim();
    assert(
      passportTitle.length > 3 && !passportTitle.includes(':') && !/^(max|min|strict)_/.test(passportTitle),
      `Passport heading is human-readable ("${passportTitle}")`
    );
    assert(passportId.includes(':'), `Raw site ID lives in the metadata chip ("${passportId}")`);
    const kpiLabels = await page.locator('#passport-kpis .kpi-tile-label').allTextContents();
    assert(
      kpiLabels.length === 4 && kpiLabels.some((l) => /LCOE/.test(l)),
      `4 headline KPI tiles incl. LCOE (${kpiLabels.join(' | ')})`
    );
    const tabNames = await page.locator('.passport-tabs .tab-btn').allTextContents();
    assert(tabNames.length === 3, `Passport has 3 tabs (${tabNames.map((s) => s.trim()).join(' | ')})`);
    const primaryText = (await page.locator('#btn-passport-primary').textContent()).trim();
    assert(
      (await page.locator('#btn-passport-primary').isVisible()) && /Promote to OpenEgiz Twin|Open Live Twin/.test(primaryText),
      `Sticky primary CTA visible ("${primaryText}")`
    );
    assert(
      (await page.locator('#btn-passport-fly').textContent()).trim() === 'Focus on Map',
      'Secondary action reads "Focus on Map"'
    );
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-04-passport-overview.png', { fullPage: false });

    await page.locator('#btn-close-cad').click();
    assert(await isHidden(page, '#cad-plane'), 'River profile drawer closes with ×');
    const passportMapPct = await unobstructedMapPct(page);
    assert(passportMapPct >= 60, `Unobstructed map with passport open at 1440x900: ${passportMapPct}% (>= 60%)`);
    await page.locator('#btn-passport-backbone').click();
    await page.waitForFunction(() => !document.getElementById('cad-plane').classList.contains('hidden'), { timeout: 15000 });
    assert(
      (await page.locator('#btn-passport-backbone').getAttribute('aria-expanded')) === 'true',
      'Passport "River Profile" re-opens the drawer'
    );

    // 6a. 3D Cutaway & What-If
    await page.locator('.passport-tabs .tab-btn[data-tab="cutaway"]').click();
    await page.waitForSelector('[data-testid="passport-engineering-suite"]', { timeout: 15000 });
    await page.waitForSelector('#eng-cutaway-viewport canvas', { timeout: 15000 });
    await page.waitForSelector('#eng-hydrograph-host svg', { timeout: 10000 });
    await page.waitForSelector('#eng-hq-host svg', { timeout: 10000 });
    await page.waitForTimeout(1000);

    const cutawayBox = await page.locator('#eng-cutaway-viewport canvas').first().boundingBox();
    assert(
      cutawayBox && cutawayBox.width > 120 && cutawayBox.height > 100,
      `Three.js 3D cutaway canvas rendered (${Math.round(cutawayBox?.width || 0)}x${Math.round(cutawayBox?.height || 0)})`
    );

    const normalEnergy = (await page.locator('#wkpi-energy').textContent()).trim();
    const normalLcoe = (await page.locator('#wkpi-lcoe').textContent()).trim();
    assert(normalEnergy !== '—' && normalLcoe !== '—', `What-If KPIs computed in Normal mode (Energy=${normalEnergy}, LCOE=${normalLcoe})`);

    await page.locator('.scen-btn[data-scenario="drought_30"]').click();
    await page.waitForTimeout(300);
    const droughtEnergy = (await page.locator('#wkpi-energy').textContent()).trim();
    const droughtLcoe = (await page.locator('#wkpi-lcoe').textContent()).trim();
    assert(
      droughtEnergy !== normalEnergy || droughtLcoe !== normalLcoe,
      `Drought -30% updates What-If outputs live (Energy=${droughtEnergy}, LCOE=${droughtLcoe})`
    );

    await page.locator('.scen-btn[data-scenario="wet_25"]').click();
    await page.waitForTimeout(300);
    const wetEnergy = (await page.locator('#wkpi-energy').textContent()).trim();
    assert(wetEnergy !== droughtEnergy, `Wet +25% updates What-If outputs live (Energy=${wetEnergy})`);

    await page.locator('.scen-btn[data-scenario="normal"]').click();
    await page.waitForTimeout(200);
    const lcoeBeforeSlider = (await page.locator('#wkpi-lcoe').textContent()).trim();
    await page.locator('#slider-capex').evaluate((el) => {
      el.value = '4800';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForTimeout(200);
    const lcoeAfterSlider = (await page.locator('#wkpi-lcoe').textContent()).trim();
    assert(lcoeAfterSlider !== lcoeBeforeSlider, `What-If CAPEX slider updates LCOE live (${lcoeBeforeSlider} -> ${lcoeAfterSlider})`);
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-05-passport-cutaway-whatif.png', { fullPage: false });

    // 6a'. Expanded cutaway dialog: camera presets, shared scenario, engineering callouts
    await page.locator('#btn-expand-cutaway').click();
    await page.waitForFunction(() => document.getElementById('cutaway-modal')?.open === true, { timeout: 5000 });
    await page.waitForSelector('#cutaway-modal-canvas canvas', { timeout: 15000 });
    const theaterBox = await page.locator('#cutaway-modal-canvas canvas').first().boundingBox();
    assert(
      theaterBox && theaterBox.width > 600 && theaterBox.height > 300,
      `Expanded cutaway opens as a modal dialog (${Math.round(theaterBox?.width || 0)}x${Math.round(theaterBox?.height || 0)} canvas)`
    );
    await page.locator('#cutaway-modal [data-cam-preset="turbine"]').click();
    assert(
      (await page.locator('#cutaway-modal [data-cam-preset="turbine"]').getAttribute('aria-pressed')) === 'true',
      'Dialog camera preset "Turbine bay" is pressed'
    );
    await page.locator('.theater-scen-btn[data-theater-scenario="drought_30"]').click();
    await page.waitForTimeout(300);
    const scenSync = await page.evaluate(() => ({
      theater: document.querySelector('.theater-scen-btn.active')?.dataset.theaterScenario,
      passport: document.querySelector('.scen-btn.active')?.dataset.scenario,
      ecoTheater: document.getElementById('cutaway-modal-eco')?.textContent.trim(),
      ecoPassport: document.getElementById('eng-eco-badge')?.textContent.trim(),
    }));
    assert(
      scenSync.theater === 'drought_30' && scenSync.passport === 'drought_30' && scenSync.ecoTheater === scenSync.ecoPassport,
      `Dialog Drought -30% also activates the passport scenario (${scenSync.passport}, eco "${scenSync.ecoTheater}")`
    );
    const theaterMode = await page.evaluate(() => (document.querySelector('#cutaway-modal-canvas canvas') ? 'mounted' : 'none'));
    const pinStart = Date.now();
    await page.waitForFunction(() => document.querySelectorAll('#cutaway-modal-callouts .callout-pin').length >= 3, {
      timeout: 10000,
    });
    const pinStats = await page.evaluate(() => {
      const pins = [...document.querySelectorAll('#cutaway-modal-callouts .callout-pin')];
      return {
        total: pins.length,
        visible: pins.filter((p) => !p.classList.contains('is-hidden')).length,
        values: pins.map((p) => p.querySelector('.callout-val')?.textContent || ''),
      };
    });
    assert(
      pinStats.total >= 3 && pinStats.values.every((v) => /\d/.test(v) || v === '—'),
      `Engineering callout pins placed (${pinStats.total} pins, ${pinStats.visible} in view, ${Date.now() - pinStart} ms, ${theaterMode}: ${pinStats.values.join(' | ')})`
    );
    const readoutRows = await page.locator('#cutaway-modal-readouts dt').count();
    assert(readoutRows === 8, `Dialog readouts list ${readoutRows} engineering values`);
    await checkNoRawTranslationKeys(page, 'Cutaway dialog');
    await page.waitForTimeout(800);
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-05b-cutaway-theater.png', { fullPage: false });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('cutaway-modal')?.open === false, { timeout: 5000 });
    const afterClose = await page.evaluate(() => ({
      focus: document.activeElement?.id || '',
      canvases: document.querySelectorAll('#cutaway-modal-canvas canvas').length,
      passportOpen: !document.getElementById('passport-drawer').classList.contains('hidden'),
    }));
    assert(
      afterClose.focus === 'btn-expand-cutaway' && afterClose.canvases === 0 && afterClose.passportOpen,
      `Escape closes the dialog, frees its canvas, keeps the passport and returns focus to Expand (${JSON.stringify(afterClose)})`
    );
    await page.locator('.scen-btn[data-scenario="normal"]').click();
    await page.waitForTimeout(200);
    assert(
      (await page.locator('.theater-scen-btn[data-theater-scenario="normal"]').getAttribute('aria-pressed')) === 'true',
      'Passport Normal scenario restored and mirrored into the dialog buttons'
    );

    // 6b. Digital Twin tab renders status content
    await page.locator('.passport-tabs .tab-btn[data-tab="twin"]').click();
    await page.waitForFunction(() => (document.getElementById('passport-panel-twin')?.textContent || '').trim().length > 20, {
      timeout: 15000,
    });
    assert(
      (await page.locator('#passport-panel-twin #btn-promote-twin').count()) === 0,
      'Digital Twin tab renders without a duplicate promote button'
    );

    // 6c. Overview: SWOT & Validation accordion
    await page.locator('.passport-tabs .tab-btn[data-tab="core"]').click();
    const accordionCount = await page.locator('#passport-panel-core details.spec-accordion').count();
    assert(accordionCount >= 3, `Overview collapses specs into ${accordionCount} accordions`);
    await page.locator('#passport-swot-details > summary').click();
    await page.waitForTimeout(300);
    const swotText = (await page.locator('#passport-panel-swot').textContent()).trim();
    assert(swotText.length > 20, `SWOT & Validation accordion rendered (${swotText.slice(0, 50)}...)`);

    // 7. Validation view
    await page.locator('.top-nav .nav-btn[data-view="validation"]').click();
    await page.waitForSelector('#view-validation .val-table tbody tr', { timeout: 15000 });
    await page.waitForTimeout(600);
    assert(await isHidden(page, '#view-atlas'), 'Validation view shows no Atlas chrome');
    const valSvgCount = await page.locator('#view-validation svg.val-scatter-svg').count();
    const valRowCount = await page.locator('#view-validation tbody tr').count();
    const statCards = await page.locator('#view-validation .val-plot-card .val-stats').count();
    assert(valSvgCount === 3 && statCards === 3, `Validation: 3 scatter cards with merged MAE/Bias/MAPE/R² headers`);
    assert(valRowCount >= 10, `Validation lists ${valRowCount} plant rows`);
    const tableTop = (await page.locator('#view-validation .val-table').boundingBox())?.y ?? 9999;
    assert(tableTop < 900, `Residuals table starts above the fold (y=${Math.round(tableTop)})`);
    const valText = await page.locator('#view-validation').textContent();
    assert(!/-9999|sentinel/i.test(valText), 'No raw -9999 sentinel jargon in the Validation view');
    await checkNoRawTranslationKeys(page, 'Validation EN');
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-06-validation-lab.png', { fullPage: false });

    await page.locator('#view-validation tbody tr').first().click();
    await page.waitForFunction(
      () =>
        !document.getElementById('view-atlas').classList.contains('hidden') &&
        !document.getElementById('passport-drawer').classList.contains('hidden') &&
        (document.getElementById('passport-badge')?.className || '').includes('existing'),
      { timeout: 15000 }
    );
    const plantTitle = (await page.locator('#passport-title').textContent()).trim();
    assert(plantTitle.length > 0, `Validation row opens the plant on the Atlas ("${plantTitle}")`);

    // 8. Twins view
    await page.locator('.top-nav .nav-btn[data-view="twins"]').click();
    await page.waitForSelector('#view-twins .twin-table, #view-twins .twin-feedback', { timeout: 20000 });
    await page.waitForTimeout(500);
    const twinsText = await page.locator('#view-twins').textContent();
    assert(!/Mosquitto|Telegraf/.test(twinsText), 'Twins view has no infrastructure stack prose');
    assert((await page.locator('#view-twins a', { hasText: 'Open in Grafana' }).count()) === 0, 'No duplicate global Grafana primary button');
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-07-twins.png', { fullPage: false });
    const viewOnAtlas = page.locator('#view-twins .twin-view-atlas');
    if ((await viewOnAtlas.count()) > 0) {
      const names = await page.locator('#view-twins .twin-row-name').allTextContents();
      assert(names.every((n) => !/max_sustainable_energy:|org\.openegiz/.test(n)), `Twin titles are human-readable (${names[0]})`);
      await viewOnAtlas.first().click();
      await page.waitForFunction(
        () =>
          !document.getElementById('view-atlas').classList.contains('hidden') &&
          !document.getElementById('passport-drawer').classList.contains('hidden'),
        { timeout: 15000 }
      );
      assert(true, 'Twins "View on Atlas" returns to the Atlas with the passport open');
    } else {
      console.log('  skip Twins "View on Atlas" (no active twins in this stack)');
      await page.locator('.top-nav .nav-btn[data-view="atlas"]').click();
    }

    // Reset to a calm Kazakhstan overview before the KZ screenshot
    await page.locator('#btn-close-passport').click();
    if (!(await isHidden(page, '#cad-plane'))) await page.locator('#btn-close-cad').click();
    await page.locator('#btn-cam-kz').click();
    await page.waitForTimeout(1200);

    // 9. EN -> KZ
    await page.locator('.lang-btn[data-lang="kz"]').click();
    await page.waitForTimeout(600);
    const kzNavVal = (await page.locator('.nav-btn[data-view="validation"]').textContent()).trim();
    const kzFilters = (await page.locator('#btn-filters').textContent()).trim();
    assert(
      /[А-Яа-яӘәҒғҚқҢңӨөҰұҮүҺһІі]/.test(kzNavVal) && /[А-Яа-яӘәҒғҚқҢңӨөҰұҮүҺһІі]/.test(kzFilters),
      `KZ language switch translated UI chrome ("${kzNavVal}", "${kzFilters}")`
    );
    await checkNoRawTranslationKeys(page, 'Atlas KZ');
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-08-atlas-kz.png', { fullPage: false });
    await page.locator('.lang-btn[data-lang="en"]').click();
    await page.waitForTimeout(300);
    const enNavVal = (await page.locator('.nav-btn[data-view="validation"]').textContent()).trim();
    assert(enNavVal.includes('Validation'), `EN language restore verified ("${enNavVal}")`);
    await context.close();

    // 10. 1024x768 narrow viewport (fresh browser: SwiftShader WebGL is not reliably
    //     reusable after the long 1440 session with MapLibre + Three.js contexts)
    await browser.close();
    browser = await launchChromium(WEBGL_ARGS);
    const narrowCtx = await browser.newContext({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1 });
    const narrow = await openPortal(narrowCtx, pageErrors, consoleErrors);
    const narrowAtlasPct = await unobstructedMapPct(narrow);
    assert(narrowAtlasPct >= 75, `Unobstructed map on default Atlas at 1024x768: ${narrowAtlasPct}%`);
    await saveScreenshot(narrow, SCREENSHOT_DIR, 'hydro-09-atlas-narrow-1024.png', { fullPage: false });
    await narrow.locator('#btn-filters').click();
    await narrow.evaluate(async () => {
      const resp = await fetch('/api/sites?limit=1');
      const data = await resp.json();
      await window.HydroPortal.selectSite(data.sites[0].site_id);
    });
    await narrow.waitForTimeout(2000);
    assert(await isHidden(narrow, '#filter-sheet'), '1024x768: filter sheet collapses when the passport opens');
    const narrowPassportPct = await unobstructedMapPct(narrow);
    assert(narrowPassportPct >= 55, `Unobstructed map with passport open at 1024x768: ${narrowPassportPct}% (>= 55%)`);
    await saveScreenshot(narrow, SCREENSHOT_DIR, 'hydro-10-passport-narrow-1024.png', { fullPage: false });
    await narrowCtx.close();

    // Zero uncaught console or page errors
    assert(pageErrors.length === 0, `Zero uncaught page errors${pageErrors.length ? `: ${pageErrors.join(' | ')}` : ''}`);
    assert(consoleErrors.length === 0, `Zero console errors${consoleErrors.length ? `: ${consoleErrors.join(' | ')}` : ''}`);

    console.log('\nHydro Portal Playwright E2E passed.');
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error(`\nHydro Portal Playwright E2E FAILED:\n${err.stack || err}`);
  process.exit(1);
});
