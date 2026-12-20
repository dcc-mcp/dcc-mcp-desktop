import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { cuemeshClient } from '../api/cuemeshClient';
import * as commands from '../api/workbenchCommands';
import { parsePersistedMessagesToTurns, useWorkbenchStore as store } from './useWorkbenchStore';
import { publishedCatalog } from './modelCatalog.fixture';
import { mergeTimelinePages } from '../lib/personalTimeline';
import { selectWorkbenchAppearance } from '../components/WorkbenchAvatar';

const initial = store.getState();
const lead = 'voxy-lead';
const id = 'personal_voxy-lead';
const picture = {
  name: 'Preview', mimeType: 'image/png' as const,
  data: readFileSync('src-tauri/icons/32x32.png').toString('base64'),
};
const messages = Array.from({ length: 110 }, (_, i) => ({
  id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content: 'message ' + i,
  seq: i + 1, run_id: 'r' + Math.floor(i / 2),
}));
const parse = (items: typeof messages) => parsePersistedMessagesToTurns(items, lead);
const current = messages.slice(-60);
const lane = (run_id: string) => ({
  run_id, lane_id: 'l-' + run_id, source: 'desktop', status: 'running',
  prompt_preview: '', created_at: '', updated_at: '',
});
const approval = (run_id: string) => ({
  run_id, session_id: id, approval_id: 'a-' + run_id, title: '', detail: '', options: [],
});
const prompt = (run_id: string, seq = 1) => ({
  run_id, seq, role: 'user', content: 'question', id: 'u-' + run_id,
});
function pendingWatch() {
  return vi.spyOn(cuemeshClient, 'watchSessionRun').mockImplementation(({ runId, signal }) =>
    new Promise(resolve => signal.addEventListener('abort', () =>
      resolve({ id: runId, status: 'cancelled', session_id: id }))));
}
function confirmCancel() {
  vi.spyOn(cuemeshClient, 'cancelRun').mockResolvedValue(undefined);
  vi.spyOn(cuemeshClient, 'getRun').mockImplementation(async runId =>
    ({ id: runId, session_id: id, status: 'cancelled' }));
}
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
  vi.spyOn(cuemeshClient, 'listSessionApprovals').mockResolvedValue([]);
  return vi.spyOn(cuemeshClient, 'getPersonalTimeline').mockImplementation(async (_, opts) =>
    opts?.beforeSeq ? page(messages.slice(0, 50), false) : page(current, true));
}
afterEach(() => {
  store.setState(initial, true);
  vi.restoreAllMocks();
});

describe('personal timeline windows', () => {
  it('keeps parallel prompts in their original positions even when replies arrive in reverse order', () => {
    const rows = [messages[0], messages[2], messages[3], messages[1]]
      .map((message, i) => ({ ...message, seq: i + 1 }));
    const paged = mergeTimelinePages(parse(rows.slice(0, 2)), parse(rows.slice(2)));
    expect(paged.map(turn => turn.id)).toEqual(['m0', 'm2']);
    expect(paged).toEqual(parse(rows));
  });

  it('joins fragments by message identity across every boundary, repeated text and overlapping pages', () => {
    const rows = [messages[0], ...['first', 'same', 'same', 'last'].map((content, i) => ({
      ...messages[1], id: 'fragment' + i, seq: i + 2, content,
    }))];
    const expected = parse(rows);
    expect(expected[0].replyMarkdown).toBe('first\n\nsame\n\nsame\n\nlast');
    for (let i = 1; i < rows.length; i++) {
      expect(mergeTimelinePages(parse(rows.slice(0, i)), parse(rows.slice(i)))).toEqual(expected);
      expect(mergeTimelinePages(parse(rows.slice(0, i + 1)), parse(rows.slice(i)))).toEqual(expected);
    }
    expect(rows.reduceRight((tail, row) => mergeTimelinePages(parse([row]), tail), parse([]))).toEqual(expected);
  });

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

  it('retains split history and pictures across overlapping prepends and rolling refreshes', async () => {
    const run = 'split';
    const rows = [
      prompt(run), prompt('second', 2),
      { ...messages[1], id: 'a1', run_id: run, seq: 3, content: 'first', images: [picture] },
      { ...messages[1], id: 'b', run_id: 'second', seq: 4, content: 'other' },
      { ...messages[1], id: 'a2', run_id: run, seq: 5, content: 'last', images: [picture] },
    ];
    const request = setup();
    const original = store.getState().threads[0];
    store.setState({ personalEarliestSeq: 4, threads: [{ ...original, turns: parse(rows.slice(3)) }] });
    request.mockResolvedValueOnce(page(rows.slice(0, 4), false));
    await store.getState().loadOlderPersonalTurns();
    for (const [index, start] of [3, 4, 2, 3].entries()) {
      request.mockResolvedValueOnce(page(rows.slice(start), true, 610 + index));
      await store.getState().syncPersonalTimeline();
      const turns = store.getState().threads[0].turns;
      expect(turns.map(turn => turn.id)).toEqual(['u-split', 'u-second']);
      expect(turns[0].replyMarkdown).toBe('first\n\nlast');
      expect(turns[0].replyPictures).toHaveLength(2);
      expect(turns[1].replyMarkdown).toBe('other');
    }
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
    const active = { ...parse([current.at(-2)!])[0], streaming: true };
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
    const watcher = pendingWatch();
    await store.getState().refreshActiveLanes();
    expect(store.getState().activeLanes).toHaveLength(1);
    await store.getState().syncPersonalTimeline();
    expect(watcher).toHaveBeenCalledTimes(1);
    expect(store.getState().threads[0]).toMatchObject({ running: true, activeRunId: 'r54' });
    expect(selectWorkbenchAppearance(store.getState()).state).toBe('thinking');
    confirmCancel();
    await store.getState().cancelLaneRun('r54');
    await store.getState().syncPersonalTimeline();
    expect(watcher).toHaveBeenCalledTimes(1);
    expect(store.getState().threads[0].running).toBe(false);
  });

  it('recovers a rejected stop before the prompt is persisted, including its current approval', async () => {
    const run = 'awaiting-persistence';
    setup().mockResolvedValue(page(current, true));
    const thread = store.getState().threads[0];
    const sending = { ...parse([prompt(run)])[0], seq: undefined, streaming: true };
    store.setState({
      showToast: vi.fn(),
      threads: [{ ...thread, running: true, activeRunId: run, turns: [...thread.turns, sending] }],
    });
    const watch = pendingWatch();
    vi.mocked(cuemeshClient.listPersonalLanes).mockResolvedValue({ active: [lane(run)], recent: [] });
    vi.mocked(cuemeshClient.listSessionApprovals).mockResolvedValue([approval(run)]);
    let reject!: (error: Error) => void;
    vi.spyOn(cuemeshClient, 'cancelRun').mockImplementation(() => new Promise<void>((_, r) => { reject = r; }));
    const stop = store.getState().cancelLaneRun(run);
    await store.getState().syncPersonalTimeline();
    expect(watch).not.toHaveBeenCalled();
    reject(new Error('offline'));
    await stop;
    await store.getState().syncPersonalTimeline();
    expect(watch).toHaveBeenCalledTimes(1);
    expect(store.getState().threads[0]).toMatchObject({ activeRunId: run, running: true });
    expect(store.getState().threads[0].turns.at(-1)?.id).toBe(sending.id);
    expect(selectWorkbenchAppearance(store.getState()).state).toBe('waiting');
    confirmCancel();
    await store.getState().cancelLaneRun(run);
  });

  it('suppresses only the pending lane and ignores its aborted watcher after reconnect', async () => {
    const request = setup();
    const pet = vi.spyOn(commands, 'emitBuddyEvent').mockResolvedValue(true);
    store.setState({ oraPhase: 'reason' });
    const run = 'may-still-run';
    const other = 'parallel';
    request.mockResolvedValue(page([prompt(other), prompt(run, 2)], false));
    vi.mocked(cuemeshClient.listPersonalLanes).mockResolvedValue({ active: [lane(other), lane(run)], recent: [] });
    vi.mocked(cuemeshClient.listSessionApprovals).mockResolvedValue([approval(other), approval(run)]);
    const watch = pendingWatch();
    const { syncPersonalTimeline, refreshSessionApprovals, cancelLaneRun } = store.getState();
    await syncPersonalTimeline();
    const first = watch.mock.calls[1][0];
    first.onActivity?.('cua');
    await refreshSessionApprovals(id);
    let accept!: () => void;
    vi.spyOn(cuemeshClient, 'cancelRun').mockImplementation(() => new Promise<void>(r => { accept = r; }));
    vi.spyOn(cuemeshClient, 'getRun').mockResolvedValue({ id: run, session_id: id, status: 'running' });
    const stop = cancelLaneRun(run);
    expect(first.signal.aborted).toBe(true);
    await syncPersonalTimeline();
    await refreshSessionApprovals(id);
    expect(watch).toHaveBeenCalledTimes(2);
    expect(store.getState().threads[0]).toMatchObject({ running: true, activeRunId: other });
    expect(store.getState().oraPhase).toBe('reason');
    expect(pet).not.toHaveBeenCalled();
    expect(store.getState().pendingApprovalsBySession[id]).toEqual([approval(other)]);
    expect(store.getState().runActivity.has(run)).toBe(false);
    accept();
    await stop;
    await syncPersonalTimeline();
    await refreshSessionApprovals(id);
    expect(watch).toHaveBeenCalledTimes(3);
    first.onActivity?.('mcp');
    expect(store.getState().runActivity.has(run)).toBe(false);
    expect(store.getState().pendingApprovalsBySession[id]).toEqual([approval(other), approval(run)]);
    confirmCancel();
    await cancelLaneRun(run);
    await cancelLaneRun(other);
    await refreshSessionApprovals(id);
    expect(store.getState().pendingApprovalsBySession[id]).toEqual([]);
    expect(store.getState().oraPhase).toBe('idle');
    expect(pet).toHaveBeenCalledExactlyOnceWith({ type: 'orav', phase: 'idle' });
  });

  it('drops the failed preempt placeholder and reattaches the original run with a partial reply', async () => {
    const run = 'preempt-target';
    setup().mockResolvedValue(page([prompt(run), { ...messages[1], run_id: run }], false));
    vi.mocked(cuemeshClient.listPersonalLanes).mockResolvedValue({ active: [lane(run)], recent: [] });
    const watch = pendingWatch();
    vi.spyOn(cuemeshClient, 'steerPersonalRun').mockRejectedValue(new Error('offline'));
    store.setState({ showToast: vi.fn() });
    const { syncPersonalTimeline, steerActiveTurn } = store.getState();
    await syncPersonalTimeline();
    expect(watch).toHaveBeenCalledTimes(1);
    watch.mock.calls[0][0].onActivity?.('mcp');
    expect(selectWorkbenchAppearance(store.getState()).state).toBe('mcp');
    await steerActiveTurn('adjust', 'preempt');
    expect(store.getState().threads[0].turns).toHaveLength(1);
    expect(store.getState().runActivity.has(run)).toBe(false);
    await syncPersonalTimeline();
    expect(store.getState().threads[0]).toMatchObject({ running: true, activeRunId: run });
    expect(watch).toHaveBeenCalledTimes(2);
    expect(selectWorkbenchAppearance(store.getState()).state).toBe('speaking');
    const resumed = watch.mock.calls[1][0];
    resumed.onEvents([{ seq: 10, event_type: 'prompt.delta', data: { run_id: run, delta: 'message 1' } }], 10);
    resumed.onEvents([{ seq: 11, event_type: 'prompt.delta', data: { run_id: run, delta: ' continued' } }], 11);
    expect(store.getState().threads[0].turns[0].replyMarkdown).toBe('message 1 continued');
    confirmCancel();
    await store.getState().cancelLaneRun(run);
  });

  it('clears a read error on recovery even when the cursor and persisted reply are unchanged', async () => {
    const run = 'read-interrupted';
    setup().mockResolvedValue(page([prompt(run), { ...messages[1], run_id: run }], false));
    const lanes = vi.mocked(cuemeshClient.listPersonalLanes);
    lanes.mockResolvedValue({ active: [lane(run)], recent: [] });
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockRejectedValue(new Error('read lost'));
    await store.getState().syncPersonalTimeline();
    expect(store.getState().threads[0].turns[0].errorText).toBe('read lost');
    expect(store.getState().lastResult).toBeUndefined();
    lanes.mockResolvedValue({ active: [], recent: [] });
    await store.getState().refreshActiveLanes();
    await store.getState().syncPersonalTimeline();
    expect(store.getState().threads[0].turns[0].errorText).toBeUndefined();
    expect(selectWorkbenchAppearance(store.getState()).state).toBe('idle');
  });

  it('recovers from a read failure with an image-only persisted reply', async () => {
    const run = 'image-recovery';
    const request = setup().mockResolvedValue(page([prompt(run)], false));
    vi.mocked(cuemeshClient.listPersonalLanes).mockResolvedValueOnce({ active: [lane(run)], recent: [] });
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockRejectedValue(new Error('lost'));
    await store.getState().syncPersonalTimeline();
    expect(store.getState().threads[0].turns[0].errorText).toBe('lost');
    const reply = { ...messages[1], run_id: run, content: '', images: [picture] };
    request.mockResolvedValue(page([prompt(run), reply], false, 601));
    await store.getState().syncPersonalTimeline();
    const turn = store.getState().threads[0].turns[0];
    expect(turn.errorText).toBeUndefined();
    expect(turn.replyPictures).toHaveLength(1);
  });

  it('preserves an authoritative failure even when partial output was saved', async () => {
    const run = 'server-failure';
    const request = setup().mockResolvedValue(page([prompt(run)], false));
    vi.mocked(cuemeshClient.listPersonalLanes).mockResolvedValue({ active: [lane(run)], recent: [] });
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({
      id: run, session_id: id, status: 'failed', output: 'partial', error: 'server failure',
    });
    await store.getState().syncPersonalTimeline();
    await vi.waitFor(() => expect(store.getState().threads[0].running).toBe(false));
    request.mockResolvedValue(page([prompt(run), { ...messages[1], run_id: run }], false, 601));
    await store.getState().syncPersonalTimeline();
    expect(store.getState().threads[0].turns[0].errorText).toBe('server failure');
    expect(selectWorkbenchAppearance(store.getState()).state).toBe('failed');
  });

  it('keeps background runs alive on personal-assistant non-cancelling steer (#104)', async () => {
    const bgRun = 'bg-render-1';
    const steeredRunId = 'dispatch-follow-up-2';
    setup().mockResolvedValue(page([prompt(bgRun), { ...messages[1], run_id: bgRun }], false));
    vi.mocked(cuemeshClient.listPersonalLanes).mockResolvedValue({
      active: [lane(bgRun)],
      recent: [],
    });
    pendingWatch();
    const cancelSpy = vi.spyOn(cuemeshClient, 'cancelRun');
    const steerSpy = vi.spyOn(cuemeshClient, 'steerPersonalRun').mockResolvedValue({
      id: steeredRunId,
      session_id: id,
      status: 'running',
      lane_id: 'main',
      cancelled_previous: false,
    });
    const { syncPersonalTimeline, steerActiveTurn } = store.getState();
    await syncPersonalTimeline();

    // Default personal steer must use non-cancelling 'steer' mode and keep the background turn streaming.
    void steerActiveTurn('check progress');
    await vi.waitFor(() => expect(steerSpy).toHaveBeenCalledTimes(1));
    expect(steerSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: bgRun,
        note: 'check progress',
        mode: 'steer',
      }),
    );
    expect(cancelSpy).not.toHaveBeenCalled();
    const turns = store.getState().threads[0].turns;
    expect(turns[0].streaming).toBe(true);
    expect(turns.at(-1)?.userText).toContain('check progress');
  });

  it('never targets an arbitrary parallel background lane when dispatcher has no activeRunId (#104)', async () => {
    setup().mockResolvedValue(page([], false));
    const parallelLane = { ...lane('parallel-worker-99'), lane_id: 'parallel-1' };
    const thread = store.getState().threads[0];
    store.setState({
      threads: [{ ...thread, running: false, activeRunId: undefined }],
      activeLanes: [parallelLane],
      modelCatalog: publishedCatalog('default'),
    });
    const steerSpy = vi.spyOn(cuemeshClient, 'steerPersonalRun');
    const cancelSpy = vi.spyOn(cuemeshClient, 'cancelRun');
    const sendPromptSpy = vi.fn().mockResolvedValue(undefined);
    store.setState({ sendPrompt: sendPromptSpy });

    await store.getState().steerActiveTurn('quick question');

    expect(steerSpy).not.toHaveBeenCalled();
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(sendPromptSpy).toHaveBeenCalledWith('quick question');
    expect(store.getState().activeLanes).toEqual([parallelLane]);
  });

  it('rejects malformed session payloads missing an id during draft materialization', async () => {
    setup().mockResolvedValue(page([], false));
    vi.spyOn(cuemeshClient, 'createSession').mockResolvedValue({} as never);
    const draftId = 'draft:voxy-lead:1';
    store.setState({
      activeThreadId: draftId,
      threads: [
        {
          id: draftId,
          cuemeshSessionId: draftId,
          isDraft: true,
          title: 'New chat',
          agentId: 'voxy-lead',
          updatedAt: '',
          running: false,
          eventCursor: -1,
          turns: [],
        },
      ],
    });
    const materialized = await store.getState().materializeDraftThread(draftId);
    expect(materialized).toBeNull();
    // Draft stays intact and no thread with undefined id/cuemeshSessionId is inserted.
    expect(store.getState().threads.every((t) => typeof t.id === 'string' && typeof t.cuemeshSessionId === 'string')).toBe(true);
  });
});
