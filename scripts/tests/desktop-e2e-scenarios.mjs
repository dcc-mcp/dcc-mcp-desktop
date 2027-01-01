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
    cuemeshOrigin: null,
    fixtureAgentId: 'e2e-acp-fixture',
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
    else if (a === '--cuemesh-origin' && argv[i + 1]) opts.cuemeshOrigin = argv[++i].replace(/\/+$/, '');
    else if (a === '--fixture-agent-id' && argv[i + 1]) opts.fixtureAgentId = argv[++i];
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

async function cuemeshRequest(origin, routePath, method = 'GET', body) {
  const response = await fetch(`${origin}${routePath}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
  }
  return { status: response.status, ok: response.ok, body: json };
}

async function waitForCuemeshRun(origin, runId, terminalStatuses, timeoutMs = 20000, label = runId) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const res = await cuemeshRequest(origin, `/api/v1/runs/${encodeURIComponent(runId)}`);
    if (res.ok && res.body && typeof res.body === 'object') {
      last = res.body;
      if (terminalStatuses.includes(last.status)) return last;
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for CueMesh run ${label} to reach [${terminalStatuses.join(', ')}]; last=${JSON.stringify(last)}`);
}

export function isRunAdmissionStatus(status) {
  return status === 200 || status === 201 || status === 202;
}

export function assertRunAdmissionResponse(res, expectedSessionId, label = 'run') {
  assert.ok(
    isRunAdmissionStatus(res?.status),
    `${label} admission failed: HTTP ${res?.status} ${JSON.stringify(res?.body)}`,
  );
  const runId = res?.body?.id;
  assert.ok(
    typeof runId === 'string' && runId.trim().length > 0,
    `${label} admission response must include a non-empty run id: ${JSON.stringify(res?.body)}`,
  );
  if (expectedSessionId && res?.body?.session_id !== undefined && res.body.session_id !== null) {
    assert.equal(
      res.body.session_id,
      expectedSessionId,
      `${label} admission session_id mismatch: expected=${expectedSessionId}, got=${res.body.session_id}`,
    );
  }
  return runId.trim();
}

export function extractDispatchedActionId(body) {
  if (!body || typeof body !== 'object') return null;
  const candidate = body.event?.id ?? body.action?.id ?? body.actionId ?? body.id;
  return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate.trim() : null;
}

export function unwrapSurfaceActionReceipt(body, expected = {}) {
  if (!body || typeof body !== 'object') return null;
  // CueMesh wraps the action receipt under `body.result`; outer `body.ok` is lookup status only.
  const inner =
    body.receipt && typeof body.receipt === 'object'
      ? body.receipt
      : body.result &&
          typeof body.result === 'object' &&
          ('actionId' in body.result || 'action' in body.result || 'seq' in body.result || 'ok' in body.result)
        ? body.result
        : null;
  if (!inner) return null;
  if (expected.actionId && inner.actionId !== expected.actionId) {
    throw new Error(
      `Surface Bridge receipt actionId mismatch: expected=${expected.actionId}, got=${inner.actionId}`,
    );
  }
  if (expected.action && inner.action !== expected.action) {
    throw new Error(
      `Surface Bridge receipt action mismatch: expected=${expected.action}, got=${inner.action}`,
    );
  }
  if (expected.seq !== undefined && inner.seq !== expected.seq) {
    throw new Error(
      `Surface Bridge receipt seq mismatch: expected=${expected.seq}, got=${inner.seq}`,
    );
  }
  if (typeof inner.ok !== 'boolean') {
    throw new Error(`Surface Bridge receipt missing boolean ok flag: ${JSON.stringify(inner)}`);
  }
  return inner;
}

const PENDING_APPROVAL_EVENT_TYPES = new Set(['approval_requested', 'prompt.approval.requested']);

export function matchPendingApprovalEvent(evt, { sessionId = null, runId, seenApprovalIds = new Set() } = {}) {
  if (!evt || typeof evt !== 'object') return null;
  const eventType = evt.type ?? evt.event_type;
  if (!PENDING_APPROVAL_EVENT_TYPES.has(eventType)) return null;
  const data = evt.data;
  if (!data || typeof data !== 'object') return null;
  const rawState = data.status ?? data.state ?? evt.status ?? evt.state;
  if (rawState !== undefined && rawState !== null) {
    const state = String(rawState).trim().toLowerCase();
    if (state !== 'pending' && state !== 'requested') return null;
  }
  const approvalId = typeof data.approval_id === 'string' ? data.approval_id.trim() : '';
  if (!approvalId || seenApprovalIds.has(approvalId)) return null;
  const eventRunId = typeof data.run_id === 'string' ? data.run_id.trim() : '';
  if (!runId || !eventRunId || eventRunId !== runId) return null;
  const eventSessionId = typeof data.session_id === 'string' ? data.session_id.trim() : '';
  if (sessionId && (!eventSessionId || eventSessionId !== sessionId)) {
    return null;
  }
  const rawOptions = Array.isArray(data.options) ? data.options : [];
  const options = [];
  const seenOptionIds = new Set();
  for (const opt of rawOptions) {
    if (!opt || typeof opt !== 'object') continue;
    const rawId = opt.id ?? opt.optionId ?? opt.option_id;
    const optId = typeof rawId === 'string' ? rawId.trim() : '';
    if (!optId || seenOptionIds.has(optId)) return null;
    seenOptionIds.add(optId);
    const optKind = typeof opt.kind === 'string' ? opt.kind.trim() : null;
    options.push({ ...opt, id: optId, kind: optKind });
  }
  if (options.length === 0) return null;
  return {
    approvalId,
    runId: eventRunId,
    sessionId: eventSessionId || null,
    options,
    optionIds: options.map((opt) => opt.id),
    event: evt,
  };
}

export function resolveUniqueApprovalOption(matched, { kind, optionId = null } = {}) {
  if (!matched || !Array.isArray(matched.options)) return null;
  const byKind = kind
    ? matched.options.filter((opt) => typeof opt?.kind === 'string' && opt.kind.trim() === kind)
    : matched.options;
  const candidates = optionId ? byKind.filter((opt) => opt.id === optionId) : byKind;
  if (candidates.length !== 1) return null;
  return candidates[0];
}

export function verifyStableSessionHistory(firstMessages, secondMessages, runsBefore, runsAfter) {
  assert.ok(Array.isArray(firstMessages) && firstMessages.length > 0, 'Initial session history must be non-empty');
  assert.ok(Array.isArray(secondMessages) && secondMessages.length > 0, 'Reopened session history must be non-empty');
  assert.equal(secondMessages.length, firstMessages.length, 'Reopening chat must return stable message count');
  const getIds = (list, label) =>
    list.map((msg, idx) => {
      const id = msg?.id ?? msg?.message_id;
      assert.ok(
        typeof id === 'string' && id.trim().length > 0,
        `${label} message at index ${idx} must include a stable string id`,
      );
      return id.trim();
    });
  const firstIds = getIds(firstMessages, 'Initial');
  const secondIds = getIds(secondMessages, 'Reopened');
  assert.deepEqual(secondIds, firstIds, 'Reopening chat must preserve exact ordered message IDs');
  assert.equal(typeof runsBefore, 'number', 'runsBefore must be a number');
  assert.equal(typeof runsAfter, 'number', 'runsAfter must be a number');
  assert.equal(runsAfter, runsBefore, 'Reopening chat must not trigger a new run');
  return { messageIds: secondIds, runCount: runsAfter };
}

export function filterSessionRunIds(body, sessionId) {
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
    throw new Error('filterSessionRunIds requires a non-empty sessionId');
  }
  const target = sessionId.trim();
  const runs = Array.isArray(body?.runs)
    ? body.runs
    : Array.isArray(body)
      ? body
      : [];
  const seen = new Set();
  const ids = [];
  for (const run of runs) {
    if (!run || typeof run !== 'object') continue;
    const runSessionId = typeof run.session_id === 'string' ? run.session_id.trim() : '';
    if (runSessionId !== target) continue;
    const runId = typeof run.id === 'string' ? run.id.trim() : '';
    if (!runId || seen.has(runId)) continue;
    seen.add(runId);
    ids.push(runId);
  }
  return ids;
}

async function listSessionRunIds(origin, sessionId) {
  const res = await cuemeshRequest(origin, '/api/v1/runs');
  assert.equal(res.ok, true, `Failed to list runs for session ${sessionId}: HTTP ${res.status}`);
  return filterSessionRunIds(res.body, sessionId);
}

async function waitForNewSessionRun(origin, sessionId, knownRunIds, timeoutMs = 10000, label = 'new-run') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ids = await listSessionRunIds(origin, sessionId);
    const added = ids.filter((id) => !knownRunIds.has(id));
    if (added.length > 1) {
      throw new Error(`Expected exactly 1 new run for ${label}, observed ${added.length}: ${JSON.stringify(added)}`);
    }
    if (added.length === 1) return added[0];
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for a new run on session ${sessionId} (${label})`);
}

/**
 * Submit a prompt to the locked session and wait for a single new CueMesh run.
 * If a prior cancelled turn triggers the RunReviewNotice confirmation banner for
 * that interrupted run, confirm it once via the UI button, wait for the banner
 * to clear, and resubmit the prompt once. Fails closed on unconfirmable banners,
 * unexpected run IDs, or repeated reconciliation prompts.
 */
export async function submitPromptWithRunReviewSupport({
  origin,
  sessionId,
  promptText,
  knownRunIds,
  evalJs,
  label = 'new-run',
  expectedCancelledRunId = null,
  timeoutMs = 10000,
  pollIntervalMs = 120,
  reviewGraceMs = 2000,
  listRuns = listSessionRunIds,
  submitPrompt = submitComposerPrompt,
}) {
  const expectedSuffix =
    typeof expectedCancelledRunId === 'string' && expectedCancelledRunId.length > 0
      ? expectedCancelledRunId.slice(-8)
      : null;
  const confirmButtonPattern = '/allow sending|已核对[，,]\\s*允许继续|確認して続行を許可/i';
  const expectedSuffixLiteral = JSON.stringify(expectedSuffix);
  const summarizeProbe = (p) => ({
    present: Boolean(p?.present),
    busy: Boolean(p?.busy),
    buttonPresent: Boolean(p?.buttonPresent),
    buttonDisabled: Boolean(p?.buttonDisabled),
    isConfirmButton: Boolean(p?.isConfirmButton),
    hasExpectedCancelledRun: Boolean(expectedSuffix),
    hasExpectedSuffix: Boolean(p?.hasExpectedSuffix),
  });

  const probeRunReviewExpr = `(() => {
    const el = document.querySelector('[data-testid="run-review"]');
    if (!el || !el.isConnected) return { present: false };
    const text = (el.textContent || '').trim();
    const btn = el.querySelector('button');
    const buttonText = btn ? (btn.textContent || '').trim() : '';
    const busy = el.getAttribute('aria-busy') === 'true';
    const buttonDisabled = btn ? Boolean(btn.disabled) : true;
    const isConfirmButton = ${confirmButtonPattern}.test(buttonText);
    const expectedSuffix = ${expectedSuffixLiteral};
    const hasExpectedSuffix = Boolean(expectedSuffix && text.includes(expectedSuffix));
    return {
      present: true,
      busy,
      buttonDisabled,
      buttonPresent: Boolean(btn),
      isConfirmButton,
      hasExpectedSuffix,
    };
  })()`;

  const clickRunReviewExpr = `(() => {
    const el = document.querySelector('[data-testid="run-review"]');
    if (!el || !el.isConnected) return { ok: false, reason: 'missing' };
    if (el.getAttribute('aria-busy') === 'true') return { ok: false, reason: 'busy' };
    const btn = el.querySelector('button');
    if (!btn || btn.disabled) return { ok: false, reason: 'button_disabled' };
    const buttonText = (btn.textContent || '').trim();
    if (!${confirmButtonPattern}.test(buttonText)) return { ok: false, reason: 'not_confirm_button' };
    const expectedSuffix = ${expectedSuffixLiteral};
    const text = (el.textContent || '').trim();
    if (!expectedSuffix || !text.includes(expectedSuffix)) {
      return { ok: false, reason: 'suffix_mismatch' };
    }
    btn.click();
    return { ok: true };
  })()`;

  const checkSingleNewRun = async () => {
    const ids = await listRuns(origin, sessionId);
    const added = ids.filter((id) => !knownRunIds.has(id));
    if (added.length > 1) {
      throw new Error(`Expected exactly 1 new run for ${label}, observed ${added.length}: ${JSON.stringify(added)}`);
    }
    return added.length === 1 ? added[0] : null;
  };

  await submitPrompt(evalJs, promptText, { expectedSessionId: sessionId });

  const waitForRunOrReview = async (allowReview) => {
    const deadline = Date.now() + timeoutMs;
    let nonConfirmableSince = null;
    while (Date.now() < deadline) {
      const admittedRunId = await checkSingleNewRun();
      if (admittedRunId) return { runId: admittedRunId, reviewProbe: null };

      const probe = await evalJs(probeRunReviewExpr);
      if (probe?.present) {
        if (!allowReview) {
          throw new Error(
            `Run review banner reappeared after confirmation for ${label}: ${JSON.stringify(summarizeProbe(probe))}`,
          );
        }
        if (!probe.busy) {
          if (probe.buttonPresent && !probe.buttonDisabled && probe.isConfirmButton) {
            return { runId: null, reviewProbe: probe };
          }
          if (nonConfirmableSince === null) {
            nonConfirmableSince = Date.now();
          } else if (Date.now() - nonConfirmableSince >= reviewGraceMs) {
            return { runId: null, reviewProbe: probe };
          }
        } else {
          nonConfirmableSince = null;
        }
      } else {
        nonConfirmableSince = null;
      }
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
    throw new Error(`Timed out waiting for a new run on session ${sessionId} (${label})`);
  };

  const first = await waitForRunOrReview(true);
  if (first.runId) {
    return { runId: first.runId, reconciledRunReview: false };
  }

  const probe = first.reviewProbe;
  if (!probe.buttonPresent || probe.buttonDisabled || !probe.isConfirmButton) {
    throw new Error(
      `Non-confirmable run-review banner for ${label}: ${JSON.stringify(summarizeProbe(probe))}`,
    );
  }
  if (!expectedSuffix || !probe.hasExpectedSuffix) {
    throw new Error(
      `Run review banner did not match expected cancelled run for ${label}: ${JSON.stringify(summarizeProbe(probe))}`,
    );
  }

  const clickRes = await evalJs(clickRunReviewExpr);
  assert.equal(
    clickRes?.ok,
    true,
    `Failed to click run-review confirm button for ${label}: ${JSON.stringify(clickRes)}`,
  );

  await waitUntil(
    evalJs,
    `document.querySelector('[data-testid="run-review"]') === null`,
    timeoutMs,
    `run-review banner cleared after confirming ${expectedSuffix} (${label})`,
  );

  const lateAdmittedRunId = await checkSingleNewRun();
  if (lateAdmittedRunId) {
    return { runId: lateAdmittedRunId, reconciledRunReview: true };
  }

  await submitPrompt(evalJs, promptText, { expectedSessionId: sessionId });
  const second = await waitForRunOrReview(false);
  return { runId: second.runId, reconciledRunReview: true };
}

async function waitForPendingApproval(origin, sessionId, runId, seenApprovalIds = new Set(), timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let after = -1;
  while (Date.now() < deadline) {
    const res = await cuemeshRequest(
      origin,
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/events.json?after=${after}`,
    );
    if (res.ok && res.body && Array.isArray(res.body.events)) {
      for (const evt of res.body.events) {
        const matched = matchPendingApprovalEvent(evt, { sessionId, runId, seenApprovalIds });
        if (matched) return matched;
        if (typeof evt?.seq === 'number' && evt.seq > after) after = evt.seq;
      }
      if (typeof res.body.next_after === 'number' && res.body.next_after > after) {
        after = res.body.next_after;
      }
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for pending approval_requested event on session ${sessionId} (run=${runId})`);
}

async function waitForSurfaceActionReceipt(origin, actionId, expected = {}, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await cuemeshRequest(origin, `/api/v1/client/actions/${encodeURIComponent(actionId)}/result`);
    if (res.ok && res.body) {
      const receipt = unwrapSurfaceActionReceipt(res.body, { ...expected, actionId });
      if (receipt) return receipt;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for Surface Bridge receipt for ${actionId}`);
}

export function resolveIsolatedSessionRowMatch(candidates, sessionId) {
  const rows = Array.isArray(candidates) ? candidates : [];
  const visible = rows.filter((row) => row && row.visible === true);
  if (visible.length === 0) {
    return { ok: false, reason: 'none', count: 0, match: null };
  }
  if (visible.length > 1) {
    const kinds = visible.map((row) => row.kind || 'unknown').join(', ');
    return {
      ok: false,
      reason: `Ambiguous visible sidebar rows for session ${sessionId}: expected 1, found ${visible.length} (${kinds})`,
      count: visible.length,
      match: null,
    };
  }
  return { ok: true, reason: null, count: 1, match: visible[0] };
}

async function dismissOnboardingModalIfPresent(evalJs) {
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

function buildSidebarSessionCandidatesExpr(sessionId) {
  return `(() => {
    const sid = ${JSON.stringify(sessionId)};
    const escaped = CSS.escape(sid);
    const isVisible = (el) => {
      if (!el || !el.isConnected) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const isActiveRow = (el, kind) => {
      if (el.getAttribute('aria-current') === 'page') return true;
      const row = kind === 'thread-row'
        ? el.closest('[data-testid^="thread-row-"]')
        : el.closest('[data-active]');
      return row?.getAttribute('data-active') === 'true';
    };
    const items = [];
    const seen = new Set();
    const push = (el, kind, index) => {
      if (!el || seen.has(el)) return;
      seen.add(el);
      items.push({
        kind,
        index,
        visible: isVisible(el),
        active: isActiveRow(el, kind),
      });
    };
    const museButtons = [...document.querySelectorAll(\`button[data-testid="muse-history-thread"][data-session-id="\${escaped}"]\`)];
    museButtons.forEach((el, idx) => push(el, 'muse-history-thread', idx));
    const studioButtons = [...document.querySelectorAll(\`[data-testid="thread-row-\${escaped}"] > button\`)];
    studioButtons.forEach((el, idx) => push(el, 'thread-row', idx));
    return items;
  })()`;
}

const HISTORY_DRAWER_OPENER_PRIORITY = [
  'chat-pane-toggle',
  'sidebar-restore',
  'chat-rail-toggle',
  'layout-more',
];

export function resolveHistoryDrawerOpener(controls) {
  const items = Array.isArray(controls) ? controls : [];
  for (const kind of HISTORY_DRAWER_OPENER_PRIORITY) {
    const visible = items.filter((item) => item && item.kind === kind && item.visible === true);
    if (visible.length === 0) continue;
    if (visible.length > 1) {
      return {
        ok: false,
        mode: null,
        count: visible.length,
        match: null,
        reason: `Ambiguous visible history drawer opener "${kind}": expected 1, found ${visible.length}`,
      };
    }
    return {
      ok: true,
      mode: kind === 'layout-more' ? 'menu' : 'direct',
      count: 1,
      match: visible[0],
      reason: null,
    };
  }
  return {
    ok: false,
    mode: null,
    count: 0,
    match: null,
    reason: 'No visible history drawer opener control found',
  };
}

export function classifySidebarSessionLookupFailure(diag = {}) {
  const navPresent = Boolean(diag.navPresent);
  const navExpanded = typeof diag.navExpanded === 'boolean' ? diag.navExpanded : null;
  const navStacked = Boolean(diag.navStacked);
  const drawerMounted = Boolean(diag.drawerMounted);
  const drawerInert = typeof diag.drawerInert === 'boolean' ? diag.drawerInert : null;
  const drawerAriaHidden =
    diag.drawerAriaHidden === 'true' || diag.drawerAriaHidden === 'false'
      ? diag.drawerAriaHidden
      : null;
  const drawerVisible = Boolean(diag.drawerVisible);
  const openerAttempted = typeof diag.openerAttempted === 'string' ? diag.openerAttempted : null;
  const museHistorySectionPresent = Boolean(diag.museHistorySectionPresent);
  const museHistoryRowCount = Number.isFinite(diag.museHistoryRowCount) ? diag.museHistoryRowCount : 0;
  const studioThreadRowCount = Number.isFinite(diag.studioThreadRowCount) ? diag.studioThreadRowCount : 0;
  const projectGroupCount = Number.isFinite(diag.projectGroupCount) ? diag.projectGroupCount : 0;
  const collapsedProjectGroupCount = Number.isFinite(diag.collapsedProjectGroupCount)
    ? diag.collapsedProjectGroupCount
    : 0;
  const searchQueryActive = Boolean(diag.searchQueryActive);
  const targetCandidateCount = Number.isFinite(diag.targetCandidateCount) ? diag.targetCandidateCount : 0;
  const targetVisibleCount = Number.isFinite(diag.targetVisibleCount) ? diag.targetVisibleCount : 0;
  const targetHiddenCount = Number.isFinite(diag.targetHiddenCount) ? diag.targetHiddenCount : 0;
  const targetActiveCount = Number.isFinite(diag.targetActiveCount) ? diag.targetActiveCount : 0;
  const viewportWidth = Number.isFinite(diag.viewportWidth) ? diag.viewportWidth : null;
  const activeThreadMatchesTarget =
    typeof diag.activeThreadMatchesTarget === 'boolean' ? diag.activeThreadMatchesTarget : null;

  let category = 'row_missing_with_populated_list';
  if (navPresent && !drawerMounted) {
    category = 'drawer_not_mounted';
  } else if (
    drawerMounted &&
    (drawerInert === true || drawerAriaHidden === 'true' || !drawerVisible || navExpanded === false)
  ) {
    category = 'drawer_not_interactive';
  } else if (targetVisibleCount > 1) {
    category = 'ambiguous_visible_rows';
  } else if (targetHiddenCount > 0 && targetVisibleCount === 0) {
    category = 'target_present_but_hidden';
  } else if (searchQueryActive) {
    category = 'search_filter_active';
  } else if (
    collapsedProjectGroupCount > 0 &&
    museHistoryRowCount === 0 &&
    studioThreadRowCount === 0
  ) {
    category = 'project_group_collapsed';
  } else if (museHistoryRowCount === 0 && studioThreadRowCount === 0) {
    category = 'row_missing_with_empty_list';
  }

  const sanitized = {
    category,
    openerAttempted,
    viewportWidth,
    activeThreadMatchesTarget,
    navPresent,
    navExpanded,
    navStacked,
    drawerMounted,
    drawerInert,
    drawerAriaHidden,
    drawerVisible,
    museHistorySectionPresent,
    museHistoryRowCount,
    studioThreadRowCount,
    projectGroupCount,
    collapsedProjectGroupCount,
    searchQueryActive,
    targetCandidateCount,
    targetVisibleCount,
    targetHiddenCount,
    targetActiveCount,
  };
  return {
    category,
    state: sanitized,
    summary: JSON.stringify(sanitized),
  };
}

function buildSidebarDrawerStateExpr(sessionId) {
  return `(() => {
    const sid = ${JSON.stringify(sessionId)};
    const escaped = CSS.escape(sid);
    const isVisible = (el) => {
      if (!el || !el.isConnected) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const nav = document.querySelector('.dcc-chat-navigation');
    const drawer = document.querySelector('[data-chat-drawer]');
    const navExpandedAttr = nav ? nav.getAttribute('data-expanded') : null;
    const navExpanded = navExpandedAttr === 'true' ? true : navExpandedAttr === 'false' ? false : null;
    const drawerMounted = Boolean(drawer && drawer.isConnected);
    const drawerInert = drawerMounted ? drawer.hasAttribute('inert') : null;
    const drawerAriaHidden = drawerMounted ? drawer.getAttribute('aria-hidden') : null;
    const drawerVisible = drawerMounted ? isVisible(drawer) : false;
    const drawerInteractive = Boolean(
      drawerMounted &&
      !drawerInert &&
      drawerAriaHidden !== 'true' &&
      drawerVisible
    );
    const museHistorySection = document.querySelector('[data-testid="muse-history"]');
    const museHistoryRowCount = document.querySelectorAll('button[data-testid="muse-history-thread"]').length;
    const studioThreadRowCount = document.querySelectorAll('[data-testid^="thread-row-"] > button').length;
    const groupContainer = drawerMounted ? drawer : document;
    const projectSections = groupContainer.querySelectorAll('section[aria-label]');
    const collapsedProjectGroupCount = groupContainer.querySelectorAll('button[aria-expanded="false"]').length;
    const searchQueryActive = Boolean(document.querySelector('[data-testid="sidebar-chat-query"]'));
    const isActiveRow = (el, kind) => {
      if (el.getAttribute('aria-current') === 'page') return true;
      const row = kind === 'thread-row'
        ? el.closest('[data-testid^="thread-row-"]')
        : el.closest('[data-active]');
      return row?.getAttribute('data-active') === 'true';
    };
    const museTargets = [...document.querySelectorAll(\`button[data-testid="muse-history-thread"][data-session-id="\${escaped}"]\`)].map((el) => [el, 'muse-history-thread']);
    const studioTargets = [...document.querySelectorAll(\`[data-testid="thread-row-\${escaped}"] > button\`)].map((el) => [el, 'thread-row']);
    const seen = new Set();
    let targetCandidateCount = 0;
    let targetVisibleCount = 0;
    let targetActiveCount = 0;
    for (const [el, kind] of [...museTargets, ...studioTargets]) {
      if (!el || seen.has(el)) continue;
      seen.add(el);
      targetCandidateCount += 1;
      if (isVisible(el)) {
        targetVisibleCount += 1;
        if (isActiveRow(el, kind)) targetActiveCount += 1;
      }
    }
    const viewportWidth = Number.isFinite(window.innerWidth) ? window.innerWidth : null;
    const activeThreadMatchesTarget = Boolean(
      window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadId === sid,
    );
    return {
      viewportWidth,
      activeThreadMatchesTarget,
      navPresent: Boolean(nav && nav.isConnected),
      navExpanded,
      navStacked: Boolean(nav && nav.hasAttribute('data-stacked')),
      drawerMounted,
      drawerInert,
      drawerAriaHidden,
      drawerVisible,
      drawerInteractive,
      museHistorySectionPresent: Boolean(museHistorySection && museHistorySection.isConnected),
      museHistoryRowCount,
      studioThreadRowCount,
      projectGroupCount: projectSections.length,
      collapsedProjectGroupCount,
      searchQueryActive,
      targetCandidateCount,
      targetVisibleCount,
      targetHiddenCount: Math.max(0, targetCandidateCount - targetVisibleCount),
      targetActiveCount,
    };
  })()`;
}

function buildHistoryDrawerOpenersExpr() {
  return `(() => {
    const isVisible = (el) => {
      if (!el || !el.isConnected) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const items = [];
    const groups = [
      ['chat-pane-toggle', 'main.dcc-chat-pane button[data-sidebar-toggle]'],
      ['sidebar-restore', 'button[data-sidebar-restore]'],
      ['chat-rail-toggle', '[data-chat-rail] button[data-sidebar-toggle]:not([data-sidebar-toggle="avatar"])'],
      ['layout-more', 'button[data-layout-more]'],
    ];
    for (const [kind, selector] of groups) {
      const list = [...document.querySelectorAll(selector)];
      list.forEach((el, index) => {
        items.push({ kind, index, visible: isVisible(el) });
      });
    }
    return items;
  })()`;
}

async function ensureHistoryDrawerOpen(evalJs, sessionId) {
  const stateExpr = buildSidebarDrawerStateExpr(sessionId);
  const initial = await evalJs(stateExpr);
  if (initial?.targetVisibleCount > 0 && (!initial.navPresent || initial.drawerInteractive)) {
    return { opened: false, opener: 'already-open' };
  }
  if (!initial?.navPresent) {
    return { opened: false, opener: 'no-drawer-container' };
  }
  if (initial.navExpanded === true && initial.drawerInteractive === true) {
    return { opened: false, opener: 'already-open' };
  }

  const controls = await evalJs(buildHistoryDrawerOpenersExpr());
  const resolved = resolveHistoryDrawerOpener(controls);
  if (!resolved.ok) {
    const classified = classifySidebarSessionLookupFailure({
      ...initial,
      openerAttempted: 'none',
    });
    throw new Error(
      `${resolved.reason} while opening history drawer [${classified.category}] ${classified.summary}`,
    );
  }

  const openerKind = resolved.match.kind;
  const openerIndex = resolved.match.index;
  const selectorMap = {
    'chat-pane-toggle': 'main.dcc-chat-pane button[data-sidebar-toggle]',
    'sidebar-restore': 'button[data-sidebar-restore]',
    'chat-rail-toggle': '[data-chat-rail] button[data-sidebar-toggle]:not([data-sidebar-toggle="avatar"])',
    'layout-more': 'button[data-layout-more]',
  };
  const clicked = await evalJs(`(() => {
    const list = document.querySelectorAll(${JSON.stringify(selectorMap[openerKind])});
    const target = list[${JSON.stringify(openerIndex)}];
    if (!target) return false;
    target.click();
    return true;
  })()`);
  if (!clicked) {
    const classified = classifySidebarSessionLookupFailure({
      ...initial,
      openerAttempted: openerKind,
    });
    throw new Error(
      `Failed to click history drawer opener "${openerKind}" [${classified.category}] ${classified.summary}`,
    );
  }

  if (resolved.mode === 'menu') {
    const menuSelector = 'button[role="menuitem"][aria-keyshortcuts="Control+B"]';
    await waitUntil(
      evalJs,
      `(() => {
        const items = [...document.querySelectorAll(${JSON.stringify(menuSelector)})].filter((el) => {
          const style = window.getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
        });
        return items.length === 1;
      })()`,
      4000,
      'unique history drawer toggle item visible in layout-more menu',
    );
    const menuClicked = await evalJs(`(() => {
      const items = [...document.querySelectorAll(${JSON.stringify(menuSelector)})].filter((el) => {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      });
      if (items.length !== 1) return false;
      items[0].click();
      return true;
    })()`);
    assert.equal(menuClicked, true, 'History drawer menu item must be clickable');
  }

  try {
    await waitUntil(
      evalJs,
      `(() => {
        const state = ${stateExpr};
        return state.navExpanded === true && state.drawerInteractive === true;
      })()`,
      5000,
      'history drawer expanded and interactive',
    );
  } catch (err) {
    const afterState = await evalJs(stateExpr).catch(() => initial);
    const classified = classifySidebarSessionLookupFailure({
      ...afterState,
      openerAttempted: openerKind,
    });
    throw new Error(
      `${err instanceof Error ? err.message : String(err)} [${classified.category}] ${classified.summary}`,
    );
  }
  return { opened: true, opener: openerKind };
}

export async function verifySelectedSessionInSidebar({
  evalJs,
  sessionId,
  reopenDrawer = ensureHistoryDrawerOpen,
  waitUntilFn = waitUntil,
  candidatesExpr = buildSidebarSessionCandidatesExpr(sessionId),
  stateExpr = buildSidebarDrawerStateExpr(sessionId),
  initialOpener = null,
  timeoutMs = 8000,
}) {
  const formatFailure = async (err, openerAttempted) => {
    const diag = await evalJs(stateExpr).catch(() => ({}));
    const classified = classifySidebarSessionLookupFailure({
      ...diag,
      openerAttempted: openerAttempted ?? initialOpener,
    });
    return new Error(
      `${err instanceof Error ? err.message : String(err)} [${classified.category}] ${classified.summary}`,
    );
  };

  try {
    await waitUntilFn(
      evalJs,
      `window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadId === ${JSON.stringify(sessionId)}`,
      timeoutMs,
      `isolated session ${sessionId} selected as activeThreadId`,
    );
  } catch (err) {
    throw await formatFailure(err, initialOpener);
  }

  let reopened = false;
  let reopenOpener = null;
  const isDrawerClosed = (state) =>
    Boolean(state?.navPresent && (state.navExpanded === false || state.drawerInteractive !== true));
  const activeRowExpr = `(() => {
      if (window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadId !== ${JSON.stringify(sessionId)}) return false;
      const rows = ${candidatesExpr}.filter((r) => r.visible);
      return rows.length === 1 && rows[0].active === true;
    })()`;

  const postClickState = await evalJs(stateExpr).catch(() => null);
  if (isDrawerClosed(postClickState)) {
    const reopenResult = await reopenDrawer(evalJs, sessionId);
    reopened = true;
    reopenOpener = reopenResult?.opener ?? null;
  }

  try {
    await waitUntilFn(
      evalJs,
      activeRowExpr,
      timeoutMs,
      `isolated session ${sessionId} selected and marked active in sidebar`,
    );
  } catch (err) {
    if (!reopened) {
      const retryState = await evalJs(stateExpr).catch(() => null);
      if (isDrawerClosed(retryState)) {
        const reopenResult = await reopenDrawer(evalJs, sessionId);
        reopened = true;
        reopenOpener = reopenResult?.opener ?? null;
        try {
          await waitUntilFn(
            evalJs,
            activeRowExpr,
            timeoutMs,
            `isolated session ${sessionId} selected and marked active in sidebar`,
          );
          return { reopened, opener: reopenOpener };
        } catch (retryErr) {
          throw await formatFailure(retryErr, reopenOpener);
        }
      }
    }
    throw await formatFailure(err, reopenOpener ?? initialOpener);
  }

  return { reopened, opener: reopenOpener };
}

export const ISOLATED_ACP_FIXTURE_MODEL_LABEL = 'E2E Local Fixture Model';

/**
 * Wait until the composer's model trigger for the target session finishes async
 * catalog discovery/syncing and displays the confirmed expected model label.
 */
export async function waitForComposerModelReady({
  evalJs,
  expectedSessionId = null,
  expectedModelLabel = ISOLATED_ACP_FIXTURE_MODEL_LABEL,
  timeoutMs = 15000,
  pollIntervalMs = 100,
} = {}) {
  const probeExpr = `(() => {
    const expectedSid = ${JSON.stringify(expectedSessionId)};
    const expectedLabel = ${JSON.stringify(expectedModelLabel)};
    const isVisible = (el) => {
      if (!el || !el.isConnected) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const activeThreadId = window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadId ?? null;
    const sessionMatched = expectedSid ? activeThreadId === expectedSid : true;
    const boxes = [...document.querySelectorAll('textarea[data-testid="composer-input"]')].filter(isVisible);
    const box = expectedSid
      ? boxes.find((el) => el.getAttribute('data-session-id') === expectedSid)
      : (boxes[0] || null);
    const composerRoot = box?.closest('.dcc-composer') || null;
    const modelBtn = composerRoot?.querySelector('button[data-tour-anchor="model"]') || null;
    const ariaBusy = modelBtn ? modelBtn.getAttribute('aria-busy') === 'true' : false;
    const syncingIcon = modelBtn ? Boolean(modelBtn.querySelector('[data-model-syncing]')) : false;
    const pendingDot = modelBtn ? Boolean(modelBtn.querySelector('.dcc-model-pending')) : false;
    const modelStatus = modelBtn ? (modelBtn.getAttribute('data-model-status') || null) : null;
    const modelLabelEl = modelBtn ? modelBtn.querySelector('.dcc-toolbar-model-label') : null;
    const modelLabel = modelLabelEl ? (modelLabelEl.textContent || '').trim() || null : null;
    const modelTriggerLabel = modelBtn ? (modelBtn.getAttribute('aria-label') || '').trim() || null : null;
    const statusReady = !modelStatus || modelStatus === 'confirmed';
    const labelReady = expectedLabel ? modelLabel === expectedLabel : Boolean(modelLabel);

    let reason = null;
    if (!sessionMatched) reason = 'session_mismatch';
    else if (!box || !composerRoot) reason = 'composer_missing';
    else if (!modelBtn || !isVisible(modelBtn)) reason = 'model_trigger_missing';
    else if (ariaBusy || syncingIcon) reason = 'model_syncing';
    else if (pendingDot || !statusReady) reason = 'model_pending_or_unverified';
    else if (!labelReady) reason = 'model_label_mismatch';

    return {
      ready: reason === null,
      reason,
      expectedSessionId: expectedSid,
      activeThreadId,
      composerFound: Boolean(box && composerRoot),
      buttonFound: Boolean(modelBtn && isVisible(modelBtn)),
      ariaBusy,
      syncingIcon,
      pendingDot,
      modelStatus,
      modelLabel,
      expectedModelLabel: expectedLabel,
      modelTriggerLabel,
    };
  })()`;

  const deadline = Date.now() + timeoutMs;
  let attempts = 0;
  let lastProbe = null;
  while (Date.now() <= deadline) {
    attempts += 1;
    lastProbe = await evalJs(probeExpr);
    if (lastProbe?.ready === true) {
      return {
        ...lastProbe,
        attempts,
      };
    }
    if (Date.now() + pollIntervalMs > deadline) break;
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }

const KNOWN_MODEL_READY_REASONS = new Set([
  'session_mismatch',
  'composer_missing',
  'model_trigger_missing',
  'model_syncing',
  'model_pending_or_unverified',
  'model_label_mismatch',
  'probe_empty',
]);

  const sanitized = lastProbe && typeof lastProbe === 'object'
    ? {
        ready: false,
        reason:
          typeof lastProbe.reason === 'string' && KNOWN_MODEL_READY_REASONS.has(lastProbe.reason)
            ? lastProbe.reason
            : 'unknown',
        sessionMatched:
          expectedSessionId != null && typeof lastProbe.activeThreadId === 'string'
            ? lastProbe.activeThreadId === expectedSessionId
            : lastProbe.reason !== 'session_mismatch',
        composerFound: Boolean(lastProbe.composerFound),
        buttonFound: Boolean(lastProbe.buttonFound),
        ariaBusy: Boolean(lastProbe.ariaBusy),
        syncingIcon: Boolean(lastProbe.syncingIcon),
        pendingDot: Boolean(lastProbe.pendingDot),
        statusReady: !lastProbe.modelStatus || lastProbe.modelStatus === 'confirmed',
        labelReady: expectedModelLabel
          ? lastProbe.modelLabel === expectedModelLabel
          : Boolean(lastProbe.modelLabel),
        modelLabelPresent: typeof lastProbe.modelLabel === 'string' && lastProbe.modelLabel.length > 0,
        modelTriggerLabelPresent:
          typeof lastProbe.modelTriggerLabel === 'string' && lastProbe.modelTriggerLabel.length > 0,
        attempts,
      }
    : { ready: false, reason: 'probe_empty', attempts };
  const err = new Error(
    `Timed out after ${timeoutMs}ms waiting for composer model readiness (${sanitized.reason || 'unknown'}): ${JSON.stringify(sanitized)}`,
  );
  err.diagnostics = sanitized;
  throw err;
}

async function focusIsolatedSessionInWindow(evalJs, sessionId, sessionTitle, options = {}) {
  const {
    expectedModelLabel = ISOLATED_ACP_FIXTURE_MODEL_LABEL,
    modelReadyTimeoutMs = 15000,
  } = options;
  const candidatesExpr = buildSidebarSessionCandidatesExpr(sessionId);
  const alreadyFocused = await evalJs(`(() => {
    if (window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadId !== ${JSON.stringify(sessionId)}) return false;
    const rows = ${candidatesExpr}.filter((r) => r.visible);
    return rows.length === 1 && rows[0].active === true;
  })()`);
  if (alreadyFocused) {
    await waitForComposerModelReady({
      evalJs,
      expectedSessionId: sessionId,
      expectedModelLabel,
      timeoutMs: modelReadyTimeoutMs,
    });
    return;
  }

  const drawerResult = await ensureHistoryDrawerOpen(evalJs, sessionId);

  try {
    await waitUntil(
      evalJs,
      `(${candidatesExpr}).some((r) => r.visible)`,
      12000,
      `isolated ACP session "${sessionTitle}" (${sessionId}) visible in sidebar`,
    );
  } catch (err) {
    const diag = await evalJs(buildSidebarDrawerStateExpr(sessionId)).catch(() => ({}));
    const classified = classifySidebarSessionLookupFailure({
      ...diag,
      openerAttempted: drawerResult?.opener ?? null,
    });
    throw new Error(
      `${err instanceof Error ? err.message : String(err)} [${classified.category}] ${classified.summary}`,
    );
  }

  const candidates = await evalJs(candidatesExpr);
  const resolved = resolveIsolatedSessionRowMatch(candidates, sessionId);
  if (!resolved.ok) {
    const diag = await evalJs(buildSidebarDrawerStateExpr(sessionId)).catch(() => ({}));
    const classified = classifySidebarSessionLookupFailure({
      ...diag,
      openerAttempted: drawerResult?.opener ?? null,
    });
    assert.equal(
      resolved.ok,
      true,
      `${resolved.reason || `Isolated ACP session "${sessionTitle}" (${sessionId}) must resolve to a single visible sidebar row`} [${classified.category}] ${classified.summary}`,
    );
  }

  const clicked = await evalJs(`(() => {
    const sid = ${JSON.stringify(sessionId)};
    const escaped = CSS.escape(sid);
    const kind = ${JSON.stringify(resolved.match.kind)};
    const index = ${JSON.stringify(resolved.match.index)};
    const list = kind === 'muse-history-thread'
      ? document.querySelectorAll(\`button[data-testid="muse-history-thread"][data-session-id="\${escaped}"]\`)
      : document.querySelectorAll(\`[data-testid="thread-row-\${escaped}"] > button\`);
    const target = list[index];
    if (!target) return null;
    target.click();
    return kind;
  })()`);
  assert.ok(
    clicked,
    `Isolated ACP session "${sessionTitle}" (${sessionId}) must be selectable in the real desktop window`,
  );
  await verifySelectedSessionInSidebar({
    evalJs,
    sessionId,
    candidatesExpr,
    initialOpener: drawerResult?.opener ?? null,
    timeoutMs: 8000,
  });
  await waitForComposerModelReady({
    evalJs,
    expectedSessionId: sessionId,
    expectedModelLabel,
    timeoutMs: modelReadyTimeoutMs,
  });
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

export const REQUIRED_E2E_SCENARIO_NAMES = [
  '1. Send message and receive deterministic streamed reply',
  '2. Stop or cancel a running streamed turn',
  '3. Inline tool approval card (approve and deny)',
  '4. Workspace mode switching with __DCC_CONTRACT__ state verification',
  '5. Open and close live DCC viewport stage',
  '6. Agent-first automation contract (appearance, disposable chat, refusals)',
];

/**
 * Verify streaming evidence recorded on Scenario 1 when present or required for real-window ACP runs.
 * Returns `{ ok: true }` or `{ ok: false, reason: string }`.
 */
export function evaluateScenarioStreamingEvidence(
  scenarios,
  { requireRealWindowTransport = false } = {},
) {
  const list = Array.isArray(scenarios) ? scenarios : [];
  const sendScenario = list.find(
    (entry) =>
      entry?.name === REQUIRED_E2E_SCENARIO_NAMES[0] ||
      (typeof entry?.name === 'string' && entry.name.startsWith('1. ')),
  );
  if (!sendScenario || sendScenario.status !== 'pass') return { ok: true };
  const detail = sendScenario.detail;
  if (!detail || typeof detail !== 'object') {
    if (requireRealWindowTransport) {
      return {
        ok: false,
        reason: 'Scenario 1 real-window ACP run is missing detail and transport evidence.',
      };
    }
    return { ok: true };
  }
  if (requireRealWindowTransport && detail.transport !== 'isolated-local-acp-real-window') {
    return {
      ok: false,
      reason:
        'Scenario 1 real-window ACP run is missing expected isolated-local-acp-real-window transport evidence.',
    };
  }
  if (detail.transport === 'isolated-local-acp-real-window') {
    if (
      !Array.isArray(detail.streamingObserved) ||
      detail.streamingObserved.length < 2 ||
      !detail.streamingObserved.every((v) => v === true)
    ) {
      return {
        ok: false,
        reason: 'Scenario 1 real-window ACP run lacks verified streaming evidence for both turns.',
      };
    }
    return { ok: true };
  }
  if (Array.isArray(detail.streamingObserved)) {
    if (detail.streamingObserved.length === 0 || !detail.streamingObserved.every((v) => v === true)) {
      return {
        ok: false,
        reason: 'Scenario 1 reported missing streaming evidence.',
      };
    }
  } else if (detail.streamingObserved === false) {
    return {
      ok: false,
      reason: 'Scenario 1 reported streamingObserved=false.',
    };
  }
  return { ok: true };
}

export function summarizeScenarioReport(
  scenarios,
  { requireExecuted = false, requireRealWindowTransport = false, mode = null } = {},
) {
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
  const streamingCheck = evaluateScenarioStreamingEvidence(list, {
    requireRealWindowTransport,
  });
  const missingRequiredScenarios = requireExecuted
    ? REQUIRED_E2E_SCENARIO_NAMES.filter(
        (name) => !list.some((s) => s?.name === name && s?.status === 'pass'),
      )
    : [];
  const isFixtureMode = mode === 'headless-fixture';
  const qualificationStatus =
    failed > 0 || requiredFailed > 0 || !streamingCheck.ok
      ? 'fail'
      : requiredSkipped > 0 || missingRequiredScenarios.length > 0 || isFixtureMode
        ? 'incomplete'
        : passed > 0
          ? 'qualified'
          : 'incomplete';
  const capabilityEvidence = list
    .filter((s) => s?.status !== 'skipped' && s?.detail && typeof s.detail === 'object')
    .map((s) => ({
      scenario: s.name,
      status: s.status,
      ...(s.detail.evidenceTier ? { evidenceTier: s.detail.evidenceTier } : {}),
      ...(s.detail.observableReadback ? { observableReadback: s.detail.observableReadback } : {}),
      ...(s.detail.capability ? { capability: s.detail.capability } : {}),
    }));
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
    missingRequiredScenarios,
    streamingEvidenceValid: streamingCheck.ok,
    streamingEvidenceError: streamingCheck.ok ? null : streamingCheck.reason,
    capabilityEvidence,
    qualificationStatus,
    releaseQualified: qualificationStatus === 'qualified',
    executedPassed: failed === 0 && streamingCheck.ok && passed > 0,
    requireExecuted: Boolean(requireExecuted),
  };
}

export function finalizeScenarioReportOnError(
  report,
  error,
  { requireExecuted = false, requireRealWindowTransport = report?.mode === 'real-window-cdp' } = {},
) {
  const baseSummary = summarizeScenarioReport(report?.scenarios, {
    requireExecuted,
    requireRealWindowTransport,
    mode: report?.mode ?? null,
  });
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
  onCaptureFailure = null,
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
    if (err && typeof err === 'object' && err.diagnostics && typeof err.diagnostics === 'object') {
      failure.diagnostics = err.diagnostics;
    }
    if (onCaptureFailure) {
      const screenshotPath = await onCaptureFailure(name).catch(() => null);
      if (screenshotPath) failure.failureScreenshot = screenshotPath;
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

export function isTransientNavigationError(err) {
  const message = err instanceof Error ? err.message : String(err || '');
  return /execution context was destroyed|cannot find context|inspected target navigated or closed|frame with the given id was not found|most likely because of a navigation/i.test(
    message,
  );
}

/**
 * Reload the active page via CDP and wait until a genuinely new document has
 * replaced the pre-reload JS realm and hydrated the workbench contract.
 * Prevents both stale pre-unload readiness false positives and aborts on
 * transient execution-context destruction during navigation.
 */
export async function reloadAndWaitForReady({
  sendCdp,
  evalJs,
  token = `e2e-reload-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
  timeoutMs = 15000,
  pollIntervalMs = 120,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  await evalJs(`(() => { globalThis.__DCC_E2E_RELOAD_TOKEN__ = ${JSON.stringify(token)}; return true; })()`);
  await sendCdp('Page.reload', { ignoreCache: true });

  const start = now();
  let lastTransientError = null;
  let lastState = null;

  while (now() - start < timeoutMs) {
    try {
      const state = await evalJs(`(() => ({
        sameDocument: globalThis.__DCC_E2E_RELOAD_TOKEN__ === ${JSON.stringify(token)},
        readyState: typeof document === 'undefined' ? '' : String(document.readyState || ''),
        workbenchRootAlive: Boolean(window.__DCC_CONTRACT__?.snapshot?.()?.workbenchRootAlive),
        activeThreadId: Boolean(window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadId),
      }))()`);
      lastState = state ?? null;
      if (
        state &&
        state.sameDocument === false &&
        (state.readyState === 'interactive' || state.readyState === 'complete') &&
        state.workbenchRootAlive === true &&
        state.activeThreadId === true
      ) {
        return { reloaded: true, token, readyState: state.readyState };
      }
    } catch (err) {
      if (!isTransientNavigationError(err)) throw err;
      lastTransientError = err instanceof Error ? err.message : String(err);
    }
    await sleep(pollIntervalMs);
  }

  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for new document ready after Page.reload` +
      ` (lastState=${JSON.stringify(lastState)}, lastTransientError=${JSON.stringify(lastTransientError)})`,
  );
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

export function redactDiagnosticText(value, maxLength = 240) {
  if (typeof value !== 'string') return null;
  const cleaned = value
    .replace(/\b(?:mat|mul|ghp|gho|ghs|sk|pk)_[A-Za-z0-9._-]{8,}\b/g, '[redacted-token]')
    .replace(/(?:[A-Za-z]:\\[^\s"'<>|]+|\/(?:Users|home|private|tmp|var)\/[^\s"'<>|]+)/g, '[path]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength)}...` : cleaned;
}

export async function getSessionEventCursor(origin, sessionId, requestFn = cuemeshRequest) {
  const res = await requestFn(
    origin,
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/events.json?after=-1`,
  );
  if (!res?.ok || !res.body || typeof res.body !== 'object') return -1;
  let maxSeq = typeof res.body.next_after === 'number' ? res.body.next_after : -1;
  if (Array.isArray(res.body.events)) {
    for (const evt of res.body.events) {
      if (typeof evt?.seq === 'number' && evt.seq > maxSeq) maxSeq = evt.seq;
    }
  }
  return maxSeq;
}

function classifyStreamEvent(evt) {
  if (!evt || typeof evt !== 'object') return null;
  const type = String(evt.type ?? evt.event_type ?? '').trim();
  if (!type) return null;
  const lower = type.toLowerCase();
  if (
    lower.includes('delta') ||
    lower.includes('chunk') ||
    lower.includes('stream') ||
    lower === 'agent_message_chunk'
  ) {
    return { kind: 'stream', type, seq: typeof evt.seq === 'number' ? evt.seq : null };
  }
  if (lower.includes('error') || lower.includes('reject') || lower.includes('fail')) {
    const rawReason =
      evt.data?.error ??
      evt.data?.message ??
      evt.data?.reason ??
      evt.error ??
      evt.message ??
      type;
    return {
      kind: 'error',
      type,
      seq: typeof evt.seq === 'number' ? evt.seq : null,
      reason: redactDiagnosticText(String(rawReason ?? type)),
    };
  }
  return null;
}

/**
 * Fill composer textarea locked to the active session and click its exact send control once.
 */
export async function submitComposerPrompt(evalFn, promptText, options = {}) {
  const {
    expectedSessionId = null,
    readyTimeoutMs = 2000,
    pollIntervalMs = 80,
    allowEnterFallback = !expectedSessionId,
  } = options;

  const inspectAndFillExpr = `(() => {
    const expectedSid = ${JSON.stringify(expectedSessionId)};
    const promptVal = ${JSON.stringify(promptText)};
    const isVisible = (el) => {
      if (!el || !el.isConnected) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const candidates = [...document.querySelectorAll('textarea[data-testid="composer-input"]')];
    const fallbackCandidates = candidates.length > 0
      ? candidates
      : [...document.querySelectorAll('textarea[role="textbox"], textarea[data-testid="composer-textarea"], textarea')];
    const visibleBoxes = fallbackCandidates.filter(isVisible);
    const matchingBox = expectedSid
      ? visibleBoxes.find((el) => el.getAttribute('data-session-id') === expectedSid)
      : null;
    const box = matchingBox || (expectedSid ? null : (visibleBoxes[0] || document.querySelector('[role="textbox"]')));
    const diag = {
      expectedSessionId: expectedSid,
      composerCount: fallbackCandidates.length,
      visibleComposerCount: visibleBoxes.length,
      availableSessionIds: visibleBoxes.map((el) => el.getAttribute('data-session-id') || null),
      activeThreadId: window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadId ?? null,
      readOnly: box ? Boolean(box.readOnly) : null,
      disabled: box ? Boolean(box.disabled) : null,
    };
    if (!box) {
      return { ok: false, reason: expectedSid ? 'composer-session-mismatch-or-hidden' : 'composer-missing', diag };
    }
    if (box.disabled || box.readOnly) {
      return { ok: false, reason: box.disabled ? 'composer-disabled' : 'composer-readonly', diag };
    }
    box.focus();
    const proto = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value');
    if (proto?.set) proto.set.call(box, promptVal);
    else box.value = promptVal;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      ok: true,
      testId: box.getAttribute('data-testid') || null,
      sessionId: box.getAttribute('data-session-id') || null,
      draft: box.getAttribute('data-session-draft') || null,
      promptLength: promptVal.length,
      diag,
    };
  })()`;

  const fillResult = await evalFn(inspectAndFillExpr);
  if (!fillResult?.ok) {
    const err = new Error(
      `Composer textbox unavailable (${fillResult?.reason || 'unknown'}): ${JSON.stringify(fillResult?.diag ?? null)}`,
    );
    err.diagnostics = { phase: 'fill', ...(fillResult ?? {}) };
    throw err;
  }

  const probeSendExpr = `(() => {
    const expectedSid = ${JSON.stringify(expectedSessionId)};
    const isVisible = (el) => {
      if (!el || !el.isConnected) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const boxes = [...document.querySelectorAll('textarea[data-testid="composer-input"]')].filter(isVisible);
    const box = expectedSid
      ? boxes.find((el) => el.getAttribute('data-session-id') === expectedSid)
      : (boxes[0] || document.querySelector('textarea'));
    if (expectedSid && !box) {
      return { ready: false, found: false, reason: 'composer_missing', disabled: null, slot: null, count: 0 };
    }
    const root = box?.closest('.dcc-composer-box') || box?.parentElement?.parentElement || document;
    const slotBtns = [...root.querySelectorAll('button[data-dcc-slot="send"]')].filter(isVisible);
    const exactSend = slotBtns[0] || null;
    if (exactSend) {
      if (exactSend.disabled) {
        return { ready: false, found: true, disabled: true, slot: 'send', count: slotBtns.length };
      }
      exactSend.click();
      return {
        ready: true,
        method: 'button',
        slot: 'send',
        disabled: false,
        count: slotBtns.length,
        ariaLabel: exactSend.getAttribute('aria-label') || null,
      };
    }
    const fallbackBtn = expectedSid
      ? null
      : [...document.querySelectorAll('button')].find((b) => {
          if (b.disabled || !isVisible(b)) return false;
          const name = [b.getAttribute('aria-label'), b.getAttribute('title'), b.getAttribute('data-testid'), b.textContent]
            .filter(Boolean)
            .join(' ');
          return /发送|send|composer-send-btn/i.test(name);
        });
    if (fallbackBtn) {
      fallbackBtn.click();
      return {
        ready: true,
        method: 'fallback-button',
        slot: fallbackBtn.getAttribute('data-dcc-slot') || null,
        disabled: false,
        ariaLabel: fallbackBtn.getAttribute('aria-label') || null,
      };
    }
    return { ready: false, found: false, disabled: null, slot: null, count: slotBtns.length };
  })()`;

  const deadline = Date.now() + readyTimeoutMs;
  let lastProbe = null;
  while (Date.now() <= deadline) {
    lastProbe = await evalFn(probeSendExpr);
    if (lastProbe?.ready) {
      return {
        method: lastProbe.method,
        slot: lastProbe.slot,
        testId: fillResult.testId,
        sessionId: fillResult.sessionId,
        promptLength: fillResult.promptLength,
        ariaLabel: lastProbe.ariaLabel ?? null,
      };
    }
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }

  if (allowEnterFallback && lastProbe?.found === false) {
    const enterOk = await evalFn(`(() => {
      const box = document.querySelector('textarea[data-testid="composer-input"]') || document.querySelector('textarea');
      if (!box || box.disabled || box.readOnly) return false;
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      return true;
    })()`);
    if (enterOk) {
      return {
        method: 'enter',
        slot: null,
        testId: fillResult.testId,
        sessionId: fillResult.sessionId,
        promptLength: fillResult.promptLength,
        ariaLabel: null,
      };
    }
  }

  const err = new Error(
    `Composer send control unavailable for session ${expectedSessionId ?? 'default'}: ${JSON.stringify(lastProbe)}`,
  );
  err.diagnostics = { phase: 'send-control', fill: fillResult, sendProbe: lastProbe };
  throw err;
}

/**
 * Sample CueMesh run admission, session streaming events, and DOM running/rejection state
 * in parallel after a single composer click so fast fixture replies are never falsely missed
 * and failures always expose whether the turn was unadmitted, rejected, or failed mid-run.
 */
export async function observeTurnStartAndRun({
  origin,
  sessionId,
  knownRunIds,
  eventCursorAfter = -1,
  evalJs,
  requestFn = cuemeshRequest,
  label = 'turn',
  timeoutMs = 10000,
  pollIntervalMs = 100,
  submitInfo = null,
}) {
  const deadline = Date.now() + timeoutMs;
  const known = knownRunIds instanceof Set ? knownRunIds : new Set(knownRunIds || []);
  let after = eventCursorAfter;
  let observedRunIds = [];
  let runStatus = null;
  let domRunningObserved = false;
  let domTypingObserved = false;
  let firstStreamEvent = null;
  let rejectionNotice = null;
  let errorEvent = null;
  let lastDomState = null;
  const candidateStreamEvents = [];
  const candidateErrorEvents = [];

  const sanitizeDomState = (raw) => {
    if (!raw || typeof raw !== 'object') return null;
    return {
      typing: Boolean(raw.typing),
      running: Boolean(raw.running),
      activeThreadId:
        typeof raw.activeThreadId === 'string'
          ? redactDiagnosticText(raw.activeThreadId)
          : null,
      queuedPromptsCount:
        typeof raw.queuedPromptsCount === 'number' && Number.isFinite(raw.queuedPromptsCount)
          ? raw.queuedPromptsCount
          : null,
      composerValueLength:
        typeof raw.composerValueLength === 'number' && Number.isFinite(raw.composerValueLength)
          ? raw.composerValueLength
          : null,
      alertText: raw.alertText ? redactDiagnosticText(String(raw.alertText)) : null,
    };
  };

  const sampleRuns = async () => {
    const res = await requestFn(origin, '/api/v1/runs');
    if (!res?.ok) return;
    const ids = filterSessionRunIds(res.body, sessionId);
    observedRunIds = ids.filter((id) => !known.has(id));
    if (observedRunIds.length === 1) {
      const detail = await requestFn(origin, `/api/v1/runs/${encodeURIComponent(observedRunIds[0])}`);
      if (detail?.ok && detail.body && typeof detail.body === 'object') {
        runStatus = detail.body.status ?? null;
      }
    }
  };

  const sampleEvents = async () => {
    const res = await requestFn(
      origin,
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/events.json?after=${after}`,
    );
    if (!res?.ok || !res.body) return;
    const envelopeSessionId =
      typeof res.body.session_id === 'string' ? res.body.session_id : null;
    if (envelopeSessionId && envelopeSessionId !== sessionId) return;
    if (Array.isArray(res.body.events)) {
      for (const evt of res.body.events) {
        if (!evt || typeof evt !== 'object') continue;
        const seq = typeof evt.seq === 'number' && Number.isFinite(evt.seq) ? evt.seq : null;
        if (seq === null || seq <= eventCursorAfter) continue;
        const evtSessionId =
          typeof evt.session_id === 'string'
            ? evt.session_id
            : typeof evt.data?.session_id === 'string'
              ? evt.data.session_id
              : envelopeSessionId;
        if (evtSessionId !== sessionId) continue;
        const evtRunId =
          typeof evt.run_id === 'string'
            ? evt.run_id
            : typeof evt.data?.run_id === 'string'
              ? evt.data.run_id
              : null;
        if (evtRunId !== null && known.has(evtRunId)) {
          if (seq > after) after = seq;
          continue;
        }
        const classified = classifyStreamEvent(evt);
        if (classified?.kind === 'stream') {
          candidateStreamEvents.push({
            type: classified.type,
            seq,
            sessionId: evtSessionId,
            runId: evtRunId,
          });
        }
        if (classified?.kind === 'error') {
          candidateErrorEvents.push({
            ...classified,
            seq,
            sessionId: evtSessionId,
            runId: evtRunId,
          });
        }
        if (seq > after) after = seq;
      }
    }
    if (
      typeof res.body.next_after === 'number' &&
      Number.isFinite(res.body.next_after) &&
      res.body.next_after > after
    ) {
      after = res.body.next_after;
    }
  };

  const sampleDom = async () => {
    if (!evalJs) return;
    const state = await evalJs(`(() => {
      const snap = window.__DCC_CONTRACT__?.snapshot?.() ?? null;
      const typing = Boolean(document.querySelector('[data-testid="muse-typing-indicator"]'));
      const running = Boolean(snap?.activeThreadRunning);
      const alertEl = document.querySelector('[role="alert"], [data-testid="composer-error"], .dcc-toast');
      const alertText = alertEl ? (alertEl.textContent || '').trim().slice(0, 300) : null;
      const box = document.querySelector('textarea[data-testid="composer-input"]');
      return {
        typing,
        running,
        activeThreadId: snap?.activeThreadId ?? null,
        queuedPromptsCount: snap?.queuedPromptsCount ?? null,
        composerValueLength: box ? box.value.length : null,
        alertText: alertText || null,
      };
    })()`).catch(() => null);
    if (!state) return;
    const sanitizedState = sanitizeDomState(state);
    if (!sanitizedState) return;
    lastDomState = sanitizedState;
    const matchesActiveThread = state.activeThreadId === sessionId;
    if (matchesActiveThread) {
      if (sanitizedState.typing) domTypingObserved = true;
      if (sanitizedState.running) domRunningObserved = true;
    }
    if (sanitizedState.alertText && !rejectionNotice) {
      rejectionNotice = sanitizedState.alertText;
    }
  };

  const matchObservedEvents = () => {
    if (observedRunIds.length !== 1) return;
    const targetRunId = observedRunIds[0];
    if (!firstStreamEvent) {
      const matchedStream = candidateStreamEvents.find(
        (evt) => evt.sessionId === sessionId && evt.runId === targetRunId && evt.seq > eventCursorAfter,
      );
      if (matchedStream) {
        firstStreamEvent = { type: matchedStream.type, seq: matchedStream.seq };
      }
    }
    if (!errorEvent) {
      const matchedError = candidateErrorEvents.find(
        (evt) => evt.sessionId === sessionId && evt.runId === targetRunId && evt.seq > eventCursorAfter,
      );
      if (matchedError) {
        errorEvent = {
          kind: matchedError.kind,
          type: matchedError.type,
          seq: matchedError.seq,
          reason: matchedError.reason,
        };
      }
    }
  };

  while (Date.now() <= deadline) {
    await Promise.all([sampleRuns(), sampleEvents(), sampleDom()]);
    matchObservedEvents();

    if (observedRunIds.length > 1) {
      const diagnostics = {
        label,
        submit: submitInfo,
        newRunCount: observedRunIds.length,
        runIds: observedRunIds,
        runStatus,
        domRunningObserved,
        domTypingObserved,
        firstStreamEvent,
        errorEvent,
        rejectionNotice,
        lastDomState,
      };
      const err = new Error(
        `Expected exactly 1 new run for ${label}, observed ${observedRunIds.length}: ${JSON.stringify(diagnostics)}`,
      );
      err.diagnostics = diagnostics;
      throw err;
    }

    let streamingObserved = Boolean(firstStreamEvent);
    const terminalObserved =
      runStatus === 'completed' ||
      runStatus === 'failed' ||
      runStatus === 'cancelled' ||
      runStatus === 'canceled';

    if (observedRunIds.length === 1 && terminalObserved && !streamingObserved) {
      await sampleEvents();
      matchObservedEvents();
      streamingObserved = Boolean(firstStreamEvent);
    }

    if (observedRunIds.length === 1 && (streamingObserved || terminalObserved)) {
      return {
        runId: observedRunIds[0],
        newRunCount: 1,
        runStatus,
        streamingObserved,
        domRunningObserved,
        domTypingObserved,
        firstStreamEvent,
        errorEvent,
        rejectionNotice,
      };
    }

    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }

  const diagnostics = {
    label,
    submit: submitInfo,
    newRunCount: observedRunIds.length,
    runIds: observedRunIds,
    runStatus,
    streamingObserved: Boolean(firstStreamEvent),
    domRunningObserved,
    domTypingObserved,
    firstStreamEvent,
    errorEvent,
    rejectionNotice,
    lastDomState,
  };
  const err = new Error(
    `Timed out after ${timeoutMs}ms waiting for new run admission and stream for ${label}: ${JSON.stringify(diagnostics)}`,
  );
  err.diagnostics = diagnostics;
  throw err;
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
    summary: summarizeScenarioReport([], {
      requireExecuted,
      mode: opts.cdp ? 'real-window-cdp' : 'headless-fixture',
    }),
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
      onCaptureFailure: async (scenarioName) => {
        const slug = scenarioName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'scenario';
        const fileName = `failure-${slug}.png`;
        const png = await capturePng();
        fs.writeFileSync(path.join(opts.outDir, fileName), png);
        return fileName;
      },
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
      await dismissOnboardingModalIfPresent(evalJs);
    }

    let isolatedAcpSessionId = null;
    let lastCancelledRunId = null;
    const isolatedAcpSessionTitle = 'Isolated Real-Window E2E ACP Session';
    if (opts.cdp && opts.cuemeshOrigin) {
      const agentsRes = await cuemeshRequest(opts.cuemeshOrigin, '/api/v1/agents');
      assert.equal(agentsRes.ok, true, `Failed to list CueMesh agents: HTTP ${agentsRes.status}`);
      const agentsList = Array.isArray(agentsRes.body?.agents)
        ? agentsRes.body.agents
        : Array.isArray(agentsRes.body)
          ? agentsRes.body
          : [];
      const hasFixture = agentsList.some((a) => a?.id === opts.fixtureAgentId);
      assert.ok(
        hasFixture,
        `Isolated ACP fixture agent "${opts.fixtureAgentId}" was not loaded by CueMesh at ${opts.cuemeshOrigin}. Loaded: ${JSON.stringify(agentsList.map((a) => a?.id))}`,
      );
      const createRes = await cuemeshRequest(opts.cuemeshOrigin, '/api/v1/sessions', 'POST', {
        agent_id: opts.fixtureAgentId,
        title: isolatedAcpSessionTitle,
      });
      assert.ok(
        createRes.status === 200 || createRes.status === 201,
        `Failed to create isolated ACP session: HTTP ${createRes.status} ${JSON.stringify(createRes.body)}`,
      );
      isolatedAcpSessionId = createRes.body?.id;
      assert.ok(isolatedAcpSessionId, 'Created isolated ACP session must include an id');

      // Because POST /api/v1/sessions runs after initial workbench bootstrap, reload via CDP
      // and wait behind a pre-reload marker fence so the client hydrates the newly persisted
      // session in a genuinely new document without pre-unload or context-destroyed races.
      await reloadAndWaitForReady({ sendCdp, evalJs, timeoutMs: 15000 });
      await dismissOnboardingModalIfPresent(evalJs);
    }

    // Scenario 1: Send message and receive streamed reply (+ session continuation)
    await runScenario('1. Send message and receive deterministic streamed reply', async () => {
      if (opts.cdp && !opts.cuemeshOrigin) {
        return { skippedReason: 'Real window mode has no isolated CueMesh origin configured.' };
      }
      if (opts.cdp && opts.cuemeshOrigin) {
        await focusIsolatedSessionInWindow(evalJs, isolatedAcpSessionId, isolatedAcpSessionTitle);
        const turn1Marker = 'E2E_TURN_MARKER:turn1_uv_mirrors';
        const prompt1 = `Inspect hero_character.ma UV mirrors (${turn1Marker})`;
        const knownBefore1 = new Set(await listSessionRunIds(opts.cuemeshOrigin, isolatedAcpSessionId));
        const eventCursor1 = await getSessionEventCursor(opts.cuemeshOrigin, isolatedAcpSessionId);
        const msgs0Res = await cuemeshRequest(
          opts.cuemeshOrigin,
          `/api/v1/sessions/${encodeURIComponent(isolatedAcpSessionId)}/messages`,
        );
        const msgs0AssistantCount =
          msgs0Res.ok && Array.isArray(msgs0Res.body?.messages)
            ? msgs0Res.body.messages.filter((m) => m.role === 'assistant').length
            : 0;

        const submit1 = await submitComposerPrompt(evalJs, prompt1, {
          expectedSessionId: isolatedAcpSessionId,
        });
        const turn1Observed = await observeTurnStartAndRun({
          origin: opts.cuemeshOrigin,
          sessionId: isolatedAcpSessionId,
          knownRunIds: knownBefore1,
          eventCursorAfter: eventCursor1,
          evalJs,
          label: 'acp-send-turn1',
          timeoutMs: 10000,
          submitInfo: submit1,
        });
        assert.equal(
          turn1Observed.streamingObserved,
          true,
          `Expected bound streaming evidence for turn 1 (${turn1Observed.runId}): ${JSON.stringify(turn1Observed)}`,
        );
        const run1Id = turn1Observed.runId;
        await waitUntil(
          evalJs,
          `document.body.innerText.includes('Deterministic fixture reply') && document.body.innerText.includes('Maya 2025') && document.body.innerText.includes('turn=1') && window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadRunning === false`,
          20000,
          'turn 1 streamed reply settled to idle in real window',
        );
        const run1Done = await waitForCuemeshRun(opts.cuemeshOrigin, run1Id, ['completed', 'failed', 'cancelled'], 20000, 'acp-send-turn1');
        assert.equal(run1Done.status, 'completed', `Run 1 failed: ${JSON.stringify(run1Done)}`);
        const runsAfter1 = await listSessionRunIds(opts.cuemeshOrigin, isolatedAcpSessionId);
        assert.equal(
          runsAfter1.length,
          knownBefore1.size + 1,
          `Expected exactly 1 new run after turn 1, got ${JSON.stringify(runsAfter1)}`,
        );
        assert.ok(runsAfter1.includes(run1Id), `Expected run ${run1Id} in session runs after turn 1`);

        const msgs1Res = await cuemeshRequest(
          opts.cuemeshOrigin,
          `/api/v1/sessions/${encodeURIComponent(isolatedAcpSessionId)}/messages`,
        );
        assert.equal(msgs1Res.ok, true);
        const msgs1 = msgs1Res.body?.messages ?? [];
        const msgs1AssistantCount = msgs1.filter((m) => m.role === 'assistant').length;
        assert.equal(
          msgs1AssistantCount,
          msgs0AssistantCount + 1,
          `Expected exactly 1 new assistant message after turn 1 (before=${msgs0AssistantCount}, after=${msgs1AssistantCount})`,
        );
        assert.ok(
          msgs1.some(
            (m) =>
              m.role === 'assistant' &&
              typeof m.content === 'string' &&
              m.content.includes('Deterministic fixture reply') &&
              m.content.includes('Maya 2025') &&
              m.content.includes('turn=1'),
          ),
          `Expected deterministic turn=1 streamed reply in messages: ${JSON.stringify(msgs1)}`,
        );

        // Turn 2 on the same session verifies real ACP session continuation via bounded synthetic marker.
        const prompt2 = 'Follow up on UV mirror seams';
        const knownBefore2 = new Set(runsAfter1);
        const eventCursor2 = await getSessionEventCursor(opts.cuemeshOrigin, isolatedAcpSessionId);
        const submit2 = await submitComposerPrompt(evalJs, prompt2, {
          expectedSessionId: isolatedAcpSessionId,
        });
        const turn2Observed = await observeTurnStartAndRun({
          origin: opts.cuemeshOrigin,
          sessionId: isolatedAcpSessionId,
          knownRunIds: knownBefore2,
          eventCursorAfter: eventCursor2,
          evalJs,
          label: 'acp-send-turn2',
          timeoutMs: 10000,
          submitInfo: submit2,
        });
        assert.equal(
          turn2Observed.streamingObserved,
          true,
          `Expected bound streaming evidence for turn 2 (${turn2Observed.runId}): ${JSON.stringify(turn2Observed)}`,
        );
        const run2Id = turn2Observed.runId;
        await waitUntil(
          evalJs,
          `document.body.innerText.includes('turn=2') && document.body.innerText.includes(${JSON.stringify(turn1Marker)}) && window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadRunning === false`,
          20000,
          'turn 2 continuation reply settled to idle in real window',
        );
        const run2Done = await waitForCuemeshRun(opts.cuemeshOrigin, run2Id, ['completed', 'failed', 'cancelled'], 20000, 'acp-send-turn2');
        assert.equal(run2Done.status, 'completed', `Run 2 failed: ${JSON.stringify(run2Done)}`);
        const runsAfter2 = await listSessionRunIds(opts.cuemeshOrigin, isolatedAcpSessionId);
        assert.equal(
          runsAfter2.length,
          knownBefore2.size + 1,
          `Expected exactly 1 new run after turn 2, got ${JSON.stringify(runsAfter2)}`,
        );
        assert.ok(runsAfter2.includes(run2Id), `Expected run ${run2Id} in session runs after turn 2`);

        const msgs2Res = await cuemeshRequest(
          opts.cuemeshOrigin,
          `/api/v1/sessions/${encodeURIComponent(isolatedAcpSessionId)}/messages`,
        );
        assert.equal(msgs2Res.ok, true);
        const msgs2 = msgs2Res.body?.messages ?? [];
        const msgs2AssistantCount = msgs2.filter((m) => m.role === 'assistant').length;
        assert.equal(
          msgs2AssistantCount,
          msgs1AssistantCount + 1,
          `Expected exactly 1 new assistant message after turn 2 (before=${msgs1AssistantCount}, after=${msgs2AssistantCount})`,
        );
        assert.ok(
          msgs2.some(
            (m) =>
              m.role === 'assistant' &&
              typeof m.content === 'string' &&
              m.content.includes('turn=2') &&
              m.content.includes(turn1Marker),
          ),
          `Expected turn=2 reply to carry bounded turn=1 marker ${turn1Marker}: ${JSON.stringify(msgs2)}`,
        );
        return {
          transport: 'isolated-local-acp-real-window',
          sessionId: isolatedAcpSessionId,
          runIds: [run1Id, run2Id],
          submitMethods: [submit1.method, submit2.method],
          streamingObserved: [turn1Observed.streamingObserved, turn2Observed.streamingObserved],
          turn1Marker,
          continuationVerified: true,
        };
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
      if (opts.cdp && !opts.cuemeshOrigin) {
        return { skippedReason: 'Requires isolated CueMesh origin with deterministic LONG_STREAM ACP fixture.' };
      }
      if (opts.cdp && opts.cuemeshOrigin) {
        await focusIsolatedSessionInWindow(evalJs, isolatedAcpSessionId, isolatedAcpSessionTitle);
        const knownBefore = new Set(await listSessionRunIds(opts.cuemeshOrigin, isolatedAcpSessionId));

        await submitComposerPrompt(evalJs, 'LONG_STREAM inspect every bone weight');
        const runId = await waitForNewSessionRun(opts.cuemeshOrigin, isolatedAcpSessionId, knownBefore, 10000, 'acp-long-stream');
        await waitUntil(
          evalJs,
          `Boolean(window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadRunning)`,
          8000,
          'LONG_STREAM activeThreadRunning in real window',
        );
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
          evalJs,
          `window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadRunning === false`,
          15000,
          'real window thread returned to idle after Stop click',
        );
        const settled = await waitForCuemeshRun(
          opts.cuemeshOrigin,
          runId,
          ['cancelled', 'canceled', 'completed', 'failed'],
          15000,
          'acp-long-stream-cancel',
        );
        assert.ok(
          settled.status === 'cancelled' || settled.status === 'canceled',
          `Expected cancelled run status after real Stop button click, got ${settled.status}: ${JSON.stringify(settled)}`,
        );
        const afterIds = await listSessionRunIds(opts.cuemeshOrigin, isolatedAcpSessionId);
        assert.equal(
          afterIds.filter((id) => !knownBefore.has(id)).length,
          1,
          'Stopping LONG_STREAM must not trigger an extra run',
        );
        lastCancelledRunId = runId;
        return {
          transport: 'isolated-local-acp-real-window',
          sessionId: isolatedAcpSessionId,
          cancelledRunId: runId,
          finalStatus: settled.status,
        };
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
      if (opts.cdp && !opts.cuemeshOrigin) {
        return { skippedReason: 'Requires isolated CueMesh origin with deterministic TRIGGER_APPROVAL ACP fixture.' };
      }
      if (opts.cdp && opts.cuemeshOrigin) {
        await focusIsolatedSessionInWindow(evalJs, isolatedAcpSessionId, isolatedAcpSessionTitle);
        const seen = new Set();
        const decisions = [];
        const flows = [
          {
            label: 'approve',
            prompt: 'TRIGGER_APPROVAL run Maya export check',
            optionKind: 'allow_once',
            expectedText: 'Tool call approved and completed in Maya 2025.',
          },
          {
            label: 'deny',
            prompt: 'TRIGGER_APPROVAL second destructive action',
            optionKind: 'reject_once',
            expectedText: 'Tool call denied by user.',
          },
        ];

        for (const flow of flows) {
          const knownBefore = new Set(await listSessionRunIds(opts.cuemeshOrigin, isolatedAcpSessionId));
          const { runId, reconciledRunReview } = await submitPromptWithRunReviewSupport({
            origin: opts.cuemeshOrigin,
            sessionId: isolatedAcpSessionId,
            promptText: flow.prompt,
            knownRunIds: knownBefore,
            evalJs,
            label: `acp-${flow.label}`,
            expectedCancelledRunId: flow.label === 'approve' ? lastCancelledRunId : null,
            timeoutMs: 10000,
          });
          if (reconciledRunReview && flow.label === 'approve') {
            lastCancelledRunId = null;
          }
          const req = await waitForPendingApproval(opts.cuemeshOrigin, isolatedAcpSessionId, runId, seen);
          const targetOption = resolveUniqueApprovalOption(req, { kind: flow.optionKind });
          assert.ok(
            targetOption,
            `Pending approval ${req.approvalId} must offer exactly one option with kind=${flow.optionKind}: ${JSON.stringify(req.options)}`,
          );
          seen.add(req.approvalId);

          await waitUntil(
            evalJs,
            `(() => {
              const cards = document.querySelectorAll('[data-testid="inline-approval-card"]');
              return cards.length === 1 && cards[0].getAttribute('data-approval-id') === ${JSON.stringify(req.approvalId)};
            })()`,
            8000,
            `unique inline-approval-card bound to ${req.approvalId} for ${flow.label} flow`,
          );
          const clickResult = await evalJs(`(() => {
            const aid = ${JSON.stringify(req.approvalId)};
            const optId = ${JSON.stringify(targetOption.id)};
            const cards = [...document.querySelectorAll('[data-testid="inline-approval-card"]')];
            if (cards.length !== 1) return { ok: false, reason: 'expected_single_card', count: cards.length };
            const card = cards[0];
            if (card.getAttribute('data-approval-id') !== aid) {
              return { ok: false, reason: 'approval_id_mismatch', actual: card.getAttribute('data-approval-id') };
            }
            const btns = [...card.querySelectorAll(\`button[data-testid="approval-option-\${CSS.escape(optId)}"]\`)];
            if (btns.length !== 1) return { ok: false, reason: 'expected_single_option_button', count: btns.length };
            const btn = btns[0];
            if (btn.disabled) return { ok: false, reason: 'button_disabled' };
            btn.click();
            return { ok: true, approvalId: aid, optionId: optId };
          })()`);
          assert.equal(
            clickResult?.ok,
            true,
            `Failed to click bound ${flow.label} option (${targetOption.id}) for approval ${req.approvalId}: ${JSON.stringify(clickResult)}`,
          );
          await waitUntil(
            evalJs,
            `document.querySelector(\`[data-testid="inline-approval-card"][data-approval-id="\${CSS.escape(${JSON.stringify(req.approvalId)})}"]\`) === null && window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadRunning === false`,
            12000,
            `approval card ${req.approvalId} resolved after ${flow.label}`,
          );
          const done = await waitForCuemeshRun(opts.cuemeshOrigin, runId, ['completed', 'failed', 'cancelled'], 15000, `acp-${flow.label}`);
          assert.equal(done.status, 'completed', `${flow.label} run failed: ${JSON.stringify(done)}`);
          decisions.push({ runId, approvalId: req.approvalId, optionId: targetOption.id, optionKind: flow.optionKind });
        }

        const msgsRes = await cuemeshRequest(
          opts.cuemeshOrigin,
          `/api/v1/sessions/${encodeURIComponent(isolatedAcpSessionId)}/messages`,
        );
        assert.equal(msgsRes.ok, true);
        const msgs = msgsRes.body?.messages ?? [];
        assert.ok(
          msgs.some((m) => m.role === 'assistant' && String(m.content || '').includes('Tool call approved and completed in Maya 2025.')),
          `Approved outcome missing from session messages: ${JSON.stringify(msgs)}`,
        );
        assert.ok(
          msgs.some((m) => m.role === 'assistant' && String(m.content || '').includes('Tool call denied by user.')),
          `Denied outcome missing from session messages: ${JSON.stringify(msgs)}`,
        );
        return {
          transport: 'isolated-local-acp-real-window',
          sessionId: isolatedAcpSessionId,
          decisions,
        };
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
      if (opts.cdp && !opts.cuemeshOrigin) {
        return { skippedReason: 'Requires isolated CueMesh origin for Surface Bridge SSE & session endpoints.' };
      }
      if (opts.cdp && opts.cuemeshOrigin) {
        // Wait for the real desktop window to publish its Surface Bridge state.
        const stateDeadline = Date.now() + 12000;
        let publishedState = null;
        while (Date.now() < stateDeadline) {
          const sRes = await cuemeshRequest(opts.cuemeshOrigin, '/api/v1/client/state');
          if (sRes.ok && sRes.body?.state) {
            publishedState = sRes.body.state;
            break;
          }
          await new Promise((r) => setTimeout(r, 120));
        }
        assert.ok(publishedState, 'Desktop window did not publish /api/v1/client/state to embedded CueMesh');

        const dispatchRealAction = async (action, params = {}) => {
          const res = await cuemeshRequest(opts.cuemeshOrigin, '/api/v1/client/actions', 'POST', { action, params });
          assert.ok(res.ok, `Surface Bridge action ${action} failed: HTTP ${res.status} ${JSON.stringify(res.body)}`);
          const actionId = extractDispatchedActionId(res.body);
          assert.ok(actionId, `Surface Bridge action ${action} returned no event.id/actionId: ${JSON.stringify(res.body)}`);
          const expectedSeq = typeof res.body?.event?.seq === 'number' ? res.body.event.seq : undefined;
          return waitForSurfaceActionReceipt(opts.cuemeshOrigin, actionId, { action, seq: expectedSeq });
        };

        // 6a. Appearance readback and round-trip against the real Windows DOM
        const initialReceipt = await dispatchRealAction('get_appearance', {});
        assert.equal(initialReceipt.ok, true, `get_appearance failed: ${JSON.stringify(initialReceipt)}`);
        const initialTheme = initialReceipt.result?.effectiveTheme || 'dark';
        const initialDomTheme = await evalJs(`document.documentElement.getAttribute('data-theme')`);
        assert.equal(initialDomTheme, initialTheme, 'get_appearance receipt must match real DOM data-theme');

        const lightReceipt = await dispatchRealAction('set_appearance', { theme: 'light' });
        assert.equal(lightReceipt.ok, true, `set_appearance(light) failed: ${JSON.stringify(lightReceipt)}`);
        assert.equal(lightReceipt.result?.effectiveTheme, 'light');
        await waitUntil(
          evalJs,
          `document.documentElement.getAttribute('data-theme') === 'light'`,
          5000,
          'real DOM data-theme updated to light',
        );

        const restoreReceipt = await dispatchRealAction('set_appearance', { theme: initialTheme });
        assert.equal(restoreReceipt.ok, true, `set_appearance(${initialTheme}) restore failed`);
        await waitUntil(
          evalJs,
          `document.documentElement.getAttribute('data-theme') === ${JSON.stringify(initialTheme)}`,
          5000,
          `real DOM data-theme restored to ${initialTheme}`,
        );

        // 6b. Refused invalid input at embedded server boundary
        const badRes = await cuemeshRequest(opts.cuemeshOrigin, '/api/v1/client/actions', 'POST', {
          action: 'set_appearance',
          params: { theme: 'invalid-neon' },
        });
        assert.equal(badRes.status, 400, `Invalid theme preference must be refused with HTTP 400, got ${badRes.status}`);
        assert.equal(
          await evalJs(`document.documentElement.getAttribute('data-theme')`),
          initialTheme,
          'Refused set_appearance must leave real DOM theme unchanged',
        );

        // 6c. Disposable chat creation, isolated run completion, stable history reopen, and 404
        const createRes = await cuemeshRequest(opts.cuemeshOrigin, '/api/v1/sessions', 'POST', {
          agent_id: opts.fixtureAgentId,
          title: 'Automation Contract Disposable Chat',
        });
        assert.ok(createRes.status === 200 || createRes.status === 201);
        const createdId = createRes.body?.id;
        assert.ok(createdId, 'Disposable session must have an id');

        const marker = 'Verify disposable session receipt';
        const runRes = await cuemeshRequest(
          opts.cuemeshOrigin,
          `/api/v1/sessions/${encodeURIComponent(createdId)}/runs`,
          'POST',
          { content: marker },
        );
        const runId = assertRunAdmissionResponse(runRes, createdId, 'disposable-chat');
        const runDone = await waitForCuemeshRun(opts.cuemeshOrigin, runId, ['completed', 'failed', 'cancelled'], 15000, 'disposable-chat');
        assert.equal(runDone.status, 'completed');

        const runsBefore = (await listSessionRunIds(opts.cuemeshOrigin, createdId)).length;
        const msgs1 = await cuemeshRequest(opts.cuemeshOrigin, `/api/v1/sessions/${encodeURIComponent(createdId)}/messages`);
        const msgs2 = await cuemeshRequest(opts.cuemeshOrigin, `/api/v1/sessions/${encodeURIComponent(createdId)}/messages`);
        const runsAfter = (await listSessionRunIds(opts.cuemeshOrigin, createdId)).length;
        assert.equal(msgs1.ok, true);
        assert.equal(msgs2.ok, true);
        verifyStableSessionHistory(msgs1.body?.messages ?? [], msgs2.body?.messages ?? [], runsBefore, runsAfter);
        assert.ok((msgs1.body?.messages ?? []).some((m) => m.role === 'user' && String(m.content || '').includes(marker)));

        const missingRes = await cuemeshRequest(opts.cuemeshOrigin, '/api/v1/sessions/does-not-exist-wrong-session/messages');
        assert.equal(missingRes.status, 404, 'Unknown session must return 404');

        return {
          transport: 'embedded-surface-bridge',
          verifiedThemeRoundTrip: [initialTheme, 'light', initialTheme],
          refusedInvalidThemeStatus: badRes.status,
          disposableSessionId: createdId,
          unknownSessionStatus: missingRes.status,
        };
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
      verifyStableSessionHistory(msgs1.messages, msgs2.messages, runsBeforeReopen, fixture.state.runs.size);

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

    // Scenario 7 is fixture-only: real-window mode has no loopback artifact catalog or Surface Bridge dispatch.
    if (!opts.cdp) {
      await runScenario('7. Library artifact entry and artifact tab', async () => {
        const catalog = [
          { id: 'artifact_render_review', title: 'Render Review', version: 2, project_id: 'proj_artifacts' },
          { id: 'artifact_rig_notes', title: 'Rig Notes', version: 1, project_id: 'proj_artifacts' },
        ];
        fixture.state.artifacts = catalog;
        const detail = { catalogCount: catalog.length, catalogTitles: catalog.map((a) => a.title) };
        detail.evidenceTier = 'headless-fixture';
        detail.capability = 'artifact_catalog_and_open_artifact';

        // Open the session drawer first: the Library entry lives inside the Muse sidebar.
        const drawerOpen = `(() => {
          const opener = document.querySelector('button[title="打开会话列表 (Ctrl+B)"]');
          if (opener) {
            opener.click();
            return true;
          }
          return Boolean(document.querySelector('[data-testid="sidebar-nav-files"]'));
        })()`;
        assert.equal(await evalJs(drawerOpen), true, 'Session drawer opener must exist');
        const libraryNav = `(() => {
          const match = document.querySelector('[data-testid="sidebar-nav-files"]') ||
            [...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('资料空间'));
          if (match) match.click();
          return Boolean(match);
        })()`;
        assert.equal(await evalJs(libraryNav), true, 'Library sidebar entry must exist');
        await waitUntil(
          evalJs,
          `Boolean([...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('新建 Space')))`,
          8000,
          'Library new Space action available',
        );
        const createClicked = await evalJs(`(() => {
          const match = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('新建 Space'));
          if (!match) return false;
          match.click();
          return true;
        })()`);
        assert.equal(createClicked, true, 'New Space action must be clickable');
        await waitUntil(
          evalJs,
          `window.__DCC_CONTRACT__?.snapshot?.()?.activeRightTabKind === 'artifact' && window.__DCC_CONTRACT__?.snapshot?.()?.rightPaneCollapsed === false`,
          8000,
          'artifact tab visible in __DCC_CONTRACT__ state',
        );
        await waitUntil(
          evalJs,
          `document.body.innerText.includes('Render Review') && document.body.innerText.includes('Rig Notes')`,
          10000,
          'artifact catalog rows rendered from live API readback',
        );
        const snap = await evalJs('window.__DCC_CONTRACT__.snapshot()');
        assert.equal(snap.activeRightTabKind, 'artifact');
        assert.equal(snap.rightPaneCollapsed, false);
        detail.activeRightTabKind = snap.activeRightTabKind;
        detail.observableReadback = {
          activeRightTabKind: snap.activeRightTabKind,
          rightPaneCollapsed: snap.rightPaneCollapsed,
          renderedCatalogTitles: catalog.map((a) => a.title),
        };

        const waitForArtifactReceipt = async (actionId, timeoutMs = 6000) => {
          const start = Date.now();
          while (Date.now() - start < timeoutMs) {
            const found = fixture.state.surfaceActionResults.find((item) => item.actionId === actionId);
            if (found) return found;
            await new Promise((r) => setTimeout(r, 60));
          }
          throw new Error(`Timed out waiting for Surface Bridge receipt for ${actionId}`);
        };
        const artReq = fixture.dispatchSurfaceAction('open_artifact', { artifactId: 'artifact_render_review', title: 'Render Review' });
        const artReceipt = await waitForArtifactReceipt(artReq.id);
        assert.equal(artReceipt.ok, true, `open_artifact failed: ${JSON.stringify(artReceipt)}`);
        assert.equal(artReceipt.result?.artifactId, 'artifact_render_review');
        assert.equal(artReceipt.result?.rightPaneCollapsed, false);
        detail.openReceipt = { tabId: artReceipt.result?.tabId, artifactId: artReceipt.result?.artifactId };

        // Restore the baseline layout before visual screenshot capture, and on every failure path.
        const resetBaselineLayout = async () => {
          fixture.state.artifacts = [];
          // Close the artifact tab before collapsing the pane: the tab strip is only mounted while expanded.
          await evalJs(`(() => {
            const closeBtn = [...document.querySelectorAll('button[title="关闭标签页"]')].find((b) =>
              /关闭 Render Review|关闭 Artifacts/i.test(b.getAttribute('aria-label') || '')
            );
            if (closeBtn) closeBtn.click();
          })()`);
          await waitUntil(
            evalJs,
            `window.__DCC_CONTRACT__?.snapshot?.()?.activeRightTabKind !== 'artifact'`,
            5000,
            'artifact tab closed after scenario',
          );
          const collapsed = await evalJs(`(() => {
            const collapseBtn = [...document.querySelectorAll('button')].find((b) => {
              if (b.getAttribute('data-testid') === 'right-pane-expand-wide') return false;
              const label = [b.getAttribute('aria-label'), b.getAttribute('title')].filter(Boolean).join(' ');
              return /收起右侧分栏|收起右侧面板|收起右侧|Collapse right pane|右パネルを閉じる/i.test(label);
            });
            if (!collapseBtn) return false;
            collapseBtn.click();
            return true;
          })()`);
          if (collapsed) {
            await waitUntil(
              evalJs,
              `window.__DCC_CONTRACT__?.snapshot?.()?.rightPaneCollapsed === true`,
              5000,
              'right pane collapsed after artifact scenario',
            );
          }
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
        };
        try {
          if (opts.visualCheck || opts.updateBaselines) await resetBaselineLayout();
        } finally {
          if (!(opts.visualCheck || opts.updateBaselines)) {
            fixture.state.artifacts = [];
          }
        }
        return detail;
      });
    }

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
    const isRealWindowMode = report.mode === 'real-window-cdp';
    report.summary = summarizeScenarioReport(report.scenarios, {
      requireExecuted,
      requireRealWindowTransport: isRealWindowMode,
      mode: report.mode,
    });
    report.qualificationStatus = report.summary.qualificationStatus;
    report.releaseQualified = report.summary.releaseQualified;
    report.executedPassed = report.summary.executedPassed;
    report.passed = isRealWindowMode
      ? report.summary.releaseQualified
      : report.summary.executedPassed && (!requireExecuted || report.summary.requiredSkipped === 0);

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
