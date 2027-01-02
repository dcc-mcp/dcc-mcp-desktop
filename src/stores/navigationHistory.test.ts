import { afterEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import { useWorkbenchStore as store } from './useWorkbenchStore';
import type { WorkbenchThread } from '../types/workbench';

const initial = store.getState();

function thread(id: string): WorkbenchThread {
  return {
    id,
    cuemeshSessionId: id,
    agentId: 'dcc-main',
    title: id,
    updatedAt: '',
    turns: [],
    running: false,
    eventCursor: 0,
  };
}

function navThreadEntry(threadId: string) {
  return { railView: 'home' as const, threadId };
}

afterEach(() => {
  store.setState(initial, true);
  vi.restoreAllMocks();
});

describe('navigation history under concurrent selectThread loads', () => {
  it('does not let an older Back completion overwrite a newer navigation', async () => {
    // Defer selectThread's async load so we can interleave a newer navigation.
    let resolveBackLoad: () => void = () => {};
    const backLoad = new Promise<void>((resolve) => {
      resolveBackLoad = resolve;
    });
    vi.spyOn(cuemeshClient, 'getSessionMessages').mockImplementation(async (sessionId) => {
      if (sessionId === 'B') {
        await backLoad;
      }
      return { messages: [], event_cursor: -1 };
    });
    vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue({
      models: [], currentModel: '', currentEffort: 'medium',
      efforts: [], tiers: [], currentTier: '', source: 'acp_options',
    });
    vi.spyOn(cuemeshClient, 'listSessionApprovals').mockResolvedValue([]);

    store.setState({
      threads: ['A', 'B', 'C', 'D'].map(thread),
      activeThreadId: 'C',
      navHistory: ['A', 'B', 'C'].map(navThreadEntry),
      navHistoryIndex: 2,
    });

    store.getState().setComposerText('  C draft\n');
    store.setState({ pendingSkillIds: ['skill-c'] });
    store.setState(s => ({ draftsByThreadId: { ...s.draftsByThreadId, B: 'B draft  ' } }));

    // Back starts selecting B and pauses inside selectThread's load.
    const back = store.getState().navigateBack();
    // Let the synchronous part of Back (the nav step) settle.
    await Promise.resolve();
    expect(store.getState().navHistory.map((e) => e.threadId)).toEqual(['A', 'B', 'C']);
    expect(store.getState().navHistoryIndex).toBe(1);
    expect(store.getState().composerText).toBe('B draft  ');
    store.getState().setComposerText('B changed');

    // While Back waits, a newer navigation selects D, branching history to [A, B, D].
    await store.getState().selectThread('D');
    expect(store.getState().navHistory.map((e) => e.threadId)).toEqual(['A', 'B', 'D']);
    expect(store.getState().navHistoryIndex).toBe(2);

    store.getState().setComposerText('D draft');

    // The stale Back completion must not restore the old [A, B, C] snapshot.
    resolveBackLoad();
    await back;
    expect(store.getState().navHistory.map((e) => e.threadId)).toEqual(['A', 'B', 'D']);
    expect(store.getState().navHistoryIndex).toBe(2);
    expect(store.getState().composerText).toBe('D draft');
    await store.getState().selectThread('C');
    expect(store.getState()).toMatchObject({ composerText: '  C draft\n', pendingSkillIds: ['skill-c'] });
    await store.getState().selectThread('B');
    expect(store.getState().composerText).toBe('B changed');
    await store.getState().selectThread('D');
    expect(store.getState().composerText).toBe('D draft');
  });
});
