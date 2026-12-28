import { useLayoutEffect, useState } from 'react';
import {
  chatChrome, resolveEffectiveLayoutConfig, resolvePersonalSessionId, type WorkspaceLayoutOverrides,
} from '../../config/workspaceModes';
import { isProactiveTurn } from '../../lib/autonomy';
import type { WorkbenchState } from '../../stores/useWorkbenchStore';
import type { WorkbenchPanels } from './workbenchPanels';
import { centerMinimum, clampSize, HANDLE_SIZE, PREVIEW_MIN, sidebarMaximum, SIDEBAR_MIN } from './panelSizing';

type ChatRoute = Pick<WorkbenchState, 'threads' | 'leadAgentId' | 'activeThreadId' | 'newChatThreadId' |
  'pendingApprovalsBySession' | 'personalHasMore'>;

/** An unloaded history row is not a new chat. A newly allocated server ID still can be. */
export function isNewChat(state: ChatRoute): boolean {
  const personal = resolvePersonalSessionId(state.threads, state.leadAgentId);
  const thread = state.threads.find(t => t.id === state.activeThreadId) ??
    state.threads.find(t => t.id === personal);
  if (!thread) return !state.activeThreadId;
  if (thread.running || state.pendingApprovalsBySession[thread.cuemeshSessionId]?.length ||
    thread.turns.some(turn => !isProactiveTurn(turn))) return false;
  return !!thread.isDraft || thread.id === state.newChatThreadId ||
    (thread.id === personal && !state.personalHasMore && thread.historyLoaded !== false);
}

interface LayoutOptions {
  state: WorkbenchState;
  width: number;
  sidebarWidth?: number;
  active: boolean;
  widePreview: boolean;
  leaveWidePreview: () => void;
}

export function chatDimensions(width: number, sidebarWidth: number, separateRail: boolean, inset = 0, setupWidth = 0) {
  const stacked = width < 720;
  const compact = width < 1080;
  const sidebar = clampSize(sidebarWidth, SIDEBAR_MIN, 320);
  const splitSidebar = Math.max(SIDEBAR_MIN, sidebar - 28);
  // Only the minimum tracks decide visibility. A drag must never dismiss the other pane.
  const left = setupWidth || SIDEBAR_MIN + HANDLE_SIZE + (separateRail ? 48 : 0);
  const exclusive = stacked || width < left + inset + centerMinimum(width) + PREVIEW_MIN + HANDLE_SIZE;
  return { stacked, compact, exclusive, sidebar, splitSidebar };
}

export function panelOverrides(minimal: boolean, patch: Partial<WorkbenchPanels>) {
  const changes: WorkspaceLayoutOverrides = {};
  if (patch.sidebarCollapsed !== undefined) {
    if (minimal) changes.minimalSidebarOpen = !patch.sidebarCollapsed;
    else changes.defaultSidebarOpen = !patch.sidebarCollapsed;
  }
  if (patch.rightPaneCollapsed !== undefined) {
    if (minimal) changes.minimalRightPaneOpen = !patch.rightPaneCollapsed;
    else changes.defaultRightPaneOpen = !patch.rightPaneCollapsed;
  }
  return changes;
}

/** Keep responsive constraints and the temporary history drawer out of saved conversation preferences. */
export function useChatLayout({ state, width, sidebarWidth, active, widePreview, leaveWidePreview }: LayoutOptions) {
  const { workspaceMode, layoutOverrides: overrides, updateLayoutOverride, dccSetupTargetId } = state;
  const config = resolveEffectiveLayoutConfig(workspaceMode, overrides);
  const { minimal, headerOpen } = chatChrome(config, overrides);
  const fresh = active && isNewChat(state);
  const separateRail = config.showIconRail && !minimal && !fresh;
  const setupWidth = 264;
  const centerInset = workspaceMode === 'studio' && !minimal && !fresh ? 8 : 0;
  const { stacked, compact, exclusive, sidebar, splitSidebar } = chatDimensions(
    width, config.sidebarWidthPx, separateRail, centerInset, dccSetupTargetId ? setupWidth : 0,
  );
  const [historyOpen, setHistoryOpen] = useState(false);
  // Folding an open drawer leaves a way back. Hiding it in Customize stays chat-only.
  const [folded, setFolded] = useState(false);
  useLayoutEffect(() => setFolded(false), [active, minimal, workspaceMode, dccSetupTargetId]);
  const temporary = fresh || compact;
  useLayoutEffect(() => {
    setHistoryOpen(false);
  }, [active, fresh, compact, minimal, workspaceMode, state.activeThreadId, dccSetupTargetId]);
  // Explicit tab opens must always win over a temporary drawer on a small window.
  useLayoutEffect(() => {
    if (exclusive && !state.rightPaneCollapsed) setHistoryOpen(false);
  }, [exclusive, state.activeRightTabId, state.rightPaneCollapsed, state.diffTabRequested]);

  const initialTools = !state.diffTabRequested && state.activeRightTabId === 'tab-diff' && state.rightTabs.every(
    tab => tab.kind === 'diff' || tab.kind === 'newtab',
  );
  const idleRight = !minimal && overrides.defaultRightPaneOpen === undefined &&
    (fresh || width < 1024) && initialTools;
  const rightRequested = !state.rightPaneCollapsed && !!state.rightTabs.length && !idleRight;
  const expanded = dccSetupTargetId ? !state.sidebarCollapsed :
    !(widePreview && rightRequested) && (temporary ? historyOpen : !state.sidebarCollapsed);
  const rightOpen = rightRequested && (!exclusive || !expanded);
  const restore = !dccSetupTargetId && !expanded &&
    (folded || (!fresh && (!minimal || overrides.minimalSidebarOpen === true)));
  const restoreInTitlebar = stacked && restore;
  const rail = !stacked && !dccSetupTargetId && ((!fresh && !minimal) || restore);
  const activityRail = rail && (separateRail || (!expanded &&
    (workspaceMode === 'studio' || (workspaceMode === 'muse' && config.showIconRail))));
  const compactRail = rail && !expanded && !activityRail;
  const preferred = sidebarWidth ?? overrides.sidebarWidthPx;
  const drawerWidth = stacked ? width : dccSetupTargetId ? setupWidth : clampSize(
    Number.isFinite(preferred) ? preferred : rightOpen ? splitSidebar : sidebar,
    SIDEBAR_MIN, sidebarMaximum(width, centerInset + (activityRail ? 48 : 0), rightOpen),
  );
  const leftWidth = (activityRail ? 48 : 0) + (expanded ? drawerWidth :
    compactRail ? workspaceMode === 'grok-bots' ? 56 : 52 : 0);

  function setPanels(patch: Partial<WorkbenchPanels>, customize = false) {
    const changes = { ...patch };
    if (changes.sidebarCollapsed !== undefined) {
      if (customize) setFolded(false);
      if (!changes.sidebarCollapsed) leaveWidePreview();
      if (temporary) {
        setHistoryOpen(!changes.sidebarCollapsed);
        if (!customize && !dccSetupTargetId) delete changes.sidebarCollapsed;
      }
    }
    if (changes.rightPaneCollapsed !== undefined) {
      if (changes.rightPaneCollapsed) leaveWidePreview();
      else if (exclusive) setHistoryOpen(false);
    }
    if (changes.sidebarCollapsed !== undefined || changes.rightPaneCollapsed !== undefined) {
      updateLayoutOverride(panelOverrides(minimal, changes));
    }
  }

  function selectLayout(layout: 'standard' | 'minimal') {
    leaveWidePreview();
    setFolded(false);
    setHistoryOpen(false);
    updateLayoutOverride({ chatLayout: layout });
  }

  function resetLayout() {
    leaveWidePreview();
    setFolded(false);
    setHistoryOpen(false);
    const visibility = minimal
      ? { minimalSidebarOpen: undefined, minimalRightPaneOpen: undefined, minimalHeaderOpen: undefined }
      : { defaultSidebarOpen: undefined, defaultRightPaneOpen: undefined, showChatHeader: undefined };
    updateLayoutOverride({
      ...visibility, sidebarWidthPx: undefined, previewWidthPx: undefined, widePreviewWidthPx: undefined,
      stackedSidebarHeightPx: undefined, stackedPreviewHeightPx: undefined, composerHeightPx: undefined,
    });
  }

  return {
    fresh, minimal, headerOpen, stacked, expanded, rightOpen, activityRail, compactRail, restoreInTitlebar,
    leftWidth, drawerWidth, centerInset, setPanels, selectLayout, resetLayout,
    toggleSidebar: () => {
      setFolded(expanded);
      setPanels({ sidebarCollapsed: expanded });
    },
    toggleRightPane: () => setPanels({ rightPaneCollapsed: rightOpen }),
    toggleHeader: () => updateLayoutOverride(minimal
      ? { minimalHeaderOpen: !headerOpen } : { showChatHeader: !headerOpen }),
  };
}

export type ChatLayout = ReturnType<typeof useChatLayout>;
