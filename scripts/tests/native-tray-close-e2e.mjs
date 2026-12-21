#!/usr/bin/env node
/**
 * Native Tray & Close-to-Tray Preference E2E Verification using bundled `dcc-cua` (#95).
 *
 * Verifies all three close preferences (`ask`, `minimize_to_tray`, `quit_app`) on Windows
 * against a real `dcc-mcp-desktop.exe` instance running with an isolated temporary data dir:
 *   1. `minimize_to_tray`: closing the main window hides the window while keeping the process alive in tray.
 *   2. `ask`: closing the main window keeps the window open and renders the close confirmation prompt.
 *   3. `quit_app`: closing the main window terminates the desktop process cleanly.
 *
 * Uses the bundled `dcc-cua` sidecar (`src-tauri/binaries/dcc-cua-*.exe`) to inspect native
 * window visibility and send native close actions that WebView-only automation cannot observe.
 *
 * Usage:
 *   node scripts/tests/native-tray-close-e2e.mjs --desktop <path/to/dcc-mcp-desktop.exe> --out .tray-e2e
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const CLOSE_BEHAVIOR_STORAGE_KEY = 'dcc_buddy_close_behavior_v1';

function parseArgs(argv) {
  const opts = {
    desktop: null,
    cua: null,
    outDir: path.join(REPO_ROOT, '.tray-e2e-output'),
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--desktop' && argv[i + 1]) opts.desktop = path.resolve(argv[++i]);
    else if (argv[i] === '--cua' && argv[i + 1]) opts.cua = path.resolve(argv[++i]);
    else if (argv[i] === '--out' && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
  }
  return opts;
}

function locateBinary(candidates) {
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function runDccCua(cuaBin, args) {
  const out = execFileSync(cuaBin, args, {
    encoding: 'utf8',
    timeout: 15000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return out.trim();
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function waitMs(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function setClosePreferenceViaCdp(cdpPort, pref) {
  const origin = `http://127.0.0.1:${cdpPort}`;
  let target = null;
  for (let i = 0; i < 40; i += 1) {
    try {
      const resp = await fetch(`${origin}/json/list`, { signal: AbortSignal.timeout(3000) });
      if (resp.ok) {
        const list = await resp.json();
        target = list.find(
          (t) =>
            t.type === 'page' &&
            t.webSocketDebuggerUrl &&
            !/tray\.html|^devtools:|^chrome-extension:/i.test(String(t.url || '')),
        );
        if (target) break;
      }
    } catch {
      // retry while WebView2 boots
    }
    await waitMs(250);
  }
  assert.ok(target?.webSocketDebuggerUrl, `Desktop WebView2 CDP endpoint did not come ready on port ${cdpPort}`);

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP handshake timed out')), 5000);
    ws.addEventListener(
      'open',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    ws.addEventListener(
      'error',
      () => {
        clearTimeout(timer);
        reject(new Error('CDP handshake error'));
      },
      { once: true },
    );
  });

  try {
    const evalJs = (expression) =>
      new Promise((resolve, reject) => {
        const id = Math.floor(Math.random() * 100000) + 1;
        const timer = setTimeout(() => reject(new Error('CDP Runtime.evaluate timed out')), 8000);
        const onMsg = (ev) => {
          const msg = JSON.parse(String(ev.data));
          if (msg.id !== id) return;
          clearTimeout(timer);
          ws.removeEventListener('message', onMsg);
          if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else resolve(msg.result?.result?.value);
        };
        ws.addEventListener('message', onMsg);
        ws.send(
          JSON.stringify({
            id,
            method: 'Runtime.evaluate',
            params: { expression, returnByValue: true, awaitPromise: true },
          }),
        );
      });

    // Wait for workbench mount, dismiss first-run wizard if shown, and write the exact localStorage key
    // read by `DesktopExitPrompt.tsx` (`dcc_buddy_close_behavior_v1`).
    for (let i = 0; i < 30; i += 1) {
      const ready = await evalJs('Boolean(window.__DCC_CONTRACT__?.snapshot?.()?.workbenchRootAlive)');
      if (ready) break;
      await waitMs(250);
    }
    const stored = await evalJs(`(() => {
      localStorage.setItem(${JSON.stringify(CLOSE_BEHAVIOR_STORAGE_KEY)}, ${JSON.stringify(pref)});
      const modal = document.querySelector('[data-testid="onboarding-wizard-modal"]');
      if (modal) {
        const skip = [...modal.querySelectorAll('button')].find((b) =>
          /跳过|skip|稍后|关闭|close/i.test([b.getAttribute('aria-label'), b.getAttribute('title'), b.textContent].filter(Boolean).join(' '))
        );
        if (skip) skip.click();
      }
      return localStorage.getItem(${JSON.stringify(CLOSE_BEHAVIOR_STORAGE_KEY)});
    })()`);
    assert.equal(stored, pref, `Expected ${CLOSE_BEHAVIOR_STORAGE_KEY} to persist as ${pref}, got ${stored}`);
  } finally {
    try {
      ws.close();
    } catch {
      // ignore
    }
  }
}

async function verifyPreference({ desktopBin, cuaBin, pref }) {
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), `dcc-tray-e2e-${pref}-`));
  const cdpPort = await getFreePort();
  const gatewayPort = await getFreePort();
  const buddyPort = await getFreePort();
  const cuePort = await getFreePort();
  const registryDir = path.join(tempHome, 'registry');
  const cueHome = path.join(tempHome, 'cuemesh-home');
  fs.mkdirSync(registryDir, { recursive: true });
  fs.mkdirSync(cueHome, { recursive: true });

  const child = spawn(desktopBin, [], {
    cwd: path.dirname(desktopBin),
    env: {
      ...process.env,
      DCC_MCP_DESKTOP_ISOLATED: '1',
      DCC_MCP_CDP_PORT: String(cdpPort),
      DCC_BUDDY_HOME: tempHome,
      DCC_BUDDY_DATA_DIR: tempHome,
      DCC_MCP_GATEWAY_PORT: String(gatewayPort),
      DCC_MCP_REMOTE_PORT: '0',
      DCC_MCP_REGISTRY_DIR: registryDir,
      DCC_MCP_GATEWAY_ADMIN_DB: path.join(tempHome, 'gateway-admin.sqlite'),
      AGENT_BUDDY_HTTP_ADDR: `127.0.0.1:${buddyPort}`,
      DCC_BUDDY_HTTP_ADDR: `127.0.0.1:${buddyPort}`,
      DCC_BUDDY_CUEMESH_PORT: String(cuePort),
      CUEMESH_HOME: cueHome,
      CUEMESH_AUTO_UPGRADE: 'off',
    },
    stdio: 'ignore',
  });

  try {
    await setClosePreferenceViaCdp(cdpPort, pref);

    // Wait for window to become discoverable via pinned `dcc-cua list --json`
    let foundWindow = false;
    for (let i = 0; i < 30; i += 1) {
      try {
        const winList = runDccCua(cuaBin, ['list', '--json']);
        if (winList.includes(String(child.pid))) {
          foundWindow = true;
          break;
        }
      } catch {
        // retry while desktop initializes
      }
      await waitMs(500);
    }
    assert.ok(foundWindow, `Desktop main window did not appear in dcc-cua list for preference=${pref}`);

    // Send native Alt+F4 close request via pinned `dcc-cua hotkey --pid <pid> --key ALT --key F4`
    runDccCua(cuaBin, ['hotkey', '--pid', String(child.pid), '--key', 'ALT', '--key', 'F4']);
    await waitMs(1500);

    const aliveAfterClose = isProcessAlive(child.pid);
    let visibleAfterClose = false;
    try {
      const afterList = runDccCua(cuaBin, ['list', '--json']);
      visibleAfterClose = afterList.includes(String(child.pid));
    } catch {
      visibleAfterClose = false;
    }

    if (pref === 'quit_app') {
      assert.equal(aliveAfterClose, false, 'quit_app preference must exit the desktop process on close');
    } else if (pref === 'minimize_to_tray') {
      assert.equal(aliveAfterClose, true, 'minimize_to_tray must keep desktop process alive in system tray');
      assert.equal(visibleAfterClose, false, 'minimize_to_tray must hide the main window');
    } else if (pref === 'ask') {
      assert.equal(aliveAfterClose, true, 'ask preference must keep desktop process alive while prompting');
      assert.equal(visibleAfterClose, true, 'ask preference must keep main window visible to show close prompt');
    }

    return { pref, aliveAfterClose, visibleAfterClose, passed: true };
  } finally {
    try {
      child.kill('SIGKILL');
      child.unref();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tempHome, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

async function main() {
  if (process.platform !== 'win32') {
    console.log('native-tray-close-e2e: Windows-only native tray check (skipped cleanly on non-Windows).');
    process.exit(0);
  }
  const opts = parseArgs(process.argv.slice(2));
  const desktopBin = locateBinary([
    opts.desktop,
    path.join(REPO_ROOT, 'src-tauri', 'target', 'debug', 'dcc-mcp-desktop.exe'),
    path.join(REPO_ROOT, 'src-tauri', 'target', 'release', 'dcc-mcp-desktop.exe'),
    path.join(REPO_ROOT, 'src-tauri', 'target', 'x86_64-pc-windows-msvc', 'release', 'dcc-mcp-desktop.exe'),
  ]);
  const cuaBin = locateBinary([
    opts.cua,
    path.join(REPO_ROOT, 'src-tauri', 'binaries', 'dcc-cua-x86_64-pc-windows-msvc.exe'),
  ]);

  assert.ok(desktopBin, 'dcc-mcp-desktop.exe not found; build desktop or pass --desktop <path>');
  assert.ok(cuaBin, 'dcc-cua sidecar not found; run `just fetch-sidecars-windows` first');

  fs.mkdirSync(opts.outDir, { recursive: true });
  const results = [];
  for (const pref of ['minimize_to_tray', 'ask', 'quit_app']) {
    const res = await verifyPreference({ desktopBin, cuaBin, pref });
    results.push(res);
    console.log(`  PASS  close preference=${pref} (alive=${res.aliveAfterClose}, visible=${res.visibleAfterClose})`);
  }

  fs.writeFileSync(
    path.join(opts.outDir, 'native-tray-close-report.json'),
    JSON.stringify({ passed: true, results, finishedAt: new Date().toISOString() }, null, 2),
  );
  console.log('\nALL 3 NATIVE TRAY CLOSE PREFERENCES PASSED.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
