import { describe, expect, it } from 'vitest';
import en from '../locales/en-US.json';
import ja from '../locales/ja-JP.json';
import zh from '../locales/zh-CN.json';
import type { ChatTurn, WorkbenchThread } from '../types/workbench';
import {
  classifyTurnFailure,
  storedTurnFailure,
  createDraftThreadId,
  isDraftThreadId,
  isOrphanEmptySideThread,
  isRawSessionIdTitle,
  isStartFreshShortcut,
  resetStopGuard,
  shouldSuppressRepeatStop,
  updateThreadTurns,
} from './threadLifecycle';

describe('threadLifecycle', () => {
  it('retains the selected streaming run until it finishes, even if an earlier run is still active', () => {
    const turn = (runId: string): ChatTurn => ({
      id: `turn-${runId}`, runId, agentId: 'lead', streaming: true,
      userText: '', replyMarkdown: '', thoughtText: '', thoughtDurationSec: '', timestamp: '',
      fileRefs: [], imageRefs: [], dccRefs: [], skillChips: [], steps: [], steeredNotes: [],
    });
    const [first, second, selected] = ['first', 'second', 'selected'].map(turn);
    const thread: WorkbenchThread = {
      id: 'thread', cuemeshSessionId: 'session', agentId: 'lead', title: 'Scene review',
      eventCursor: 42, updatedAt: '', running: true, activeRunId: selected.runId,
      turns: [first, second, selected],
    };
    const completed = { ...second, streaming: false, replyMarkdown: 'Done' };
    const pending = updateThreadTurns(thread, [first, completed, selected]);
    expect(pending).toMatchObject({ running: true, activeRunId: 'selected', turns: [first, completed, selected] });

    const remaining = updateThreadTurns(pending, [first, completed, { ...selected, streaming: false }]);
    expect(remaining).toMatchObject({ running: true, activeRunId: 'first' });
    const finished = updateThreadTurns(remaining, remaining.turns.map((item) => ({ ...item, streaming: false })));
    expect(finished.running).toBe(false);
    expect(finished.activeRunId).toBeUndefined();
  });

  it('identifies draft blank chat ids cleanly', () => {
    const draft = createDraftThreadId('voxy-lead');
    expect(isDraftThreadId(draft)).toBe(true);
    expect(isDraftThreadId('ses_abcdef123456')).toBe(false);
    expect(isDraftThreadId('personal_voxy-lead')).toBe(false);
  });

  it('detects raw session IDs and filters orphan empty side threads from sidebar', () => {
    expect(isRawSessionIdTitle('ses_2b833bc7d34d40dea8927ae99febb199')).toBe(true);
    expect(isRawSessionIdTitle('personal_voxy-lead')).toBe(true);
    expect(isRawSessionIdTitle('Check Arnold lighting')).toBe(false);

    const orphan = {
      id: 'ses_2b833bc7d34d40dea8927ae99febb199',
      cuemeshSessionId: 'ses_2b833bc7d34d40dea8927ae99febb199',
      title: 'ses_2b833bc7d34d40dea8927ae99febb199',
      turns: [],
    };
    expect(isOrphanEmptySideThread(orphan, 'personal_voxy-lead')).toBe(true);
    // Keep visible when currently selected or pinned or voice or titled
    expect(isOrphanEmptySideThread(orphan, orphan.id)).toBe(false);
    expect(isOrphanEmptySideThread({ ...orphan, pinned: true }, 'personal_voxy-lead')).toBe(false);
    expect(isOrphanEmptySideThread({ ...orphan, hasVoice: true }, 'personal_voxy-lead')).toBe(
      false,
    );
    expect(
      isOrphanEmptySideThread({ ...orphan, title: 'Scene review' }, 'personal_voxy-lead'),
    ).toBe(false);
    // Legacy empty thread whose raw server title was `ses_...` before normalizing to "New chat" stays hidden.
    expect(
      isOrphanEmptySideThread(
        { ...orphan, title: 'New chat', rawTitleWasSessionId: true },
        'personal_voxy-lead',
      ),
    ).toBe(true);
  });

  it('classifies reconciliation, predecessor, quota, auth, model, and timeout failures cleanly', () => {
    expect(
      classifyTurnFailure(
        'needs_reconciliation: external prompt outcome unconfirmed; inspect before continuing',
      ).kind,
    ).toBe('reconciliation');
    expect(
      classifyTurnFailure(
        'CueMesh HTTP 409 (/api/v1/sessions/ses_1/runs): session has an unconfirmed prompt outcome; reconcile before submitting new work',
      ).kind,
    ).toBe('reconciliation');
    expect(
      classifyTurnFailure('blocked_by_uncertain_predecessor: not dispatched').kind,
    ).toBe('predecessor_blocked');
    expect(classifyTurnFailure('You hit your usage limit (HTTP 429)').kind).toBe('rate_limit');
    expect(classifyTurnFailure('HTTP 401 Unauthorized: missing bearer token').kind).toBe('auth');
    // Session ID digits containing 429/401 must never trigger false rate_limit/auth classification on HTTP 500.
    expect(
      classifyTurnFailure('CueMesh HTTP 500 (/api/v1/sessions/ses_42900401/runs): upstream panic')
        .kind,
    ).toBe('generic');
    expect(classifyTurnFailure('Codex turn did not complete').kind).toBe('model_rejected');
    expect(classifyTurnFailure('Codex turn produced no output for 120s').kind).toBe('timeout');
    const dccFailure = classifyTurnFailure('window_already_held_on_connection: queue_unavailable');
    expect(dccFailure.kind).toBe('dcc_cua');
    expect(dccFailure.canRetry).toBe(true);
    expect(dccFailure.suggestFreshStart).toBe(false);
  });

  it.each([
    'Failed to authenticate: OAuth session expired and could not be refreshed',
    'prompt.provider_failed: OAuth session expired and could not be refreshed',
    'FAILED TO AUTHENTICATE',
    'Authentication required',
    'Authentication failed',
    'Please sign in to continue',
    'OAuth token has expired',
    'Access token expired',
    'Refresh token has expired',
    'Failed to refresh OAuth session',
    'OAuth token refresh failed',
    'HTTP 401 Unauthorized: missing bearer token',
    'auth_failed',
  ])('classifies provider authentication errors without echoing diagnostics: %s', message => {
    const failure = classifyTurnFailure(message + ' [private fixture detail]');
    expect(failure).toMatchObject({
      kind: 'auth', titleKey: 'chat.failure.authTitle', hintKey: 'chat.failure.authHint',
      rawDetail: '', canRetry: true, suggestFreshStart: false,
    });
    expect(JSON.stringify(failure)).not.toContain('private fixture detail');
    expect(failure.defaultTitle).toBe(en.chat.failure.authTitle);
    expect(failure.defaultHint).toBe(en.chat.failure.authHint);
  });

  it('keeps reconciliation ahead of login guidance without disclosing the provider response', () => {
    const error = 'needs_reconciliation: Failed to authenticate: OAuth session expired and could not be refreshed';
    expect(classifyTurnFailure(error)).toMatchObject({ kind: 'reconciliation', rawDetail: '' });
  });

  it('keeps the sign-in guidance conditional and specific to the selected Desktop engine', () => {
    for (const [catalog, login, config, conditional] of [
      [en, /sign.in/i, /configuration|settings/i, /may|if needed/i],
      [zh, /登录/, /配置/, /可能|必要时/],
      [ja, /ログイン/, /設定/, /可能性|必要に応じて/],
    ] as const) {
      const { authTitle, authHint } = catalog.chat.failure;
      expect(authHint).toContain('Desktop');
      expect(authHint).toMatch(login);
      expect(authHint).toMatch(config);
      expect(authHint).toMatch(conditional);
      expect(authTitle + authHint).not.toMatch(/Codex|Claude|OAuth|Bearer/i);
    }
  });

  it.each([
    ['Conversation session expired', 'generic'],
    ['Invalid design input', 'generic'],
    ['Failed to refresh engine settings', 'generic'],
    ['OAuth provider configuration differs', 'generic'],
    ['OAuth provider rate limit exceeded', 'rate_limit'],
    ['The selected model is not supported', 'model_rejected'],
  ])('does not infer an authentication failure from %s', (message, kind) => {
    expect(classifyTurnFailure(message).kind).toBe(kind);
  });

  it.each([
    'CueMesh HTTP 422: selected model not supported',
    'Invalid run input: attachment upload timed out',
  ])('requires correcting rejected input before retrying %s', (detail) => {
    expect(classifyTurnFailure(`  ${detail}  `)).toMatchObject({
      kind: 'input_rejected',
      hintKey: 'chat.failure.inputRejectedHint',
      rawDetail: detail,
      canRetry: false,
      suggestFreshStart: false,
    });
  });

  it.each([
    ['HTTP 400 invalid_request_error', 'HTTP 400 (invalid_request_error)'],
    ['unexpected status 400', 'HTTP 400'],
    ['CueMesh HTTP 422 (options.model)', 'CueMesh HTTP 422 (options.model)'],
    ['Invalid run input (options.effort)', 'Invalid run input (options.effort)'],
    ['CueMesh HTTP 422 (options.private_field)', 'CueMesh HTTP 422'],
    ['model_not_found', 'model_not_found'],
    ['window_already_held', 'window_already_held'],
    ['quota exhausted', ''],
    ['blocked_by_uncertain_predecessor', 'blocked_by_uncertain_predecessor'],
    ['needs_reconciliation', 'needs_reconciliation'],
    ['timeout', ''],
    ['context_length_exceeded', 'context_length_exceeded'],
    ['rate_limit_exceeded', 'rate_limit_exceeded'],
    ['other', ''],
  ])('projects known diagnostics from %s without retaining the rest', (prefix, expected) => {
    const privateText = 'folder/synthetic.asset\ncommand --sample-argument';
    const error = prefix + ' ' + privateText;
    const original = classifyTurnFailure(error);
    const saved = storedTurnFailure(error);
    expect(original.rawDetail).toBe(expected);
    expect(classifyTurnFailure(saved).kind).toBe(original.kind);
    expect(storedTurnFailure(saved)).toBe(saved);
    expect(JSON.stringify([saved, original])).not.toMatch(/folder|synthetic|sample-argument|private_field/);
  });

  it.each([
    'Session policy revision changed before dispatch',
    'Session policy revision is stale',
    'Stale policy revision',
    'Coding runtime or originating policy changed before dispatch',
  ])('keeps permission guidance for %s through a history reload', cause => {
    const error = cause + ' (private-input) HTTP 409';
    const saved = storedTurnFailure(error);
    expect(saved).toBe('policy_changed');
    const failure = classifyTurnFailure(saved);
    expect(failure).toEqual(classifyTurnFailure(error));
    expect(failure).toMatchObject({
      kind: 'policy_changed', rawDetail: '', canRetry: true, suggestFreshStart: false,
      defaultTitle: en.chat.failure.policyChangedTitle, defaultHint: en.chat.failure.policyChangedHint,
    });
    expect(classifyTurnFailure('needs_reconciliation ' + error).kind).toBe('reconciliation');
  });

  it('requires a new target after the session loses its DCC process', () => {
    const message = 'The selected DCC process changed. Please choose it again.';
    const saved = storedTurnFailure(message);
    expect(saved).toBe('dcc_target_changed');
    expect(classifyTurnFailure(saved)).toMatchObject({
      hintKey: 'chat.dccTargetUnavailable', defaultHint: en.chat.dccTargetUnavailable,
      rawDetail: '', canRetry: false, suggestFreshStart: false,
    });
    expect(storedTurnFailure(message + ' private-input')).toBe('Failed');
  });

  it('does not report a missing model when the provider only confirmed an incomplete turn', () => {
    const incomplete = storedTurnFailure('The selected model did not complete the turn');
    expect(classifyTurnFailure(incomplete)).toMatchObject({ kind: 'model_rejected', rawDetail: '' });
    expect(storedTurnFailure('HTTP 400 model_not_found')).toBe('HTTP 400 (model_not_found)');
  });

  it('distinguishes a cancelled run from an approval wait or idle timeout', () => {
    const detail = 'Agent run timed out';
    const idle = { lastProgressAtMs: 1_000, idleTimeoutMs: 5_000, nowMs: 6_000 };
    const waiting = { ...idle, approvalRequestedAtMs: 2_000, approvalExpiresAtMs: 6_000 };
    expect(classifyTurnFailure(detail, idle)).toMatchObject({
      kind: 'timeout',
      titleKey: 'chat.failure.idleTimeoutTitle',
      hintKey: 'chat.failure.idleTimeoutHint',
    });
    expect(classifyTurnFailure(detail, waiting)).toMatchObject({
      kind: 'timeout',
      titleKey: 'chat.failure.approvalTimeoutTitle',
      hintKey: 'chat.failure.approvalTimeoutHint',
    });
    expect(classifyTurnFailure(detail, { ...waiting, cancelled: true })).toMatchObject({
      kind: 'cancelled',
      canRetry: true,
      suggestFreshStart: false,
    });
  });

  it('reports the actual timeout stage for uncertain ACP outcomes', () => {
    const reconciliation = 'needs_reconciliation: external prompt outcome unconfirmed; inspect before continuing';
    const idle = classifyTurnFailure(reconciliation, {
      lastProgressAtMs: 0,
      idleTimeoutMs: 300_000,
      nowMs: 300_000,
    });
    expect(idle.kind).toBe('timeout');
    expect(idle.titleKey).toBe('chat.failure.idleTimeoutTitle');
    expect(idle.suggestFreshStart).toBe(true);

    const approval = classifyTurnFailure(reconciliation, {
      lastProgressAtMs: 215_000,
      approvalRequestedAtMs: 215_000,
      approvalExpiresAtMs: 515_000,
      idleTimeoutMs: 300_000,
      nowMs: 300_000,
    });
    expect(approval.kind).toBe('timeout');
    expect(approval.titleKey).toBe('chat.failure.approvalTimeoutTitle');
    expect(approval.suggestFreshStart).toBe(true);

    const active = classifyTurnFailure(reconciliation, {
      lastProgressAtMs: 290_000,
      idleTimeoutMs: 300_000,
      nowMs: 300_004,
    });
    expect(active.kind).toBe('reconciliation');

    const cancelled = classifyTurnFailure(reconciliation, {
      lastProgressAtMs: 290_000,
      nowMs: 300_000,
      cancelled: true,
    });
    expect(cancelled.kind).toBe('cancelled');
    expect(cancelled.suggestFreshStart).toBe(false);
  });

  it('classifies epoch-based turn timestamps from the store with a real failure time', () => {
    const reconciliation = 'needs_reconciliation: external prompt outcome unconfirmed; inspect before continuing';
    const startedAtMs = Date.parse('2026-12-24T10:00:00.000Z');
    const approvalRequestedAtMs = startedAtMs + 215_000;
    const failedAtMs = startedAtMs + 300_000;

    expect(classifyTurnFailure(reconciliation, {
      startedAtMs,
      lastProgressAtMs: approvalRequestedAtMs,
      approvalRequestedAtMs,
      approvalExpiresAtMs: approvalRequestedAtMs + 300_000,
      nowMs: failedAtMs,
    }).titleKey).toBe('chat.failure.approvalTimeoutTitle');

    expect(classifyTurnFailure(reconciliation, {
      startedAtMs,
      lastProgressAtMs: startedAtMs + 10_000,
      nowMs: startedAtMs + 310_000,
    }).titleKey).toBe('chat.failure.idleTimeoutTitle');

    expect(classifyTurnFailure(reconciliation, {
      startedAtMs,
      lastProgressAtMs: startedAtMs + 299_000,
      nowMs: failedAtMs + 4_000,
    }).kind).toBe('reconciliation');
  });

  it('debounces rapid duplicate Stop clicks per thread without blocking separate threads', () => {
    resetStopGuard();
    expect(shouldSuppressRepeatStop('ses_1', 1000)).toBe(false);
    expect(shouldSuppressRepeatStop('ses_1', 1400)).toBe(true);
    expect(shouldSuppressRepeatStop('ses_2', 1400)).toBe(false);
    expect(shouldSuppressRepeatStop('ses_1', 2100)).toBe(false);
    expect(shouldSuppressRepeatStop('ses_1', 2101, 'next')).toBe(false);
    expect(shouldSuppressRepeatStop('ses_1', 2102, 'next')).toBe(true);
    resetStopGuard('ses_1');
    expect(shouldSuppressRepeatStop('ses_1', 2103, 'next')).toBe(false);
    expect(shouldSuppressRepeatStop('ses_2', 2103)).toBe(true);
  });

  it('matches Ctrl+Shift+K and Cmd+Shift+K for Start Fresh', () => {
    expect(
      isStartFreshShortcut({
        key: 'K',
        ctrlKey: true,
        metaKey: false,
        shiftKey: true,
        altKey: false,
      }),
    ).toBe(true);
    expect(
      isStartFreshShortcut({
        key: 'k',
        ctrlKey: false,
        metaKey: true,
        shiftKey: true,
        altKey: false,
      }),
    ).toBe(true);
    expect(
      isStartFreshShortcut({
        key: 'k',
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
      }),
    ).toBe(false);
  });

  it('redacts raw paths, filenames, commands, and custom markers from technical details', () => {
    const raw =
      'HTTP 400 invalid_request_error: failed running pwsh Get-SynthSecret on C:\\synthetic\\dir\\payload.txt --custom-marker=LEAK_TOKEN_991';
    const failure = classifyTurnFailure(raw);
    expect(failure.kind).toBe('generic');
    expect(failure.rawDetail).toBe('HTTP 400 (invalid_request_error)');
    expect(failure.canRetry).toBe(true);
    expect(failure.suggestFreshStart).toBe(true);
    for (const marker of ['C:\\synthetic', 'synthetic', 'dir', 'payload.txt', 'pwsh', 'Get-SynthSecret', '--custom-marker', 'LEAK_TOKEN_991']) {
      expect(JSON.stringify(failure)).not.toContain(marker);
    }

    const unknown = classifyTurnFailure(
      'Unexpected failure in D:\\private\\work\\script.ps1 invoking Remove-Item -Marker SECRET_42',
    );
    expect(unknown.kind).toBe('generic');
    expect(unknown.rawDetail).toBe('');
    expect(unknown.canRetry).toBe(true);
    expect(unknown.suggestFreshStart).toBe(true);

    const rejected = classifyTurnFailure(
      'CueMesh HTTP 422: C:\\synthetic\\dir\\payload.txt pwsh --custom-marker=LEAK_TOKEN_991',
    );
    expect(rejected.kind).toBe('input_rejected');
    expect(rejected.rawDetail).toBe('CueMesh HTTP 422');
    expect(JSON.stringify(rejected)).not.toContain('LEAK_TOKEN_991');
  });

  it.each(['CueMesh HTTP 422', 'Invalid run input'])('limits replayed %s fields to the run schema', prefix => {
    for (const field of ['private-file.txt', 'PRIVATE_MARKER_49', 'options.fake_code', 'options.model.foo']) {
      const failure = classifyTurnFailure(`${prefix} (${field}): selected model not supported`);
      expect(failure.rawDetail).toBe(prefix);
      expect(failure.canRetry).toBe(false);
    }
    for (const field of ['options.model', 'content', 'options.skill_ids', 'options.permission_mode']) {
      expect(classifyTurnFailure(`${prefix} (${field}): private-file.txt`).rawDetail).toBe(`${prefix} (${field})`);
    }
  });

  it('projects closed diagnostics for rate_limit, model_rejected, reconciliation, and dcc_cua failures', () => {
    expect(classifyTurnFailure('CueMesh HTTP 500 (/api/v1/sessions/ses_42900401/runs): upstream panic').rawDetail).toBe('HTTP 500');
    expect(classifyTurnFailure('window_already_held_on_connection: queue_unavailable /tmp/secret').rawDetail).toBe('window_already_held_on_connection, queue_unavailable');
    expect(classifyTurnFailure('needs_reconciliation: C:\\secret\\file.txt').rawDetail).toBe('needs_reconciliation');
    expect(classifyTurnFailure('You hit your usage limit (HTTP 429) rate_limit_exceeded token=abc').rawDetail).toBe('HTTP 429 (rate_limit_exceeded)');
  });

  it.each([
    ['workspace_root_denied: extra writable root', 'workspace_root_denied'],
    ['CueMesh HTTP 403 (workspace_root_denied): denied', 'workspace_root_denied'],
    ['native_rejected: workspace_root_denied /private/workspace', 'workspace_root_denied'],
    ['Codex broadened workspace-write sandbox with an extra writable root outside the session workspace', 'workspace_root_denied'],
    ['Codex broadened read-only sandbox with an extra writable root', 'workspace_root_denied'],
    ['Codex returned an extra writable root without a verified session workspace', 'workspace_root_denied'],
    ['Codex returned an unverifiable writable root on sandbox workspace-write', 'workspace_root_denied'],
  ])('preserves a redacted root-denial reason from %s', (raw, expected) => {
    const failure = classifyTurnFailure(raw);
    const saved = storedTurnFailure(raw);
    expect(saved).toBe(expected);
    expect(failure).toEqual({
      kind: 'workspace_root_denied',
      titleKey: 'chat.failure.workspaceRootDeniedTitle',
      defaultTitle: en.chat.failure.workspaceRootDeniedTitle,
      hintKey: 'chat.failure.workspaceRootDeniedHint',
      defaultHint: en.chat.failure.workspaceRootDeniedHint,
      rawDetail: '',
      canRetry: false,
      suggestFreshStart: false,
    });
    expect(classifyTurnFailure(saved)).toEqual(failure);
    expect(JSON.stringify([saved, failure])).not.toMatch(/private/);
  });

  it.each(['en-US', 'zh-CN', 'ja-JP'] as const)('explains root denial without retry guidance in %s', locale => {
    const catalog = locale === 'en-US' ? en : locale === 'zh-CN' ? zh : ja;
    const failure = classifyTurnFailure('workspace_root_denied');
    expect(catalog.chat.failure[failure.titleKey.split('.').pop()]).toBeTruthy();
    expect(catalog.chat.failure[failure.hintKey.split('.').pop()]).not.toBe(catalog.chat.failure.genericHint);
    expect(catalog.chat.failure[failure.hintKey.split('.').pop()]).not.toMatch(/retry|Retry|再試行|重试/);
  });

  it('never reduces a non-root failure to the root-denial classification', () => {
    expect(classifyTurnFailure('HTTP 403 forbidden').kind).toBe('generic');
    expect(storedTurnFailure('HTTP 403 forbidden')).toBe('permission_denied');
    expect(classifyTurnFailure('workspace_root_denied: policy_changed').kind).toBe('workspace_root_denied');
  });
});
