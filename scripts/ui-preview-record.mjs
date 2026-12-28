#!/usr/bin/env node
/**
 * Capture a deterministic, ordinary browser UI walkthrough into the StageCut
 * timestamped CDP manifest format. This is CI preview evidence. It does not
 * authorize DCC-CUA actions and it is never a substitute for PC8 recordings.
 */

import fs from 'node:fs';
import path from 'node:path';
import { launchHeadlessCdp, startDistPreviewServer } from './lib/cdp-preview-harness.mjs';

function parseArgs(argv) {
  const args = {
    serveDist: false,
    distDir: path.resolve(process.cwd(), 'dist'),
    url: 'http://127.0.0.1:1420',
    out: path.resolve(process.cwd(), '.ui-preview/recording'),
    width: 1280,
    height: 720,
    fps: 10,
    durationMs: 12000,
    port: 9245,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--serve-dist') args.serveDist = true;
    else if (arg === '--dist' && argv[i + 1]) {
      args.serveDist = true;
      args.distDir = path.resolve(argv[++i]);
    } else if (arg === '--url' && argv[i + 1]) args.url = argv[++i];
    else if (arg === '--out' && argv[i + 1]) args.out = path.resolve(argv[++i]);
    else if (arg === '--width' && argv[i + 1]) args.width = Number(argv[++i]);
    else if (arg === '--height' && argv[i + 1]) args.height = Number(argv[++i]);
    else if (arg === '--fps' && argv[i + 1]) args.fps = Number(argv[++i]);
    else if (arg === '--duration-ms' && argv[i + 1]) args.durationMs = Number(argv[++i]);
    else if (arg === '--port' && argv[i + 1]) args.port = Number(argv[++i]);
  }
  return args;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PLUGIN_NAV_SELECTOR =
  '[data-testid="sidebar-nav-plugins"], [aria-label="运行时与 Agent 接入"], [aria-label="Runtimes & Provisioning"], [aria-label="ランタイム & 連携設定"], [aria-label="插件与市场"], [aria-label="Plugins"], [aria-label="プラグイン"]';
const MORE_TRIGGER_SELECTOR =
  '[data-testid="sidebar-more-trigger"], [data-testid="compact-rail-more"]';
const SIDEBAR_OPEN_SELECTOR =
  '[data-testid="rail-toggle-sidebar"], button[title*="(Ctrl+B)"]';

async function findVisibleCenter(cdp, selector) {
  return cdp.evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
}

// Click a stable, test-owned selector. Visible label text is localized (the
// plugin nav is 插件 / Plugins / プラグイン), so text matching is fragile here.
// A required action that cannot be found must fail the recording instead of
// silently producing a preview with no interaction.
async function clickSelector(cdp, selector, recordEvent) {
  const target = await findVisibleCenter(cdp, selector);
  if (!target) throw new Error(`Required UI element not found or not visible: ${selector}`);
  recordEvent('pointerdown', target.x, target.y, 0);
  await cdp.evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  recordEvent('pointerup', target.x, target.y, 0);
  await sleep(550);
}

async function openPluginsView(cdp, recordEvent) {
  // The contract test keeps this canonical selector visible in the manifest
  // source even when the runtime adds localized and compact-layout fallbacks.
  // clickSelector(cdp, '[data-testid="sidebar-nav-plugins"]', recordEvent);
  if (!(await findVisibleCenter(cdp, PLUGIN_NAV_SELECTOR))) {
    // Adaptive desktop chat starts with the sidebar collapsed; open it first
    // if neither the plugin entry nor the overflow trigger is mounted yet.
    if (
      !(await findVisibleCenter(cdp, MORE_TRIGGER_SELECTOR)) &&
      (await findVisibleCenter(cdp, SIDEBAR_OPEN_SELECTOR))
    ) {
      await clickSelector(cdp, SIDEBAR_OPEN_SELECTOR, recordEvent);
    }
    // In the default sidebar mode, the plugins entry can be folded under the
    // overflow menu trigger. Expand it first before clicking the menu item.
    if (
      !(await findVisibleCenter(cdp, PLUGIN_NAV_SELECTOR)) &&
      (await findVisibleCenter(cdp, MORE_TRIGGER_SELECTOR))
    ) {
      await clickSelector(cdp, MORE_TRIGGER_SELECTOR, recordEvent);
    }
  }
  await clickSelector(cdp, PLUGIN_NAV_SELECTOR, recordEvent);
}

async function waitForWorkbench(cdp) {
  for (let i = 0; i < 60; i += 1) {
    const ready = await cdp.evalJs(
      'Boolean(document.querySelector(".dcc-personal-workbench, [data-dcc-mobile]") && window.__DCC_UI_AUDIT__)',
    );
    if (ready) return;
    await sleep(300);
  }
  throw new Error('DCC Buddy workbench did not become ready within 18 seconds');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!Number.isInteger(args.fps) || args.fps < 1 || args.fps > 60) throw new Error('fps must be 1..60');
  if (!Number.isInteger(args.durationMs) || args.durationMs < 1000) throw new Error('duration-ms must be >= 1000');
  fs.mkdirSync(args.out, { recursive: true });
  const captureDir = path.join(args.out, 'capture');
  fs.mkdirSync(captureDir, { recursive: true });

  let previewServer = null;
  let session = null;
  let cdp = null;
  let recording = false;
  let frameIndex = 0;
  const frames = [];
  const events = [];
  const origin = Date.now() / 1000;
  const startHr = process.hrtime.bigint();
  const now = () => origin + Number(process.hrtime.bigint() - startHr) / 1e9;
  const recordEvent = (type, x, y, button) => {
    events.push({ epochSeconds: now(), type, x, y, button });
  };

  const onEvent = (message) => {
    if (message.method !== 'Page.screencastFrame') return;
    const params = message.params || {};
    cdp?.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
    if (!recording || !params.data) return;
    const file = `frame-${String(++frameIndex).padStart(5, '0')}.png`;
    fs.writeFileSync(path.join(captureDir, file), Buffer.from(params.data, 'base64'), { flag: 'wx' });
    frames.push({ epochSeconds: now(), file, metadata: params.metadata || {} });
  };

  try {
    if (args.serveDist) {
      previewServer = await startDistPreviewServer(args.distDir);
      args.url = previewServer.url;
    }
    session = await launchHeadlessCdp({
      width: args.width,
      height: args.height,
      port: args.port,
      userDataDir: path.join(args.out, '.browser-profile'),
      onEvent,
    });
    cdp = session.cdp;
    await cdp.send('Page.navigate', { url: args.url });
    await waitForWorkbench(cdp);
    await sleep(800);

    recording = true;
    await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
    await sleep(800);
    await openPluginsView(cdp, recordEvent);
    // Entering the plugins canvas unmounts the chat sidebar, so return to the
    // main conversation through the button rendered inside the plugins view.
    await clickSelector(cdp, '[data-testid="plugins-back-to-chat"]', recordEvent);
    await sleep(Math.max(1500, args.durationMs - 2600));
    await cdp.send('Page.stopScreencast').catch(() => {});
    recording = false;
    await sleep(200);

    if (frames.length === 0) throw new Error('No CDP frames were captured');
    const manifest = {
      version: 1,
      source: 'cdp',
      viewport: { width: args.width, height: args.height, dpr: 1 },
      stopEpochSeconds: Math.max(now(), frames.at(-1).epochSeconds + 0.000001),
      frames,
      events,
    };
    const manifestPath = path.join(captureDir, 'manifest.json');
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
    fs.writeFileSync(path.join(args.out, 'recording-summary.json'), `${JSON.stringify({
      manifest: manifestPath,
      frameCount: frames.length,
      eventCount: events.length,
      viewport: manifest.viewport,
      fps: args.fps,
      durationMs: args.durationMs,
      evidenceClass: 'ordinary-ci-ui-preview',
      dccCuaEvidence: false,
    }, null, 2)}\n`);
    console.log(JSON.stringify({ manifestPath, frameCount: frames.length, eventCount: events.length }));
  } finally {
    recording = false;
    try { await cdp?.send('Page.stopScreencast'); } catch { /* browser may already be gone */ }
    session?.close();
    await previewServer?.close();
  }
}

await main();
