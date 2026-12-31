import { act, createElement as h } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import { bindModelChangeRun, modelChangesByTurn, confirmedModelChange } from '../../stores/modelChanges';
import { useWorkbenchStore as store } from '../../stores/useWorkbenchStore';
import type { ChatTurn, SessionModelCatalog, WorkbenchThread } from '../../types/workbench';
import { ModelChangeAnnouncer, ModelChangeDivider } from './ModelChangeDivider';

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

  it('retains a switch made before admission when history replaces its optimistic turn', () => {
    const source = { ...thread, turns: [{ ...turn, runId: undefined }] };
    const events = confirmedModelChange({ ...store.getState(), threads: [source] }, 8, catalog, selected).modelChanges!;
    const run = { id: 'run-1', session_id: 'session', agent_id: 'agent' };
    const bind = (revision: number, receipt = run) =>
      bindModelChangeRun(events, revision, 'session', 'agent', 'local', receipt);
    expect(bind(9)).toBe(events);
    expect(bind(8, { ...run, session_id: 'other' })).toBe(events);
    expect(bind(8, { ...run, agent_id: 'other' })).toBe(events);
    const saved = bind(8);
    expect(saved[0].sequence).toBe(events[0].sequence);
    expect(bindModelChangeRun(saved, 8, 'session', 'agent', 'local', { ...run, id: 'replacement' })).toBe(saved);
    const history = { ...thread, turns: [{ ...turn, id: 'persisted' }] };
    expect([...modelChangesByTurn(saved, history, 8).keys()]).toEqual(['persisted']);
  });

  it('announces only a new confirmation and stays quiet on navigation or admission', () => {
    let view!: ReactTestRenderer;
    const first = confirmedModelChange(store.getState(), 1, catalog, selected).modelChanges![0];
    const next = { ...first, sequence: first.sequence + 1, from: 'Bravo', to: 'Alpha' };
    act(() => { view = create(h(ModelChangeAnnouncer, { key: 'chat', latest: first })); });
    try {
      const status = () => view.root.findByProps({ 'aria-live': 'polite' });
      expect(status().children).toEqual([]);
      act(() => view.update(h(ModelChangeAnnouncer, { key: 'chat', latest: { ...first, run: 'late' } })));
      expect(status().children).toEqual([]);
      act(() => view.update(h(ModelChangeAnnouncer, { key: 'chat', latest: next })));
      expect(status().children).toHaveLength(1);
      act(() => view.update(h(ModelChangeAnnouncer, { key: 'other', latest: first })));
      expect(status().children).toEqual([]);
    } finally { act(() => view.unmount()); }
  });

  it('keeps an explicit activation through transient WebView blur and closes on an outside action', () => {
    const ownerDocument = new EventTarget();
    const control = { focus: vi.fn(), ownerDocument };
    let view!: ReactTestRenderer;
    act(() => {
      view = create(h(ModelChangeDivider, { from: 'A', to: 'B' }), {
        createNodeMock: element => element.type === 'button' ? control : null,
      });
    });
    try {
      const button = view.root.findByType('button');
      const tip = view.root.findByProps({ role: 'tooltip' });
      const activate = () => button.props.onClick({ currentTarget: control });
      act(() => { button.props.onFocus(); activate(); });
      act(() => button.props.onBlur({ relatedTarget: null }));
      expect(tip.props.hidden).toBe(false);
      expect(button.props['aria-expanded']).toBe(true);
      act(() => { ownerDocument.dispatchEvent(new Event('pointerdown')); });
      expect(tip.props.hidden).toBe(true);
      act(activate);
      expect(tip.props.hidden).toBe(false);
      act(activate);
      expect(tip.props.hidden).toBe(true);
      act(activate);
      act(() => { ownerDocument.dispatchEvent(new Event('focusin')); });
      expect(tip.props.hidden).toBe(true);
      expect(control.focus).not.toHaveBeenCalled();
    } finally { act(() => view.unmount()); }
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
      act(() => { button.props.onPointerEnter(); button.props.onPointerLeave(); });
      expect(tip.props.hidden).toBe(false);
      act(() => { button.props.onPointerEnter(); button.props.onBlur({ relatedTarget: {} }); });
      expect(tip.props.hidden).toBe(false);
      act(() => button.props.onKeyDown({ key: 'Escape', stopPropagation: vi.fn() }));
      expect(tip.props.hidden).toBe(true);
      act(() => { button.props.onPointerLeave(); button.props.onClick({ currentTarget: { focus: vi.fn() } }); });
      expect(tip.props.hidden).toBe(false);
      act(() => button.props.onBlur({ relatedTarget: {} }));
      expect(tip.props.hidden).toBe(true);
    } finally { act(() => view.unmount()); }
  });
});
