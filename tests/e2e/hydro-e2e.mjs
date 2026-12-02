#!/usr/bin/env node
/**
 * Playwright headless browser E2E test suite for the OpenEgiz Hydro Portal (#91).
 *
 * Verifies against a live running Hydro Portal:
 *   1. Zero uncaught console or page errors on load; 3D MapLibre canvas + Martin
 *      MVT tiles + permanently visible lower CAD longitudinal river profile.
 *   2. SWOT Reaches and SWOT Blind Zone hatching toggles work cleanly.
 *   3. Clicking a Candidate Site opens the Site Passport, renders the interactive
 *      Three.js 3D gorge cutaway canvas, logarithmic H-Q chart, and 12-month
 *      What-If hydrograph; toggling Normal / Drought -30% / Wet +25% and moving
 *      economic sliders updates computed outputs live.
 *   4. Site Passport SWOT tab displays SWOT status / Blind Zone badge.
 *   5. 68-Plant Validation Lab displays benchmark metrics, scatter plots, and
 *      clickable plant entries that fly to the Existing Plant on the Atlas.
 *   6. EN <-> KZ language switcher translates visible UI chrome with zero raw
 *      translation keys.
 *   7. Saves deterministic screenshots to SCREENSHOT_DIR for visual QA.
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
  /\b(?:app|nav|profile|stats|filter|basin|camera|legend|cad|passport|ext|cutaway|whatif|hq|swot|val|twin|status|unit|turbine)\.[a-z][a-z0-9_]+\b/;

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

async function run() {
  console.log(`Hydro Portal URL:   ${HYDRO_PORTAL_URL}`);
  console.log(`Screenshot dir:     ${SCREENSHOT_DIR}`);

  const browser = await launchChromium([
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
  ]);

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();

  const pageErrors = [];
  const consoleErrors = [];
  const tileResponses = [];

  page.on('pageerror', (err) => {
    pageErrors.push(err.message || String(err));
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('response', (resp) => {
    if (resp.url().includes('/api/tiles/')) {
      tileResponses.push({ url: resp.url(), status: resp.status() });
    }
  });

  try {
    // 1. Load Hydro Portal & verify 3D Map + Martin tiles + CAD profile
    await page.goto(HYDRO_PORTAL_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(
      () => {
        const el = document.getElementById('kpi-segments');
        return el && el.textContent && el.textContent.trim() !== '—' && el.textContent.trim() !== '';
      },
      { timeout: 30000 }
    );
    await page.waitForSelector('#backbone-list button, #backbone-list .backbone-item', { timeout: 20000 });
    await page.waitForSelector('#cad-svg path, #cad-svg rect', { timeout: 20000 });
    await page.waitForTimeout(2000);

    const kpiSegments = (await page.locator('#kpi-segments').textContent()).trim();
    const kpiPlants = (await page.locator('#kpi-plants').textContent()).trim();
    const tileBadge = (await page.locator('#tile-mode-badge').textContent()).trim();
    assert(kpiSegments !== '—' && kpiSegments.length > 0, `KPI River Segments populated (${kpiSegments})`);
    assert(kpiPlants !== '—' && kpiPlants.length > 0, `KPI Existing Plants populated (${kpiPlants})`);
    assert(tileBadge.length > 0, `Tile mode badge visible (${tileBadge})`);

    const mapCanvasBox = await page.locator('#map-canvas canvas').first().boundingBox();
    assert(
      mapCanvasBox && mapCanvasBox.width > 300 && mapCanvasBox.height > 200,
      `3D MapLibre canvas rendered (${Math.round(mapCanvasBox?.width || 0)}x${Math.round(mapCanvasBox?.height || 0)})`
    );

    const cadBox = await page.locator('#cad-svg').boundingBox();
    const cadElements = await page.locator('#cad-svg path, #cad-svg rect').count();
    assert(
      cadBox && cadBox.width > 300 && cadBox.height > 80 && cadElements > 0,
      `Permanent lower CAD longitudinal profile rendered (${cadElements} SVG primitives)`
    );

    if (tileResponses.length > 0) {
      const okTiles = tileResponses.filter((r) => r.status === 200 || r.status === 204).length;
      assert(okTiles > 0, `Martin same-origin MVT tile proxy returned ${okTiles}/${tileResponses.length} 200/204 tiles`);
    }

    await checkNoRawTranslationKeys(page, 'Atlas EN');
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-01-atlas-en.png', { fullPage: false });

    // 2. Toggle SWOT Reaches & SWOT Blind Zones cleanly
    const swotReachesToggle = page.locator('#toggle-swot-reaches');
    const blindZonesToggle = page.locator('#toggle-blind-zones');
    assert(await swotReachesToggle.isChecked(), 'SWOT Reaches toggle starts checked');
    assert(await blindZonesToggle.isChecked(), 'SWOT Blind Zones toggle starts checked');
    await swotReachesToggle.uncheck();
    await blindZonesToggle.uncheck();
    await page.waitForTimeout(300);
    await swotReachesToggle.check();
    await blindZonesToggle.check();
    await page.waitForTimeout(300);
    assert((await swotReachesToggle.isChecked()) && (await blindZonesToggle.isChecked()), 'SWOT Reaches & Blind Zone hatching toggle cleanly');

    // 3. Open a Candidate Site Passport via CAD cascade step (or HydroPortal API fallback)
    const cadStep = page.locator('#cad-svg [data-site-id]').first();
    if ((await cadStep.count()) > 0) {
      await cadStep.click({ force: true });
    } else {
      await page.evaluate(async () => {
        const resp = await fetch('/api/sites?limit=1');
        const data = await resp.json();
        if (data.sites && data.sites[0] && window.HydroPortal?.selectSite) {
          window.HydroPortal.selectSite(data.sites[0].site_id);
        }
      });
    }

    await page.waitForFunction(
      () => {
        const d = document.getElementById('passport-drawer');
        return d && !d.classList.contains('hidden');
      },
      { timeout: 15000 }
    );
    const passportTitle = (await page.locator('#passport-title').textContent()).trim();
    assert(passportTitle && passportTitle !== '—', `Site Passport opened (${passportTitle})`);

    // 4. Open 3D Cutaway & What-If tab, verify Three.js canvas + H-Q + Hydrograph + live What-If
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
    assert(
      lcoeAfterSlider !== lcoeBeforeSlider,
      `What-If CAPEX slider updates LCOE live (${lcoeBeforeSlider} -> ${lcoeAfterSlider})`
    );

    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-02-passport-cutaway-whatif.png', { fullPage: false });

    // 5. Site Passport SWOT tab displays SWOT status / Blind Zone badge
    await page.locator('.passport-tabs .tab-btn[data-tab="swot"]').click();
    await page.waitForTimeout(400);
    const swotTabText = (await page.locator('#passport-panel-swot').textContent()).trim();
    const hasSwotPlaceholder = (await page.locator('#passport-panel-swot .ext-placeholder').count()) > 0;
    assert(
      swotTabText.length > 20 && !hasSwotPlaceholder,
      `Site Passport SWOT tab rendered status / Blind Zone badge (${swotTabText.slice(0, 60)}...)`
    );

    // 6. Open 68-Plant Validation Lab
    await page.locator('.top-nav .nav-btn[data-view="validation"]').click();
    await page.waitForFunction(
      () => {
        const el = document.getElementById('view-validation');
        return el && !el.classList.contains('hidden');
      },
      { timeout: 15000 }
    );
    await page.waitForSelector('#view-validation svg', { timeout: 15000 });
    await page.waitForTimeout(800);

    const valSvgCount = await page.locator('#view-validation svg').count();
    const valRowCount = await page.locator('#view-validation tbody tr, #view-validation [data-plant-id]').count();
    assert(valSvgCount >= 2, `68-Plant Validation Lab rendered ${valSvgCount} scatter plot SVGs`);
    assert(valRowCount >= 10, `68-Plant Validation Lab lists ${valRowCount} plant entries`);
    await checkNoRawTranslationKeys(page, 'Validation Lab EN');
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-03-validation-lab.png', { fullPage: false });

    // Click a plant entry in Validation Lab -> returns to Atlas & opens Existing Plant passport
    const firstPlantBtn = page.locator('#view-validation [data-plant-id], #view-validation tbody tr').first();
    await firstPlantBtn.click();
    await page.waitForFunction(
      () => {
        const atlas = document.getElementById('view-atlas');
        const drawer = document.getElementById('passport-drawer');
        return atlas && !atlas.classList.contains('hidden') && drawer && !drawer.classList.contains('hidden');
      },
      { timeout: 15000 }
    );
    const plantPassportTitle = (await page.locator('#passport-title').textContent()).trim();
    assert(plantPassportTitle.length > 0, `Clicking Validation Lab plant flies to Atlas & opens passport (${plantPassportTitle})`);

    // Close passport and reset camera to Kazakhstan overview before KZ screenshot
    await page.locator('#btn-close-passport').click();
    await page.locator('#btn-cam-kz').click();
    await page.waitForTimeout(800);

    // 7. Switch EN -> KZ and verify clean Kazakh translation with zero raw keys
    await page.locator('.lang-btn[data-lang="kz"]').click();
    await page.waitForTimeout(600);
    const kzSubtitle = (await page.locator('.brand-subtitle').textContent()).trim();
    const kzNavVal = (await page.locator('.nav-btn[data-view="validation"]').textContent()).trim();
    assert(
      /[А-Яа-яӘәҒғҚқҢңӨөҰұҮүҺһІі]/.test(kzSubtitle) && /[А-Яа-яӘәҒғҚқҢңӨөҰұҮүҺһІі]/.test(kzNavVal),
      `KZ language switch translated UI chrome ("${kzNavVal}")`
    );
    await checkNoRawTranslationKeys(page, 'Atlas KZ');
    await saveScreenshot(page, SCREENSHOT_DIR, 'hydro-04-atlas-kz.png', { fullPage: false });

    // Switch back to EN
    await page.locator('.lang-btn[data-lang="en"]').click();
    await page.waitForTimeout(300);
    const enNavVal = (await page.locator('.nav-btn[data-view="validation"]').textContent()).trim();
    assert(enNavVal.includes('Validation'), `EN language restore verified ("${enNavVal}")`);

    // 8. Assert zero uncaught console or page errors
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
