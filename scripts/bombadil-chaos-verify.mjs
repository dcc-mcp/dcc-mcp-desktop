#!/usr/bin/env node
/**
 * Cross-Platform Bombadil-Compatible Autonomous Chaos & Property Invariant Runner.
 *
 * Explores chaotic state transitions across DCC Buddy Desktop (workspace modes,
 * Live DCC Viewport Stage, Feed, Settings, Headless MCP Hub, keyboard shortcuts)
 * over pure headless Chrome/Chromium/Edge CDP (zero Playwright dependency) while
 * continuously asserting `window.__DCC_CONTRACT__.checkInvariants()` + zero uncaught
 * runtime exceptions.
 *
 * Usage:
 *   node scripts/bombadil-chaos-verify.mjs --serve-dist --out ./.audit-output/bombadil-report.json
 *   node scripts/bombadil-chaos-verify.mjs --url "http://127.0.0.1:4173/?cuemesh=http://127.0.0.1:17488" --steps 16
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchHeadlessCdp, startDistPreviewServer } from './lib/cdp-preview-harness.mjs';

function parseArgs(argv) {
  const opts = {
    url: 'http://127.0.0.1:4173/?cuemesh=http://127.0.0.1:17488',
    serveDist: false,
    distDir: path.resolve(process.cwd(), 'dist'),
    steps: 16,
    out: '',
    port: 9231,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (a === '--serve-dist') opts.serveDist = true;
    else if (a === '--dist' && argv[i + 1]) {
      opts.serveDist = true;
      opts.distDir = path.resolve(argv[++i]);
    } else if (a === '--steps' && argv[i + 1]) opts.steps = Number(argv[++i]);
    else if (a === '--out' && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (a === '--port' && argv[i + 1]) opts.port = Number(argv[++i]);
  }
  return opts;
}

async function waitMs(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const previewServer = opts.serveDist ? await startDistPreviewServer(opts.distDir) : null;
  const targetUrl = previewServer ? previewServer.url : opts.url;
  const userDataDir = path.join(os.tmpdir(), `dcc-bombadil-cdp-${process.pid}-${Date.now()}`);

  const pageErrors = [];
  const violations = [];
  const skipped = [];
  const trace = [];

  let session = null;
  try {
    session = await launchHeadlessCdp({
      width: 1440,
      height: 900,
      port: opts.port,
      userDataDir,
      onException: (details) => {
        pageErrors.push(details?.exception?.description || details?.text || 'Uncaught runtime exception');
      },
    });
    const { cdp } = session;

    const clickMatchingButton = (texts, selectors = []) =>
      cdp.evalJs(`(() => {
        for (const sel of ${JSON.stringify(selectors)}) {
          const el = document.querySelector(sel);
          if (el && el.getBoundingClientRect().width > 0) {
            el.click();
            return true;
          }
        }
        const btns = Array.from(document.querySelectorAll('button'));
        for (const txt of ${JSON.stringify(texts)}) {
          const hit = btns.find((b) => {
            const r = b.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return false;
            return (b.textContent || '').includes(txt) || (b.title || '').includes(txt) || (b.getAttribute('aria-label') || '').includes(txt);
          });
          if (hit) {
            hit.click();
            return true;
          }
        }
        return false;
      })()`);

    const dispatchKey = async (key, code, modifiers = 0) => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers });
    };

    const checkState = async (stepName) => {
      const result = await cdp.evalJs(`(() => {
        const api = window.__DCC_CONTRACT__;
        if (!api) return { missing: true };
        return api.checkInvariants();
      })()`);
      trace.push({
        step: stepName,
        ok: Boolean(result?.ok),
        workspaceMode: result?.snapshot?.workspaceMode,
        railView: result?.snapshot?.railView,
        activeRightTabKind: result?.snapshot?.activeRightTabKind,
        uiAuditErrors: result?.snapshot?.uiAuditErrors,
        telemetrySpanCount: result?.snapshot?.telemetrySpanCount,
      });
      if (!result || result.missing || !result.ok) {
        violations.push({ step: stepName, result });
      }
    };

    const actions = [
      {
        name: 'initial-muse-mount',
        run: async () => {
          await waitMs(800);
        },
      },
      {
        name: 'open-settings-switch-workbench',
        run: async () => {
          if (await clickMatchingButton(['模式与设置', '设置'])) {
            await waitMs(350);
            await clickMatchingButton(['研发工作台', 'Studio']);
            await waitMs(350);
          }
        },
      },
      {
        name: 'inspect-headless-hub-and-probe-workbuddy',
        run: async () => {
          await cdp.evalJs(`(() => {
            const card = document.querySelector('[data-testid="headless-service-hub-card"]');
            if (card) card.scrollIntoView({ block: 'center' });
          })()`);
          await waitMs(250);
          await clickMatchingButton([], ['[data-testid="headless-probe-workbuddy-btn"]']);
          await waitMs(500);
        },
      },
      {
        name: 'return-from-settings',
        run: async () => {
          await clickMatchingButton(['返回主对话', '返回']);
          await waitMs(400);
        },
      },
      {
        name: 'open-live-dcc-viewport-stage',
        run: async () => {
          await clickMatchingButton([], ['[data-testid="right-pane-open-live-viewport"]', '[data-testid="rail-open-dcc-viewport"]']);
          await waitMs(550);
        },
      },
      {
        name: 'toggle-viewport-autofollow-and-annotate',
        run: async () => {
          // Autofollow lives inside the overflow tools popover. Open it first,
          // otherwise the button is absent and the interaction would be a no-op.
          if (await clickMatchingButton([], ['[data-testid="viewport-more-tools-btn"]'])) {
            await waitMs(120);
            const autofollowBefore = await cdp.evalJs(`(() => {
              const el = document.querySelector('[data-testid="viewport-autofollow-btn"]');
              return el ? el.getAttribute('aria-pressed') || String(Boolean(el.querySelector('svg.text-\\[var\\(--dcc-connected\\)\\]'))) : null;
            })()`);
            if (await clickMatchingButton([], ['[data-testid="viewport-autofollow-btn"]'])) {
              await waitMs(180);
              const autofollowAfter = await cdp.evalJs(`(() => {
                const el = document.querySelector('[data-testid="viewport-autofollow-btn"]');
                return el ? el.getAttribute('aria-pressed') || String(Boolean(el.querySelector('svg.text-\\[var\\(--dcc-connected\\)\\]'))) : null;
              })()`);
              if (autofollowBefore !== null && autofollowAfter !== null && autofollowBefore === autofollowAfter) {
                violations.push('viewport autofollow toggle did not change state');
              }
            }
          } else {
            skipped.push('viewport tools menu unavailable; autofollow not tested');
          }
          if (await clickMatchingButton([], ['[data-testid="viewport-annotate-btn"]'])) {
            await waitMs(200);
            await clickMatchingButton([], ['[data-testid="viewport-annotate-btn"]']);
          }
        },
      },
      {
        name: 'visit-feed-and-back-via-alt-left',
        run: async () => {
          if (await clickMatchingButton(['灵感动态'])) {
            await waitMs(450);
            await dispatchKey('ArrowLeft', 'ArrowLeft', 1); // Alt = 1
            await waitMs(350);
          }
        },
      },
      {
        name: 'open-profile-drawer-and-escape',
        run: async () => {
          await dispatchKey('I', 'KeyI', 2 | 8); // Ctrl (2) + Shift (8)
          await waitMs(350);
          await dispatchKey('Escape', 'Escape', 0);
          await waitMs(300);
        },
      },
      {
        name: 'switch-back-to-muse-personal-mode',
        run: async () => {
          if (await clickMatchingButton(['模式与设置', '设置'])) {
            await waitMs(300);
            await clickMatchingButton(['Muse', '极简个人助理', 'Companion']);
            await waitMs(300);
            await clickMatchingButton(['返回主对话', '返回']);
            await waitMs(350);
          }
        },
      },
    ];

    await cdp.send('Page.navigate', { url: targetUrl });
    // Accept either supported mounted root (desktop or mobile) so a mobile
    // target can proceed; a clean loading DOM still fails the gate.
    const mountedRoot = 'document.querySelector(".dcc-personal-workbench, [data-dcc-mobile]")';
    let ready = false;
    for (let i = 0; i < 60 && !ready; i += 1) {
      ready = await cdp.evalJs(`Boolean(window.__DCC_CONTRACT__ && ${mountedRoot})`);
      if (!ready) await waitMs(250);
    }
    if (!ready) throw new Error('Workbench/contract bridge did not become ready within 15s');
    await waitMs(600);

    for (let i = 0; i < Math.min(opts.steps, actions.length); i += 1) {
      const act = actions[i];
      await act.run();
      await checkState(act.name);
    }

    const report = {
      ok: pageErrors.length === 0 && violations.length === 0,
      targetUrl,
      checkedStates: trace.length,
      pageErrors,
      violations,
      skipped,
      trace,
    };

    if (opts.out) {
      fs.mkdirSync(path.dirname(opts.out), { recursive: true });
      fs.writeFileSync(opts.out, JSON.stringify(report, null, 2));
    }

    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) {
      process.exitCode = 1;
    }
  } finally {
    session?.close();
    if (previewServer) await previewServer.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
