import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cuemeshClient as client, type CueMeshRawSession } from '../api/cuemeshClient';
import { WORKBENCH_PREFS } from '../lib/companionPreferences';
import type { CueMeshAgentProfile, WorkbenchThread } from '../types/workbench';
import { publishedCatalog } from './modelCatalog.fixture';
import { useWorkbenchStore as store } from './useWorkbenchStore';
import { projectCreationObserver } from './projectThread';
import type { CueMeshPromptEvent } from '../api/cuemeshClient';

vi.mock('../api/workbenchCommands', async load => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  getEcosystemStatus: vi.fn(async () => null),
  scanLocalAgents: vi.fn(async () => []),
  invokeNativeListBotBindings: vi.fn(async () => null),
}));
vi.mock('../lib/stagedRefresh', () => ({ runStages: vi.fn(async () => {}), deferToIdle: vi.fn() }));

const initial = store.getState();
const read = store.getState;
const revision = 23;
const stamp = '2026-12-22T12:00:00Z';
const row = (id: string) => ({ id, agent_id: 'lead', status: 'open', updated_at: stamp, title: id });
const draft: WorkbenchThread = { id: 'draft:old', cuemeshSessionId: 'draft:old', isDraft: true, agentId: 'lead',
  title: 'Notes', eventCursor: -1, turns: [], updatedAt: stamp, running: false };
const original = { ...draft, id: 'stored', cuemeshSessionId: 'stored', isDraft: false,
  title: 'Scope', projectDir: '/qa/old', gitBranch: 'branch', worktreePath: '/qa/tree', pinned: true, eventCursor: 9 };
const personal = { ...row('personal_lead'), project_dir: '/qa/personal', git_branch: 'main',
  worktree_path: '/qa/checkouts/lead', pinned: true };
const backlog = Array.from({ length: 40 }, (_, i) => row('recent-' + i));
const older = { ...row('older'), project_dir: '/qa/archive-shot', updated_at: '2025-03-09T00:00:00Z' };
const archived = { ...row('archived'), project_dir: '/qa/archived', archived: true };
const index = [...backlog, older, archived, personal, { ...personal, id: 'personal_other', agent_id: 'other' }];

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Network disabled'); }));
  vi.spyOn(client, 'getConnectionRevision').mockReturnValue(revision);
  vi.spyOn(client, 'listSessions').mockResolvedValue(index);
  vi.spyOn(client, 'getDisplayAccountScope').mockResolvedValue({ revision, account: 'fixture', userId: 'account-qa' });
  store.setState({ bootstrapPhase: 'ready', cuemeshOnline: true, liveRosterRevision: revision,
    leadAgentId: 'lead', activeAgentId: 'lead', activeThreadId: original.id, threads: [draft, original],
    draftsByThreadId: { [draft.id]: 'unsubmitted' }, composerText: 'still typing' });
});

afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  store.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mockBootstrap() {
  const cache = new Map([[WORKBENCH_PREFS, JSON.stringify({ activeAgentId: 'lead', leadAgentId: 'lead' })]]);
  const storage = { getItem: (key: string) => cache.get(key) ?? null,
    setItem: (key: string, value: string) => { cache.set(key, value); }, removeItem: (key: string) => { cache.delete(key); } };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { localStorage: storage });
  vi.spyOn(client, 'getRuntime').mockResolvedValue({});
  vi.spyOn(client, 'listAgents').mockResolvedValue([{ id: 'lead', name: 'Lead', can_chat: true }] as CueMeshAgentProfile[]);
  vi.spyOn(client, 'listRuntimes').mockResolvedValue({ runtimes: [], installedCommands: [],
    inventory: { probes: [], installed: [], pending: false } });
  vi.spyOn(client, 'listBotBindings').mockResolvedValue([]);
  vi.spyOn(client, 'listBots').mockResolvedValue([]);
  vi.spyOn(client, 'getPersonalTimeline').mockResolvedValue({
    session: row('personal_lead'), messages: [], event_cursor: 7, episodes: [], total_messages: 0,
    has_more: false, earliest_seq: null, memory_gauge: null,
  } as unknown as Awaited<ReturnType<typeof client.getPersonalTimeline>>);
  vi.spyOn(client, 'getSessionMessages').mockResolvedValue({ messages: [], event_cursor: -1 });
  vi.spyOn(client, 'discoverModelCatalog').mockResolvedValue(publishedCatalog());
  vi.spyOn(client, 'listSessionApprovals').mockResolvedValue([]);
  vi.spyOn(client, 'listRuns').mockResolvedValue([]);
  return cache;
}

it('includes all unarchived project rows at bootstrap with bounded storage and intact personal metadata', async () => {
  const cache = mockBootstrap();
  await read().bootstrapEcosystem();
  const threads = read().threads;
  expect(threads.find(t => t.id === 'older')).toMatchObject({ projectDir: older.project_dir, historyLoaded: false });
  expect(threads.find(t => t.id === personal.id)).toMatchObject({
    projectDir: personal.project_dir, gitBranch: personal.git_branch, worktreePath: personal.worktree_path, pinned: true,
  });
  expect(threads.some(t => ['archived', 'personal_other'].includes(t.id))).toBe(false);
  expect(threads.filter(t => t.id.startsWith('recent-'))).toHaveLength(24);
  expect(threads).toContain(draft);
  const snapshot = JSON.parse(cache.get('dcc_buddy_bootstrap_cache_v1')!);
  expect(snapshot.threads).toHaveLength(16);
  expect(snapshot.threads.some((t: WorkbenchThread) => t.isDraft || t.turns)).toBe(false);
});

it('keeps the active local draft and composer on a same-connection bootstrap', async () => {
  mockBootstrap();
  store.setState({ activeThreadId: draft.id, newChatThreadId: draft.id, composerText: 'unsaved' });
  await read().bootstrapEcosystem();
  expect(read()).toMatchObject({ activeThreadId: draft.id, composerText: 'unsaved', activeAgentId: 'lead' });
  expect(read().threads).toContain(draft);
  expect(client.getSessionMessages).not.toHaveBeenCalledWith(draft.id);
  expect(client.discoverModelCatalog).toHaveBeenCalledWith('lead', undefined);
});

it.each(['metadata refresh', 'bootstrap refresh'] as const)(
  'keeps older draft-bearing chats navigable during %s', async refresh => {
    mockBootstrap();
    const old = { ...original, projectDir: undefined, pinned: false };
    const recent = { ...old, id: 'recent-0', cuemeshSessionId: 'recent-0' };
    vi.mocked(client.listSessions).mockResolvedValue([...index,
      { ...row(old.id), updated_at: '2025-01-01T00:00:00Z' }]);
    store.setState({ threads: [old, recent], activeThreadId: old.id,
      navHistory: [{ railView: 'home', threadId: old.id }], navHistoryIndex: 0 });
    read().setComposerText('  first draft\n');
    store.setState({ pendingSkillIds: ['first-skill'] });
    await read().selectThread(recent.id);
    read().setComposerText('second draft  ');
    store.setState({ pendingSkillIds: ['second-skill'] });

    if (refresh === 'bootstrap refresh') await read().bootstrapEcosystem();
    else await read().refreshSessionsList();

    expect(read().threads.some(thread => thread.id === old.id)).toBe(true);
    expect(read()).toMatchObject({ activeThreadId: recent.id, composerText: 'second draft  ',
      pendingSkillIds: ['second-skill'] });
    await read().navigateBack();
    expect(read()).toMatchObject({ activeThreadId: old.id, composerText: '  first draft\n',
      pendingSkillIds: ['first-skill'] });
    await read().navigateForward();
    expect(read()).toMatchObject({ activeThreadId: recent.id, composerText: 'second draft  ',
      pendingSkillIds: ['second-skill'] });
    read().setComposerText('');
    await read().selectThread(old.id);
    expect(read().composerText).toBe('  first draft\n');
    await read().selectThread(recent.id);
    expect(read().composerText).toBe('');
  },
);

it('ignores a foreign personal timeline rather than assigning its project or messages to the lead', async () => {
  mockBootstrap();
  vi.mocked(client.getPersonalTimeline).mockResolvedValueOnce({
    session: { ...row('personal_other'), agent_id: 'other', project_dir: '/private' },
    messages: [{ id: 'foreign', role: 'user', content: 'private' }],
  } as unknown as Awaited<ReturnType<typeof client.getPersonalTimeline>>);
  await read().bootstrapEcosystem();
  expect(read().threads.some(t => t.id === 'personal_other')).toBe(false);
  expect(read().threads.find(t => t.id === personal.id)).toMatchObject({ projectDir: personal.project_dir, turns: [] });
});

it('does not reuse composer state from an old connection when the new endpoint repeats the session ID', async () => {
  mockBootstrap();
  store.setState({ liveRosterRevision: revision - 1, composerText: 'old scope', draftsByThreadId: { stored: 'old scope' },
    pendingImages: [{ id: 'previous', kind: 'upload', name: 'qa', mimeType: 'image/png', dataUrl: '', base64Data: '' }] });
  vi.mocked(client.listSessions).mockResolvedValueOnce([row('stored')]);
  await read().bootstrapEcosystem();
  expect(read().activeThreadId).toBe('stored');
  expect(read().composerText).toBe('');
  expect(read().pendingImages).toEqual([]);
  expect(read().draftsByThreadId.stored).toBeUndefined();
  expect(read().threads.find(t => t.id === 'stored')?.projectDir).toBeUndefined();
});

it('does not transfer the old active composer when a server session ID moves to another agent', async () => {
  mockBootstrap();
  store.setState({ threads: [{ ...original, agentId: 'previous' }, draft], activeAgentId: 'previous',
    draftsByThreadId: { stored: 'in progress', [draft.id]: 'unrelated' }, composerText: 'in progress' });
  vi.mocked(client.listSessions).mockResolvedValueOnce([row('stored')]);
  await read().bootstrapEcosystem();
  expect(read().activeAgentId).toBe('lead');
  expect(read().composerText).toBe('');
  expect(read().draftsByThreadId.stored).toBeUndefined();
  expect(read().draftsByThreadId[draft.id]).toBe('unrelated');
  expect(read().threads).toContain(draft);
});

it('keeps a saved background draft out of a new owner’s row during metadata refresh', async () => {
  store.setState({ activeThreadId: draft.id, draftsByThreadId: { stored: 'old', [draft.id]: 'unrelated' } });
  vi.mocked(client.listSessions).mockResolvedValueOnce([{ ...row('stored'), agent_id: 'other' }]);
  await read().refreshSessionsList();
  expect(read().draftsByThreadId.stored).toBeUndefined();
  expect(read().draftsByThreadId[draft.id]).toBe('unrelated');
  expect(read().threads.some(t => t.isDraft && t.agentId === 'lead' && read().draftsByThreadId[t.id] === 'old')).toBe(true);
});

it('retains older project sessions and unrelated drafts without resurrecting an archived active row', async () => {
  store.setState({ threads: [draft, { ...original, id: archived.id, cuemeshSessionId: archived.id }], activeThreadId: archived.id });
  await read().refreshSessionsList();
  expect(read().threads).toContain(draft);
  expect(read().draftsByThreadId[draft.id]).toBe('unsubmitted');
  expect(read().threads.find(t => t.id === older.id)).toMatchObject({ projectDir: older.project_dir });
  expect(read().threads.filter(t => t.id.startsWith('recent-'))).toHaveLength(32);
  expect(read().threads.some(t => ['archived', 'personal_other'].includes(t.id))).toBe(false);
});

it('honors explicit metadata clears and refreshes timestamps without discarding the session cursor', async () => {
  const updated_at = '2026-12-27T01:02:03Z';
  vi.mocked(client.listSessions).mockResolvedValueOnce([{ ...row('stored'), project_dir: null, git_branch: '',
    worktree_path: null, pinned: false, updated_at }]);
  await read().refreshSessionsList();
  expect(read().threads.find(t => t.id === original.id)).toMatchObject({
    projectDir: undefined, gitBranch: undefined, worktreePath: undefined, pinned: false, updatedAt: updated_at, eventCursor: 9,
  });
});

it('never borrows cached titles, turns, pending runs or metadata from a different owner with the same ID', async () => {
  store.setState({ activeThreadId: draft.id, threads: [draft, { ...original, activeRunId: 'private', running: true,
    turns: [{ id: 'previous' } as never], historyLoaded: true }] });
  vi.mocked(client.listSessions).mockResolvedValueOnce([{ ...row('stored'), agent_id: 'other', title: null }]);
  await read().refreshSessionsList();
  const refreshed = read().threads.find(t => t.id === original.id)!;
  expect(refreshed).toMatchObject({ agentId: 'other', projectDir: undefined, pinned: false,
    historyLoaded: false, turns: [], eventCursor: -1, running: false });
  expect(refreshed.title).not.toBe(original.title);
  expect(refreshed.activeRunId).toBeUndefined();
});

it('ignores a session list from a different roster, a retired endpoint or an older refresh', async () => {
  const before = read().threads;
  store.setState({ liveRosterRevision: revision - 1 });
  await read().refreshSessionsList();
  expect(read().threads).toBe(before);
  store.setState({ liveRosterRevision: revision });
  vi.mocked(client.listSessions).mockImplementationOnce(async () => {
    vi.mocked(client.getConnectionRevision).mockReturnValue(revision + 1);
    return [older];
  });
  await read().refreshSessionsList();
  expect(read().threads).toBe(before);
  vi.mocked(client.getConnectionRevision).mockReturnValue(revision);
  let finish!: (value: CueMeshRawSession[]) => void;
  vi.mocked(client.listSessions).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce([{ ...older, project_dir: '/qa/latest' }]);
  const first = read().refreshSessionsList();
  await read().refreshSessionsList();
  finish([older]);
  await first;
  expect(read().threads.find(t => t.id === older.id)?.projectDir).toBe('/qa/latest');
});

it('does not drop a freshly created project after an older list completes in the background', async () => {
  const created = { ...original, id: 'created', cuemeshSessionId: 'created', projectDir: '/qa/new' };
  vi.mocked(client.listSessions).mockImplementationOnce(async () => {
    store.setState(s => ({ threads: [created, ...s.threads], activeThreadId: draft.id }));
    return [row('stored')];
  });
  await read().refreshSessionsList();
  expect(read().threads).toContain(created);
  expect(read().threads).toContain(draft);
});

it('does not publish a repeated or crossed account session over a verified row', async () => {
  const before = read().threads;
  const foreign = { ...row(original.id), account_id: 'foreign', project_dir: '/qa/wrong' };
  const duplicate = { ...row(original.id), project_dir: '/qa/conflict' };
  for (const rows of [[foreign], [row(original.id), duplicate], [{ ...row(original.id), session_id: 'other' }]]) {
    vi.mocked(client.listSessions).mockResolvedValueOnce(rows);
    await read().refreshSessionsList();
    expect(read().threads).toBe(before);
  }
});

it('does not bring back a project after the active row was archived or leave a dangling selection', async () => {
  const archive = { ...row(original.id), archived: true };
  vi.mocked(client.listSessions).mockResolvedValueOnce([archive]);
  await read().refreshSessionsList();
  expect(read().activeThreadId).toBeNull();
  expect(read().composerText).toBe('still typing');
  expect(read().threads).toEqual([draft]);
});

it('rejects a late bootstrap of another connection without publishing stale project metadata', async () => {
  mockBootstrap();
  const before = read().threads;
  vi.mocked(client.getPersonalTimeline).mockImplementationOnce(async () => {
    vi.mocked(client.getConnectionRevision).mockReturnValue(revision + 1);
    throw new Error('disconnected');
  });
  await read().bootstrapEcosystem();
  expect(read().threads).toBe(before);
  expect(read().liveRosterRevision).toBeUndefined();
  expect(client.discoverModelCatalog).not.toHaveBeenCalled();
});

it('keeps a cleared project cleared after a refresh, even on a formerly pinned personal session', async () => {
  store.setState({ activeThreadId: draft.id, threads: [draft, { ...original, id: personal.id, cuemeshSessionId: personal.id }] });
  vi.mocked(client.listSessions).mockResolvedValueOnce([{ ...personal, pinned: false, project_dir: '',
    worktree_path: null, git_branch: null }]);
  await read().refreshSessionsList();
  expect(read().threads.find(t => t.id === personal.id)).toMatchObject({
    pinned: false, projectDir: undefined, worktreePath: undefined, gitBranch: undefined,
  });
});

const completed: CueMeshPromptEvent = {
  seq: 3, event_type: 'prompt.tool.completed', session_id: 'personal_lead',
  data: { run_id: 'run', tool_id: 'tool', tool_name: 'mcp__cuemesh__create_project', attempt: 1 },
};
const result = { id: 'run', agent_id: 'lead', session_id: 'personal_lead', status: 'completed' };

function observe() {
  store.setState({ cuemeshAgents: [{ id: 'lead', role: 'lead', name: 'Lead' }] as CueMeshAgentProfile[] });
  return projectCreationObserver(read(), revision, result.session_id, result.id)!;
}

it('invalidates a background list once only after the exact lead tool and run both complete', () => {
  const observer = observe();
  observer.events([{ ...completed, event_type: 'prompt.tool.started' }]);
  observer.events([{ ...completed, seq: 4, data: { ...completed.data, tool_name: undefined } }]);
  expect(observer.finish(result, read(), revision)).toBe(true);
  expect(observer.finish(result, read(), revision)).toBe(false);
});

it.each(['failed', 'cancelled', 'partial', 'text', 'foreign-agent', 'foreign-session', 'foreign-run', 'reconnect',
  'superseded-attempt', 'tool-error', 'already-projected'])('ignores %s when invalidating the registry', condition => {
  const observer = observe();
  const event = { ...completed, data: { ...completed.data } };
  if (condition === 'partial') event.event_type = 'prompt.tool.started';
  if (condition === 'text') event.data = { ...event.data, tool_name: 'other', title: 'create_project' };
  if (condition === 'foreign-session') event.session_id = 'personal_other';
  if (condition === 'foreign-run') event.data.run_id = 'not-ours';
  if (condition === 'tool-error') event.data.error = 'failed';
  observer.events([event]);
  if (condition === 'superseded-attempt') observer.events([{
    seq: 4, event_type: 'prompt.started', session_id: result.session_id, data: { run_id: result.id, attempt: 2 },
  }]);
  if (condition === 'already-projected') {
    const active = { ...original, id: result.session_id, cuemeshSessionId: result.session_id, turns: [
      { runId: result.id, steps: [{ status: 'done', toolName: 'create_project' }] } as never,
    ] };
    store.setState({ activeThreadId: active.id, threads: [active] });
  }
  const receipt = { ...result };
  if (condition === 'failed' || condition === 'cancelled') receipt.status = condition;
  if (condition === 'foreign-agent') receipt.agent_id = 'other';
  expect(observer.finish(receipt, read(), condition === 'reconnect' ? revision + 1 : revision)).toBe(false);
});
