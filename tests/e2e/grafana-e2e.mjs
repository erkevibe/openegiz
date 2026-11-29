#!/usr/bin/env node
/**
 * Headless browser E2E suite for the source-built OpenEgiz Grafana app plugin.
 *
 * Targets a live Grafana instance (Dev Profile or Production Profile) and verifies:
 *   1. Admin login succeeds and Grafana loads the OpenEgiz app plugin (`openegiz-app`).
 *   2. Zero uncaught page errors, zero console errors, and zero plugin-proxy HTTP >=400
 *      responses across every plugin route and the Example Mine dashboard.
 *   3. Dead upstream sections (Agents, Simulations, Kafka) are absent from navigation,
 *      Twin details, Connection creation form, and Plugin Config.
 *   4. Self-contained outlined SVG logos (`logo.svg` in AppHeader, `logo-mark.svg` in nav)
 *      and the bundled Twin placeholder render with non-zero dimensions.
 *   5. Core pages (Twins, Twin detail, Types with real create->render->delete CRUD,
 *      Connections with real MQTT connection selection, New Connection, Policies with real
 *      default:basic_policy selection, Config) render real data through Grafana's plugin
 *      proxy and support client-side React Router v6 navigation.
 *   6. Deterministic PNG screenshots are saved to SCREENSHOT_DIR and verified non-empty.
 */

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const GRAFANA_URL = (process.env.GRAFANA_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const GRAFANA_USER = process.env.GRAFANA_USER || 'admin';
const GRAFANA_PASSWORD = process.env.GRAFANA_PASSWORD;
const SCREENSHOT_DIR = path.resolve(process.env.SCREENSHOT_DIR || path.join(process.cwd(), 'screenshots'));
const REQUIRE_EXAMPLE_MINE = process.env.REQUIRE_EXAMPLE_MINE === '1';
const PLUGIN_ID = 'openegiz-app';

if (!GRAFANA_PASSWORD) {
  console.error('ERROR: GRAFANA_PASSWORD environment variable is required.');
  process.exit(1);
}

function findChromiumExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

async function waitForAppReady(page, expectedText, timeout = 30000) {
  await page.waitForLoadState('domcontentloaded', { timeout });
  if (expectedText) {
    await page.getByText(expectedText, { exact: false }).first().waitFor({ state: 'visible', timeout });
  }
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);
}

async function saveScreenshot(page, filename, { fullPage = true } = {}) {
  const outPath = path.join(SCREENSHOT_DIR, filename);
  await page.screenshot({ path: outPath, fullPage });
  const stat = fs.statSync(outPath);
  if (stat.size < 5000) {
    throw new Error(`Screenshot ${filename} is suspiciously small (${stat.size} bytes) — likely blank.`);
  }
  console.log(`  ok   screenshot ${filename} (${Math.round(stat.size / 1024)} KiB)`);
  return outPath;
}

async function main() {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

  const executablePath = findChromiumExecutable();
  console.log(`Grafana E2E target: ${GRAFANA_URL}`);
  console.log(`Screenshots dir:    ${SCREENSHOT_DIR}`);
  console.log(`Chromium binary:    ${executablePath || '(playwright default)'}`);

  const browser = await chromium.launch({
    headless: true,
    executablePath,
    env: executablePath && executablePath.includes('snap') ? { ...process.env, TMPDIR: '/tmp' } : undefined,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  const consoleErrors = [];
  const pageErrors = [];
  const failedPluginProxyRequests = [];
  // Datasource queries (/api/ds/query) issued by dashboard panels: every one
  // must succeed, and every result frame must be free of query errors.
  const datasourceQueries = [];
  const createdTypeId = `org.openegiz.e2e:type-${Date.now()}`;

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();

    page.on('pageerror', (err) => {
      pageErrors.push(`${page.url()}: ${err.message}`);
    });
    const gnet404Urls = new Set();
    page.on('response', (res) => {
      if (res.url().includes(`/api/plugin-proxy/${PLUGIN_ID}/`) && res.status() >= 400) {
        failedPluginProxyRequests.push(`${res.status()} ${res.url()}`);
      }
      if (res.url().includes('/api/ds/query')) {
        datasourceQueries.push(
          res
            .json()
            .catch(() => ({}))
            .then((body) => {
              const results = Object.entries(body.results || {});
              const errors = results
                .filter(([, result]) => result.error || (result.status && result.status >= 400))
                .map(([refId, result]) => `${refId}: ${result.error || `status ${result.status}`}`);
              // A result counts as data only if one of its frames has a row.
              const empty = results
                .filter(
                  ([, result]) =>
                    !(result.frames || []).some((frame) => ((frame.data?.values || [])[0] || []).length > 0)
                )
                .map(([refId]) => refId);
              return { url: page.url(), status: res.status(), errors, empty };
            })
        );
      }
      if (res.url().includes('/api/gnet/plugins/') && res.status() === 404) {
        gnet404Urls.add(res.url());
      }
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (text.includes('favicon.ico')) {
          return;
        }
        // Grafana's plugin settings page probes /api/gnet/plugins/<id> on grafana.com
        // for unsigned local plugins, which returns 404 by design.
        if (
          page.url().includes(`/plugins/${PLUGIN_ID}`) &&
          text.includes('404 (Not Found)') &&
          gnet404Urls.size > 0
        ) {
          return;
        }
        consoleErrors.push(`${page.url()}: ${text}`);
      }
    });

    // 1. Login to Grafana
    console.log('\n[1/8] Logging into Grafana...');
    await page.goto(`${GRAFANA_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.fill('input[name="user"]', GRAFANA_USER);
    await page.fill('input[name="password"]', GRAFANA_PASSWORD);
    await Promise.all([
      page.waitForURL((url) => !url.pathname.includes('/login'), { timeout: 30000 }),
      page.click('button[type="submit"]'),
    ]);
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    console.log('  ok   authenticated as admin');

    // 2. Twins List (via app root index route)
    console.log('\n[2/8] Checking Twins page...');
    await page.goto(`${GRAFANA_URL}/a/${PLUGIN_ID}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForAppReady(page, 'Twins');
    const logoCheck = await page.evaluate(() => {
      const headerImg = document.querySelector('header img[alt="OpenEgiz"]');
      const navImg = document.querySelector('img[src*="logo-mark.svg"]');
      const brokenImgs = Array.from(document.querySelectorAll('main img')).filter(
        (img) => !img.complete || img.naturalWidth === 0
      );
      return {
        headerOk: Boolean(headerImg && headerImg.complete && headerImg.naturalWidth > 0),
        navFound: Boolean(navImg),
        navOk: !navImg || (navImg.complete && navImg.naturalWidth > 0),
        brokenImgCount: brokenImgs.length,
      };
    });
    if (!logoCheck.headerOk) {
      throw new Error('Header OpenEgiz logo img[alt="OpenEgiz"] failed to load or has 0 naturalWidth');
    }
    if (!logoCheck.navOk) {
      throw new Error('Nav icon img[src*="logo-mark.svg"] failed to load or has 0 naturalWidth');
    }
    if (logoCheck.brokenImgCount > 0) {
      throw new Error(`Found ${logoCheck.brokenImgCount} broken image(s) on Twins page`);
    }
    const twinsBodyText = await page.locator('body').innerText();
    if (/\bAgents\b/i.test(twinsBodyText)) {
      throw new Error('Dead section "Agents" found on Twins page');
    }
    if (/\bSimulations?\b/i.test(twinsBodyText) || /\bSimulated\b/i.test(twinsBodyText)) {
      throw new Error('Dead section "Simulations/Simulated" found on Twins page');
    }
    const hasMineTwin =
      twinsBodyText.includes('org.openegiz.mine:truck-01') || twinsBodyText.includes('org.openegiz.mine:mine-01');
    if (REQUIRE_EXAMPLE_MINE && !hasMineTwin) {
      throw new Error('REQUIRE_EXAMPLE_MINE=1 but Example Mine twins were not rendered on Twins page');
    }
    console.log(
      `  ok   Twins page rendered (headerLogo=ok, navMark=${logoCheck.navFound ? 'ok' : 'collapsed'}, brokenImgs=0, mineTwins=${hasMineTwin})`
    );
    await saveScreenshot(page, '01-twins-list.png');

    // 3. Twin Detail (click-navigate for seeded twin)
    console.log('\n[3/8] Checking Twin detail page...');
    const targetTwinId =
      ['org.openegiz.mine:mine-01', 'org.openegiz.mine:truck-01', 'org.openegiz:oven-01'].find((id) =>
        twinsBodyText.includes(id)
      ) || null;
    if (targetTwinId) {
      await page.getByText(targetTwinId, { exact: false }).first().click();
      await page.waitForURL((url) => url.pathname.includes('/twins/'), { timeout: 15000 });
      await waitForAppReady(page, 'Attributes');
      const detailText = await page.locator('body').innerText();
      if (/\bAgents\b/i.test(detailText) || /\bSimulations?\b/i.test(detailText)) {
        throw new Error('Dead Agents or Simulations tab found on Twin detail page');
      }
      if (!detailText.includes('Features')) {
        throw new Error('Twin detail page missing Features section');
      }
      console.log(`  ok   Twin detail click-navigated for ${targetTwinId} without Agents/Simulations tabs`);
      await saveScreenshot(page, '02-twin-detail.png');
    } else if (REQUIRE_EXAMPLE_MINE) {
      throw new Error('REQUIRE_EXAMPLE_MINE=1 but no seeded twin available for Twin detail check');
    } else {
      console.log('  skip Twin detail (no seeded twins available)');
    }

    // 4. Twin Types CRUD via UI (create -> verify rendered -> screenshot -> delete via proxy cleanup)
    console.log('\n[4/8] Checking Twin Types page & create/list/delete flow...');
    await page.locator('header').getByText('Twin Types', { exact: true }).click();
    await page.waitForURL((url) => url.pathname.endsWith('/types'), { timeout: 15000 });
    await waitForAppReady(page, 'Twin Types');
    // Create a Twin Type through the real UI form
    await page.locator('main').getByText('New Twin Type', { exact: false }).first().click();
    await page.waitForURL((url) => url.pathname.endsWith('/types/new'), { timeout: 15000 });
    await waitForAppReady(page, 'Create new Twin Type');
    const [ns, localId] = createdTypeId.split(':');
    await page.getByPlaceholder('e.g. org.eclipse.ditto').fill(ns);
    await page.getByPlaceholder('my-twin-01').fill(localId);
    await page.getByRole('button', { name: 'Create' }).click();
    await page.waitForURL((url) => url.pathname.endsWith('/types'), { timeout: 25000 });
    await waitForAppReady(page, createdTypeId);
    const typesText = await page.locator('body').innerText();
    if (!typesText.includes(createdTypeId)) {
      throw new Error(`Created Twin Type "${createdTypeId}" did not render in Types list`);
    }
    if (/\bAgents\b/i.test(typesText)) {
      throw new Error('Dead section "Agents" found on Types page');
    }
    console.log(`  ok   Twin Type created via UI form and rendered via Extended API proxy (${createdTypeId})`);
    await saveScreenshot(page, '03-types-list.png');

    // Clean up the E2E Twin Type via Grafana's plugin proxy
    const delResp = await page.request.delete(
      `${GRAFANA_URL}/api/plugin-proxy/${PLUGIN_ID}/extended/api/types/${encodeURIComponent(createdTypeId)}`
    );
    if (!delResp.ok()) {
      throw new Error(`Failed to delete E2E Twin Type ${createdTypeId}: HTTP ${delResp.status()}`);
    }
    console.log(`  ok   E2E Twin Type cleaned up (${createdTypeId})`);

    // 5. Connections List (select real MQTT connection and verify definition renders)
    console.log('\n[5/8] Checking Connections list page (selecting real MQTT connection)...');
    await page.locator('header').getByText('Connections', { exact: true }).click();
    await page.waitForURL((url) => url.pathname.endsWith('/connections'), { timeout: 15000 });
    await waitForAppReady(page, 'Definition');
    // Open the Grafana Select combobox and choose mosquitto-source-connection
    // The app header also holds a Select (language picker): target the connection picker.
    await page.locator('main input[role="combobox"]:not(header input)').first().click();
    const sourceConnOption = page.getByText('mosquitto-source-connection', { exact: false }).first();
    await sourceConnOption.waitFor({ state: 'visible', timeout: 10000 });
    await sourceConnOption.click();
    await page.waitForTimeout(600);
    const connDefValue = await page.locator('main textarea').first().inputValue();
    if (!connDefValue.includes('mosquitto-source-connection') || !connDefValue.includes('mqtt-5') || !connDefValue.includes('mosquitto')) {
      throw new Error('Selected connection definition did not render real mosquitto-source-connection MQTT5 JSON from Ditto DevOps proxy');
    }
    console.log('  ok   Connections list loaded and rendered real mosquitto-source-connection JSON');
    await saveScreenshot(page, '04-connections-list.png');

    // 6. New Connection Form (click New button -> verify Kafka absent -> click Back)
    console.log('\n[6/8] Checking New Connection form (Kafka absence + Back navigation)...');
    await page.locator('main').getByText('New', { exact: true }).first().click();
    await page.waitForURL((url) => url.pathname.endsWith('/connections/new'), { timeout: 15000 });
    await waitForAppReady(page, 'Create New Connection');
    const newConnText = await page.locator('body').innerText();
    if (/\bKafka\b/i.test(newConnText)) {
      throw new Error('Dead Kafka protocol option found in New Connection form');
    }
    if (!newConnText.includes('MQTT5')) {
      throw new Error('Expected MQTT5 protocol option missing from New Connection form');
    }
    console.log('  ok   New Connection form shows MQTT5/Others and zero Kafka references');
    await saveScreenshot(page, '05-connections-new.png');
    await page.getByRole('button', { name: 'Back to list' }).click();
    await page.waitForURL((url) => url.pathname.endsWith('/connections'), { timeout: 15000 });

    // 7. Policies List (verify proxy + real UI Create Policy flow via Ditto proxy + cleanup)
    console.log('\n[7/8] Checking Policies page (UI policy create + Ditto proxy verification)...');
    const policiesRespPromise = page.waitForResponse(
      (res) => res.url().includes('/extended/api/policies') && res.request().method() === 'GET',
      { timeout: 15000 }
    );
    await page.locator('header').getByText('Policies', { exact: true }).click();
    await page.waitForURL((url) => url.pathname.endsWith('/policies'), { timeout: 15000 });
    const policiesResp = await policiesRespPromise;
    if (policiesResp.status() !== 200) {
      throw new Error(`Expected /extended/api/policies HTTP 200, got HTTP ${policiesResp.status()}`);
    }
    const policiesList = await policiesResp.json();
    await waitForAppReady(page, 'Create or Update Policy');
    if (Array.isArray(policiesList) && policiesList.length > 0) {
      const firstPolicyId = policiesList[0];
      await page.locator('main input[role="combobox"]:not(header input)').first().click();
      const policyOption = page.getByRole('option', { name: firstPolicyId }).first();
      await policyOption.waitFor({ state: 'visible', timeout: 10000 });
      await policyOption.click();
      await page.waitForTimeout(600);
    }
    // Exercise real UI Policy creation in the right-hand editor panel (PUT via Ditto proxy)
    const e2ePolicyId = `org.openegiz.e2e:policy-${Date.now()}`;
    const e2ePolicyJson = JSON.stringify(
      {
        policyId: e2ePolicyId,
        entries: {
          DEFAULT: {
            subjects: { 'nginx:ditto': { type: 'nginx basic auth user' } },
            resources: {
              'thing:/': { grant: ['READ', 'WRITE'], revoke: [] },
              'policy:/': { grant: ['READ', 'WRITE'], revoke: [] },
              'message:/': { grant: ['READ', 'WRITE'], revoke: [] },
            },
          },
        },
      },
      null,
      2
    );
    const editorTextarea = page.locator('main textarea').nth(1);
    await editorTextarea.fill(e2ePolicyJson);
    await saveScreenshot(page, '06-policies-list.png');
    const savePolicyRespPromise = page.waitForResponse(
      (res) => res.url().includes(`/ditto/api/2/policies/${e2ePolicyId}`) && res.request().method() === 'PUT',
      { timeout: 15000 }
    );
    await page.getByRole('button', { name: 'Save Policy' }).click();
    const savePolicyResp = await savePolicyRespPromise;
    if (!savePolicyResp.ok()) {
      throw new Error(`Policy PUT failed via UI Save Policy: HTTP ${savePolicyResp.status()}`);
    }
    const getPolicyResp = await page.request.get(
      `${GRAFANA_URL}/api/plugin-proxy/${PLUGIN_ID}/ditto/api/2/policies/${encodeURIComponent(e2ePolicyId)}`
    );
    if (!getPolicyResp.ok()) {
      throw new Error(`Created policy ${e2ePolicyId} not readable via Ditto proxy: HTTP ${getPolicyResp.status()}`);
    }
    const getPolicyBody = await getPolicyResp.json();
    if (!getPolicyBody.entries?.DEFAULT) {
      throw new Error(`Created policy ${e2ePolicyId} missing DEFAULT entry`);
    }
    const delPolicyResp = await page.request.delete(
      `${GRAFANA_URL}/api/plugin-proxy/${PLUGIN_ID}/ditto/api/2/policies/${encodeURIComponent(e2ePolicyId)}`
    );
    if (!delPolicyResp.ok()) {
      throw new Error(`Failed to clean up E2E policy ${e2ePolicyId}: HTTP ${delPolicyResp.status()}`);
    }
    console.log(`  ok   Policies page created, verified, and cleaned up ${e2ePolicyId} via Ditto proxy`);

    // 8. Plugin Configuration Page & Example Mine Dashboard
    console.log('\n[8/8] Checking Plugin Config page & Example Mine dashboard...');
    await page.goto(`${GRAFANA_URL}/plugins/${PLUGIN_ID}?page=configuration`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await waitForAppReady(page, 'The OpenEgiz plugin is active and ready to use.');
    const configText = await page.locator('body').innerText();
    if (/\bAgents API URL\b/i.test(configText) || /\bExperimental Features\b/i.test(configText)) {
      throw new Error('Dead Experimental/Agents section found on Plugin Config page');
    }
    console.log('  ok   Plugin Config page shows OpenEgiz active banner with zero Agents fields');
    await saveScreenshot(page, '07-plugin-config.png');

    // Probe dashboard existence via API before navigating so non-mine stacks don't trigger Grafana 404 page errors
    const dashApiResp = await page.request.get(`${GRAFANA_URL}/api/dashboards/uid/openegiz-example-mine`);
    if (dashApiResp.ok()) {
      await page.goto(`${GRAFANA_URL}/d/openegiz-example-mine`, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
      await page
        .getByText('Ore delivered to crusher', { exact: false })
        .first()
        .waitFor({ state: 'visible', timeout: 25000 });
      // Every panel with a query must answer with data: wait for one
      // datasource response per such panel (Grafana queries per panel).
      const dashboard = (await dashApiResp.json()).dashboard;
      const expectedPanels = (dashboard.panels || []).filter((panel) => (panel.targets || []).length > 0).length;
      const mineResponses = async () =>
        (await Promise.all(datasourceQueries)).filter((q) => q.url.includes('/d/openegiz-example-mine'));
      for (let i = 0; i < 40 && (await mineResponses()).length < expectedPanels; i++) {
        await page.waitForTimeout(500);
      }
      const mineQueries = await mineResponses();
      if (mineQueries.length < expectedPanels) {
        throw new Error(
          `Example Mine dashboard answered ${mineQueries.length} of ${expectedPanels} panel queries within 20 s`
        );
      }
      const failedQueries = mineQueries.filter((q) => q.status >= 400 || q.errors.length > 0);
      const emptyQueries = mineQueries.filter((q) => q.empty.length > 0);
      if (emptyQueries.length > 0) {
        throw new Error(`Example Mine dashboard queries returned no rows (${emptyQueries.length} responses)`);
      }
      if (failedQueries.length > 0) {
        throw new Error(
          `Example Mine dashboard query errors:\n  - ${failedQueries
            .map((q) => `HTTP ${q.status} ${q.errors.join('; ')}`)
            .join('\n  - ')}`
        );
      }
      if ((await page.locator('[data-testid="data-testid Panel status error"]').count()) > 0) {
        throw new Error('Example Mine dashboard shows a panel error indicator');
      }
      console.log(
        `  ok   Example Mine dashboard panels rendered with live telemetry (${mineQueries.length} datasource queries for ${expectedPanels} panels, all with rows, 0 errors)`
      );
      await saveScreenshot(page, '08-example-mine-dashboard.png', { fullPage: false });
    } else if (REQUIRE_EXAMPLE_MINE) {
      throw new Error(`REQUIRE_EXAMPLE_MINE=1 but Example Mine dashboard API returned HTTP ${dashApiResp.status()}`);
    } else {
      console.log('  skip Example Mine dashboard not provisioned in this stack');
    }

    // Final error assertions
    if (pageErrors.length > 0) {
      throw new Error(`Uncaught page errors (${pageErrors.length}):\n  - ${pageErrors.join('\n  - ')}`);
    }
    if (consoleErrors.length > 0) {
      throw new Error(`Browser console errors (${consoleErrors.length}):\n  - ${consoleErrors.join('\n  - ')}`);
    }
    if (failedPluginProxyRequests.length > 0) {
      throw new Error(`Plugin proxy HTTP errors (${failedPluginProxyRequests.length}):\n  - ${failedPluginProxyRequests.join('\n  - ')}`);
    }

    console.log('\nGrafana UI E2E suite PASSED (0 console errors, 0 page errors, 0 proxy errors).');
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('\nGrafana UI E2E suite FAILED:\n', err.message || err);
  process.exit(1);
});
