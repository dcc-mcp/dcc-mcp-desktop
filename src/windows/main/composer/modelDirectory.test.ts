import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { ownerKey } from '../../../stores/engineSelection';
import { ModelDirectory, modelPreview, selectDestinationModel, warmTargets } from './modelDirectory';

const snapshot = (agent = 'codex') => ({
  agent_id: agent, provider: 'codex-app-server', models: [
    { value: 'one', label: 'First' }, { value: 'two', label: 'Second', disabled: true },
  ], current_model: 'one', private: 'not for storage',
});
const storage = new Map<string, string>();
const initial = useWorkbenchStore.getState();
beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: (key: string, text: string) => storage.set(key, text) });
});
afterEach(() => {
  useWorkbenchStore.setState(initial, true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function client() {
  return {
    getConnectionRevision: vi.fn(() => 1),
    getDisplayAccountScope: vi.fn(async () => ({ revision: 1, account: 'one', userId: 'owner' })),
    browseModels: vi.fn(async (): Promise<unknown> => snapshot()),
  };
}

it('rejects mixed engines, missing rows, unselectable defaults and duplicate model identifiers', () => {
  const read = (value: unknown) => modelPreview(value, 'codex', 'codex');
  for (const value of [null, snapshot('other'), { ...snapshot(), provider: 'claude-cli' },
    { ...snapshot(), models: [] }, { ...snapshot(), models: [null] }, { ...snapshot(), models: [{ value: 'one' }] },
    { ...snapshot(), models: [...snapshot().models, ...snapshot().models] }]) expect(read(value)).toBeUndefined();
  expect(read({ ...snapshot(), current_model: 'two' })?.current).toBeUndefined();
  expect(read(snapshot())).toEqual({ current: 'one', models: snapshot().models });
});

it('coalesces reads, restores the last display synchronously after account validation and retains it on failure', async () => {
  const api = client();
  const first = new ModelDirectory(api);
  const paint = vi.fn();
  const stop = first.subscribe(paint);
  const load = () => first.load(1, 'codex', 'codex');
  await Promise.all([load(), load(), load()]);
  await load();
  expect(api.browseModels).toHaveBeenCalledTimes(1);
  expect(paint).toHaveBeenCalledTimes(2);
  stop();
  expect([...storage.values()].join('')).not.toContain('not for storage');
  const next = new ModelDirectory(api);
  let reject!: () => void;
  api.browseModels.mockImplementationOnce(() => new Promise((_, fail) => { reject = () => fail(new Error('offline')); }));
  const pending = next.load(1, 'codex', 'codex');
  await Promise.resolve();
  expect(next.read(1, 'codex', 'codex')).toMatchObject({ pending: true, cached: true, current: 'one' });
  reject();
  await pending;
  expect(next.read(1, 'codex', 'codex')).toMatchObject({ error: true, cached: true, current: 'one' });
  await next.load(1, 'codex', 'codex', true);
  expect(next.read(1, 'codex', 'codex')?.error).toBeUndefined();
  expect(api.browseModels).toHaveBeenLastCalledWith('codex', true);
});

it('issues a forced provider refresh during a background warm-up without duplicating forced reads', async () => {
  const api = client();
  const directory = new ModelDirectory(api);
  const release: Array<() => void> = [];
  api.browseModels.mockImplementation((async (...args: unknown[]) => {
    const refresh = args[1] === true;
    if (refresh) return snapshot();
    await new Promise<void>(resolve => release.push(resolve));
    return { ...snapshot(), models: [{ value: 'warm', label: 'Warm' }], current_model: 'warm' };
  }) as typeof api.browseModels);
  const warm = directory.load(1, 'codex', 'codex');
  const redundant = directory.load(1, 'codex', 'codex');
  await vi.waitFor(() => expect(release).toHaveLength(1));
  const forced = directory.load(1, 'codex', 'codex', true);
  const duplicate = directory.load(1, 'codex', 'codex', true);
  await Promise.all([forced, duplicate]);
  expect(api.browseModels.mock.calls.map((call: unknown[]) => call[1])).toEqual([false, true]);
  expect(directory.read(1, 'codex', 'codex')).toMatchObject({ current: 'one' });
  expect(directory.read(1, 'codex', 'codex')?.error).toBeFalsy();
  release[0]();
  await Promise.all([warm, redundant]);
  // A late background warm-up must never overwrite the user's forced provider read.
  expect(directory.read(1, 'codex', 'codex')).toMatchObject({ current: 'one' });
  await directory.load(1, 'codex', 'codex', true);
  expect(api.browseModels).toHaveBeenLastCalledWith('codex', true);
  expect(api.browseModels).toHaveBeenCalledTimes(3);
});

it.each([false, true])('isolates slow background reads by registration (reject: %s)', async reject => {
  const api = client();
  const directory = new ModelDirectory(api);
  let finishWarm!: () => void;
  let finishOther!: () => void;
  let finishForce!: () => void;
  api.browseModels.mockImplementation((agent?: string, refresh?: boolean) => new Promise((resolve, fail) => {
    if (agent === 'assistant') finishOther = () => resolve({ ...snapshot('assistant'), provider: 'claude-cli' });
    else if (refresh) finishForce = () => resolve(snapshot());
    else finishWarm = () => reject ? fail(new Error('late')) :
      resolve({ ...snapshot(), models: [{ value: 'warm', label: 'Warm' }], current_model: 'warm' });
  }));
  const warm = directory.load(1, 'codex', 'codex');
  const other = directory.load(1, 'assistant', 'claude-code');
  await vi.waitFor(() => expect(finishWarm && finishOther).toBeTypeOf('function'));
  const forced = directory.load(1, 'codex', 'codex', true);
  await vi.waitFor(() => expect(finishForce).toBeTypeOf('function'));
  finishOther();
  await other;
  expect(directory.read(1, 'assistant', 'claude-code')).toMatchObject({ current: 'one' });
  expect(directory.read(1, 'assistant', 'claude-code')?.pending).toBeUndefined();
  finishForce();
  await forced;
  // Let the task completely settle before the superseded provider replies.
  await new Promise(resolve => setTimeout(resolve, 10));
  finishWarm();
  await warm;
  expect(directory.read(1, 'codex', 'codex')).toMatchObject({ current: 'one' });
  expect(directory.read(1, 'codex', 'codex')?.error).toBeUndefined();
});

it('restores all eligible lists after one account check without waiting for live provider slots', async () => {
  const api = client();
  const saved = new ModelDirectory(api);
  await saved.load(1, 'codex', 'codex');
  api.browseModels.mockResolvedValue({ ...snapshot('assistant'), provider: 'claude-cli' });
  await saved.load(1, 'assistant', 'claude-code');
  api.browseModels.mockClear();
  api.getDisplayAccountScope.mockClear();
  const next = new ModelDirectory(api);
  const targets: [string, string][] = [['codex', 'codex'], ['assistant', 'claude-code']];
  const restoring = next.restore(1, targets);
  expect(next.read(1, 'assistant', 'claude-code')).toBeUndefined();
  await restoring;
  expect(api.getDisplayAccountScope).toHaveBeenCalledOnce();
  expect(api.browseModels).not.toHaveBeenCalled();
  for (const [agent, kind] of targets) {
    expect(next.read(1, agent, kind)).toMatchObject({ cached: true, current: 'one', models: snapshot().models });
  }
  await next.load(1, 'assistant', 'claude-code');
  expect(api.browseModels).toHaveBeenCalledOnce();
  await next.restore(1, targets);
  expect(next.read(1, 'assistant', 'claude-code')?.cached).toBeUndefined();
});

it('skips cached lists on a different account, changed connection or expired snapshot', async () => {
  const api = client();
  await new ModelDirectory(api).load(1, 'codex', 'codex');
  const next = new ModelDirectory(api);
  const restore = () => next.restore(1, [['codex', 'codex']]);
  api.getDisplayAccountScope.mockResolvedValueOnce({ revision: 1, account: 'other', userId: 'other' });
  await restore();
  expect(next.read(1, 'codex', 'codex')).toBeUndefined();
  const stale = restore();
  api.getConnectionRevision.mockReturnValue(2);
  await stale;
  expect(next.read(1, 'codex', 'codex')).toBeUndefined();
  api.getConnectionRevision.mockReturnValue(1);
  for (const [key, payload] of storage) storage.set(key, JSON.stringify({ ...JSON.parse(payload), at: 1 }));
  await restore();
  expect(next.read(1, 'codex', 'codex')).toBeUndefined();
});

it('previews a pending local registration without waiting for availability or probing remote aliases', () => {
  const agent = { id: 'workbuddy', available: false, available_pending: true, can_chat: true,
    name: 'Local', description: '', instructions: '', provider: null, avatar: null, model: null };
  const acp = { protocol: 'acp', transport: 'command', configured: true, available: false };
  const runtime = { agent_id: agent.id, type: 'workbuddy', entrypoints: { acp } };
  const list = (entry = runtime) => warmTargets('lead', 'codex', [agent], [entry]);
  expect(list()).toEqual([['workbuddy', 'workbuddy']]);
  expect(list({ ...runtime, entrypoints: { acp: { ...acp, transport: 'endpoint' } } })).toEqual([]);
  expect(list({ ...runtime, entrypoints: { acp: { ...acp, configured: false } } })).toEqual([]);
  expect(warmTargets('lead', 'codex', [agent, agent], [runtime])).toEqual([]);
  expect(warmTargets('lead', 'codex', [{ ...agent, available_pending: false }], [runtime])).toEqual([]);
  expect(warmTargets('lead', 'codex', [agent], [{ ...runtime, access_mode: 'disabled' }])).toEqual([]);
});

it('never shows a stale response or a cached list belonging to another account', async () => {
  const api = client();
  await new ModelDirectory(api).load(1, 'codex', 'codex');
  api.getDisplayAccountScope.mockResolvedValue({ revision: 1, account: 'different', userId: 'another' });
  api.browseModels.mockImplementation(async () => { api.getConnectionRevision.mockReturnValue(2); return snapshot(); });
  const catalog = new ModelDirectory(api);
  await catalog.load(1, 'codex', 'codex');
  expect(catalog.read(2, 'codex', 'codex')).toBeUndefined();
  expect(catalog.read(1, 'codex', 'codex')?.models).toEqual([]);
  await catalog.load(1, 'codex', 'codex');
  await catalog.load(2, 'codex', 'codex');
  expect(catalog.read(2, 'codex', 'codex')?.error).toBe(true);
});

it('selects the requested model only after verifying the new session and reading its receipt', async () => {
  const scope = cuemeshClient.getConnectionRevision();
  const select = vi.fn(async (model: string) => {
    useWorkbenchStore.setState(s => ({ modelCatalog: { ...s.modelCatalog, currentModel: model } }));
  });
  const thread = { id: 'one', cuemeshSessionId: 'one', agentId: 'codex', running: false, title: 'test', updatedAt: '', turns: [], eventCursor: 0 };
  useWorkbenchStore.setState({ activeThreadId: thread.id, activeAgentId: thread.agentId, threads: [thread],
    cuemeshOnline: true, selectModelOption: select, modelCatalog: { ...initial.modelCatalog, models: [], currentModel: '' } });
  const destination = { agentId: 'codex', threadId: 'one', sessionId: 'one', connection: scope };
  const [choice, disabled] = snapshot().models;
  const token = { owner: ownerKey(destination), model: choice };
  useWorkbenchStore.setState({ pendingDestinationModel: token });
  const pending = selectDestinationModel(destination, choice);
  expect(select).not.toHaveBeenCalled();
  useWorkbenchStore.setState(s => ({ modelCatalog: { ...s.modelCatalog, models: snapshot().models } }));
  expect(await pending).toBe(true);
  expect(await selectDestinationModel(destination, choice)).toBe(true);
  expect(await selectDestinationModel(destination, { ...choice })).toBe(false);
  useWorkbenchStore.setState({ pendingDestinationModel: { ...token, model: disabled } });
  expect(await selectDestinationModel(destination, disabled)).toBe(false);
  useWorkbenchStore.setState({ pendingDestinationModel: token });
  expect(await selectDestinationModel({ ...destination, agentId: 'different' }, choice)).toBe(false);
  expect(await selectDestinationModel({ ...destination, connection: scope + 1 }, choice)).toBe(false);
  expect(await selectDestinationModel({ ...destination, sessionId: 'other' }, choice)).toBe(false);
  expect(await selectDestinationModel({ ...destination, threadId: 'other' }, choice)).toBe(false);
  const other = { ...thread, id: 'two', cuemeshSessionId: 'two' };
  useWorkbenchStore.setState({ activeThreadId: 'two', threads: [thread, other] });
  expect(await selectDestinationModel(destination, choice)).toBe(false);
  expect(select).toHaveBeenCalledExactlyOnceWith('one');
});
