import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient as client } from '../api/cuemeshClient';
import type { WorkbenchThread } from '../types/workbench';
import { publishedCatalog } from './modelCatalog.fixture';
import { policyFixtureResponse } from './sessionPolicy.fixture';
import { useWorkbenchStore as store } from './useWorkbenchStore';

vi.mock('../api/workbenchCommands', async load => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  emitBuddyEvent: vi.fn(async () => true),
}));

const initial = store.getState();
const get = store.getState;
const agent = 'voxy-lead';
const personal = 'personal_' + agent;
const text = 'Inspect the scene';
const instance = {
  id: 'a0000001-0000-4000-8000-000000000001', app: 'maya', host_pid: 101,
  instance_type: 'gui', access_mode: 'allow',
};
const file = { id: 'note', name: 'note.txt', path: 'note.txt', relativePath: 'note.txt',
  sizeBytes: 4, previewContent: 'note', ext: '.txt', language: 'text' };
const thread = (id: string): WorkbenchThread => ({
  id, cuemeshSessionId: id, agentId: agent, title: 'Fixture', updatedAt: '', turns: [],
  running: false, eventCursor: -1,
});
const owner = (id = personal) => get().threads.find(row => row.id === id)!;
const inventory = vi.fn<() => unknown>();
const post = vi.fn<() => Response | Promise<Response>>();

function history(id: string, cursor: number) {
  return {
    session: { id, agent_id: agent, updated_at: '' }, total_messages: 1, has_more: false,
    earliest_seq: 1, event_cursor: cursor, episodes: [],
    messages: [{ role: 'user', id: 'saved', session_id: id, content: text, seq: 1, run_id: 'other-run' }],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  const origin = 'http://127.0.0.1:7474';
  vi.stubGlobal('window', { location: new URL(origin +
    '/?workbench=personal&surface=auroraview&dcc=maya&dccPid=101&instanceId=' + instance.id) });
  inventory.mockReset().mockReturnValue({ instances: [instance] });
  post.mockReset().mockImplementation(() => new Response(null, { status: 422 }));
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === origin + '/api/v1/dcc/instances' && init?.method === 'GET') return Response.json(await inventory());
    if (url.endsWith('/runs') && init?.method === 'POST') return post();
    return policyFixtureResponse(url, init) ?? new Response(null, { status: 404 });
  }));
  vi.spyOn(client, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(client, 'getUnresolvedRuns').mockResolvedValue([]);
  vi.spyOn(client, 'getPersonalTimeline').mockResolvedValue(
    history(personal, 4) as Awaited<ReturnType<typeof client.getPersonalTimeline>>);
  vi.spyOn(client, 'getSessionMessages').mockImplementation(async id => history(id, 5));
  vi.spyOn(client, 'listPersonalLanes').mockResolvedValue({ active: [], recent: [] });
  vi.spyOn(client, 'discoverModelCatalog').mockResolvedValue(publishedCatalog());
  vi.spyOn(client, 'watchSessionRun').mockResolvedValue({ id: 'accepted', status: 'completed' });
  store.setState({
    threads: [thread(personal), thread('work')], activeThreadId: personal, leadAgentId: agent, activeAgentId: agent,
    liveRosterRevision: client.getConnectionRevision(), cuemeshOnline: true,
    modelCatalog: publishedCatalog(), showToast: vi.fn(), refreshSessionApprovals: vi.fn(),
    refreshActiveLanes: vi.fn(), refreshLiveDccsAndFiles: vi.fn(), refreshPersonalMemory: vi.fn(),
    refreshSceneOutliner: vi.fn(), refreshRuntimeConfig: vi.fn(), refreshTraceLogs: vi.fn(),
    autoFollowDccViewport: false, personalEarliestSeq: 1,
  });
  get().setComposerText(text);
});

afterEach(() => {
  store.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('linked panel send failures without a confirmed run', () => {
  it('survives empty timeline and session snapshots until acknowledgement, without inventing a task', async () => {
    const empty = { ...history(personal, 3), messages: [], total_messages: 0, earliest_seq: null };
    vi.mocked(client.getPersonalTimeline).mockResolvedValue(empty as Awaited<ReturnType<typeof client.getPersonalTimeline>>);
    vi.mocked(client.getSessionMessages).mockResolvedValue(empty);
    inventory.mockReturnValue({ instances: [] });
    await get().sendPrompt();
    const failed = owner().turns[0];
    await get().syncPersonalTimeline();
    await get().selectThread(personal);
    await get().syncPersonalTimeline();
    expect(owner().turns).toEqual([failed]);
    expect(owner().activeRunId).toBeUndefined();
    expect(get().personalTotalMessages).toBe(0);
    get().dismissPanelSendFailure(failed.id);
    await get().selectThread(personal);
    expect(owner().turns).toHaveLength(0);
    expect(get().composerText).toBe(text);
    expect(post).not.toHaveBeenCalled();
    expect(client.watchSessionRun).not.toHaveBeenCalled();
  });

  it('keeps a newer pending message last while polling, without inheriting an older error', async () => {
    await get().sendPrompt();
    const failed = owner().turns[0];
    get().setComposerText('new question');
    const pending = deferred<Response>();
    post.mockReturnValueOnce(pending.promise);
    const sending = get().sendPrompt();
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    await get().syncPersonalTimeline();
    const turns = owner().turns;
    pending.resolve(new Response(null, { status: 422 }));
    await sending;
    expect(turns[1]).toBe(failed);
    expect(turns.at(-1)).toMatchObject({ userText: 'new question', streaming: true });
    expect(turns.at(-1)?.errorText).toBeUndefined();
    expect(get().composerText).toBe('new question');
  });

  it('keeps a locally refused turn once across repeated personal history polls and restores its draft', async () => {
    inventory.mockReturnValue({ instances: [] });
    store.setState({ pendingFiles: [file], quotedSelection: 'note' });
    await get().sendPrompt();
    const failed = owner().turns[0];
    expect(failed).toMatchObject({ streaming: false, errorText: expect.stringContaining('DCC') });
    await get().syncPersonalTimeline();
    await get().syncPersonalTimeline();
    expect(owner().turns.map(turn => turn.id)).toEqual(['saved', failed.id]);
    expect(owner().turns[1]).toBe(failed);
    expect(owner().running).toBe(false);
    expect(get().composerText).toBe(text);
    expect(get().pendingFiles).toEqual([file]);
    expect(get().quotedSelection).toBe('note');
    expect(post).not.toHaveBeenCalled();
    expect(client.watchSessionRun).not.toHaveBeenCalled();
  });

  it('merges a late ordinary history response with the failure that arrived while it was loading', async () => {
    store.setState({ activeThreadId: 'work' });
    const late = deferred<Awaited<ReturnType<typeof client.getSessionMessages>>>();
    vi.mocked(client.getSessionMessages).mockReturnValueOnce(late.promise);
    const loading = get().selectThread('work');
    await get().sendPrompt();
    const failed = owner('work').turns[0];
    expect(failed.errorText).toContain('422');
    late.resolve(history('work', 8));
    await loading;
    await get().selectThread('work');
    expect(owner('work').turns.map(turn => turn.id)).toEqual(['saved', failed.id]);
    expect(get().composerText).toBe(text);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('keeps later edits separate from the failed draft even after switching away and back', async () => {
    const pending = deferred<Response>();
    post.mockReturnValueOnce(pending.promise);
    const sending = get().sendPrompt();
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
    get().setComposerText('later draft');
    await get().selectThread('work');
    get().setComposerText('unrelated');
    pending.resolve(new Response(null, { status: 422 }));
    await sending;
    await get().syncPersonalTimeline();
    expect(get().composerText).toBe('unrelated');
    expect(owner('work').turns.some(turn => turn.errorText)).toBe(false);
    await get().selectThread(personal);
    expect(get().composerText).toBe('later draft');
    expect(owner().turns.at(-1)).toMatchObject({ userText: text, errorText: expect.stringContaining('422') });
    expect(post).toHaveBeenCalledOnce();
  });

  it('does not replay an unconfirmed POST from the restored draft or retry action', async () => {
    post.mockRejectedValueOnce(new Error('lost response'));
    await get().sendPrompt();
    const failed = owner().turns[0];
    expect(failed.runId).toBeUndefined();
    await get().syncPersonalTimeline();
    expect(owner().turns.at(-1)).toBe(failed);
    expect(get().composerText).toBe(text);
    await get().retryFailedTurn(failed.id);
    await get().sendPrompt();
    get().enqueueComposerPrompt();
    expect(get().queuedPrompts).toEqual([]);
    expect(get().composerText).toBe(text);
    expect(post).toHaveBeenCalledOnce();
    expect(client.watchSessionRun).not.toHaveBeenCalled();
  });

  it('requires an explicit acknowledgement and a separate send, with no resurrection from a late poll', async () => {
    post.mockImplementationOnce(() => Response.json({ error: 'private transport text' }, { status: 503 }));
    await get().sendPrompt();
    const failed = owner().turns[0];
    expect(failed.errorText).toContain('503');
    expect(failed.errorText).not.toContain('private transport text');
    const late = deferred<Awaited<ReturnType<typeof client.getPersonalTimeline>>>();
    vi.mocked(client.getPersonalTimeline).mockReturnValueOnce(late.promise);
    const loading = get().syncPersonalTimeline();
    get().dismissPanelSendFailure(failed.id);
    late.resolve(history(personal, 8) as Awaited<ReturnType<typeof client.getPersonalTimeline>>);
    await loading;
    expect(owner().turns.map(turn => turn.id)).toEqual(['saved']);
    expect(get().composerText).toBe(text);
    expect(post).toHaveBeenCalledOnce();
    await get().sendPrompt();
    expect(post).toHaveBeenCalledTimes(2);
    expect(owner().turns.at(-1)?.errorText).toContain('422');
  });

  it('restores an inactive draft and its references to their owner only', async () => {
    store.setState({ pendingFiles: [file], quotedSelection: 'source only' });
    const pending = deferred<Response>();
    post.mockReturnValueOnce(pending.promise);
    const sending = get().sendPrompt();
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
    await get().selectThread('work');
    get().setComposerText('other conversation');
    pending.resolve(new Response(null, { status: 422 }));
    await sending;
    const failed = owner().turns[0];
    get().dismissPanelSendFailure(failed.id);
    expect(get().pendingFiles).toHaveLength(0);
    expect(get().composerText).toBe('other conversation');
    await get().selectThread(personal);
    expect(owner().turns.at(-1)).toBe(failed);
    expect(get().composerText).toBe(text);
    expect(get().pendingFiles).toEqual([file]);
    expect(get().quotedSelection).toBe('source only');
    expect(post).toHaveBeenCalledOnce();
  });

  it('replaces a refused draft once on a deliberate resend and retires it on verified acceptance', async () => {
    inventory.mockReturnValueOnce({ instances: [] });
    await get().sendPrompt();
    await get().sendPrompt();
    expect(owner().turns).toHaveLength(1);
    expect(owner().turns[0].errorText).toContain('422');
    expect(post).toHaveBeenCalledOnce();
    vi.spyOn(client, 'startPersonalRun').mockImplementationOnce(async params => ({
      id: 'accepted', agent_id: agent, session_id: personal, personal_session_id: personal,
      dcc_lock: instance.id, context: params.context, status: 'queued',
    }));
    await Promise.all([get().sendPrompt(), get().sendPrompt()]);
    expect(client.startPersonalRun).toHaveBeenCalledOnce();
    expect(client.watchSessionRun).toHaveBeenCalledOnce();
    expect(owner().turns).toHaveLength(1);
    expect(owner().turns[0].runId).toBe('accepted');
    expect(owner().turns[0].errorText).toBeFalsy();
    expect(get().composerText).toBe('');
    expect(get().draftsByThreadId[personal]).toBeUndefined();
  });

  it('keeps an independent edit and a live parallel lane intact when dismissing the previous error', async () => {
    await get().sendPrompt();
    const failed = owner().turns[0];
    const live = { ...failed, id: 'live', runId: 'live-run', streaming: true, errorText: undefined };
    store.setState({ threads: [{ ...owner(), turns: [failed, live], activeRunId: live.runId, running: true }] });
    get().setComposerText('new prompt');
    get().dismissPanelSendFailure(live.id);
    expect(owner().turns).toHaveLength(2);
    get().dismissPanelSendFailure(failed.id);
    expect(owner().turns).toEqual([live]);
    expect(owner()).toMatchObject({ activeRunId: 'live-run', running: true });
    expect(get().composerText).toBe('new prompt');
    expect(post).toHaveBeenCalledOnce();
  });

  it.each(['session', 'agent', 'connection'])('drops late failure and draft on %s reassignment', async change => {
    const pending = deferred<Response>();
    post.mockReturnValueOnce(pending.promise);
    const sending = get().sendPrompt();
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
    const previous = owner();
    if (change === 'connection') {
      vi.spyOn(client, 'getConnectionRevision').mockReturnValue(client.getConnectionRevision() + 1);
    }
    store.setState({ threads: [{ ...previous,
      ...(change === 'session' && { cuemeshSessionId: 'new-owner' }),
      ...(change === 'agent' && { agentId: 'another' }),
    }], composerText: '' });
    pending.resolve(new Response(null, { status: 422 }));
    await sending;
    expect(get().composerText).toBe('');
    expect(owner().turns).toEqual([]);
    expect(owner().running).toBe(false);
    expect(post).toHaveBeenCalledOnce();
  });
});
