/** Browser helpers shared by the Grafana UI E2E suites. */

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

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

export async function launchChromium(extraArgs = []) {
  const executablePath = findChromiumExecutable();
  console.log(`Chromium binary:    ${executablePath || '(playwright default)'}`);
  return chromium.launch({
    headless: true,
    executablePath,
    env: executablePath && executablePath.includes('snap') ? { ...process.env, TMPDIR: '/tmp' } : undefined,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', ...extraArgs],
  });
}

export async function waitForAppReady(page, expectedText, timeout = 30000) {
  await page.waitForLoadState('domcontentloaded', { timeout });
  if (expectedText) {
    await page.getByText(expectedText, { exact: false }).first().waitFor({ state: 'visible', timeout });
  }
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);
}

export async function saveScreenshot(page, directory, filename, options = {}) {
  const outPath = path.join(directory, filename);
  await page.screenshot({ path: outPath, fullPage: true, ...options });
  const stat = fs.statSync(outPath);
  if (stat.size < 5000) {
    throw new Error(`Screenshot ${filename} is suspiciously small (${stat.size} bytes) — likely blank.`);
  }
  console.log(`  ok   screenshot ${filename} (${Math.round(stat.size / 1024)} KiB)`);
  return outPath;
}
