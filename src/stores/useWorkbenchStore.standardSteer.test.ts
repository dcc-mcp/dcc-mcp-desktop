import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient, RunInputUnsupportedError } from '../api/cuemeshClient';
import i18n from '../i18n';
import type { ChatTurn, WorkbenchThread } from '../types/workbench';
import { publishedCatalog } from './modelCatalog.fixture';
import { policyOnlyFetch } from './sessionPolicy.fixture';
import { useWorkbenchStore } from './useWorkbenchStore';

const initialState = useWorkbenchStore.getState();

function makeTurn(overrides: Partial<ChatTurn> = {}): ChatTurn {
  return {
    id: 'turn_1',
    agentId: 'voxy-lead',
    userText: 'Build scene',
    fileRefs: [],
    imageRefs: [],
    dccRefs: [],
    skillChips: [],
    modelUsed: 'gpt-5',
    effortUsed: 'medium',
    thoughtText: '',
    thoughtDurationSec: '0.0',
    steps: [],
    steeredNotes: [],
    replyMarkdown: '',
    streaming: true,
    timestamp: '10:00',
    ...overrides,
  };
}

function makeStandardThread(overrides: Partial<WorkbenchThread> = {}): WorkbenchThread {
  return {
    id: 'std-1',
    cuemeshSessionId: 'ses_standard_1',
    agentId: 'voxy-lead',
    title: 'Maya Workbench',
    updatedAt: '',
    running: true,
    activeRunId: 'run_active_1',
    turns: [makeTurn({ id: 'turn_active', runId: 'run_active_1', streaming: true })],
    eventCursor: 0,
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(policyOnlyFetch));
  vi.spyOn(cuemeshClient, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(cuemeshClient, 'isCurrentModelCatalog').mockReturnValue(true);
});

afterEach(() => {
  useWorkbenchStore.setState(initialState, true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('standard session follow-up steering', () => {
  it('queues composer follow-up by default without cancelling the active run', async () => {
    const cancelLane = vi.spyOn(useWorkbenchStore.getState(), 'cancelLaneRun').mockResolvedValue();
    const startRun = vi.spyOn(cuemeshClient, 'startSessionRun');
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    vi.spyOn(cuemeshClient, 'submitRunInput').mockRejectedValue(new RunInputUnsupportedError());

    useWorkbenchStore.setState({
      activeThreadId: 'std-1',
      activeAgentId: 'voxy-lead',
      composerText: 'add rim light after current step',
      draftsByThreadId: { 'std-1': 'add rim light after current step' },
      queuedPrompts: [],
      threads: [makeStandardThread()],
      modelCatalog: publishedCatalog('gpt-5'),
      runtimeConfig: { backend: 'codex' } as never,
    });

    await useWorkbenchStore.getState().steerActiveTurn();

    expect(cancelLane).not.toHaveBeenCalled();
    expect(startRun).not.toHaveBeenCalled();
    const state = useWorkbenchStore.getState();
    expect(state.composerText).toBe('');
    expect(state.draftsByThreadId['std-1']).toBeUndefined();
    expect(state.queuedPrompts).toHaveLength(1);
    expect(state.queuedPrompts[0]).toMatchObject({
      threadId: 'std-1',
      text: 'add rim light after current step',
    });
    expect(toast).toHaveBeenCalledWith(i18n.t('chat.queuedCount', { count: 1 }));
    expect(state.threads[0].running).toBe(true);
    expect(state.threads[0].activeRunId).toBe('run_active_1');
  });

  it('queues explicit steer note without cancelling or overwriting an active draft', async () => {
    const cancelLane = vi.spyOn(useWorkbenchStore.getState(), 'cancelLaneRun').mockResolvedValue();
    const startRun = vi.spyOn(cuemeshClient, 'startSessionRun');
    const toast = vi.spyOn(useWorkbenchStore.getState(), 'showToast').mockImplementation(() => {});
    vi.spyOn(cuemeshClient, 'submitRunInput').mockRejectedValue(new RunInputUnsupportedError());

    useWorkbenchStore.setState({
      activeThreadId: 'std-1',
      activeAgentId: 'voxy-lead',
      composerText: 'draft being typed',
      draftsByThreadId: { 'std-1': 'draft being typed' },
      queuedPrompts: [],
      threads: [makeStandardThread()],
      modelCatalog: publishedCatalog('gpt-5'),
      runtimeConfig: { backend: 'codex' } as never,
    });

    await useWorkbenchStore.getState().steerActiveTurn('follow-up step', 'steer');

    expect(cancelLane).not.toHaveBeenCalled();
    expect(startRun).not.toHaveBeenCalled();
    const state = useWorkbenchStore.getState();
    expect(state.composerText).toBe('draft being typed');
    expect(state.draftsByThreadId['std-1']).toBe('draft being typed');
    expect(state.queuedPrompts).toHaveLength(1);
    expect(state.queuedPrompts[0]).toMatchObject({
      threadId: 'std-1',
      text: 'follow-up step',
    });
    expect(toast).toHaveBeenCalledWith(i18n.t('chat.queuedCount', { count: 1 }));
  });

  it('preserves originating draft and does not leak onto another active thread', async () => {
    const cancelLane = vi.spyOn(useWorkbenchStore.getState(), 'cancelLaneRun').mockResolvedValue();
    const onAborted = vi.fn();

    useWorkbenchStore.setState({
      activeThreadId: 'std-2',
      activeAgentId: 'voxy-lead',
      composerText: 'other thread draft',
      draftsByThreadId: {},
      queuedPrompts: [],
      threads: [
        makeStandardThread({ id: 'std-1', cuemeshSessionId: 'ses_standard_1' }),
        makeStandardThread({
          id: 'std-2',
          cuemeshSessionId: 'ses_standard_2',
          running: false,
          activeRunId: undefined,
          turns: [],
        }),
      ],
      modelCatalog: publishedCatalog('gpt-5'),
      runtimeConfig: { backend: 'codex' } as never,
    });

    await useWorkbenchStore.getState().steerActiveTurn(undefined, 'steer', {
      targetThreadId: 'std-1',
      fallbackComposerText: 'original draft',
      onAborted,
    });

    expect(cancelLane).not.toHaveBeenCalled();
    expect(onAborted).toHaveBeenCalledOnce();
    const state = useWorkbenchStore.getState();
    expect(state.queuedPrompts).toHaveLength(0);
    expect(state.draftsByThreadId['std-1']).toBe('original draft');
    expect(state.composerText).toBe('other thread draft');
  });

  it('keeps draft and avoids duplicate send when explicit preempt cannot confirm stop', async () => {
    const cancelLane = vi.spyOn(useWorkbenchStore.getState(), 'cancelLaneRun').mockResolvedValue();
    const startRun = vi.spyOn(cuemeshClient, 'startSessionRun');
    const onAborted = vi.fn();

    useWorkbenchStore.setState({
      activeThreadId: 'std-1',
      activeAgentId: 'voxy-lead',
      composerText: 'replace run',
      draftsByThreadId: { 'std-1': 'replace run' },
      queuedPrompts: [],
      threads: [makeStandardThread()],
      modelCatalog: publishedCatalog('gpt-5'),
      runtimeConfig: { backend: 'codex' } as never,
    });

    await useWorkbenchStore.getState().steerActiveTurn(undefined, 'preempt', { onAborted });

    expect(cancelLane).toHaveBeenCalledWith('run_active_1');
    expect(startRun).not.toHaveBeenCalled();
    expect(onAborted).toHaveBeenCalledOnce();
    expect(useWorkbenchStore.getState().composerText).toBe('replace run');
    expect(useWorkbenchStore.getState().draftsByThreadId['std-1']).toBe('replace run');
  });

  it('does not let a late cancel for an earlier run mark a newer running turn interrupted', async () => {
    vi.spyOn(cuemeshClient, 'cancelRun').mockResolvedValue(undefined as never);
    vi.spyOn(cuemeshClient, 'listPersonalLanes').mockResolvedValue({ active: [], recent: [] });

    useWorkbenchStore.setState({
      activeThreadId: 'std-1',
      activeAgentId: 'voxy-lead',
      threads: [
        makeStandardThread({
          activeRunId: 'run_new',
          running: true,
          turns: [
            makeTurn({ id: 'turn_old', runId: 'run_old', streaming: false }),
            makeTurn({ id: 'turn_new', runId: 'run_new', streaming: true }),
          ],
        }),
      ],
    });

    await useWorkbenchStore.getState().cancelLaneRun('run_old');

    const thread = useWorkbenchStore.getState().threads[0];
    const oldTurn = thread.turns.find((t) => t.id === 'turn_old');
    const newTurn = thread.turns.find((t) => t.id === 'turn_new');
    expect(oldTurn?.interrupted).toBe(true);
    expect(newTurn?.streaming).toBe(true);
    expect(newTurn?.interrupted).toBeFalsy();
    expect(newTurn?.errorText).toBeUndefined();
    expect(thread.running).toBe(true);
    expect(thread.activeRunId).toBe('run_new');
  });
});
