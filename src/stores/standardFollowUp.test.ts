import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunInputUnsupportedError } from '../api/cuemeshClient';
import { policyOnlyFetch } from './sessionPolicy.fixture';
import { publishedCatalog } from './modelCatalog.fixture';
import type { ChatTurn, WorkbenchThread } from '../types/workbench';
import { useWorkbenchStore as store } from './useWorkbenchStore';

vi.mock('../api/workbenchCommands', async load => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  discoverLiveDccs: vi.fn(async () => []), emitBuddyEvent: vi.fn(async () => true),
}));

const initial = store.getState();
const run = { id: 'run-341', session_id: 'standard-341', status: 'running' };
const owner = { sessionId: run.session_id, agentId: 'voxy-lead', connection: 7 };
const inputTurn = (): ChatTurn => ({
  id: 'turn-341', runId: run.id, agentId: owner.agentId, inputOwner: owner,
  userText: 'Current task', streaming: true, replyMarkdown: '', replySource: { attempt: 2 },
  fileRefs: [], imageRefs: [], dccRefs: [], skillChips: [], steeredNotes: [],
  thoughtText: '', thoughtDurationSec: '', steps: [{ id: 'tool', text: 'Tool', status: 'running' }],
  timestamp: '',
});
const thread = (): WorkbenchThread => ({
  id: 'thread-341', cuemeshSessionId: owner.sessionId, agentId: owner.agentId,
  title: 'Standard synthetic session', running: true, activeRunId: run.id,
  eventCursor: 12, updatedAt: '', turns: [inputTurn()],
});

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(policyOnlyFetch));
  vi.spyOn(store.getState(), 'showToast').mockImplementation(() => {});
  vi.spyOn(store.getState(), 'refreshActiveLanes').mockImplementation(async () => {});
  store.setState({
    activeThreadId: thread().id, activeAgentId: owner.agentId, leadAgentId: owner.agentId,
    threads: [thread()], composerText: 'Follow up', composerVoiceMeta: null,
    draftsByThreadId: { [thread().id]: 'Follow up' }, draftGeneration: 4,
    queuedPrompts: [], cuemeshRuntimes: [], modelCatalog: publishedCatalog('qa'),
    instances: [], pendingDccRefs: [], pendingDccBindings: {}, activeBoundDccId: null,
    cuemeshOnline: true, liveRosterRevision: 7, bootstrapPhase: 'ready',
  });
});
afterEach(() => {
  store.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('standard follow-up delivery #341', () => {
  it('submits one run input with the exact run identity and leaves the current run alive', async () => {
    const submit = vi.spyOn((await import('../api/cuemeshClient')).cuemeshClient, 'submitRunInput')
      .mockResolvedValue({ run_id: run.id, input_id: 'input-341', outcome: 'steered' });
    const cancel = vi.spyOn((await import('../api/cuemeshClient')).cuemeshClient, 'cancelRun')
      .mockResolvedValue(undefined);

    await store.getState().steerActiveTurn('follow up', 'steer');

    expect(submit).toHaveBeenCalledExactlyOnceWith(run.id, 'follow up', expect.any(String));
    expect(cancel).not.toHaveBeenCalled();
    expect(store.getState().threads[0]).toMatchObject({
      running: true, activeRunId: run.id,
      turns: [{ steeredNotes: ['follow up'] }],
    });
    expect(store.getState().queuedPrompts).toEqual([]);
  });

  it('falls back to one visible thread-scoped queue item when the server lacks run inputs', async () => {
    const client = (await import('../api/cuemeshClient')).cuemeshClient;
    vi.spyOn(client, 'submitRunInput').mockRejectedValue(new RunInputUnsupportedError());
    const cancel = vi.spyOn(client, 'cancelRun').mockResolvedValue(undefined);

    await store.getState().steerActiveTurn('queued follow up', 'steer');

    expect(cancel).not.toHaveBeenCalled();
    expect(store.getState().queuedPrompts).toMatchObject([{
      threadId: thread().id, text: 'queued follow up',
      sourceRunId: run.id, sourceAttempt: 2, deliveryState: 'queued',
    }]);
    expect(store.getState().composerText).toBe('Follow up');
  });

  it('keeps an ambiguous input receipt attached to the original run for review and never retries', async () => {
    const client = (await import('../api/cuemeshClient')).cuemeshClient;
    vi.spyOn(client, 'submitRunInput').mockRejectedValue(new Error('transport lost after POST'));
    const start = vi.spyOn(client, 'startSessionRun').mockResolvedValue({ ...run, status: 'queued' });

    await store.getState().steerActiveTurn('uncertain follow up', 'steer');

    expect(start).not.toHaveBeenCalled();
    expect(store.getState().threads[0].runReview).toMatchObject({
      sessionId: owner.sessionId, agentId: owner.agentId,
    });
    expect(store.getState().composerText).toBe('Follow up');
    expect(store.getState().queuedPrompts).toEqual([]);
  });

  it('requires one verified unresolved run before enabling retry', async () => {
    const client = (await import('../api/cuemeshClient')).cuemeshClient;
    vi.spyOn(client, 'getRun').mockResolvedValue({ ...run, status: 'failed' });
    const currentOwner = { ...owner, connection: client.getConnectionRevision() };
    const confirm = vi.spyOn(client, 'confirmRunReview').mockResolvedValue([]);
    vi.spyOn(client, 'getUnresolvedRuns').mockResolvedValue([run.id]);
    const send = vi.spyOn(store.getState(), 'sendPrompt').mockResolvedValue(undefined);
    store.setState({
      threads: [{ ...thread(), running: false, activeRunId: undefined, runReview: currentOwner,
        turns: [{ ...inputTurn(), inputOwner: currentOwner, streaming: false, errorText: 'needs_reconciliation' }] }],
    });

    await store.getState().reviewRun('turn-341');

    expect(confirm).toHaveBeenCalledExactlyOnceWith(owner.sessionId, owner.agentId, run.id, expect.any(Function));
    expect(store.getState().threads[0].runReview).toBeUndefined();
    expect(store.getState().threads[0].turns[0].errorText).toBe('needs_reconciliation');
    expect(store.getState().threads[0].turns[0].runReviewResolved).toBe(true);

    vi.spyOn(client, 'getUnresolvedRuns').mockResolvedValue([]);
    vi.spyOn(client, 'getRun').mockResolvedValue({ id: run.id, session_id: owner.sessionId, status: 'failed' });
    await store.getState().retryFailedTurn('turn-341');
    expect(send).toHaveBeenCalledOnce();
    expect(store.getState().threads[0].turns[0].errorText).toBeUndefined();
    expect(store.getState().threads[0].turns[0].runReviewResolved).toBeUndefined();
  });

  it('keeps runReview active when confirmRunReview returns remaining unresolved runs', async () => {
    const client = (await import('../api/cuemeshClient')).cuemeshClient;
    const currentOwner = { ...owner, connection: client.getConnectionRevision() };
    const confirm = vi.spyOn(client, 'confirmRunReview').mockResolvedValue(['run-remaining']);
    vi.spyOn(client, 'getUnresolvedRuns').mockResolvedValue([run.id]);
    const send = vi.spyOn(store.getState(), 'sendPrompt').mockResolvedValue(undefined);
    store.setState({
      threads: [{ ...thread(), running: false, activeRunId: undefined, runReview: currentOwner,
        turns: [{ ...inputTurn(), inputOwner: currentOwner, streaming: false, errorText: 'needs_reconciliation' }] }],
    });

    await store.getState().reviewRun('turn-341');

    expect(confirm).toHaveBeenCalledExactlyOnceWith(owner.sessionId, owner.agentId, run.id, expect.any(Function));
    expect(store.getState().threads[0].runReview).toMatchObject({
      sessionId: owner.sessionId, agentId: owner.agentId,
    });
    expect(store.getState().threads[0].turns[0].errorText).toBe('needs_reconciliation');
    expect(store.getState().threads[0].turns[0].runReviewResolved).toBeUndefined();

    await store.getState().retryFailedTurn('turn-341');
    expect(send).not.toHaveBeenCalled();
  });

  it('marks the failed turn reviewed for retry when no unresolved runs remain', async () => {
    const client = (await import('../api/cuemeshClient')).cuemeshClient;
    vi.spyOn(client, 'getRun').mockResolvedValue({ ...run, status: 'failed' });
    const currentOwner = { ...owner, connection: client.getConnectionRevision() };
    const confirm = vi.spyOn(client, 'confirmRunReview').mockResolvedValue([]);
    vi.spyOn(client, 'getUnresolvedRuns').mockResolvedValue([]);
    store.setState({
      threads: [{ ...thread(), running: false, activeRunId: undefined, runReview: currentOwner,
        turns: [{ ...inputTurn(), inputOwner: currentOwner, streaming: false, errorText: 'needs_reconciliation', failedAtMs: 1234 }] }],
    });

    await store.getState().reviewRun('turn-341');

    expect(confirm).not.toHaveBeenCalled();
    expect(store.getState().threads[0].runReview).toBeUndefined();
    expect(store.getState().threads[0].turns[0].errorText).toBe('needs_reconciliation');
    expect(store.getState().threads[0].turns[0].failedAtMs).toBe(1234);
    expect(store.getState().threads[0].turns[0].runReviewResolved).toBe(true);
  });

  it.each([
    [
      'first',
      [
        { id: 'step_cuemesh_run_1', status: 'failed' as const, text: 'CueMesh Run · codex (run_1)' },
        { id: 'tool-1', status: 'failed' as const, text: 'HTTP 504 timeout' },
        { id: 'tool-2', status: 'failed' as const, text: 'HTTP 409 unconfirmed prompt outcome' },
      ],
    ],
    [
      'last',
      [
        { id: 'step_cuemesh_run_1', status: 'failed' as const, text: 'CueMesh Run · codex (run_1)' },
        { id: 'tool-1', status: 'failed' as const, text: 'HTTP 409 unconfirmed prompt outcome' },
        { id: 'tool-2', status: 'failed' as const, text: 'HTTP 504 timeout' },
      ],
    ],
  ])('blocks retry regardless of unconfirmed step order (%s) and lets reviewRun succeed on step-only evidence', async (_order, steps) => {
    const client = (await import('../api/cuemeshClient')).cuemeshClient;
    vi.spyOn(client, 'getRun').mockResolvedValue({ ...run, status: 'failed' });
    const currentOwner = { ...owner, connection: client.getConnectionRevision() };
    const unresolved = vi.spyOn(client, 'getUnresolvedRuns').mockResolvedValue([]);
    const send = vi.spyOn(store.getState(), 'sendPrompt').mockResolvedValue(undefined);
    store.setState({
      threads: [{ ...thread(), running: false, activeRunId: undefined,
        turns: [{ ...inputTurn(), inputOwner: currentOwner, streaming: false, runStatus: 'failed', steps }] }],
    });

    await store.getState().retryFailedTurn('turn-341');
    expect(send).not.toHaveBeenCalled();
    expect(unresolved).toHaveBeenCalledTimes(1);

    await store.getState().reviewRun('turn-341');
    expect(unresolved).toHaveBeenCalledTimes(2);
    expect(store.getState().threads[0].turns[0].runReviewResolved).toBe(true);
  });

  it.each([
    ['needs_reconciliation', []],
    ['timeout', [{ id: 'uncertain', status: 'failed' as const, text: 'HTTP 409 unconfirmed prompt outcome' }]],
    [undefined, [{ id: 'uncertain', status: 'failed' as const, text: 'HTTP 409 unconfirmed prompt outcome' }]],
  ] as const)('preserves uncertain admission without a run receipt (%s)', async (errorText, steps) => {
    const client = (await import('../api/cuemeshClient')).cuemeshClient;
    const currentOwner = { ...owner, connection: client.getConnectionRevision() };
    vi.spyOn(client, 'getUnresolvedRuns').mockResolvedValue([]);
    const getRun = vi.spyOn(client, 'getRun').mockResolvedValue({ ...run, status: 'failed' });
    const send = vi.spyOn(store.getState(), 'sendPrompt').mockResolvedValue(undefined);
    store.setState({
      threads: [{ ...thread(), running: false, activeRunId: undefined,
        turns: [{ ...inputTurn(), runId: undefined, inputOwner: currentOwner, streaming: false,
          runStatus: 'failed', errorText, steps: [...steps] }] }],
    });
    await store.getState().retryFailedTurn('turn-341');
    await store.getState().reviewRun('turn-341');
    await store.getState().retryFailedTurn('turn-341');
    expect(send).not.toHaveBeenCalled();
    expect(getRun).not.toHaveBeenCalled();
    expect(store.getState().threads[0].turns[0]).toMatchObject({
      errorText, runStatus: 'failed', steps,
    });
    expect(store.getState().threads[0].turns[0].runReviewResolved).toBeUndefined();
  });

  it('requires review before retry even with a known terminal failed run', async () => {
    const client = (await import('../api/cuemeshClient')).cuemeshClient;
    const currentOwner = { ...owner, connection: client.getConnectionRevision() };
    vi.spyOn(client, 'getUnresolvedRuns').mockResolvedValue([]);
    vi.spyOn(client, 'getRun').mockResolvedValue({ ...run, status: 'failed' });
    const send = vi.spyOn(store.getState(), 'sendPrompt').mockResolvedValue(undefined);
    store.setState({
      threads: [{ ...thread(), running: false, activeRunId: undefined,
        turns: [{ ...inputTurn(), inputOwner: currentOwner, streaming: false,
          errorText: 'needs_reconciliation', runStatus: 'failed' }] }],
    });
    await store.getState().retryFailedTurn('turn-341');
    expect(send).not.toHaveBeenCalled();
    await store.getState().reviewRun('turn-341');
    expect(store.getState().threads[0].turns[0].runReviewResolved).toBe(true);
    await store.getState().retryFailedTurn('turn-341');
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([
    { ...run, status: 'running' },
    { ...run, id: 'other-run', status: 'failed' },
    { ...run, session_id: 'other-session', status: 'failed' },
  ])('does not resolve an empty review without the matching terminal receipt (%j)', async (receipt) => {
    const client = (await import('../api/cuemeshClient')).cuemeshClient;
    const currentOwner = { ...owner, connection: client.getConnectionRevision() };
    vi.spyOn(client, 'getUnresolvedRuns').mockResolvedValue([]);
    vi.spyOn(client, 'getRun').mockResolvedValue(receipt);
    const send = vi.spyOn(store.getState(), 'sendPrompt').mockResolvedValue(undefined);
    store.setState({
      threads: [{ ...thread(), running: false, activeRunId: undefined,
        turns: [{ ...inputTurn(), inputOwner: currentOwner, streaming: false,
          errorText: 'needs_reconciliation', runStatus: 'failed' }] }],
    });
    await store.getState().reviewRun('turn-341');
    expect(store.getState().threads[0].turns[0].runReviewResolved).toBeUndefined();
    await store.getState().retryFailedTurn('turn-341');
    expect(send).not.toHaveBeenCalled();
    expect(store.getState().threads[0].turns[0].errorText).toBe('needs_reconciliation');
  });

  it('allows retry of a step-only terminal timeout and rejects a completed or streaming turn', async () => {
    const client = (await import('../api/cuemeshClient')).cuemeshClient;
    const currentOwner = { ...owner, connection: client.getConnectionRevision() };
    vi.spyOn(client, 'getUnresolvedRuns').mockResolvedValue([]);
    const getRun = vi.spyOn(client, 'getRun').mockResolvedValue({
      id: run.id, session_id: owner.sessionId, status: 'failed',
    });
    const send = vi.spyOn(store.getState(), 'sendPrompt').mockResolvedValue(undefined);
    const steps = [
      { id: 'step_cuemesh_run_1', status: 'failed' as const, text: 'CueMesh Run · codex (run_1)' },
      { id: 'tool-1', status: 'failed' as const, text: 'HTTP 504 timeout' },
    ];
    for (const [runStatus, streaming, allowed] of [
      ['completed', false, false],
      ['failed', true, false],
      ['failed', false, true],
    ] as const) {
      store.setState({
        threads: [{ ...thread(), running: false, activeRunId: undefined,
          turns: [{ ...inputTurn(), inputOwner: currentOwner, streaming, runStatus, steps }] }],
      });
      await store.getState().retryFailedTurn('turn-341');
      expect(send).toHaveBeenCalledTimes(allowed ? 1 : 0);
    }
    expect(getRun).toHaveBeenCalledOnce();
  });

  it('does not drain a queued follow-up after a failed predecessor', async () => {
    const client = (await import('../api/cuemeshClient')).cuemeshClient;
    vi.spyOn(client, 'startSessionRun').mockResolvedValue({ ...run, status: 'queued' });
    vi.spyOn(client, 'watchSessionRun').mockResolvedValue({
      ...run, status: 'failed', error: 'synthetic predecessor failure',
    });
    store.setState({
      threads: [{ ...thread(), running: false, activeRunId: undefined, turns: [] }],
      composerText: 'predecessor', draftsByThreadId: { [thread().id]: 'predecessor' },
      queuedPrompts: [{
        id: 'queued-341', threadId: thread().id, inputOwner: owner, text: 'later',
        createdAt: '', sourceRunId: run.id, deliveryState: 'queued',
      }],
    });

    await store.getState().sendPrompt();

    expect(store.getState().queuedPrompts).toHaveLength(1);
    expect(client.startSessionRun).toHaveBeenCalledOnce();
  });
});
