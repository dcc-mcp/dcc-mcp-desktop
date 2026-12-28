import { act, createElement } from 'react';
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { personalSidebar, sidebarNavigation, type WorkspaceLayoutOverrides } from '../../config/workspaceModes';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { WorkspaceModeSidebar } from './WorkspaceModeSidebar';

const initial = useWorkbenchStore.getState();
const external = useExternalSessionsStore.getState();
let view: ReactTestRenderer;
const toggle = vi.fn();
const save = vi.fn((patch: WorkspaceLayoutOverrides) => {
  useWorkbenchStore.setState(state => ({ layoutOverrides: { ...state.layoutOverrides, ...patch } }));
});

function mount(collapsed = false, createNodeMock?: Parameters<typeof create>[1]['createNodeMock']) {
  act(() => { view = create(createElement(WorkspaceModeSidebar, { collapsed, onToggle: toggle }), { createNodeMock }); });
}
function byId(id: string) {
  return view.root.findByProps({ 'data-testid': id });
}
function click(node: ReactTestInstance) {
  act(() => { node.props.onClick(); });
}

function openEditor() {
  click(byId('sidebar-more-trigger'));
  click(byId('sidebar-more-customize'));
}

function destinations() {
  return view.root.findAllByType('button').map(node => node.props['data-sidebar-destination']).filter(Boolean);
}

function order(): string[] {
  return view.root.findAll(node => typeof node.props['data-sidebar-row'] === 'string')
    .map(node => node.props['data-sidebar-row']);
}

function dragFixture() {
  const frames = new Map<number, FrameRequestCallback>();
  let sequence = 0;
  const host = Object.assign(new EventTarget(), {
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      frames.set(++sequence, callback);
      return sequence;
    },
    cancelAnimationFrame: (id: number) => { frames.delete(id); },
  });
  const grip = {
    focus: vi.fn(), ownerDocument: { defaultView: host },
    setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(), hasPointerCapture: () => true,
  };
  const list = {
    scrollTop: 0, clientHeight: 160, scrollHeight: 360,
    getBoundingClientRect: () => ({ top: 100, bottom: 260 }),
    querySelectorAll: () => order().map((id, index) => ({
      dataset: { sidebarRow: id },
      getBoundingClientRect: () => ({ top: 100 + index * 40 - list.scrollTop, height: 40 }),
    })),
    querySelector: () => null,
  };
  mount(false, element => element.props['data-testid'] === 'sidebar-shortcut-list' ? list : null);
  openEditor();
  const pointer = (name: string, clientY: number, pointerId = 12) => {
    const event = {
      currentTarget: grip, pointerId, clientY, button: 0, isPrimary: true,
      preventDefault: vi.fn(), stopPropagation: vi.fn(),
    };
    act(() => { byId('sidebar-grip-feed').props[name](event); });
  };
  return { pointer, grip, host, list, frames };
}

function key(node: ReactTestInstance, value: string) {
  const event = { key: value, preventDefault: vi.fn(), stopPropagation: vi.fn(), nativeEvent: {} };
  act(() => { node.props.onKeyDown(event); });
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(event.stopPropagation).toHaveBeenCalledOnce();
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline fixture')));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  useWorkbenchStore.setState({
    workspaceMode: 'muse', railView: 'home', sidebarCollapsed: false, layoutOverrides: {},
    activeAgentId: 'side-agent', leadAgentId: 'lead', activeThreadId: 'side-thread', composerText: 'Draft',
    selectAgent: vi.fn(), selectThread: vi.fn(), setRailView: vi.fn(), setAgentProfileOpen: vi.fn(),
    updateLayoutOverride: save, threads: [], overlayOcclusionCount: 0,
  });
  useExternalSessionsStore.setState({ closeExternalSession: vi.fn() });
});

afterEach(() => {
  act(() => { view?.unmount(); });
  useWorkbenchStore.setState(initial, true);
  useExternalSessionsStore.setState(external, true);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('personal sidebar shortcuts', () => {
  it('hands a compact More request to its own expanded drawer once, restoring focus after Escape', () => {
    const container = {};
    const more = { closest: () => container, focus: vi.fn() };
    const done = { focus: vi.fn() };
    mount(true, element => {
      const id = element.props['data-testid'];
      if (id === 'compact-rail-more' || id === 'sidebar-more-trigger') return more;
      if (id === 'sidebar-customize-done') return done;
      return null;
    });
    click(byId('compact-rail-more'));
    click(byId('sidebar-more-customize'));
    expect(toggle).toHaveBeenCalledOnce();
    act(() => view.update(createElement(WorkspaceModeSidebar, { key: 'drawer', collapsed: false })));
    expect(done.focus).toHaveBeenCalledOnce();
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(1);
    key(byId('sidebar-customize-inline'), 'Escape');
    expect(more.focus).toHaveBeenCalledOnce();
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(0);
    act(() => view.update(createElement(WorkspaceModeSidebar, { key: 'second-drawer', collapsed: false })));
    expect(view.root.findAllByProps({ 'data-testid': 'sidebar-customize-inline' })).toHaveLength(0);
    expect(save).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().selectThread).not.toHaveBeenCalled();
  });

  it('closes an unfinished editor on fold and never reopens stale editing state', () => {
    mount();
    openEditor();
    click(byId('sidebar-pin-memory'));
    act(() => view.update(createElement(WorkspaceModeSidebar, { collapsed: true })));
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(0);
    act(() => view.update(createElement(WorkspaceModeSidebar, { collapsed: false })));
    expect(destinations()).toEqual(['work', 'feed', 'plugins', 'files']);
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps the reordered list and unpinned actions reachable from a fresh compact rail', () => {
    mount();
    openEditor();
    click(byId('sidebar-pin-plugins'));
    click(byId('sidebar-pin-goals'));
    key(byId('sidebar-grip-goals'), 'Home');
    click(byId('sidebar-customize-done'));
    act(() => view.update(createElement(WorkspaceModeSidebar, { key: 'compact', collapsed: true })));
    expect(destinations()).toEqual(['goals', 'work', 'feed', 'files']);
    expect(byId('compact-rail-goals').props['aria-label']).toBeTruthy();
    click(byId('compact-rail-more'));
    expect(byId('sidebar-nav-plugins').props.role).toBe('menuitem');
    click(byId('sidebar-nav-plugins'));
    expect(useWorkbenchStore.getState().setRailView).toHaveBeenCalledExactlyOnceWith('plugins');
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(0);
  });

  it('expands the DCC Buddy fallback avatar in the legacy roster without selecting a different assistant', () => {
    useWorkbenchStore.setState({ workspaceMode: 'grok-bots', cuemeshAgents: [] });
    mount(true);
    const avatar = byId('grok-bots-mini-rail').findAllByType('button')[0];
    expect(avatar.props['aria-label']).toContain('DCC Buddy');
    click(avatar);
    expect(toggle).toHaveBeenCalledOnce();
    expect(useWorkbenchStore.getState().selectAgent).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().setRailView).not.toHaveBeenCalled();
  });

  it('cancels pending scroll and releases capture when the drawer disappears mid-drag', () => {
    const { pointer, frames, grip } = dragFixture();
    pointer('onPointerDown', 160);
    pointer('onPointerMove', 258);
    expect(frames.size).toBe(1);
    act(() => view.update(createElement(WorkspaceModeSidebar, { collapsed: true })));
    expect(grip.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(12);
    expect(frames.size).toBe(0);
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(0);
    expect(save).not.toHaveBeenCalled();
  });

  it('auto-scrolls at a list edge, releases the capture fallback and cancels the animation on drop', () => {
    const { pointer, grip, host, list, frames } = dragFixture();
    grip.setPointerCapture.mockImplementationOnce(() => { throw new Error('capture declined'); });
    pointer('onPointerDown', 160);
    const send = (type: string) => act(() => {
      host.dispatchEvent(Object.assign(new Event(type), { clientY: 258, pointerId: 12 }));
    });
    send('pointermove');
    expect(frames.size).toBe(1);
    for (let i = 0; i < 10; i++) {
      const [id, frame] = [...frames][0];
      frames.delete(id);
      act(() => { frame(16 * i); });
    }
    expect(list.scrollTop).toBeGreaterThan(0);
    send('pointerup');
    expect(order().indexOf('feed')).toBeGreaterThan(3);
    expect(frames.size).toBe(0);
    send('pointermove');
    expect(frames.size).toBe(0);
    expect(save).not.toHaveBeenCalled();
  });

  it('preserves a pinned review shortcut and its position while it is disabled in the display settings', () => {
    useWorkbenchStore.setState({ layoutOverrides: {
      sidebarNavigation: { standard: { order: ['work', 'assay', 'files'], pinned: ['assay', 'files'] } },
    } });
    mount();
    openEditor();
    click(byId('sidebar-toggle-showCodeReview'));
    key(byId('sidebar-grip-work'), 'End');
    click(byId('sidebar-pin-feed'));
    click(byId('sidebar-toggle-showCodeReview'));
    expect(order()[1]).toBe('assay');
    expect(byId('sidebar-pin-assay').props['aria-checked']).toBe(true);
  });

  it('isolates Studio edits, including unpinned items, from personal settings and a concurrent width update', () => {
    const personal = { order: ['memory', 'files'], pinned: ['memory'] } as const;
    useWorkbenchStore.setState({ workspaceMode: 'studio', layoutOverrides: {
      sidebarNavigation: { standard: { order: [...personal.order], pinned: [...personal.pinned] } },
    } });
    mount();
    const projects = byId('studio-projects');
    openEditor();
    click(byId('sidebar-pin-assay'));
    key(byId('sidebar-grip-files'), 'Home');
    act(() => { useWorkbenchStore.setState(state => ({ layoutOverrides: { ...state.layoutOverrides, sidebarWidthPx: 284 } })); });
    click(byId('sidebar-customize-done'));
    const state = useWorkbenchStore.getState();
    expect(state.layoutOverrides.sidebarWidthPx).toBe(284);
    expect(state.layoutOverrides.sidebarNavigation.standard).toEqual(personal);
    expect(sidebarNavigation(state.layoutOverrides, true).pinned).toEqual(['files', 'work', 'feed', 'plugins']);
    expect(byId('studio-projects')).toBe(projects);
    click(byId('sidebar-more-trigger'));
    expect(byId('studio-nav-assay').props.role).toBe('menuitem');
    expect(byId('studio-more-settings').props.role).toBe('menuitem');
    expect(byId('sidebar-code-review-btn').props.role).toBe('menuitem');
    act(() => { useWorkbenchStore.setState({ workspaceMode: 'muse' }); });
    expect(destinations()).toEqual(['memory']);
  });

  it('uses row bounds and scroll position for pointer drops in both directions without saving during drag', () => {
    const { pointer, grip, list } = dragFixture();
    pointer('onPointerDown', 160);
    expect(grip.setPointerCapture).toHaveBeenCalledExactlyOnceWith(12);
    pointer('onPointerMove', 210);
    pointer('onPointerUp', 210, 44);
    expect(grip.releasePointerCapture).not.toHaveBeenCalled();
    expect(order().indexOf('feed')).toBe(1);
    list.scrollTop = 40;
    pointer('onPointerUp', 225);
    expect(grip.releasePointerCapture).toHaveBeenCalledWith(12);
    expect(order().slice(0, 4)).toEqual(['work', 'plugins', 'files', 'feed']);
    list.scrollTop = 0;
    pointer('onPointerDown', 240);
    pointer('onPointerMove', 190);
    pointer('onPointerUp', 105);
    expect(order().slice(0, 4)).toEqual(['feed', 'work', 'plugins', 'files']);
    expect(save).not.toHaveBeenCalled();
    click(byId('sidebar-customize-done'));
    expect(save).toHaveBeenCalledOnce();
    expect(destinations()).toEqual(['feed', 'work', 'plugins', 'files']);
  });

  it('accepts exact center-to-center drops onto an adjacent grip in either direction', () => {
    const { pointer } = dragFixture();
    pointer('onPointerDown', 160);
    pointer('onPointerUp', 120);
    expect(order().slice(0, 2)).toEqual(['feed', 'work']);
    pointer('onPointerDown', 120);
    pointer('onPointerUp', 160);
    expect(order().slice(0, 2)).toEqual(['work', 'feed']);
  });

  it.each(['onPointerCancel', 'onLostPointerCapture', 'blur', 'Escape'])(
    'abandons only the unfinished drag on %s and ignores a late pointer release', reason => {
      const { pointer, host } = dragFixture();
      const before = order();
      pointer('onPointerDown', 160);
      pointer('onPointerMove', 250);
      expect(view.root.findAllByProps({ 'data-drop': 'after' })).toHaveLength(1);
      if (reason === 'blur') act(() => { host.dispatchEvent(new Event('blur')); });
      else if (reason === 'Escape') key(byId('sidebar-customize-inline'), 'Escape');
      else pointer(reason, 250);
      pointer('onPointerUp', 250);
      expect(order()).toEqual(before);
      expect(view.root.findAllByProps({ 'data-drop': 'after' })).toHaveLength(0);
      expect(save).not.toHaveBeenCalled();
    },
  );

  it('edits inline, saves a single local preference on Done and keeps every other destination in More', () => {
    mount();
    const tabs = byId('muse-sidebar-scroll');
    expect(destinations()).toEqual(['work', 'feed', 'plugins', 'files']);
    openEditor();
    expect(byId('muse-sidebar').findByProps({ 'data-testid': 'sidebar-customize-inline' }).props.role).toBe('group');
    expect(view.root.findAllByProps({ role: 'menu' })).toHaveLength(0);
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(1);
    click(byId('sidebar-pin-work'));
    click(byId('sidebar-pin-automations'));
    expect(byId('sidebar-pin-work').props['aria-checked']).toBe(false);
    expect(byId('sidebar-pin-automations').props['aria-checked']).toBe(true);
    key(byId('sidebar-grip-automations'), 'Home');
    key(byId('sidebar-grip-feed'), 'ArrowDown');
    expect(save).not.toHaveBeenCalled();
    click(byId('sidebar-customize-done'));
    expect(save).toHaveBeenCalledOnce();
    expect(Object.keys(save.mock.calls[0][0])).toEqual(['sidebarNavigation']);
    expect(destinations()).toEqual(['automations', 'plugins', 'feed', 'files']);
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(0);
    expect(byId('muse-sidebar-scroll')).toBe(tabs);
    click(byId('sidebar-more-trigger'));
    expect(destinations()).toEqual(['automations', 'plugins', 'feed', 'files', 'work', 'goals', 'memory', 'assay']);
    expect(byId('sidebar-work-nav-btn').props.role).toBe('menuitem');
    expect(useWorkbenchStore.getState().setRailView).not.toHaveBeenCalled();
    click(byId('sidebar-work-nav-btn'));
    expect(useWorkbenchStore.getState().setRailView).toHaveBeenCalledExactlyOnceWith('work');
  });

  it('keeps customization reachable with every shortcut pinned or none pinned and discards an abandoned edit', () => {
    mount();
    openEditor();
    const pins = () => view.root.findAllByType('button').filter(node => node.props['data-testid']?.startsWith('sidebar-pin-'));
    for (const pin of pins()) if (!pin.props['aria-checked']) click(pin);
    click(byId('sidebar-customize-done'));
    expect(destinations()).toHaveLength(8);
    openEditor();
    for (const pin of pins()) click(pin);
    key(byId('sidebar-customize-inline'), 'Escape');
    expect(save).toHaveBeenCalledOnce();
    expect(destinations()).toHaveLength(8);
    openEditor();
    for (const pin of pins()) click(pin);
    click(byId('sidebar-customize-done'));
    expect(destinations()).toEqual([]);
    click(byId('sidebar-more-trigger'));
    expect(destinations()).toHaveLength(8);
    expect(byId('sidebar-more-customize').props.role).toBe('menuitem');
  });

  it('keeps full and minimal shortcuts independent and filters stale or personal tab IDs', () => {
    const preferences: WorkspaceLayoutOverrides = {
      sidebarNavigation: {
        standard: { order: ['memory', 'feed', 'memory', 'files'], pinned: ['files', 'memory', 'memory'] },
        minimal: { order: ['plugins', 'goals'], pinned: [] },
      },
      minimalSections: { showWork: true },
    };
    expect(personalSidebar({}).pinned).toEqual(['work', 'feed', 'plugins', 'files']);
    expect(personalSidebar({ minimalSidebar: true }).pinned).toEqual(['plugins', 'files']);
    expect(personalSidebar({ minimalSidebar: true, minimalSections: { showFeed: true } }).pinned)
      .toEqual(['feed', 'plugins', 'files']);
    const regular = personalSidebar(preferences);
    expect(regular.pinned).toEqual(['memory', 'files']);
    expect(regular.more).toEqual(['feed', 'work', 'plugins', 'goals', 'automations', 'assay']);
    expect(personalSidebar({ ...preferences, minimalSidebar: true }).pinned).toEqual([]);
    const corrupt = { sidebarNavigation: { standard: {
      order: ['personal.custom', 'unknown', 'goals', 'goals'], pinned: ['goals', 'personal.custom'],
    } } } as unknown as WorkspaceLayoutOverrides;
    expect(personalSidebar(corrupt).pinned).toEqual(['goals']);
    expect(personalSidebar(corrupt).order).toHaveLength(8);
  });

  it('expands from the collapsed avatar without opening a conversation or changing the current context', () => {
    mount(true);
    const rail = byId('muse-compact-rail');
    const avatar = rail.findAllByType('button')[0];
    click(avatar);
    expect(toggle).toHaveBeenCalledOnce();
    const state = useWorkbenchStore.getState();
    expect(state.selectAgent).not.toHaveBeenCalled();
    expect(state.selectThread).not.toHaveBeenCalled();
    expect(state.setRailView).not.toHaveBeenCalled();
    expect(state.setAgentProfileOpen).not.toHaveBeenCalled();
    expect(useExternalSessionsStore.getState().closeExternalSession).not.toHaveBeenCalled();
    expect(state).toMatchObject({ activeAgentId: 'side-agent', activeThreadId: 'side-thread', composerText: 'Draft' });
    expect(rail.props.className).toContain('dcc-scroll-none');
    expect(rail.props.className).toContain('overflow-x-hidden');
    expect(rail.props.className).toContain('overflow-y-auto');
    act(() => { view.update(createElement(WorkspaceModeSidebar, { collapsed: false, onToggle: toggle })); });
    click(byId('sidebar-profile'));
    expect(state.setAgentProfileOpen).toHaveBeenCalledExactlyOnceWith(true);
    expect(toggle).toHaveBeenCalledOnce();
  });
});
