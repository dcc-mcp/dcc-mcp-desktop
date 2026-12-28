import { describe, expect, it } from 'vitest';
import type { ChatTurn, WorkbenchThread } from '../types/workbench';
import {
  classifyTurnFailure,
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
});
