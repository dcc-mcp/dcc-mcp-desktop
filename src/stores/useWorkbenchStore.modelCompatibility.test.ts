import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import i18n from '../i18n';
import type { SessionModelCatalog, WorkbenchThread } from '../types/workbench';
import { publishedCatalog } from './modelCatalog.fixture';
import { useWorkbenchStore } from './useWorkbenchStore';

const initialState = useWorkbenchStore.getState();

function codexIncompatibleCatalog(currentModel = 'sonnet'): SessionModelCatalog {
  return {
    ...publishedCatalog(currentModel),
    models: [
      { value: 'sonnet', label: 'Sonnet' },
      { value: 'gpt-6.1-codex', label: 'GPT-6.1 Codex' },
    ],
    preferenceScope: {
      userId: 'local',
      endpoint: 'http://127.0.0.1:7474',
      backend: 'codex',
      agentId: 'voxy-lead',
      sessionId: 'work',
    },
  };
}

function makeThread(overrides: Partial<WorkbenchThread> = {}): WorkbenchThread {
  return {
    id: 'work',
    cuemeshSessionId: 'work',
    agentId: 'voxy-lead',
    title: 'Work',
    updatedAt: '',
    turns: [],
    running: false,
    eventCursor: 0,
    ...overrides,
  };
}

beforeEach(() => {
  vi.spyOn(cuemeshClient, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(cuemeshClient, 'isCurrentModelCatalog').mockReturnValue(true);
});

afterEach(() => {
  useWorkbenchStore.setState(initialState, true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('workbench model/backend compatibility guards', () => {
  it('blocks direct send and keeps the composer draft on sonnet + codex', async () => {
    const startRun = vi.spyOn(cuemeshClient, 'startSessionRun');
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    useWorkbenchStore.setState({
      activeThreadId: 'work',
      activeAgentId: 'voxy-lead',
      composerText: 'create a cube in Blender',
      threads: [makeThread()],
      modelCatalog: codexIncompatibleCatalog('sonnet'),
      runtimeConfig: { backend: 'codex' } as never,
    });

    await useWorkbenchStore.getState().sendPrompt();

    expect(startRun).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().composerText).toBe('create a cube in Blender');
    expect(toast).toHaveBeenCalledWith(i18n.t('composer.modelBackendMismatch'));
  });

  it('retains failed-turn errorText when retry is blocked on sonnet + codex', async () => {
    const startRun = vi.spyOn(cuemeshClient, 'startSessionRun');
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    useWorkbenchStore.setState({
      activeThreadId: 'work',
      activeAgentId: 'voxy-lead',
      threads: [
        makeThread({
          turns: [
            {
              id: 'turn-failed',
              agentId: 'voxy-lead',
              userText: 'retry me',
              fileRefs: [],
              imageRefs: [],
              dccRefs: [],
              skillChips: [],
              modelUsed: 'sonnet',
              effortUsed: 'medium',
              thoughtText: '',
              thoughtDurationSec: '0.0',
              steps: [],
              steeredNotes: [],
              replyMarkdown: '',
              streaming: false,
              errorText: 'HTTP 400 model_not_found',
              timestamp: '10:00',
            },
          ],
        }),
      ],
      modelCatalog: codexIncompatibleCatalog('sonnet'),
      runtimeConfig: { backend: 'codex' } as never,
    });

    await useWorkbenchStore.getState().retryFailedTurn('turn-failed');

    expect(startRun).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().threads[0].turns[0].errorText).toBe(
      'HTTP 400 model_not_found',
    );
    expect(toast).toHaveBeenCalledWith(i18n.t('composer.modelBackendMismatch'));
  });

  it('blocks personal steer and restores the draft before calling steerPersonalRun', async () => {
    const steerPersonal = vi.spyOn(cuemeshClient, 'steerPersonalRun');
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    const onAborted = vi.fn();
    useWorkbenchStore.setState({
      activeThreadId: 'personal_voxy-lead',
      activeAgentId: 'voxy-lead',
      composerText: 'switch focus',
      draftsByThreadId: { 'personal_voxy-lead': 'switch focus' },
      threads: [
        makeThread({
          id: 'personal_voxy-lead',
          cuemeshSessionId: 'personal_voxy-lead',
          running: true,
          activeRunId: 'run_live',
        }),
      ],
      modelCatalog: {
        ...codexIncompatibleCatalog('sonnet'),
        preferenceScope: {
          userId: 'local',
          endpoint: 'http://127.0.0.1:7474',
          backend: 'codex',
          agentId: 'voxy-lead',
          sessionId: 'personal_voxy-lead',
        },
      },
      runtimeConfig: { backend: 'codex' } as never,
    });

    await useWorkbenchStore.getState().steerActiveTurn(undefined, 'steer', { onAborted });

    expect(steerPersonal).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().composerText).toBe('switch focus');
    expect(onAborted).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledWith(i18n.t('composer.modelBackendMismatch'));
  });

  it('blocks non-personal preempt before cancelling the active run or clearing the draft', async () => {
    const cancelLane = vi.spyOn(useWorkbenchStore.getState(), 'cancelLaneRun').mockResolvedValue();
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    const onAborted = vi.fn();
    useWorkbenchStore.setState({
      activeThreadId: 'work',
      activeAgentId: 'voxy-lead',
      composerText: 'stop and replan',
      draftsByThreadId: { work: 'stop and replan' },
      threads: [makeThread({ running: true, activeRunId: 'run_active' })],
      modelCatalog: codexIncompatibleCatalog('sonnet'),
      runtimeConfig: { backend: 'codex' } as never,
    });

    await useWorkbenchStore.getState().steerActiveTurn(undefined, 'preempt', { onAborted });

    expect(cancelLane).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().composerText).toBe('stop and replan');
    expect(onAborted).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledWith(i18n.t('composer.modelBackendMismatch'));
  });

  it('preserves coding-task prompt in destination composer without a dispatched toast on refusal', async () => {
    const sendPrompt = vi.spyOn(useWorkbenchStore.getState(), 'sendPrompt').mockResolvedValue();
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(
      codexIncompatibleCatalog('sonnet'),
    );
    useWorkbenchStore.setState({
      activeThreadId: 'personal_voxy-lead',
      activeAgentId: 'voxy-lead',
      threads: [
        makeThread({
          id: 'personal_voxy-lead',
          cuemeshSessionId: 'personal_voxy-lead',
        }),
      ],
      modelCatalog: codexIncompatibleCatalog('sonnet'),
      runtimeConfig: { backend: 'codex' } as never,
    });

    await useWorkbenchStore.getState().dispatchCodingTaskFromPersonal({
      prompt: 'fix shader pipeline',
      preserveDraft: true,
    });

    expect(sendPrompt).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().composerText).toBe('fix shader pipeline');
    expect(toast).toHaveBeenCalledWith(i18n.t('composer.modelBackendMismatch'));
    expect(toast).not.toHaveBeenCalledWith(
      '✓ 已派发至独立研发任务线程，详细代码变更与日志将在此保留',
    );
  });

  it('retains queued prompts when the queue drain encounters sonnet + codex', async () => {
    const startRun = vi.spyOn(cuemeshClient, 'startSessionRun').mockResolvedValue({
      id: 'run_ok',
      session_id: 'work',
      status: 'completed',
    } as never);
    vi.spyOn(cuemeshClient, 'getSessionMessages').mockResolvedValue({
      messages: [{ role: 'assistant', text: 'done' }],
      event_cursor: 2,
    } as never);
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockImplementation(async () => {
      // Switch to an incompatible model/backend pair while the admitted run is in flight
      // so the queue drain encounters sonnet + codex upon completion.
      useWorkbenchStore.setState({
        modelCatalog: codexIncompatibleCatalog('sonnet'),
      });
      return {
        status: 'completed',
        replyText: 'done',
        eventCursor: 2,
      } as never;
    });
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    useWorkbenchStore.setState({
      activeThreadId: 'work',
      activeAgentId: 'voxy-lead',
      composerText: 'first compatible prompt',
      threads: [makeThread()],
      queuedPrompts: [
        {
          id: 'q1',
          threadId: 'work',
          text: 'queued follow-up',
          createdAt: '10:00',
        },
      ],
      modelCatalog: codexIncompatibleCatalog('gpt-6.1-codex'),
      runtimeConfig: { backend: 'codex' } as never,
    });

    await useWorkbenchStore.getState().sendPrompt();

    expect(startRun).toHaveBeenCalledTimes(1);
    expect(useWorkbenchStore.getState().queuedPrompts.map((q) => q.id)).toEqual(['q1']);
    expect(toast).toHaveBeenCalledWith(i18n.t('composer.modelBackendMismatch'));
  });

  it('revalidates sonnet when switching backend from claude-code to codex and persists the choice', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    try {
      vi.spyOn(cuemeshClient, 'updateRuntimeConfig').mockResolvedValue({
        backend: 'codex',
      } as never);
      vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue([]);
      const rememberSelection = vi
        .spyOn(cuemeshClient, 'rememberModelSelection')
        .mockImplementation(() => {});
      vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue({
        ...codexIncompatibleCatalog('sonnet'),
        models: [
          { value: 'default', label: 'Auto (Codex)' },
          { value: 'sonnet', label: 'Sonnet' },
          { value: 'gpt-6.1-codex', label: 'GPT-6.1 Codex' },
        ],
      });
      vi.spyOn(useWorkbenchStore.getState(), 'refreshTraceLogs').mockResolvedValue();
      vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
      useWorkbenchStore.setState({
        runtimeConfig: { backend: 'claude-code' } as never,
        modelCatalog: {
          ...codexIncompatibleCatalog('sonnet'),
          preferenceScope: {
            userId: 'local',
            endpoint: 'http://127.0.0.1:7474',
            backend: 'claude-code',
            agentId: 'voxy-lead',
            sessionId: 'personal_voxy-lead',
          },
        },
      });

      const switching = useWorkbenchStore.getState().switchAgentBackend('codex');
      await vi.advanceTimersByTimeAsync(400);
      await switching;

      expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('gpt-6.1-codex');
      expect(rememberSelection).toHaveBeenCalledWith(
        expect.objectContaining({ currentModel: 'gpt-6.1-codex' }),
        'voxy-lead',
        'personal_voxy-lead',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('allows non-wrapper claude-lead to dispatch sonnet when runtimeConfig.backend is codex', async () => {
    const startRun = vi.spyOn(cuemeshClient, 'startSessionRun').mockResolvedValue({
      id: 'run_claude_ok',
      session_id: 'claude-work',
      status: 'completed',
    } as never);
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({
      status: 'completed',
      replyText: 'ok',
      eventCursor: 1,
    } as never);
    vi.spyOn(cuemeshClient, 'getSessionMessages').mockResolvedValue({
      messages: [{ role: 'assistant', text: 'ok' }],
      event_cursor: 1,
    } as never);
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    useWorkbenchStore.setState({
      activeThreadId: 'claude-work',
      activeAgentId: 'claude-lead',
      composerText: 'hello claude',
      threads: [
        makeThread({
          id: 'claude-work',
          cuemeshSessionId: 'claude-work',
          agentId: 'claude-lead',
        }),
      ],
      modelCatalog: {
        ...publishedCatalog('sonnet'),
        models: [{ value: 'sonnet', label: 'Sonnet' }],
      },
      runtimeConfig: { backend: 'codex' } as never,
      cuemeshRuntimes: [],
    });

    await useWorkbenchStore.getState().sendPrompt();

    expect(startRun).toHaveBeenCalledTimes(1);
    expect(toast).not.toHaveBeenCalledWith(i18n.t('composer.modelBackendMismatch'));
  });

  it('allows voxy-lead to dispatch sonnet when its live runtime protocol is claude-cli despite stale codex config', async () => {
    const startPersonalRun = vi.spyOn(cuemeshClient, 'startPersonalRun').mockResolvedValue({
      run_id: 'run_voxy_claude_ok',
      session_id: 'personal_voxy-lead',
      lane_id: 'main',
      status: 'running',
    } as never);
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({
      status: 'completed',
      replyText: 'ok',
      eventCursor: 1,
    } as never);
    vi.spyOn(cuemeshClient, 'getSessionMessages').mockResolvedValue({
      messages: [{ role: 'assistant', text: 'ok' }],
      event_cursor: 1,
    } as never);
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    useWorkbenchStore.setState({
      activeThreadId: 'personal_voxy-lead',
      activeAgentId: 'voxy-lead',
      composerText: 'hello voxy claude',
      threads: [
        makeThread({
          id: 'personal_voxy-lead',
          cuemeshSessionId: 'personal_voxy-lead',
          agentId: 'voxy-lead',
        }),
      ],
      modelCatalog: codexIncompatibleCatalog('sonnet'),
      runtimeConfig: { backend: 'codex' } as never,
      cuemeshRuntimes: [
        {
          agent_id: 'voxy-lead',
          entrypoints: {
            acp: { available: true, configured: true, protocol: 'claude-cli' },
          },
        },
      ],
    });

    await useWorkbenchStore.getState().sendPrompt();

    expect(startPersonalRun).toHaveBeenCalledTimes(1);
    expect(toast).not.toHaveBeenCalledWith(i18n.t('composer.modelBackendMismatch'));
  });

  it('blocks codex-specialist dispatching sonnet even when runtimeConfig.backend is claude-code', async () => {
    const startRun = vi.spyOn(cuemeshClient, 'startSessionRun');
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    useWorkbenchStore.setState({
      activeThreadId: 'codex-work',
      activeAgentId: 'codex-specialist',
      composerText: 'run codex task',
      threads: [
        makeThread({
          id: 'codex-work',
          cuemeshSessionId: 'codex-work',
          agentId: 'codex-specialist',
        }),
      ],
      modelCatalog: {
        ...publishedCatalog('sonnet'),
        models: [
          { value: 'sonnet', label: 'Sonnet' },
          { value: 'gpt-6.1-codex', label: 'GPT-6.1 Codex' },
        ],
      },
      runtimeConfig: { backend: 'claude-code' } as never,
      cuemeshRuntimes: [],
    });

    await useWorkbenchStore.getState().sendPrompt();

    expect(startRun).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(i18n.t('composer.modelBackendMismatch'));
  });

  it('blocks steerActiveTurn before cancelling when profile.model falls back to sonnet on codex', async () => {
    const cancelLane = vi.spyOn(useWorkbenchStore.getState(), 'cancelLaneRun').mockResolvedValue();
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    const onAborted = vi.fn();
    useWorkbenchStore.setState({
      activeThreadId: 'work',
      activeAgentId: 'voxy-lead',
      composerText: 'stop now',
      draftsByThreadId: { work: 'stop now' },
      threads: [makeThread({ running: true, activeRunId: 'run_active' })],
      cuemeshAgents: [{ id: 'voxy-lead', name: 'Voxy', model: 'sonnet' } as never],
      modelCatalog: {
        ...codexIncompatibleCatalog('default'),
        source: 'default',
        models: [{ value: 'default', label: 'Auto (Codex)' }],
      },
      runtimeConfig: { backend: 'codex' } as never,
    });

    await useWorkbenchStore.getState().steerActiveTurn(undefined, 'preempt', { onAborted });

    expect(cancelLane).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().composerText).toBe('stop now');
    expect(onAborted).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledWith(i18n.t('composer.modelBackendMismatch'));
  });

  it('does not overwrite composer draft when steering a queued note is rejected', async () => {
    const cancelLane = vi.spyOn(useWorkbenchStore.getState(), 'cancelLaneRun').mockResolvedValue();
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    const onAborted = vi.fn();
    useWorkbenchStore.setState({
      activeThreadId: 'work',
      activeAgentId: 'voxy-lead',
      composerText: 'draft in progress',
      draftsByThreadId: { work: 'draft in progress' },
      threads: [makeThread({ running: true, activeRunId: 'run_active' })],
      modelCatalog: codexIncompatibleCatalog('sonnet'),
      runtimeConfig: { backend: 'codex' } as never,
    });

    await useWorkbenchStore.getState().steerActiveTurn('queued follow-up', 'preempt', {
      targetThreadId: 'work',
      onAborted,
    });

    expect(cancelLane).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().composerText).toBe('draft in progress');
    expect(useWorkbenchStore.getState().draftsByThreadId.work).toBe('draft in progress');
    expect(onAborted).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledWith(i18n.t('composer.modelBackendMismatch'));
  });

  it('passes claude-lead identity backend instead of runtimeConfig.backend when materializing a draft thread', async () => {
    vi.spyOn(cuemeshClient, 'createSession').mockResolvedValue({
      id: 'ses_claude_new',
      agent_id: 'claude-lead',
      title: 'New',
      updated_at: '',
    } as never);
    const discover = vi
      .spyOn(cuemeshClient, 'discoverModelCatalog')
      .mockResolvedValue(publishedCatalog('sonnet'));
    useWorkbenchStore.setState({
      activeThreadId: 'draft:claude-lead',
      activeAgentId: 'claude-lead',
      threads: [
        makeThread({
          id: 'draft:claude-lead',
          cuemeshSessionId: '',
          agentId: 'claude-lead',
          isDraft: true,
        }),
      ],
      runtimeConfig: { backend: 'codex' } as never,
      cuemeshRuntimes: [],
    });

    await useWorkbenchStore.getState().materializeDraftThread('draft:claude-lead');

    expect(discover).toHaveBeenCalledWith('claude-lead', 'ses_claude_new', 'claude-code');
  });

  it('does not inherit runtimeConfig.backend for an unrelated non-wrapper draft thread', async () => {
    vi.spyOn(cuemeshClient, 'createSession').mockResolvedValue({
      id: 'ses_custom_new',
      agent_id: 'custom-helper',
      title: 'New',
      updated_at: '',
    } as never);
    const discover = vi
      .spyOn(cuemeshClient, 'discoverModelCatalog')
      .mockResolvedValue(publishedCatalog('default'));
    useWorkbenchStore.setState({
      activeThreadId: 'draft:custom-helper',
      activeAgentId: 'custom-helper',
      threads: [
        makeThread({
          id: 'draft:custom-helper',
          cuemeshSessionId: '',
          agentId: 'custom-helper',
          isDraft: true,
        }),
      ],
      runtimeConfig: { backend: 'codex' } as never,
      cuemeshRuntimes: [],
    });

    await useWorkbenchStore.getState().materializeDraftThread('draft:custom-helper');

    expect(discover).toHaveBeenCalledWith('custom-helper', 'ses_custom_new', undefined);
  });

  it('restores queued prompt via onAborted when personal steer fallback is rejected by dispatchCatalog', async () => {
    const sendPrompt = vi.spyOn(useWorkbenchStore.getState(), 'sendPrompt').mockResolvedValue();
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    const onAborted = vi.fn();
    useWorkbenchStore.setState({
      activeThreadId: 'personal_voxy-lead',
      activeAgentId: 'voxy-lead',
      composerText: 'active draft',
      draftsByThreadId: { 'personal_voxy-lead': 'active draft' },
      runtimeChangePending: true,
      threads: [
        makeThread({
          id: 'personal_voxy-lead',
          cuemeshSessionId: 'personal_voxy-lead',
          running: false,
          activeRunId: undefined,
        }),
      ],
      activeLanes: [],
      modelCatalog: publishedCatalog('gpt-6.1-codex'),
      runtimeConfig: { backend: 'codex' } as never,
    });

    await useWorkbenchStore.getState().steerActiveTurn('queued steer', 'steer', {
      targetThreadId: 'personal_voxy-lead',
      onAborted,
    });

    expect(sendPrompt).not.toHaveBeenCalled();
    expect(onAborted).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(i18n.t('composer.modelPending'));
    expect(useWorkbenchStore.getState().composerText).toBe('active draft');
  });

  it('restores queued prompt via onAborted when non-personal preempt fallback is rejected by dispatchCatalog', async () => {
    const cancelLane = vi
      .spyOn(useWorkbenchStore.getState(), 'cancelLaneRun')
      .mockImplementation(async () => {
        useWorkbenchStore.setState((s) => ({
          threads: s.threads.map((t) =>
            t.id === 'work' ? { ...t, running: false, activeRunId: undefined } : t,
          ),
        }));
      });
    const sendPrompt = vi.spyOn(useWorkbenchStore.getState(), 'sendPrompt').mockResolvedValue();
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    const onAborted = vi.fn();
    useWorkbenchStore.setState({
      activeThreadId: 'work',
      activeAgentId: 'voxy-lead',
      composerText: 'active draft',
      draftsByThreadId: { work: 'active draft' },
      pendingModelWrite: 'voxy-lead',
      threads: [makeThread({ running: true, activeRunId: 'run_active' })],
      modelCatalog: codexIncompatibleCatalog('gpt-6.1-codex'),
      runtimeConfig: { backend: 'codex' } as never,
    });

    await useWorkbenchStore.getState().steerActiveTurn('queued preempt', 'preempt', {
      targetThreadId: 'work',
      onAborted,
    });

    expect(cancelLane).toHaveBeenCalledWith('run_active');
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(onAborted).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(i18n.t('composer.modelPending'));
    expect(useWorkbenchStore.getState().composerText).toBe('active draft');
  });

  it('refreshes cuemeshRuntimes when switching from codex to claude-code so sonnet recovery send succeeds', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    try {
      const updatedInventory = { probes: [], installed: ['claude'], pending: false };
      vi.spyOn(cuemeshClient, 'updateRuntimeConfig').mockResolvedValue({
        backend: 'claude-code',
      } as never);
      vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue([]);
      const listRuntimes = vi.spyOn(cuemeshClient, 'listRuntimes').mockResolvedValue({
        runtimes: [
          {
            agent_id: 'voxy-lead',
            entrypoints: {
              acp: { available: true, configured: true, protocol: 'claude-cli' },
            },
          },
        ],
        installedCommands: [],
        inventory: updatedInventory,
      });
      const discover = vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue({
        ...publishedCatalog('sonnet'),
        models: [
          { value: 'sonnet', label: 'Sonnet' },
          { value: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
        ],
        preferenceScope: {
          userId: 'local',
          endpoint: 'http://127.0.0.1:7474',
          backend: 'claude-code',
          agentId: 'voxy-lead',
          sessionId: 'personal_voxy-lead',
        },
      });
      const startPersonalRun = vi.spyOn(cuemeshClient, 'startPersonalRun').mockResolvedValue({
        run_id: 'run_recovered',
        session_id: 'personal_voxy-lead',
        lane_id: 'main',
        status: 'running',
      } as never);
      vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({
        status: 'completed',
        replyText: 'ok',
        eventCursor: 1,
      } as never);
      vi.spyOn(cuemeshClient, 'getSessionMessages').mockResolvedValue({
        messages: [{ role: 'assistant', text: 'ok' }],
        event_cursor: 1,
      } as never);
      vi.spyOn(useWorkbenchStore.getState(), 'refreshTraceLogs').mockResolvedValue();
      const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
      useWorkbenchStore.setState({
        activeThreadId: 'personal_voxy-lead',
        activeAgentId: 'voxy-lead',
        composerText: 'retry after switching',
        threads: [
          makeThread({
            id: 'personal_voxy-lead',
            cuemeshSessionId: 'personal_voxy-lead',
            agentId: 'voxy-lead',
          }),
        ],
        runtimeConfig: { backend: 'codex' } as never,
        cuemeshRuntimes: [
          {
            agent_id: 'voxy-lead',
            entrypoints: {
              acp: { available: true, configured: true, protocol: 'codex-app-server' },
            },
          },
        ],
        modelCatalog: codexIncompatibleCatalog('sonnet'),
      });

      const switching = useWorkbenchStore.getState().switchAgentBackend('claude-code');
      await vi.advanceTimersByTimeAsync(400);
      await switching;

      expect(listRuntimes).toHaveBeenCalledWith(true);
      expect(useWorkbenchStore.getState().assistantInventory).toEqual(updatedInventory);
      expect(useWorkbenchStore.getState().cuemeshRuntimes[0].entrypoints?.acp?.protocol).toBe(
        'claude-cli',
      );

      await useWorkbenchStore.getState().sendPrompt();
      expect(startPersonalRun).toHaveBeenCalledTimes(1);
      expect(toast).not.toHaveBeenCalledWith(i18n.t('composer.modelBackendMismatch'));

      await useWorkbenchStore.getState().selectThread('personal_voxy-lead');
      expect(discover).toHaveBeenLastCalledWith('voxy-lead', 'personal_voxy-lead', 'claude-code');
    } finally {
      vi.useRealTimers();
    }
  });

  it('refreshes cuemeshRuntimes when switching from claude-code to codex so thread switches and sends enforce codex', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    try {
      vi.spyOn(cuemeshClient, 'updateRuntimeConfig').mockResolvedValue({
        backend: 'codex',
      } as never);
      vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue([]);
      vi.spyOn(cuemeshClient, 'listRuntimes').mockResolvedValue({
        runtimes: [
          {
            agent_id: 'voxy-lead',
            entrypoints: {
              acp: { available: true, configured: true, protocol: 'codex-app-server' },
            },
          },
        ],
        installedCommands: [],
        inventory: { probes: [], installed: ['codex'], pending: false },
      });
      const discover = vi
        .spyOn(cuemeshClient, 'discoverModelCatalog')
        .mockResolvedValue(codexIncompatibleCatalog('sonnet'));
      const startPersonalRun = vi.spyOn(cuemeshClient, 'startPersonalRun');
      vi.spyOn(useWorkbenchStore.getState(), 'refreshTraceLogs').mockResolvedValue();
      const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
      useWorkbenchStore.setState({
        activeThreadId: 'personal_voxy-lead',
        activeAgentId: 'voxy-lead',
        composerText: 'should be blocked',
        threads: [
          makeThread({
            id: 'personal_voxy-lead',
            cuemeshSessionId: 'personal_voxy-lead',
            agentId: 'voxy-lead',
          }),
        ],
        runtimeConfig: { backend: 'claude-code' } as never,
        cuemeshRuntimes: [
          {
            agent_id: 'voxy-lead',
            entrypoints: {
              acp: { available: true, configured: true, protocol: 'claude-cli' },
            },
          },
        ],
        modelCatalog: {
          ...publishedCatalog('sonnet'),
          models: [
            { value: 'sonnet', label: 'Sonnet' },
            { value: 'gpt-6.1-codex', label: 'GPT-6.1 Codex' },
          ],
          preferenceScope: {
            userId: 'local',
            endpoint: 'http://127.0.0.1:7474',
            backend: 'claude-code',
            agentId: 'voxy-lead',
            sessionId: 'personal_voxy-lead',
          },
        },
      });

      const switching = useWorkbenchStore.getState().switchAgentBackend('codex');
      await vi.advanceTimersByTimeAsync(400);
      await switching;

      expect(useWorkbenchStore.getState().cuemeshRuntimes[0].entrypoints?.acp?.protocol).toBe(
        'codex-app-server',
      );
      await useWorkbenchStore.getState().selectThread('personal_voxy-lead');
      expect(discover).toHaveBeenLastCalledWith('voxy-lead', 'personal_voxy-lead', 'codex');

      // Even if a stale sonnet catalog leaks back in, codex runtime protocol must block dispatch.
      useWorkbenchStore.setState({
        modelCatalog: codexIncompatibleCatalog('sonnet'),
        composerText: 'should be blocked',
      });
      await useWorkbenchStore.getState().sendPrompt();
      expect(startPersonalRun).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledWith(i18n.t('composer.modelBackendMismatch'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears stale voxy-lead runtime protocols when listRuntimes fails after switching backend', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    try {
      const priorInventory = { probes: [], installed: ['codex'], pending: false };
      vi.spyOn(cuemeshClient, 'updateRuntimeConfig').mockResolvedValue({
        backend: 'codex',
      } as never);
      vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue([]);
      vi.spyOn(cuemeshClient, 'listRuntimes').mockRejectedValue(new Error('runtimes offline'));
      vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(
        codexIncompatibleCatalog('sonnet'),
      );
      const startPersonalRun = vi.spyOn(cuemeshClient, 'startPersonalRun');
      vi.spyOn(useWorkbenchStore.getState(), 'refreshTraceLogs').mockResolvedValue();
      const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
      useWorkbenchStore.setState({
        activeThreadId: 'personal_voxy-lead',
        activeAgentId: 'voxy-lead',
        composerText: 'blocked after fallback',
        threads: [
          makeThread({
            id: 'personal_voxy-lead',
            cuemeshSessionId: 'personal_voxy-lead',
            agentId: 'voxy-lead',
          }),
        ],
        assistantInventory: priorInventory,
        runtimeConfig: { backend: 'claude-code' } as never,
        cuemeshRuntimes: [
          {
            agent_id: 'voxy-lead',
            entrypoints: {
              acp: { available: true, configured: true, protocol: 'claude-cli' },
              model: { available: true, configured: true, protocol: 'claude-cli' },
            },
          },
          {
            agent_id: 'other-claude',
            entrypoints: {
              acp: { available: true, configured: true, protocol: 'claude-cli' },
            },
          },
        ],
      });

      const switching = useWorkbenchStore.getState().switchAgentBackend('codex');
      await vi.advanceTimersByTimeAsync(400);
      await switching;

      const runtimes = useWorkbenchStore.getState().cuemeshRuntimes;
      expect(runtimes[0].entrypoints?.acp?.protocol).toBeUndefined();
      expect(runtimes[0].entrypoints?.model?.protocol).toBeUndefined();
      expect(runtimes[1].entrypoints?.acp?.protocol).toBe('claude-cli');
      expect(useWorkbenchStore.getState().assistantInventory).toEqual(priorInventory);

      useWorkbenchStore.setState({
        modelCatalog: codexIncompatibleCatalog('sonnet'),
        composerText: 'blocked after fallback',
      });
      await useWorkbenchStore.getState().sendPrompt();
      expect(startPersonalRun).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledWith(i18n.t('composer.modelBackendMismatch'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('blocks sonnet when wrapper runtime protocols are cleared and catalog confirms codex', async () => {
    const startPersonalRun = vi.spyOn(cuemeshClient, 'startPersonalRun');
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    useWorkbenchStore.setState({
      activeThreadId: 'personal_voxy-lead',
      activeAgentId: 'voxy-lead',
      composerText: 'blocked sonnet',
      threads: [
        makeThread({
          id: 'personal_voxy-lead',
          cuemeshSessionId: 'personal_voxy-lead',
          agentId: 'voxy-lead',
        }),
      ],
      cuemeshRuntimes: [],
      runtimeConfig: undefined,
      modelCatalog: {
        ...publishedCatalog('sonnet'),
        models: [{ value: 'sonnet', label: 'Sonnet' }],
        preferenceScope: {
          userId: 'local',
          endpoint: 'http://127.0.0.1:7474',
          backend: 'codex',
          agentId: 'voxy-lead',
          sessionId: 'personal_voxy-lead',
        },
      },
    });

    await useWorkbenchStore.getState().sendPrompt();

    expect(startPersonalRun).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(i18n.t('composer.modelBackendMismatch'));
  });
});
