import { act, createElement as h } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import { modelChangesByTurn, confirmedModelChange } from '../../stores/modelChanges';
import { useWorkbenchStore as store } from '../../stores/useWorkbenchStore';
import type { ChatTurn, SessionModelCatalog, WorkbenchThread } from '../../types/workbench';
import { ModelChangeDivider } from './ModelChangeDivider';

const initial = store.getState();
const catalog: SessionModelCatalog = {
  source: 'acp_options', sessionManaged: true, modelConfigId: 'model', currentModel: 'a',
  models: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Bravo' }],
  efforts: [], currentEffort: '', tiers: [], currentTier: '',
};
const selected = { ...catalog, currentModel: 'b' };
const turn = { id: 'local', runId: 'run-1', userText: 'Question', replyMarkdown: 'Answer' } as ChatTurn;
const thread: WorkbenchThread = {
  id: 'thread', cuemeshSessionId: 'session', agentId: 'agent', title: 'Conversation', turns: [turn],
  running: false, updatedAt: '', eventCursor: 2,
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected network request'); }));
  store.setState({ activeAgentId: thread.agentId, activeThreadId: thread.id, threads: [thread],
    cuemeshOnline: true, modelCatalog: catalog, modelChanges: [], pendingApprovalsBySession: {},
    pendingModelWrite: null, runtimeChangePending: false, showToast: vi.fn(), composerText: 'kept' });
  vi.spyOn(cuemeshClient, 'isCurrentModelCatalog').mockReturnValue(true);
  vi.spyOn(cuemeshClient, 'rememberModelSelection').mockImplementation(() => {});
});

afterEach(() => {
  store.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('conversation model changes', () => {
  it('records one confirmed choice after the last visible reply and never inserts a synthetic turn', async () => {
    let finish!: () => void;
    const update = vi.spyOn(cuemeshClient, 'changeSessionChoice').mockImplementation(() =>
      new Promise(resolve => { finish = () => resolve({ catalog: selected, resolvedDefault: false }); }));
    const work = store.getState().selectModelOption('b');
    expect(store.getState().modelChanges).toEqual([]);
    expect(store.getState().modelCatalog.currentModel).toBe('a');
    finish();
    await work;
    await store.getState().selectModelOption('b');
    const state = store.getState();
    expect(update).toHaveBeenCalledOnce();
    expect(state.composerText).toBe('kept');
    expect(state.threads[0].turns).toEqual([turn]);
    expect(state.modelChanges).toMatchObject([{ from: 'Alpha', to: 'Bravo', run: 'run-1', turn: 'local' }]);
    const confirmed = { ...thread, turns: [{ ...turn, id: 'server' }, { ...turn, id: 'later', runId: 'run-2' }] };
    const revision = cuemeshClient.getConnectionRevision();
    expect([...modelChangesByTurn(state.modelChanges, confirmed, revision).keys()]).toEqual(['server']);
    expect(modelChangesByTurn(state.modelChanges, confirmed, revision + 1).size).toBe(0);
    expect(modelChangesByTurn(state.modelChanges, { ...thread, agentId: 'other' }, revision).size).toBe(0);
    expect(modelChangesByTurn(state.modelChanges, { ...thread, cuemeshSessionId: 'other' }, revision).size).toBe(0);
  });

  it.each(['failed', 'different', 'unverified', 'left-chat'] as const)('omits a %s receipt', async condition => {
    vi.spyOn(cuemeshClient, 'changeSessionChoice').mockImplementation(async () => {
      if (condition === 'failed') throw new Error('Refused');
      if (condition === 'left-chat') store.setState({ activeThreadId: null });
      return { catalog: condition === 'different' ? catalog : { ...selected, unconfirmed: condition === 'unverified' },
        resolvedDefault: false };
    });
    await store.getState().selectModelOption('b');
    expect(store.getState().modelChanges).toEqual([]);
  });

  it('also records a confirmed agent preference without waiting for another prompt', async () => {
    store.setState({ modelCatalog: { ...catalog, sessionManaged: false, source: 'run_options' } });
    vi.spyOn(cuemeshClient, 'setAgentModel').mockResolvedValue();
    await store.getState().selectModelOption('b');
    expect(store.getState().modelChanges).toMatchObject([{ from: 'Alpha', to: 'Bravo' }]);
  });

  it('does not announce discovery, a new chat, an effort change or hidden activity as a model switch', () => {
    const state = store.getState();
    expect(confirmedModelChange(state, 1, catalog, { ...catalog, currentEffort: 'high' })).toEqual({});
    expect(confirmedModelChange(state, 1, { ...catalog, source: 'default' }, selected)).toEqual({});
    for (const turns of [[], [{ ...turn, source: 'proactive' }]]) {
      expect(confirmedModelChange({ ...state, threads: [{ ...thread, turns }] }, 1, catalog, selected)).toEqual({});
    }
    const result = confirmedModelChange({ ...state, threads: [{ ...thread, turns: [turn, { ...turn, id: 'hidden', source: 'proactive' }] }] },
      1, catalog, selected);
    expect(result.modelChanges?.[0].turn).toBe('local');
  });

  it('shows the context note on hover, focus and touch, and dismisses it on Escape', () => {
    let view!: ReactTestRenderer;
    act(() => { view = create(h(ModelChangeDivider, { from: 'Alpha', to: 'Bravo' })); });
    try {
      const button = view.root.findByType('button');
      const tip = view.root.findByProps({ role: 'tooltip' });
      expect(button.props['aria-describedby']).toBe(tip.props.id);
      expect(tip.props.hidden).toBe(true);
      act(() => button.props.onPointerEnter());
      expect(tip.props.hidden).toBe(false);
      act(() => button.props.onPointerLeave());
      expect(tip.props.hidden).toBe(true);
      act(() => button.props.onFocus());
      expect(tip.props.hidden).toBe(false);
      act(() => button.props.onKeyDown({ key: 'Escape' }));
      expect(tip.props.hidden).toBe(true);
      act(() => button.props.onClick());
      expect(tip.props.hidden).toBe(false);
      act(() => button.props.onBlur());
      expect(tip.props.hidden).toBe(true);
    } finally { act(() => view.unmount()); }
  });
});
