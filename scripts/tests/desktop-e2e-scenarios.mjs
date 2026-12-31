#!/usr/bin/env node
/**
 * Deterministic Core Desktop Flow E2E Scenarios + Visual Screenshot Baselines (#95).
 *
 * Exercises five end-to-end user flows using accessible roles/names and
 * `window.__DCC_CONTRACT__.snapshot()` state readback against the deterministic
 * CueMesh fixture (zero external model provider required), plus optional live
 * `--cdp http://127.0.0.1:9333` attachment to a real Windows desktop window:
 *
 *   1. Send message from composer -> assert streaming indicator & final streamed reply.
 *   2. Stop/cancel a running turn -> assert streaming ends and thread returns to idle.
 *   3. Tool approval -> assert `inline-approval-card`, exercise BOTH Approve and Deny.
 *   4. Switch workspace modes (Muse / Studio / Codex+Dots) -> assert `workspaceMode` & layout.
 *   5. Open & close live DCC viewport stage -> assert `activeRightTabKind` & `liveViewportStageMounted`.
 *   6. Fixed viewport (`1280x720`, `1440x900`) & theme (`dark`, `light`) visual screenshot baselines
 *      with deterministic PNG pixel-diff threshold and `--update-baselines` support.
 *
 * Usage:
 *   node scripts/tests/desktop-e2e-scenarios.mjs --out .e2e-output
 *   node scripts/tests/desktop-e2e-scenarios.mjs --visual-check --out .e2e-output
 *   node scripts/tests/desktop-e2e-scenarios.mjs --update-baselines
 *   node scripts/tests/desktop-e2e-scenarios.mjs --cdp http://127.0.0.1:9333 --out .e2e-real
 *   node scripts/tests/desktop-e2e-scenarios.mjs --allow-runtime-issues
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchHeadlessCdp } from '../lib/cdp-preview-harness.mjs';
import { createRuntimeTripwire } from '../lib/e2e-runtime-tripwire.mjs';
import { startDeterministicE2eFixture } from '../lib/e2e-fixture-server.mjs';
import { comparePngBuffers } from '../lib/png-diff.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const BASELINES_DIR = path.join(REPO_ROOT, 'tests', 'visual-baselines');

const VISUAL_PROFILES = [
  { name: 'dark-1280x720', theme: 'dark', width: 1280, height: 720 },
  { name: 'dark-1440x900', theme: 'dark', width: 1440, height: 900 },
  { name: 'light-1280x720', theme: 'light', width: 1280, height: 720 },
];

function parseArgs(argv) {
  const opts = {
    cdp: null,
    outDir: path.join(REPO_ROOT, '.e2e-scenarios-output'),
    visualCheck: false,
    updateBaselines: false,
    allowRuntimeIssues: false,
    requireExecuted: false,
    maxDiffRatio: 0.02,
    port: 9244,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--cdp' && argv[i + 1]) opts.cdp = argv[++i];
    else if (a === '--out' && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
    else if (a === '--visual-check') opts.visualCheck = true;
    else if (a === '--update-baselines') opts.updateBaselines = true;
    else if (a === '--allow-runtime-issues') opts.allowRuntimeIssues = true;
    else if (a === '--require-executed') opts.requireExecuted = true;
    else if (a === '--max-diff' && argv[i + 1]) opts.maxDiffRatio = Number(argv[++i]) || 0.02;
    else if (a === '--port' && argv[i + 1]) opts.port = Number(argv[++i]) || 9244;
  }
  return opts;
}

export function classifyScenarioOutcome(detail) {
  if (
    detail &&
    typeof detail === 'object' &&
    typeof detail.skippedReason === 'string' &&
    detail.skippedReason.trim().length > 0
  ) {
    return {
      status: 'skipped',
      skippedReason: detail.skippedReason.trim(),
    };
  }
  return {
    status: 'pass',
    skippedReason: null,
  };
}

export function summarizeScenarioReport(scenarios, { requireExecuted = false } = {}) {
  const list = Array.isArray(scenarios) ? scenarios : [];
  const total = list.length;
  const passed = list.filter((s) => s?.status === 'pass').length;
  const failed = list.filter((s) => s?.status === 'fail').length;
  const skipped = list.filter((s) => s?.status === 'skipped').length;
  const requiredScenarios = list.filter((s) => s?.required !== false);
  const optionalScenarios = list.filter((s) => s?.required === false);
  const requiredTotal = requiredScenarios.length;
  const requiredPassed = requiredScenarios.filter((s) => s?.status === 'pass').length;
  const requiredSkipped = requiredScenarios.filter((s) => s?.status === 'skipped').length;
  const requiredFailed = requiredScenarios.filter((s) => s?.status === 'fail').length;
  const optionalTotal = optionalScenarios.length;
  const optionalPassed = optionalScenarios.filter((s) => s?.status === 'pass').length;
  const optionalSkipped = optionalScenarios.filter((s) => s?.status === 'skipped').length;
  const optionalFailed = optionalScenarios.filter((s) => s?.status === 'fail').length;
  const qualificationStatus =
    failed > 0 || requiredFailed > 0
      ? 'fail'
      : requiredSkipped > 0
        ? 'incomplete'
        : passed > 0
          ? 'qualified'
          : 'incomplete';
  return {
    total,
    passed,
    failed,
    skipped,
    requiredTotal,
    requiredPassed,
    requiredSkipped,
    requiredFailed,
    optionalTotal,
    optionalPassed,
    optionalSkipped,
    optionalFailed,
    qualificationStatus,
    releaseQualified: qualificationStatus === 'qualified',
    executedPassed: failed === 0 && passed > 0,
    requireExecuted: Boolean(requireExecuted),
  };
}

export function finalizeScenarioReportOnError(report, error, { requireExecuted = false } = {}) {
  const baseSummary = summarizeScenarioReport(report?.scenarios, { requireExecuted });
  const message = error instanceof Error ? error.message : String(error);
  const isIncompleteQualificationError =
    baseSummary.failed === 0 &&
    baseSummary.requiredSkipped > 0 &&
    message.startsWith('Incomplete E2E qualification:');
  const qualificationStatus = isIncompleteQualificationError ? 'incomplete' : 'fail';
  const summary = {
    ...baseSummary,
    qualificationStatus,
    releaseQualified: false,
    executedPassed: isIncompleteQualificationError ? baseSummary.executedPassed : false,
  };
  if (report && typeof report === 'object') {
    report.summary = summary;
    report.qualificationStatus = qualificationStatus;
    report.releaseQualified = false;
    report.executedPassed = summary.executedPassed;
    report.passed = false;
    report.error = message;
  }
  return summary;
}

export async function executeScenario({
  name,
  required = true,
  fn,
  runtimeTripwire,
  allowRuntimeIssues = false,
  getSnapshot = null,
  logger = console,
  onResult = null,
}) {
  const t0 = Date.now();
  const issueMark = runtimeTripwire?.mark ? runtimeTripwire.mark() : null;
  try {
    const detail = await fn();
    if (!allowRuntimeIssues && runtimeTripwire?.assertClean && issueMark !== null) {
      runtimeTripwire.assertClean(issueMark, name);
    }
    const ms = Date.now() - t0;
    const outcome = classifyScenarioOutcome(detail);
    const runtimeIssues =
      runtimeTripwire?.issuesSince && issueMark !== null ? runtimeTripwire.issuesSince(issueMark) : [];
    const entry =
      outcome.status === 'skipped'
        ? {
            name,
            required: required !== false,
            status: 'skipped',
            skippedReason: outcome.skippedReason,
            durationMs: ms,
            detail: detail ?? null,
            runtimeIssues,
          }
        : {
            name,
            required: required !== false,
            status: 'pass',
            durationMs: ms,
            detail: detail ?? null,
            runtimeIssues,
          };
    if (outcome.status === 'skipped') {
      logger.log(`  SKIP  ${name} (${ms}ms): ${outcome.skippedReason}`);
    } else {
      logger.log(`  PASS  ${name} (${ms}ms)`);
    }
    onResult?.(entry);
    return entry;
  } catch (err) {
    const ms = Date.now() - t0;
    const snap = getSnapshot ? await getSnapshot().catch(() => null) : null;
    const runtimeIssues =
      runtimeTripwire?.issuesSince && issueMark !== null ? runtimeTripwire.issuesSince(issueMark) : [];
    const failure = {
      name,
      required: required !== false,
      status: 'fail',
      durationMs: ms,
      error: err instanceof Error ? err.message : String(err),
      snapshot: snap,
      runtimeIssues,
    };
    if (err && typeof err === 'object' && Array.isArray(err.auditIssues)) {
      failure.auditIssues = err.auditIssues;
    }
    logger.error(`  FAIL  ${name} (${ms}ms): ${err instanceof Error ? err.message : err}`);
    onResult?.(failure);
    throw err;
  }
}

class LiveCdpHandle {
  constructor(ws, runtimeTripwire) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.runtimeTripwire = runtimeTripwire;
    this.closed = false;

    const failAll = (reason) => {
      if (this.closed) return;
      this.closed = true;
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error(reason));
      }
      this.pending.clear();
    };

    ws.addEventListener('close', () => failAll('Live WebView2 CDP socket closed unexpectedly'));
    ws.addEventListener('error', () => failAll('Live WebView2 CDP socket errored'));
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      this.runtimeTripwire?.observe(msg);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  send(method, params = {}, timeoutMs = 15000) {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP socket not open while sending ${method}`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`CDP command ${method} timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  }

  async capturePng() {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    return Buffer.from(data, 'base64');
  }

  close() {
    this.closed = true;
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error('LiveCdpHandle closed'));
    }
    this.pending.clear();
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function connectToMainWindowCdp(cdpOrigin, runtimeTripwire) {
  for (let i = 0; i < 40; i += 1) {
    let ws = null;
    try {
      const resp = await fetch(`${cdpOrigin.replace(/\/$/, '')}/json/list`, {
        signal: AbortSignal.timeout(4000),
      });
      if (resp.ok) {
        const targets = await resp.json();
        const mainTarget =
          targets.find(
            (t) =>
              t.type === 'page' &&
              t.webSocketDebuggerUrl &&
              !/tray\.html|^devtools:|^chrome-extension:/i.test(String(t.url || '')),
          ) || targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (mainTarget) {
          ws = new WebSocket(mainTarget.webSocketDebuggerUrl);
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('CDP WebSocket handshake timed out')), 5000);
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
              (ev) => {
                clearTimeout(timer);
                reject(new Error(ev?.message || 'CDP WebSocket handshake failed'));
              },
              { once: true },
            );
          });
          const handle = new LiveCdpHandle(ws, runtimeTripwire);
          await handle.send('Page.enable');
          await handle.send('Runtime.enable');
          return handle;
        }
      }
    } catch {
      try {
        ws?.close();
      } catch {
        // ignore
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Could not attach to main desktop window at ${cdpOrigin}`);
}

async function waitUntil(evalFn, predicateExpr, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await evalFn(`Boolean(${predicateExpr})`);
    if (val) return true;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
}

/**
 * Fill composer textarea via accessible role (`textbox`) and trigger Send via accessible button.
 */
async function submitComposerPrompt(evalFn, promptText) {
  const ok = await evalFn(`(() => {
    const box =
      document.querySelector('textarea[role="textbox"], textarea[data-testid="composer-textarea"], textarea') ||
      document.querySelector('[role="textbox"]');
    if (!box) return false;
    box.focus();
    const proto = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value');
    if (proto?.set) proto.set.call(box, ${JSON.stringify(promptText)});
    else box.value = ${JSON.stringify(promptText)};
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  assert.ok(ok, 'Composer textbox must be discoverable');

  await new Promise((r) => setTimeout(r, 120));
  const clicked = await evalFn(`(() => {
    const buttons = [...document.querySelectorAll('button')];
    const sendBtn = buttons.find((b) => {
      if (b.disabled) return false;
      const name = [b.getAttribute('aria-label'), b.getAttribute('title'), b.getAttribute('data-testid'), b.textContent]
        .filter(Boolean)
        .join(' ');
      return /发送|send|composer-send-btn/i.test(name);
    });
    if (sendBtn) {
      sendBtn.click();
      return 'button';
    }
    const box = document.querySelector('textarea');
    if (box) {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      return 'enter';
    }
    return null;
  })()`);
  assert.ok(clicked, 'Send button or Enter submit must succeed');
}

async function runScenarios(argv) {
  const opts = parseArgs(argv);
  const requireExecuted = opts.requireExecuted || process.env.CI === 'true';
  if (opts.updateBaselines && process.env.CI === 'true') {
    throw new Error('Refusing to update visual baselines in CI; run the read-only --visual-check gate.');
  }
  fs.mkdirSync(opts.outDir, { recursive: true });

  const report = {
    startedAt: new Date().toISOString(),
    mode: opts.cdp ? 'real-window-cdp' : 'headless-fixture',
    scenarios: [],
    visualBaselines: [],
    allowRuntimeIssues: opts.allowRuntimeIssues,
    requireExecuted,
    runtimeIssues: [],
    summary: summarizeScenarioReport([], { requireExecuted }),
    qualificationStatus: 'incomplete',
    releaseQualified: false,
    executedPassed: false,
    passed: false,
  };

  const runtimeTripwire = createRuntimeTripwire();
  let fixture = null;
  let headless = null;
  let liveCdp = null;

  const evalJs = async (expr) => (liveCdp ? liveCdp.eval(expr) : headless.cdp.evalJs(expr));
  const sendCdp = async (method, params = {}) =>
    liveCdp ? liveCdp.send(method, params) : headless.cdp.send(method, params);
  const capturePng = async () => {
    if (liveCdp) return liveCdp.capturePng();
    const { data } = await headless.cdp.send('Page.captureScreenshot', { format: 'png' });
    return Buffer.from(data, 'base64');
  };

  const runScenario = (name, fn, { required = true } = {}) =>
    executeScenario({
      name,
      required,
      fn,
      runtimeTripwire,
      allowRuntimeIssues: opts.allowRuntimeIssues,
      getSnapshot: () => evalJs('window.__DCC_CONTRACT__?.snapshot?.() ?? null'),
      onResult: (entry) => report.scenarios.push(entry),
    });

  const suiteIssueMark = runtimeTripwire.mark();
  let failure = null;
  try {
    if (opts.cdp) {
      liveCdp = await connectToMainWindowCdp(opts.cdp, runtimeTripwire);
    } else {
      fixture = await startDeterministicE2eFixture(path.join(REPO_ROOT, 'dist'));
      const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-e2e-scenarios-profile-'));
      headless = await launchHeadlessCdp({
        width: 1440,
        height: 900,
        port: opts.port,
        userDataDir: profileDir,
        onEvent: (message) => runtimeTripwire.observe(message),
      });
      // Pin locale, guidance state, and wall-clock time before document scripts run
      // so visual baselines stay deterministic across CI runners and time zones.
      const fixedNowMs = Date.parse('2026-12-18T03:54:00.000Z');
      await sendCdp('Emulation.setTimezoneOverride', { timezoneId: 'UTC' });
      await sendCdp('Page.addScriptToEvaluateOnNewDocument', {
        source: `
          try {
            localStorage.setItem('dcc_buddy_guidance_state_v1', JSON.stringify({
              schemaVersion: 1,
              onboardingStatus: 'skipped',
              microTourCompleted: true,
              tutorialsEnabled: false,
              lastSeenShowcaseVersion: '0.1.99',
            }));
            localStorage.setItem('dcc_buddy_workbench_prefs_v2', JSON.stringify({ locale: 'zh-CN' }));
          } catch {}
          (() => {
            const fixedNow = ${JSON.stringify(fixedNowMs)};
            const RealDate = Date;
            const FrozenDate = function (...args) {
              if (!new.target) return new RealDate(fixedNow).toString();
              return new RealDate(...(args.length ? args : [fixedNow]));
            };
            FrozenDate.prototype = RealDate.prototype;
            Object.setPrototypeOf(FrozenDate, RealDate);
            FrozenDate.now = () => fixedNow;
            globalThis.Date = FrozenDate;
          })();
        `,
      });
      await sendCdp('Page.navigate', { url: fixture.url });
      await waitUntil(evalJs, 'Boolean(window.__DCC_CONTRACT__?.snapshot?.()?.workbenchRootAlive)', 15000, 'workbench root alive');
    }

    await waitUntil(evalJs, 'Boolean(window.__DCC_CONTRACT__?.snapshot?.()?.workbenchRootAlive)', 12000, '__DCC_CONTRACT__ ready');
    await waitUntil(
      evalJs,
      `Boolean(window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadId)`,
      12000,
      'active chat thread ready',
    );

    // In real-window mode on a fresh isolated temp profile, dismiss onboarding wizard cleanly via accessible control.
    if (opts.cdp) {
      await evalJs(`(() => {
        const modal = document.querySelector('[data-testid="onboarding-wizard-modal"]');
        if (!modal) return;
        const skipBtn = [...modal.querySelectorAll('button')].find((b) =>
          /跳过|skip|稍后|关闭|close/i.test([b.getAttribute('aria-label'), b.getAttribute('title'), b.textContent].filter(Boolean).join(' '))
        );
        if (skipBtn) skipBtn.click();
      })()`);
      await new Promise((r) => setTimeout(r, 300));
    }

    // Scenario 1: Send message and receive streamed reply
    await runScenario('1. Send message and receive deterministic streamed reply', async () => {
      if (opts.cdp) {
        return { skippedReason: 'Real window mode has no synthetic model provider; verified workbench boot & contract snapshot.' };
      }
      await submitComposerPrompt(evalJs, 'Inspect hero_character.ma UV mirrors');
      await waitUntil(
        evalJs,
        `Boolean(document.querySelector('[data-testid="muse-typing-indicator"]') || window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadRunning)`,
        5000,
        'streaming indicator or activeThreadRunning',
      );
      await waitUntil(
        evalJs,
        `document.body.innerText.includes('Deterministic fixture reply') && document.body.innerText.includes('Maya 2025') && window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadRunning === false`,
        8000,
        'final streamed reply settled to idle',
      );
      const snap = await evalJs('window.__DCC_CONTRACT__.snapshot()');
      assert.equal(snap.activeThreadRunning, false);
      assert.equal(snap.errorBoundaryVisible, false);
      return { activeThreadId: snap.activeThreadId, railView: snap.railView };
    });

    // Scenario 2: Stop / cancel a running turn
    await runScenario('2. Stop or cancel a running streamed turn', async () => {
      if (opts.cdp) {
        return { skippedReason: 'Requires deterministic LONG_STREAM fixture run.' };
      }
      await submitComposerPrompt(evalJs, 'LONG_STREAM inspect every bone weight');
      // The composer can already be running during local preparation. This
      // scenario specifically exercises cancellation of a server-owned run.
      await waitUntil(
        expr => Boolean(fixture.state.longStreamRunId) && evalJs(expr),
        `Boolean(window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadRunning)`,
        5000,
        'LONG_STREAM admitted and running',
      );
      const startedId = fixture.state.longStreamRunId;
      const stopped = await evalJs(`(() => {
        const stopBtn = document.querySelector('button[data-dcc-slot="stop"]:not(:disabled)') || [...document.querySelectorAll('button')].find((b) => {
          const label = [b.getAttribute('aria-label'), b.getAttribute('title'), b.getAttribute('data-testid'), b.textContent]
            .filter(Boolean)
            .join(' ');
          return /停止|stop|中断|cancel/i.test(label) && !b.disabled;
        });
        if (!stopBtn) return false;
        stopBtn.click();
        return true;
      })()`);
      assert.ok(stopped, 'Accessible Stop button must be present while turn is streaming');
      await waitUntil(
        expr => fixture.state.cancelledRunIds.includes(startedId) && evalJs(expr),
        `window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadRunning === false`,
        12000,
        'thread returned to idle after stop',
      );
      assert.deepEqual(fixture.state.cancelledRunIds, [startedId], 'Only the displayed run should stop once');
      return { cancelledRunIds: fixture.state.cancelledRunIds };
    });

    // Scenario 3: Tool approval card — Approve AND Deny flows
    await runScenario('3. Inline tool approval card (approve and deny)', async () => {
      if (opts.cdp) {
        return { skippedReason: 'Requires deterministic TRIGGER_APPROVAL fixture.' };
      }
      // 3a. Approve flow
      await submitComposerPrompt(evalJs, 'TRIGGER_APPROVAL run Maya export check');
      await waitUntil(
        evalJs,
        `document.querySelector('[data-testid="inline-approval-card"]') !== null`,
        6000,
        'inline-approval-card visible for approve flow',
      );
      const approved = await evalJs(`(() => {
        const card = document.querySelector('[data-testid="inline-approval-card"]');
        const btn = [...(card?.querySelectorAll('button') || [])].find((b) => /allow|允许|批准/i.test(b.textContent || b.getAttribute('aria-label') || ''));
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      assert.ok(approved, 'Approve button inside inline-approval-card must be clickable');
      await waitUntil(
        evalJs,
        `document.querySelector('[data-testid="inline-approval-card"]') === null && window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadRunning === false`,
        6000,
        'approval card resolved after approve',
      );

      // 3b. Deny flow
      await submitComposerPrompt(evalJs, 'TRIGGER_APPROVAL second destructive action');
      await waitUntil(
        evalJs,
        `document.querySelector('[data-testid="inline-approval-card"]') !== null`,
        6000,
        'inline-approval-card visible for deny flow',
      );
      const denied = await evalJs(`(() => {
        const card = document.querySelector('[data-testid="inline-approval-card"]');
        const btn = [...(card?.querySelectorAll('button') || [])].find((b) => /deny|reject|拒绝|取消/i.test(b.textContent || b.getAttribute('aria-label') || ''));
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      assert.ok(denied, 'Deny button inside inline-approval-card must be clickable');
      await waitUntil(
        evalJs,
        `document.querySelector('[data-testid="inline-approval-card"]') === null && window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadRunning === false`,
        6000,
        'approval card resolved after deny',
      );
      assert.equal(fixture.state.approvalDecisions.length, 2, 'Both approve and deny decisions must reach server');
      assert.equal(
        fixture.state.approvalDecisions[0].optionId,
        'allow_once',
        `Expected first approval decision to be allow_once, got ${fixture.state.approvalDecisions[0].optionId}`,
      );
      assert.equal(
        fixture.state.approvalDecisions[1].optionId,
        'reject_once',
        `Expected second approval decision to be reject_once, got ${fixture.state.approvalDecisions[1].optionId}`,
      );
      await waitUntil(
        evalJs,
        `document.body.innerText.includes('Tool call approved and completed in Maya 2025.') && document.body.innerText.includes('Tool call denied by user.')`,
        5000,
        'both approved and denied user-visible outcomes rendered',
      );
      return { decisions: fixture.state.approvalDecisions };
    });

    // Scenario 4: Workspace mode switching (assert __DCC_CONTRACT__.workspaceMode transitions)
    await runScenario('4. Workspace mode switching with __DCC_CONTRACT__ state verification', async () => {
      const observedModes = [];
      const initialSnap = await evalJs('window.__DCC_CONTRACT__.snapshot()');
      observedModes.push(initialSnap.workspaceMode);

      // Navigate to Settings -> General and switch across real mode cards (`studio` -> `grok-bots` -> `studio`)
      const openedSettings = await evalJs(`(() => {
        const btn = [...document.querySelectorAll('button')].find((b) =>
          /设置|Settings/i.test([b.getAttribute('title'), b.getAttribute('aria-label'), b.textContent].filter(Boolean).join(' '))
        );
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      assert.ok(openedSettings, 'Accessible Settings button must be discoverable to switch workspace modes');
      await waitUntil(
        evalJs,
        `document.querySelector('[data-testid="codex-settings-workspace"]') !== null`,
        6000,
        'Codex settings workspace visible',
      );
      await evalJs(`document.querySelector('[data-testid="settings-tab-general"]')?.click()`);
      await waitUntil(
        evalJs,
        `document.querySelector('[data-mode-card="studio"]') !== null`,
        5000,
        'Workspace mode preset cards visible in General settings',
      );

      for (const targetMode of ['studio', 'muse', 'studio']) {
        await evalJs(`document.querySelector('[data-mode-card="${targetMode}"]')?.click()`);
        await waitUntil(
          evalJs,
          `window.__DCC_CONTRACT__?.snapshot?.()?.workspaceMode === ${JSON.stringify(targetMode)}`,
          5000,
          `workspaceMode transitioned to ${targetMode}`,
        );
        const pressed = await evalJs(
          `document.querySelector('[data-mode-card="${targetMode}"]')?.getAttribute('aria-pressed')`,
        );
        assert.equal(pressed, 'true', `Mode card ${targetMode} must reflect aria-pressed=true`);
        observedModes.push(targetMode);
      }

      // Return from Settings to Home (currently in `studio` mode so rail Live DCC Viewport control is mounted)
      const returnedHome = await evalJs(`(() => {
        const backBtn =
          document.querySelector('button[title="返回对话"]') ||
          [...document.querySelectorAll('button')].find((b) => /返回|Back/i.test(b.textContent || ''));
        if (!backBtn) return false;
        backBtn.click();
        return true;
      })()`);
      assert.ok(returnedHome, 'Return-to-chat button in Settings header must be clickable');
      await waitUntil(
        evalJs,
        `window.__DCC_CONTRACT__?.snapshot?.()?.railView === 'home'`,
        5000,
        'returned to home view after mode switching',
      );

      const distinctModes = [...new Set(observedModes)];
      assert.ok(
        distinctModes.length >= 2,
        `Expected at least 2 distinct workspace modes, observed: ${JSON.stringify(observedModes)}`,
      );
      const afterSnap = await evalJs('window.__DCC_CONTRACT__.snapshot()');
      assert.equal(afterSnap.workspaceMode, 'studio');
      assert.equal(afterSnap.errorBoundaryVisible, false);
      return { observedModes, distinctModes };
    });

    // Scenario 5: Open & close live DCC viewport stage (must mount and unmount cleanly)
    await runScenario('5. Open and close live DCC viewport stage', async () => {
      const clickViewportControl = `(() => {
        const btn =
          document.querySelector('[data-testid="rail-open-dcc-viewport"]') ||
          document.querySelector('[data-testid="right-pane-open-screen"]') ||
          document.querySelector('[data-testid="right-pane-open-live-viewport"]') ||
          [...document.querySelectorAll('button')].find((b) =>
            /实时 DCC 视口|DCC 实时视口|Live 视口|Live Viewport/i.test([b.getAttribute('aria-label'), b.getAttribute('title'), b.textContent].filter(Boolean).join(' '))
          );
        if (!btn) return false;
        btn.click();
        return true;
      })()`;

      let opened = await evalJs(clickViewportControl);
      if (!opened) {
        // Fresh chat landings keep the activity rail and idle right pane collapsed until requested.
        const toggledRight = await evalJs(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) =>
            /展开 \\/ 收起右侧检查器|Toggle right inspector|右インスペクタ/i.test(
              [b.getAttribute('aria-label'), b.getAttribute('title')].filter(Boolean).join(' '),
            )
          );
          if (btn) {
            btn.click();
            return true;
          }
          const moreBtn = document.querySelector('[data-layout-more]');
          if (!moreBtn) return false;
          moreBtn.click();
          return 'more';
        })()`);
        if (toggledRight === 'more') {
          await waitUntil(
            evalJs,
            `document.querySelector('[data-testid="layout-more-menu"] button[aria-keyshortcuts="Control+\\\\"]') !== null`,
            3000,
            'right pane toggle menu item visible in LayoutMore',
          );
          await evalJs(`document.querySelector('[data-testid="layout-more-menu"] button[aria-keyshortcuts="Control+\\\\"]')?.click()`);
        } else {
          assert.ok(toggledRight, 'Right pane toggle control must be reachable on a fresh landing');
        }
        await waitUntil(
          evalJs,
          `document.querySelector('[data-testid="right-pane-open-screen"]') !== null || document.querySelector('[data-testid="rail-open-dcc-viewport"]') !== null`,
          5000,
          'Live DCC Viewport control mounted after opening right pane',
        );
        opened = await evalJs(clickViewportControl);
      }
      assert.ok(opened, 'Accessible Live DCC Viewport control must be present and clickable');

      await waitUntil(
        evalJs,
        `window.__DCC_CONTRACT__?.snapshot?.()?.activeRightTabKind === 'dcc-viewport' && window.__DCC_CONTRACT__?.snapshot?.()?.liveViewportStageMounted === true`,
        6000,
        'activeRightTabKind === dcc-viewport and liveViewportStageMounted === true',
      );
      const mountedSnap = await evalJs('window.__DCC_CONTRACT__.snapshot()');
      assert.equal(mountedSnap.activeRightTabKind, 'dcc-viewport');
      assert.equal(mountedSnap.liveViewportStageMounted, true);

      // Collapse right pane and verify stage unmounts cleanly
      const collapsed = await evalJs(`(() => {
        const collapseBtn = [...document.querySelectorAll('button')].find((b) => {
          if (b.getAttribute('data-testid') === 'right-pane-expand-wide') return false;
          const label = [b.getAttribute('aria-label'), b.getAttribute('title')].filter(Boolean).join(' ');
          return /收起右侧分栏|收起右侧|Collapse right pane|右パネルを閉じる/i.test(label);
        });
        if (!collapseBtn) return false;
        collapseBtn.click();
        return true;
      })()`);
      assert.ok(collapsed, 'Right pane collapse button must be clickable to close live viewport stage');
      await waitUntil(
        evalJs,
        'window.__DCC_CONTRACT__?.snapshot?.()?.liveViewportStageMounted === false',
        5000,
        'liveViewportStageMounted === false after closing viewport pane',
      );

      // Restore default `muse` mode so subsequent visual baseline profiles capture consistent baseline layout
      if (!opts.cdp && (opts.visualCheck || opts.updateBaselines)) {
        await evalJs(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) =>
            /设置|Settings/i.test([b.getAttribute('title'), b.getAttribute('aria-label'), b.textContent].filter(Boolean).join(' '))
          );
          if (btn) btn.click();
        })()`);
        await waitUntil(evalJs, `document.querySelector('[data-mode-card="muse"]') !== null`, 5000, 'muse mode card visible');
        await evalJs(`document.querySelector('[data-mode-card="muse"]')?.click()`);
        await waitUntil(evalJs, `window.__DCC_CONTRACT__?.snapshot?.()?.workspaceMode === 'muse'`, 5000, 'restored muse mode');
        await evalJs(`document.querySelector('button[title="返回对话"]')?.click()`);
        await waitUntil(evalJs, `window.__DCC_CONTRACT__?.snapshot?.()?.railView === 'home'`, 5000, 'restored home view');
      }

      const inv = await evalJs('window.__DCC_CONTRACT__.checkInvariants()');
      if (!inv.ok) {
        const auditDetails = await evalJs(`(() => {
          try {
            return window.__DCC_UI_AUDIT__.runFullAudit().issues
              .filter((issue) => issue.severity === 'error')
              .map((issue) => ({
                rule: issue.rule,
                selector: issue.selector,
                message: issue.message,
                rect: issue.rect,
              }));
          } catch (err) {
            return [{ rule: 'audit-read-failed', message: String(err) }];
          }
        })()`);
        const error = new Error(
          `Contract invariants failed: ${JSON.stringify(inv.checks.filter((c) => !c.ok))}; ` +
            `auditErrors=${JSON.stringify(auditDetails)}`,
        );
        error.auditIssues = auditDetails;
        throw error;
      }
      return { verifiedLiveViewportToggle: true };
    });

    // Scenario 6: Agent-first automation contract (Surface Bridge appearance, disposable chat reopen, refusals)
    await runScenario('6. Agent-first automation contract (appearance, disposable chat, refusals)', async () => {
      if (opts.cdp) {
        return { skippedReason: 'Requires deterministic fixture Surface Bridge SSE & isolated session endpoints.' };
      }

      const waitForSurfaceStream = async (timeoutMs = 8000) => {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
          if (fixture.state.surfaceStreams.size > 0) return;
          await new Promise((r) => setTimeout(r, 80));
        }
        throw new Error('Workbench did not connect to Surface Bridge SSE stream');
      };

      const waitForReceipt = async (actionId, timeoutMs = 6000) => {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
          const found = fixture.state.surfaceActionResults.find((item) => item.actionId === actionId);
          if (found) return found;
          await new Promise((r) => setTimeout(r, 60));
        }
        throw new Error(`Timed out waiting for Surface Bridge receipt for ${actionId}`);
      };

      await waitForSurfaceStream();

      // 6a. Appearance readback and harmless round-trip over Surface Bridge
      const initialGet = fixture.dispatchSurfaceAction('get_appearance', {});
      const initialReceipt = await waitForReceipt(initialGet.id);
      assert.equal(initialReceipt.ok, true, `get_appearance failed: ${JSON.stringify(initialReceipt)}`);
      const initialTheme = initialReceipt.result?.effectiveTheme || 'dark';
      const initialDomTheme = await evalJs(`document.documentElement.getAttribute('data-theme')`);
      assert.equal(initialDomTheme, initialTheme, 'get_appearance receipt must match real DOM data-theme');

      const setLight = fixture.dispatchSurfaceAction('set_appearance', { theme: 'light' });
      const lightReceipt = await waitForReceipt(setLight.id);
      assert.equal(lightReceipt.ok, true, `set_appearance(light) failed: ${JSON.stringify(lightReceipt)}`);
      assert.equal(lightReceipt.result?.preference, 'light');
      assert.equal(lightReceipt.result?.effectiveTheme, 'light');
      assert.equal(lightReceipt.result?.saved, true);
      await waitUntil(
        evalJs,
        `document.documentElement.getAttribute('data-theme') === 'light'`,
        5000,
        'DOM data-theme updated to light',
      );

      const restoreTheme = fixture.dispatchSurfaceAction('set_appearance', { theme: initialTheme });
      const restoreReceipt = await waitForReceipt(restoreTheme.id);
      assert.equal(restoreReceipt.ok, true, `set_appearance(${initialTheme}) restore failed`);
      assert.equal(restoreReceipt.result?.effectiveTheme, initialTheme);
      await waitUntil(
        evalJs,
        `document.documentElement.getAttribute('data-theme') === ${JSON.stringify(initialTheme)}`,
        5000,
        `DOM data-theme restored to ${initialTheme}`,
      );

      // 6b. Refused invalid input & excluded action check
      const badTheme = fixture.dispatchSurfaceAction('set_appearance', { theme: 'invalid-neon' });
      const badReceipt = await waitForReceipt(badTheme.id);
      assert.equal(badReceipt.ok, false, 'Invalid theme preference must be refused');
      assert.equal(badReceipt.error, 'invalid_theme_preference');
      assert.equal(
        await evalJs(`document.documentElement.getAttribute('data-theme')`),
        initialTheme,
        'Refused set_appearance must leave DOM theme unchanged',
      );

      // 6c. Disposable chat creation, isolated history reopen without a second run, and wrong-session 404
      const createResp = await fetch(`${fixture.origin}/api/v1/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent_id: 'voxy-lead', title: 'Automation Contract Disposable Chat' }),
      });
      assert.equal(createResp.status, 201, 'Disposable chat creation must return 201');
      const created = await createResp.json();
      assert.ok(created.id, 'Created session must have an id');

      const marker = 'Verify disposable session receipt';
      const runResp = await fetch(`${fixture.origin}/api/v1/sessions/${encodeURIComponent(created.id)}/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: marker }),
      });
      assert.equal(runResp.status, 201, 'Disposable session run must be admitted');
      const runData = await runResp.json();
      const startPoll = Date.now();
      while (Date.now() - startPoll < 6000) {
        const live = fixture.state.runs.get(runData.id);
        if (live?.status === 'completed') break;
        await new Promise((r) => setTimeout(r, 80));
      }
      assert.equal(fixture.state.runs.get(runData.id)?.status, 'completed', 'Disposable run must complete');
      const runsBeforeReopen = fixture.state.runs.size;

      // Reopen same chat history twice and assert receipts/messages persist without creating a second run
      const msgResp1 = await fetch(`${fixture.origin}/api/v1/sessions/${encodeURIComponent(created.id)}/messages`);
      assert.equal(msgResp1.status, 200);
      const msgs1 = await msgResp1.json();
      assert.ok(msgs1.messages.some((m) => m.role === 'user' && m.content === marker));
      assert.ok(msgs1.messages.some((m) => m.role === 'assistant' && m.run_id === runData.id));

      const msgResp2 = await fetch(`${fixture.origin}/api/v1/sessions/${encodeURIComponent(created.id)}/messages`);
      assert.equal(msgResp2.status, 200);
      const msgs2 = await msgResp2.json();
      assert.equal(msgs2.messages.length, msgs1.messages.length, 'Reopening chat must return stable history');
      assert.equal(fixture.state.runs.size, runsBeforeReopen, 'Reopening chat must not trigger a second run');

      // Wrong-session isolation & absent session 404
      const personalMsgsResp = await fetch(`${fixture.origin}/api/v1/sessions/personal_voxy-lead/messages`);
      const personalMsgs = await personalMsgsResp.json();
      assert.equal(
        personalMsgs.messages.some((m) => m.content === marker),
        false,
        'Disposable chat messages must never leak into personal_voxy-lead',
      );
      const missingResp = await fetch(`${fixture.origin}/api/v1/sessions/does-not-exist-wrong-session/messages`);
      assert.equal(missingResp.status, 404, 'Unknown session must return 404');
      const missingBody = await missingResp.json();
      assert.equal(missingBody.error, 'session_not_found');

      // Capture live catalog coverage from the workbench's own published Surface Bridge snapshot
      const publishedCatalog = fixture.state.surfaceState?.actionCatalog ?? null;
      if (Array.isArray(publishedCatalog)) {
        const callable = publishedCatalog.filter((entry) => entry.callable);
        const excluded = publishedCatalog.filter((entry) => !entry.callable);
        report.catalogCoverage = {
          catalogVersion: fixture.state.surfaceState?.actionCatalogVersion ?? null,
          totalActions: publishedCatalog.length,
          callableCount: callable.length,
          excludedCount: excluded.length,
          availableCount: publishedCatalog.filter((entry) => entry.currentlyAvailable).length,
          excludedIds: excluded.map((entry) => entry.id),
        };
      } else {
        report.catalogCoverage = { unavailableReason: 'surface_state_not_yet_published' };
      }

      return {
        appearanceRoundTrip: { initialTheme, appliedTheme: 'light', restoredTheme: initialTheme },
        refusedInvalidTheme: badReceipt.error,
        disposableSessionId: created.id,
        reopenMessageCount: msgs2.messages.length,
        wrongSessionStatus: missingResp.status,
      };
    });

    // Visual Screenshot Baselines (fixed sizes + dark/light themes)
    if (!opts.cdp && (opts.visualCheck || opts.updateBaselines)) {
      fs.mkdirSync(BASELINES_DIR, { recursive: true });
      for (const profile of VISUAL_PROFILES) {
        await sendCdp('Emulation.setDeviceMetricsOverride', {
          width: profile.width,
          height: profile.height,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evalJs(`(() => {
          document.documentElement.dataset.theme = ${JSON.stringify(profile.theme)};
          document.documentElement.style.colorScheme = ${JSON.stringify(profile.theme)};
          const styleId = '__e2e_freeze_animations__';
          if (!document.getElementById(styleId)) {
            const st = document.createElement('style');
            st.id = styleId;
            st.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }';
            document.head.appendChild(st);
          }
        })()`);
        await new Promise((r) => setTimeout(r, 300));
        const actualPng = await capturePng();
        const actualPath = path.join(opts.outDir, `actual-${profile.name}.png`);
        fs.writeFileSync(actualPath, actualPng);

        const platformDir = path.join(BASELINES_DIR, process.platform);
        const platformBaselinePath = path.join(platformDir, `${profile.name}.png`);
        const sharedBaselinePath = path.join(BASELINES_DIR, `${profile.name}.png`);
        const baselinePath = fs.existsSync(platformBaselinePath)
          ? platformBaselinePath
          : sharedBaselinePath;
        const isCrossPlatformFallback = !fs.existsSync(platformBaselinePath) && fs.existsSync(sharedBaselinePath);
        const effectiveMaxDiff = isCrossPlatformFallback
          ? Math.max(opts.maxDiffRatio, 0.14)
          : opts.maxDiffRatio;
        const effectiveTolerance = isCrossPlatformFallback ? 20 : 12;

        if (opts.updateBaselines) {
          fs.mkdirSync(platformDir, { recursive: true });
          fs.writeFileSync(platformBaselinePath, actualPng);
          fs.writeFileSync(sharedBaselinePath, actualPng);
          report.visualBaselines.push({
            profile: profile.name,
            action: 'updated',
            baselinePath: platformBaselinePath,
            passed: true,
          });
          console.log(`  BASELINE UPDATED  ${profile.name} (${process.platform})`);
        } else {
          assert.ok(
            fs.existsSync(baselinePath),
            `Missing approved visual baseline for ${profile.name} (expected ${platformBaselinePath} or ${sharedBaselinePath}). Re-run with --update-baselines to record approved screenshots.`,
          );
          const diff = comparePngBuffers(actualPng, fs.readFileSync(baselinePath), {
            channelTolerance: effectiveTolerance,
            maxDiffRatio: effectiveMaxDiff,
          });
          if (diff.diffPng) {
            fs.writeFileSync(path.join(opts.outDir, `diff-${profile.name}.png`), diff.diffPng);
          }
          report.visualBaselines.push({
            profile: profile.name,
            passed: diff.passed,
            diffRatio: diff.diffRatio,
            diffPixels: diff.diffPixels,
            maxDiffRatio: effectiveMaxDiff,
            crossPlatformFallback: isCrossPlatformFallback,
          });
          assert.ok(
            diff.passed,
            `Visual regression on ${profile.name}: diffRatio=${diff.diffRatio} > ${effectiveMaxDiff} (diff PNG saved in ${opts.outDir})`,
          );
          console.log(
            `  VISUAL OK  ${profile.name} (diffRatio=${diff.diffRatio}${isCrossPlatformFallback ? ', cross-platform fallback' : ''})`,
          );
        }
      }
    }

    report.finishedAt = new Date().toISOString();
    if (!opts.allowRuntimeIssues) runtimeTripwire.assertClean(suiteIssueMark, 'E2E suite');
    report.summary = summarizeScenarioReport(report.scenarios, { requireExecuted });
    report.qualificationStatus = report.summary.qualificationStatus;
    report.releaseQualified = report.summary.releaseQualified;
    report.executedPassed = report.summary.executedPassed;
    report.passed = report.summary.releaseQualified;

    if (requireExecuted && report.summary.requiredSkipped > 0) {
      const skippedNames = report.scenarios
        .filter((s) => s.required !== false && s.status === 'skipped')
        .map((s) => s.name);
      throw new Error(
        `Incomplete E2E qualification: ${report.summary.requiredSkipped} required scenario(s) skipped (${skippedNames.join(', ')})`,
      );
    }

    if (report.summary.skipped > 0) {
      console.log(
        `\nE2E SCENARIOS COMPLETE WITH SKIPS: ${report.summary.passed} passed, ${report.summary.skipped} skipped, ${report.summary.failed} failed (qualification: ${report.summary.qualificationStatus}).`,
      );
    } else {
      console.log(
        `\nALL ${report.summary.total} E2E SCENARIOS PASSED (${report.summary.passed} executed, 0 skipped).`,
      );
    }
  } catch (error) {
    failure = error;
    finalizeScenarioReportOnError(report, error, { requireExecuted });
    throw error;
  } finally {
    // Browser profile removal can briefly race Chrome exit on Windows. Cleanup
    // is best-effort and must not hide a primary failure or a passing run.
    try { liveCdp?.close(); } catch (error) { console.error('Cleanup warning (live CDP):', error); }
    try { await headless?.close?.(); } catch (error) { console.error('Cleanup warning (headless browser):', error); }
    try { await fixture?.close?.(); } catch (error) { console.error('Cleanup warning (preview fixture):', error); }
    report.finishedAt = new Date().toISOString();
    report.runtimeIssues = runtimeTripwire.issuesSince(suiteIssueMark);
    let reportError = null;
    try {
      fs.mkdirSync(opts.outDir, { recursive: true });
      fs.writeFileSync(
        path.join(opts.outDir, 'scenarios-report.json'),
        JSON.stringify(report, null, 2),
      );
    } catch (error) {
      reportError = error;
      console.error('Failed to write scenarios-report.json:', error);
    }
    if (reportError && !failure) throw reportError;
    if (reportError) {
      console.error('Original E2E failure:', failure);
      throw failure;
    }
  }
}

export async function run(argv = process.argv.slice(2)) {
  return runScenarios(argv);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
