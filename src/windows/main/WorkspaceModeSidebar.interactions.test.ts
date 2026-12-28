import { act, createElement, type ComponentProps } from 'react';
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import * as externalApi from '../../api/externalSessionsClient';
import i18n from '../../i18n';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { useLiveCallStore } from '../../stores/useLiveCallStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { LiveExternalSessionSummary } from '../../types/externalSessions';
import type { WorkbenchThread } from '../../types/workbench';
import { consumePendingSettingsTab } from './CodeReviewPrView';
import { WorkspaceModeSidebar } from './WorkspaceModeSidebar';

const initialWorkbench = useWorkbenchStore.getState();
const initialExternal = useExternalSessionsStore.getState();
const initialCall = useLiveCallStore.getState();
const personalId = 'personal_lead';
const updatedAt = '2026-09-03T08:00:00Z';
let view: ReactTestRenderer;

function thread(id: string, patch: Partial<WorkbenchThread> = {}): WorkbenchThread {
  return {
    id, cuemeshSessionId: 'session-' + id, title: id, agentId: 'lead',
    running: false, turns: [], eventCursor: 0, updatedAt, ...patch,
  };
}

function setConversations(...threads: WorkbenchThread[]) {
  useWorkbenchStore.setState({ threads: [thread(personalId, { cuemeshSessionId: personalId }), ...threads] });
}

function externalSession(id: string, source: string): LiveExternalSessionSummary {
  return {
    id, source, external_id: id, title: id, preview: 'Frames', project_dir: '/shots', space_name: null,
    git_branch: null, updated_at: updatedAt, updated_epoch: Date.parse(updatedAt) / 1000,
    message_count: 2, file_path: '/fixture/' + id + '.jsonl', resume_command: null,
  };
}

function storage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-03T10:00:00Z'));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    innerWidth: 1080, innerHeight: 720, setTimeout, clearTimeout, setInterval, clearInterval,
    localStorage, sessionStorage: storage(),
  }));
  useWorkbenchStore.setState({
    workspaceMode: 'studio', railView: 'home', sidebarCollapsed: false, sidebarQuery: '',
    layoutOverrides: { showExternalSessions: false }, cuemeshOnline: false,
    leadAgentId: 'lead', activeAgentId: 'lead', activeThreadId: personalId,
    selectThread: vi.fn(), attachThreadRef: vi.fn(), forkThread: vi.fn(), showToast: vi.fn(),
  });
  setConversations();
  useExternalSessionsStore.setState({ refreshSessions: vi.fn().mockResolvedValue(undefined) });
});

afterEach(() => {
  const requests = globalThis.fetch;
  act(() => { view?.unmount(); });
  view = undefined;
  useWorkbenchStore.setState(initialWorkbench, true);
  useExternalSessionsStore.setState(initialExternal, true);
  useLiveCallStore.setState(initialCall, true);
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  expect(requests).not.toHaveBeenCalled();
});

function mount(props: ComponentProps<typeof WorkspaceModeSidebar> = {}) {
  act(() => { view = create(createElement(WorkspaceModeSidebar, props)); });
}

const byId = (id: string) => view.root.findByProps({ 'data-testid': id });
const hasId = (id: string) => view.root.findAllByProps({ 'data-testid': id }).length > 0;
function button(label: string, scope = view.root): ReactTestInstance {
  return scope.find(node => node.type === 'button' && (
    node.props.title === label || node.props['aria-label'] === label || node.children.includes(label)
    || node.findAllByType('span').some(span => span.children.join('') === label)
  ));
}

function click(target: ReactTestInstance) {
  act(() => { target.props.onClick({ stopPropagation: vi.fn() }); });
}

function editInput(value: string) {
  act(() => { view.root.findByType('input').props.onChange({ target: { value } }); });
}

describe('Workspace sidebar navigation', () => {
  it.each(['muse', 'studio', 'grok-bots'] as const)('honors parent-owned drawer state in %s', workspaceMode => {
    const onToggle = vi.fn();
    useWorkbenchStore.setState({ workspaceMode, sidebarCollapsed: true, composerText: 'Keep this draft' });
    mount({ collapsed: false, width: '100%', onToggle });
    expect(view.root.findByType('aside').props.style.width).toBe('100%');
    click(view.root.findByProps({ 'data-sidebar-toggle': true }));
    expect(onToggle).toHaveBeenCalledOnce();
    expect(useWorkbenchStore.getState().sidebarCollapsed).toBe(true);

    act(() => { view.update(createElement(WorkspaceModeSidebar, { collapsed: true, onToggle })); });
    if (workspaceMode === 'studio') {
      expect(view.toJSON()).toBeNull();
    } else {
      const rail = byId(workspaceMode === 'muse' ? 'muse-compact-rail' : 'grok-bots-mini-rail');
      click(rail.findByProps({ 'data-sidebar-toggle': true }));
      expect(onToggle).toHaveBeenCalledTimes(2);
    }
    expect(useWorkbenchStore.getState()).toMatchObject({
      activeThreadId: personalId, composerText: 'Keep this draft', sidebarCollapsed: true,
    });
  });

  it('opens external session settings by keyboard from Minimal and releases the menu overlay', () => {
    useWorkbenchStore.setState({ workspaceMode: 'muse', layoutOverrides: { minimalSidebar: true } });
    mount();
    click(byId('sidebar-more-trigger'));
    expect(byId('sidebar-nav-settings').props.role).toBe('menuitem');
    const preventDefault = vi.fn();
    act(() => { byId('sidebar-more-customize').props.onKeyDown({ key: 'ArrowRight', preventDefault }); });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(hasId('sidebar-more-popover')).toBe(false);
    expect(byId('sidebar-customize-inline').props.role).toBe('group');
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(1);
    click(byId('sidebar-open-ext-settings'));
    expect(consumePendingSettingsTab()).toBe('external-sessions');
    expect(useWorkbenchStore.getState()).toMatchObject({ railView: 'settings', overlayOcclusionCount: 0 });
    expect(view.toJSON()).toBeNull();
  });

  it('filters specialists by responsibility and restores the visible roster on clear', () => {
    const agent = { role: 'specialist', provider: null, avatar: null, model: null, instructions: '' };
    useWorkbenchStore.setState({
      workspaceMode: 'grok-bots', hiddenBotIds: ['hidden'], pinnedBotIds: ['light'],
      cuemeshAgents: [
        { ...agent, id: 'light', name: 'Lighting', description: 'Exposure' },
        { ...agent, id: 'rig', name: 'Rigging', description: 'Skin weights' },
        { ...agent, id: 'hidden', name: 'Private', description: 'Skin weights' },
      ],
    });
    mount();
    const roster = () => view.root.findAllByType('button')
      .map(node => node.props['aria-label']).filter(label => label?.endsWith(' 操作菜单'));
    click(button('搜索 Bot'));
    editInput('  WEIGHTS ');
    expect(roster()).toEqual(['Rigging 操作菜单']);
    click(button('清除搜索'));
    expect(roster()).toEqual(['Lighting 操作菜单', 'Rigging 操作菜单']);
    click(button('Rigging 操作菜单'));
    click(button('从侧栏隐藏（保留历史）'));
    expect(roster()).toEqual(['Lighting 操作菜单']);
    expect(useWorkbenchStore.getState().hiddenBotIds).toEqual(['hidden', 'rig']);
    expect(useWorkbenchStore.getState().cuemeshAgents).toHaveLength(3);
    click(button('已隐藏 (2)'));
    const hidden = view.root.find(node => node.type === 'span' && node.children.includes('Rigging'));
    click(button('恢复', hidden.parent));
    expect(roster()).toEqual(['Lighting 操作菜单', 'Rigging 操作菜单']);
    expect(useWorkbenchStore.getState().hiddenBotIds).toEqual(['hidden']);
  });
});

describe('Studio conversations', () => {
  const filters = () => click(button('分组与排序 (Group By / Sort By)'));
  const rows = () => byId('studio-projects').findAll(node => node.props['data-testid']?.startsWith('thread-row-'))
    .map(row => row.props['data-testid'].slice('thread-row-'.length));

  it('keeps pinned and running threads distinct when sorting and filtering by status', () => {
    setConversations(
      thread('pin', { pinned: true, running: true }),
      thread('queue', { running: true, scheduledJobId: 'batch' }),
      thread('zebra', { createdByPersonal: true }),
      thread('alpha', { updatedAt: '2026-09-02T08:00:00Z' }),
      thread('draft', { isDraft: true }), thread('patrol', { title: '[Proactive Check-in]' }),
    );
    const original = structuredClone(useWorkbenchStore.getState().threads);
    mount();
    filters();
    click(button('Status (Running / Idle)'));
    expect(rows()).toEqual(['pin', 'queue', 'zebra', 'alpha']);
    click(button('Running'));
    expect(rows()).toEqual(['pin', 'zebra', 'alpha']);
    click(button('Running'));
    filters();
    click(button('Title (A-Z)'));
    expect(rows()).toEqual(['pin', 'queue', 'alpha', 'zebra']);
    filters();
    click(byId('sidebar-filter-personal-dispatched'));
    expect(rows()).toEqual(['pin', 'queue', 'alpha']);
    click(byId('sidebar-filter-pinned-only'));
    expect(rows()).toEqual(['pin', 'queue']);
    click(byId('sidebar-filter-scheduled-only'));
    expect(rows()).toEqual(['queue']);
    expect(useWorkbenchStore.getState().threads).toEqual(original);
    expect(useWorkbenchStore.getState().selectThread).not.toHaveBeenCalled();
  });

  it('tracks live voice by session identity and moves the row back to chat after hang-up', () => {
    setConversations(
      thread('chat'), thread('live'), thread('recorded', { hasVoice: true }),
      thread('pinned', { pinned: true, threadKind: 'voice' }),
    );
    useLiveCallStore.setState({ phase: 'live', activeSessionId: 'session-live' });
    mount();
    filters();
    click(button('Type (Voice / Chat)'));
    expect(rows()).toEqual(['pinned', 'live', 'recorded', 'chat']);
    expect(byId('thread-row-live').props['data-thread-status']).toBe('live-call');
    filters();
    click(button('Voice'));
    expect(rows()).toEqual(['pinned', 'live', 'recorded']);
    act(() => { useLiveCallStore.setState({ phase: 'ended' }); });
    expect(rows()).toEqual(['pinned', 'recorded']);
    click(button('Chat'));
    expect(rows()).toEqual(['chat', 'live']);
  });

  it('persists a project alias and collapse state without changing the underlying paths', () => {
    setConversations(
      thread('review', { projectDir: '/shots/Scene', worktreePath: '/reviews/branch' }),
      thread('layout', { projectDir: '/SHOTS/scene/' }), thread('other'),
    );
    mount();
    const rename = () => click(byId('project-rename-btn-proj:/shots/scene'));
    const press = (key: string) => act(() => {
      byId('project-alias-rename-input').props.onKeyDown({ key, preventDefault: vi.fn() });
    });
    expect(byId('thread-row-review').props['data-thread-status']).toBe('branch');
    rename();
    editInput('Discard');
    press('Escape');
    expect(button('Scene').props['aria-expanded']).toBe(true);
    rename();
    editInput('  Lighting  ');
    press('Enter');
    click(button('Lighting'));
    expect(rows()).toEqual(['other']);

    act(() => { view.unmount(); });
    mount();
    expect(button('Lighting').props['aria-expanded']).toBe(false);
    expect(rows()).toEqual(['other']);
    click(button('Lighting'));
    expect(rows()).toEqual(['review', 'layout', 'other']);
    expect(useWorkbenchStore.getState().threads).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'review', projectDir: '/shots/Scene' }),
      expect.objectContaining({ id: 'layout', projectDir: '/SHOTS/scene/' }),
    ]));
  });

  it('ignores a late search response, separates citing from opening, and clears the filter', async () => {
    const hit = {
      session_id: 'remote', agent_id: 'lead', title: 'Review frames', updated_at: updatedAt,
      matched_snippets: [{ role: 'assistant', snippet: 'Check exposure' }],
    };
    let finish: (hits: typeof hit[]) => void;
    const pending = new Promise<typeof hit[]>(resolve => { finish = resolve; });
    const search = vi.spyOn(cuemeshClient, 'searchSessions')
      .mockResolvedValue([]).mockReturnValueOnce(pending).mockResolvedValueOnce([hit]);
    useWorkbenchStore.setState({ railView: 'feed' });
    setConversations(thread('one', { projectDir: '/shots/exposure' }), thread('two'));
    mount();
    click(button('搜索历史会话'));
    editInput('light');
    editInput('lighting');
    expect(search).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(240); });
    editInput(' exposure ');
    expect(rows()).toEqual(['one']);
    await act(async () => { await vi.advanceTimersByTimeAsync(240); });
    expect(search).toHaveBeenCalledTimes(2);
    expect(search).toHaveBeenLastCalledWith({ query: 'exposure', limit: 12 });
    await act(async () => { finish([{ ...hit, session_id: 'stale', title: 'Old result' }]); });
    const { attachThreadRef, selectThread } = useWorkbenchStore.getState();
    click(button('引用到当前对话供 Agent 参考'));
    expect(attachThreadRef).toHaveBeenCalledWith('remote', hit.title);
    expect(selectThread).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().railView).toBe('feed');
    click(button(hit.title));
    expect(selectThread).toHaveBeenCalledWith('remote');
    expect(useWorkbenchStore.getState().railView).toBe('home');
    click(button('清除搜索'));
    expect(rows()).toEqual(['one', 'two']);
    expect(view.root.findAllByProps({ title: '引用到当前对话供 Agent 参考' })).toHaveLength(0);
  });
});

describe('Session references', () => {
  it.each(['muse', 'studio'] as const)('cites by session ID and forks by local ID in %s', workspaceMode => {
    const side = thread('local', { title: 'Review changes', forkedFrom: 'parent' });
    useWorkbenchStore.setState({ workspaceMode });
    setConversations(side);
    mount();
    const row = workspaceMode === 'muse' ? byId('muse-history-thread').parent : byId('thread-row-local');
    const choose = (label: string) => {
      const preventDefault = vi.fn();
      act(() => { row.props.onContextMenu({ clientX: 75, clientY: 100, preventDefault, stopPropagation: vi.fn() }); });
      expect(preventDefault).toHaveBeenCalledOnce();
      click(button(label, byId('thread-context-menu')));
      expect(hasId('thread-context-menu')).toBe(false);
    };
    const { attachThreadRef, forkThread, selectThread } = useWorkbenchStore.getState();
    choose(i18n.t('threadMenu.reference'));
    expect(attachThreadRef).toHaveBeenCalledWith('session-local', side.title);
    expect(forkThread).not.toHaveBeenCalled();
    choose(i18n.t('threadMenu.fork'));
    expect(forkThread).toHaveBeenCalledWith('local');
    expect(attachThreadRef).toHaveBeenCalledOnce();
    expect(selectThread).not.toHaveBeenCalled();
  });

  it('refreshes external sessions only after confirming that sidebar section', () => {
    useWorkbenchStore.setState({ workspaceMode: 'muse' });
    const { refreshSessions } = useExternalSessionsStore.getState();
    mount();
    expect(refreshSessions).not.toHaveBeenCalled();
    click(byId('sidebar-customize-trigger'));
    click(byId('sidebar-toggle-showExternalSessions'));
    expect(refreshSessions).not.toHaveBeenCalled();
    click(byId('sidebar-customize-done'));
    expect(hasId('unified-external-timeline')).toBe(true);
    expect(refreshSessions).toHaveBeenCalledOnce();
    act(() => { vi.advanceTimersByTime(15_000); });
    expect(refreshSessions).toHaveBeenCalledTimes(2);
    click(byId('sidebar-customize-trigger'));
    click(byId('sidebar-toggle-showExternalSessions'));
    click(byId('sidebar-customize-done'));
    expect(hasId('unified-external-timeline')).toBe(false);
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(refreshSessions).toHaveBeenCalledTimes(2);
  });

  it('groups provider aliases under one filter and restores unlisted sources with All', () => {
    const sessions = [
      externalSession('audit', 'openclaw'), externalSession('notes', 'mausbot'),
      externalSession('rig', 'grok'), externalSession('look', 'deepseek-harness'),
      externalSession('archive', 'local-archive'),
    ];
    useWorkbenchStore.setState({ layoutOverrides: { showExternalSessions: true } });
    useExternalSessionsStore.setState({ sessions });
    mount();
    const visible = () => sessions.filter(s => hasId('agent-tree-node-' + s.id)).map(s => s.id);
    const filters = byId('ext-icon-filter-bar');
    click(button('OpenMausBot (2)', filters));
    expect(visible()).toEqual(['audit', 'notes']);
    click(button('Grok Bot (1)', filters));
    expect(visible()).toEqual(['rig']);
    click(button('DeepSeek Harness (1)', filters));
    expect(visible()).toEqual(['look']);
    click(byId('ext-filter-all'));
    expect(visible()).toEqual(['audit', 'notes', 'rig', 'look', 'archive']);
    expect(useExternalSessionsStore.getState().activeSession).toBeNull();
  });

  it('cites a filtered source into the current draft and opens its transcript only on selection', async () => {
    const shared = { external_id: 'origin', title: 'Shot review' };
    const source = { ...externalSession('review', 'claude'), ...shared, git_branch: 'review' };
    const other = { ...externalSession('main', 'codex'), ...shared, git_branch: 'main' };
    const detail = vi.spyOn(externalApi, 'fetchLiveExternalSessionDetail')
      .mockResolvedValue({ session: source, messages: [] });
    const digest = vi.spyOn(externalApi, 'fetchExternalSessionDigest').mockResolvedValue({
      ...source, icon_id: 'claude-code', recent_turns: [],
      summary: 'Lighting', prompt_context: 'Review', estimated_tokens: 4,
    });
    useWorkbenchStore.setState({ layoutOverrides: { showExternalSessions: true }, railView: 'feed' });
    useExternalSessionsStore.setState({ sessions: [source, other], counts: { codex: 1 } });
    mount();
    expect(byId('ext-filter-claude-code').props['aria-label']).toBe('Claude Code (1)');
    expect(hasId('agent-tree-node-main')).toBe(true);
    click(byId('ext-filter-claude-code'));
    expect(hasId('agent-tree-node-main')).toBe(false);
    act(() => {
      setConversations(thread('draft:lead:42', { isDraft: true, cuemeshSessionId: '' }));
      useWorkbenchStore.setState({ activeThreadId: 'draft:lead:42' });
    });
    const row = byId('agent-tree-node-review');
    const stopPropagation = vi.fn();
    await act(async () => { button('引用到主对话', row).props.onClick({ stopPropagation }); });
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(digest).toHaveBeenCalledWith(source, expect.any(Number));
    const { getExternalRefsForDraft, activeSession } = useExternalSessionsStore.getState();
    expect(getExternalRefsForDraft('draft:lead:42')).toMatchObject([
      { key: 'claude-code:origin', summary: 'Lighting', sourceSession: source, loading: false },
    ]);
    expect(getExternalRefsForDraft(personalId)).toEqual([]);
    expect(activeSession).toBeNull();
    expect(detail).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().railView).toBe('feed');

    await act(async () => { button('Shot review · review', row).props.onClick(); });
    expect(detail).toHaveBeenCalledWith({ source: 'claude', externalId: 'origin', filePath: source.file_path });
    expect(useExternalSessionsStore.getState().activeSession).toEqual(source);
    expect(useWorkbenchStore.getState().railView).toBe('home');
    click(byId('ext-filter-claude-code'));
    expect(hasId('agent-tree-node-main')).toBe(true);
    expect(useExternalSessionsStore.getState().activeSession).toEqual(source);
  });
});
