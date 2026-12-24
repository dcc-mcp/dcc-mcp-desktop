import { createElement as h } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSubagentHeaderControl, AgentSubagentSessionPane } from '@auroraview/agent-ui/subagents';
import { SubagentSessionSplitSurface, SubagentsHeaderControl } from './SubagentSessionSplitSurface';
import { refreshSubagentRoster } from './useSubagentRoster';
import type { RightTab } from '../../types/workbench';

const { send, toast, translate, store } = vi.hoisted(() => ({
  store: { threads: [{ cuemeshSessionId: 'review', running: false }], cuemeshAgents: [] },
  send: vi.fn(), toast: vi.fn(), translate: (key: string) => key,
}));
vi.mock('../../api/tauriLoopbackFetch', () => ({ loopbackAwareFetch: send }));
vi.mock('../../stores/useWorkbenchStore', () => ({
  useWorkbenchStore: (select = (value: unknown) => value) => select({ ...store, showToast: toast }),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }));
vi.mock('../RichMarkdown', () => ({ RichMarkdown: () => null }));
vi.mock('../handoffs/DurableHandoffList', () => ({ DurableHandoffList: () => null }));

const origin = 'http://127.0.0.1:19801';
const tab = (sessionId: string): RightTab => ({
  id: sessionId, sessionId, parentSessionId: 'review', title: sessionId, kind: 'session', fav: '', favBg: '',
});
const view = (id: string) => h(SubagentSessionSplitSurface, { tab: tab(id) });
const json = (obj: unknown) => new Response(JSON.stringify(obj));
const inspect = (id = 'a', status = 'running', run = id + '-run') => json({
  parent_session_id: 'review', messages: [{ id, role: 'user', content: id }],
  subagent: { agent_id: 'checker', label: id, session_id: id, run_id: run, status },
});
const receipt = (status: string, extra = {}) => json({
  agent_id: 'checker', session_id: 'a', id: 'a-run', source: 'subagent', status, ...extra,
});

let ui: ReactTestRenderer;
let poll: () => void;
let bearer: string;
const props = () => ui.root.findByType(AgentSubagentSessionPane).props;
const buttons = () => ui.root.findAllByType('button').filter(b => b.props['data-danger'] === 'true');

beforeEach(() => {
  vi.useFakeTimers();
  store.threads[0].running = false;
  bearer = 'fixture-alpha';
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', {
    location: new URL(origin),
    localStorage: { getItem: (key: string) => key === 'cuemesh_token' ? bearer : null },
    setInterval: (callback: () => void) => { poll = callback; return 1; },
    clearInterval: vi.fn(),
  });
});

afterEach(async () => {
  if (ui) await act(async () => ui.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  send.mockReset();
  toast.mockReset();
});

describe('subagent split pane', () => {
  it('distinguishes a stop request from completion and ignores a second click', async () => {
    send.mockResolvedValueOnce(inspect()).mockResolvedValueOnce(receipt('running'))
      .mockResolvedValueOnce(receipt('cancel_requested')).mockResolvedValueOnce(inspect());
    await act(async () => { ui = create(view('a')); });
    const button = buttons()[0];
    expect(button.props['aria-label']).toBe('subagentControl.stop');
    await act(async () => { button.props.onClick(); button.props.onClick(); });
    const writes = send.mock.calls.filter(([, init]) => init.method === 'POST');
    expect(writes.map(([url]) => url)).toEqual([origin + '/api/v1/runs/a-run/cancel']);
    expect(toast.mock.calls).toEqual([['subagentControl.pending']]);
    expect(buttons()[0].props.disabled).toBe(true);
    send.mockResolvedValueOnce(inspect('a', 'cancelled'));
    await act(async () => poll());
    expect(props().worker.status).toBe('cancelled');
    expect(buttons()).toHaveLength(0);
  });

  it('retains a new queued turn after cancelling the earlier run', async () => {
    send.mockResolvedValueOnce(inspect()).mockResolvedValueOnce(receipt('running'))
      .mockResolvedValueOnce(receipt('cancel_requested')).mockResolvedValueOnce(inspect('a', 'queued', 'a-next'));
    await act(async () => { ui = create(view('a')); });
    await act(async () => { await props().onCancel(); });
    expect(props().worker.runId).toBe('a-next');
    expect(buttons()[0].props.disabled).toBe(false);
    expect(buttons()[0].props['aria-label']).toBe('subagentControl.cancelQueued');
  });

  it('confirms both runs when the first read fails and the follow-up also needs a stop', async () => {
    const follow = { id: 'a-next', source: 'subagent_followup' };
    const next = (status: string) => inspect('a', status, follow.id);
    send.mockResolvedValueOnce(inspect()).mockResolvedValueOnce(receipt('running'))
      .mockResolvedValueOnce(receipt('cancel_requested')).mockResolvedValueOnce(next('running'))
      .mockRejectedValueOnce(new Error('temporary read failure'))
      .mockResolvedValueOnce(receipt('running', follow))
      .mockResolvedValueOnce(receipt('cancel_requested', follow)).mockResolvedValueOnce(next('cancel_requested'))
      .mockResolvedValueOnce(receipt('cancelled', follow)).mockResolvedValueOnce(next('cancelled'))
      .mockResolvedValueOnce(receipt('cancelled', { needs_reconciliation: true }))
      .mockResolvedValueOnce(next('cancelled'));
    await act(async () => { ui = create(view('a')); });
    await act(async () => { await props().onCancel(); });
    await act(async () => vi.advanceTimersByTimeAsync(350));
    expect(props().worker.runId).toBe(follow.id);
    await act(async () => { await props().onCancel(); });
    await act(async () => vi.advanceTimersByTimeAsync(549));
    expect(toast.mock.calls.at(-1)).toEqual(['subagentControl.stopped']);
    // The first run is still due at 300 + 600 ms, independently of the second.
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(toast.mock.calls.at(-1)).toEqual(['subagentControl.uncertain']);
    expect(send.mock.calls.filter(([, init]) => init.method === 'POST').map(([url]) => url))
      .toEqual([origin + '/api/v1/runs/a-run/cancel', origin + '/api/v1/runs/a-next/cancel']);
    expect(send.mock.calls[10][0]).toBe(origin + '/api/v1/runs/a-run');
  });

  it('discards a late poll and a draft after changing tabs', async () => {
    let finish: (reply: Response) => void;
    send.mockResolvedValueOnce(inspect())
      .mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(inspect('b'));
    await act(async () => { ui = create(view('a')); });
    await act(async () => ui.root.findByType('input').props.onChange({ target: { value: 'only a' } }));
    await act(async () => { poll(); poll(); });
    expect(send).toHaveBeenCalledTimes(2);
    await act(async () => ui.update(view('b')));
    await act(async () => finish(inspect()));
    expect(props().worker).toMatchObject({ sessionId: 'b', label: 'b', runId: 'b-run' });
    expect(props().messages.map(m => m.content)).toEqual(['b']);
    expect(ui.root.findByType('input').props.value).toBe('');
  });

  it('does not submit a delayed stop after changing panes during the ownership check', async () => {
    let finish: (reply: Response) => void;
    send.mockResolvedValueOnce(inspect())
      .mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(inspect('b'));
    await act(async () => { ui = create(view('a')); });
    await act(async () => { buttons()[0].props.onClick(); });
    await act(async () => ui.update(view('b')));
    await act(async () => finish(receipt('running')));
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls.some(([, init]) => init.method === 'POST')).toBe(false);
    expect(toast).not.toHaveBeenCalled();
    expect(props().worker.runId).toBe('b-run');
  });

  it('invalidates the stale view when the account changes', async () => {
    send.mockResolvedValueOnce(inspect());
    await act(async () => { ui = create(view('a')); });
    bearer = 'fixture-beta';
    await act(async () => { await props().onCancel(); });
    expect(send).toHaveBeenCalledTimes(1);
    expect(props().messages).toEqual([]);
    expect(buttons()).toHaveLength(0);
    expect(toast.mock.calls).toEqual([['subagentControl.changed']]);
  });

  it.each([
    [{ needs_reconciliation: true }, 'uncertain'],
    [{ original_outcome_unconfirmed: true }, 'uncertain'],
    [{ error: 'blocked_by_uncertain_predecessor: not dispatched' }, 'blocked'],
    [{}, 'stopped'],
  ])('follows the original run when a follow-up has replaced it in the index', async (extra, key) => {
    send.mockResolvedValueOnce(inspect()).mockResolvedValueOnce(receipt('running'))
      .mockResolvedValueOnce(receipt('cancel_requested')).mockResolvedValueOnce(inspect('a', 'queued', 'a-next'))
      .mockResolvedValueOnce(receipt('cancelled', extra)).mockResolvedValueOnce(inspect('a', 'running', 'a-next'));
    await act(async () => { ui = create(view('a')); });
    await act(async () => { await props().onCancel(); });
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(send.mock.calls[4][0]).toBe(origin + '/api/v1/runs/a-run');
    expect(toast.mock.calls).toEqual([['subagentControl.pending'], ['subagentControl.' + key]]);
    expect(props().worker).toMatchObject({ runId: 'a-next', status: 'running' });
    expect(send.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  });

  it('bounds read-only confirmation attempts and never guesses a terminal state', async () => {
    send.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.includes('/subagents/')) return inspect();
      if (init.method === 'POST' || toast.mock.calls.length) return receipt('cancel_requested');
      return receipt('running');
    });
    await act(async () => { ui = create(view('a')); });
    await act(async () => { await props().onCancel(); });
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(toast.mock.calls).toEqual([['subagentControl.pending'], ['subagentControl.unconfirmed']]);
    expect(send.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
    expect(send.mock.calls.filter(([url]) => url.endsWith('/runs/a-run'))).toHaveLength(6);
  });

  it.each(['completed', 'failed', 'cancelled', 'lost'])('reports %s accurately without replaying the write', async status => {
    send.mockResolvedValueOnce(inspect()).mockResolvedValueOnce(receipt('running'));
    if (status === 'lost') send.mockRejectedValueOnce(new Error('private diagnostic'));
    else send.mockResolvedValueOnce(receipt(status));
    send.mockResolvedValueOnce(inspect('a', status === 'lost' ? 'running' : status));
    await act(async () => { ui = create(view('a')); });
    await act(async () => { await props().onCancel(); });
    const result = status === 'lost' ? 'unconfirmed' : status === 'cancelled' ? 'stopped' : 'ended';
    expect(toast.mock.calls).toEqual([['subagentControl.' + result]]);
    expect(send.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  });
});

describe('subagent activity count', () => {
  const header = (parentSessionId = 'review') => h(SubagentsHeaderControl, { parentSessionId });
  const rows = () => ui.root.findByType(AgentSubagentHeaderControl).props.workers;
  const response = (status: string) => json({ children: [
    { agent_id: 'checker', label: 'camera', session_id: 'a', run_id: 'camera-run', status },
  ] });

  it('refreshes after a parent turn, updates the busy count, and stops polling an idle roster', async () => {
    send.mockResolvedValueOnce(json({ children: [] })).mockResolvedValueOnce(json({ children: [] }))
      .mockResolvedValueOnce(json({ children: [] })).mockResolvedValueOnce(response('running'))
      .mockResolvedValueOnce(response('completed'));
    await act(async () => { ui = create(header()); });
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(send).toHaveBeenCalledTimes(1);
    store.threads[0].running = true;
    await act(async () => ui.update(header()));
    store.threads[0].running = false;
    await act(async () => ui.update(header()));
    await act(async () => vi.advanceTimersByTimeAsync(800));
    expect(rows()[0].status).toBe('running');
    await act(async () => vi.advanceTimersByTimeAsync(2400));
    expect(rows()[0].status).toBe('completed');
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(send).toHaveBeenCalledTimes(5);
  });

  it('ignores stale parent responses and limits invalidation to the selected conversation', async () => {
    let finish: (r: Response) => void;
    send.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(json({ children: [] })).mockResolvedValueOnce(response('running'));
    await act(async () => { ui = create(header('other')); });
    await act(async () => ui.update(header()));
    await act(async () => finish(response('completed')));
    expect(rows()).toEqual([]);
    await act(async () => refreshSubagentRoster('other'));
    expect(send).toHaveBeenCalledTimes(2);
    await act(async () => refreshSubagentRoster('review'));
    expect(rows()[0].status).toBe('running');
  });

  it('pauses when hidden and reads fresh evidence on return', async () => {
    const page = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal('document', page);
    send.mockResolvedValueOnce(response('running')).mockResolvedValueOnce(response('cancelled'));
    await act(async () => { ui = create(header()); });
    page.hidden = true;
    await act(async () => { page.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => vi.advanceTimersByTimeAsync(15000));
    expect(send).toHaveBeenCalledTimes(1);
    page.hidden = false;
    await act(async () => { page.dispatchEvent(new Event('visibilitychange')); });
    expect(rows()[0].status).toBe('cancelled');
  });
});
