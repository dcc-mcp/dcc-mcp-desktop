import { publishedCatalog } from './modelCatalog.fixture';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { policyOnlyFetch } from './sessionPolicy.fixture';
import { cuemeshClient, type CueMeshRunRecord } from '../api/cuemeshClient';
import { discoverLiveDccs } from '../api/workbenchCommands';
import type { WorkbenchThread } from '../types/workbench';
import { useWorkbenchStore } from './useWorkbenchStore';

vi.mock('../api/workbenchCommands', async (load) => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  discoverLiveDccs: vi.fn(),
  emitBuddyEvent: vi.fn(async () => true),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

const original = useWorkbenchStore.getState();
const read = useWorkbenchStore.getState;
const thread = (id: string): WorkbenchThread => ({
  id, agentId: 'voxy-lead', cuemeshSessionId: id, title: 'Fixture',
  turns: [], running: false, eventCursor: -1, updatedAt: '',
});
let attempt = 0;
let id: string;
const receipt = (runId: string, owner = id): CueMeshRunRecord => ({
  id: runId, session_id: owner, agent_id: 'voxy-lead', status: 'running',
});
const discover = vi.mocked(discoverLiveDccs);

function delayAdmission() {
  const entered = deferred<void>();
  const pending = deferred<CueMeshRunRecord>();
  const start = vi.spyOn(cuemeshClient, 'startSessionRun').mockImplementation(async () => {
    entered.resolve();
    return pending.promise;
  });
  return { start, entered: entered.promise, release: pending.resolve };
}

beforeEach(() => {
  id = 'slow-' + ++attempt;
  vi.stubGlobal('fetch', vi.fn(policyOnlyFetch));
  vi.spyOn(cuemeshClient, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(cuemeshClient, 'cancelRun').mockResolvedValue(undefined);
  vi.spyOn(cuemeshClient, 'watchSessionRun').mockImplementation(async ({ runId, sessionId }) =>
    ({ ...receipt(runId, sessionId), status: 'completed', output: 'completed' }));
  discover.mockReset().mockResolvedValue([]);
  useWorkbenchStore.setState({
    activeThreadId: id, threads: [thread(id), thread('other')], activeAgentId: 'voxy-lead',
    modelCatalog: publishedCatalog(),
    composerText: '', instances: [], autoFollowDccViewport: false,
    showToast: vi.fn(), refreshActiveLanes: vi.fn(async () => {}),
  });
});

afterEach(() => {
  useWorkbenchStore.setState(original, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('stopping a turn while waiting for its run ID', () => {
  it('withdraws before admission while inventory discovery is pending', async () => {
    const inventory = deferred<Awaited<ReturnType<typeof discoverLiveDccs>>>();
    discover.mockReturnValue(inventory.promise);
    const start = vi.spyOn(cuemeshClient, 'startSessionRun').mockResolvedValue(receipt('not-started'));
    const sending = read().sendPrompt('inspect');
    expect(discover).toHaveBeenCalledTimes(1);
    expect(read().threads[0].running).toBe(true);
    await read().cancelActiveRun();
    const stopped = !read().threads[0].running;
    inventory.resolve([]);
    await sending;
    expect(stopped).toBe(true);
    expect(start).not.toHaveBeenCalled();
    expect(cuemeshClient.cancelRun).not.toHaveBeenCalled();
    expect(read().threads[0].turns[0].streaming).toBe(false);
  });

  it('cancels exactly once on late admission even after a conversation switch', async () => {
    const hold = delayAdmission();
    const sending = read().sendPrompt('inspect');
    await hold.entered;
    expect(read().threads[0].activeRunId).toBeUndefined();
    await read().cancelActiveRun();
    await read().cancelActiveRun();
    expect(cuemeshClient.cancelRun).not.toHaveBeenCalled();
    useWorkbenchStore.setState({ activeThreadId: 'other' });
    hold.release(receipt('late'));
    await sending;
    expect(hold.start).toHaveBeenCalledTimes(1);
    expect(cuemeshClient.cancelRun).toHaveBeenCalledExactlyOnceWith('late');
    expect(cuemeshClient.watchSessionRun).not.toHaveBeenCalled();
    expect(read().threads[0].running).toBe(false);
    expect(read().activeThreadId).toBe('other');
  });

  it('keeps a second personal submission independent of the first stop', async () => {
    const room = 'personal_voxy-lead';
    const first = deferred<CueMeshRunRecord>();
    const ready = deferred<void>();
    const start = vi.spyOn(cuemeshClient, 'startPersonalRun').mockImplementationOnce(async () => {
      ready.resolve();
      return first.promise;
    }).mockResolvedValueOnce(receipt('second', room));
    vi.spyOn(cuemeshClient, 'getRun').mockResolvedValue({ ...receipt('first', room), status: 'cancelled' });
    useWorkbenchStore.setState({ threads: [thread(room)], activeThreadId: room });
    const old = read().sendPrompt('old question');
    await ready.promise;
    await read().cancelActiveRun();
    await read().sendPrompt('new question');
    first.resolve(receipt('first', room));
    await old;
    expect(start).toHaveBeenCalledTimes(2);
    expect(cuemeshClient.cancelRun).toHaveBeenCalledExactlyOnceWith('first');
    expect(cuemeshClient.watchSessionRun).toHaveBeenCalledTimes(1);
    expect(read().threads[0].turns[1]).toMatchObject({ runId: 'second', replyMarkdown: 'completed' });
  });

  it('does not retry submission or guess a run when the response is lost', async () => {
    const entered = deferred<void>();
    const answer = deferred<void>();
    const start = vi.spyOn(cuemeshClient, 'startSessionRun').mockImplementation(async () => {
      entered.resolve();
      await answer.promise;
      throw new Error('No response');
    });
    const sending = read().sendPrompt('inspect');
    await entered.promise;
    await read().cancelActiveRun();
    answer.resolve();
    await sending;
    expect(start).toHaveBeenCalledTimes(1);
    expect(cuemeshClient.cancelRun).not.toHaveBeenCalled();
    expect(read().threads[0].running).toBe(false);
    expect(read().showToast).toHaveBeenCalledTimes(2);
  });

  it.each(['missing session', 'wrong session', 'changed connection', 'wrong agent', 'bad ID'])('refuses %s in a late receipt', async mode => {
    let generation = 1;
    vi.spyOn(cuemeshClient, 'getConnectionRevision').mockImplementation(() => generation);
    const hold = delayAdmission();
    const sending = read().sendPrompt('inspect');
    await hold.entered;
    await read().cancelActiveRun();
    if (mode === 'changed connection') generation++;
    const result = receipt('uncertain');
    if (mode === 'missing session') delete result.session_id;
    if (mode === 'wrong session') result.session_id = 'other';
    if (mode === 'wrong agent') result.agent_id = 'foreign';
    if (mode === 'bad ID') result.id = '../foreign';
    hold.release(result);
    await sending;
    expect(cuemeshClient.cancelRun).not.toHaveBeenCalled();
    expect(cuemeshClient.watchSessionRun).not.toHaveBeenCalled();
    expect(read().threads[0].running).toBe(false);
    expect(read().showToast).toHaveBeenCalled();
  });
});
