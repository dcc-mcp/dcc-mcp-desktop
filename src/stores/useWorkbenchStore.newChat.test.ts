import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import { useWorkbenchStore } from './useWorkbenchStore';

const initialState = useWorkbenchStore.getState();

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
});

afterEach(() => {
  useWorkbenchStore.setState(initialState, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useWorkbenchStore Muse new chat and session selection', () => {
  it('materializes a real CueMesh session on New Chat when online and bumps composerFocusSeq', async () => {
    const createSession = vi.spyOn(cuemeshClient, 'createSession').mockResolvedValue({
      id: 'ses_created_9001',
      agent_id: 'lead',
      updated_at: '2026-12-21T04:00:00Z',
    });
    vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue({
      source: 'default',
      models: [],
      efforts: [],
      tiers: [],
      currentModel: '',
      currentEffort: '',
      currentTier: '',
    });

    useWorkbenchStore.setState({
      leadAgentId: 'lead',
      activeAgentId: 'lead',
      activeThreadId: null,
      threads: [],
      bootstrapPhase: 'ready',
      cuemeshOnline: true,
      composerFocusSeq: 0,
    });

    const createdId = await useWorkbenchStore.getState().createNewThread('lead');
    expect(createSession).toHaveBeenCalledOnce();
    expect(createdId).toBe('ses_created_9001');
    const state = useWorkbenchStore.getState();
    expect(state.activeThreadId).toBe('ses_created_9001');
    expect(state.threads[0].cuemeshSessionId).toBe('ses_created_9001');
    expect(state.threads[0].isDraft).toBe(false);
    expect(state.composerFocusSeq).toBeGreaterThanOrEqual(2);
  });

  it('keeps an editable draft thread when CueMesh is offline', async () => {
    const createSession = vi.spyOn(cuemeshClient, 'createSession');
    vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue({
      source: 'default',
      models: [],
      efforts: [],
      tiers: [],
      currentModel: '',
      currentEffort: '',
      currentTier: '',
    });

    useWorkbenchStore.setState({
      leadAgentId: 'lead',
      activeAgentId: 'lead',
      activeThreadId: null,
      threads: [],
      bootstrapPhase: 'starting',
      cuemeshOnline: false,
      composerFocusSeq: 0,
    });

    const draftId = await useWorkbenchStore.getState().createNewThread('lead');
    expect(createSession).not.toHaveBeenCalled();
    const state = useWorkbenchStore.getState();
    expect(draftId).toBeTruthy();
    expect(state.threads[0].isDraft).toBe(true);
    expect(state.composerFocusSeq).toBe(1);
  });

  it('materializes an existing offline blank draft on New Chat once CueMesh is online', async () => {
    const createSession = vi.spyOn(cuemeshClient, 'createSession').mockResolvedValue({
      id: 'ses_materialized_9002',
      agent_id: 'lead',
      updated_at: '2026-12-21T05:00:00Z',
    });
    vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue({
      source: 'default',
      models: [],
      efforts: [],
      tiers: [],
      currentModel: '',
      currentEffort: '',
      currentTier: '',
    });

    useWorkbenchStore.setState({
      leadAgentId: 'lead',
      activeAgentId: 'lead',
      activeThreadId: null,
      threads: [],
      bootstrapPhase: 'starting',
      cuemeshOnline: false,
      composerFocusSeq: 0,
    });

    const draftId = await useWorkbenchStore.getState().createNewThread('lead');
    expect(createSession).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().threads[0].id).toBe(draftId);
    expect(useWorkbenchStore.getState().threads[0].isDraft).toBe(true);

    // CueMesh comes online; clicking New Chat again should materialize the blank draft.
    useWorkbenchStore.setState({
      bootstrapPhase: 'ready',
      cuemeshOnline: true,
    });

    const materializedId = await useWorkbenchStore.getState().createNewThread('lead');
    expect(createSession).toHaveBeenCalledOnce();
    expect(materializedId).toBe('ses_materialized_9002');
    const state = useWorkbenchStore.getState();
    expect(state.activeThreadId).toBe('ses_materialized_9002');
    expect(state.threads[0].cuemeshSessionId).toBe('ses_materialized_9002');
    expect(state.threads[0].isDraft).toBe(false);
    expect(state.composerFocusSeq).toBeGreaterThanOrEqual(3);
  });

  it('resolves selectThread by cuemeshSessionId, focuses composer, and surfaces history errors', async () => {
    const showToast = vi.fn();
    vi.spyOn(cuemeshClient, 'getSessionMessages').mockRejectedValue(new Error('HTTP 502 Bad Gateway'));
    vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue({
      source: 'default',
      models: [],
      efforts: [],
      tiers: [],
      currentModel: '',
      currentEffort: '',
      currentTier: '',
    });
    vi.spyOn(cuemeshClient, 'listSessionApprovals').mockResolvedValue([]);

    useWorkbenchStore.setState({
      leadAgentId: 'lead',
      activeAgentId: 'lead',
      activeThreadId: 'other',
      composerFocusSeq: 0,
      showToast,
      threads: [
        {
          id: 'thread_alias_1',
          cuemeshSessionId: 'ses_real_777',
          agentId: 'lead',
          title: 'Existing session',
          turns: [],
          running: false,
          eventCursor: 0,
          updatedAt: '2026-12-21T04:00:00Z',
        },
      ],
    });

    await useWorkbenchStore.getState().selectThread('ses_real_777', { focusComposer: true });
    const state = useWorkbenchStore.getState();
    expect(state.activeThreadId).toBe('thread_alias_1');
    expect(state.composerFocusSeq).toBe(1);
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('ses_real_777'));
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('HTTP 502 Bad Gateway'));
  });
});
