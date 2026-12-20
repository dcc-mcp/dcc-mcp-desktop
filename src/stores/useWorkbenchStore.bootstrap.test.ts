import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import { getEcosystemStatus, invokeNativeListBotBindings, scanLocalAgents } from '../api/workbenchCommands';
import { WORKBENCH_PREFS } from '../lib/companionPreferences';
import type { CueMeshAgentProfile } from '../types/workbench';
import { useWorkbenchStore } from './useWorkbenchStore';

vi.mock('../api/workbenchCommands', async load => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  getEcosystemStatus: vi.fn().mockResolvedValue(null),
  scanLocalAgents: vi.fn().mockResolvedValue([]),
  invokeNativeListBotBindings: vi.fn().mockResolvedValue(null),
}));
vi.mock('../lib/stagedRefresh', () => ({
  runStages: vi.fn().mockResolvedValue(undefined),
  deferToIdle: vi.fn(),
}));

const initial = useWorkbenchStore.getState();
const agents = ['lead', 'other'].map(id => ({
  id, name: id, can_chat: true,
})) as CueMeshAgentProfile[];
const session = { id: 'saved-other', agent_id: 'other', updated_at: '2026-01-01T00:00:00Z' };
const catalog = { ...initial.modelCatalog, models: [{ value: 'test', label: 'Test' }] };

beforeEach(() => {
  vi.mocked(getEcosystemStatus).mockResolvedValue(null);
  vi.mocked(scanLocalAgents).mockResolvedValue([]);
  vi.mocked(invokeNativeListBotBindings).mockResolvedValue(null);
  const cache = new Map([[WORKBENCH_PREFS, JSON.stringify({ leadAgentId: 'lead', activeAgentId: 'other' })]]);
  const storage = {
    getItem: (key: string) => cache.get(key) ?? null,
    setItem: (key: string, value: string) => { cache.set(key, value); },
    removeItem: (key: string) => { cache.delete(key); },
  };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { localStorage: storage });
  vi.spyOn(cuemeshClient, 'getRuntime').mockResolvedValue({} as never);
  vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue(agents);
  vi.spyOn(cuemeshClient, 'listRuntimes').mockResolvedValue({ runtimes: [], installedCommands: [], inventory: { probes: [], installed: [], pending: false } });
  vi.spyOn(cuemeshClient, 'listSessions').mockResolvedValue([]);
  vi.spyOn(cuemeshClient, 'listBotBindings').mockResolvedValue([]);
  vi.spyOn(cuemeshClient, 'listBots').mockResolvedValue([]);
  vi.spyOn(cuemeshClient, 'getPersonalTimeline').mockResolvedValue(null);
  vi.spyOn(cuemeshClient, 'getSessionMessages').mockResolvedValue({
    messages: [{ id: 'message', role: 'user', content: 'Saved question' }], event_cursor: 42,
  });
  vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(catalog);
  vi.spyOn(cuemeshClient, 'listSessionApprovals').mockResolvedValue([]);
});

afterEach(() => {
  useWorkbenchStore.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('bootstrap with a different active assistant', () => {
  it.each(['no saved session', 'session listing fails'])('discovers a non-null catalog when %s', async path => {
    if (path === 'session listing fails') vi.mocked(cuemeshClient.listSessions).mockRejectedValue(new Error('offline'));
    await useWorkbenchStore.getState().bootstrapEcosystem();
    const state = useWorkbenchStore.getState();
    expect(state).toMatchObject({ leadAgentId: 'lead', activeAgentId: 'other', activeThreadId: null, cuemeshOnline: true });
    expect(state.modelCatalog).toBe(catalog);
    expect(cuemeshClient.discoverModelCatalog).toHaveBeenCalledWith('other', undefined);
    expect(cuemeshClient.getSessionMessages).not.toHaveBeenCalled();
    expect(cuemeshClient.listSessionApprovals).not.toHaveBeenCalled();
  });

  it('loads the selected history and approvals before presenting the restored session', async () => {
    vi.mocked(cuemeshClient.listSessions).mockResolvedValue([session]);
    await useWorkbenchStore.getState().bootstrapEcosystem();
    const state = useWorkbenchStore.getState();
    expect(state.activeThreadId).toBe(session.id);
    expect(state.threads.find(thread => thread.id === session.id)).toMatchObject({
      historyLoaded: true, eventCursor: 42, turns: [{ userText: 'Saved question', agentId: 'other' }],
    });
    expect(cuemeshClient.getSessionMessages).toHaveBeenCalledWith(session.id);
    expect(cuemeshClient.discoverModelCatalog).toHaveBeenCalledWith('other', session.id);
    expect(cuemeshClient.listSessionApprovals).toHaveBeenCalledExactlyOnceWith(session.id);
  });

  it('keeps the preferred personal session active when no saved session exists', async () => {
    vi.mocked(cuemeshClient.listAgents).mockResolvedValue([
      { id: 'voxy-lead', name: 'DCC Buddy', can_chat: true },
    ] as CueMeshAgentProfile[]);
    const cache = JSON.stringify({ leadAgentId: 'voxy-lead', activeAgentId: 'voxy-lead' });
    vi.stubGlobal('localStorage', {
      getItem: () => cache,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    vi.stubGlobal('window', { localStorage });

    await useWorkbenchStore.getState().bootstrapEcosystem();

    expect(useWorkbenchStore.getState().activeThreadId).toBe('personal_voxy-lead');
    expect(cuemeshClient.discoverModelCatalog).toHaveBeenCalledWith('voxy-lead', 'personal_voxy-lead');
  });

  it('keeps history retryable when its fetch fails without losing assistant selection', async () => {
    vi.mocked(cuemeshClient.listSessions).mockResolvedValue([session]);
    vi.mocked(cuemeshClient.getSessionMessages).mockRejectedValue(new Error('unavailable'));
    await useWorkbenchStore.getState().bootstrapEcosystem();
    expect(useWorkbenchStore.getState().threads.find(thread => thread.id === session.id)).toMatchObject({ historyLoaded: false, turns: [] });
    expect(useWorkbenchStore.getState().modelCatalog).toBe(catalog);
    expect(cuemeshClient.listSessionApprovals).toHaveBeenCalledWith(session.id);
  });

  it('preserves a newer catalog when discovery completes late', async () => {
    vi.mocked(cuemeshClient.discoverModelCatalog).mockImplementation(async () => {
      useWorkbenchStore.setState(state => ({ modelCatalogRequestId: state.modelCatalogRequestId + 1 }));
      return catalog;
    });
    await useWorkbenchStore.getState().bootstrapEcosystem();
    expect(useWorkbenchStore.getState().modelCatalog).toBe(initial.modelCatalog);
  });
});
