import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient as client, type CueMeshPromptEvent, type CueMeshRunRecord } from '../api/cuemeshClient';
import { RunReviewRequired } from '../api/runReview';
import { publishedCatalog } from './modelCatalog.fixture';
import { policyOnlyFetch } from './sessionPolicy.fixture';
import { useWorkbenchStore as store } from './useWorkbenchStore';

vi.mock('../api/workbenchCommands', async load => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  discoverLiveDccs: vi.fn(async () => []),
  emitBuddyEvent: vi.fn(async () => true),
}));

const get = store.getState;
const initial = get();
let sessionId = 'codex-stop-session';
let firstRunId = 'run-codex-1';
let secondRunId = 'run-codex-2';
let caseIndex = 0;

function makeEvent(
  seq: number,
  runId: string,
  event_type: string,
  data: CueMeshPromptEvent['data'] & Record<string, unknown>,
): CueMeshPromptEvent {
  return {
    id: `evt-${runId}-${seq}`,
    seq,
    session_id: sessionId,
    event_type,
    data: { attempt: 1, run_id: runId, ...data },
  };
}

async function startWatchedRun(
  runId: string,
  text: string,
  startSpy: ReturnType<typeof vi.spyOn>,
) {
  let finish!: (receipt: CueMeshRunRecord) => void;
  const result = new Promise<CueMeshRunRecord>(resolve => { finish = resolve; });
  startSpy.mockResolvedValueOnce({ id: runId, session_id: sessionId, status: 'running' });
  const watch = vi.spyOn(client, 'watchSessionRun').mockReturnValueOnce(result);
  const sending = get().sendPrompt(text);
  await vi.advanceTimersByTimeAsync(0);
  const callArgs = watch.mock.calls[watch.mock.calls.length - 1]?.[0];
  expect(callArgs).toBeDefined();
  return {
    ...callArgs!,
    async settle(status: string, extra?: Partial<CueMeshRunRecord>) {
      finish({ id: runId, session_id: sessionId, status, ...extra });
      await sending;
    },
  };
}

beforeEach(() => {
  caseIndex += 1;
  sessionId = `codex-stop-session-${caseIndex}`;
  firstRunId = `run-codex-${caseIndex}-1`;
  secondRunId = `run-codex-${caseIndex}-2`;
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-29T18:00:00Z'));
  vi.stubGlobal('fetch', vi.fn(policyOnlyFetch));
  vi.spyOn(client, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(client, 'cancelRun').mockResolvedValue(undefined);
  vi.spyOn(client, 'getSessionEvents').mockImplementation(async (_, cursor) => ({ next_after: cursor, events: [] }));
  store.setState({
    activeThreadId: sessionId,
    activeAgentId: 'lead',
    leadAgentId: 'lead',
    threads: [{
      id: sessionId,
      cuemeshSessionId: sessionId,
      title: 'Codex stop regression',
      agentId: 'lead',
      turns: [],
      running: false,
      eventCursor: 0,
      updatedAt: '',
    }],
    modelCatalog: publishedCatalog(),
    instances: [],
    autoFollowDccViewport: false,
    pendingApprovalsBySession: {},
    refreshActiveLanes: vi.fn(),
    refreshLiveDccsAndFiles: vi.fn(),
    refreshSceneOutliner: vi.fn(),
    refreshRuntimeConfig: vi.fn(),
    refreshTraceLogs: vi.fn(),
    showToast: vi.fn(),
  });
});

afterEach(() => {
  store.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('confirmed Codex stop recovery (#372)', () => {
  it('clears a pending DCC approval on cancel, ignores stale approval replay, and sends a new message exactly once', async () => {
    const startSpy = vi.spyOn(client, 'startSessionRun');
    const first = await startWatchedRun(firstRunId, 'Run a DCC action', startSpy);

    const approval = {
      approval_id: 'approval-dcc-1',
      call_id: 'dcc-call-1',
      title: 'Apply modifier',
      options: [{ id: 'approve', label: 'Approve' }, { id: 'deny', label: 'Deny' }],
      expires_at: '2026-12-29T18:05:00Z',
    };
    first.onEvents([
      makeEvent(1, firstRunId, 'prompt.tool.started', {
        tool_id: 'dcc-call-1',
        tool_name: 'apply_modifier',
        tool_transport: 'mcp',
        status: 'running',
        title: 'Apply modifier',
      }),
      makeEvent(2, firstRunId, 'prompt.approval.requested', approval),
    ], 2);

    expect(get().pendingApprovalsBySession[sessionId]).toMatchObject([
      { approval_id: 'approval-dcc-1', run_id: firstRunId },
    ]);

    await get().cancelActiveRun();
    expect(client.cancelRun).toHaveBeenCalledExactlyOnceWith(firstRunId);
    expect(get().pendingApprovalsBySession[sessionId] ?? []).toEqual([]);

    // Replaying the old approval after cancellation must not revive it.
    first.onEvents([makeEvent(3, firstRunId, 'prompt.approval.requested', approval)], 3);
    expect(get().pendingApprovalsBySession[sessionId] ?? []).toEqual([]);

    await first.settle('cancelled');

    const threadAfterCancel = get().threads[0];
    expect(threadAfterCancel.running).toBe(false);
    expect(threadAfterCancel.runReview).toBeUndefined();
    expect(threadAfterCancel.turns[0]).toMatchObject({
      runId: firstRunId,
      streaming: false,
      interrupted: true,
    });
    expect(threadAfterCancel.turns[0].errorText).toBeUndefined();
    expect(get().pendingApprovalsBySession[sessionId] ?? []).toEqual([]);

    // New explicit send proceeds cleanly and sends exactly once.
    const second = await startWatchedRun(secondRunId, 'Try a safer check instead', startSpy);
    expect(startSpy).toHaveBeenCalledTimes(2);
    await second.settle('completed', { output: 'Checked safely.' });

    const finalThread = get().threads[0];
    expect(finalThread.turns).toHaveLength(2);
    expect(finalThread.turns[0]).toMatchObject({ runId: firstRunId, interrupted: true });
    expect(finalThread.turns[1]).toMatchObject({
      runId: secondRunId,
      streaming: false,
      replyMarkdown: 'Checked safely.',
    });
    expect(finalThread.turns[1].errorText).toBeUndefined();
    expect(get().pendingApprovalsBySession[sessionId] ?? []).toEqual([]);
  });

  it('preserves streamed text on confirmed stop and allows one new explicit send', async () => {
    const startSpy = vi.spyOn(client, 'startSessionRun');
    const first = await startWatchedRun(firstRunId, 'Explain the scene', startSpy);

    first.onEvents([
      makeEvent(1, firstRunId, 'prompt.started', {}),
      makeEvent(2, firstRunId, 'prompt.delta', { delta: 'Partial answer' }),
    ], 2);

    await get().cancelActiveRun();
    expect(client.cancelRun).toHaveBeenCalledExactlyOnceWith(firstRunId);
    await first.settle('cancelled');

    expect(get().threads[0].runReview).toBeUndefined();
    expect(get().threads[0].turns[0]).toMatchObject({
      runId: firstRunId,
      streaming: false,
      interrupted: true,
      replyMarkdown: 'Partial answer',
    });
    expect(get().threads[0].turns[0].errorText).toBeUndefined();

    const second = await startWatchedRun(secondRunId, 'Give a brief summary', startSpy);
    expect(startSpy).toHaveBeenCalledTimes(2);
    await second.settle('completed', { output: 'Brief summary.' });

    expect(get().threads[0].turns).toHaveLength(2);
    expect(get().threads[0].turns[1]).toMatchObject({
      runId: secondRunId,
      replyMarkdown: 'Brief summary.',
      streaming: false,
    });
  });

  it('keeps the review gate active when an unconfirmed stop returns RunReviewRequired', async () => {
    const startSpy = vi.spyOn(client, 'startSessionRun');
    const first = await startWatchedRun(firstRunId, 'Start work', startSpy);
    await first.settle('cancelled');

    store.setState({
      composerText: 'Follow up draft',
      draftsByThreadId: { [sessionId]: 'Follow up draft' },
    });
    startSpy.mockRejectedValueOnce(new RunReviewRequired());
    await get().sendPrompt();

    expect(startSpy).toHaveBeenCalledTimes(2);
    expect(get().threads[0].runReview).toMatchObject({ sessionId, agentId: 'lead' });
    expect(get().composerText).toBe('Follow up draft');
  });
});
