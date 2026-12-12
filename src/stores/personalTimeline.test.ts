import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { cuemeshClient } from '../api/cuemeshClient';
import { parsePersistedMessagesToTurns, useWorkbenchStore as store } from './useWorkbenchStore';
import { mergeTimelinePages } from '../lib/personalTimeline';
import { selectWorkbenchAppearance } from '../components/WorkbenchAvatar';

const initial = store.getState();
const lead = 'voxy-lead';
const id = 'personal_voxy-lead';
const messages = Array.from({ length: 110 }, (_, i) => ({
  id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content: 'message ' + i,
  seq: i + 1, run_id: 'r' + Math.floor(i / 2),
}));
const parse = (items: typeof messages) => parsePersistedMessagesToTurns(items, lead);
const current = messages.slice(-60);
function page(items: typeof messages, more: boolean, cursor = 600) {
  return {
    messages: items, has_more: more, total_messages: 110, earliest_seq: items[0]?.seq ?? null,
    event_cursor: cursor, episodes: [], session: { id },
  } as Awaited<ReturnType<typeof cuemeshClient.getPersonalTimeline>>;
}
function setup() {
  store.setState({
    activeAgentId: lead, leadAgentId: lead, activeThreadId: id,
    personalEarliestSeq: 51, personalHasMore: true, personalEpisodes: [],
    threads: [{ id, cuemeshSessionId: id, title: 'chat', agentId: lead, updatedAt: '',
      turns: parse(current), running: false, eventCursor: 500 }],
  });
  vi.spyOn(cuemeshClient, 'listPersonalLanes').mockResolvedValue({ active: [], recent: [] });
  return vi.spyOn(cuemeshClient, 'getPersonalTimeline').mockImplementation(async (_, opts) =>
    opts?.beforeSeq ? page(messages.slice(0, 50), false) : page(current, true));
}
afterEach(() => {
  store.setState(initial, true);
  vi.restoreAllMocks();
});

describe('personal timeline windows', () => {
  it('keeps earlier turns and pagination cursor on a live tail refresh and deduplicates clicks', async () => {
    const request = setup();
    const { loadOlderPersonalTurns, syncPersonalTimeline } = store.getState();
    await Promise.all([loadOlderPersonalTurns(), loadOlderPersonalTurns()]);
    expect(request).toHaveBeenCalledTimes(1);
    const prior = store.getState().threads[0];
    expect(prior.turns).toHaveLength(55);
    const optimistic = { ...prior.turns[0], id: 'sending', runId: undefined, seq: undefined, streaming: true };
    store.setState({ threads: [{ ...prior, running: true, turns: [...prior.turns, optimistic] }] });
    for (let i = 0; i < 3; i++) await syncPersonalTimeline();
    expect(store.getState()).toMatchObject({ personalHasMore: false, personalEarliestSeq: 1, personalHistoryLoading: false });
    const turns = store.getState().threads[0].turns;
    expect(turns).toHaveLength(56);
    expect(turns[0]).toBe(prior.turns[0]);
    expect(turns.at(-1)).toBe(optimistic);
  });

  it('joins a split prompt and reply by run, without duplicating overlapping items', () => {
    const rows = mergeTimelinePages(parse(messages.slice(0, 51)), parse(messages.slice(51)));
    expect(rows).toHaveLength(55);
    expect(rows[25]).toMatchObject({ userText: 'message 50', replyMarkdown: 'message 51', id: 'm50' });
    expect(mergeTimelinePages(rows.slice(0, 26), rows.slice(25))).toHaveLength(55);
  });

  it('ignores a stale load, recovers from an exception and permits a retry', async () => {
    const request = setup();
    const load = store.getState().loadOlderPersonalTurns;
    store.setState({ showToast: vi.fn() });
    request.mockRejectedValueOnce(new Error('offline'));
    await load();
    expect(store.getState().personalHistoryLoading).toBe(false);
    const pending = load();
    store.setState({ personalEarliestSeq: 40 });
    await pending;
    expect(store.getState().threads[0].turns).toHaveLength(30);
    expect(store.getState().personalEarliestSeq).toBe(40);
  });

  it('clears pending approvals and stops displaying an interrupted call immediately', async () => {
    setup();
    const previous = store.getState().threads[0];
    const showToast = vi.fn();
    store.setState({ showToast });
    const active = { ...previous.turns.at(-1)!, streaming: true, runId: 'r54' };
    store.setState({
      threads: [{ ...previous, running: true, activeRunId: 'r54', turns: [active] }],
      pendingApprovalsBySession: { [id]: [{ run_id: 'r54', session_id: id, approval_id: 'a', title: '', detail: '', options: [] }] },
      runActivity: new Map([['r54', { sessionId: id, state: 'mcp' }]]),
    });
    vi.spyOn(cuemeshClient, 'cancelRun').mockRejectedValue(new Error('disconnected'));
    expect(selectWorkbenchAppearance(store.getState()).state).toBe('waiting');
    const cancelling = store.getState().cancelLaneRun('r54');
    expect(selectWorkbenchAppearance(store.getState()).state).toBe('idle');
    expect(store.getState().pendingApprovalsBySession[id]).toHaveLength(0);
    await cancelling;
    expect(showToast).toHaveBeenCalledWith(i18n.t('conversationNav.cancelUnconfirmed'));
    expect(store.getState().runActivity.has('r54')).toBe(false);
    vi.mocked(cuemeshClient.listPersonalLanes).mockResolvedValue({ active: [{
      run_id: 'r54', lane_id: 'l', source: 'desktop', status: 'running', prompt_preview: '', created_at: '', updated_at: '',
    }], recent: [] });
    const stale = page([...current.slice(0, -1)], true);
    vi.mocked(cuemeshClient.getPersonalTimeline).mockResolvedValue(stale);
    const watcher = vi.spyOn(cuemeshClient, 'watchSessionRun');
    await store.getState().refreshActiveLanes();
    expect(store.getState().activeLanes).toHaveLength(0);
    await store.getState().syncPersonalTimeline();
    expect(watcher).not.toHaveBeenCalled();
  });
});
