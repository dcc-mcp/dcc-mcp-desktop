import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { cuemeshClient } from '../api/cuemeshClient';
import * as commands from '../api/workbenchCommands';
import { parsePersistedMessagesToTurns, useWorkbenchStore as store } from './useWorkbenchStore';
import { mergeTimelinePages, updateLiveHistory } from '../lib/personalTimeline';
import { policyOnlyFetch } from './sessionPolicy.fixture';
import { SessionPolicyError } from '../api/sessionPolicy'; // legacy fixture
import { selectWorkbenchAppearance } from '../components/WorkbenchAvatar';
import { publishedCatalog } from './modelCatalog.fixture';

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
  vi.stubGlobal('fetch', vi.fn(policyOnlyFetch));
  store.setState({
    activeAgentId: lead, leadAgentId: lead, activeThreadId: id,
    personalEarliestSeq: 51, personalHasMore: true, personalEpisodes: [],
    threads: [{ id, cuemeshSessionId: id, title: 'chat', agentId: lead, updatedAt: '',
      turns: parse(current), running: false, eventCursor: 500 }],
  });
  vi.spyOn(cuemeshClient, 'getSessionPolicy').mockRejectedValue(new SessionPolicyError('legacy'));
  vi.spyOn(cuemeshClient, 'listPersonalLanes').mockResolvedValue({ active: [], recent: [] });
  vi.spyOn(cuemeshClient, 'listSessionApprovals').mockResolvedValue([]);
  return vi.spyOn(cuemeshClient, 'getPersonalTimeline').mockImplementation(async (_, opts) =>
    opts?.beforeSeq ? page(messages.slice(0, 50), false) : page(current, true));
}
afterEach(() => {
  vi.unstubAllGlobals();
  store.setState(initial, true);
  vi.restoreAllMocks();
});

describe('personal timeline windows', () => {
  it('marks an unchanged home timeline real only after a matching session and agent receipt', async () => {
    const timeline = setup();
    const blank = { ...page([], false, 500), total_messages: 0 };
    store.setState({ threads: [{ ...store.getState().threads[0], personalPlaceholder: true, turns: [] }],
      personalTotalMessages: 0, personalEpisodes: [], activeLanes: [] });
    for (const claim of [{ id: 'other', agent_id: lead }, { id, agent_id: 'other' }, { id }]) {
      timeline.mockResolvedValueOnce({ ...blank, session: claim } as typeof blank);
      await store.getState().syncPersonalTimeline();
      expect(store.getState().threads[0].personalPlaceholder).toBe(true);
    }
    timeline.mockResolvedValueOnce({ ...blank, session: { ...blank.session, id, agent_id: lead } });
    await store.getState().syncPersonalTimeline();
    expect(store.getState().threads[0].personalPlaceholder).toBeFalsy();
  });
  it('restores only published viewed images, separately from outputs and without repeating prose', () => {
    const blocks = [
      { kind: 'viewed' as const, images: [
        { ...picture, name: 'C:/renders/view.png' }, { ...picture, data: 'file:///private.png' },
      ] },
      { kind: 'text' as const, text: 'Done' },
    ];
    const [turn] = parsePersistedMessagesToTurns([
      { ...messages[0], blocks },
      { ...messages[1], content: 'Done', blocks, images: [picture] },
    ], lead);
    expect(turn.replyMarkdown).toBe('Done');
    expect(turn.userPictures).toEqual([]);
    expect(turn.replyPictures).toMatchObject([{ alt: 'Preview' }, { alt: 'view.png', viewed: true }]);
    expect(turn.replyPictures?.[0].viewed).toBeUndefined();
  });

  it('updates viewed blocks on live snapshots and clears them on explicit removal', async () => {
    const run = 'live-views';
    setup().mockResolvedValue(page([prompt(run)], false));
    vi.mocked(cuemeshClient.listPersonalLanes).mockResolvedValue({ active: [lane(run)], recent: [] });
    const watch = pendingWatch();
    await store.getState().syncPersonalTimeline();
    const { onEvents } = watch.mock.calls[0][0];
    const row = { ...messages[1], run_id: run };
    const reply = () => store.getState().threads[0].turns[0];
    const snapshot = (seq: number, images: typeof picture[]) => onEvents([{
      id: 'snapshot-' + seq, session_id: id, seq, event_type: 'message.created',
      data: { role: 'assistant', message_id: row.id, run_id: run, attempt: 1 },
    }], seq, [{ ...row, blocks: [{ kind: 'viewed', images }] }]);
    try {
      snapshot(601, [picture]);
      expect(reply().replyPictures).toMatchObject([{ viewed: true, alt: 'Preview' }]);
      snapshot(602, []);
      expect(reply().replyPictures).toEqual([]);
    } finally {
      confirmCancel();
      await store.getState().cancelLaneRun(run);
    }
  });

  it('keeps deltas beyond a polled snapshot even if other events advanced the session cursor', async () => {
    const run = 'live-delta';
    const question = prompt(run);
    const row = { ...messages[1], run_id: run, id: 'plan', content: 'A', images: [{ ...picture, id: 'preview' }] };
    const request = setup().mockResolvedValue(page([question], false));
    vi.mocked(cuemeshClient.listPersonalLanes).mockResolvedValue({ active: [lane(run)], recent: [] });
    const watch = pendingWatch();
    await store.getState().syncPersonalTimeline();
    const { onEvents } = watch.mock.calls[0][0];
    const reply = () => store.getState().threads[0].turns[0];
    const snapshot = (seq: number) => ({
      id: 'event-' + seq, session_id: id, seq, event_type: 'message.created',
      data: { role: 'assistant', message_id: row.id, run_id: run, attempt: 1 },
    });
    const delta = (seq: number, text: string) => ({
      id: 'event-' + seq, session_id: id, seq, event_type: 'prompt.delta',
      data: { delta: text, run_id: run, attempt: 1 },
    });
    try {
      onEvents([snapshot(601)], 601, [row]);
      request.mockResolvedValue(page([question, row], false, 602));
      const poll = store.getState().syncPersonalTimeline();
      onEvents([delta(602, 'B')], 602);
      await poll;
      expect(reply()).toMatchObject({
        replyMarkdown: 'AB', replyPictures: [{ id: 'preview' }], streaming: true,
        replySource: { assistantMessageId: row.id, event: { seq: 602 }, attempt: 1 },
      });
      request.mockResolvedValue(page([question, row], false, 620));
      await store.getState().syncPersonalTimeline();
      onEvents([delta(602, 'B'), delta(603, 'C')], 603);
      expect(reply().replyMarkdown).toBe('ABC');
      expect(store.getState().threads[0].eventCursor).toBe(620);
      onEvents([snapshot(604)], 604, [{ ...row, content: 'corrected', images: [] }]);
      expect(reply().replyMarkdown).toBe('corrected');
      expect(reply().replyPictures).toEqual([]);
      expect(reply().replySource?.event?.seq).toBe(604);
      await store.getState().syncPersonalTimeline();
      expect(reply().replyMarkdown).toBe('corrected');
      expect(reply().replyPictures).toEqual([]);
      const replacement = { ...row, id: 'finished', content: 'published', seq: 3 };
      request.mockResolvedValue(page([question, replacement], false, 621));
      await store.getState().syncPersonalTimeline();
      expect(reply()).toMatchObject({
        replyMarkdown: 'published', streaming: true,
        replySource: { assistantMessageId: 'finished', event: { seq: 604 } },
      });
      request.mockResolvedValue(page([question, row], false, 622));
      await store.getState().syncPersonalTimeline();
      expect(reply()).toMatchObject({ seq: 3, replyMarkdown: 'published', replySource: { assistantMessageId: 'finished' } });
      expect(store.getState().threads[0].eventCursor).toBe(622);
      expect(watch).toHaveBeenCalledOnce();
    } finally {
      confirmCancel();
      await store.getState().cancelLaneRun(run);
    }
  });

  it('discards a pending retry if a poll replaces the prompt ID but keeps the same text and run', async () => {
    const row = { ...prompt('replacement-prompt'), session_id: id, context: { attrs: {
      desktop_file_refs: [{ id: 'note', name: 'note.txt', size: 3 }],
    } } };
    setup().mockResolvedValue(page([{ ...row, id: 'replacement' }], false));
    const failed = { ...parse([row])[0], errorText: 'Failed', failedAtMs: 100 };
    const sendPrompt = vi.fn();
    store.setState({
      threads: [{ ...store.getState().threads[0], turns: [failed] }], modelCatalog: publishedCatalog(), sendPrompt,
    });
    let finish!: (value: string[]) => void;
    vi.spyOn(cuemeshClient, 'getUnresolvedRuns')
      .mockImplementation(() => new Promise<string[]>(resolve => { finish = resolve; }));
    const retry = store.getState().retryFailedTurn(failed.id);
    await store.getState().syncPersonalTimeline();
    finish([]);
    await retry;
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('retries once across a poll that rebuilds an unchanged failure with attachments', async () => {
    const run = 'failed-with-attachments';
    const imageId = 'b'.repeat(32);
    const row = { ...prompt(run), session_id: id, context: { attrs: {
      desktop_image_ids: [imageId], desktop_file_refs: [{ id: 'note', name: 'note.txt', size: 3 }],
    } } };
    setup().mockResolvedValue(page([row], false));
    const failed = { ...parse([row])[0], errorText: 'Failed', failedAtMs: 100, replySource: { attempt: 2 } };
    const sendPrompt = vi.fn();
    store.setState({
      threads: [{ ...store.getState().threads[0], turns: [failed] }], modelCatalog: publishedCatalog(), sendPrompt,
    });
    const read = vi.spyOn(cuemeshClient, 'getSessionImage').mockResolvedValue({
      id: imageId, name: 'preview.png', mime_type: 'image/png', data: picture.data,
    });
    let finish!: (value: string[]) => void;
    const gate = new Promise<string[]>(resolve => { finish = resolve; });
    const reconcile = vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockReturnValue(gate);
    vi.spyOn(cuemeshClient, 'getRun').mockResolvedValue({ id: run, session_id: id, status: 'failed' });
    const retry = store.getState().retryFailedTurn(failed.id);
    await vi.waitFor(() => expect(reconcile).toHaveBeenCalledOnce());
    await store.getState().syncPersonalTimeline();
    const refreshed = store.getState().threads[0].turns[0];
    expect(refreshed).not.toBe(failed);
    finish([]);
    await retry;
    expect(read).toHaveBeenCalledOnce();
    expect(reconcile).toHaveBeenCalledOnce();
    expect(sendPrompt).toHaveBeenCalledExactlyOnceWith(row.content, expect.objectContaining({
      imageRefs: [expect.objectContaining({ uploadedImageId: imageId, uploadedSessionId: id })],
      fileRefs: [expect.objectContaining({ id: 'note', metadataOnly: true })],
    }));
    expect(refreshed.failedAtMs).toBe(100);
    expect(store.getState().threads[0].turns[0].errorText).toBeUndefined();
  });

  it('does not recover withdrawn files and pictures by matching the same text or run', async () => {
    const request = setup();
    const oldId = 'a'.repeat(32);
    const newId = 'b'.repeat(32);
    const row = { ...prompt('same-run'), content: '' };
    const original = { ...row, context: { attrs: {
      desktop_image_ids: [oldId], desktop_file_refs: [{ id: 'old', name: 'old.txt', size: 4 }],
    } } };
    const replacement = { ...row, context: { attrs: {
      desktop_image_ids: [newId], desktop_file_refs: [{ id: 'new', name: 'new.txt', size: 3 }],
    } } };
    const [turn] = parse([original]);
    turn.imageRefs = [{
      id: 'local', uploadedImageId: oldId, uploadedSessionId: id, name: 'old.png', mimeType: 'image/png',
      base64Data: picture.data, dataUrl: 'data:image/png;base64,' + picture.data, kind: 'upload',
    }];
    const existing = store.getState().threads[0];
    store.setState({ personalTotalMessages: 110, threads: [{ ...existing, turns: [turn] }] });
    for (const cursor of [500, 501]) {
      request.mockResolvedValueOnce(page([replacement], false, cursor));
      await store.getState().syncPersonalTimeline();
      expect(store.getState().threads[0].turns).toMatchObject([{
        id: row.id, fileRefs: [{ id: 'new', metadataOnly: true }], referenceImageIds: [newId], imageRefs: [],
      }]);
    }
    const [overlap] = mergeTimelinePages([turn], parse([replacement]));
    expect(overlap.fileRefs.map(file => file.id)).toEqual(['new']);
    expect(overlap.referenceImageIds).toEqual([newId]);
    expect(overlap.imageRefs).toEqual([]);
  });

  it('never carries local selections into another connection with matching file and run IDs', () => {
    const file = { id: 'shared', name: 'notes.txt', size: 4, mime: 'text/plain' };
    const row = { ...prompt('same-run'), session_id: id, context: { attrs: { desktop_file_refs: [file] } } };
    const revision = vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(1);
    const [live] = parse([row]);
    live.fileRefs[0] = { ...live.fileRefs[0], metadataOnly: false, localFile: new File(['data'], file.name) };
    revision.mockReturnValue(2);
    const [newOwner] = parse([row]);
    const result = updateLiveHistory(live, newOwner);
    expect(result.fileRefs[0].metadataOnly).toBe(true);
    expect(result.fileRefs[0].localFile).toBeUndefined();
    expect(result.inputOwner).toEqual(newOwner.inputOwner);
  });

  it('ignores previous-session history returned after the connection changes', async () => {
    setup();
    const before = store.getState().threads[0];
    const revision = vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(1);
    const sync = store.getState().syncPersonalTimeline();
    revision.mockReturnValue(2);
    await sync;
    expect(store.getState().threads[0]).toBe(before);
  });

  it('does not revive a promoted reply or a previous attempt during a stale timeline poll', async () => {
    const run = 'retry-live';
    const row = { ...messages[1], id: 'old', run_id: run, images: [picture] };
    const request = setup().mockResolvedValue(page([prompt(run), row], false));
    vi.mocked(cuemeshClient.listPersonalLanes).mockResolvedValue({ active: [lane(run)], recent: [] });
    const watch = pendingWatch();
    await store.getState().syncPersonalTimeline();
    const { onEvents } = watch.mock.calls[0][0];
    const reply = () => store.getState().threads[0].turns[0];
    try {
      onEvents([{ seq: 601, event_type: 'prompt.reply.promote_to_thought', data: { run_id: run, attempt: 1 } }], 601);
      request.mockResolvedValue(page([prompt(run), row], false, 601));
      await store.getState().syncPersonalTimeline();
      expect(reply().replyMarkdown).toBe('');
      expect(reply().replyPictures).toBeUndefined();
      onEvents([{ seq: 602, event_type: 'prompt.delta', data: { run_id: run, attempt: 2, delta: 'New' } }], 602);
      request.mockResolvedValue(page([prompt(run), row], false, 602));
      await store.getState().syncPersonalTimeline();
      expect(reply().replyMarkdown).toBe('New');
      expect(reply().replyPictures).toBeUndefined();
    } finally {
      confirmCancel();
      await store.getState().cancelLaneRun(run);
    }
  });

  it('replaces a repeated item by message ID without resetting a running sibling or its cursor', () => {
    const row = { ...messages[1], id: 'plan', content: 'A\nA\n' };
    const [live] = parse([messages[0], row]);
    const [snapshot] = parsePersistedMessagesToTurns([
      messages[0], row, { ...row, content: 'A\nB\n', images: [{ ...picture, id: 'picture' }] },
    ], lead);
    expect(snapshot.replyMarkdown).toBe('A\nB\n');
    const result = updateLiveHistory({ ...live, id: 'optimistic', streaming: true,
      replySource: { event: { seq: 33, id: 'event-33' } },
    }, snapshot);
    expect(result).toMatchObject({
      id: 'optimistic', streaming: true, replyMarkdown: 'A\nB\n',
      replySource: { event: { seq: 33, id: 'event-33' }, assistantMessageId: 'plan' },
      replyPictures: [{ id: 'picture' }],
    });
    expect(updateLiveHistory(result, result)).toBe(result);
    expect(updateLiveHistory(result, parse([messages[0]])[0]).replyPictures).toEqual(result.replyPictures);
  });

  it('keeps newer streamed deltas when a timeline poll returns an older snapshot of the same message', () => {
    const row = { ...messages[1], id: 'm1', content: 'A' };
    const [persisted] = parse([messages[0], row]);
    const live = {
      ...persisted,
      streaming: true,
      replyMarkdown: 'AB',
      replySource: { assistantMessageId: 'm1', event: { seq: 40, id: 'event-40' } },
    };
    const merged = updateLiveHistory(live, persisted);
    expect(merged.replyMarkdown).toBe('AB');
    expect(merged.replySource?.assistantMessageId).toBe('m1');
  });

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
    expect(store.getState().threads[0].turns[0].errorText).toBe('Run status unavailable');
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
    expect(store.getState().threads[0].turns[0].errorText).toBe('Run status unavailable');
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
      id: run, session_id: id, status: 'failed', output: 'partial', error: 'HTTP 400 invalid_request_error sample.asset',
    });
    await store.getState().syncPersonalTimeline();
    await vi.waitFor(() => expect(store.getState().threads[0].running).toBe(false));
    request.mockResolvedValue(page([prompt(run), { ...messages[1], run_id: run }], false, 601));
    await store.getState().syncPersonalTimeline();
    expect(store.getState().threads[0].turns[0].errorText).toBe('HTTP 400 (invalid_request_error)');
    expect(JSON.stringify(store.getState().threads[0].turns)).not.toContain('sample.asset');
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

  it('preserves runReviewResolved across non-exact timeline merges and clears it on a new failure or recovery', async () => {
    const run = 'review-merge-run';
    const request = setup().mockResolvedValue(page([prompt(run)], false));
    vi.mocked(cuemeshClient.listPersonalLanes).mockResolvedValue({ active: [], recent: [] });
    await store.getState().syncPersonalTimeline();

    // Mark the failed turn as reviewed with an attachment-like reply difference so the next poll takes the non-exact branch.
    store.setState((state) => ({
      threads: state.threads.map((t) =>
        t.id !== state.threads[0].id
          ? t
          : {
              ...t,
              turns: t.turns.map((turn) => ({
                ...turn,
                streaming: false,
                errorText: 'needs_reconciliation',
                failedAtMs: 1234,
                runReviewResolved: true,
              })),
            },
      ),
    }));

    // Non-exact merge: reply picture forces rebuilding the turn while keeping the same failure record.
    const replyWithPicture = { ...messages[1], run_id: run, content: '', images: [picture] };
    request.mockResolvedValue(page([prompt(run), replyWithPicture], false, 601));
    await store.getState().syncPersonalTimeline();
    let merged = store.getState().threads[0].turns[0];
    expect(merged.errorText).toBe('needs_reconciliation');
    expect(merged.failedAtMs).toBe(1234);
    expect(merged.runReviewResolved).toBe(true);

    // When a new active lane starts for the same run, runReviewResolved must be cleared.
    vi.mocked(cuemeshClient.listPersonalLanes).mockResolvedValue({ active: [lane(run)], recent: [] });
    pendingWatch();
    await store.getState().syncPersonalTimeline();
    merged = store.getState().threads[0].turns[0];
    expect(merged.errorText).toBeUndefined();
    expect(merged.runReviewResolved).toBeUndefined();
  });

  it('clears stale cached 500 errors when authoritative run receipt is completed and blocks duplicate retry', async () => {
    const run = 'run-completed-with-stale-cache';
    const userMsg = { ...prompt(run, 1), session_id: id, content: 'Inspect scene' };
    const replyWithPicture = { ...messages[1], id: 'a-' + run, run_id: run, session_id: id, seq: 2, content: 'Done', images: [picture] };
    const cacheKey = 'dcc_buddy_run_traces_v1';
    const memStorage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => memStorage.get(k) ?? null,
      setItem: (k: string, v: string) => { memStorage.set(k, v); },
      removeItem: (k: string) => { memStorage.delete(k); },
    });
    localStorage.setItem(cacheKey, JSON.stringify({
      [run]: {
        sessionId: id,
        thoughtDurationSec: '1.2',
        steps: [],
        errorText: 'HTTP 500',
        failedAtMs: 123456,
      },
    }));
    const request = setup();
    request.mockResolvedValue(page([userMsg, replyWithPicture], false, 601));
    vi.spyOn(cuemeshClient, 'listRuns').mockResolvedValue([
      { id: run, session_id: id, status: 'completed', completed_at: '2026-12-31T04:00:00.000Z' },
    ]);
    store.setState({
      threads: [{
        ...store.getState().threads[0],
        turns: [{
          ...parse([userMsg, replyWithPicture])[0],
          errorText: 'HTTP 500',
          failedAtMs: 123456,
        }],
      }],
    });

    await store.getState().syncPersonalTimeline();
    const reconciled = store.getState().threads[0].turns[0];
    expect(reconciled.errorText).toBeUndefined();
    expect(reconciled.failedAtMs).toBeUndefined();
    expect(reconciled.interrupted).toBe(false);
    const saved = JSON.parse(localStorage.getItem(cacheKey) || '{}');
    expect(saved[run]?.errorText).toBeUndefined();
    expect(saved[run]?.failedAtMs).toBeUndefined();

    // Even if a stale failure card is still present in memory, retry must recheck getRun and never resubmit.
    const sendPrompt = vi.fn();
    store.setState({
      modelCatalog: publishedCatalog(),
      sendPrompt,
      threads: [{
        ...store.getState().threads[0],
        turns: [{ ...reconciled, errorText: 'HTTP 500', failedAtMs: 123456 }],
      }],
    });
    vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockResolvedValue([]);
    const getRun = vi.spyOn(cuemeshClient, 'getRun').mockResolvedValue({
      id: run,
      session_id: id,
      status: 'completed',
      completed_at: '2026-12-31T04:00:00.000Z',
    });
    await store.getState().retryFailedTurn(reconciled.id);
    expect(getRun).toHaveBeenCalledOnce();
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(store.getState().threads[0].turns[0].errorText).toBeUndefined();
  });

  it('fails closed on retry when run status is unavailable or non-terminal', async () => {
    const run = 'run-unverifiable';
    const userMsg = { ...prompt(run, 1), session_id: id, content: 'Inspect scene' };
    const failed = { ...parse([userMsg])[0], errorText: 'HTTP 500', failedAtMs: 123456 };
    const sendPrompt = vi.fn();
    const showToast = vi.fn();
    setup().mockResolvedValue(page([userMsg], false, 601));
    store.setState({
      modelCatalog: publishedCatalog(),
      sendPrompt,
      showToast,
      threads: [{ ...store.getState().threads[0], turns: [failed] }],
    });
    vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockResolvedValue([]);
    const getRun = vi.spyOn(cuemeshClient, 'getRun').mockRejectedValueOnce(new Error('offline'));
    await store.getState().retryFailedTurn(failed.id);
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(i18n.t('chat.runReview.unavailable'));
    expect(store.getState().threads[0].turns[0].errorText).toBe('HTTP 500');

    getRun.mockResolvedValueOnce({ id: run, session_id: id, status: 'running' });
    await store.getState().retryFailedTurn(failed.id);
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(store.getState().threads[0].turns[0].errorText).toBe('HTTP 500');
  });

  it.each([
    ['empty object', {}],
    ['missing session_id', { id: 'run-identity', status: 'completed' }],
    ['mismatched session_id completed', { id: 'run-identity', session_id: 'other-session', status: 'completed' }],
    ['mismatched session_id failed', { id: 'run-identity', session_id: 'other-session', status: 'failed' }],
    ['missing run id same session failed', { session_id: id, status: 'failed' }],
    ['mismatched run id same session failed', { id: 'run-other', session_id: id, status: 'failed' }],
    ['mismatched run id same session completed', { id: 'run-other', session_id: id, status: 'completed' }],
  ])('fails closed on retry when getRun receipt fails exact (id, session_id) check: %s', async (_label, receipt) => {
    const run = 'run-identity';
    const userMsg = { ...prompt(run, 1), session_id: id, content: 'Inspect scene' };
    const failed = { ...parse([userMsg])[0], errorText: 'HTTP 429', failedAtMs: 123456 };
    const sendPrompt = vi.fn();
    const showToast = vi.fn();
    setup().mockResolvedValue(page([userMsg], false, 601));
    store.setState({
      modelCatalog: publishedCatalog(),
      sendPrompt,
      showToast,
      threads: [{ ...store.getState().threads[0], turns: [failed] }],
    });
    vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockResolvedValue([]);
    vi.spyOn(cuemeshClient, 'getRun').mockResolvedValueOnce(receipt as never);

    await store.getState().retryFailedTurn(failed.id);

    expect(sendPrompt).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(i18n.t('chat.runReview.unavailable'));
    expect(store.getState().threads[0].turns[0].errorText).toBe('HTTP 429');
    expect(store.getState().threads[0].turns[0].failedAtMs).toBe(123456);
  });

  it('reconciles older paginated turns beyond the first 60 messages against authoritative run receipts', async () => {
    const failedAt = '2026-12-31T03:00:00.000Z';
    const completedAt = '2026-12-31T03:05:00.000Z';
    const cacheKey = 'dcc_buddy_run_traces_v1';
    const memStorage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => memStorage.get(k) ?? null,
      setItem: (k: string, v: string) => { memStorage.set(k, v); },
      removeItem: (k: string) => { memStorage.delete(k); },
    });
    localStorage.setItem(cacheKey, JSON.stringify({
      r0: {
        sessionId: id,
        thoughtDurationSec: '0.5',
        steps: [],
        errorText: 'HTTP 502',
        failedAtMs: Date.parse(failedAt),
      },
    }));
    const request = setup();
    const listRuns = vi.spyOn(cuemeshClient, 'listRuns').mockResolvedValue([
      {
        id: 'r0',
        session_id: id,
        status: 'failed',
        error: 'HTTP 502 bad_gateway',
        completed_at: failedAt,
      },
    ]);
    await store.getState().loadOlderPersonalTurns();
    const olderTurn = store.getState().threads[0].turns.find((t) => t.runId === 'r0');
    expect(olderTurn).toMatchObject({
      runId: 'r0',
      errorText: 'HTTP 502',
      failedAtMs: Date.parse(failedAt),
      interrupted: false,
    });

    // When the retained prefix run later completes, syncPersonalTimeline must clear
    // both the in-memory failure and the cached trace error.
    request.mockResolvedValue(page(messages, true, 601));
    listRuns.mockResolvedValue([
      {
        id: 'r0',
        session_id: id,
        status: 'completed',
        completed_at: completedAt,
      },
    ]);
    await store.getState().syncPersonalTimeline();
    const recovered = store.getState().threads[0].turns.find((t) => t.runId === 'r0');
    expect(recovered?.errorText).toBeUndefined();
    expect(recovered?.failedAtMs).toBeUndefined();
    expect(recovered?.interrupted).toBe(false);
    const saved = JSON.parse(localStorage.getItem(cacheKey) || '{}');
    expect(saved.r0?.errorText).toBeUndefined();
    expect(saved.r0?.failedAtMs).toBeUndefined();

    // Also verify loadOlderPersonalTurns clears stale cache entries for completed runs.
    localStorage.setItem(cacheKey, JSON.stringify({
      r0: {
        sessionId: id,
        thoughtDurationSec: '0.5',
        steps: [],
        errorText: 'HTTP 502',
        failedAtMs: Date.parse(failedAt),
      },
    }));
    store.setState({ personalHasMore: true, personalEarliestSeq: 10, personalHistoryLoading: false });
    await store.getState().loadOlderPersonalTurns();
    const savedAfterLoadOlder = JSON.parse(localStorage.getItem(cacheKey) || '{}');
    expect(savedAfterLoadOlder.r0?.errorText).toBeUndefined();
    expect(savedAfterLoadOlder.r0?.failedAtMs).toBeUndefined();
  });
});
