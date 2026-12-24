import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { AnchoredPopover } from '../../components/ui/AnchoredPopover';
import { useProactiveAgentStore } from '../../stores/useProactiveAgentStore';
import { useDesktopUpdaterStore } from '../../services/desktopUpdater';
import { ProactiveAgentCardStrip } from '../../components/guidance/ProactiveAgentCardStrip';
import i18n from '../../i18n';
import type { WorkbenchThread } from '../../types/workbench';
import { WorkspaceModeSidebar } from './WorkspaceModeSidebar';

const proactive = useProactiveAgentStore.getState();
const desktop = useDesktopUpdaterStore.getState();
const initial = useWorkbenchStore.getState();
const initialLocale = i18n.language;
const external = useExternalSessionsStore.getState();
const personalId = 'personal_lead';
let view: ReturnType<typeof create>;

function thread(id: string, daysAgo = 0, overrides: Partial<WorkbenchThread> = {}): WorkbenchThread {
  const updated = new Date();
  updated.setDate(updated.getDate() - daysAgo);
  return {
    id, cuemeshSessionId: id, title: `Conversation ${id}`, agentId: 'lead', running: false,
    turns: [], updatedAt: updated.toISOString(), eventCursor: 0, ...overrides,
  };
}

function mount() {
  act(() => { view = create(createElement(WorkspaceModeSidebar)); });
}

function byId(id: string) {
  return view.root.findByProps({ 'data-testid': id });
}

function click(id: string) {
  act(() => { byId(id).props.onClick(); });
}

function history() {
  return view.root.findAllByProps({ 'data-testid': 'muse-history-thread' });
}

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useWorkbenchStore.setState({
    workspaceMode: 'muse', sidebarCollapsed: false, railView: 'home', layoutOverrides: {},
    leadAgentId: 'lead', activeAgentId: 'lead', activeThreadId: personalId,
    threads: [thread(personalId)], needsYouCount: 3,
    selectThread: vi.fn(), prefetchThread: vi.fn(), cancelPrefetchThread: vi.fn(),
    setAgentProfileOpen: vi.fn(), togglePinThread: vi.fn(),
    updateLayoutOverride: (patch) => {
      useWorkbenchStore.setState((s) => ({ layoutOverrides: { ...s.layoutOverrides, ...patch } }));
    },
  });
});

afterEach(async () => {
  act(() => { view?.unmount(); });
  await i18n.changeLanguage(initialLocale);
  useProactiveAgentStore.setState(proactive, true);
  useDesktopUpdaterStore.setState(desktop, true);
  useWorkbenchStore.setState(initial, true);
  useExternalSessionsStore.setState(external, true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});


describe('Muse personal navigation', () => {
  it('keeps minimal and full sidebar choices independent across collapse', () => {
    mount();
    click('sidebar-more-trigger');
    click('sidebar-more-customize');
    click('sidebar-toggle-minimal');
    const count = (id: string) => view.root.findAllByProps({ 'data-testid': id }).length;
    for (const id of ['sidebar-main-chat', 'sidebar-nav-files', 'sidebar-nav-plugins', 'sidebar-more-trigger']) {
      expect(count(id)).toBe(1);
    }
    for (const id of ['sidebar-nav-feed', 'sidebar-work-nav-btn', 'sidebar-spaces-trigger', 'sidebar-footer-settings-btn']) {
      expect(count(id)).toBe(0);
    }
    click('sidebar-toggle-showFeed');
    expect(count('sidebar-nav-feed')).toBe(1);
    click('sidebar-toggle-minimal');
    expect(count('sidebar-work-nav-btn')).toBe(1);
    click('sidebar-toggle-minimal');
    act(() => useWorkbenchStore.setState({ sidebarCollapsed: true }));
    expect(count('compact-rail-work')).toBe(0);
    expect(count('compact-rail-feed')).toBe(1);
    expect(count('compact-rail-files')).toBe(1);
  });

  it('keeps profile, preferences and pinned conversations available when switching languages', async () => {
    useWorkbenchStore.setState({ threads: [thread(personalId), thread('side', 0, { pinned: true })] });
    mount();
    const labels = new Set<string>();
    const headings = new Set<string>();
    for (const locale of ['zh-CN', 'en-US', 'ja-JP']) {
      await act(async () => { await i18n.changeLanguage(locale); });
      expect(history()).toHaveLength(1);
      headings.add(byId('muse-history').findByType('h3').children[0]);
      labels.add(byId('sidebar-spaces-trigger').findByType('span').children[0]);
      for (const id of ['sidebar-profile', 'sidebar-chat-search', 'sidebar-footer-settings-btn', 'sidebar-more-trigger']) {
        expect(byId(id).props['aria-label']).toBeTruthy();
        expect(byId(id).props.title).toContain(byId(id).props['aria-label']);
      }
    }
    expect(labels.size).toBe(3);
    expect(headings.size).toBe(3);
    click('sidebar-profile');
    expect(useWorkbenchStore.getState().setAgentProfileOpen).toHaveBeenCalledWith(true);
    click('sidebar-footer-settings-btn');
    expect(useWorkbenchStore.getState().railView).toBe('settings');
  });

  it('keeps Studio inspiration and collaboration directly accessible and opens changes in the side menu', () => {
    const diff = vi.fn();
    useWorkbenchStore.setState({ workspaceMode: 'studio', openCodeReviewDiffTab: diff });
    mount();
    const projects = byId('studio-projects');
    click('studio-nav-feed');
    expect(useWorkbenchStore.getState().railView).toBe('feed');
    click('sidebar-more-trigger');
    const menu = view.root.findAllByType(AnchoredPopover).find((item) => item.props.open);
    expect(menu.props.side).toBe('right');
    expect(byId('studio-projects')).toBe(projects);
    click('sidebar-code-review-btn');
    expect(diff).toHaveBeenCalledOnce();
    expect(byId('sidebar-more-trigger').props['aria-expanded']).toBe(false);
    click('studio-sidebar-work-btn');
    expect(useWorkbenchStore.getState().railView).toBe('work');
  });

  it.each([false, true])('routes chat, inspiration and collaboration on the collapsed=%s rail', (collapsed) => {
    useWorkbenchStore.setState({ sidebarCollapsed: collapsed });
    mount();
    if (collapsed) {
      click('compact-rail-main-chat');
      click('compact-rail-new-chat');
      click('compact-rail-feed');
    } else {
      click('sidebar-main-chat');
      click('sidebar-new-chat');
      click('sidebar-nav-feed');
      expect(byId('sidebar-nav-feed').props['aria-current']).toBe('page');
    }
    expect(useWorkbenchStore.getState().selectThread).toHaveBeenCalledWith(personalId);
    expect(useWorkbenchStore.getState().threads[0].isDraft).toBe(true);
    expect(useWorkbenchStore.getState().railView).toBe('feed');
    click(collapsed ? 'compact-rail-work' : 'sidebar-work-nav-btn');
    expect(useWorkbenchStore.getState().railView).toBe('work');
    expect(view.toJSON()).toBeNull();
  });

  it('keeps the history mounted while More opens to the right, and honors both customization paths', () => {
    useWorkbenchStore.setState({
      threads: [thread(personalId), thread('test')],
      personalMemoryGauge: { lines: 18, max_lines: 300, bytes: 80, max_bytes: 800, pct: 10, status: 'ok' },
    });
    mount();
    const row = history()[0];
    click('sidebar-more-trigger');
    const menu = view.root.findAllByType(AnchoredPopover).find((item) => item.props.open);
    expect(menu.props.side).toBe('right');
    expect(menu.props.role).toBe('menu');
    expect(byId('sidebar-more-trigger').props['aria-controls']).toBe(menu.props.id);
    expect(JSON.stringify(view.toJSON())).toContain('18/300');
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(1);
    expect(history()[0]).toBe(row);
    click('sidebar-more-customize');
    expect(byId('sidebar-toggle-showCodeReview').props['aria-checked']).toBe(true);
    click('sidebar-toggle-showCodeReview');
    expect(byId('sidebar-toggle-showCodeReview').props['aria-checked']).toBe(false);
    click('sidebar-more-trigger');
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(0);
    click('sidebar-more-trigger');
    expect(view.root.findAllByProps({ 'data-testid': 'sidebar-nav-assay' })).toHaveLength(0);
    click('sidebar-more-trigger');
    click('sidebar-customize-trigger');
    for (const key of ['showExternalSessions', 'showCodeReview', 'showSpacesShelf', 'showSideChats', 'showDccGatewayStrip']) {
      expect(byId(`sidebar-toggle-${key}`).props.role).toBe('menuitemcheckbox');
    }
    click('sidebar-toggle-showCodeReview');
    click('sidebar-toggle-showSpacesShelf');
    click('sidebar-toggle-showSideChats');
    click('sidebar-customize-trigger');
    expect(view.root.findAllByProps({ 'data-testid': 'sidebar-spaces-trigger' })).toHaveLength(0);
    expect(history()).toHaveLength(0);
    click('sidebar-more-trigger');
    click('sidebar-nav-assay');
    expect(useWorkbenchStore.getState().railView).toBe('assay');
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(0);
  });

  it.each(['muse', 'studio'] as const)('exposes plugins and library once in %s navigation', (workspaceMode) => {
    useWorkbenchStore.setState({ workspaceMode });
    mount();
    click('sidebar-more-trigger');
    for (const destination of ['files', 'plugins']) {
      expect(view.root.findAllByProps({ 'data-testid': 'sidebar-nav-' + destination })).toHaveLength(1);
    }
    click('sidebar-more-trigger');
    click('sidebar-nav-files');
    expect(useWorkbenchStore.getState().railView).toBe('files');
  });

  it.each(['files', 'plugins'])('retains the %s route in the collapsed rail', (destination) => {
    useWorkbenchStore.setState({sidebarCollapsed:true});
    mount();
    click('compact-rail-' + destination);
    expect(useWorkbenchStore.getState().railView).toBe(destination);
  });

  it('groups all chats by local day, keeps pins and background runs out of priorities and filters titles', () => {
    const chats = Array.from({ length: 28 }, (_, i) => thread(`chat-${i}`, i % 3));
    useWorkbenchStore.setState({
      threads: [
        thread(personalId), ...chats, thread('draft', 0, { isDraft: true }),
        thread('orphan', 0, { rawTitleWasSessionId: true }),
        thread('pin', 8, { pinned: true }), thread('busy', 10, { running: true }),
      ],
    });
    mount();
    expect(history()).toHaveLength(30);
    const rendered = byId('muse-history').props.children;
    act(() => { useWorkbenchStore.setState({ composerText: 'draft' }); });
    expect(byId('muse-history').props.children).toBe(rendered);
    const sections = byId('muse-history').findAllByType('h3').map((node) => node.children[0]);
    expect(sections).toHaveLength(5);
    expect(sections.slice(1, 3)).toEqual([i18n.t('conversationNav.today'), i18n.t('conversationNav.yesterday')]);
    expect(view.root.findAllByProps({ 'data-testid': 'muse-priorities' })).toHaveLength(0);
    expect(history()[0].props.title).toContain('pin');
    click('sidebar-chat-search');
    const search = byId('sidebar-chat-query');
    act(() => { search.props.onChange({ target: { value: 'CHAT-26' } }); });
    expect(history()).toHaveLength(1);
    act(() => { history()[0].props.onClick(); });
    expect(useWorkbenchStore.getState().selectThread).toHaveBeenCalledWith('chat-26');
  });

  it('marks long history scroll activity without remounting rows or changing the selection', () => {
    vi.useFakeTimers();
    const chats = Array.from({ length: 140 }, (_, index) => thread('thread-' + index, index % 7));
    useWorkbenchStore.setState({ threads: [thread(personalId), ...chats], activeThreadId: 'thread-90' });
    mount();
    const scroller = byId('muse-sidebar-scroll');
    expect(scroller.props.className).toContain('dcc-history-scroll');
    const active = history().find((row) => row.props['aria-current'] === 'page');
    expect(active?.props.title).toContain('thread-90');
    const attributes = new Map<string, string>();
    const list = {
      hasAttribute: (name: string) => attributes.has(name),
      setAttribute: (name: string, value: string) => attributes.set(name, value),
      removeAttribute: (name: string) => attributes.delete(name),
    };
    const scroll = () => scroller.props.onScroll({ currentTarget: list });
    scroll();
    vi.advanceTimersByTime(600);
    scroll();
    vi.advanceTimersByTime(200);
    expect(attributes.has('data-scrolling')).toBe(true);
    vi.advanceTimersByTime(500);
    expect(attributes.has('data-scrolling')).toBe(false);
    expect(history()).toHaveLength(140);
    expect(history().find((row) => row.props['aria-current'] === 'page')).toBe(active);
    scroll();
    act(() => useWorkbenchStore.setState({ sidebarCollapsed: true }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the pin action independent of selection and preserves the voice badge on a pinned chat', () => {
    const voice = thread('voice', 0, { hasVoice: true, pinned: true });
    useWorkbenchStore.setState({
      threads: [thread(personalId), thread('selected'), voice], activeThreadId: 'selected',
    });
    mount();
    const [pinned, current] = history();
    expect(pinned.props['aria-current']).toBeUndefined();
    expect(current.props['aria-current']).toBe('page');
    const status = pinned.findByType('svg');
    expect(status.props.role).toBe('img');
    const voiceLabel = status.props['aria-label'];
    expect(voiceLabel).toBeTruthy();
    const pin = pinned.parent!.findByProps({ 'data-testid': 'muse-history-pin' });
    expect(pin.parent).toBe(pinned.parent);
    expect(pin.props['aria-label']).toContain(voice.title);
    act(() => { pin.props.onClick(); });
    expect(useWorkbenchStore.getState().togglePinThread).toHaveBeenCalledWith('voice');
    expect(useWorkbenchStore.getState().selectThread).not.toHaveBeenCalled();
    act(() => useWorkbenchStore.setState({ threads: [thread(personalId), { ...voice, hasVoice: false }] }));
    const pinnedStatus = history()[0].findByType('svg');
    expect(pinnedStatus.props['aria-label']).toBeTruthy();
    expect(pinnedStatus.props['aria-label']).not.toBe(voiceLabel);
    act(() => { history()[0].props.onClick(); });
    expect(useWorkbenchStore.getState().selectThread).toHaveBeenCalledWith('voice');
    expect(useWorkbenchStore.getState().togglePinThread).toHaveBeenCalledOnce();
  });

  it('preserves keyboard access to More, pinning, prefetch and thread actions', () => {
    useWorkbenchStore.setState({ threads: [thread(personalId), thread('side')] });
    mount();
    const trigger = byId('sidebar-more-trigger');
    act(() => { trigger.props.onKeyDown({ key: 'ArrowUp', preventDefault: vi.fn() }); });
    const menu = view.root.findAllByType(AnchoredPopover).find((item) => item.props.open);
    expect(menu.props.initialMenuFocus).toBe('last');
    act(() => { menu.props.onClose(); });
    const row = history()[0];
    act(() => { row.props.onFocus(); row.props.onBlur(); });
    expect(useWorkbenchStore.getState().prefetchThread).toHaveBeenCalledWith('side');
    expect(useWorkbenchStore.getState().cancelPrefetchThread).toHaveBeenCalledWith('side');
    click('muse-history-pin');
    expect(useWorkbenchStore.getState().togglePinThread).toHaveBeenCalledWith('side');
    vi.stubGlobal('window', Object.assign(new EventTarget(), { innerWidth: 1080, innerHeight: 720 }));
    const focus = vi.fn();
    act(() => {
      row.props.onKeyDown({
        key: 'F10', shiftKey: true, preventDefault: vi.fn(),
        currentTarget: { focus, getBoundingClientRect: () => ({ left: 20, bottom: 60 }) },
      });
    });
    expect(byId('thread-context-menu').props.role).toBe('menu');
    act(() => { window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' })); });
    expect(focus).toHaveBeenCalledOnce();
  });

  it('removes expired requests and rolls date headings over without an unrelated store update', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 8, 3, 23, 59, 58));
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
    useWorkbenchStore.setState({
      threads: [thread(personalId), thread('side')],
      pendingApprovalsBySession: {
        [personalId]: [{
          session_id: personalId, approval_id: 'a', run_id: 'r', title: 'Review', detail: '',
          options: [{ id: 'accept', label: 'Accept' }], expires_at: new Date(Date.now() + 1000).toISOString(),
        }],
      },
    });
    mount();
    expect(byId('muse-priorities').findAllByType('button')).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(1001); });
    expect(view.root.findAllByProps({ 'data-testid': 'muse-priorities' })).toHaveLength(0);
    expect(byId('muse-history').findByType('h3').children).toContain(i18n.t('conversationNav.today'));
    act(() => { vi.advanceTimersByTime(1000); });
    expect(byId('muse-history').findByType('h3').children).toContain(i18n.t('conversationNav.yesterday'));
  });

  it('links only pending personal approvals to their owning conversations without issuing a decision', () => {
    const request = (session: string, id: string) => ({
      approval_id: id, session_id: session, run_id: 'run', title: id, detail: '',
      options: [{ id: 'allow', label: 'Allow' }],
    });
    const decide = vi.fn();
    useWorkbenchStore.setState({
      threads: [
        thread(personalId), thread('side', 1, { cuemeshSessionId: 'session' }),
        thread('specialist', 0, { agentId: 'other' }),
      ],
      pendingApprovalsBySession: {
        session: [request('session', 'Review changes'), request('session', 'Resolving'),
          { ...request('session', 'Expired'), expires_at: '2020-01-01T10:00:00Z' }],
        specialist: [request('specialist', 'Specialist')],
        unknown: [request('unknown', 'Unknown')],
      },
      resolvingApprovalIds: { Resolving: true },
      resolvePendingApproval: decide,
    });
    mount();
    const actions = byId('muse-priorities').findAllByType('button');
    expect(actions).toHaveLength(1);
    expect(actions[0].props.title).toContain('Review changes');
    act(() => { actions[0].props.onClick(); });
    expect(useWorkbenchStore.getState().selectThread).toHaveBeenCalledWith('side');
    expect(decide).not.toHaveBeenCalled();
    act(() => { useWorkbenchStore.setState({ pendingApprovalsBySession: {} }); });
    expect(view.root.findAllByProps({ 'data-testid': 'muse-priorities' })).toHaveLength(0);
  });

  it('reveals the chosen approval only while its owning chat is still active', () => {
    const approvals = ['first', 'second'].map((id) => ({
      approval_id: id, session_id: personalId, run_id: 'run', title: id, detail: '',
      options: [{ id: 'accept', label: 'Accept' }],
    }));
    useWorkbenchStore.setState({ pendingApprovalsBySession: { [personalId]: approvals } });
    mount();
    const actions = byId('muse-priorities').findAllByType('button');
    const cards = approvals.map((item) => ({
      dataset: { approvalId: item.approval_id }, scrollIntoView: vi.fn(),
    }));
    const requestAnimationFrame = vi.fn();
    vi.stubGlobal('window', { requestAnimationFrame });
    vi.stubGlobal('document', { querySelectorAll: () => cards });
    act(() => { actions[1].props.onClick(); });
    requestAnimationFrame.mock.calls[0][0]();
    expect(cards[1].scrollIntoView).toHaveBeenCalledOnce();
    expect(cards[0].scrollIntoView).not.toHaveBeenCalled();
    act(() => { actions[0].props.onClick(); });
    act(() => { useWorkbenchStore.setState({ activeThreadId: 'another' }); });
    requestAnimationFrame.mock.calls[1][0]();
    expect(cards[0].scrollIntoView).not.toHaveBeenCalled();
  });

  it('preserves collapsed software parents, disambiguates scenes and routes the hidden PID to the viewport', () => {
    useWorkbenchStore.setState({
      runningDccWindows: [
        { dccApp: 'blender', pid: 81234, title: 'Blender - mail.blend (PID 81234)', iconic: false },
        { dccApp: 'zbrush', pid: 84567, title: 'ZBrush', iconic: false },
        { dccApp: 'zbrush', pid: 87890, title: 'ZBrush', iconic: false },
      ],
    });
    mount();
    expect(byId('sidebar-spaces-trigger').props['aria-expanded']).toBe(false);
    click('sidebar-spaces-trigger');
    const group = (app: string) => byId(`spaces-dcc-group-${app}`).findAllByType('button');
    for (const app of ['blender', 'zbrush']) {
      expect(group(app)).toHaveLength(1);
      expect(group(app)[0].props['aria-expanded']).toBe(false);
      act(() => { group(app)[0].props.onClick(); });
    }
    expect(group('blender')).toHaveLength(2);
    expect(group('zbrush')).toHaveLength(3);
    expect(group('zbrush')[1].props.title).not.toBe(group('zbrush')[2].props.title);
    expect(JSON.stringify(view.toJSON())).not.toMatch(/PID|81234|84567|87890/i);
    act(() => { group('blender')[1].props.onClick(); });
    expect(useWorkbenchStore.getState().rightTabs.at(-1)).toMatchObject({
      dccApp: 'blender', title: 'Blender · mail.blend', dccPid: 81234,
    });
  });
});

describe('Update entry', () => {
  const item = { id: 'stagecut-skills', name: 'StageCut', currentVersion: '1.0.0', latestVersion: '2.0.0', tier: 'zero_restart_skill' } as const;
  const action = 'quiet-update-corner-action';

  it('deduplicates aliases and keeps desktop consent separate from component consent', async () => {
    const authorize = vi.fn().mockResolvedValue({ summary: 'Done' });
    const review = vi.fn();
    useDesktopUpdaterStore.setState({ phase: 'available', currentVersion: '1.3.0', availableVersion: '1.4.0', skippedVersion: null, bannerDismissedVersion: null, openUpdateModal: review });
    useProactiveAgentStore.setState({
      authorizeEcosystemHotUpdate: authorize,
      agentPushedUpdate: { components: [item, { ...item, id: 'skills' }, { ...item, id: 'desktop', tier: 'desktop_client' }], pushedAt: 1 },
    });
    mount();
    expect(byId(action).props['aria-label']).toContain('2');
    expect(JSON.stringify(view.toJSON())).toContain(i18n.t('cards.updates'));
    expect(JSON.stringify(view.toJSON())).not.toContain('1.4.0');
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
    click(action);
    expect(JSON.stringify(view.toJSON())).toContain('1.4.0');
    expect(authorize).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
    await act(async () => { await byId('proactive-update-authorize-btn').props.onClick(); });
    expect(authorize).toHaveBeenCalledWith([item]);
    expect(review).not.toHaveBeenCalled();
    const desktopButton = view.root.findAllByType('button').find(button => button.children[0] === i18n.t('desktopUpdate.manageDesktop'));
    act(() => desktopButton!.props.onClick());
    expect(review).toHaveBeenCalledOnce();
  });

  it('does not let old assistant announcements override desktop checks or skips', () => {
    useDesktopUpdaterStore.setState({ phase: 'current', currentVersion: '1.4.0', availableVersion: null });
    useProactiveAgentStore.setState({
      agentPushedUpdate: { components: [{ ...item, id: 'desktop', tier: 'desktop_client' }], pushedAt: 1 },
    });
    mount();
    expect(view.root.findAllByProps({ 'data-testid': action })).toHaveLength(0);
    act(() => useDesktopUpdaterStore.setState({ phase: 'available', availableVersion: '1.5.0' }));
    expect(JSON.stringify(view.toJSON())).toContain(i18n.t('cards.newVersion'));
    expect(JSON.stringify(view.toJSON())).not.toContain('1.5.0');
    act(() => useDesktopUpdaterStore.setState({ bannerDismissedVersion: '1.5.0' }));
    expect(view.root.findAllByProps({ 'data-testid': action })).toHaveLength(0);
  });

  it('keeps aliases skipped and ignores stale summaries after a component check', () => {
    useProactiveAgentStore.setState({
      preferences: { ...proactive.preferences, skippedUpdateSignature: 'stagecut-skills@2.0.0' },
      agentPushedUpdate: { components: [{ ...item, id: 'skills' }], pushedAt: 1 },
    });
    mount();
    expect(view.root.findAllByProps({ 'data-testid': action })).toHaveLength(0);
    act(() => useProactiveAgentStore.setState({
      preferences: proactive.preferences,
      agentPushedUpdate: { components: [{ ...item, currentVersion: '2', latestVersion: '2' }], pushedAt: 1 },
    }));
    expect(view.root.findAllByProps({ 'data-testid': action })).toHaveLength(0);
  });

  it('never mounts a second update prompt in the composer', () => {
    useProactiveAgentStore.setState({ agentPushedUpdate: { components: [item], pushedAt: 1 } });
    act(() => { view = create(createElement(ProactiveAgentCardStrip)); });
    expect(view.toJSON()).toBeNull();
  });

  it('keeps progress visible when collapsed and when ordinary reminders are disabled', () => {
    useWorkbenchStore.setState({ sidebarCollapsed: true });
    useProactiveAgentStore.setState({ preferences: { ...proactive.preferences, enableEcosystemUpdatePrompt: false } });
    useDesktopUpdaterStore.setState({ phase: 'downloading', percent: 71, availableVersion: '1.4.0' });
    mount();
    expect(byId(action).props['aria-label']).toContain('71');
    act(() => useDesktopUpdaterStore.setState({phase: 'ready'}));
    expect(byId(action).props['aria-label']).toBe(i18n.t('desktopUpdate.pillReady'));
    act(() => useDesktopUpdaterStore.setState({phase: 'error'}));
    expect(byId('quiet-update-corner').props['data-update-state']).toBe('check-failed');
  });
});
