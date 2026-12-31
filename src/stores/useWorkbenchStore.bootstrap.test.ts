import { publishedCatalog } from './modelCatalog.fixture';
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
  vi.spyOn(cuemeshClient, 'listRuns').mockResolvedValue([]);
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

  it.each([true, false])('limits unsent input to its original connection on refresh (same %s)', async same => {
    const revision = cuemeshClient.getConnectionRevision();
    useWorkbenchStore.setState({
      activeThreadId: null, activeAgentId: 'lead', composerText: 'written before discovery',
      pendingSkillIds: ['local-skill'], liveRosterRevision: same ? revision : revision + 1,
    });
    vi.mocked(cuemeshClient.listSessions).mockResolvedValue([session]);
    await useWorkbenchStore.getState().bootstrapEcosystem();
    const state = useWorkbenchStore.getState();
    expect(state.activeThreadId).toBe(session.id);
    expect(state.composerText).toBe('');
    expect(state.pendingSkillIds).toEqual([]);
    const local = state.threads.find(thread => thread.agentId === 'lead' && thread.isDraft);
    if (!same) {
      expect(local).toBeUndefined();
      expect(state.draftsByThreadId).toEqual({});
      expect(state.attachmentDrafts).toEqual({});
      return;
    }
    expect(local).toBeDefined();
    await state.navigateBack();
    expect(useWorkbenchStore.getState()).toMatchObject({
      activeThreadId: local!.id, composerText: 'written before discovery', pendingSkillIds: ['local-skill'],
    });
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
    expect(cuemeshClient.listSessionApprovals).toHaveBeenCalledExactlyOnceWith(session.id, expect.anything());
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
    expect(cuemeshClient.listSessionApprovals).toHaveBeenCalledWith(session.id, expect.anything());
  });

  it('refreshes the saved conversation catalog after the configured backend is restored', async () => {
    const agent = 'voxy-lead';
    const active = 'saved-work';
    localStorage.setItem(WORKBENCH_PREFS, JSON.stringify({ leadAgentId: agent, activeAgentId: agent }));
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Offline fixture'); }));
    vi.mocked(cuemeshClient.listAgents).mockResolvedValue([{ ...agents[0], id: agent }]);
    vi.mocked(cuemeshClient.listSessions).mockResolvedValue([{ ...session, id: active, agent_id: agent }]);
    vi.mocked(cuemeshClient.discoverModelCatalog).mockImplementation(async (_, sessionId) => ({
      ...catalog, currentModel: sessionId === active ? 'saved-model' : 'personal-model',
    }));
    useWorkbenchStore.setState({
      runtimeConfig: {
        backend: 'claude-code', agentName: 'Team', cuemeshUrl: '', dccMcpGatewayUrl: '',
        customDccEndpoints: [], independentMcpServers: [], autoScanLocalPorts: false,
      },
    });

    await useWorkbenchStore.getState().bootstrapEcosystem();
    expect(useWorkbenchStore.getState().activeThreadId).toBe(active);
    expect(cuemeshClient.discoverModelCatalog).toHaveBeenLastCalledWith(agent, active, 'claude-code');
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('saved-model');
  });

  it('restores failed run A from authoritative run receipts on cold reopen with identical prompts', async () => {
    const failedAt = '2026-12-31T03:00:00.000Z';
    vi.mocked(cuemeshClient.listSessions).mockResolvedValue([session]);
    vi.mocked(cuemeshClient.getSessionMessages).mockResolvedValue({
      messages: [
        { id: 'u-a', session_id: session.id, run_id: 'run-a', seq: 1, role: 'user', content: 'Inspect scene' },
        { id: 'a-a', session_id: session.id, run_id: 'run-a', seq: 2, role: 'assistant', content: 'Partial output' },
        { id: 'u-b', session_id: session.id, run_id: 'run-b', seq: 3, role: 'user', content: 'Inspect scene' },
        { id: 'a-b', session_id: session.id, run_id: 'run-b', seq: 4, role: 'assistant', content: 'Complete output' },
      ],
      event_cursor: 4,
    });
    vi.mocked(cuemeshClient.listRuns).mockResolvedValue([
      {
        id: 'run-a',
        session_id: session.id,
        status: 'failed',
        error: 'HTTP 429 rate_limit_exceeded Bearer secret-token',
        completed_at: failedAt,
      },
      {
        id: 'run-b',
        session_id: session.id,
        status: 'completed',
        completed_at: '2026-12-31T03:01:00.000Z',
      },
    ]);
    await useWorkbenchStore.getState().bootstrapEcosystem();
    const turns = useWorkbenchStore.getState().threads.find(thread => thread.id === session.id)?.turns ?? [];
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({
      runId: 'run-a',
      replyMarkdown: 'Partial output',
      errorText: 'HTTP 429 (rate_limit_exceeded)',
      failedAtMs: Date.parse(failedAt),
    });
    expect(turns[0].errorText).not.toContain('secret-token');
    expect(turns[1]).toMatchObject({
      runId: 'run-b',
      replyMarkdown: 'Complete output',
    });
    expect(turns[1].errorText).toBeUndefined();
    expect(turns[1].failedAtMs).toBeUndefined();
  });

  it('restores redacted failure from same-session trace cache when run receipts are unavailable', async () => {
    const failedAtMs = Date.parse('2026-12-31T03:00:00.000Z');
    localStorage.setItem('dcc_buddy_run_traces_v1', JSON.stringify({
      'run-a': {
        sessionId: session.id,
        thoughtDurationSec: '1.2',
        steps: [],
        errorText: 'HTTP 500 server_error private-token',
        failedAtMs,
      },
      'run-other': {
        sessionId: 'different-session',
        thoughtDurationSec: '0.5',
        steps: [],
        errorText: 'HTTP 500 server_error',
        failedAtMs,
      },
    }));
    vi.mocked(cuemeshClient.listSessions).mockResolvedValue([session]);
    vi.mocked(cuemeshClient.listRuns).mockRejectedValue(new Error('offline'));
    vi.mocked(cuemeshClient.getSessionMessages).mockResolvedValue({
      messages: [
        { id: 'u-a', session_id: session.id, run_id: 'run-a', seq: 1, role: 'user', content: 'Inspect scene' },
        { id: 'a-a', session_id: session.id, run_id: 'run-a', seq: 2, role: 'assistant', content: 'Partial output' },
        { id: 'u-x', session_id: session.id, run_id: 'run-other', seq: 3, role: 'user', content: 'Inspect scene' },
      ],
      event_cursor: 3,
    });
    await useWorkbenchStore.getState().bootstrapEcosystem();
    const turns = useWorkbenchStore.getState().threads.find(thread => thread.id === session.id)?.turns ?? [];
    expect(turns[0]).toMatchObject({
      runId: 'run-a',
      errorText: 'HTTP 500 (server_error)',
      failedAtMs,
    });
    expect(turns[0].errorText).not.toContain('private-token');
    expect(turns[1].errorText).toBeUndefined();
    expect(turns[1].failedAtMs).toBeUndefined();
  });

  it('does not expose the previous agent model while opening another assistant', async () => {
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Offline fixture'); }));
    useWorkbenchStore.setState({
      activeAgentId: 'lead', activeThreadId: 'previous', modelCatalog: publishedCatalog('lead-model'),
      composerText: 'lead draft', draftsByThreadId: { [session.id]: 'other draft' },
      threads: [{
        id: session.id, cuemeshSessionId: session.id, agentId: 'other', title: 'Work',
        turns: [], running: false, eventCursor: -1, updatedAt: session.updated_at,
      }, {
        id: 'previous', cuemeshSessionId: 'previous', agentId: 'lead', title: 'Lead',
        turns: [], running: false, eventCursor: -1, updatedAt: session.updated_at,
      }],
      refreshAutomations: vi.fn().mockResolvedValue(undefined),
    });
    vi.mocked(cuemeshClient.discoverModelCatalog).mockImplementation(async agent => publishedCatalog(agent + '-model'));
    const opening = useWorkbenchStore.getState().selectAgent('other');
    const pendingModel = useWorkbenchStore.getState().modelCatalog.currentModel;
    await opening;
    expect.soft(pendingModel).toBe('');
    expect.soft(useWorkbenchStore.getState().composerText).toBe('other draft');
    expect.soft(useWorkbenchStore.getState().draftsByThreadId.previous).toBe('lead draft');
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('other-model');
    await useWorkbenchStore.getState().selectAgent('lead');
    expect(useWorkbenchStore.getState().composerText).toBe('lead draft');
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('lead-model');
    expect(useWorkbenchStore.getState().draftsByThreadId[session.id]).toBe('other draft');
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
