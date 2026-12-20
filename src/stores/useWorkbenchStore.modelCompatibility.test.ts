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

  it('revalidates sonnet when switching backend from claude-code to codex', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    try {
      vi.spyOn(cuemeshClient, 'updateRuntimeConfig').mockResolvedValue({
        backend: 'codex',
      } as never);
      vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue([]);
      vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(
        codexIncompatibleCatalog('sonnet'),
      );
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
    } finally {
      vi.useRealTimers();
    }
  });
});
