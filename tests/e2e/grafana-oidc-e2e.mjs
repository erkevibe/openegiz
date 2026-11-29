#!/usr/bin/env node
/**
 * Headless browser E2E suite for Per-User OIDC Auth Mode (ADR-0010).
 *
 * Runs against the Compose Production Profile with the bundled Reference IdP.
 * Each user signs in through the real "Sign in with OpenEgiz SSO" button and the
 * Keycloak login form, in a fresh browser context:
 *   - alice (Editor, line 1) sees press-1 and not press-2, and can edit it;
 *   - bob (Viewer, line 2) sees press-2 and not press-1, gets no edit actions,
 *     and a write from his session is refused with 403;
 *   - neither of them gets the Connections tab or page;
 *   - oe-admin gets the Connections page with the MQTT connections.
 * It fails on any uncaught page error, on any request to the legacy shared
 * plugin proxy, and on any Identity Proxy error response that the suite did not
 * provoke on purpose.
 */

import fs from 'node:fs';
import path from 'node:path';
import { launchChromium, saveScreenshot, waitForAppReady } from './browser.mjs';

const required = (name) => {
  if (!process.env[name]) {
    console.error(`ERROR: ${name} environment variable is required.`);
    process.exit(1);
  }
  return process.env[name];
};

const GRAFANA_URL = required('GRAFANA_URL').replace(/\/+$/, '');
const DITTO_PASSWORD = required('DITTO_PASSWORD');
const PASSWORDS = {
  alice: required('OIDC_ALICE_PASSWORD'),
  bob: required('OIDC_BOB_PASSWORD'),
  'oe-admin': required('OIDC_ADMIN_USER_PASSWORD'),
};
const SCREENSHOT_DIR = path.resolve(process.env.SCREENSHOT_DIR || path.join(process.cwd(), 'screenshots'));

const APP = `${GRAFANA_URL}/a/openegiz-app`;
const IDENTITY_PATH = '/api/datasources/uid/openegiz-identity/resources/';
const LEGACY_PROXY_PATH = '/api/plugin-proxy/openegiz-app/';
const CONNECTIONS_PATH = '/a/openegiz-app/connections';
const MQTT_CONNECTIONS = [
  'mosquitto-source-connection',
  'mosquitto-plain-json-source-connection',
  'mosquitto-target-connection',
];

const PRESS = {
  1: { id: 'org.openegiz.lines:press-1', name: 'Press 1', policy: 'openegiz.lines:line-1' },
  2: { id: 'org.openegiz.lines:press-2', name: 'Press 2', policy: 'openegiz.lines:line-2' },
};

const ok = (message) => console.log(`  ok   ${message}`);
const assert = (condition, message) => {
  if (!condition) {
    throw new Error(message);
  }
};

/**
 * Seed both Twins with the `ditto` service credential through Caddy. Idempotent.
 * `_isType: false` marks a Twin; the Twins page's search skips Things without it.
 * Resolves to a function that deletes the Twins this run created.
 */
async function seedTwins(browser) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const headers = { Authorization: `Basic ${Buffer.from(`ditto:${DITTO_PASSWORD}`).toString('base64')}` };
  const url = (twin) => `${GRAFANA_URL}/ditto/api/2/things/${twin.id}`;
  const created = [];
  for (const twin of Object.values(PRESS)) {
    if ((await context.request.get(url(twin), { headers })).status() === 404) {
      created.push(twin);
    }
    const response = await context.request.put(url(twin), {
      headers,
      data: {
        policyId: twin.policy,
        attributes: { name: twin.name, _isType: false },
        features: { state: { properties: { running: true } } },
      },
    });
    assert(response.ok(), `Could not seed ${twin.id}: HTTP ${response.status()}`);
  }
  // The Twins page searches once, and Ditto's search index lags behind writes.
  const search = `${GRAFANA_URL}/ditto/api/2/search/things?namespaces=org.openegiz.lines&fields=thingId&option=size(200)`;
  for (let attempt = 1; ; attempt += 1) {
    const response = await context.request.get(search, { headers });
    const ids = response.ok() ? (await response.json()).items.map((item) => item.thingId) : [];
    if (Object.values(PRESS).every((twin) => ids.includes(twin.id))) {
      break;
    }
    assert(attempt < 30, 'The seeded Twins did not reach the Ditto search index within 60 s');
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return async () => {
    for (const twin of created) {
      await context.request.delete(url(twin), { headers });
    }
    await context.close();
  };
}

/** A fresh browser context signed in through Keycloak, with error tracking. */
async function signIn(browser, user, failures) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const session = { context, page, user, expected: [], identityCalls: 0 };

  page.on('pageerror', (error) => failures.push(`${user}: uncaught page error on ${page.url()}: ${error.message}`));
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.includes(LEGACY_PROXY_PATH)) {
      failures.push(`${user}: the app called the legacy shared plugin proxy: ${request.url()}`);
    }
  });
  page.on('response', (response) => {
    const { pathname } = new URL(response.url());
    if (!pathname.includes(IDENTITY_PATH)) {
      return;
    }
    session.identityCalls += 1;
    const status = response.status();
    const method = response.request().method();
    const expected = session.expected.some((e) => e.status === status && e.method === method && pathname.endsWith(e.path));
    if (status >= 400 && !expected) {
      failures.push(`${user}: Identity Proxy answered ${status} to ${method} ${response.url()}`);
    }
  });

  await page.goto(`${GRAFANA_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.getByText('Sign in with OpenEgiz SSO').click({ timeout: 60000 });
  await page.locator('input#username').fill(user, { timeout: 60000 });
  await page.locator('input#password').fill(PASSWORDS[user]);
  await Promise.all([
    page.waitForURL((url) => url.href.startsWith(GRAFANA_URL) && !url.pathname.startsWith('/login'), {
      timeout: 60000,
    }),
    page.locator('#kc-login').click(),
  ]);
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});

  const me = await (await context.request.get(`${GRAFANA_URL}/api/user`)).json();
  assert(me.login === user, `Signed in as "${me.login}" instead of "${user}"`);
  ok(`${user} signed in through "Sign in with OpenEgiz SSO" and the Keycloak form`);
  return session;
}

async function checkTwinsPage(session, visible, hidden) {
  const { page, user } = session;
  await page.goto(`${APP}/twins`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitForAppReady(page, visible.id);
  const text = await page.locator('main').last().innerText();
  assert(text.includes(visible.id), `${user} does not see ${visible.id} on the Twins page`);
  assert(!text.includes(hidden.id), `${user} sees ${hidden.id} on the Twins page`);
  assert(session.identityCalls > 0, `${user}: the Twins page did not call the Identity Proxy`);
  ok(`${user}'s Twins page shows ${visible.id} and not ${hidden.id}`);
}

async function openTwinDetail(session, twin) {
  const { page, user } = session;
  await page.getByText(twin.id, { exact: false }).first().click();
  await page.waitForURL((url) => url.pathname.endsWith(`/twins/${twin.id}`), { timeout: 15000 });
  await waitForAppReady(page, twin.policy);
  const text = await page.locator('body').innerText();
  assert(text.includes(twin.name) && text.includes('Features'), `${user}: Twin detail of ${twin.id} is incomplete`);
  ok(`${user} opens the Twin detail of ${twin.id}`);
}

const actionButtons = (page) => page.getByRole('button', { name: /^(Edit|Delete|Copy)$/ });
const newTwinButton = (page) => page.getByText('New Twin', { exact: true }).filter({ visible: true });

async function assertNoConnections(session) {
  const { page, user } = session;
  const tab = page.locator('header').getByText('Connections', { exact: true });
  assert((await tab.count()) === 0, `${user} has a Connections tab in the app header`);
  const inNavigation = await page.evaluate((url) => {
    const walk = (nodes) => (nodes || []).some((node) => node.url === url || walk(node.children));
    return walk(window.grafanaBootData.navTree);
  }, CONNECTIONS_PATH);
  assert(!inNavigation, `${user} has Connections in Grafana's navigation tree`);

  let devopsCalls = 0;
  const count = (request) => {
    if (request.url().includes(`${IDENTITY_PATH}devops/`)) {
      devopsCalls += 1;
    }
  };
  page.on('request', count);
  await page.goto(`${GRAFANA_URL}${CONNECTIONS_PATH}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitForAppReady(page);
  page.off('request', count);
  const text = await page.locator('body').innerText();
  assert(
    !MQTT_CONNECTIONS.some((id) => text.includes(id)) && !text.includes('Debug information'),
    `${user} can open the Connections page`
  );
  assert(devopsCalls === 0, `${user}: opening the Connections URL called the Identity Proxy devops route`);
  ok(`${user} has no Connections tab, navigation entry or page`);
}

/** A request from the signed-in page itself, with the browser's own session. */
const pageFetch = (page, url, init) =>
  page.evaluate(
    async ([target, options]) => {
      const response = await fetch(target, options);
      return { status: response.status, body: await response.text() };
    },
    [url, init]
  );

async function checkAlice(session) {
  const { page } = session;
  await checkTwinsPage(session, PRESS[1], PRESS[2]);
  // The role is fetched after the list renders; this also proves the locator bob's check relies on.
  await newTwinButton(page).first().waitFor({ state: 'visible', timeout: 15000 });
  await saveScreenshot(page, SCREENSHOT_DIR, 'oidc-alice-twins.png');
  await openTwinDetail(session, PRESS[1]);
  await saveScreenshot(page, SCREENSHOT_DIR, 'oidc-alice-twin-detail.png');

  // The allowed edit, through the real form: proves writes work as the user.
  const description = `Edited by alice at ${new Date().toISOString()}`;
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.waitForURL((url) => url.pathname.endsWith('/edit'), { timeout: 15000 });
  await waitForAppReady(page, 'Description');
  // Grafana's Field does not tie this label to its input.
  const field = page.getByText('Description', { exact: true }).locator('xpath=following::input[1]');
  await field.fill(description);
  const saved = page.waitForResponse(
    (response) => response.url().includes(`${IDENTITY_PATH}extended/api/twins/`) && response.request().method() === 'PUT',
    { timeout: 20000 }
  );
  await page.locator('button[type="submit"]').last().click();
  const response = await saved;
  assert(response.ok(), `alice could not save ${PRESS[1].id} in the UI: HTTP ${response.status()}`);
  const stored = await pageFetch(page, `${IDENTITY_PATH}ditto/api/2/things/${PRESS[1].id}/attributes/description`);
  assert(stored.status === 200 && JSON.parse(stored.body) === description, 'alice\'s edit was not stored in Ditto');
  ok(`alice saves ${PRESS[1].id} through the edit form (HTTP ${response.status()})`);
  // The form waits three seconds, then returns to the Twin detail.
  await page.waitForURL((url) => url.pathname.endsWith(`/twins/${PRESS[1].id}`), { timeout: 20000 });
  await waitForAppReady(page, description);

  await assertNoConnections(session);
}

async function checkBob(session) {
  const { page } = session;
  await checkTwinsPage(session, PRESS[2], PRESS[1]);
  assert((await newTwinButton(page).count()) === 0, 'bob (Viewer) is offered "New Twin"');
  await saveScreenshot(page, SCREENSHOT_DIR, 'oidc-bob-twins.png');
  await openTwinDetail(session, PRESS[2]);
  assert((await actionButtons(page).count()) === 0, 'bob (Viewer) is offered Edit, Delete or Copy on the Twin detail');
  await saveScreenshot(page, SCREENSHOT_DIR, 'oidc-bob-twin-detail.png');

  // The edit URL typed by hand: the form sends a Viewer back to the detail.
  await page.goto(`${APP}/twins/${PRESS[2].id}/edit`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForURL((url) => url.pathname.endsWith(`/twins/${PRESS[2].id}`), { timeout: 20000 });
  await waitForAppReady(page, PRESS[2].policy);
  assert((await page.getByRole('button', { name: 'Save changes' }).count()) === 0, 'bob can use the edit form');
  ok('bob gets no edit actions, and the edit URL sends the user back to the Twin detail');

  // What the UI hides must also be refused: the writes the app would send.
  for (const [method, route, contentType, body] of [
    ['PATCH', `extended/api/twins/${PRESS[2].id}`, 'application/json', '{"attributes":{"description":"denied"}}'],
    ['PUT', `ditto/api/2/things/${PRESS[2].id}/attributes/description`, 'application/json', '"denied"'],
  ]) {
    session.expected.push({ method, status: 403, path: `${IDENTITY_PATH}${route}` });
    const result = await pageFetch(page, `${IDENTITY_PATH}${route}`, {
      method,
      headers: { 'Content-Type': contentType },
      body,
    });
    assert(result.status === 403, `bob's ${method} ${route} was not refused: HTTP ${result.status}`);
    ok(`bob's ${method} ${route.split('/')[0]}/ write is refused with 403`);
  }

  await assertNoConnections(session);
}

async function checkAdmin(session) {
  const { page } = session;
  await page.goto(`${APP}/twins`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitForAppReady(page, PRESS[1].id);
  const inNavigation = await page.evaluate((url) => {
    const walk = (nodes) => (nodes || []).some((node) => node.url === url || walk(node.children));
    return walk(window.grafanaBootData.navTree);
  }, CONNECTIONS_PATH);
  assert(inNavigation, 'oe-admin has no Connections entry in Grafana\'s navigation tree');

  await page.locator('header').getByText('Connections', { exact: true }).click();
  await page.waitForURL((url) => url.pathname.endsWith('/connections'), { timeout: 15000 });
  await waitForAppReady(page, 'Definition');
  // The app header also holds a Select (language picker): target the connection picker.
  const combobox = page.locator('main input[role="combobox"]:not(header input)').first();
  await combobox.click();
  for (const id of MQTT_CONNECTIONS) {
    await page.getByRole('option', { name: id, exact: true }).waitFor({ state: 'visible', timeout: 15000 });
  }
  ok(`oe-admin's Connections page lists ${MQTT_CONNECTIONS.join(', ')}`);
  await saveScreenshot(page, SCREENSHOT_DIR, 'oidc-admin-connections.png', { fullPage: false });

  await page.getByRole('option', { name: MQTT_CONNECTIONS[0], exact: true }).click();
  const definition = page.locator('main textarea').first();
  await page.waitForFunction((el) => el.value.includes('mqtt-5'), await definition.elementHandle(), { timeout: 15000 });
  ok(`oe-admin opens the definition of ${MQTT_CONNECTIONS[0]}`);
  // The definition's URI holds the broker password: keep it out of the artifact.
  await saveScreenshot(page, SCREENSHOT_DIR, 'oidc-admin-connection-detail.png', {
    fullPage: false,
    mask: [definition],
  });
}

async function main() {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  console.log(`Grafana OIDC E2E target: ${GRAFANA_URL}`);
  console.log(`Screenshots dir:    ${SCREENSHOT_DIR}`);

  const browser = await launchChromium();
  const failures = [];
  let removeSeededTwins = async () => {};
  try {
    removeSeededTwins = await seedTwins(browser);
    ok('seeded press-1 (line 1) and press-2 (line 2)');
    for (const [index, [user, check]] of [
      ['alice', checkAlice],
      ['bob', checkBob],
      ['oe-admin', checkAdmin],
    ].entries()) {
      console.log(`\n[${index + 1}/3] ${user}`);
      const session = await signIn(browser, user, failures);
      try {
        await check(session);
      } catch (error) {
        await session.page
          .screenshot({ path: path.join(SCREENSHOT_DIR, `oidc-failure-${user}.png`) })
          .catch(() => {});
        // What the browser saw usually explains the failed step.
        if (failures.length > 0) {
          console.error(failures.join('\n'));
        }
        throw error;
      }
      await session.context.close();
    }
    assert(failures.length === 0, `Browser errors (${failures.length}):\n  - ${failures.join('\n  - ')}`);
    console.log('\nGrafana OIDC E2E suite PASSED (0 page errors, 0 unexpected Identity Proxy errors).');
  } finally {
    await removeSeededTwins().catch((error) => console.error('Could not remove seeded Twins:', error.message));
    await browser.close();
  }
}

main().catch((error) => {
  console.error('\nGrafana OIDC E2E suite FAILED:\n', error.message || error);
  process.exit(1);
});
