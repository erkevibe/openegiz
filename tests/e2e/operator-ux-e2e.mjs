#!/usr/bin/env node
/**
 * Headless browser E2E suite for the v2.1 operator UX (#73), against a live
 * Compose stack (Dev or Production Profile):
 *
 *   1. Twin Type -> Twin wizard creates a real Twin through the Extended API.
 *   2. The "Connect a device" drawer opens after creation and copies a
 *      plain-JSON MQTT snippet for exactly that Twin.
 *   3. Telemetry published over MQTT (plain JSON) updates the Twin detail page
 *      live over Ditto SSE (no reload), and Telemetry sparklines render.
 *   4. EN / RU / KK: every app page renders without raw translation keys and
 *      without horizontal overflow, in each locale.
 *   5. Connections: the plain-JSON mapping card shows and previews a payload.
 *   6. glTF 3D Scene panel: the sample scene loads (non-blank WebGL canvas),
 *      Telemetry changes a bound node, and clicking it sets the dashboard
 *      selection variable.
 *
 * Deterministic PNG screenshots of every screen go to SCREENSHOT_DIR (CI
 * artifact for human UI review).
 */

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import mqtt from 'mqtt';

const GRAFANA_URL = (process.env.GRAFANA_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const GRAFANA_USER = process.env.GRAFANA_USER || 'admin';
const GRAFANA_PASSWORD = process.env.GRAFANA_PASSWORD;
const MQTT_URL = process.env.MQTT_URL || 'mqtt://127.0.0.1:1883';
const MQTT_USERNAME = process.env.MQTT_USERNAME || undefined;
const MQTT_PASSWORD = process.env.MQTT_PASSWORD || undefined;
const SCREENSHOT_DIR = path.resolve(process.env.SCREENSHOT_DIR || path.join(process.cwd(), 'screenshots'));
const PLUGIN_ID = 'openegiz-app';
const APP = `${GRAFANA_URL}/a/${PLUGIN_ID}`;
const PROXY = `${GRAFANA_URL}/api/plugin-proxy/${PLUGIN_ID}`;

const RUN = Date.now().toString(36);
const NAMESPACE = 'org.openegiz.e2e';
const TYPE_ID = `${NAMESPACE}:ux-pump-type-${RUN}`;
const TWIN_NAME = `ux-pump-${RUN}`;
const TWIN_ID = `${NAMESPACE}:${TWIN_NAME}`;
const SCENE_TWIN_ID = 'org.openegiz.example:pump-station-01';
const SCENE_DASHBOARD_UID = 'openegiz-3d-scene-gltf';

// A visible translation key looks like `twins.wizard.title`: area + 2+ segments.
const RAW_KEY_RE = /\b(?:app|common|twins|types|connections|policies|config|gltf)\.[a-z0-9-]+\.[a-z0-9.-]+\b/;
const LOCALES = [
  { code: 'en-US', navTwins: 'Twins' },
  { code: 'ru-RU', navTwins: 'Двойники' },
  { code: 'kk-KZ', navTwins: 'Егіздер' },
];

if (!GRAFANA_PASSWORD) {
  console.error('ERROR: GRAFANA_PASSWORD environment variable is required.');
  process.exit(1);
}

function findChromiumExecutable() {
  return [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
  ]
    .filter(Boolean)
    .find((c) => fs.existsSync(c));
}

const step = (n, total, text) => console.log(`\n[${n}/${total}] ${text}`);
const ok = (text) => console.log(`  ok   ${text}`);

async function saveScreenshot(page, filename, { fullPage = true } = {}) {
  const outPath = path.join(SCREENSHOT_DIR, filename);
  await page.screenshot({ path: outPath, fullPage });
  const { size } = fs.statSync(outPath);
  if (size < 5000) {
    throw new Error(`Screenshot ${filename} is suspiciously small (${size} bytes): likely blank.`);
  }
  ok(`screenshot ${filename} (${Math.round(size / 1024)} KiB)`);
}

/** Wait for the app to render; SSE keeps the network busy, so never wait for networkidle. */
async function settle(page, locator, timeout = 30000) {
  await page.waitForLoadState('domcontentloaded', { timeout });
  if (locator) {
    await locator.first().waitFor({ state: 'visible', timeout });
  }
  await page.waitForTimeout(700);
}

async function api(page, method, url, data) {
  const res = await page.request.fetch(url, {
    method,
    data,
    headers: data ? { 'Content-Type': 'application/json' } : undefined,
  });
  return res;
}

function connectMqtt() {
  return new Promise((resolve, reject) => {
    const client = mqtt.connect(MQTT_URL, {
      username: MQTT_USERNAME,
      password: MQTT_PASSWORD,
      clientId: `openegiz-e2e-${RUN}`,
      reconnectPeriod: 0,
      connectTimeout: 15000,
      rejectUnauthorized: false,
    });
    client.once('connect', () => resolve(client));
    client.once('error', reject);
  });
}

function publish(client, thingId, payload) {
  const [ns, name] = thingId.split(':');
  return new Promise((resolve, reject) =>
    client.publish(`devices/${ns}/${name}/telemetry`, JSON.stringify(payload), { qos: 1 }, (err) =>
      err ? reject(err) : resolve()
    )
  );
}

async function assertLocalizedPage(page, locale, label) {
  const report = await page.evaluate(() => {
    const root = document.documentElement;
    const text = document.body.innerText;
    const overflowing = Array.from(document.querySelectorAll('main *, header *'))
      .filter((el) => {
        const s = getComputedStyle(el);
        return s.overflowX === 'visible' && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && s.display !== 'inline';
      })
      .slice(0, 5)
      .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} (${el.scrollWidth}>${el.clientWidth})`);
    return { text, pageOverflow: root.scrollWidth - root.clientWidth, overflowing };
  });
  const rawKey = report.text.match(RAW_KEY_RE);
  if (rawKey) {
    throw new Error(`${locale.code} ${label}: raw translation key visible: "${rawKey[0]}"`);
  }
  if (report.pageOverflow > 2) {
    throw new Error(`${locale.code} ${label}: page scrolls horizontally by ${report.pageOverflow}px`);
  }
  if (report.overflowing.length) {
    console.log(`  warn ${locale.code} ${label}: clipped content ${report.overflowing.join(', ')}`);
  }
  return report.text;
}

async function main() {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const TOTAL = 7;
  const executablePath = findChromiumExecutable();
  console.log(`Operator UX E2E target: ${GRAFANA_URL}  (MQTT ${MQTT_URL})`);

  const browser = await chromium.launch({
    headless: true,
    executablePath,
    env: executablePath && executablePath.includes('snap') ? { ...process.env, TMPDIR: '/tmp' } : undefined,
    // SwiftShader gives headless Chromium a software WebGL for the 3D Scene panel.
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });

  const pageErrors = [];
  const consoleErrors = [];
  const proxyErrors = [];
  let mqttClient;
  let page;

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: GRAFANA_URL });
    page = await context.newPage();
    page.on('pageerror', (err) => pageErrors.push(`${page.url()}: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().includes('favicon.ico')) {
        consoleErrors.push(`${page.url()}: ${msg.text()}`);
      }
    });
    page.on('response', (res) => {
      // The wizard probes that the new Twin ID is free before creating it: a 404 there is expected.
      const idProbe = res.status() === 404 && res.request().method() === 'GET' && res.url().endsWith(`/extended/api/twins/${TWIN_ID}`);
      if (res.url().includes(`/api/plugin-proxy/${PLUGIN_ID}/`) && res.status() >= 400 && !idProbe) {
        proxyErrors.push(`${res.status()} ${res.request().method()} ${res.url()}`);
      }
    });

    step(1, TOTAL, 'Login and seed a Twin Type');
    await page.goto(`${GRAFANA_URL}/login`, { waitUntil: 'domcontentloaded' });
    await page.fill('input[name="user"]', GRAFANA_USER);
    await page.fill('input[name="password"]', GRAFANA_PASSWORD);
    await Promise.all([page.waitForURL((u) => !u.pathname.includes('/login')), page.click('button[type="submit"]')]);
    await page.evaluate(() => localStorage.removeItem('openegiz.locale'));
    const typeBody = {
      policyId: 'default:basic_policy',
      attributes: { name: `E2E pump type ${RUN}`, description: 'Operator UX E2E Twin Type' },
      features: {
        temperature: { properties: { value: 0 } },
        speed: { properties: { value: 0 } },
        valve: { properties: { value: 0 } },
      },
    };
    const typeRes = await api(page, 'PUT', `${PROXY}/extended/api/types/${encodeURIComponent(TYPE_ID)}`, typeBody);
    if (!typeRes.ok()) {
      throw new Error(`seeding Twin Type failed: HTTP ${typeRes.status()} ${await typeRes.text()}`);
    }
    // Ditto's search index is eventually consistent: wait until the Twin Type is listed.
    for (let i = 0; ; i++) {
      const listed = await api(page, 'GET', `${PROXY}/extended/api/types/all`);
      if (listed.ok() && (await listed.text()).includes(TYPE_ID)) {
        break;
      }
      if (i > 60) {
        throw new Error(`Twin Type ${TYPE_ID} never appeared in /types/all`);
      }
      await page.waitForTimeout(1000);
    }
    ok(`Twin Type ${TYPE_ID} created and indexed`);
    mqttClient = await connectMqtt();
    ok('MQTT connected');

    step(2, TOTAL, 'Twin Type -> Twin wizard');
    await page.goto(`${APP}/twins`, { waitUntil: 'domcontentloaded' });
    await settle(page, page.getByTestId('twins-new-from-type'));
    await page.getByTestId('twins-new-from-type').click();
    await settle(page, page.getByTestId('twin-wizard'));
    await page.getByTestId(`wizard-type-${TYPE_ID}`).click();
    await saveScreenshot(page, '20-wizard-1-type.png');
    await page.getByTestId('wizard-next').click();
    await settle(page, page.getByTestId('wizard-step-identity'));
    await page.getByTestId('wizard-namespace').fill(NAMESPACE);
    await page.getByTestId('wizard-name').fill(TWIN_NAME);
    await saveScreenshot(page, '21-wizard-2-identity.png');
    await page.getByTestId('wizard-next').click();
    await settle(page, page.getByTestId('wizard-step-content'));
    await saveScreenshot(page, '22-wizard-3-content.png');
    await page.getByTestId('wizard-next').click();
    await settle(page, page.getByTestId('wizard-step-review'));
    await saveScreenshot(page, '23-wizard-4-review.png');
    await page.getByTestId('wizard-create').click();
    await page.waitForURL((u) => u.pathname.includes(`/twins/${TWIN_ID}`) || u.pathname.includes(`/twins/${encodeURIComponent(TWIN_ID)}`), {
      timeout: 30000,
    });
    const created = await api(page, 'GET', `${PROXY}/ditto/api/2/things/${encodeURIComponent(TWIN_ID)}`);
    if (!created.ok()) {
      throw new Error(`wizard did not create ${TWIN_ID}: HTTP ${created.status()}`);
    }
    const createdTwin = await created.json();
    if (createdTwin.attributes?.type !== TYPE_ID) {
      throw new Error(`created Twin is not an instance of ${TYPE_ID}: ${JSON.stringify(createdTwin.attributes)}`);
    }
    ok(`wizard created ${TWIN_ID} from ${TYPE_ID}`);

    step(3, TOTAL, '"Connect a device" drawer');
    await settle(page, page.getByTestId('connect-device-drawer'));
    const mqttSnippet = await page.getByTestId('snippet-mqtt').innerText();
    const topic = `devices/${NAMESPACE}/${TWIN_NAME}/telemetry`;
    if (!mqttSnippet.includes(topic)) {
      throw new Error(`MQTT snippet does not target ${topic}:\n${mqttSnippet}`);
    }
    await saveScreenshot(page, '24-connect-device-mqtt.png');
    await page.getByTestId('connect-device-drawer').getByRole('button', { name: /copy/i }).first().click();
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    if (!clip.includes(topic)) {
      throw new Error(`copied snippet does not contain the topic: ${clip}`);
    }
    ok('MQTT snippet targets the Twin and copies to the clipboard');
    for (const tab of [/python/i, /cli/i]) {
      // The Drawer renders its tabs outside the content container.
      await page.getByRole('tab', { name: tab }).first().click();
      await page.waitForTimeout(300);
    }
    await saveScreenshot(page, '25-connect-device-cli.png');
    await page.keyboard.press('Escape');
    await page.getByTestId('connect-device-drawer').waitFor({ state: 'hidden', timeout: 10000 });

    step(4, TOTAL, 'Live Twin state over SSE and Telemetry sparklines');
    // Reload the detail page with an SSE watcher attached, then never reload again.
    const sseSeen = page.waitForRequest((r) => r.url().includes('/ditto/api/2/things?ids=') && (r.headers()['accept'] || '').includes('text/event-stream'), {
      timeout: 30000,
    });
    await page.goto(`${APP}/twins/${encodeURIComponent(TWIN_ID)}`, { waitUntil: 'domcontentloaded' });
    await sseSeen;
    await page.locator('[data-testid="twin-live-status"][data-status="live"]').waitFor({ timeout: 30000 });
    ok('SSE stream opened; status badge is Live');
    // Ditto activates the SSE subscription shortly after answering the request.
    await page.waitForTimeout(3000);
    let navigations = 0;
    page.on('framenavigated', (f) => f === page.mainFrame() && navigations++);
    const values = [
      { temperature: 41.25, speed: 900, valve: 20 },
      { temperature: 43.75, speed: 1100, valve: 35 },
      { temperature: 47.5, speed: 1300, valve: 60 },
    ];
    for (const v of values) {
      await publish(mqttClient, TWIN_ID, v);
      await page.getByText(String(v.temperature), { exact: false }).first().waitFor({ timeout: 20000 });
      await page.waitForTimeout(4000);
    }
    if (navigations !== 0) {
      throw new Error('the page navigated while waiting for live updates');
    }
    ok('three Telemetry messages appeared live without a reload');
    await saveScreenshot(page, '26-twin-detail-live.png');
    // History reaches storage ~10 s after arrival, the sparkline aggregates
    // 30 s windows and refreshes every 30 s: keep publishing until a sparkline
    // shows at least two points.
    const hasTwoPoints = () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-testid="telemetry-sparkline"]')).some((el) => Number(el.getAttribute('data-points')) >= 2)
      );
    for (let i = 0; !(await hasTwoPoints()); i++) {
      if (i >= 12) {
        throw new Error('no Telemetry sparkline reached two points within 3 minutes');
      }
      await publish(mqttClient, TWIN_ID, { temperature: 48 + i, speed: 1300 + 10 * i, valve: 60 });
      await page.waitForTimeout(15000);
    }
    ok('Telemetry sparkline rendered with history points');
    await saveScreenshot(page, '27-twin-detail-sparklines.png');

    step(5, TOTAL, 'Locales EN / RU / KK');
    for (const locale of LOCALES) {
      await page.evaluate((code) => localStorage.setItem('openegiz.locale', code), locale.code);
      const pages = [
        ['twins', `${APP}/twins`],
        ['twin-detail', `${APP}/twins/${encodeURIComponent(TWIN_ID)}`],
        ['wizard', `${APP}/twins/wizard`],
        ['types', `${APP}/types`],
        ['connections', `${APP}/connections`],
        ['policies', `${APP}/policies`],
      ];
      for (const [label, url] of pages) {
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await settle(page, page.getByText(locale.navTwins, { exact: true }));
        await page.waitForTimeout(1200);
        await assertLocalizedPage(page, locale, label);
        await saveScreenshot(page, `3${LOCALES.indexOf(locale)}-${locale.code}-${label}.png`);
      }
      ok(`${locale.code}: ${pages.length} pages, no raw keys, no horizontal overflow`);
    }
    await page.evaluate(() => localStorage.removeItem('openegiz.locale'));

    step(6, TOTAL, 'Connections: plain-JSON mapping status and payload preview');
    await page.goto(`${APP}/connections`, { waitUntil: 'domcontentloaded' });
    await settle(page, page.getByText('Select connection...'));
    await page.locator('main input[role="combobox"]:not(header input)').first().click();
    await page.getByText('mosquitto-plain-json-source-connection', { exact: true }).first().click();
    await settle(page, page.getByTestId('payload-mapping-card'));
    const card = page.getByTestId('payload-mapping-card');
    // The test form's only text inputs: the MQTT topic, then the JSON payload.
    await card.getByRole('textbox').first().fill(`devices/${NAMESPACE}/${TWIN_NAME}/telemetry`);
    await card.getByRole('textbox').last().fill(JSON.stringify({ temperature: 12.5 }));
    await card.getByRole('button', { name: /test a payload/i }).click();
    const preview = card.getByRole('status');
    await preview.getByText(`Target Twin ${TWIN_ID}`).waitFor({ timeout: 10000 });
    const previewText = await preview.innerText();
    if (!previewText.includes('"temperature"') || !previewText.includes('12.5')) {
      throw new Error(`payload preview does not show the feature merge:\n${previewText}`);
    }
    await saveScreenshot(page, '40-connections-mapping.png');
    ok('payload mapping card previews the feature merge for the Twin');

    step(7, TOTAL, 'glTF 3D Scene panel');
    const dash = await api(page, 'GET', `${GRAFANA_URL}/api/dashboards/uid/${SCENE_DASHBOARD_UID}`);
    if (!dash.ok()) {
      throw new Error(`3D Scene dashboard ${SCENE_DASHBOARD_UID} not provisioned: HTTP ${dash.status()}`);
    }
    await api(page, 'PUT', `${PROXY}/ditto/api/2/things/${encodeURIComponent(SCENE_TWIN_ID)}`, {
      policyId: 'default:basic_policy',
      attributes: { name: 'Pump station 01' },
      features: { temperature: { properties: { value: 20 } }, speed: { properties: { value: 0 } }, valve: { properties: { value: 0 } } },
    });
    await publish(mqttClient, SCENE_TWIN_ID, { temperature: 20, speed: 0, valve: 0 });
    await page.goto(`${GRAFANA_URL}/d/${SCENE_DASHBOARD_UID}?refresh=5s&var-twin=`, { waitUntil: 'domcontentloaded' });
    const scene = page.getByTestId('gltf-scene').first();
    await page.locator('[data-testid="gltf-scene"][data-state="ready"]').first().waitFor({ timeout: 60000 });
    const blank = await page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="gltf-scene"] canvas');
      if (!canvas) {
        return 'no canvas';
      }
      const probe = document.createElement('canvas');
      probe.width = 64;
      probe.height = 64;
      const ctx = probe.getContext('2d');
      ctx.drawImage(canvas, 0, 0, 64, 64);
      const px = ctx.getImageData(0, 0, 64, 64).data;
      const colors = new Set();
      for (let i = 0; i < px.length; i += 4) {
        colors.add(`${px[i] >> 3},${px[i + 1] >> 3},${px[i + 2] >> 3}`);
      }
      return colors.size < 8 ? `only ${colors.size} colours` : '';
    });
    if (blank) {
      throw new Error(`3D Scene canvas looks blank: ${blank}`);
    }
    ok('sample glTF scene rendered (non-blank WebGL canvas)');
    const before = await scene.getAttribute('data-node-impeller-rotation');
    await publish(mqttClient, SCENE_TWIN_ID, { temperature: 95, speed: 2400, valve: 90 });
    await page.waitForFunction(
      (prev) => {
        const el = document.querySelector('[data-testid="gltf-scene"]');
        return el && el.getAttribute('data-node-impeller-rotation') !== prev;
      },
      before,
      { timeout: 60000, polling: 1000 }
    );
    ok(`Telemetry changed a bound node (impeller rotation ${before} -> ${await scene.getAttribute('data-node-impeller-rotation')}, tank colour ${await scene.getAttribute('data-node-tank-color')})`);
    await saveScreenshot(page, '50-gltf-scene.png', { fullPage: false });
    const screen = await scene.getAttribute('data-node-tank-screen');
    if (!screen) {
      throw new Error('panel exposes no screen position for the Tank node');
    }
    const [x, y] = screen.split(',').map(Number);
    const box = await scene.boundingBox();
    await page.mouse.click(box.x + x, box.y + y);
    await page.waitForURL((u) => u.searchParams.get('var-twin') === SCENE_TWIN_ID, { timeout: 15000 });
    ok(`clicking the Tank set var-twin=${SCENE_TWIN_ID}`);
    await saveScreenshot(page, '51-gltf-scene-selected.png', { fullPage: false });

    const ignorable = (e) => /Failed to load resource.*(404|401)|gnet\/plugins/.test(e);
    const realConsoleErrors = consoleErrors.filter((e) => !ignorable(e));
    if (pageErrors.length) {
      throw new Error(`Uncaught page errors:\n  - ${pageErrors.join('\n  - ')}`);
    }
    if (realConsoleErrors.length) {
      throw new Error(`Browser console errors:\n  - ${realConsoleErrors.join('\n  - ')}`);
    }
    if (proxyErrors.length) {
      throw new Error(`Plugin proxy HTTP errors:\n  - ${proxyErrors.join('\n  - ')}`);
    }
    console.log('\nOperator UX E2E suite PASSED.');
  } finally {
    if (page) {
      for (const url of [
        `${PROXY}/ditto/api/2/things/${encodeURIComponent(TWIN_ID)}`,
        `${PROXY}/ditto/api/2/things/${encodeURIComponent(TYPE_ID)}`,
        `${PROXY}/ditto/api/2/things/${encodeURIComponent(SCENE_TWIN_ID)}`,
      ]) {
        await page.request.delete(url).catch(() => {});
      }
    }
    mqttClient?.end(true);
    await browser.close();
  }
}

main().catch(async (err) => {
  console.error('\nOperator UX E2E suite FAILED:\n', err.message || err);
  process.exit(1);
});
