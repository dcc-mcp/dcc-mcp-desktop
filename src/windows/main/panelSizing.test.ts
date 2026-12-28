import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkbenchState } from '../../stores/useWorkbenchStore';
import { useChatLayout, type ChatLayout } from './useChatLayout';

const state = {
  workspaceMode: 'muse', railView: 'home', sidebarCollapsed: false, rightPaneCollapsed: false,
  activeThreadId: 'current', leadAgentId: 'lead', threads: [{ id: 'current', running: true }],
  pendingApprovalsBySession: {}, activeRightTabId: 'preview', rightTabs: [{ id: 'preview', kind: 'report' }],
  layoutOverrides: {}, updateLayoutOverride: vi.fn(),
} as unknown as WorkbenchState;

let chat: ChatLayout;
let view: ReturnType<typeof create>;
function project(width: number, patch: Partial<WorkbenchState> = {}, sidebarWidth?: number, wide = false) {
  const props = { state: { ...state, ...patch }, width, active: true, widePreview: wide,
    leaveWidePreview: vi.fn(), sidebarWidth };
  const probe = createElement(Probe, props);
  act(() => { if (view) view.update(probe); else view = create(probe); });
  return chat;
}
function Probe(props: Parameters<typeof useChatLayout>[0]) {
  chat = useChatLayout(props);
  return null;
}

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('docked sidebar projection', () => {
  it.each([240, 248, 264, 288])('keeps an explicit %i px preset when preview visibility changes', width => {
    const layoutOverrides = { sidebarWidthPx: width };
    expect(project(1440, { layoutOverrides })).toMatchObject({ drawerWidth: width, leftWidth: width });
    expect(project(1440, { layoutOverrides, rightPaneCollapsed: true }).drawerWidth).toBe(width);
  });

  it('applies live width without changing the saved preset, including a separate activity rail', () => {
    const layoutOverrides = { sidebarWidthPx: 264, showIconRail: true };
    expect(project(1440, { layoutOverrides }, 377)).toMatchObject({
      expanded: true, rightOpen: true, drawerWidth: 377, leftWidth: 425,
    });
    expect(project(1440, { layoutOverrides }).drawerWidth).toBe(264);
    expect(state.updateLayoutOverride).not.toHaveBeenCalled();
  });

  it('fits both handles and the center before restoring the full logical width on growth', () => {
    const layoutOverrides = { sidebarWidthPx: 460, showIconRail: true };
    const narrow = project(1080, { layoutOverrides });
    expect(narrow.expanded && narrow.rightOpen).toBe(true);
    expect(narrow.leftWidth).toBe(1080 - 360 - 320 - 14);
    expect(narrow.drawerWidth).toBe(narrow.leftWidth - 48);
    expect(project(1600, { layoutOverrides }).drawerWidth).toBe(460);
    expect(state.updateLayoutOverride).not.toHaveBeenCalled();
  });

  it('does not let a wide preference evict the open preview from a compact split', () => {
    project(960, { layoutOverrides: { sidebarWidthPx: 460 } });
    act(() => chat.toggleSidebar());
    expect(chat).toMatchObject({ expanded: true, rightOpen: true, drawerWidth: 266 });
  });

  it('keeps setup, stacked, fresh, minimal and wide-view visibility rules intact', () => {
    expect(project(1440, { dccSetupTargetId: 'qa' }, 460).drawerWidth).toBe(264);
    expect(project(380, {}, 460)).toMatchObject({ stacked: true, expanded: false, leftWidth: 0 });
    expect(project(1440, { threads: [], activeThreadId: null }, 460)).toMatchObject({ fresh: true, expanded: false });
    expect(project(1440, { sidebarCollapsed: true, layoutOverrides: { chatLayout: 'minimal' } }, 460))
      .toMatchObject({ minimal: true, expanded: false, leftWidth: 0 });
    expect(project(1440, {}, 460, true)).toMatchObject({ expanded: false, rightOpen: true });
    expect(state.updateLayoutOverride).not.toHaveBeenCalled();
  });
});
