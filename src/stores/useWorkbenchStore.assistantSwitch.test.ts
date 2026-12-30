import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import { unavailableSessionModels } from '../lib/sessionModels';
import type { SessionModelCatalog, WorkbenchThread } from '../types/workbench';
import { useWorkbenchStore } from './useWorkbenchStore';

describe('assistant switch and session model regressions', () => {
  const initialState = useWorkbenchStore.getState();

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useWorkbenchStore.setState(initialState, true);
  });

  beforeEach(() => {
    vi.stubGlobal('fetch', async () => { throw new Error('No live connections in this suite'); });
    useWorkbenchStore.setState({
      ...initialState,
      cuemeshOnline: true,
      activeThreadId: null,
      activeAgentId: 'voxy-lead',
      leadAgentId: 'voxy-lead',
      composerText: '',
      composerVoiceMeta: null,
      draftsByThreadId: {},
      voiceDraftsByThreadId: {},
      attachmentDrafts: {},
      pendingFiles: [],
      pendingImages: [],
      pendingFeedRefs: [],
      pendingThreadRefs: [],
      pendingDccRefs: [],
      pendingSkillIds: [],
      quotedSelection: null,
      navHistory: [],
      navHistoryIndex: -1,
      pendingModelWrite: null,
      runtimeChangePending: false,
      modelCatalogRequestId: 1,
      threads: [],
      cuemeshAgents: [
        {
          id: 'voxy-lead', name: 'Lead', provider: null, avatar: null, model: null,
          description: '', instructions: '', can_chat: true, available: true, enabled: true,
        },
        {
          id: 'codex', name: 'Codex', provider: 'openai', avatar: null, model: null,
          description: '', instructions: '', can_chat: true, available: true, enabled: true,
        },
      ],
      cuemeshRuntimes: [
        {
          agent_id: 'codex',
          available: true,
          entrypoints: { acp: { configured: true, available: true, protocol: 'codex-app-server' } },
        },
      ],
    });
  });

  it('preserves anonymous composer text and attachments into a local draft when selectThread switches', async () => {
    const existing: WorkbenchThread = {
      id: 'session-1',
      cuemeshSessionId: 'session-1',
      agentId: 'codex',
      title: 'Existing',
      isDraft: false,
      running: false,
      turns: [],
      eventCursor: 0,
      updatedAt: '2026-12-30T00:00:00Z',
    };
    vi.spyOn(cuemeshClient, 'getSessionMessages').mockResolvedValue({ messages: [], event_cursor: 0 } as never);
    vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(unavailableSessionModels());
    vi.spyOn(cuemeshClient, 'listSessionApprovals').mockResolvedValue([]);

    useWorkbenchStore.setState({
      threads: [existing],
      activeThreadId: null,
      activeAgentId: 'voxy-lead',
      composerText: 'unsent anonymous draft',
      pendingFiles: [{
        id: 'f1',
        name: 'note.txt',
        path: 'note.txt',
        relativePath: 'note.txt',
        ext: '.txt',
        sizeBytes: 4,
        language: 'plaintext',
      }],
    });

    await useWorkbenchStore.getState().selectThread('session-1', { focusComposer: true });

    const after = useWorkbenchStore.getState();
    const savedDraft = after.threads.find(t => t.isDraft);
    expect(after.activeThreadId).toBe('session-1');
    expect(after.composerText).toBe('');
    expect(savedDraft).toBeDefined();
    expect(after.draftsByThreadId[savedDraft!.id]).toBe('unsent anonymous draft');
    expect(after.attachmentDrafts[savedDraft!.id]?.files).toHaveLength(1);
    expect(after.navHistory.some(entry => entry.threadId === savedDraft!.id)).toBe(true);
  });

  it.each([true, false])('only dispatches a coding draft after its own catalog is confirmed (%s)', async confirmed => {
    const destination = 'ses_coding';
    const create = vi.spyOn(cuemeshClient, 'createSession').mockResolvedValue({
      id: destination, agent_id: 'codex', status: 'open', updated_at: '2026-12-30T01:00:00Z',
    });
    const waiting = unavailableSessionModels();
    // Exercise the client's scope issuance and validation; an unscoped catalog must never dispatch.
    vi.stubGlobal('fetch', async (url: string) => {
      if (!url.endsWith('/sessions/' + destination + '/acp-options')) throw new Error('Unexpected route');
      return Response.json({ sessionId: confirmed ? destination : 'other', agentId: 'codex', configOptions: [
        { id: 'model', category: 'model', currentValue: 'test-model', options: [{ value: 'test-model' }] },
      ] });
    });
    const catalog = vi.spyOn(cuemeshClient, 'discoverModelCatalog');
    const sendSpy = vi.spyOn(useWorkbenchStore.getState(), 'sendPrompt').mockResolvedValue();
    useWorkbenchStore.setState({ leadAgentId: 'codex', activeAgentId: 'codex', modelCatalog: waiting });

    const newId = await useWorkbenchStore.getState().dispatchCodingTaskFromPersonal({
      prompt: 'Fix the mesh',
      preserveDraft: true,
    });

    expect(create).toHaveBeenCalledOnce();
    expect(newId).toBe(destination);
    expect(catalog.mock.calls.some(([agent, id]) => agent === 'codex' && id === destination)).toBe(true);
    if (confirmed) {
      expect(sendSpy).toHaveBeenCalledExactlyOnceWith('Fix the mesh', undefined, { preservePendingInputs: true });
    } else {
      expect(sendSpy).not.toHaveBeenCalled();
      expect(useWorkbenchStore.getState().composerText).toBe('Fix the mesh');
    }
  });

  it('reloads the session catalog when an in-flight option write completes after switching away and back', async () => {
    const thread: WorkbenchThread = {
      id: 's-managed',
      cuemeshSessionId: 's-managed',
      agentId: 'codex',
      title: 'Codex',
      isDraft: false,
      running: false,
      turns: [],
      eventCursor: 0,
      updatedAt: '2026-12-30T00:00:00Z',
    };
    const initial: SessionModelCatalog = {
      source: 'acp_options',
      sessionManaged: true,
      modelConfigId: 'model',
      currentModel: 'gpt-5',
      models: [
        { value: 'gpt-5', label: 'GPT-5' },
        { value: 'gpt-5-mini', label: 'GPT-5 Mini' },
      ],
      efforts: [],
      currentEffort: '',
      tiers: ['standard'],
      currentTier: 'standard',
    };
    const reloaded: SessionModelCatalog = { ...initial, currentModel: 'gpt-5-mini' };

    vi.spyOn(cuemeshClient, 'isCurrentModelCatalog').mockReturnValue(true);
    let resolveWrite!: (value: { catalog: SessionModelCatalog; resolvedDefault: boolean }) => void;
    vi.spyOn(cuemeshClient, 'changeSessionChoice').mockReturnValue(new Promise(resolve => {
      resolveWrite = resolve;
    }));
    const discoverSpy = vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(reloaded);

    useWorkbenchStore.setState({
      threads: [thread],
      activeThreadId: thread.id,
      activeAgentId: thread.agentId,
      modelCatalog: initial,
      modelCatalogRequestId: 5,
    });

    const pending = useWorkbenchStore.getState().selectModelOption('gpt-5-mini');
    // Simulate switching away and back (request id bumped while write is in flight).
    useWorkbenchStore.setState({ modelCatalogRequestId: 7, activeThreadId: thread.id, activeAgentId: thread.agentId });
    resolveWrite({ catalog: reloaded, resolvedDefault: false });
    await pending;
    await Promise.resolve();
    await Promise.resolve();

    expect(discoverSpy.mock.calls.map(([agent, session, backend]) => [agent, session, backend]))
      .toEqual([['codex', 's-managed', 'codex']]);
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('gpt-5-mini');
  });

  it('clears personalPlaceholder once syncPersonalTimeline confirms the personal session', async () => {
    const personal: WorkbenchThread = {
      id: 'personal_voxy-lead',
      cuemeshSessionId: 'personal_voxy-lead',
      agentId: 'voxy-lead',
      title: 'Lead',
      personalPlaceholder: true,
      running: false,
      turns: [],
      eventCursor: 0,
      updatedAt: '2026-12-30T00:00:00Z',
    };
    vi.spyOn(cuemeshClient, 'getPersonalTimeline').mockResolvedValue({
      session: {
        id: 'personal_voxy-lead',
        agent_id: 'voxy-lead',
        status: 'open',
        updated_at: '2026-12-30T01:00:00Z',
      },
      messages: [],
      total_messages: 0,
      earliest_seq: 0,
      event_cursor: 0,
      episodes: [],
    } as never);
    vi.spyOn(cuemeshClient, 'listPersonalLanes').mockResolvedValue({ active: [], recent: [] });

    useWorkbenchStore.setState({
      threads: [personal],
      personalTotalMessages: 0,
      personalEpisodes: [],
      personalMemoryGauge: null,
      activeLanes: [],
    });

    await useWorkbenchStore.getState().syncPersonalTimeline();

    const updated = useWorkbenchStore.getState().threads.find(t => t.id === 'personal_voxy-lead');
    expect(updated?.personalPlaceholder).toBe(false);
  });
});
