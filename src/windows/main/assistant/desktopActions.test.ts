import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { AgentDeliverableLibrary } from '@auroraview/agent-ui/deliverables';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { LibraryView } from '../LibraryView';
import { cuemeshClient } from '../../../api/cuemeshClient';
import type { ClientSurfaceActionEvent } from '../../../api/surfaceBridgeClient';
import * as platform from '../../../platform/platformAdapter';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type { WorkbenchThread } from '../../../types/workbench';
import { useCollaborationNavigation } from '../collaboration/navigation';
import { ASSISTANT_ACTIONS, handleAssistantAction, isAssistantAction, navigateCollaborationInbox } from './desktopActions';
import { dispatchScopedAction, scopedSession } from './scopedActions';

const inspect = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', async (original) => ({
  ...await original<typeof import('@tauri-apps/api/core')>(), invoke: inspect,
}));

const origin = 'http://127.0.0.1:17834';
const studio = 'http://127.0.0.1:17904';
const initial = useWorkbenchStore.getState();
const initialUrl = cuemeshClient.getBaseUrl();
const initialStudio = cuemeshClient.getStudioBridgeUrl();
const state = useWorkbenchStore.getState;
const set = useWorkbenchStore.setState;
const at = '2026-12-25T12:00:00Z';
const project = '/projects/Film';
const thread: WorkbenchThread = {
  id: 'main', cuemeshSessionId: 'session-a', agentId: 'lead', title: 'Renders',
  projectDir: project, running: false, eventCursor: 0, updatedAt: at, historyLoaded: true,
  turns: [{
    id: 'm1', timestamp: '12:00', startedAtMs: Date.parse(at), agentId: 'lead',
    replyMarkdown: '![first](/artifacts/first.png) ![second](/artifacts/second.png)',
    userText: 'sensitive prompt', thoughtText: 'private reasoning', thoughtDurationSec: '',
    fileRefs: [], imageRefs: [], dccRefs: [], skillChips: [], steps: [], steeredNotes: [], streaming: false,
  }],
};
const other = { ...thread, id: 'second', cuemeshSessionId: 'session-b', turns: [] };
const sources = ['alpha', 'beta', 'disabled', 'offline'].map((id) => ({
  id, driver: 'github', name: id, enabled: id !== 'disabled',
  endpoint: 'private endpoint', health: { status: id === 'offline' ? 'offline' : 'online', checked_at: at },
}));
const issues = sources.map(({ id }) => ({
  id: 'issue-' + id, key: id, title: id + ' task', status_state: 'in_progress', updated_at: at,
  metadata: { project: 'Film' }, external_bindings: [{ tracker_id: id, external_id: 'same-id' }],
  bound_sessions: [{ session_id: 'assigned-' + id }], comments: [{ body: 'sensitive comment' }],
}));
const inbox = sources.map(({ id }) => ({
  kind: 'tracker_attention', title: id + ' attention', tracker_id: id, external_id: 'same-id',
  agent_session: { session_id: 'assigned-' + id, updated_at: at },
}));
const reviews = sources.map(({ id }) => ({
  id: 'same-review', issue_id: 'issue-' + id, title: id + ' review', project: 'Film',
  status: 'open', linked_at: at, url: 'https://example.invalid/private',
}));
const asset = {
  id: 'one', title: 'First', kind: 'image', path: '/artifacts/first.png',
  session_id: 'session-a', agent_id: 'lead', created_at: '2026-12-26T14:30:00+08:00',
  preview_url: 'https://example.invalid/private', snippet: 'sensitive snippet',
};
const space = { id: 'space-1', title: 'Film review', author_agent: 'lead', project_id: project, updated_at: at };
const outputs = [
  asset,
  { ...asset, id: 'movie', path: '/artifacts/final.mp4', title: 'Final', kind: 'video', session_id: 'session-b' },
  { ...asset, id: 'wrong', session_id: 'session-other', title: 'private thread', path: '/artifacts/unseen.png' },
  { ...asset, id: 'agent', agent_id: 'foreign', title: 'private agent', path: '/artifacts/agent.png' },
  { ...asset, id: 'parent', session_id: 'forged', parent_session_id: 'session-a',
    title: 'unverified child', path: '/artifacts/forged.png' },
];

function fixtures(): Record<string, unknown> {
  return {
    '/api/v1/issues': { items: issues, sources, projects: [{ name: 'private project' }] },
    '/api/v1/trackers': { trackers: sources },
    '/api/v1/issues/prs': { items: reviews },
    '/api/v1/inbox/needs-you': { items: inbox },
    '/api/v1/library/outputs': { items: outputs },
    '/api/v1/sessions/session-a/subagents': { children: [] },
    '/api/v1/artifacts': { artifacts: [space, { ...space, id: 'foreign', title: 'private space', author_agent: 'other' }] },
    '/api/v1/artifacts/space-1': space,
    '/api/v1/accounts/me': { account_id: 'fixture-account' },
  };
}

let api: Record<string, unknown>;
let token: string | null;
const transport = vi.fn(async (input: string, _init?: RequestInit) => {
  const url = new URL(input);
  if (url.origin !== origin && url.origin !== studio) throw new Error('Unexpected destination');
  const value = api[url.pathname];
  if (typeof value === 'function') return value();
  if (value instanceof Response) return value;
  if (!value) return new Response(null, { status: 404 });
  return Response.json(value);
});

function call(action: string, params: Record<string, unknown> = {}, overrides: Partial<ClientSurfaceActionEvent> = {}) {
  return handleAssistantAction({
    action, params, id: 'event', seq: 1, agentId: 'lead', sessionId: 'session-a', runId: 'run',
    createdAt: new Date().toISOString(), ...overrides,
  });
}

it('only lets the currently bound agent inspect and draw on its own desktop', async () => {
  const request = {
    action: 'compose_home_art', params: { operation: 'inspect' }, id: 'event', seq: 1,
    agentId: 'lead', sessionId: 'session-a', runId: 'run', targetClientId: 'desktop',
    createdAt: new Date().toISOString(),
  };
  const dispatch = (overrides: Partial<ClientSurfaceActionEvent>) =>
    dispatchScopedAction({ ...request, ...overrides }, 'desktop', () => true);
  for (const patch of [{ targetClientId: 'other' }, { sessionId: 'session-b' }, { agentId: 'peer' }]) {
    expect((await dispatch(patch)).error).toBe('denied');
  }
  const inspected = await dispatch({});
  expect(inspected.result).toMatchObject({ status: 'ok', authored: false });
  expect(JSON.stringify(inspected)).not.toContain('sensitive');
  const params = { operation: 'compose', palette: 'jade', layout: 'arc', accents: ['leaf'],
    scene: inspected.result?.scene, date: inspected.result?.date };
  expect((await dispatch({ params })).result).toMatchObject({ status: 'ok', authored: true, palette: 'jade' });
});

async function list(action: 'list_collaboration_items' | 'query_library', params: Record<string, unknown> = {}) {
  const result = await call(action, params);
  if (!result || !('items' in result)) throw new Error('Unexpected result ' + JSON.stringify(result));
  return result;
}

beforeEach(() => {
  api = fixtures();
  token = null;
  const localStorage = { getItem: (key: string) => key === 'cuemesh_token' ? token : null, setItem: vi.fn() };
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: new URL(origin), localStorage, requestAnimationFrame: (fn: () => void) => fn(),
  }));
  vi.stubGlobal('fetch', transport);
  cuemeshClient.setEndpoint(origin, undefined, studio);
  vi.spyOn(cuemeshClient, 'postTraceLog').mockResolvedValue(undefined);
  set({
    bootstrapPhase: 'ready', cuemeshOnline: true, leadAgentId: 'lead', activeAgentId: 'lead',
    threads: [thread, other], activeThreadId: thread.id, liveRosterRevision: cuemeshClient.getConnectionRevision(),
    rightTabs: [], rightPaneCollapsed: true, railView: 'home',
  });
});

afterEach(() => {
  useWorkbenchStore.setState(initial, true);
  useCollaborationNavigation.setState({ pending: null, selection: null });
  cuemeshClient.setEndpoint(initialUrl, undefined, initialStudio);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('desktop assistant contract', () => {
  it('binds a request to the active desktop, account, roster and session and drops stale replies', async () => {
    const event = {
      action: 'query_library', params: { limit: 2 }, id: 'query', seq: 1, agentId: 'lead',
      sessionId: 'session-a', targetClientId: 'desktop-a', createdAt: new Date().toISOString(),
    };
    const current = () => true;
    expect(scopedSession(state())).toBe('session-a');
    for (const invalid of [
      { targetClientId: undefined }, { targetClientId: 'another' },
      { agentId: 'another' }, { sessionId: 'session-b' },
    ]) {
      expect(await dispatchScopedAction({ ...event, ...invalid }, 'desktop-a', current))
        .toEqual({ ok: false, error: 'denied' });
    }
    for (const createdAt of ['invalid', new Date(Date.now() - 125_000).toISOString()]) {
      expect(await dispatchScopedAction({ ...event, createdAt }, 'desktop-a', current))
        .toEqual({ ok: false, error: 'stale' });
    }
    expect(await dispatchScopedAction({ ...event, action: 'manage_sidebar' }, 'desktop-a', current))
      .toEqual({ ok: false, error: 'profile_unavailable' });
    expect(transport).not.toHaveBeenCalled();
    expect(await dispatchScopedAction(event, 'desktop-a', current))
      .toMatchObject({ ok: true, result: { status: 'ok', items: [expect.anything(), expect.anything()] } });
    let connected = true;
    api['/api/v1/library/outputs'] = () => {
      connected = false;
      return Response.json({ items: outputs });
    };
    expect(await dispatchScopedAction(event, 'desktop-a', () => connected)).toEqual({ ok: false, error: 'stale' });
    set({ activeAgentId: 'someone-else' });
    expect(scopedSession(state())).toBeNull();
  });

  it('delegates unrelated requests and fails closed before fetching invalid or unscoped requests', async () => {
    expect(ASSISTANT_ACTIONS).toHaveLength(5);
    expect(isAssistantAction('toString')).toBe(false);
    expect(await call('other')).toBeNull();
    for (const params of [
      { source: 'oops' }, { limit: 101 }, { offset: -1 }, { kind: 'all' }, { threadId: ' ' },
      { from: '2026-02-31' }, { to: 'not a date' }, { from: at, to: at },
    ]) expect(await call('query_library', params)).toEqual({ status: 'invalid_params' });
    expect(await call('open_library_item', { path: '/tmp/secret' })).toEqual({ status: 'invalid_params' });
    expect(await call('open_collaboration_item')).toEqual({ status: 'invalid_params' });
    expect(await call('query_library', {}, { sessionId: 'session-b' })).toEqual({ status: 'denied' });
    expect(await call('query_library', {}, { agentId: 'other' })).toEqual({ status: 'denied' });
    token = 'unrelated-account';
    expect(await call('get_collaboration_state')).toEqual({ status: 'denied' });
    set({ cuemeshOnline: false });
    expect(await call('get_collaboration_state')).toEqual({ status: 'disconnected' });
    expect(transport).not.toHaveBeenCalled();
  });

  it('drops outstanding reads when credentials or the live roster change', async () => {
    api['/api/v1/trackers'] = () => {
      token = 'changed';
      return Response.json({ trackers: sources });
    };
    expect(await call('list_collaboration_items')).toEqual({ status: 'stale' });
    token = null;
    api['/api/v1/library/outputs'] = () => {
      set({ threads: [thread, { ...other, worktreePath: '/other' }] });
      return Response.json({ items: outputs });
    };
    expect(await call('query_library')).toEqual({ status: 'stale' });
    api['/api/v1/library/outputs'] = () => {
      set({ liveRosterRevision: -1 });
      return Response.json({ items: outputs });
    };
    expect(await call('query_library')).toEqual({ status: 'stale' });
    expect(await call('get_collaboration_state')).toEqual({ status: 'stale' });
  });
});

describe('Collaboration', () => {
  it('scopes overlapping projects and identical tracker and review IDs before counting and opening', async () => {
    useCollaborationNavigation.setState({
      selection: { source: 'alpha', project: 'Film', agentId: 'lead', revision: state().liveRosterRevision! },
    });
    const summary = await call('get_collaboration_state');
    expect(summary).toMatchObject({
      status: 'ok', selectedProject: 'Film', selectedSource: 'alpha',
      counts: { tasks: 1, reviews: 1, inbox: 1 }, fetchedAt: expect.any(String),
      projects: [{ name: 'Film', count: 1 }],
    });
    expect(JSON.stringify(summary)).not.toMatch(/disabled|private|endpoint|sensitive/);
    const alpha = await list('list_collaboration_items');
    expect(alpha.items.map((i) => i.title)).toEqual(['alpha attention', 'alpha task', 'alpha review']);
    expect(JSON.stringify(alpha)).not.toMatch(/beta|disabled|offline|private|sensitive|assigned-/);
    const beta = await list('list_collaboration_items', { source: 'beta', project: 'Film', kind: 'review' });
    expect(beta.items.map((i) => i.title)).toEqual(['beta review']);
    expect(beta.items[0].id).not.toBe(alpha.items[2].id);
    expect(await call('open_collaboration_item', { id: beta.items[0].id, source: 'alpha' })).toEqual({ status: 'denied' });
    expect(state().railView).toBe('home');
    for (const [i, tab] of ['needs_you', 'list', 'prs'].entries()) {
      expect(await call('open_collaboration_item', { id: alpha.items[i].id })).toMatchObject({ status: 'ok', tab });
      expect(useCollaborationNavigation.getState().pending).toMatchObject({ source: 'alpha', project: 'Film', tab });
      expect(state().railView).toBe('work');
    }
    expect(navigateCollaborationInbox()).toBe(true);
    expect(useCollaborationNavigation.getState().pending?.tab).toBe('needs_you');
  });

  it('never turns a denied, offline or partially disconnected source into an empty list', async () => {
    const all = await list('list_collaboration_items');
    expect(all.total).toBe(6);
    expect(JSON.stringify(all)).not.toMatch(/disabled|offline/);
    expect(await call('list_collaboration_items', { project: 'Missing' })).toMatchObject({ status: 'empty', items: [] });
    for (const source of ['disabled', 'unknown']) {
      expect(await call('list_collaboration_items', { source })).toEqual({ status: 'denied' });
    }
    expect(await call('get_collaboration_state', { source: 'offline' })).toEqual({ status: 'disconnected' });
    api['/api/v1/issues/prs'] = Response.json({ error: 'private error' }, { status: 403 });
    expect(await call('get_collaboration_state')).toEqual({ status: 'denied' });
    api['/api/v1/issues/prs'] = new Response('internal', { status: 503 });
    expect(await call('list_collaboration_items')).toEqual({ status: 'disconnected' });
  });
});

describe('Library', () => {
  it('matches the LibraryView host projection across all sources and the project and text filters', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let view: ReturnType<typeof create>;
    await act(async () => { view = create(createElement(LibraryView)); });
    try {
      const titles = () => view.root.findByType(AgentDeliverableLibrary).props.items
        .map((item: { title: string }) => item.title);
      const all = await list('query_library');
      expect(titles()).toEqual(all.items.map((item) => item.title));
      await act(async () => {
        view.root.findByProps({ 'aria-label': i18n.t('materials.project') }).props
          .onChange({ currentTarget: { value: project } });
        view.root.findByProps({ 'aria-label': i18n.t('materials.search') }).props
          .onChange({ currentTarget: { value: 'first' } });
      });
      const filtered = await list('query_library', { project, query: 'first' });
      expect(titles()).toEqual(['First']);
      expect(titles()).toEqual(filtered.items.map((item) => item.title));
    } finally {
      act(() => { view.unmount(); });
    }
  });

  it('keeps sent-material search, scene shortcuts and workspace files independent of assistant results', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const file = {
      path: project + '/notes.txt', name: 'notes.txt', relativePath: 'notes.txt',
      ext: 'txt', language: 'text', sizeBytes: 10, updatedAt: at, source: 'workspace' as const,
    };
    const host = {
      refreshSceneOutliner: vi.fn(), triggerDccDeepLink: vi.fn(), openFileInRightPane: vi.fn(),
      attachWorkspaceFile: vi.fn(), selectThread: vi.fn(async () => {}), showToast: vi.fn(),
    };
    set({
      ...host, sceneOutlinerDcc: 'blender', workspaceFiles: [file],
      instances: ['blender', 'houdini'].map((dccApp) => ({
        dccApp, id: dccApp, name: dccApp, online: true, protocol: 'mcp', port: '', version: '',
        nodes: [], loadedSkills: [], scene: '',
      })),
      sceneOutlinerObjects: [{ name: 'Key', path: 'Key', type: 'lamp', uri: 'dcc://blender/key' }],
    });
    const search = vi.spyOn(cuemeshClient, 'searchSessions').mockResolvedValue([]);
    let view: ReturnType<typeof create>;
    let system: ReturnType<typeof create>;
    await act(async () => { view = create(createElement(LibraryView)); });
    const library = () => view.root.findByType(AgentDeliverableLibrary).props;
    const change = (name: string, value: string) => act(() => {
      view.root.findByProps({ 'aria-label': i18n.t('materials.' + name) }).props.onChange({ currentTarget: { value } });
    });
    try {
      act(() => { system = create(library().systemSlot); });
      act(() => { for (const button of system.root.findAllByType('button')) button.props.onClick(); });
      expect(host.refreshSceneOutliner).toHaveBeenCalledWith('houdini');
      expect(host.triggerDccDeepLink).toHaveBeenCalledWith('dcc://blender/key');
      expect(view.root.findByProps({ 'data-testid': 'resources-files' }).props['aria-pressed']).toBe(true);
      expect(host.openFileInRightPane).not.toHaveBeenCalled();
      act(() => { view.root.findByProps({ 'data-testid': 'resources-library' }).props.onClick(); });
      expect(host.attachWorkspaceFile).toHaveBeenCalledWith(file);
      const all = await list('query_library');
      expect(JSON.stringify(all.items)).not.toMatch(/notes.txt|dcc:|sensitive/);
      change('type', 'sent');
      change('search', 'sensitive');
      await act(async () => { view.root.findAllByType('form')[0].props.onSubmit({ preventDefault: vi.fn() }); });
      expect(search).toHaveBeenCalledWith(expect.objectContaining({ query: 'sensitive', agentId: 'lead' }));
      change('type', 'text');
      await act(async () => { view.root.findByProps({ title: 'sensitive prompt' }).props.onClick(); });
      expect(host.selectThread).toHaveBeenCalledWith(thread.id);
      change('search', '');
      change('type', 'output');
      await act(async () => { library().onPreview(library().items.find((i: {kind: string}) => i.kind === 'space')); });
      expect(state().rightTabs[0].artifactId).toBe(space.id);
      await act(async () => { library().onJumpToTurn(library().items.find((i: {kind: string}) => i.kind === 'space')); });
      expect(host.showToast).toHaveBeenCalledWith(i18n.t('materials.notLoaded'));
      act(() => { library().onCreateSpace(); });
      api['/api/v1/library/outputs'] = new Response(null, { status: 403 });
      await act(async () => { library().onRefresh(); });
      expect(library().items.every((i: {id: string}) => i.id.startsWith('local_'))).toBe(true);
      act(() => { set({ cuemeshOnline: false }); });
      expect(library().items).toEqual([]);
    } finally {
      act(() => { system?.unmount(); view.unmount(); });
    }
  });

  it('deduplicates before pagination and filters by exact project, type, thread and UTC time', async () => {
    const page = await list('query_library', { project, limit: 2 });
    expect(page).toMatchObject({ status: 'ok', total: 4, offset: 0, nextOffset: 2 });
    expect(page.items.map((item) => item.title)).toEqual(['Final', 'First']);
    const rest = await list('query_library', { project, limit: 2, offset: 2 });
    expect(rest.nextOffset).toBeNull();
    expect(rest.items.map((item) => item.title).sort()).toEqual(['Film review', 'second.png']);
    const all = [...page.items, ...rest.items];
    expect(new Set(all.map((item) => item.id)).size).toBe(4);
    expect(JSON.stringify(all)).not.toMatch(/private|sensitive|unverified|\/artifacts|https:|session-a/);
    expect(all).toContainEqual(expect.objectContaining({ source: 'magpie', originAvailable: false }));
    expect(all).toContainEqual(expect.objectContaining({ source: 'thread', title: 'second.png' }));
    const filtered = await list('query_library', {
      threadId: 'main', project, kind: 'image', from: '2026-12-26', to: '2026-12-27', query: 'FIRST',
    });
    expect(filtered.items).toEqual([expect.objectContaining({
      id: page.items[1].id, source: 'indexed', timestamp: '2026-12-26T06:30:00.000Z',
    })]);
    expect(await call('query_library', { threadId: 'no-session' })).toEqual({ status: 'denied' });
    expect(await call('query_library', { project: 'Film' })).toEqual({ status: 'denied' });
    expect(await call('query_library', { to: at })).toMatchObject({ status: 'empty', total: 0 });
  });

  it('opens only the fresh authorized Space and reports a missing origin without falling back to preview', async () => {
    const { items: [{ id }] } = await list('query_library', { kind: 'space' });
    expect(await call('open_library_item', { id, target: 'origin' })).toEqual({ status: 'origin_unavailable' });
    expect(state().rightTabs).toHaveLength(0);
    expect(await call('open_library_item', { id })).toMatchObject({ status: 'ok', target: 'preview' });
    expect(state().rightTabs[0]).toMatchObject({ artifactId: space.id, kind: 'artifact' });
    api['/api/v1/artifacts/space-1'] = { ...space, project_id: 'another' };
    expect(await call('open_library_item', { id })).toEqual({ status: 'denied' });
    api['/api/v1/artifacts/space-1'] = new Response(null, { status: 404 });
    expect(await call('open_library_item', { id })).toEqual({ status: 'missing_file' });
    api['/api/v1/artifacts'] = { artifacts: [] };
    expect(await call('open_library_item', { id })).toEqual({ status: 'denied' });
  });

  it('checks the owned media URL and navigates to the actual originating thread', async () => {
    const { items: [{ id }] } = await list('query_library', { kind: 'video' });
    expect(await call('open_library_item', { id })).toEqual({ status: 'missing_file' });
    expect(state().rightTabs).toHaveLength(0);
    api['/artifacts/final.mp4'] = new Response('Fallback', { headers: { 'content-type': 'text/html' } });
    expect(await call('open_library_item', { id })).toEqual({ status: 'unavailable' });
    expect(state().rightTabs).toHaveLength(0);
    api['/artifacts/final.mp4'] = new Response(null, { status: 206 });
    expect(await call('open_library_item', { id })).toMatchObject({ status: 'ok' });
    expect(state().rightTabs[0]).toMatchObject({ kind: 'media', url: studio + '/artifacts/final.mp4' });
    const selectThread = vi.fn(async (next: string) => { set({ activeThreadId: next }); });
    set({ selectThread });
    expect(await call('open_library_item', { id, target: 'origin' })).toMatchObject({
      status: 'ok', threadId: 'second',
    });
    expect(selectThread).toHaveBeenCalledWith('second');
    expect(transport.mock.calls.every(([url]) => !url.includes('example.invalid'))).toBe(true);
  });

  it('opens a project document through the workspace reader and never mistakes a stale tab for a fresh open', async () => {
    const path = project + '/notes.md';
    api['/api/v1/library/outputs'] = { items: [{ ...asset, path, title: 'Notes', kind: 'document' }] };
    const { items: [{ id }] } = await list('query_library', { kind: 'document' });
    expect(await call('open_library_item', { id })).toEqual({ status: 'denied' });
    vi.spyOn(platform, 'isTauriShell').mockReturnValue(true);
    inspect.mockResolvedValue(path);
    set({ showToast: vi.fn() });
    api['/api/workspace/file'] = { path, name: 'notes.md', ext: '.md', content: 'private notes' };
    const opened = await call('open_library_item', { id });
    expect(opened).toMatchObject({ status: 'ok' });
    expect(JSON.stringify(opened)).not.toContain('private notes');
    expect(state().rightTabs[0]).toMatchObject({ kind: 'editor', filePath: path });
    api['/api/workspace/file'] = new Response(null, { status: 503 });
    expect(await call('open_library_item', { id })).toEqual({ status: 'unavailable' });
    api['/api/workspace/file'] = { path, name: 'notes.md', ext: '.md', exists: false };
    expect(await call('open_library_item', { id })).toEqual({ status: 'missing_file' });
  });

  it('checks child ownership and refuses to contact arbitrary links from a reply', async () => {
    api['/api/v1/sessions/session-a/subagents'] = { children: [{ session_id: 'child', agent_id: 'worker' }] };
    api['/api/v1/library/outputs'] = { items: [{
      ...asset, id: 'child-output', agent_id: 'worker', parent_session_id: 'session-a',
      session_id: 'child', title: 'Published frame', path: 'https://example.invalid/frame.png',
    }] };
    const page = await list('query_library', { threadId: 'main', query: 'Published' });
    expect(page.items).toHaveLength(1);
    expect(await call('open_library_item', { id: page.items[0].id })).toEqual({ status: 'unsupported' });
    expect(transport.mock.calls.every(([url]) => !url.includes('example.invalid'))).toBe(true);
    api['/api/v1/sessions/session-a/subagents'] = { children: [] };
    expect(await call('open_library_item', { id: page.items[0].id })).toEqual({ status: 'denied' });
  });

  it('rejects stale references from a different account even with identical item IDs and paths', async () => {
    const { items: [{ id }] } = await list('query_library', { kind: 'video' });
    const { items: [task] } = await list('list_collaboration_items', { kind: 'task' });
    token = 'test-account-b';
    cuemeshClient.setEndpoint(origin, token, studio);
    set({ liveRosterRevision: cuemeshClient.getConnectionRevision() });
    expect(await call('open_library_item', { id })).toEqual({ status: 'denied' });
    expect(await call('open_collaboration_item', { id: task.id })).toEqual({ status: 'denied' });
    expect(state().rightTabs).toHaveLength(0);
  });

  it('uses a scoped native file check and never probes injected paths or a stale account', async () => {
    const path = project + '/render.png';
    api['/api/v1/library/outputs'] = { items: [
      { ...asset, path }, { ...asset, id: 'bad', path: project + '-other/render.png', title: 'unauthorized' },
      { ...asset, id: 'traversal', path: project + '/../secret.png', title: 'unauthorized' },
    ] };
    const { items } = await list('query_library', { query: 'render' });
    expect(items).toHaveLength(1);
    const id = items[0].id;
    expect(await call('open_library_item', { id, path })).toEqual({ status: 'invalid_params' });
    expect(inspect).not.toHaveBeenCalled();
    vi.spyOn(platform, 'isTauriShell').mockReturnValue(true);
    inspect.mockRejectedValueOnce('missing_file');
    expect(await call('open_library_item', { id })).toEqual({ status: 'missing_file' });
    expect(inspect).toHaveBeenCalledWith('inspect_library_file', { projectRoot: project, path });
    inspect.mockResolvedValueOnce(path);
    api['/api/v1/files/stream'] = new Response(null, { status: 206 });
    expect(await call('open_library_item', { id })).toMatchObject({ status: 'ok' });
    expect(state().rightTabs[0].url).toBe(platform.resolveWorkspaceStreamUrl(path));
    inspect.mockImplementationOnce(async () => { token = 'different'; return path; });
    expect(await call('open_library_item', { id })).toEqual({ status: 'stale' });
  });
});
