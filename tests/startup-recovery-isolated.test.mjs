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

function startPreview(port, output) {
  return spawn(node, [vite, 'preview', '--outDir', output, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function waitForServer(url, proc) {
  // Reuse the preview harness's cold-start budget. Keep the app recovery assertions independent.
  const budget = Number(process.env.CDP_STARTUP_TIMEOUT_MS) || 35_000;
  const deadline = Date.now() + Math.min(240_000, Math.max(9_000, budget));
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`preview exited: ${proc.exitCode}`);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3_000) });
      if (res.ok) return res;
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('Preview server did not become ready before the startup deadline');
}

const waitFor = async (cdp, expression, timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cdp.evalJs(`Boolean(${expression})`)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${expression}`);
};

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const [curMajor, curMinor, curPatch] = pkg.version.split('.').map(Number);
const staleAboveRunningVersion = `${curMajor}.${curMinor}.${curPatch + 1}`;
const requiredCompatibleVersion = `${curMajor}.${curMinor}.${curPatch + 2}`;

const recoveryProbeScript = `
  window.__DCC_OPENED_URLS__ = [];
  window.__DCC_QUIT_COUNT__ = 0;
  window.__DCC_PROBE_CALLS__ = 0;
  window.__TAURI_INTERNALS__ = {
    invoke: async (command, args) => {
      if (command === 'probe_compatible_release') {
        window.__DCC_PROBE_CALLS__ += 1;
        return window.__DCC_RECOVERY_PROBE__;
      }
      if (command === 'open_external_url') {
        window.__DCC_OPENED_URLS__.push(args?.url ?? null);
        return undefined;
      }
      if (command === 'quit_app') {
        window.__DCC_QUIT_COUNT__ += 1;
        return undefined;
      }
      if (command === 'get_local_cuemesh_origin') return 'http://127.0.0.1:7474';
      return undefined;
    }
  };
`;

test('isolated frontend startup recovery keeps ledger intact, renders localized guidance, supports refresh/keyboard/narrow viewports, and links exact releases', async (t) => {
  // A concurrent audit may be reading the production output. Give this fixture its own directory.
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-buddy-startup-build-'));
  let server;
  t.after(async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      await new Promise((resolve) => {
        server.once('exit', resolve);
        if (!server.kill('SIGTERM')) resolve();
      });
    }
    fs.rmSync(output, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
  });
  const build = run([vite, 'build', '--outDir', output]);
  assert.equal(build.status, 0, build.stderr);
  if (!findBrowserBinary()) {
    t.skip('No Chromium/Chrome/Edge binary is available for the isolated startup recovery test');
    return;
  }
  const port = 19700 + Math.floor(Math.random() * 400);
  const origin = `http://127.0.0.1:${port}`;
  server = startPreview(port, output);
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
      lastAppVersion: requiredCompatibleVersion,
      firstInstalledVersion: '0.1.0',
      lastMigratedAtIso: '2026-12-24T00:00:00.000Z',
      appliedMigrations: [],
    });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        localStorage.setItem('dcc_desktop_storage_ledger', ${JSON.stringify(newerLedger)});
        localStorage.setItem('dcc_buddy_locale_v1', new URLSearchParams(location.search).get('locale') || 'zh-CN');
        localStorage.setItem('dcc_desktop_workbench_mode', 'gateway');
        window.__DCC_RECOVERY_PROBE__ = JSON.parse(new URLSearchParams(location.search).get('probe') || 'null');
        ${recoveryProbeScript}
      `,
    });

    const load = async (probe, expectedText, locale = 'zh-CN') => {
      const target = `${origin}/?locale=${encodeURIComponent(locale)}&probe=${encodeURIComponent(JSON.stringify(probe))}`;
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
    assert.equal(await cdp.evalJs('document.activeElement?.getAttribute("data-testid")'), 'startup-recovery-primary');
    assert.equal(await cdp.evalJs('Boolean(document.querySelector(\'[data-testid="startup-recovery-refresh"]\'))'), true);
    assert.equal(await cdp.evalJs('Boolean(document.querySelector(\'[data-testid="startup-recovery-retry"]\'))'), true);
    assert.equal(await cdp.evalJs('Boolean(document.querySelector(\'[data-testid="startup-recovery-exit"]\'))'), true);
    await cdp.evalJs('document.querySelector(\'[data-testid="startup-recovery-releases-link"]\').click()');
    await waitFor(cdp, 'window.__DCC_OPENED_URLS__.includes("https://github.com/dcc-mcp/dcc-mcp-desktop/releases")');
    await cdp.evalJs('document.querySelector(\'[data-testid="startup-recovery-exit"]\').click()');
    await waitFor(cdp, 'window.__DCC_QUIT_COUNT__ === 1');
    assert.equal(
      await cdp.evalJs('localStorage.getItem("dcc_desktop_storage_ledger")'),
      newerLedger,
    );
    assert.equal(
      await cdp.evalJs('localStorage.getItem("dcc_desktop_workbench_mode")'),
      'gateway',
    );

    // Missing manifest (HTTP 404) transitions in-place to verified download via Refresh button.
    const unavailableText = await load(
      { compatibleRelease: null, available: false, offline: false },
      '官方尚未发布已验证的兼容安装包',
    );
    assert.match(unavailableText, /官方尚未发布已验证的兼容安装包/);
    const exactReleaseUrl = `https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v${requiredCompatibleVersion}`;
    await cdp.evalJs(`
      window.__DCC_RECOVERY_PROBE__ = {
        compatibleRelease: {
          version: ${JSON.stringify(requiredCompatibleVersion)},
          downloadUrl: ${JSON.stringify(exactReleaseUrl)},
          notesUrl: ${JSON.stringify(exactReleaseUrl)}
        },
        available: true,
        offline: false
      };
      document.querySelector('[data-testid="startup-recovery-refresh"]').click();
    `);
    await waitFor(cdp, 'document.querySelector(\'[data-testid="startup-recovery"]\').textContent.includes("检查并下载兼容版本")');
    const refreshedText = await cdp.evalJs('document.querySelector(\'[data-testid="startup-recovery"]\').textContent');
    assert.match(refreshedText, new RegExp(`最低兼容版本：v${requiredCompatibleVersion.replaceAll('.', '\\.')} 或更高`));
    assert.match(refreshedText, new RegExp(`已验证兼容版本：v${requiredCompatibleVersion.replaceAll('.', '\\.')}`));
    await cdp.evalJs('document.querySelector(\'[data-testid="startup-recovery-primary"]\').click()');
    await waitFor(cdp, `window.__DCC_OPENED_URLS__.includes(${JSON.stringify(exactReleaseUrl)})`);

    // A release newer than the running binary but still below the ledger floor must be rejected.
    const staleUrl = `https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v${staleAboveRunningVersion}`;
    const belowFloorText = await load({
      compatibleRelease: {
        version: staleAboveRunningVersion,
        downloadUrl: staleUrl,
        notesUrl: staleUrl,
      },
      available: true,
      offline: false,
    }, `最低兼容版本：v${requiredCompatibleVersion} 或更高`);
    assert.doesNotMatch(belowFloorText, /检查并下载兼容版本/);
    assert.match(belowFloorText, /检查兼容版本/);

    // English locale parity and keyboard operability.
    const englishText = await load({
      compatibleRelease: {
        version: requiredCompatibleVersion,
        downloadUrl: exactReleaseUrl,
        notesUrl: exactReleaseUrl,
      },
      available: true,
      offline: false,
    }, 'Check and download compatible version', 'en-US');
    assert.match(englishText, /Open this profile with a newer version of DCC Buddy/);
    assert.match(englishText, /View release notes/);
    assert.match(englishText, /Retry/);
    assert.match(englishText, /Quit/);
    assert.equal(await cdp.evalJs('document.activeElement?.getAttribute("data-testid")'), 'startup-recovery-primary');
    await cdp.evalJs('window.__DCC_OPENED_URLS__ = []');
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      text: '\r',
      unmodifiedText: '\r',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
    await waitFor(cdp, `window.__DCC_OPENED_URLS__.includes(${JSON.stringify(exactReleaseUrl)})`);

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 360,
      height: 640,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const bounds = await cdp.evalJs(`(() => {
      return Array.from(document.querySelectorAll('.dcc-startup-recovery-button')).map((btn) => {
        const r = btn.getBoundingClientRect();
        return { width: r.width, x: r.x, right: r.right };
      });
    })()`);
    assert.ok(bounds.length >= 4);
    for (const b of bounds) {
      assert.ok(b.width <= 360 && b.x >= 0 && b.right <= 360.5, `recovery button must fit 360px viewport: ${JSON.stringify(b)}`);
    }
    assert.equal(
      await cdp.evalJs('localStorage.getItem("dcc_desktop_storage_ledger")'),
      newerLedger,
    );
    assert.equal(
      await cdp.evalJs('localStorage.getItem("dcc_desktop_workbench_mode")'),
      'gateway',
    );
  } finally {
    session?.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
});
