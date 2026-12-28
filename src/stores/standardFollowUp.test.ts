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
