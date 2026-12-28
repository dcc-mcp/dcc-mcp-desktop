import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cuemeshClient as client } from '../../../api/cuemeshClient';
import { publishedCatalog } from '../../../stores/modelCatalog.fixture';
import { useWorkbenchStore as store } from '../../../stores/useWorkbenchStore';
import type { CueMeshAgentProfile, WorkbenchThread } from '../../../types/workbench';
import { SidebarProjects } from './SidebarProjects';

const transport = vi.hoisted(() => {
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Network disabled'); }));
  return vi.fn();
});
vi.mock('../../../api/tauriLoopbackFetch', () => ({ loopbackAwareFetch: transport }));

const initial = store.getState();
const base = client.getBaseUrl();
const directory = base + '/api/v1/personal/registry-lead/projects';
const sessions = base + '/api/v1/sessions';
const stamp = '2026-12-01T10:00:00Z';
const project = { id: 'proj-key', title: 'Paint', path: '\\\\?\\R:\\Book\\canonical', created_at: stamp };
const draft: WorkbenchThread = {
  id: 'draft:ink', cuemeshSessionId: 'draft:ink', agentId: 'ink', isDraft: true, projectDir: '/fixture/old',
  title: 'Draft', updatedAt: stamp, turns: [], running: false, eventCursor: -1,
};
function agent(id: string, role: string): CueMeshAgentProfile {
  return { id, role, can_chat: true, available: true, name: id, provider: null, avatar: null,
    description: '', instructions: '', model: null };
}

let view: ReactTestRenderer;
let registered = false;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Network disabled'); }));
  client.setEndpoint(base, 'fixture');
  registered = false;
  vi.spyOn(client, 'discoverModelCatalog').mockResolvedValue(publishedCatalog('fixture'));
  transport.mockReset().mockImplementation(async (url: string, init: RequestInit) => {
    if (url === directory + '?limit=50&offset=0' && init.method === 'GET') {
      return Response.json({ projects: registered ? [project] : [], next_offset: null, can_create: true });
    }
    if (url === directory && init.method === 'POST') {
      registered = true;
      return Response.json({ project, created: true, reused: false }, { status: 201 });
    }
    if (url === base + '/api/v1/accounts/me') return Response.json({ account_id: 'fixture' });
    if (url === sessions && init.method === 'POST') {
      return Response.json({
        id: 'new-chat', status: 'open', agent_id: JSON.parse(String(init.body)).agent_id, account_id: 'fixture',
        title: 'Brushes', project_dir: 'r:/Book/canonical', git_branch: 'review', worktree_path: 'R:/trees/review',
        updated_at: stamp, pinned: true, archived: false,
      });
    }
    throw new Error('Unexpected request');
  });
  store.setState({
    cuemeshOnline: true, bootstrapPhase: 'ready', liveRosterRevision: client.getConnectionRevision(),
    cuemeshAgents: [agent('registry-lead', 'lead'), agent('personal', 'runtime'), agent('ink', 'specialist')],
    leadAgentId: 'personal', activeAgentId: 'ink', activeThreadId: draft.id, railView: 'home',
    runtimeChangePending: false, pendingModelWrite: null, threads: [draft],
    composerText: 'Unsent', draftProjectDir: '/fixture/old', draftGitBranch: 'previous', draftWorktreePath: '/fixture/tree',
    pendingFiles: [{ id: 'note', name: 'note', relativePath: 'note', path: 'note', sizeBytes: 0, language: 'text', ext: '' }],
  });
});

afterEach(() => {
  act(() => { view?.unmount(); });
  view = undefined;
  store.setState(initial, true);
  client.setEndpoint(base, '');
  vi.restoreAllMocks();
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

it.each(['muse', 'grok-bots', 'studio'] as const)(
  'binds the actual %s project action to the canonical path without overwriting an unsent draft', async mode => {
    store.setState({ workspaceMode: mode });
    const posts = () => transport.mock.calls.filter(([, init]) => init.method === 'POST')
      .map(([url, init]) => [url, JSON.parse(init.body)]);
    await act(async () => {
      view = create(createElement(SidebarProjects, {
        mode, registry: client.projectRegistry, onStart: store.getState().createProjectThread, onOpenThread: vi.fn(),
      }));
    });
    expect(posts()).toEqual([]);
    act(() => { view.root.findByProps({ 'data-project-add': true }).findByType('button').props.onClick(); });
    act(() => { view.root.findByType('input').props.onChange({ target: { value: 'Paint' } }); });
    await act(async () => { view.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }); });
    expect(posts()).toEqual([[directory, { name: project.title }]]);
    expect(store.getState().activeThreadId).toBe(draft.id);
    expect(store.getState().composerText).toBe('Unsent');
    await act(async () => { view.root.findByProps({ 'data-testid': 'project-start' }).props.onClick(); });
    const recipient = mode === 'muse' ? 'personal' : 'ink';
    expect(posts()).toEqual([
      [directory, { name: project.title }],
      [sessions, { agent_id: recipient, project_dir: project.path }],
    ]);
    expect(store.getState()).toMatchObject({
      activeThreadId: 'new-chat', activeAgentId: recipient, draftProjectDir: '/fixture/old',
      draftsByThreadId: { [draft.id]: 'Unsent' }, attachmentDrafts: { [draft.id]: { files: [{ id: 'note' }] } },
      composerText: '', pendingFiles: [],
    });
    expect(store.getState().threads).toMatchObject([
      { id: 'new-chat', projectDir: 'r:/Book/canonical', gitBranch: 'review', worktreePath: 'R:/trees/review',
        pinned: true, archived: false, updatedAt: stamp },
      draft,
    ]);
    expect(view.root.findAllByType('li')).toHaveLength(1);
    expect(view.root.findByProps({ 'data-testid': 'thread-row-new-chat' }).props['aria-current']).toBe('page');
    expect(transport.mock.calls.every(([, init]) => init.method === 'GET' || init.method === 'POST')).toBe(true);
  },
);
