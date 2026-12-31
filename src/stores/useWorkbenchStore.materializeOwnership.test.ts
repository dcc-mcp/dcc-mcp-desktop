import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import { engineOwner, ownerKey } from './engineSelection';
import { useExternalSessionsStore } from './useExternalSessionsStore';
import { useWorkbenchStore } from './useWorkbenchStore';

const initialState = useWorkbenchStore.getState();
const initialExternalState = useExternalSessionsStore.getState();

function blankCatalog() {
  return {
    source: 'default' as const,
    models: [],
    efforts: [],
    tiers: [],
    currentModel: '',
    currentEffort: '',
    currentTier: '',
  };
}

function draftThread(id: string) {
  return {
    id,
    cuemeshSessionId: id,
    isDraft: true as const,
    agentId: 'lead',
    title: 'New chat',
    turns: [],
    running: false,
    eventCursor: -1,
    updatedAt: '2026-12-21T04:00:00Z',
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
});

afterEach(() => {
  useWorkbenchStore.setState(initialState, true);
  useExternalSessionsStore.setState(initialExternalState, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('materializeDraftThread concurrency ownership', () => {
  it('moves unsent text to the new session before the engine advertises its options', async () => {
    const draft = draftThread('draft:lead');
    vi.spyOn(cuemeshClient, 'createSession').mockResolvedValue({
      id: 'ses_created', agent_id: draft.agentId, status: 'open', updated_at: draft.updatedAt,
    });
    vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(blankCatalog());
    useWorkbenchStore.setState({
      activeThreadId: draft.id, activeAgentId: draft.agentId, threads: [draft], modelCatalog: blankCatalog(),
      composerText: 'draft text', draftsByThreadId: { [draft.id]: 'draft text', other: 'keep' },
    });
    expect(await useWorkbenchStore.getState().materializeDraftThread(draft.id)).toBe('ses_created');
    expect(useWorkbenchStore.getState().draftsByThreadId).toEqual({ ses_created: 'draft text', other: 'keep' });
  });

  it('preserves an unmanaged draft and a preview selection made during creation', async () => {
    const draft = draftThread('draft:lead');
    const model = { value: 'selected', label: 'Selected' };
    const voice = { inputModality: 'voice_dictation' as const, possibleHomophones: true };
    const receipt = { id: 'ses_waiting', agent_id: 'lead', status: 'open' as const, updated_at: draft.updatedAt };
    let finish!: (session: typeof receipt) => void;
    const create = vi.spyOn(cuemeshClient, 'createSession').mockImplementation(() =>
      new Promise(resolve => { finish = resolve; }));
    vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue({ ...blankCatalog(), models: [model] });
    useWorkbenchStore.setState({
      leadAgentId: 'lead', activeAgentId: 'lead', activeThreadId: draft.id, threads: [draft],
      modelCatalog: blankCatalog(), composerText: 'unsent', draftsByThreadId: { [draft.id]: 'unsent' },
      voiceDraftsByThreadId: { [draft.id]: voice }, composerRevision: { [draft.id]: 7 },
      navHistory: [{ railView: 'home', threadId: draft.id }], showToast: vi.fn(),
    });
    const { materializeDraftThread } = useWorkbenchStore.getState();
    const opening = materializeDraftThread(draft.id);
    const key = (thread: typeof initialState.threads[number]) =>
      ownerKey(engineOwner(thread, 'lead', cuemeshClient.getConnectionRevision()));
    useWorkbenchStore.setState({ pendingDestinationModel: { model, owner: key(draft) } });
    const choosing = materializeDraftThread(draft.id, model);
    finish(receipt);
    expect(await Promise.all([opening, choosing])).toEqual([receipt.id, receipt.id]);
    const state = useWorkbenchStore.getState();
    expect(create).toHaveBeenCalledOnce();
    expect(state.pendingDestinationModel).toEqual({ model, owner: key(state.threads[0]) });
    expect(state.composerText).toBe('unsent');
    expect(state.draftsByThreadId).toEqual({ [receipt.id]: 'unsent' });
    expect(state.voiceDraftsByThreadId).toEqual({ [receipt.id]: voice });
    expect(state.composerRevision).toEqual({ [receipt.id]: 7 });
    expect(state.navHistory).toEqual([{ railView: 'home', threadId: receipt.id }]);
  });

  it.each([false, true])('ignores a preview response after navigation, including a return to the draft (%s)', async back => {
    const draft = draftThread('draft:lead');
    const next = draftThread('draft:other');
    vi.spyOn(cuemeshClient, 'createSession').mockResolvedValue({
      id: 'ses_late', agent_id: draft.agentId, status: 'open', updated_at: draft.updatedAt,
    });
    const discover = vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(blankCatalog());
    const draftsByThreadId = { [draft.id]: 'first', [next.id]: 'second' };
    useWorkbenchStore.setState({ activeThreadId: draft.id, activeAgentId: draft.agentId, threads: [draft, next],
      modelCatalog: blankCatalog(), composerText: 'first', draftsByThreadId });
    const model = { value: 'one', label: 'One' };
    const owner = ownerKey(engineOwner(draft, draft.agentId, cuemeshClient.getConnectionRevision()));
    useWorkbenchStore.setState({ pendingDestinationModel: { owner, model } });
    const pending = useWorkbenchStore.getState().materializeDraftThread(draft.id, model);
    useWorkbenchStore.setState({ activeThreadId: next.id, composerText: 'second' });
    if (back) useWorkbenchStore.setState({ activeThreadId: draft.id, composerText: 'first' });
    expect(await pending).toBeNull();
    expect(cuemeshClient.createSession).toHaveBeenCalledOnce();
    expect(discover).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState()).toMatchObject({
      activeThreadId: back ? draft.id : next.id, threads: [draft, next], draftsByThreadId, composerText: back ? 'first' : 'second',
    });
  });

  it.each(['unsupported', 'existing', 'foreign', 'closed', 'missing status'] as const)(
    'leaves the draft in place when a preview has no verified new session (%s)', async reason => {
      const draft = draftThread('draft:lead');
      const previous = { ...draftThread('personal_lead'), isDraft: false, title: 'Previous chat' };
      const create = vi.spyOn(cuemeshClient, 'createSession');
      if (reason === 'unsupported') create.mockRejectedValue(new Error('CueMesh HTTP 404 (/api/v1/sessions)'));
      else create.mockResolvedValue({
        id: reason === 'existing' ? previous.id : 'ses_other', agent_id: 'lead', updated_at: draft.updatedAt,
        ...(reason !== 'missing status' && { status: reason === 'closed' ? 'closed' : 'open' }),
        ...(reason === 'foreign' && { account_id: 'another' }),
      });
      vi.spyOn(cuemeshClient, 'getDisplayAccountScope').mockResolvedValue({
        revision: cuemeshClient.getConnectionRevision(), account: 'local', userId: 'account-owner',
      });
      const discover = vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(blankCatalog());
      useWorkbenchStore.setState({
        leadAgentId: 'lead', activeAgentId: 'lead', activeThreadId: draft.id, threads: [draft, previous],
        modelCatalog: blankCatalog(), composerText: 'unsent', draftsByThreadId: { [draft.id]: 'unsent' }, showToast: vi.fn(),
      });
      const model = { value: 'one', label: 'One' };
      const owner = ownerKey(engineOwner(draft, draft.agentId, cuemeshClient.getConnectionRevision()));
      useWorkbenchStore.setState({ pendingDestinationModel: { owner, model } });
      const id = await useWorkbenchStore.getState().materializeDraftThread(draft.id, model);
      expect(create).toHaveBeenCalledOnce();
      expect(id).toBeNull();
      expect(discover).not.toHaveBeenCalled();
      expect(useWorkbenchStore.getState()).toMatchObject({
        activeThreadId: draft.id, threads: [draft, previous], composerText: 'unsent', draftsByThreadId: { [draft.id]: 'unsent' },
      });
    },
  );

  it.each(['unmanaged', 'pending'] as const)('moves an inactive %s draft when creation finishes', async source => {
    const draft = draftThread('draft:lead');
    const other = { ...draftThread('draft:other'), agentId: 'other' };
    let complete!: (session: Awaited<ReturnType<typeof cuemeshClient.createSession>>) => void;
    vi.spyOn(cuemeshClient, 'createSession').mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(blankCatalog());
    vi.spyOn(cuemeshClient, 'getSessionMessages').mockResolvedValue({ messages: [], event_cursor: 0 });
    vi.spyOn(cuemeshClient, 'listSessionApprovals').mockResolvedValue([]);
    useWorkbenchStore.setState({
      activeThreadId: draft.id, activeAgentId: draft.agentId, threads: [draft, other],
      navHistory: [{ railView: 'home', threadId: draft.id }], navHistoryIndex: 0,
      modelCatalog: source === 'pending' ? blankCatalog() : { ...blankCatalog(), source: 'run_options' },
    });
    const work = useWorkbenchStore.getState().materializeDraftThread(draft.id);
    useWorkbenchStore.getState().setComposerText('belongs to the source');
    await useWorkbenchStore.getState().selectThread(other.id);
    useWorkbenchStore.getState().setComposerText('different note');
    complete({ id: 'new-chat', agent_id: draft.agentId, updated_at: draft.updatedAt });
    expect(await work).toBe('new-chat');
    const after = useWorkbenchStore.getState();
    expect(after.activeThreadId).toBe(other.id);
    expect(after.composerText).toBe('different note');
    expect(after.draftsByThreadId[draft.id]).toBeUndefined();
    expect(after.draftsByThreadId['new-chat']).toBe('belongs to the source');
    expect(after.navHistory[0].threadId).toBe('new-chat');
    await after.navigateBack();
    expect(useWorkbenchStore.getState()).toMatchObject({ activeThreadId: 'new-chat', composerText: 'belongs to the source' });
  });

  it.each(['closed', 'reused', 'reassigned'])('does not move local input to a %s receipt', async scenario => {
    const draft = draftThread('draft:lead');
    const peer = { ...draftThread('peer'), isDraft: false, agentId: 'other' };
    vi.spyOn(cuemeshClient, 'createSession').mockResolvedValue({
      id: scenario === 'reused' ? peer.id : 'new-chat', agent_id: draft.agentId, updated_at: draft.updatedAt,
      status: scenario === 'closed' ? 'closed' : 'open',
    });
    useWorkbenchStore.setState({ threads: [draft, peer], activeAgentId: peer.agentId, activeThreadId: peer.id,
      modelCatalog: blankCatalog(), draftsByThreadId: { [draft.id]: 'unsent', [peer.id]: 'peer' } });
    const work = useWorkbenchStore.getState().materializeDraftThread(draft.id);
    if (scenario === 'reassigned') useWorkbenchStore.setState({ threads: [{ ...draft, agentId: 'another' }, peer] });
    expect(await work).toBeNull();
    const after = useWorkbenchStore.getState();
    expect(after.draftsByThreadId).toEqual({ [draft.id]: 'unsent', [peer.id]: 'peer' });
    expect(after.activeThreadId).toBe(peer.id);
  });

  it('does not hijack a thread the user switched to while a 404 fallback was in flight', async () => {
    vi.spyOn(cuemeshClient, 'createSession').mockRejectedValue(
      new Error('CueMesh HTTP 404 (/api/v1/sessions)'),
    );
    vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(blankCatalog());

    const personalThread = {
      id: 'personal_lead',
      cuemeshSessionId: 'personal_lead',
      agentId: 'lead',
      title: 'Main assistant',
      turns: [],
      running: false,
      eventCursor: 0,
      updatedAt: '2026-12-21T04:00:00Z',
    };
    const draftId = 'draft:lead';
    const otherId = 'ses_other_thread';
    useWorkbenchStore.setState({
      leadAgentId: 'lead',
      activeAgentId: 'lead',
      activeThreadId: draftId,
      bootstrapPhase: 'ready',
      cuemeshOnline: true,
      showToast: vi.fn(),
      threads: [
        draftThread(draftId),
        personalThread,
        {
          id: otherId,
          cuemeshSessionId: otherId,
          agentId: 'lead',
          title: 'Other',
          turns: [],
          running: false,
          eventCursor: 0,
          updatedAt: '2026-12-21T04:00:00Z',
        },
      ],
    });

    const pending = useWorkbenchStore.getState().materializeDraftThread(draftId);
    // User switches to another thread while the request is in flight.
    useWorkbenchStore.setState({ activeThreadId: otherId });

    const returnedId = await pending;
    expect(returnedId).toBeNull();
    const state = useWorkbenchStore.getState();
    expect(state.activeThreadId).toBe(otherId);
    expect(state.activeAgentId).toBe('lead');
    expect(state.showToast).not.toHaveBeenCalledWith('当前 CueMesh 不支持独立会话，已切换到主助理运行时');
  });

  it('does not reset the active thread catalog when createNewThread materialization fails after a thread switch', async () => {
    let rejectSession!: (reason: Error) => void;
    vi.spyOn(cuemeshClient, 'createSession').mockImplementation(
      () => new Promise((_resolve, reject) => { rejectSession = reject; }),
    );
    vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(blankCatalog());

    const otherThread = {
      id: 'ses_other_thread',
      cuemeshSessionId: 'ses_other_thread',
      agentId: 'lead',
      title: 'Other',
      turns: [],
      running: false,
      eventCursor: 0,
      updatedAt: '2026-12-21T04:00:00Z',
    };
    const priorCatalog = {
      ...blankCatalog(),
      source: 'run_options' as const,
      models: [{ value: 'm1', label: 'Model 1' }],
      currentModel: 'm1',
    };
    useWorkbenchStore.setState({
      leadAgentId: 'lead',
      activeAgentId: 'lead',
      activeThreadId: null,
      bootstrapPhase: 'ready',
      cuemeshOnline: true,
      modelCatalog: priorCatalog,
      modelCatalogRequestId: 5,
      showToast: vi.fn(),
      threads: [],
    });

    const pending = useWorkbenchStore.getState().createNewThread('lead');
    const draftId = useWorkbenchStore.getState().activeThreadId!;
    // User switches to another thread while materialization is in flight.
    useWorkbenchStore.setState({
      activeThreadId: otherThread.id,
      threads: [...useWorkbenchStore.getState().threads, otherThread],
      modelCatalog: priorCatalog,
      modelCatalogRequestId: 5,
    });

    // The in-flight materialization fails; createNewThread then attempts the
    // draft-model refresh for the now-stale draft.
    rejectSession(new Error('network down'));
    await pending;

    const state = useWorkbenchStore.getState();
    expect(state.modelCatalog).toBe(priorCatalog);
    expect(state.modelCatalogRequestId).toBe(5);
    expect(state.activeThreadId).toBe(otherThread.id);
  });

  it('seeds fork fallback into the created session when the user switched during materialization', async () => {
    vi.spyOn(cuemeshClient, 'forkSession').mockRejectedValue(new Error('fork unsupported'));
    let resolveSession!: (value: { id: string; agent_id: string; updated_at: string }) => void;
    vi.spyOn(cuemeshClient, 'createSession').mockImplementation(
      () => new Promise((resolve) => { resolveSession = resolve; }),
    );
    vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(blankCatalog());

    const sourceId = 'ses_source';
    const otherId = 'ses_other_thread';
    useWorkbenchStore.setState({
      leadAgentId: 'lead',
      activeAgentId: 'lead',
      activeThreadId: sourceId,
      bootstrapPhase: 'ready',
      cuemeshOnline: true,
      composerText: '',
      draftsByThreadId: {},
      threads: [
        {
          id: sourceId,
          cuemeshSessionId: sourceId,
          agentId: 'lead',
          title: 'Source',
          turns: [
            {
              id: 'turn-1',
              agentId: 'lead',
              userText: 'seed message',
              kind: 'turn',
              timestamp: '2026-12-21T04:00:00Z',
              fileRefs: [],
              imageRefs: [],
              dccRefs: [],
              skillChips: [],
              thoughtText: '',
              thoughtDurationSec: '0.0',
              steps: [],
              steeredNotes: [],
              replyMarkdown: '',
              streaming: false,
            },
          ],
          running: false,
          eventCursor: 0,
          updatedAt: '2026-12-21T04:00:00Z',
        },
        {
          id: otherId,
          cuemeshSessionId: otherId,
          agentId: 'lead',
          title: 'Other',
          turns: [],
          running: false,
          eventCursor: 0,
          updatedAt: '2026-12-21T04:00:00Z',
        },
      ],
    });

    const pending = useWorkbenchStore.getState().forkTurnToThread('turn-1', 'lead');
    // Wait until createNewThread's materialization is in flight, then switch.
    await vi.waitFor(() => expect(resolveSession).toBeTypeOf('function'));
    useWorkbenchStore.setState({ activeThreadId: otherId });
    resolveSession({ id: 'ses_forked', agent_id: 'lead', updated_at: '2026-12-21T04:00:00Z' });
    await pending;

    const state = useWorkbenchStore.getState();
    // The active thread's composer was not polluted by the fork fallback.
    expect(state.activeThreadId).toBe(otherId);
    expect(state.composerText).toBe('');
    // The seeded text was parked under the created session instead.
    expect(state.draftsByThreadId['ses_forked']).toContain('[Forked context]');
    expect(state.draftsByThreadId['ses_forked']).toContain('seed message');
  });

  it('migrates cross-end session refs from draft key to real session key on materialization', async () => {
    vi.spyOn(cuemeshClient, 'createSession').mockResolvedValue({
      id: 'ses_materialized',
      agent_id: 'lead',
      updated_at: '2026-12-21T04:00:00Z',
    });
    vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(blankCatalog());

    const draftId = 'draft:lead';
    const sess = {
      id: 'ext-1',
      source: 'codex' as const,
      external_id: 'ext-1',
      title: 'Cross-end session',
      icon_id: 'Codex',
      space_name: null,
      project_dir: null,
      git_branch: null,
      file_path: '/tmp/ext-1',
      updated_at: '2026-12-21T04:00:00Z',
      updated_epoch: 1766289600,
      message_count: 1,
      preview: 'preview',
      resume_command: null,
    };
    useWorkbenchStore.setState({
      leadAgentId: 'lead',
      activeAgentId: 'lead',
      activeThreadId: draftId,
      bootstrapPhase: 'ready',
      cuemeshOnline: true,
      threads: [draftThread(draftId)],
    });
    await useExternalSessionsStore.getState().attachExternalRef(sess, draftId);
    expect(useExternalSessionsStore.getState().getExternalRefsForDraft(draftId)).toHaveLength(1);

    await useWorkbenchStore.getState().materializeDraftThread(draftId);

    expect(useExternalSessionsStore.getState().getExternalRefsForDraft('ses_materialized')).toHaveLength(1);
    expect(useExternalSessionsStore.getState().getExternalRefsForDraft(draftId)).toHaveLength(1);
  });
});
