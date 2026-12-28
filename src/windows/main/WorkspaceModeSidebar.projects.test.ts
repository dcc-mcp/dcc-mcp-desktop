import { act, createElement } from 'react';
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import { notifyProjectRegistryChanged, ProjectRegistryError, type RegisteredProject } from '../../api/projectRegistry';
import type { WorkspaceLayoutOverrides, WorkspaceModeId } from '../../config/workspaceModes';
import i18n from '../../i18n';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { CueMeshAgentProfile, WorkbenchThread } from '../../types/workbench';
import { WorkspaceModeSidebar } from './WorkspaceModeSidebar';

// No account lookup or personal-tab registry is needed to exercise the actual project list.
vi.mock('../../api/manageSidebar', async original => ({
  ...await original<typeof import('../../api/manageSidebar')>(),
  attachPersonalSidebar: () => () => {},
}));

const initial = useWorkbenchStore.getState();
const external = useExternalSessionsStore.getState();
const registry = cuemeshClient.projectRegistry;
const revision = 17;
const scope = { leadId: 'manifest', connectionRevision: revision };
const project: RegisteredProject = {
  id: 'proj-ink', title: 'Ink', path: 'R:/Fixture/Canonical-17', created_at: null,
};
const start = vi.fn();
let view: ReactTestRenderer;

function agent(id: string, role: string): CueMeshAgentProfile {
  return { id, name: id, role, provider: null, model: null, avatar: null, instructions: '',
    description: '', can_chat: true, available: true };
}

function thread(id: string, options: Partial<WorkbenchThread> = {}): WorkbenchThread {
  return { id, cuemeshSessionId: 'session-' + id, agentId: 'preferred', title: id,
    turns: [], running: false, eventCursor: 0, updatedAt: '2026-01-12T12:00:00Z', ...options };
}

const find = (id: string, root = view.root) => root.findByProps({ 'data-testid': id });
const count = (id: string) => view.root.findAllByProps({ 'data-testid': id }).length;
const projects = () => find('sidebar-projects');
const add = () => projects().findByProps({ 'data-project-add': true }).findByType('button');
const shortcuts = () => view.root.findAllByType('button')
  .map(button => button.props['data-sidebar-destination']).filter(Boolean);
const groupBy = async (label: string) => {
  await click(view.root.findByProps({ title: '分组与排序 (Group By / Sort By)' }));
  await click(view.root.find(node => node.type === 'button' &&
    (node.children.includes(label) || node.findAllByType('span').some(span => span.children.includes(label)))));
};
async function click(button: ReactTestInstance) {
  expect(button.props.disabled).toBeFalsy();
  await act(async () => { button.props.onClick({ stopPropagation: vi.fn() }); });
}
async function mount(mode: WorkspaceModeId) {
  useWorkbenchStore.setState({ workspaceMode: mode });
  await act(async () => { view = create(createElement(WorkspaceModeSidebar)); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline fixture')));
  const storage = { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    innerWidth: 1080, innerHeight: 720, localStorage: storage, sessionStorage: storage,
    setTimeout, clearTimeout, setInterval, clearInterval,
  }));
  vi.spyOn(registry, 'getConnectionRevision').mockReturnValue(revision);
  vi.spyOn(registry, 'list').mockResolvedValue({ projects: [], canCreate: true });
  vi.spyOn(registry, 'create').mockResolvedValue({ project, created: true, reused: false });
  vi.spyOn(registry, 'verify').mockResolvedValue(undefined);
  vi.spyOn(cuemeshClient, 'searchSessions').mockResolvedValue([]);
  start.mockReset().mockResolvedValue('new-session');
  useExternalSessionsStore.setState({ activeSession: null, closeExternalSession: vi.fn() });
  useWorkbenchStore.setState({
    workspaceMode: 'muse', sidebarCollapsed: false, railView: 'home', sidebarQuery: '',
    layoutOverrides: {}, cuemeshOnline: true, bootstrapPhase: 'ready', liveRosterRevision: revision,
    cuemeshAgents: [agent('manifest', 'lead'), agent('preferred', 'runtime'), agent('specialist', 'specialist')],
    activeThreadId: 'plain', leadAgentId: 'preferred', activeAgentId: 'specialist',
    threads: [thread('plain')], composerText: 'Unsent', draftGeneration: 12,
    createProjectThread: start, createNewThread: vi.fn(), selectThread: vi.fn(), selectAgent: vi.fn(),
    setRailView: vi.fn(), updateActiveThreadProject: vi.fn(), togglePinThread: vi.fn(),
    attachThreadRef: vi.fn(), prefetchThread: vi.fn(), cancelPrefetchThread: vi.fn(),
  });
});

afterEach(() => {
  act(() => { view?.unmount(); });
  view = undefined;
  const requests = globalThis.fetch;
  useWorkbenchStore.setState(initial, true);
  useExternalSessionsStore.setState(external, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(requests).not.toHaveBeenCalled();
});

describe('project navigation in the workspace sidebar', () => {
  it('refreshes only for the current registry revision and never turns an Agent update into a chat', async () => {
    await mount('muse');
    act(() => { notifyProjectRegistryChanged(revision - 1); });
    expect(registry.list).toHaveBeenCalledOnce();
    vi.mocked(registry.list).mockResolvedValueOnce({ projects: [project], canCreate: true });
    await act(async () => { notifyProjectRegistryChanged(revision); });
    expect(registry.list).toHaveBeenCalledTimes(2);
    expect(count('project-start')).toBe(1);
    expect(registry.create).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().createNewThread).not.toHaveBeenCalled();
  });

  it('keeps historical chats reachable on a denied registry without opening another project or retrying', async () => {
    vi.mocked(registry.list).mockRejectedValueOnce(new ProjectRegistryError('denied'));
    useWorkbenchStore.setState({ threads: [thread('past', { projectDir: '/fixture/past' })] });
    await mount('studio');
    expect(add().props.disabled).toBe(true);
    expect(count('project-start')).toBe(0);
    await click(find('thread-row-past').findByProps({ title: 'past' }));
    expect(useWorkbenchStore.getState().selectThread).toHaveBeenCalledExactlyOnceWith('past');
    expect(registry.list).toHaveBeenCalledOnce();
    expect(registry.create).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('never passes an untrusted path to the store even from a malformed registration', async () => {
    vi.mocked(registry.list).mockResolvedValue({ projects: [{ ...project, path: 'relative/Ink' }], canCreate: true });
    await mount('muse');
    await click(find('project-start', projects()));
    expect(registry.verify).toHaveBeenCalledExactlyOnceWith(scope, expect.any(AbortSignal));
    expect(start).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().createNewThread).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().updateActiveThreadProject).not.toHaveBeenCalled();
  });

  it.each(['muse', 'studio'] as const)('does not expose a raw session ID as the title of a pinned %s project chat', async mode => {
    useWorkbenchStore.setState({ threads: [
      thread('pinned', { title: 'ses_0123456789abcdef', projectDir: project.path, pinned: true }),
    ] });
    await mount(mode);
    const row = find(mode === 'muse' ? 'muse-history-thread' : 'thread-row-pinned', projects());
    expect(row.findAllByType('span').some(node => node.children.includes(i18n.t('sidebar.newConversation')))).toBe(true);
    expect(JSON.stringify(view.toJSON())).not.toContain('ses_0123456789abcdef');
    expect(start).not.toHaveBeenCalled();
  });

  it('searches Muse projects by their registered title, preserves approvals and never double lists a session', async () => {
    vi.mocked(registry.list).mockResolvedValue({ projects: [project], canCreate: true });
    useWorkbenchStore.setState({
      threads: [
        thread('one', { projectDir: project.path, pinned: true }),
        thread('alias', { projectDir: project.path, cuemeshSessionId: 'session-one' }),
      ],
      pendingApprovalsBySession: {
        'session-one': [{ session_id: 'session-one', approval_id: 'review', run_id: 'run', title: 'Approval', detail: '', options: [] }],
      },
    });
    await mount('muse');
    expect(find('muse-priorities').findAllByType('button')).toHaveLength(1);
    expect(count('muse-history-thread')).toBe(1);
    expect(find('muse-history').findAllByType('div')).toHaveLength(0);
    await click(find('sidebar-chat-search'));
    act(() => find('sidebar-chat-query').props.onChange({ target: { value: ' Ink ' } }));
    expect(find('muse-history-thread', projects()).props['data-session-id']).toBe('session-one');
    expect(find('muse-history').findAllByType('div')).toHaveLength(0);
    expect(registry.list).toHaveBeenCalledOnce();
    expect(useWorkbenchStore.getState().selectThread).not.toHaveBeenCalled();
    vi.mocked(registry.getConnectionRevision).mockReturnValue(revision + 1);
    act(() => { notifyProjectRegistryChanged(revision + 1); });
    expect(count('muse-priorities')).toBe(0);
    expect(count('muse-history-thread')).toBe(0);
  });

  it('does not start a chat, write preferences or refresh on an abandoned new project', async () => {
    await mount('studio');
    await click(add());
    const input = projects().findByType('input');
    act(() => input.props.onChange({ target: { value: 'Pending' } }));
    act(() => input.props.onKeyDown({ key: 'Escape', stopPropagation: vi.fn(), preventDefault: vi.fn() }));
    expect(projects().findAllByType('input')).toHaveLength(0);
    expect(registry.create).not.toHaveBeenCalled();
    expect(registry.list).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    const state = useWorkbenchStore.getState();
    expect(state.layoutOverrides).toEqual({});
    expect(state.createNewThread).not.toHaveBeenCalled();
    await click(view.root.findByProps({ 'data-tour-anchor': 'new' }));
    expect(state.createNewThread).toHaveBeenCalledExactlyOnceWith('preferred');
    expect(start).not.toHaveBeenCalled();
  });

  it.each(['studio', 'muse'] as const)('leaves project sessions in ordinary %s history while hidden, with no registry read', async mode => {
    const layout: WorkspaceLayoutOverrides & { showProjects: boolean } = {
      showProjects: false,
      sidebarNavigation: {
        [mode === 'muse' ? 'standard' : 'studio']: { pinned: ['files', 'memory'], order: ['memory', 'files'] },
      },
    };
    useWorkbenchStore.setState({
      layoutOverrides: layout,
      threads: [thread('pinned', { projectDir: project.path, pinned: true }), thread('other')],
    });
    await mount(mode);
    expect(count('sidebar-projects')).toBe(0);
    expect(registry.list).not.toHaveBeenCalled();
    expect(shortcuts()).toEqual(['memory', 'files']);
    const row = mode === 'muse' ? 'muse-history-thread' : 'thread-row-pinned';
    expect(count(row)).toBe(mode === 'muse' ? 2 : 1);
    const visible = { ...layout, showProjects: true };
    await act(async () => { useWorkbenchStore.setState({ layoutOverrides: visible }); });
    expect(registry.list).toHaveBeenCalledOnce();
    expect(find(row, projects())).toBeTruthy();
    expect(count(row)).toBe(mode === 'muse' ? 2 : 1);
    expect(shortcuts()).toEqual(['memory', 'files']);
    expect(start).not.toHaveBeenCalled();
  });

  it('keeps one project heading and one copy of each conversation across Studio grouping changes', async () => {
    vi.mocked(registry.list).mockResolvedValue({ projects: [project], canCreate: true });
    useWorkbenchStore.setState({
      threads: [thread('pinned', { pinned: true, projectDir: project.path }), thread('other')],
    });
    await mount('studio');
    for (const grouping of ['Status (Running / Idle)', 'Type (Voice / Chat)', 'Time', 'Project']) {
      await groupBy(grouping);
      expect(count('sidebar-projects')).toBe(1);
      expect(count('thread-row-pinned')).toBe(1);
      expect(count('thread-row-other')).toBe(1);
      expect(projects().findAllByProps({ 'data-testid': 'thread-row-pinned' })).toHaveLength(grouping === 'Project' ? 1 : 0);
    }
    expect(registry.list).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
  });

  it('does not leak an old project through a non-project Studio group when the connection changes', async () => {
    vi.mocked(registry.list).mockResolvedValue({ projects: [project], canCreate: true });
    useWorkbenchStore.setState({ threads: [thread('old', { projectDir: project.path, pinned: true })] });
    await mount('studio');
    await groupBy('Status (Running / Idle)');
    expect(count('thread-row-old')).toBe(1);
    vi.mocked(registry.getConnectionRevision).mockReturnValue(revision + 1);
    act(() => { notifyProjectRegistryChanged(revision + 1); });
    expect(count('thread-row-old')).toBe(0);
    expect(add().props.disabled).toBe(true);
    expect(registry.list).toHaveBeenCalledOnce();
  });

  it.each(['muse', 'studio'] as const)('leaves stale project actions unavailable after a connection change in %s', async mode => {
    useWorkbenchStore.setState({ threads: [thread('old', { projectDir: project.path })] });
    await mount(mode);
    const row = mode === 'muse' ? find('muse-history-thread', projects()).parent : find('thread-row-old');
    act(() => row.props.onContextMenu({ clientX: 28, clientY: 108, preventDefault: vi.fn(), stopPropagation: vi.fn() }));
    expect(count('thread-context-menu')).toBe(1);
    vi.mocked(registry.getConnectionRevision).mockReturnValue(revision + 1);
    act(() => { notifyProjectRegistryChanged(revision + 1); });
    expect(count('thread-context-menu')).toBe(0);
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(0);
    expect(useWorkbenchStore.getState().selectThread).not.toHaveBeenCalled();
    expect(registry.list).toHaveBeenCalledOnce();
  });

  it('supports the keyboard context menu for Studio history without selecting it, then restores focus on Escape', async () => {
    useWorkbenchStore.setState({ threads: [thread('past', { projectDir: '/fixture/past' })] });
    await mount('studio');
    const title = find('thread-row-past', projects()).findByProps({ title: 'past' });
    const focus = vi.fn();
    act(() => title.props.onKeyDown({
      key: 'F10', shiftKey: true, preventDefault: vi.fn(), stopPropagation: vi.fn(),
      currentTarget: { focus, getBoundingClientRect: () => ({ left: 20, bottom: 88 }) },
    }));
    expect(find('thread-context-menu').props.role).toBe('menu');
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(1);
    act(() => { window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' })); });
    expect(focus).toHaveBeenCalledOnce();
    expect(count('thread-context-menu')).toBe(0);
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(0);
    await click(find('thread-row-past').findByProps({ title: i18n.t('threadMenu.reference') }));
    expect(useWorkbenchStore.getState().attachThreadRef).toHaveBeenCalledExactlyOnceWith('session-past', 'past');
    expect(useWorkbenchStore.getState().selectThread).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('keeps the project creator visible but refuses chat fallback for an empty specialist roster', async () => {
    useWorkbenchStore.setState({ cuemeshAgents: [agent('manifest', 'lead')], activeAgentId: 'absent' });
    vi.mocked(registry.list).mockResolvedValue({ projects: [project], canCreate: true });
    await mount('grok-bots');
    expect(add().props.disabled).toBe(false);
    expect(find('project-start').props.disabled).toBe(true);
    expect(registry.verify).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('ignores malformed historical directories and never derives a destination from the entered name', async () => {
    useWorkbenchStore.setState({
      threads: [
        thread('relative', { projectDir: 'Ink' }), thread('outside', { projectDir: '/fixture/../other' }),
        thread('invalid', { projectDir: 'file:///fixture/book' }),
        { ...thread('archived', { projectDir: project.path }), archived: true } as WorkbenchThread,
      ],
    });
    await mount('muse');
    expect(count('project-toggle')).toBe(0);
    expect(count('muse-history-thread')).toBe(3);
    await click(add());
    const input = projects().findByType('input');
    act(() => { input.props.onChange({ target: { value: 'Ink/child' } }); });
    await act(async () => { input.props.onKeyDown({ key: 'Enter', preventDefault: vi.fn(), stopPropagation: vi.fn() }); });
    expect(registry.create).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('merges registered and historical project rows once before Studio pinning and preserves the general list', async () => {
    const empty = { ...project, id: 'proj-empty', title: 'Empty', path: '/fixture/empty' };
    vi.mocked(registry.list).mockResolvedValue({ projects: [empty, project], canCreate: true });
    useWorkbenchStore.setState({
      activeThreadId: 'review',
      threads: [
        thread('review', { projectDir: 'r:/fixture/canonical-17/', pinned: true, worktreePath: '/fixture/worktree' }),
        thread('later', { projectDir: project.path, updatedAt: '2026-02-01T09:00:00Z' }),
        thread('past', { projectDir: '/fixture/past' }), thread('loose', { pinned: true }), thread('general'),
        thread('empty-draft', { projectDir: project.path, isDraft: true }),
      ],
    });
    await mount('studio');
    const ids = (root: ReactTestInstance) => root.findAll(node => node.props['data-testid']?.startsWith('thread-row-'))
      .map(row => row.props['data-testid']);
    expect(ids(projects())).toEqual(['thread-row-review', 'thread-row-later', 'thread-row-past']);
    expect(ids(find('studio-projects'))).toEqual([...ids(projects()), 'thread-row-loose', 'thread-row-general']);
    expect(count('project-start')).toBe(1);
    expect(find('thread-row-review').props['data-thread-status']).toBe('branch');
    expect(find('thread-row-review').findByProps({ 'aria-current': 'page' }).props.title).toBe('review');
    const past = find('thread-row-past');
    await click(past.findByProps({ title: 'past' }));
    expect(useWorkbenchStore.getState().selectThread).toHaveBeenCalledExactlyOnceWith('past');
    expect(start).not.toHaveBeenCalled();
    await act(async () => { useWorkbenchStore.setState({ sidebarQuery: 'ink' }); });
    expect(ids(find('studio-projects'))).toEqual(['thread-row-review', 'thread-row-later']);
    expect(registry.list).toHaveBeenCalledOnce();
  });

  it('retains Muse project history without side chats and keeps pin and title actions independent', async () => {
    useWorkbenchStore.setState({
      activeThreadId: 'shot', layoutOverrides: { showSideChats: false },
      threads: [thread('shot', { projectDir: '/fixture/Film', pinned: true }), thread('ordinary')],
    });
    await mount('muse');
    expect(count('muse-history')).toBe(0);
    expect(count('muse-history-thread')).toBe(1);
    expect(count('project-start')).toBe(0);
    const row = find('muse-history-thread', projects());
    expect(row.props['aria-current']).toBe('page');
    await click(find('muse-history-pin', projects()));
    expect(useWorkbenchStore.getState().togglePinThread).toHaveBeenCalledExactlyOnceWith('shot');
    expect(useWorkbenchStore.getState().selectThread).not.toHaveBeenCalled();
    await click(row);
    expect(useWorkbenchStore.getState().selectThread).toHaveBeenCalledExactlyOnceWith('shot');
    expect(start).not.toHaveBeenCalled();
  });

  it.each(['muse', 'studio', 'grok-bots'] as const)(
    'registers once from the plus button in %s and starts only on explicit selection', async mode => {
      await mount(mode);
      expect(count('sidebar-projects')).toBe(1);
      expect(registry.list).toHaveBeenCalledExactlyOnceWith(scope, expect.any(AbortSignal));
      expect(add().props.type).toBe('button');
      expect(add().props['aria-label'] || add().props.title).toBeTruthy();
      await click(add());
      const input = projects().findByType('input');
      expect(input.props.autoFocus).toBe(true);
      act(() => { input.props.onChange({ target: { value: '  Ink  ' } }); });
      await act(async () => {
        input.props.onKeyDown({ key: 'Enter', preventDefault: vi.fn(), stopPropagation: vi.fn() });
      });
      expect(registry.create).toHaveBeenCalledExactlyOnceWith(scope, 'Ink', expect.any(AbortSignal));
      const state = useWorkbenchStore.getState();
      expect(state.createNewThread).not.toHaveBeenCalled();
      expect(state.selectAgent).not.toHaveBeenCalled();
      expect(state.selectThread).not.toHaveBeenCalled();
      expect(state.updateActiveThreadProject).not.toHaveBeenCalled();
      expect(state.composerText).toBe('Unsent');
      expect(start).not.toHaveBeenCalled();
      await click(find('project-start', projects()));
      expect(registry.verify).toHaveBeenCalledExactlyOnceWith(scope, expect.any(AbortSignal));
      expect(start).toHaveBeenCalledExactlyOnceWith(mode === 'muse' ? 'preferred' : 'specialist', project.path, revision);
      expect(registry.list).toHaveBeenCalledOnce();
    },
  );
});
