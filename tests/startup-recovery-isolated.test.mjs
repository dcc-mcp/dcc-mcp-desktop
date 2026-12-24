import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vite = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
const node = process.execPath;

function run(args, env = {}) {
  return spawnSync(node, args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 120_000,
  });
}

function startPreview(port) {
  const proc = spawn(node, [vite, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return proc;
}

async function waitForServer(url, proc) {
  for (let i = 0; i < 60; i += 1) {
    if (proc.exitCode !== null) throw new Error(`preview exited: ${proc.exitCode}`);
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('preview server did not become ready');
}

test('isolated frontend startup recovery keeps ledger intact, renders localized guidance, and links exact releases', async (t) => {
  const build = run([vite, 'build']);
  assert.equal(build.status, 0, build.stderr);
  const port = 19700 + Math.floor(Math.random() * 400);
  const origin = `http://127.0.0.1:${port}`;
  const server = startPreview(port);
  t.after(() => server.kill('SIGTERM'));
  await waitForServer(origin, server);

  const browser = await import('playwright-core');
  const executablePath = process.env.CHROME_BIN
    || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  assert.ok(fs.existsSync(executablePath), 'Chromium executable is required for isolated recovery test');

  const chromium = browser.chromium;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'startup-recovery-'));

  const context = await chromium.launchPersistentContext(tmp, {
    headless: true,
    executablePath,
    args: ['--disable-features=AccountKeyStore'],
  });
  t.after(async () => {
    await context.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  });
  const page = await context.newPage();

  const newerLedger = JSON.stringify({
    schemaVersion: 9,
    lastAppVersion: '0.1.18',
    firstInstalledVersion: '0.1.0',
    lastMigratedAtIso: '2026-12-24T00:00:00.000Z',
    appliedMigrations: [],
  });
  await page.addInitScript((ledger) => {
    localStorage.setItem('dcc_desktop_storage_ledger', ledger);
    localStorage.setItem('dcc_buddy_locale_v1', 'zh-CN');
    localStorage.setItem('dcc_desktop_workbench_mode', 'gateway');
  }, newerLedger);

  await page.route('**/releases/latest/download/latest.json', async (route) => {
    await route.fulfill({
      status: 404,
      contentType: 'text/plain',
      body: 'Not Found',
    });
  });

  await page.goto(origin, { waitUntil: 'networkidle' });
  const recovery = page.getByTestId('startup-recovery');
  await recovery.waitFor();
  assert.equal(await recovery.getAttribute('data-recovery-reason'), 'newerProfile');
  assert.match(await recovery.textContent(), /请使用较新版本的 DCC Buddy 打开当前用户数据/);
  assert.match(await recovery.textContent(), /检查兼容版本/);
  assert.match(await recovery.textContent(), /官方尚未发布已验证的兼容安装包/);
  assert.equal(await page.evaluate(() => localStorage.getItem('dcc_desktop_storage_ledger')), newerLedger);
  assert.equal(await page.evaluate(() => localStorage.getItem('dcc_desktop_workbench_mode')), 'gateway');

  await page.unroute('**/releases/latest/download/latest.json');
  const signature = 'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEQ4MkVDRUU2OTZBQUE4NEUKUldST3FLcVc1czR1MkxQOGpONUIzbTgwVVgzRkowUjVFc0VJZU5LcWJLZktrYnFxTi96eDRHUmIK';
  await page.route('**/releases/latest/download/latest.json', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        version: '0.1.18',
        platforms: { 'windows-x86_64': { signature } },
      }),
    });
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByTestId('startup-recovery-primary').waitFor();
  assert.match(await page.getByTestId('startup-recovery-primary').textContent(), /检查并下载兼容版本/);
  assert.match(await recovery.textContent(), /最低兼容版本：v0\.1\.18 或更高/);

  await page.unroute('**/releases/latest/download/latest.json');
  await page.route('**/releases/latest/download/latest.json', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        version: '0.1.18-nightly.1',
        platforms: { 'windows-x86_64': { signature } },
      }),
    });
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByTestId('startup-recovery-primary').waitFor();
  await page.waitForFunction(() => document.querySelector('[data-testid="startup-recovery-primary"]')?.textContent === '检查兼容版本');

  await page.setViewportSize({ width: 360, height: 640 });
  const box = await page.getByTestId('startup-recovery-primary').boundingBox();
  assert.ok(box && box.width <= 360 && box.x >= 0, 'primary action must fit narrow viewports');
  assert.equal(await page.evaluate(() => localStorage.getItem('dcc_desktop_storage_ledger')), newerLedger);
});
