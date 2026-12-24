import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  findBrowserBinary,
  launchHeadlessCdp,
} from '../scripts/lib/cdp-preview-harness.mjs';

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
  return spawn(node, [vite, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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

const waitFor = async (cdp, expression, timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cdp.evalJs(`Boolean(${expression})`)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${expression}`);
};

const recoveryProbeScript = `
  window.__TAURI_INTERNALS__ = {
    invoke: async (command) => {
      if (command === 'probe_compatible_release') return window.__DCC_RECOVERY_PROBE__;
      if (command === 'get_local_cuemesh_origin') return 'http://127.0.0.1:7474';
      return undefined;
    }
  };
`;

test('isolated frontend startup recovery keeps ledger intact, renders localized guidance, and links exact releases', async (t) => {
  const build = run([vite, 'build']);
  assert.equal(build.status, 0, build.stderr);
  if (!findBrowserBinary()) {
    t.skip('No Chromium/Chrome/Edge binary is available for the isolated startup recovery test');
    return;
  }
  const port = 19700 + Math.floor(Math.random() * 400);
  const origin = `http://127.0.0.1:${port}`;
  const server = startPreview(port);
  t.after(() => server.kill('SIGTERM'));
  await waitForServer(origin, server);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'startup-recovery-'));
  let session;
  try {
    session = await launchHeadlessCdp({
      width: 1280,
      height: 720,
      port: 19300 + Math.floor(Math.random() * 300),
      userDataDir: tmp,
    });
    const { cdp } = session;

    const newerLedger = JSON.stringify({
      schemaVersion: 9,
      lastAppVersion: '0.1.18',
      firstInstalledVersion: '0.1.0',
      lastMigratedAtIso: '2026-12-24T00:00:00.000Z',
      appliedMigrations: [],
    });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        localStorage.setItem('dcc_desktop_storage_ledger', ${JSON.stringify(newerLedger)});
        localStorage.setItem('dcc_buddy_locale_v1', 'zh-CN');
        localStorage.setItem('dcc_desktop_workbench_mode', 'gateway');
        window.__DCC_RECOVERY_PROBE__ = JSON.parse(new URLSearchParams(location.search).get('probe') || 'null');
        ${recoveryProbeScript}
      `,
    });

    const load = async (probe, expectedText) => {
      const target = `${origin}/?probe=${encodeURIComponent(JSON.stringify(probe))}`;
      await cdp.send('Page.navigate', { url: target });
      await waitFor(cdp, [
        'document.querySelector(\'[data-testid="startup-recovery"]\')',
        'document.querySelector(\'[data-testid="startup-recovery-primary"]\')?.disabled === false',
        `document.querySelector('[data-testid="startup-recovery"]').textContent.includes(${JSON.stringify(expectedText)})`,
      ].join(' && '));
      return cdp.evalJs(`document.querySelector('[data-testid="startup-recovery"]').textContent`);
    };

    const offlineText = await load(
      { compatibleRelease: null, available: false, offline: true },
      '无法连接官方更新源',
    );
    assert.match(offlineText, /请使用较新版本的 DCC Buddy 打开当前用户数据/);
    assert.match(offlineText, /检查兼容版本/);
    assert.match(offlineText, /无法连接官方更新源/);
    assert.equal(await cdp.evalJs('Boolean(document.querySelector(\'[data-testid="startup-recovery-retry"]\'))'), true);
    assert.equal(
      await cdp.evalJs('localStorage.getItem("dcc_desktop_storage_ledger")'),
      newerLedger,
    );
    assert.equal(
      await cdp.evalJs('localStorage.getItem("dcc_desktop_workbench_mode")'),
      'gateway',
    );

    const unavailableText = await load(
      { compatibleRelease: null, available: true, offline: false },
      '官方尚未发布已验证的兼容安装包',
    );
    assert.match(unavailableText, /官方尚未发布已验证的兼容安装包/);

    const verifiedText = await load({
      compatibleRelease: {
        version: '0.1.18',
        downloadUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.18',
        notesUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.18',
      },
      available: true,
      offline: false,
    }, '检查并下载兼容版本');
    assert.match(verifiedText, /检查并下载兼容版本/);
    assert.match(verifiedText, /最低兼容版本：v0\.1\.18 或更高/);

    // A probe result below the known ledger floor must not offer a stale download.
    const belowFloorText = await load({
      compatibleRelease: {
        version: '0.1.17',
        downloadUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.17',
        notesUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.17',
      },
      available: true,
      offline: false,
    }, '最低兼容版本：v0.1.18 或更高');
    assert.doesNotMatch(belowFloorText, /检查并下载兼容版本/);
    assert.match(belowFloorText, /检查兼容版本/);

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 360,
      height: 640,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const box = await cdp.evalJs(`(() => {
      const r = document.querySelector('[data-testid="startup-recovery-primary"]').getBoundingClientRect();
      return { width: r.width, x: r.x };
    })()`);
    assert.ok(box.width <= 360 && box.x >= 0, 'primary action must fit narrow viewports');
    assert.equal(
      await cdp.evalJs('localStorage.getItem("dcc_desktop_storage_ledger")'),
      newerLedger,
    );
  } finally {
    session?.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
});
