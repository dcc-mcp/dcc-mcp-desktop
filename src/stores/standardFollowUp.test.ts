import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { RunInputUnsupportedError } from '../api/cuemeshClient';
import { policyFixtureResponse, policyOnlyFetch } from './sessionPolicy.fixture';
import { publishedCatalog } from './modelCatalog.fixture';
import type { ChatTurn, WorkbenchThread } from '../types/workbench';
import { useWorkbenchStore as store } from './useWorkbenchStore';
import { sessionPolicyScope, useSessionPolicyStore, type SessionPolicy, type SessionPolicyState } from './sessionPolicy';
import { submitDirectText } from './directText';
import { cuemeshClient } from '../api/cuemeshClient';
import * as platform from '../platform/platformAdapter';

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

const initialLocale = i18n.language;

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN');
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
afterEach(async () => {
  store.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await i18n.changeLanguage(initialLocale);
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

describe('cold-start retry policy reconciliation', () => {
  const session = owner.sessionId;
  const failedTurn = () => ({
    ...inputTurn(), inputOwner: { ...owner, connection: 0 }, streaming: false, errorText: 'workspace_root_denied',
  });
  const codexPolicy = (revision: number, extraRoots: boolean, sync: SessionPolicy['sync_state'] = 'configured'): SessionPolicy => ({
    account_id: 'fixture', session_id: session, provider: 'codex-app-server', revision,
    sync_state: sync, desired: null,
    ...(sync === 'rejected' && { rejection_reason: 'workspace_root_denied' as const }),
    configured: extraRoots ? { sandbox: 'danger-full-access' as const, approval_policy: 'never' as const }
      : { sandbox: 'workspace-write' as const, approval_policy: 'on-request' as const },
    effective: sync === 'effective'
      ? (extraRoots ? { sandbox: 'danger-full-access' as const, approval_policy: 'never' as const }
        : { sandbox: 'workspace-write' as const, approval_policy: 'on-request' as const })
      : null,
    revoked: sync === 'revoked',
    proven_callable: sync === 'effective',
    last_source: sync === 'effective' ? 'native_readback' : 'http',
    capabilities: { provider: 'codex-app-server' as const, full_access_per_run: true, can_apply_permission_mode: true,
      can_readback_native: true, can_apply_sandbox: true, can_apply_approval_policy: true,
      supported_permission_aliases: ['plan', 'approval'],
      supported_permission_modes: ['read-only', 'workspace-write', 'danger-full-access'] as const,
      supported_sandboxes: ['read-only', 'workspace-write', 'danger-full-access'] as const,
      supported_approval_policies: ['on-request', 'never'] as const },
  });
  const policyState = (policy: ReturnType<typeof codexPolicy>): SessionPolicyState => ({
    scope: sessionPolicyScope(session, owner.agentId)!,
    status: 'ready' as const, policy, choices: ['approval', 'plan'] as const,
    canSave: true, error: null,
  });

  function setup(preloaded: boolean, afterLoad: ReturnType<typeof codexPolicy>) {
    let reads = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (init?.method && init.method !== 'GET') throw new Error('Unexpected write');
      if (url.endsWith('/policy')) {
        reads++;
        return Response.json({ session_id: session, account_id: 'fixture', ...afterLoad,
          ...(afterLoad.sync_state === 'rejected' && {
            last_receipt: { sync_state: 'rejected', reason: 'Codex broadened workspace-write sandbox with an extra writable root' },
          }),
          can_write: true });
      }
      return policyFixtureResponse(url, init)
        ?? Response.json(url.endsWith('/accounts/me')
          ? { account_id: 'fixture', subject_id: 'operator', roles: ['owner'] }
          : { sessions: [{ id: session, agent_id: owner.agentId, status: 'open' }] });
    });
    vi.stubGlobal('fetch', fetchMock);
    useSessionPolicyStore.setState({
      state: preloaded ? policyState(codexPolicy(1, true)) : {
        scope: null, status: 'idle', policy: null, choices: [], canSave: false, error: null,
      },
      reviewRequest: null,
    });
    store.setState({
      threads: [{ ...thread(), running: false, activeRunId: undefined,
        turns: [failedTurn()] }],
    });
    return { reads: () => reads };
  }

  afterEach(() => {
    useSessionPolicyStore.getState().clear();
  });

  it('reloads a preloaded full-access policy before blocking Retry, avoiding a false full-access warning', async () => {
    const { reads } = setup(true, codexPolicy(2, false));
    const toast = vi.fn();
    vi.spyOn(store.getState(), 'showToast').mockImplementation(toast);
    const send = vi.spyOn(store.getState(), 'sendPrompt').mockResolvedValue(undefined);
    vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockResolvedValue([]);
    vi.spyOn(cuemeshClient, 'getRun')
      .mockResolvedValue({ id: run.id, session_id: session, status: 'failed' });

    await store.getState().retryFailedTurn('turn-341');

    expect(reads()).toBe(1);
    expect(toast).not.toHaveBeenCalledWith(expect.stringContaining('full access'));
    expect(send).toHaveBeenCalledOnce();
  });

  it('guards concurrent Retry calls while the policy store is idle so only one prompt is dispatched', async () => {
    setup(false, codexPolicy(2, false));
    expect(useSessionPolicyStore.getState().state.status).toBe('idle');
    const send = vi.spyOn(store.getState(), 'sendPrompt').mockResolvedValue(undefined);
    vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockResolvedValue([]);
    vi.spyOn(cuemeshClient, 'getRun')
      .mockResolvedValue({ id: run.id, session_id: session, status: 'failed' });

    await Promise.all([
      store.getState().retryFailedTurn('turn-341'),
      store.getState().retryFailedTurn('turn-341'),
    ]);

    expect(send).toHaveBeenCalledOnce();
  });

  it('keeps the failed turn and root-denial guidance without an optimistic turn when ready policy is rejected', async () => {
    const { reads } = setup(true, codexPolicy(3, true, 'rejected'));
    const toast = vi.fn();
    vi.spyOn(store.getState(), 'showToast').mockImplementation(toast);
    const send = vi.spyOn(store.getState(), 'sendPrompt').mockResolvedValue(undefined);
    vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockResolvedValue([]);
    vi.spyOn(cuemeshClient, 'getRun')
      .mockResolvedValue({ id: run.id, session_id: session, status: 'failed' });

    await store.getState().retryFailedTurn('turn-341');

    expect(reads()).toBe(1);
    expect(send).not.toHaveBeenCalled();
    expect(store.getState().threads[0].turns.map(turn => turn.errorText)).toEqual(['workspace_root_denied']);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('额外可写根目录'));
    expect(toast).not.toHaveBeenCalledWith(expect.stringContaining('full access'));
  });

  it('preflights a rejected policy in a single read when the policy store is idle', async () => {
    const { reads } = setup(false, codexPolicy(3, true, 'rejected'));
    const send = vi.spyOn(store.getState(), 'sendPrompt').mockResolvedValue(undefined);
    vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockResolvedValue([]);
    vi.spyOn(cuemeshClient, 'getRun')
      .mockResolvedValue({ id: run.id, session_id: session, status: 'failed' });

    await store.getState().retryFailedTurn('turn-341');

    expect(reads()).toBe(1);
    expect(send).not.toHaveBeenCalled();
    expect(store.getState().threads[0].turns.map(turn => turn.errorText)).toEqual(['workspace_root_denied']);
  });

  it('ignores a second Retry click while the first Retry is awaiting run reconciliation', async () => {
    const { reads } = setup(true, codexPolicy(2, false));
    const send = vi.spyOn(store.getState(), 'sendPrompt').mockResolvedValue(undefined);
    let releaseRuns!: () => void;
    const runsPending = new Promise<string[]>(resolve => { releaseRuns = () => resolve([]); });
    vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockReturnValueOnce(runsPending);
    vi.spyOn(cuemeshClient, 'getRun')
      .mockResolvedValue({ id: run.id, session_id: session, status: 'failed' });

    const first = store.getState().retryFailedTurn('turn-341');
    await vi.waitFor(() => expect(cuemeshClient.getUnresolvedRuns).toHaveBeenCalledOnce());
    // The first Retry has moved from startingRetries to activeRetries. A second
    // click must not trigger sessionPolicy.load() and reset the store to loading.
    await store.getState().retryFailedTurn('turn-341');
    expect(reads()).toBe(1);
    expect(useSessionPolicyStore.getState().state.status).toBe('ready');

    releaseRuns();
    await first;
    expect(send).toHaveBeenCalledOnce();
  });

  it('preserves the original failure card when refreshing a preloaded policy fails', async () => {
    setup(true, codexPolicy(2, false));
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/policy')) return new Response('{}', { status: 503 });
      return policyFixtureResponse(url, init)
        ?? Response.json(url.endsWith('/accounts/me')
          ? { account_id: 'fixture', subject_id: 'operator', roles: ['owner'] }
          : { sessions: [{ id: session, agent_id: owner.agentId, status: 'open' }] });
    }));
    const toast = vi.fn();
    vi.spyOn(store.getState(), 'showToast').mockImplementation(toast);
    const send = vi.spyOn(store.getState(), 'sendPrompt').mockResolvedValue(undefined);

    await store.getState().retryFailedTurn('turn-341');

    expect(send).not.toHaveBeenCalled();
    expect(store.getState().threads[0].turns.map(turn => turn.errorText)).toEqual(['workspace_root_denied']);
    expect(useSessionPolicyStore.getState().state.status).toBe('unavailable');
    expect(toast).toHaveBeenCalledOnce();
  });

  it('records workspace_root_denied on initial send when policy readback is rejected for an extra root', async () => {
    setup(false, codexPolicy(3, false, 'rejected'));
    store.setState({
      threads: [{ ...thread(), running: false, activeRunId: undefined, turns: [] }],
      composerText: 'first attempt',
      draftsByThreadId: { [thread().id]: 'first attempt' },
    });

    await store.getState().sendPrompt();

    expect(store.getState().threads[0].turns.at(-1)?.errorText).toBe('workspace_root_denied');
  });

  it('recovers a cold-start unavailable policy on explicit Send while keeping revoked blocked', async () => {
    const scope = sessionPolicyScope(session, owner.agentId)!;
    const { reads } = setup(false, codexPolicy(2, false, 'effective'));
    useSessionPolicyStore.setState({
      state: { scope, status: 'unavailable', policy: null, choices: [], canSave: false, error: 'unavailable' },
      reviewRequest: null,
    });
    const start = vi.spyOn(cuemeshClient, 'startSessionRun').mockResolvedValue(run);
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({ ...run, status: 'completed' });
    store.setState({
      threads: [{ ...thread(), running: false, activeRunId: undefined, turns: [] }],
      composerText: 'recover send',
      draftsByThreadId: { [thread().id]: 'recover send' },
    });

    await store.getState().sendPrompt();

    expect(reads()).toBeGreaterThanOrEqual(1);
    expect(useSessionPolicyStore.getState().state.status).toBe('ready');
    expect(start).toHaveBeenCalledOnce();

    // A revoked policy must stay blocked on Send without triggering a reload recovery.
    start.mockClear();
    const beforeRevokedReads = reads();
    useSessionPolicyStore.setState({
      state: { scope, status: 'revoked', policy: codexPolicy(3, false, 'revoked'), choices: [], canSave: false, error: 'revoked' },
      reviewRequest: null,
    });
    store.setState({
      threads: [{ ...thread(), running: false, activeRunId: undefined, turns: [] }],
      composerText: 'blocked revoked',
      draftsByThreadId: { [thread().id]: 'blocked revoked' },
    });

    await store.getState().sendPrompt();

    expect(reads()).toBe(beforeRevokedReads);
    expect(start).not.toHaveBeenCalled();
  });

  it('recovers a cold-start unavailable policy through the store on explicit Retry', async () => {
    const scope = sessionPolicyScope(session, owner.agentId)!;
    const { reads } = setup(false, codexPolicy(2, false, 'effective'));
    useSessionPolicyStore.setState({
      state: { scope, status: 'unavailable', policy: null, choices: [], canSave: false, error: 'unavailable' },
      reviewRequest: null,
    });
    const start = vi.spyOn(cuemeshClient, 'startSessionRun').mockResolvedValue(run);
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({ ...run, status: 'completed' });
    vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockResolvedValue([]);
    vi.spyOn(cuemeshClient, 'getRun')
      .mockResolvedValue({ id: run.id, session_id: session, status: 'failed' });

    await store.getState().retryFailedTurn('turn-341');

    expect(reads()).toBeGreaterThanOrEqual(1);
    expect(useSessionPolicyStore.getState().state.status).toBe('ready');
    expect(start).toHaveBeenCalledOnce();
  });

  it('preserves the original failure card when refreshing a preloaded policy returns conflict', async () => {
    setup(true, codexPolicy(2, false));
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/policy')) return new Response('{}', { status: 409 });
      return policyFixtureResponse(url, init)
        ?? Response.json(url.endsWith('/accounts/me')
          ? { account_id: 'fixture', subject_id: 'operator', roles: ['owner'] }
          : { sessions: [{ id: session, agent_id: owner.agentId, status: 'open' }] });
    }));
    const toast = vi.fn();
    vi.spyOn(store.getState(), 'showToast').mockImplementation(toast);
    const send = vi.spyOn(store.getState(), 'sendPrompt').mockResolvedValue(undefined);

    await store.getState().retryFailedTurn('turn-341');

    expect(send).not.toHaveBeenCalled();
    expect(store.getState().threads[0].turns.map(turn => turn.errorText)).toEqual(['workspace_root_denied']);
    expect(useSessionPolicyStore.getState().state.status).toBe('conflict');
    expect(toast).toHaveBeenCalledOnce();
  });

  it('upgrades an async generic run failure to workspace_root_denied from post-turn policy readback when receipt run_id matches', async () => {
    const scope = sessionPolicyScope(session, owner.agentId)!;
    let phase: 'before' | 'after' = 'before';
    const initialPolicy = codexPolicy(1, false, 'effective');
    const rejectedPolicy = codexPolicy(2, false, 'rejected');
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/policy')) {
        const body = phase === 'before'
          ? { ...initialPolicy, can_write: true }
          : {
              ...rejectedPolicy,
              last_source: 'native_readback',
              can_write: true,
              last_receipt: {
                revision: 2,
                sync_state: 'rejected',
                source: 'native_readback',
                run_id: run.id,
                reason: 'Codex broadened workspace-write sandbox with an extra writable root outside workspace',
              },
            };
        return Response.json(body);
      }
      return policyFixtureResponse(url, init)
        ?? Response.json(url.endsWith('/accounts/me')
          ? { account_id: 'fixture', subject_id: 'operator', roles: ['owner'] }
          : { sessions: [{ id: session, agent_id: owner.agentId, status: 'open' }] });
    }));
    await useSessionPolicyStore.getState().load(scope);
    expect(useSessionPolicyStore.getState().state.status).toBe('ready');
    vi.spyOn(cuemeshClient, 'startSessionRun').mockImplementation(async () => {
      phase = 'after';
      return { ...run, status: 'running' };
    });
    // Real CueMesh returns a generic terminal error without any root-denial phrase.
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({
      ...run, status: 'failed', error: 'Run failed',
    });
    store.setState({
      threads: [{ ...thread(), running: false, activeRunId: undefined, turns: [] }],
      composerText: 'first async denial',
      draftsByThreadId: { [thread().id]: 'first async denial' },
    });

    await store.getState().sendPrompt();

    expect(store.getState().threads[0].turns.at(-1)?.errorText).toBe('workspace_root_denied');
    expect(useSessionPolicyStore.getState().state.policy?.rejection_reason).toBe('workspace_root_denied');
    expect(useSessionPolicyStore.getState().state.policy?.rejection_run_id).toBe(run.id);
  });

  it.each([
    ['mismatched-run-id', 'run-other-turn'],
    ['missing-run-id', undefined],
  ] as const)(
    'does not rewrite a generic failed turn on %s receipt while keeping session denial and blocking retry',
    async (_label, receiptRunId) => {
      const scope = sessionPolicyScope(session, owner.agentId)!;
      let phase: 'before' | 'after' = 'before';
      const initialPolicy = codexPolicy(1, false, 'effective');
      const rejectedPolicy = codexPolicy(2, false, 'rejected');
      vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/policy')) {
          return Response.json(phase === 'before'
            ? { ...initialPolicy, can_write: true }
            : {
                ...rejectedPolicy,
                last_source: 'native_readback',
                can_write: true,
                last_receipt: {
                  revision: 2,
                  sync_state: 'rejected',
                  source: 'native_readback',
                  ...(receiptRunId ? { run_id: receiptRunId } : {}),
                  reason: 'Codex broadened workspace-write sandbox with an extra writable root outside workspace',
                },
              });
        }
        return policyFixtureResponse(url, init)
          ?? Response.json(url.endsWith('/accounts/me')
            ? { account_id: 'fixture', subject_id: 'operator', roles: ['owner'] }
            : { sessions: [{ id: session, agent_id: owner.agentId, status: 'open' }] });
      }));
      await useSessionPolicyStore.getState().load(scope);
      vi.spyOn(cuemeshClient, 'startSessionRun').mockImplementation(async () => {
        phase = 'after';
        return { ...run, status: 'running' };
      });
      vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({
        ...run, status: 'failed', error: 'Run failed',
      });
      store.setState({
        threads: [{ ...thread(), running: false, activeRunId: undefined, turns: [] }],
        composerText: 'unattributed failed turn',
        draftsByThreadId: { [thread().id]: 'unattributed failed turn' },
      });

      await store.getState().sendPrompt();

      const failed = store.getState().threads[0].turns.at(-1);
      expect(failed?.runId).toBe(run.id);
      expect(failed?.errorText).not.toBe('workspace_root_denied');
      expect(useSessionPolicyStore.getState().state.policy?.sync_state).toBe('rejected');
      expect(useSessionPolicyStore.getState().state.policy?.rejection_reason).toBe('workspace_root_denied');
      expect(useSessionPolicyStore.getState().state.policy?.rejection_run_id).toBe(receiptRunId);

      // Session-level denial remains enforced on manual Retry via fresh policy preflight.
      const toast = vi.fn();
      vi.spyOn(store.getState(), 'showToast').mockImplementation(toast);
      const sendSpy = vi.spyOn(store.getState(), 'sendPrompt').mockResolvedValue(undefined);
      await store.getState().retryFailedTurn(failed!.id);
      expect(sendSpy).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledWith(i18n.t('chat.failure.workspaceRootDeniedHint'));
      expect(store.getState().threads[0].turns.at(-1)?.errorText).toBe(failed?.errorText);
    },
  );

  it.each([
    ['direct-reconciliation', 'needs_reconciliation', []],
    ['step-reconciliation', 'Run failed', [{ id: 'tool-1', status: 'failed' as const, text: 'HTTP 409 unconfirmed prompt outcome' }]],
    ['specific-timeout', 'HTTP 504 timeout', []],
  ] as const)(
    'does not overwrite %s with workspace_root_denied when later policy readback is rejected',
    async (_label, runError, steps) => {
      const scope = sessionPolicyScope(session, owner.agentId)!;
      let phase: 'before' | 'after' = 'before';
      const initialPolicy = codexPolicy(1, false, 'effective');
      const rejectedPolicy = codexPolicy(2, false, 'rejected');
      vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/policy')) {
          return Response.json(phase === 'before'
            ? { ...initialPolicy, can_write: true }
            : {
                ...rejectedPolicy,
                last_source: 'native_readback',
                can_write: true,
                last_receipt: {
                  revision: 2,
                  sync_state: 'rejected',
                  source: 'native_readback',
                  run_id: run.id,
                  reason: 'Codex broadened workspace-write sandbox with an extra writable root outside workspace',
                },
              });
        }
        return policyFixtureResponse(url, init)
          ?? Response.json(url.endsWith('/accounts/me')
            ? { account_id: 'fixture', subject_id: 'operator', roles: ['owner'] }
            : { sessions: [{ id: session, agent_id: owner.agentId, status: 'open' }] });
      }));
      await useSessionPolicyStore.getState().load(scope);
      vi.spyOn(cuemeshClient, 'startSessionRun').mockImplementation(async () => {
        phase = 'after';
        return { ...run, status: 'running' };
      });
      vi.spyOn(cuemeshClient, 'watchSessionRun').mockImplementation(async () => {
        if (steps.length > 0) {
          store.setState((s) => ({
            threads: s.threads.map((t) => ({
              ...t,
              turns: t.turns.map((tr) => ({ ...tr, steps: [...tr.steps, ...steps] })),
            })),
          }));
        }
        return { ...run, status: 'failed', error: runError };
      });
      store.setState({
        threads: [{ ...thread(), running: false, activeRunId: undefined, turns: [] }],
        composerText: 'mixed reconciliation then rejected policy',
        draftsByThreadId: { [thread().id]: 'mixed reconciliation then rejected policy' },
      });

      await store.getState().sendPrompt();

      const lastTurn = store.getState().threads[0].turns.at(-1);
      expect(lastTurn?.errorText).not.toBe('workspace_root_denied');
      if (runError === 'needs_reconciliation') {
        expect(lastTurn?.errorText).toBe('needs_reconciliation');
      } else if (runError === 'HTTP 504 timeout') {
        expect(lastTurn?.errorText).toBe('timeout');
      } else {
        expect(lastTurn?.steps.some(st => st.text.includes('unconfirmed prompt outcome'))).toBe(true);
      }
      expect(useSessionPolicyStore.getState().state.policy?.rejection_reason).toBe('workspace_root_denied');
    },
  );

  it.each(['unavailable', 'revoked', 'forbidden', 'conflict', 'stale'] as const)(
    'fails closed without clearing draft or creating a failed row when unavailable sendPrompt refresh returns %s',
    async (outcome) => {
      const scope = sessionPolicyScope(session, owner.agentId)!;
      setup(false, codexPolicy(2, false, 'effective'));
      const file = { id: 'f-1', name: 'notes.txt', path: 'notes.txt', relativePath: 'notes.txt', ext: '.txt', sizeBytes: 12, language: 'text' };
      useSessionPolicyStore.setState({
        state: { scope, status: 'unavailable', policy: null, choices: [], canSave: false, error: 'unavailable' },
        reviewRequest: null,
      });
      const toast = vi.fn();
      vi.spyOn(store.getState(), 'showToast').mockImplementation(toast);
      const start = vi.spyOn(cuemeshClient, 'startSessionRun').mockResolvedValue(run);
      const refreshedState: SessionPolicyState = outcome === 'revoked'
        ? { scope, status: 'revoked', policy: codexPolicy(3, false, 'revoked'), choices: [], canSave: false, error: 'revoked' }
        : outcome === 'forbidden'
          ? { scope, status: 'unavailable', policy: null, choices: [], canSave: false, error: 'forbidden' }
          : outcome === 'conflict'
            ? { scope, status: 'conflict', policy: null, choices: [], canSave: false, error: 'conflict' }
            : outcome === 'stale'
              ? { scope, status: 'stale', policy: null, choices: [], canSave: false, error: 'stale' }
              : { scope, status: 'unavailable', policy: null, choices: [], canSave: false, error: 'unavailable' };
      vi.spyOn(useSessionPolicyStore.getState(), 'load').mockImplementationOnce(async () => {
        useSessionPolicyStore.setState({ state: refreshedState });
        return refreshedState;
      });
      store.setState({
        threads: [{ ...thread(), running: false, activeRunId: undefined, turns: [] }],
        composerText: 'keep this draft',
        draftsByThreadId: { [thread().id]: 'keep this draft' },
        pendingFiles: [file],
      });

      await store.getState().sendPrompt();

      expect(start).not.toHaveBeenCalled();
      expect(store.getState().threads[0].turns).toEqual([]);
      expect(store.getState().composerText).toBe('keep this draft');
      expect(store.getState().pendingFiles).toEqual([file]);
      if (outcome === 'stale') {
        expect(toast).not.toHaveBeenCalled();
      } else {
        expect(toast).toHaveBeenCalledOnce();
      }
    },
  );

  it.each(['navigate', 'edit', 'attach'] as const)(
    'aborts unavailable sendPrompt recovery and preserves newer inputs when user %s during load',
    async (mutation) => {
      const scope = sessionPolicyScope(session, owner.agentId)!;
      setup(false, codexPolicy(2, false, 'effective'));
      const newFile = { id: 'f-new', name: 'attached.txt', path: 'attached.txt', relativePath: 'attached.txt', ext: '.txt', sizeBytes: 24, language: 'text' };
      const otherThread: WorkbenchThread = {
        ...thread(), id: 'thread-other', cuemeshSessionId: 'standard-other', running: false, activeRunId: undefined, turns: [],
      };
      useSessionPolicyStore.setState({
        state: { scope, status: 'unavailable', policy: null, choices: [], canSave: false, error: 'unavailable' },
        reviewRequest: null,
      });
      const start = vi.spyOn(cuemeshClient, 'startSessionRun').mockResolvedValue(run);
      const readyState = policyState(codexPolicy(2, false, 'effective'));
      vi.spyOn(useSessionPolicyStore.getState(), 'load').mockImplementationOnce(async () => {
        if (mutation === 'navigate') {
          store.setState((s) => ({
            activeThreadId: 'thread-other',
            draftGeneration: s.draftGeneration + 1,
            composerText: 'other thread draft',
          }));
        } else if (mutation === 'edit') {
          store.getState().setComposerText('edited during recovery');
        } else {
          store.setState({ pendingFiles: [newFile] });
        }
        useSessionPolicyStore.setState({ state: readyState });
        return readyState;
      });
      store.setState({
        threads: [{ ...thread(), running: false, activeRunId: undefined, turns: [] }, otherThread],
        composerText: 'old draft',
        draftsByThreadId: { [thread().id]: 'old draft' },
        pendingFiles: [],
      });

      await store.getState().sendPrompt();

      expect(start).not.toHaveBeenCalled();
      expect(store.getState().threads[0].turns).toEqual([]);
      if (mutation === 'navigate') {
        expect(store.getState().activeThreadId).toBe('thread-other');
        expect(store.getState().composerText).toBe('other thread draft');
      } else if (mutation === 'edit') {
        expect(store.getState().composerText).toBe('edited during recovery');
      } else {
        expect(store.getState().composerText).toBe('old draft');
        expect(store.getState().pendingFiles).toEqual([newFile]);
      }
    },
  );

  it.each(['unavailable', 'revoked', 'stale'] as const)(
    'fails closed without clearing draft or queueing when unavailable steerActiveTurn refresh returns %s',
    async (outcome) => {
      const scope = sessionPolicyScope(session, owner.agentId)!;
      setup(false, codexPolicy(2, false, 'effective'));
      useSessionPolicyStore.setState({
        state: { scope, status: 'unavailable', policy: null, choices: [], canSave: false, error: 'unavailable' },
        reviewRequest: null,
      });
      const toast = vi.fn();
      vi.spyOn(store.getState(), 'showToast').mockImplementation(toast);
      const submitInput = vi.spyOn(cuemeshClient, 'submitRunInput');
      const steerPersonal = vi.spyOn(cuemeshClient, 'steerPersonalRun');
      const refreshedState: SessionPolicyState = outcome === 'revoked'
        ? { scope, status: 'revoked', policy: codexPolicy(3, false, 'revoked'), choices: [], canSave: false, error: 'revoked' }
        : outcome === 'stale'
          ? { scope, status: 'stale', policy: null, choices: [], canSave: false, error: 'stale' }
          : { scope, status: 'unavailable', policy: null, choices: [], canSave: false, error: 'unavailable' };
      vi.spyOn(useSessionPolicyStore.getState(), 'load').mockImplementationOnce(async () => {
        useSessionPolicyStore.setState({ state: refreshedState });
        return refreshedState;
      });
      store.setState({
        threads: [thread()],
        composerText: 'steer draft',
        draftsByThreadId: { [thread().id]: 'steer draft' },
      });

      await store.getState().steerActiveTurn();

      expect(submitInput).not.toHaveBeenCalled();
      expect(steerPersonal).not.toHaveBeenCalled();
      expect(store.getState().queuedPrompts).toEqual([]);
      expect(store.getState().composerText).toBe('steer draft');
      expect(store.getState().draftsByThreadId[thread().id]).toBe('steer draft');
      if (outcome === 'stale') {
        expect(toast).not.toHaveBeenCalled();
      } else {
        expect(toast).toHaveBeenCalledOnce();
      }
    },
  );

  it.each(['edit', 'clear', 'navigate', 'attach'] as const)(
    'aborts unavailable steerActiveTurn recovery without overwriting newer draft when user %s during load',
    async (mutation) => {
      const scope = sessionPolicyScope(session, owner.agentId)!;
      setup(false, codexPolicy(2, false, 'effective'));
      const newFile = { id: 'f-steer', name: 'extra.txt', path: 'extra.txt', relativePath: 'extra.txt', ext: '.txt', sizeBytes: 10, language: 'text' };
      const otherThread: WorkbenchThread = {
        ...thread(), id: 'thread-other', cuemeshSessionId: 'standard-other', running: false, activeRunId: undefined, turns: [],
      };
      useSessionPolicyStore.setState({
        state: { scope, status: 'unavailable', policy: null, choices: [], canSave: false, error: 'unavailable' },
        reviewRequest: null,
      });
      const submitInput = vi.spyOn(cuemeshClient, 'submitRunInput');
      const onAborted = vi.fn();
      const readyState = policyState(codexPolicy(2, false, 'effective'));
      vi.spyOn(useSessionPolicyStore.getState(), 'load').mockImplementationOnce(async () => {
        if (mutation === 'edit') {
          store.getState().setComposerText('newer steer draft');
        } else if (mutation === 'clear') {
          store.getState().setComposerText('');
        } else if (mutation === 'navigate') {
          store.setState((s) => ({
            activeThreadId: 'thread-other',
            draftGeneration: s.draftGeneration + 1,
            composerText: 'other thread text',
          }));
        } else {
          store.setState({ pendingFiles: [newFile] });
        }
        useSessionPolicyStore.setState({ state: readyState });
        return readyState;
      });
      store.setState({
        threads: [thread(), otherThread],
        composerText: 'old steer draft',
        draftsByThreadId: { [thread().id]: 'old steer draft' },
        pendingFiles: [],
      });

      await store.getState().steerActiveTurn(undefined, 'steer', { onAborted });

      expect(submitInput).not.toHaveBeenCalled();
      expect(store.getState().queuedPrompts).toEqual([]);
      expect(onAborted).toHaveBeenCalledOnce();
      if (mutation === 'edit') {
        expect(store.getState().composerText).toBe('newer steer draft');
        expect(store.getState().draftsByThreadId[thread().id]).toBe('newer steer draft');
      } else if (mutation === 'clear') {
        expect(store.getState().composerText).toBe('');
        expect(store.getState().draftsByThreadId[thread().id]).toBeUndefined();
      } else if (mutation === 'navigate') {
        expect(store.getState().activeThreadId).toBe('thread-other');
        expect(store.getState().composerText).toBe('other thread text');
      } else {
        expect(store.getState().composerText).toBe('old steer draft');
        expect(store.getState().pendingFiles).toEqual([newFile]);
      }
    },
  );

  it('recovers unavailable personal steer on ready while keeping edited draft untouched', async () => {
    const personalId = `personal_${owner.agentId}`;
    const scope = sessionPolicyScope(personalId, owner.agentId)!;
    const personalPolicy: SessionPolicy = { ...codexPolicy(2, false, 'effective'), session_id: personalId };
    setup(false, personalPolicy);
    const personalThread: WorkbenchThread = {
      id: personalId, cuemeshSessionId: personalId, agentId: owner.agentId,
      title: 'Personal', running: true, activeRunId: run.id, eventCursor: 1, updatedAt: '',
      turns: [{ ...inputTurn(), inputOwner: { sessionId: personalId, agentId: owner.agentId, connection: cuemeshClient.getConnectionRevision() } }],
    };
    const readyState: SessionPolicyState = {
      scope, status: 'ready', policy: personalPolicy, choices: ['approval', 'plan'], canSave: true, error: null,
    };
    store.setState({
      activeThreadId: personalId,
      threads: [personalThread],
      composerText: 'recover personal steer',
      draftsByThreadId: { [personalId]: 'recover personal steer' },
    });
    useSessionPolicyStore.setState({
      state: { scope, status: 'unavailable', policy: null, choices: [], canSave: false, error: 'unavailable' },
      reviewRequest: null,
    });
    const steerPersonal = vi.spyOn(cuemeshClient, 'steerPersonalRun').mockResolvedValue({ ...run, session_id: personalId, status: 'running' });
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({ ...run, session_id: personalId, status: 'completed' });
    vi.spyOn(cuemeshClient, 'getSessionPolicy').mockResolvedValue(personalPolicy);
    vi.spyOn(useSessionPolicyStore.getState(), 'load').mockImplementationOnce(async () => {
      useSessionPolicyStore.setState({ state: readyState });
      return readyState;
    });

    await store.getState().steerActiveTurn();

    expect(steerPersonal).toHaveBeenCalledOnce();
    expect(useSessionPolicyStore.getState().state.status).toBe('ready');
  });

  it.each([
    ['workspace-write', 'never'],
    ['read-only', 'on-request'],
  ] as const)(
    'guards sendPrompt on an existing %s/%s session while policy is loading without creating a failure row or auto-replaying, vs ready control',
    async (sandbox, approval) => {
      const scope = sessionPolicyScope(session, owner.agentId)!;
      const values = { sandbox, permission_mode: sandbox, approval_policy: approval } as const;
      const existingPolicy: SessionPolicy = {
        ...codexPolicy(3, false, 'effective'),
        desired: approval === 'never' ? values : null,
        configured: approval === 'never' ? values : null,
        effective: values,
        execution_class: approval === 'never' ? 'scoped_non_interactive' : 'interactive_bounded',
        capabilities: {
          ...codexPolicy(3, false, 'effective').capabilities,
          can_apply_scoped_non_interactive: true,
          supported_scoped_non_interactive_sandboxes: ['read-only', 'workspace-write'],
        },
      };
      const { reads } = setup(false, existingPolicy);
      const historyTurns = [
        { ...inputTurn(), id: 'hist-1', runId: 'run-h1', streaming: false, replyMarkdown: 'done 1' },
        { ...inputTurn(), id: 'hist-2', runId: 'run-h2', streaming: false, replyMarkdown: 'done 2' },
      ];
      const start = vi.spyOn(cuemeshClient, 'startSessionRun').mockResolvedValue(run);
      vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({ ...run, status: 'completed' });
      const toast = vi.fn();
      vi.spyOn(store.getState(), 'showToast').mockImplementation(toast);

      useSessionPolicyStore.setState({
        state: { scope, status: 'loading', policy: null, choices: [], canSave: false, error: null },
        reviewRequest: null,
      });
      store.setState({
        threads: [{ ...thread(), running: false, activeRunId: undefined, turns: historyTurns }],
        composerText: 'wait for policy',
        draftsByThreadId: { [thread().id]: 'wait for policy' },
      });

      await store.getState().sendPrompt();

      expect(reads()).toBe(0);
      expect(start).not.toHaveBeenCalled();
      expect(toast).not.toHaveBeenCalled();
      expect(store.getState().composerText).toBe('wait for policy');
      expect(store.getState().threads[0].turns).toHaveLength(2);
      expect(store.getState().threads[0].turns.some(t => Boolean(t.errorText))).toBe(false);

      // Settling to ready never auto-replays the blocked attempt.
      await useSessionPolicyStore.getState().load(scope);
      expect(useSessionPolicyStore.getState().state.status).toBe('ready');
      expect(start).not.toHaveBeenCalled();
      expect(store.getState().composerText).toBe('wait for policy');

      // Ready control dispatches once.
      const beforeReadySend = reads();
      await store.getState().sendPrompt();
      expect(reads()).toBeGreaterThanOrEqual(beforeReadySend + 1);
      expect(start).toHaveBeenCalledOnce();
    },
  );

  it('guards steerActiveTurn while policy is loading without capturing a loading snapshot or losing the draft', async () => {
    const scope = sessionPolicyScope(session, owner.agentId)!;
    setup(false, codexPolicy(2, false, 'effective'));
    const submitInput = vi.spyOn(cuemeshClient, 'submitRunInput');
    const onAborted = vi.fn();
    useSessionPolicyStore.setState({
      state: { scope, status: 'loading', policy: null, choices: [], canSave: false, error: null },
      reviewRequest: null,
    });
    store.setState({
      threads: [thread()],
      composerText: 'steer while loading',
      draftsByThreadId: { [thread().id]: 'steer while loading' },
    });

    await store.getState().steerActiveTurn(undefined, 'steer', { onAborted });

    expect(submitInput).not.toHaveBeenCalled();
    expect(store.getState().queuedPrompts).toEqual([]);
    expect(onAborted).toHaveBeenCalledOnce();
    expect(store.getState().composerText).toBe('steer while loading');
    expect(store.getState().draftsByThreadId[thread().id]).toBe('steer while loading');
  });

  it('aborts unavailable steerActiveTurn with fallbackComposerText without overwriting newer composer edits', async () => {
    const scope = sessionPolicyScope(session, owner.agentId)!;
    setup(false, codexPolicy(2, false, 'effective'));
    useSessionPolicyStore.setState({
      state: { scope, status: 'unavailable', policy: null, choices: [], canSave: false, error: 'unavailable' },
      reviewRequest: null,
    });
    const submitInput = vi.spyOn(cuemeshClient, 'submitRunInput');
    const onAborted = vi.fn();
    const readyState = policyState(codexPolicy(2, false, 'effective'));
    vi.spyOn(useSessionPolicyStore.getState(), 'load').mockImplementationOnce(async () => {
      store.getState().setComposerText('typed while recovering');
      useSessionPolicyStore.setState({ state: readyState });
      return readyState;
    });
    store.setState({
      threads: [thread()],
      composerText: 'initial text',
      draftsByThreadId: { [thread().id]: 'initial text' },
    });

    await store.getState().steerActiveTurn('explicit note', 'steer', {
      fallbackComposerText: 'stale fallback',
      onAborted,
    });

    expect(submitInput).not.toHaveBeenCalled();
    expect(onAborted).toHaveBeenCalledOnce();
    expect(store.getState().composerText).toBe('typed while recovering');
    expect(store.getState().draftsByThreadId[thread().id]).toBe('typed while recovering');
  });
});

describe('prepareEmptyTimeline cold-start timing and guards', () => {
  const agentId = 'voxy-lead';
  const sessionId = `personal_${agentId}`;
  const personalThread = (): WorkbenchThread => ({
    id: sessionId, cuemeshSessionId: sessionId, agentId, title: 'Personal',
    running: false, eventCursor: 0, updatedAt: '', turns: [],
  });
  const managedRuntime = {
    agent_id: agentId, name: 'Codex', provider: 'codex', type: 'codex', available: true,
    entrypoints: { acp: { protocol: 'codex-app-server', permission_provider: 'codex-app-server', transport: 'command', available: true, configured: true } },
  };
  const managedAgent = { id: agentId, name: 'Voxy', can_chat: true, available: true };
  const rev0Policy = (): SessionPolicy => ({
    account_id: 'default', session_id: sessionId, provider: 'codex-app-server', revision: 0,
    sync_state: 'declared', desired: null, configured: null, effective: null,
    revoked: false, proven_callable: false, can_write: true,
    capabilities: {
      provider: 'codex-app-server', can_readback_native: true, can_apply_permission_mode: true,
      can_apply_sandbox: true, can_apply_approval_policy: true, can_apply_scoped_non_interactive: true,
      supported_permission_modes: ['read-only', 'workspace-write'],
      supported_permission_aliases: ['plan', 'approval'],
      supported_approval_policies: ['on-request', 'never'],
      supported_scoped_non_interactive_sandboxes: ['read-only', 'workspace-write'],
      supported_sandboxes: ['read-only', 'workspace-write'],
    },
  });
  const rev1Policy = (): SessionPolicy => ({
    ...rev0Policy(), revision: 1, sync_state: 'configured', last_source: 'http',
    desired: { permission_mode: 'approval' },
    configured: { permission_mode: 'workspace-write', sandbox: 'workspace-write', approval_policy: 'on-request' },
  });

  function setupPersonal(policyResponse?: { status: number; body?: unknown }) {
    const connection = cuemeshClient.getConnectionRevision();
    const scope = { sessionId, agentId, connectionRevision: connection };
    let rev = 0;
    let puts = 0;
    vi.spyOn(platform, 'usesManagedCueMeshOrigin').mockReturnValue(true);
    vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue('http://127.0.0.1:4100');
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/policy')) {
        if (policyResponse) {
          return new Response(JSON.stringify(policyResponse.body ?? {}), { status: policyResponse.status });
        }
        if (init?.method === 'PUT') {
          puts++;
          rev = 1;
          return Response.json(rev1Policy());
        }
        return Response.json(rev === 0 ? rev0Policy() : rev1Policy());
      }
      if (url.endsWith('/accounts/me')) {
        return Response.json({
          account_id: 'default', subject_id: 'local-owner', roles: ['owner'],
          auth_method: 'loopback', scopes: ['*'],
        });
      }
      if (url.endsWith('/sessions')) {
        return Response.json({ sessions: [{ id: sessionId, agent_id: agentId, status: 'open' }] });
      }
      return policyFixtureResponse(url, init) ?? new Response('{}', { status: 404 });
    }));
    store.setState({
      activeThreadId: sessionId, activeAgentId: agentId, leadAgentId: agentId,
      threads: [personalThread()], composerText: 'hello first turn', composerVoiceMeta: null,
      draftsByThreadId: { [sessionId]: 'hello first turn' }, draftGeneration: 1,
      cuemeshAgents: [managedAgent as never], cuemeshRuntimes: [managedRuntime as never],
      modelCatalog: publishedCatalog('qa'), cuemeshOnline: true,
      liveRosterRevision: connection, bootstrapPhase: 'ready', runtimeChangePending: false,
      pendingModelWrite: null, pendingApprovalsBySession: {}, permissionMode: 'approval',
    });
    return { scope, connection, puts: () => puts };
  }

  afterEach(() => {
    useSessionPolicyStore.getState().clear();
  });

  it('admits the first send both when the shield read settles before timeline(limit=1) returns and when it stays pending', async () => {
    for (const settleBeforeTimeline of [true, false]) {
      const { scope, puts } = setupPersonal();
      useSessionPolicyStore.setState({
        state: { scope, status: 'loading', policy: null, choices: [], canSave: false, error: null },
        reviewRequest: null,
      });
      let resolveTimeline!: (val: unknown) => void;
      vi.spyOn(cuemeshClient, 'getPersonalTimeline').mockImplementation(() => new Promise(resolve => {
        resolveTimeline = resolve;
      }) as never);
      const start = vi.spyOn(cuemeshClient, 'startPersonalRun').mockResolvedValue({ ...run, session_id: sessionId });
      vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({ ...run, session_id: sessionId, status: 'completed' });

      const pending = submitDirectText(store.getState().sendPrompt);
      await vi.waitFor(() => expect(cuemeshClient.getPersonalTimeline).toHaveBeenCalledOnce());
      if (settleBeforeTimeline) {
        useSessionPolicyStore.setState({
          state: { scope, status: 'ready', policy: rev0Policy(), choices: ['approval', 'plan'], canSave: true, error: null },
          reviewRequest: null,
        });
      }
      resolveTimeline({
        session: { id: sessionId, agent_id: agentId, status: 'open' },
        total_messages: 0, has_more: false, messages: [],
      });
      await pending;

      expect(puts()).toBe(1);
      expect(start).toHaveBeenCalledOnce();
      vi.restoreAllMocks();
    }
  });

  it('admits the first send when a legacy 404 shield read settles during timeline(limit=1)', async () => {
    const { scope, puts } = setupPersonal({ status: 404 });
    useSessionPolicyStore.setState({
      state: { scope, status: 'loading', policy: null, choices: [], canSave: false, error: null },
      reviewRequest: null,
    });
    let resolveTimeline!: (val: unknown) => void;
    vi.spyOn(cuemeshClient, 'getPersonalTimeline').mockImplementation(() => new Promise(resolve => {
      resolveTimeline = resolve;
    }) as never);
    const start = vi.spyOn(cuemeshClient, 'startPersonalRun').mockResolvedValue({ ...run, session_id: sessionId });
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({ ...run, session_id: sessionId, status: 'completed' });

    const pending = submitDirectText(store.getState().sendPrompt);
    await vi.waitFor(() => expect(cuemeshClient.getPersonalTimeline).toHaveBeenCalledOnce());
    useSessionPolicyStore.setState({
      state: { scope, status: 'unsupported', policy: null, choices: [], canSave: false, error: 'legacy' },
      reviewRequest: null,
    });
    resolveTimeline({
      session: { id: sessionId, agent_id: agentId, status: 'open' },
      total_messages: 0, has_more: false, messages: [],
    });
    await pending;

    expect(puts()).toBe(0);
    expect(start).toHaveBeenCalledOnce();
  });

  it.each(['unavailable', 'revoked', 'conflict'] as const)(
    'does not relax prepareEmptyTimeline when prior policy state was %s',
    async (priorStatus) => {
      const { scope } = setupPersonal();
      useSessionPolicyStore.setState({
        state: { scope, status: priorStatus, policy: null, choices: [], canSave: false, error: priorStatus },
        reviewRequest: null,
      });
      let resolveTimeline!: (val: unknown) => void;
      vi.spyOn(cuemeshClient, 'getPersonalTimeline').mockImplementation(() => new Promise(resolve => {
        resolveTimeline = resolve;
      }) as never);
      const start = vi.spyOn(cuemeshClient, 'startPersonalRun').mockResolvedValue({ ...run, session_id: sessionId });

      const pending = submitDirectText(store.getState().sendPrompt);
      await vi.waitFor(() => expect(cuemeshClient.getPersonalTimeline).toHaveBeenCalledOnce());
      // Even if another observer writes rev-0 ready mid-flight, an error prior must stay blocked.
      useSessionPolicyStore.setState({
        state: { scope, status: 'ready', policy: rev0Policy(), choices: ['approval', 'plan'], canSave: true, error: null },
        reviewRequest: null,
      });
      resolveTimeline({
        session: { id: sessionId, agent_id: agentId, status: 'open' },
        total_messages: 0, has_more: false, messages: [],
      });
      await pending;

      expect(start).not.toHaveBeenCalled();
    },
  );

  it('aborts prepareEmptyTimeline on draft edits, session switch, permission update, and duplicate send', async () => {
    for (const mutation of ['edit', 'session', 'permission', 'duplicate'] as const) {
      const { scope } = setupPersonal();
      useSessionPolicyStore.setState({
        state: { scope, status: 'loading', policy: null, choices: [], canSave: false, error: null },
        reviewRequest: null,
      });
      let resolveTimeline!: (val: unknown) => void;
      vi.spyOn(cuemeshClient, 'getPersonalTimeline').mockImplementation(() => new Promise(resolve => {
        resolveTimeline = resolve;
      }) as never);
      const start = vi.spyOn(cuemeshClient, 'startPersonalRun').mockResolvedValue({ ...run, session_id: sessionId });
      vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({ ...run, session_id: sessionId, status: 'completed' });

      const first = submitDirectText(store.getState().sendPrompt);
      await vi.waitFor(() => expect(cuemeshClient.getPersonalTimeline).toHaveBeenCalledOnce());
      let second: Promise<void> | undefined;
      if (mutation === 'edit') {
        store.setState({ composerText: 'edited draft' });
      } else if (mutation === 'session') {
        store.setState({ activeThreadId: 'other-thread' });
      } else if (mutation === 'permission') {
        useSessionPolicyStore.setState({
          state: { scope, status: 'ready', policy: rev1Policy(), choices: ['approval', 'plan'], canSave: true, error: null },
          reviewRequest: null,
        });
      } else {
        second = submitDirectText(store.getState().sendPrompt);
      }
      resolveTimeline({
        session: { id: sessionId, agent_id: agentId, status: 'open' },
        total_messages: 0, has_more: false, messages: [],
      });
      await first;
      if (second) await second;

      if (mutation === 'duplicate') {
        expect(start).toHaveBeenCalledOnce();
      } else {
        expect(start).not.toHaveBeenCalled();
      }
      vi.restoreAllMocks();
    }
  });

  it('still blocks sendPrompt when prepareEmptyTimeline exits early on a non-empty timeline while policy remains loading', async () => {
    const { scope, puts } = setupPersonal();
    useSessionPolicyStore.setState({
      state: { scope, status: 'loading', policy: null, choices: [], canSave: false, error: null },
      reviewRequest: null,
    });
    vi.spyOn(cuemeshClient, 'getPersonalTimeline').mockResolvedValue({
      session: { id: sessionId, agent_id: agentId, status: 'open' },
      total_messages: 2, has_more: false, messages: [{ id: 'm1' }],
    } as never);
    const start = vi.spyOn(cuemeshClient, 'startPersonalRun').mockResolvedValue({ ...run, session_id: sessionId });
    const toast = vi.fn();
    vi.spyOn(store.getState(), 'showToast').mockImplementation(toast);

    await submitDirectText(store.getState().sendPrompt);

    expect(puts()).toBe(0);
    expect(start).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    expect(store.getState().composerText).toBe('hello first turn');
    expect(store.getState().threads[0].turns).toEqual([]);
  });
});
