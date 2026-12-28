import { readFileSync } from 'node:fs';
import { act, createElement as h } from 'react';
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  notifyProjectRegistryChanged, ProjectRegistryError,
  type ProjectListing, type ProjectReceipt, type RegisteredProject,
} from '../../../api/projectRegistry';
import type { WorkspaceModeId } from '../../../config/workspaceModes';
import { useExternalSessionsStore } from '../../../stores/useExternalSessionsStore';
import { useWorkbenchStore, type WorkbenchState } from '../../../stores/useWorkbenchStore';
import type { ChatTurn, CueMeshAgentProfile, WorkbenchThread } from '../../../types/workbench';
import { SidebarProjects, type SidebarProjectsProps } from './SidebarProjects';

vi.mock('../../../api/workbenchCommands', () => ({ getCueMeshHostStatus: vi.fn() }));
vi.mock('../../../components/AssistantAvatar', () => ({ AssistantAvatar: () => null }));
vi.mock('../../../stores/useWorkbenchStore', async () => {
  const { create } = await import('zustand');
  return {
    useWorkbenchStore: create<WorkbenchState>(() => ({} as WorkbenchState)),
    captureDraftGuard: (state: WorkbenchState) => (now: WorkbenchState) =>
      state.activeThreadId === now.activeThreadId && state.draftGeneration === now.draftGeneration,
  };
});
vi.mock('../../../stores/useExternalSessionsStore', async () => {
  const { create } = await import('zustand');
  return { useExternalSessionsStore: create(() => ({ activeSession: null })) };
});
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en-US' },
    t: (key: string, values?: Record<string, string>) => [key, ...Object.values(values ?? {})].join(' '),
  }),
}));

const scope = { leadId: 'manifest', connectionRevision: 0 };
const empty: RegisteredProject = {
  id: 'proj-light', title: 'Lighting', path: '\\\\?\\R:\\Book\\canonical-01', created_at: '2026-01-03T00:00:00Z',
};
const other: RegisteredProject = { ...empty, id: 'proj-stage', title: 'Stage', path: '/fixture/Stage' };
const receipt = { project: empty, created: true, reused: false };
const onStart = vi.fn();
const onOpenThread = vi.fn();
const registry = {
  getConnectionRevision: vi.fn(() => 0),
  list: vi.fn(),
  create: vi.fn(),
  verify: vi.fn(),
};
let view: ReactTestRenderer;
let props: SidebarProjectsProps;

function agent(id: string, role = 'specialist'): CueMeshAgentProfile {
  return { id, name: id + ' name', role, can_chat: true, available: true,
    description: '', instructions: '', avatar: null, provider: null, model: null };
}

function thread(id: string, projectDir?: string): WorkbenchThread {
  return { id, cuemeshSessionId: 's-' + id, title: id, projectDir, agentId: 'bot', eventCursor: 0,
    running: false, turns: [], updatedAt: '2026-01-01T00:00:00Z' };
}

function deferred<T>() {
  let resolve: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function rows() {
  return view.root.findAllByType('li');
}
function action(key: string, root = view.root) {
  return root.find(node => node.type === 'button' && node.props.title?.startsWith('sidebarProjects.' + key));
}
function hasText(key: string) {
  return JSON.stringify(view.toJSON()).includes('sidebarProjects.' + key);
}
function input() {
  return view.root.findByType('input');
}
function edit(value: string) {
  act(() => { input().props.onChange({ target: { value } }); });
}
async function click(button: ReactTestInstance) {
  expect(button.props.disabled).toBeFalsy();
  await act(async () => { button.props.onClick(); });
}
async function press(key: string, composing = false) {
  await act(async () => {
    input().props.onKeyDown({ key, nativeEvent: { isComposing: composing }, preventDefault: vi.fn(), stopPropagation: vi.fn() });
  });
}
async function mount(mode: WorkspaceModeId = 'muse', overrides: Partial<SidebarProjectsProps> = {}) {
  useWorkbenchStore.setState({ workspaceMode: mode });
  props = { registry, mode, onStart, onOpenThread, ...overrides };
  await act(async () => { view = create(h(SidebarProjects, props)); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network call'); }));
  registry.getConnectionRevision.mockReset().mockReturnValue(0);
  registry.list.mockReset().mockResolvedValue({ projects: [], canCreate: true });
  registry.create.mockReset().mockResolvedValue(receipt);
  registry.verify.mockReset().mockResolvedValue(undefined);
  onStart.mockReset().mockResolvedValue('new');
  onOpenThread.mockReset();
  useExternalSessionsStore.setState({ activeSession: null });
  useWorkbenchStore.setState({
    railView: 'home', cuemeshOnline: true, bootstrapPhase: 'ready', liveRosterRevision: 0, lastResult: undefined,
    cuemeshAgents: [agent('manifest', 'lead'), agent('preferred', 'runtime'), agent('bot')],
    activeAgentId: 'bot', leadAgentId: 'preferred', activeThreadId: 'draft', draftGeneration: 1,
    threads: [{ ...thread('draft', '/fixture/Other'), isDraft: true }], composerText: 'unsent',
    draftProjectDir: '/fixture/Other', draftGitBranch: 'prior', draftWorktreePath: '/fixture/tree',
    updateActiveThreadProject: vi.fn(), createNewThread: vi.fn(),
  });
});

afterEach(() => {
  act(() => { view?.unmount(); });
  view = undefined;
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe('inline projects in the desktop sidebars', () => {
  it.each(['muse', 'grok-bots', 'studio'] as const)('registers explicitly, then starts a fresh chat on selection in %s', async mode => {
    await mount(mode);
    expect(registry.list).toHaveBeenCalledExactlyOnceWith(scope, expect.any(AbortSignal));
    expect(rows()).toHaveLength(0);
    expect(hasText('empty')).toBe(true);
    expect(registry.create).not.toHaveBeenCalled();
    const initial = useWorkbenchStore.getState();
    await click(action('add'));
    expect(action('confirm').props.disabled).toBe(true);
    edit('   Lighting   ');
    await press('Enter', true);
    expect(registry.create).not.toHaveBeenCalled();
    await press('Enter');
    expect(registry.create).toHaveBeenCalledExactlyOnceWith(scope, 'Lighting', expect.any(AbortSignal));
    expect(rows()).toHaveLength(1);
    expect(rows()[0].props['data-project-id']).toBe(empty.id);
    const description = action('start').props['aria-describedby'];
    expect(rows()[0].findByProps({ id: description }).children).toEqual(['sidebarProjects.chatCount 0']);
    expect(hasText('created')).toBe(true);
    expect(onStart).not.toHaveBeenCalled();
    const chat = mode === 'muse' ? 'preferred' : 'bot';
    expect(action('start').props['aria-label']).toContain(chat + ' name');
    await click(action('start'));
    expect(registry.verify).toHaveBeenCalledExactlyOnceWith(scope, expect.any(AbortSignal));
    expect(onStart).toHaveBeenCalledExactlyOnceWith(chat, empty.path, 0);
    expect(onOpenThread).not.toHaveBeenCalled();
    expect(initial.updateActiveThreadProject).not.toHaveBeenCalled();
    expect(initial.createNewThread).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState()).toBe(initial);
  });

  it('reuses an existing project without automatically selecting or displaying it twice', async () => {
    registry.list.mockResolvedValue({ projects: [empty], canCreate: true });
    registry.create.mockResolvedValue({ ...receipt, created: false, reused: true });
    await mount('muse', { query: 'Other' });
    expect(hasText('noMatch')).toBe(true);
    await click(action('add'));
    edit('Lighting');
    await click(action('confirm'));
    expect(hasText('reused')).toBe(true);
    expect(rows()).toHaveLength(1);
    expect(onStart).not.toHaveBeenCalled();
    act(() => { view.update(h(SidebarProjects, { ...props, query: 'another search' })); });
    expect(rows()).toHaveLength(0);
  });

  it('keeps the inline name on a collision, validates Unicode and supports Escape', async () => {
    registry.create.mockRejectedValue(new ProjectRegistryError('conflict'));
    await mount();
    await click(action('add'));
    edit('x'.repeat(129));
    expect(hasText('invalidName')).toBe(true);
    await press('Enter');
    expect(registry.create).not.toHaveBeenCalled();
    edit('Lighting');
    await press('Enter');
    expect(input().props.value).toBe('Lighting');
    expect(input().props['aria-invalid']).toBe(true);
    expect(hasText('conflict')).toBe(true);
    await press('Escape', true);
    expect(input()).toBeTruthy();
    await press('Escape');
    expect(view.root.findAllByType('input')).toHaveLength(0);
    expect(registry.create).toHaveBeenCalledOnce();
    expect(onStart).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(0);
  });

  it('blocks repeated submits and queues a same-connection Agent refresh until the write settles', async () => {
    const pending = deferred<ProjectReceipt>();
    registry.create.mockReturnValueOnce(pending.promise);
    await mount();
    await click(action('add'));
    edit(empty.title);
    await act(async () => {
      const submit = action('confirm').props.onClick;
      submit();
      submit();
      notifyProjectRegistryChanged(0);
    });
    expect(hasText('creating')).toBe(true);
    expect(action('cancel').props.disabled).toBe(true);
    expect(registry.create).toHaveBeenCalledOnce();
    expect(registry.list).toHaveBeenCalledOnce();
    registry.list.mockResolvedValue({ projects: [empty, other], canCreate: true });
    await act(async () => { pending.resolve(receipt); });
    expect(registry.list).toHaveBeenCalledTimes(2);
    expect(rows()).toHaveLength(2);
    expect(onStart).not.toHaveBeenCalled();
  });

  it('opens existing sessions by their own ids, toggles the group and keeps its new-chat action separate', async () => {
    registry.list.mockResolvedValue({ projects: [empty, other], canCreate: true });
    const existing = thread('Review', 'R:/book/CANONICAL-01/');
    useWorkbenchStore.setState({ threads: [existing, existing, thread('Other')], activeThreadId: existing.id });
    await mount('grok-bots');
    const group = rows().find(row => row.props['data-project-id'] === empty.id);
    const toggle = () => group.findByProps({ 'data-testid': 'project-toggle' });
    expect(toggle().props['aria-expanded']).toBe(true);
    const selected = group.findByProps({ 'aria-current': 'page' });
    await click(selected);
    expect(onOpenThread).toHaveBeenCalledExactlyOnceWith('Review');
    await click(toggle());
    expect(toggle().props['aria-expanded']).toBe(false);
    expect(group.findAllByProps({ 'aria-current': 'page' })).toHaveLength(0);
    expect(onStart).not.toHaveBeenCalled();
    await click(action('start', group));
    expect(onStart).toHaveBeenCalledExactlyOnceWith('bot', empty.path, 0);
  });

  it('supports the existing Studio row, persisted collapse and alias callbacks without writing a folder', async () => {
    const onRename = vi.fn();
    const onToggleGroup = vi.fn();
    const renderThread = vi.fn((item: WorkbenchThread) => h('button', { title: item.title }));
    const existing = thread('Review', '/fixture/Scene');
    await mount('studio', { onRename, onToggleGroup, renderThread, threads: [existing], collapsedGroups: {} });
    expect(renderThread).toHaveBeenCalledWith(existing);
    await click(view.root.findByProps({ 'data-testid': 'project-toggle' }));
    expect(onToggleGroup).toHaveBeenCalledWith('proj:/fixture/scene');
    const rename = () => view.root.findByProps({ 'data-testid': 'project-rename-btn-proj:/fixture/scene' });
    await click(rename());
    edit('Discard');
    await press('Escape');
    expect(onRename).not.toHaveBeenCalled();
    await click(rename());
    edit('  Alias  ');
    await press('Enter');
    expect(onRename).toHaveBeenCalledExactlyOnceWith(existing.projectDir, 'Alias');
    expect(registry.create).not.toHaveBeenCalled();
  });
});

describe('project access, retries and asynchronous navigation', () => {
  it('never loads on a stale roster or offline and refreshes once the live roster arrives', async () => {
    useWorkbenchStore.setState({ cuemeshOnline: false, liveRosterRevision: undefined });
    await mount();
    expect(hasText('offline')).toBe(true);
    expect(action('add').props.disabled).toBe(true);
    await act(async () => { useWorkbenchStore.setState({ cuemeshOnline: true, liveRosterRevision: 2 }); });
    expect(registry.list).not.toHaveBeenCalled();
    await act(async () => { useWorkbenchStore.setState({ liveRosterRevision: 0, bootstrapPhase: 'syncing' }); });
    expect(hasText('loading')).toBe(true);
    expect(registry.list).not.toHaveBeenCalled();
    await act(async () => { useWorkbenchStore.setState({ bootstrapPhase: 'ready' }); });
    expect(registry.list).toHaveBeenCalledOnce();
    expect(action('add').props.disabled).toBe(false);
  });

  it('keeps the existing conversations available if the registry fails, and retries without a write', async () => {
    useWorkbenchStore.setState({ threads: [thread('Ink', other.path)] });
    registry.list.mockRejectedValueOnce(new Error('private details')).mockResolvedValue({ projects: [other], canCreate: false });
    await mount();
    expect(hasText('loadFailed')).toBe(true);
    expect(action('add').props.disabled).toBe(true);
    expect(JSON.stringify(view.toJSON())).not.toContain('private details');
    await click(view.root.findByProps({ 'data-testid': 'thread-row-Ink' }));
    expect(onOpenThread).toHaveBeenCalledWith('Ink');
    await click(action('retry'));
    expect(rows()).toHaveLength(1);
    expect(hasText('readOnly')).toBe(true);
    expect(action('add').props.disabled).toBe(true);
    expect(registry.create).not.toHaveBeenCalled();
  });

  it('never sends a new chat to an unrelated fallback when the active Bot is unavailable', async () => {
    useWorkbenchStore.setState({ activeAgentId: 'missing' });
    registry.list.mockResolvedValue({ projects: [other], canCreate: true });
    await mount('grok-bots');
    expect(hasText('chooseAgent')).toBe(true);
    expect(view.root.findByProps({ 'data-testid': 'project-start' }).props.disabled).toBe(true);
    expect(action('add').props.disabled).toBe(false);
    expect(onStart).not.toHaveBeenCalled();
  });

  it('makes explicit reloading available after a denied or unconfirmed create and keeps the input', async () => {
    registry.create.mockRejectedValueOnce(new ProjectRegistryError('denied'));
    await mount();
    await click(action('add'));
    edit('My draft');
    await click(action('confirm'));
    expect(input().props.value).toBe('My draft');
    expect(hasText('denied')).toBe(true);
    expect(action('confirm').props.disabled).toBe(true);
    await click(action('retry'));
    expect(input().props.value).toBe('My draft');
    expect(action('confirm').props.disabled).toBe(false);
    expect(registry.create).toHaveBeenCalledOnce();
    expect(onStart).not.toHaveBeenCalled();
  });

  it('ignores old Agent notifications and a superseded, slower list response', async () => {
    const pending = deferred<ProjectListing>();
    registry.list.mockReturnValueOnce(pending.promise).mockResolvedValue({ projects: [other], canCreate: true });
    await mount();
    expect(hasText('loading')).toBe(true);
    await act(async () => { notifyProjectRegistryChanged(77); });
    expect(registry.list).toHaveBeenCalledOnce();
    await act(async () => { notifyProjectRegistryChanged(0); });
    expect(registry.list.mock.calls[0][1].aborted).toBe(true);
    expect(rows()[0].props['data-project-id']).toBe(other.id);
    await act(async () => { pending.resolve({ projects: [empty], canCreate: true }); });
    expect(rows()[0].props['data-project-id']).toBe(other.id);
  });

  it('discards pending writes and scoped names on a revision change before the next roster', async () => {
    const pending = deferred<ProjectReceipt>();
    registry.list.mockResolvedValueOnce({ projects: [other], canCreate: true });
    registry.create.mockReturnValueOnce(pending.promise);
    useWorkbenchStore.setState({ threads: [thread('Ink', other.path)] });
    await mount();
    await click(action('add'));
    edit('Private draft');
    await click(action('confirm'));
    registry.getConnectionRevision.mockReturnValue(1);
    await act(async () => { notifyProjectRegistryChanged(1); });
    expect(registry.create.mock.calls[0][2].aborted).toBe(true);
    expect(rows()).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).not.toContain('Private draft');
    await act(async () => { useWorkbenchStore.setState({ liveRosterRevision: 1, threads: [] }); });
    expect(registry.list).toHaveBeenLastCalledWith({ ...scope, connectionRevision: 1 }, expect.any(AbortSignal));
    await act(async () => { pending.resolve(receipt); });
    expect(rows()).toHaveLength(0);
    expect(onStart).not.toHaveBeenCalled();
  });

  it('ignores an old lead response and cancels listeners on unmount', async () => {
    const pending = deferred<ProjectListing>();
    registry.list.mockReturnValueOnce(pending.promise);
    await mount();
    await act(async () => { useWorkbenchStore.setState({ cuemeshAgents: [agent('second', 'lead')] }); });
    expect(registry.list).toHaveBeenLastCalledWith({ ...scope, leadId: 'second' }, expect.any(AbortSignal));
    await act(async () => { pending.resolve({ projects: [empty], canCreate: true }); });
    expect(rows()).toHaveLength(0);
    act(() => { view.unmount(); });
    notifyProjectRegistryChanged(0);
    expect(registry.list).toHaveBeenCalledTimes(2);
  });

  it.each(['thread', 'agent', 'mode', 'generation', 'external', 'revision', 'offline', 'unmount'])(
    'does not start a chat after %s changes during the access check', async change => {
      const pending = deferred<void>();
      registry.list.mockResolvedValue({ projects: [empty], canCreate: true });
      registry.verify.mockReturnValueOnce(pending.promise);
      await mount('grok-bots');
      await click(action('start'));
      expect(hasText('starting')).toBe(true);
      await act(async () => {
        if (change === 'thread') useWorkbenchStore.setState({ activeThreadId: 'another' });
        if (change === 'agent') useWorkbenchStore.setState({ activeAgentId: 'preferred' });
        if (change === 'mode') useWorkbenchStore.setState({ workspaceMode: 'muse' });
        if (change === 'generation') useWorkbenchStore.setState({ draftGeneration: 2 });
        if (change === 'external') {
          useExternalSessionsStore.setState({ activeSession: { id: 'other' } as ReturnType<typeof useExternalSessionsStore.getState>['activeSession'] });
        }
        if (change === 'revision') registry.getConnectionRevision.mockReturnValue(1);
        if (change === 'offline') useWorkbenchStore.setState({ cuemeshOnline: false });
        if (change === 'unmount') view.unmount();
      });
      await act(async () => { pending.resolve(); });
      expect(onStart).not.toHaveBeenCalled();
      expect(useWorkbenchStore.getState().composerText).toBe('unsent');
    },
  );

  it('keeps a single chat request in flight through an Agent refresh and recovers after a failure', async () => {
    const pending = deferred<string | null>();
    registry.list.mockImplementation(async () => ({ projects: [{ ...empty }], canCreate: true }));
    onStart.mockReturnValueOnce(pending.promise);
    await mount();
    await act(async () => {
      const open = action('start').props.onClick;
      open();
      open();
    });
    expect(onStart).toHaveBeenCalledOnce();
    await act(async () => { notifyProjectRegistryChanged(0); });
    expect(action('start').props.disabled).toBe(true);
    await act(async () => { pending.resolve(null); });
    expect(hasText('startFailed')).toBe(true);
    await click(action('start'));
    expect(onStart).toHaveBeenCalledTimes(2);
    expect(hasText('startFailed')).toBe(false);
  });

  it('shows only the registry shortcuts outside Studio project grouping', async () => {
    const renderThread = vi.fn((item: WorkbenchThread) => item.title);
    registry.list.mockResolvedValue({ projects: [other, empty], canCreate: true });
    await mount('studio', { list: false, renderThread, threads: [thread('Ink', other.path), thread('Legacy', '/legacy')] });
    expect(action('title').props['aria-expanded']).toBe(false);
    await click(action('title'));
    expect(rows()).toHaveLength(2);
    expect(renderThread).not.toHaveBeenCalled();
    expect(view.root.findAllByProps({ 'data-testid': 'project-start' })).toHaveLength(2);
    act(() => { view.update(h(SidebarProjects, { ...props, list: true })); });
    expect(rows()).toHaveLength(3);
    expect(renderThread.mock.calls.map(([row]) => row.title)).toEqual(['Ink', 'Legacy']);
  });

  it('honors a narrow drawer, translated action names and long unbroken labels', async () => {
    const title = 'Long-name-'.repeat(12);
    registry.list.mockResolvedValue({ projects: [{ ...empty, title }], canCreate: true });
    await mount('grok-bots');
    await click(action('add'));
    const longLabel = rows()[0].find(node => node.type === 'span' && node.children[0] === title);
    expect(longLabel.props.className).toContain('min-w-0 flex-1 truncate');
    for (const key of ['start', 'confirm', 'cancel', 'add']) {
      const button = action(key);
      expect(button.props.title).toContain(button.props['aria-label']);
      expect(button.props.className).toContain('whitespace-nowrap');
      expect(button.findAllByType('svg')).toHaveLength(1);
    }
    expect(input().props['aria-label']).toBe('sidebarProjects.name');
    const css = readFileSync(new URL('./sidebarProjects.css', import.meta.url), 'utf8');
    expect(css).toContain('container: sidebar-projects / inline-size');
    expect(css).toMatch(/@container sidebar-projects \(max-width: 208px\)[\s\S]*?\.dcc-project-editor > input\s*{\s*grid-column: 1 \/ -1/);
    expect(css).toMatch(/@media \(pointer: coarse\)[\s\S]+min-width: var\(--dcc-target, 44px\)/);
    expect(css).toMatch(/:focus-visible\s*{[\s\S]*var\(--dcc-focus/);
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).not.toMatch(/#[a-f\d]{3,8}\b|(?:rgba?|hsla?)\(/i);
  });
});

describe('project scope changes', () => {
  it('refreshes after successful Agent creation, ignoring old, failed and unrelated tool results', async () => {
    const turn = (runId: string, toolName: string, status = 'done') => ({
      id: runId, runId, agentId: 'manifest', steps: [{ id: 'step', toolName, status, text: 'create_project' }],
    } as ChatTurn);
    const active = { ...thread('personal_manifest'), agentId: 'manifest', cuemeshSessionId: 'personal_manifest' };
    const update = (runId: string, tool: string, status = 'done', state: 'success' | 'failed' = 'success') => {
      useWorkbenchStore.setState({
        activeThreadId: active.id, threads: [{ ...active, turns: [turn(runId, tool, status)] }],
        lastResult: { runId, sessionId: active.id, state },
      });
    };
    update('old', 'create_project');
    await mount();
    await act(async () => {
      update('read', 'list_projects');
      update('tool-failed', 'create_project', 'failed');
      update('run-failed', 'create_project', 'done', 'failed');
    });
    expect(registry.list).toHaveBeenCalledOnce();
    registry.list.mockResolvedValueOnce({ projects: [other], canCreate: true });
    await act(async () => { update('created', 'mcp__automation__create_project'); });
    expect(registry.list).toHaveBeenCalledTimes(2);
    expect(rows()[0].props['data-project-id']).toBe(other.id);
    expect(registry.create).not.toHaveBeenCalled();
    expect(onStart).not.toHaveBeenCalled();
  });

  it('refetches the same lead registry on Bot changes without dropping the project form', async () => {
    await mount('grok-bots');
    await click(action('add'));
    edit('New name');
    registry.list.mockResolvedValueOnce({ projects: [empty], canCreate: true });
    await act(async () => { useWorkbenchStore.setState({ activeAgentId: 'preferred' }); });
    expect(registry.list).toHaveBeenCalledTimes(2);
    expect(registry.list).toHaveBeenLastCalledWith(scope, expect.any(AbortSignal));
    expect(input().props.value).toBe('New name');
    expect(action('start').props.title).toContain('preferred name');
    expect(onStart).not.toHaveBeenCalled();
  });

  it('requires a fresh selection if the canonical directory changed during the access check', async () => {
    const pending = deferred<void>();
    registry.list.mockResolvedValueOnce({ projects: [empty], canCreate: true })
      .mockResolvedValueOnce({ projects: [{ ...empty, path: other.path }], canCreate: true });
    registry.verify.mockReturnValueOnce(pending.promise);
    await mount('muse');
    await click(action('start'));
    await act(async () => { notifyProjectRegistryChanged(0); });
    await act(async () => { pending.resolve(); });
    expect(onStart).not.toHaveBeenCalled();
    await click(action('start'));
    expect(onStart).toHaveBeenCalledExactlyOnceWith('preferred', other.path, 0);
  });

  it('does not attach an ambiguous reused id to a different folder, even after a successful HTTP response', async () => {
    registry.list.mockResolvedValue({ projects: [other], canCreate: true });
    registry.create.mockResolvedValueOnce({ project: { ...empty, id: other.id }, reused: true, created: false });
    await mount();
    await click(action('add'));
    edit('Lighting');
    await click(action('confirm'));
    expect(input().props.value).toBe('Lighting');
    expect(hasText('createFailed')).toBe(true);
    expect(view.root.findAllByProps({ role: 'alert' })).toHaveLength(1);
    expect(rows()).toHaveLength(0);
    expect(action('confirm').props.disabled).toBe(true);
    await click(action('retry'));
    expect(rows()[0].props['data-project-id']).toBe(other.id);
    expect(hasText('createFailed')).toBe(false);
    expect(registry.create).toHaveBeenCalledOnce();
    expect(onStart).not.toHaveBeenCalled();
  });

  it('does not repopulate a previous connection from old sessions during a new bootstrap', async () => {
    registry.list.mockResolvedValue({ projects: [empty], canCreate: true });
    useWorkbenchStore.setState({ threads: [thread('Previous', other.path)] });
    await mount();
    expect(rows()).toHaveLength(2);
    await act(async () => {
      registry.getConnectionRevision.mockReturnValue(1);
      notifyProjectRegistryChanged(1);
      useWorkbenchStore.setState({ bootstrapPhase: 'syncing', liveRosterRevision: undefined });
    });
    expect(rows()).toHaveLength(0);
    expect(hasText('loading')).toBe(true);
  });
});
