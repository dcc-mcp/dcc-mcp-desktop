import { isVoxySkin } from '../../types/workbench';
import { currentLinkedDcc, linkedDcc, readLinkedInstances } from '../../platform/linkedDcc';
import { connectLinkedInput, workbenchParentOrigins } from '../../platform/linkedInput.js';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { version as desktopVersion } from '../../../package.json';
import { attachPersonalSidebar, isSidebarAvailable, sidebarPanel } from '../../api/manageSidebar';
import { dispatchScopedAction, scopedSession, type ScopedResult } from './assistant/scopedActions';
import { boundConversation, conversationSnapshot } from './assistant/conversationActions';
import { inspectContent, verifyAppearance, verifyPanels, verifyReport } from './verifySurface';
import { registerAppContractReader } from '../../lib/appContract';
import { installEmbeddedBrowserAgentGlobal } from '../../lib/embeddedBrowserAgent';

installEmbeddedBrowserAgentGlobal();
import { useLiveCallStore } from '../../stores/useLiveCallStore';
import { isLiveCallActive } from '@dcc-mcp/live-call/types';
import { useBuddyStore } from '../../stores/useBuddyStore';
import { configureBuddyBridgeEndpoint } from '../../lib/buddyDispatchBridge';
import { cuemeshClient } from '../../api/cuemeshClient';
import { useTrayPublisher } from './useTrayPublisher';
import {
  QUICK_PANEL_SNAPSHOT_VERSION,
  type QuickPanelSnapshotV1,
} from '../tray/quickPanelContract';
import { DockLeftIcon, SnapshotCameraIcon } from '@auroraview/icons/ui';
import { ChatGlyph, LayersGlyph } from '../../components/ui/choiceIcons';
import {
  BookOpen,
  CalendarClock,
  FolderKanban,
  PanelRightOpen,
  Smartphone,
  X,
} from 'lucide-react';
import { subscribeArtifactWorkspaceEvents } from '../../api/artifactsClient';
import {
  pushClientSurfaceActionResult,
  pushClientSurfaceState,
  subscribeClientActionCompletions,
  subscribeClientSurfaceActions,
  type ClientActionCompletionEvent,
  type ClientSurfaceSnapshotPayload,
  type ClientSurfaceActionResultPayload,
  type SurfaceActionSource,
} from '../../api/surfaceBridgeClient';
import {
  isRailView,
  INTERFACE_ACTION_CATALOG_VERSION,
  resolveInterfaceActionCatalog,
} from '../../lib/interfaceActionCatalog';
import { isThemePreference } from '../../stores/useWorkbenchStore';
import {
  emitBuddyEvent,
  isTauriRuntime,
  subscribeBuddyEvents,
  subscribeCloseRequestedEvents,
  subscribeMainRouteEvents,
} from '../../api/workbenchCommands';
import { DccBrandLogo } from '../../components/DccBrandLogo';
import {
  closeDesktopExitModal,
  DesktopExitPromptModal,
  requestDesktopWindowClose,
  useDesktopExitModalOpen,
} from '../../components/shell/DesktopExitPrompt';
import { AppLifecycleOverlay } from '../../components/shell/AppLifecycleOverlay';
import { DesktopTeachingCoachHost } from '../../components/teaching/DesktopTeachingCoachHost';
import {
  MobileBottomNav,
  type MobilePrimaryTab,
} from '../../components/mobile/MobileBottomNav';
import { MobileConversationBar } from '../../components/mobile/MobileConversationBar';
import { UpdateReleaseModal } from '../../components/updater/UpdateReleaseModal';
import { AnchoredMicroTourPopover } from '../../components/guidance/AnchoredMicroTourPopover';
import { WorkbenchAvatar, selectWorkbenchAppearance, useWorkbenchAppearance } from '../../components/WorkbenchAvatar';
import {
  normalizeWorkspaceModeId,
  resolveEffectiveLayoutConfig,
} from '../../config/workspaceModes';
import { detectPlatformCapabilities, isTauriShell } from '../../platform/platformAdapter';
import { subscribeEcosystemUpdates } from '../../api/ecosystemClient';
import { publishConversationPreferences } from './publishConversationPreferences';
import { isStartFreshShortcut } from '../../lib/threadLifecycle';
import {
  consumePostUpdateHandoff,
  startDesktopAutoUpdateDaemon,
  useDesktopUpdaterStore,
} from '../../services/desktopUpdater';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { useProactiveAgentStore } from '../../stores/useProactiveAgentStore';
import { resolveHotUpdateTier } from '../../api/ecosystemClient';
import { resolveFriendlyDccName, type UpdatableEcosystemItem } from '../../lib/proactiveNudges';
import { resolveWorkbenchHost, useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { AssistantAvatar } from '../../components/AssistantAvatar';
import { useTranslation } from 'react-i18next';
import { ClientActionCompletionTracker } from '../../lib/clientActionCompletionTracker';
import type { RailViewId } from '../../types/workbench';
import PetApp from '../pet/PetApp';
import { CenterChatPane } from './CenterChatPane';
import { ChatNavigation } from './ChatNavigation';
import { useChatLayout } from './useChatLayout';
import { PanelResizeHandle } from './PanelResizeHandle';
import { StackedPreview } from './StackedPreview';
import { centerMinimum, drawerSize, HANDLE_SIZE, previewMinimum, previewSize, sidebarMaximum, SIDEBAR_MIN } from './panelSizing';
import { usePanelContainer, usePanelWidths } from './usePanelWidths';
import { readWorkbenchPanels, setWorkbenchPanels, useWorkbenchPanels } from './workbenchPanels';
import { ExternalSessionLiveView } from './ExternalSessionLiveView';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { FeedView } from './FeedView';
import { InstanceSidebar } from './InstanceSidebar';
import { MuseGoalsDrawer } from './MuseGoalsDrawer';

function unknownClientActionCompletion(
  actionId: string,
  reason: string,
  action = 'unknown',
  clientId?: string,
): ClientActionCompletionEvent {
  return {
    seq: 0,
    eventType: 'client.action.completed',
    actionId,
    action,
    status: 'unknown',
    clientId: clientId ?? null,
    operationId: null,
    result: { status: 'unknown' },
    error: reason,
    createdAt: new Date().toISOString(),
  };
}
const PersonalAgentProfileModal = lazy(() =>
  import('./PersonalAgentProfileModal').then((m) => ({ default: m.PersonalAgentProfileModal })),
);
const ExternalImportModal = lazy(() =>
  import('./ExternalImportModal').then((m) => ({ default: m.ExternalImportModal })),
);
const OnboardingWizardModal = lazy(() =>
  import('../../components/guidance/OnboardingWizardModal').then((m) => ({
    default: m.OnboardingWizardModal,
  })),
);
const WhatsNewShowcaseModal = lazy(() =>
  import('../../components/guidance/WhatsNewShowcaseModal').then((m) => ({
    default: m.WhatsNewShowcaseModal,
  })),
);
import { PersonalMemoryView } from './PersonalMemoryView';
import { cuaNavigation, useCuaNavigation } from './settings/cuaNavigation';
import { RailSecondaryView } from './RailSecondaryViews';
import { RightMultiTabPane } from './RightMultiTabPane';
import { privateDisplay } from '../../api/privateDisplay';
import { WorkTrackersAndInboxView } from './WorkTrackersAndInboxView';
import { AgentBotBindingDrawer, CreateSpecialistAgentModal } from './SpecialistAgentModals';
import { ActivityRail, CustomTitlebar } from './TitlebarAndRail';
const WorkspaceFilePickerModal = lazy(() =>
  import('./WorkspaceFilePickerModal').then(m => ({ default: m.WorkspaceFilePickerModal })),
);
import { WorkspaceModeSidebar } from './WorkspaceModeSidebar';
import { GlobalLiveCallHost } from './GlobalLiveCallHost';
import { useDockTheme } from '../../platform/dockTheme';
import '../../vendor/conversation/host.css';

let companionRevision = 0;

function publishCompanion(reset = false) {
  const appearance = selectWorkbenchAppearance(useWorkbenchStore.getState(), undefined, !reset);
  companionRevision = Math.max(Date.now(), companionRevision + 1);
  void emitBuddyEvent({ type: 'assistant_changed', appearance, revision: companionRevision }).catch(() => undefined);
}

function subscribeToViewport(notify: () => void) {
  window.addEventListener('resize', notify);
  return () => window.removeEventListener('resize', notify);
}

function viewportSnapshot() {
  return typeof window === 'undefined' ? 1440 : window.innerWidth;
}

export default function MainWorkbench() {
  const { t } = useTranslation();
  const workbench = useWorkbenchStore();
  const {
    chatFont,
    theme,
    themePreference,
    reasoningDisplayMode,
    locale,
    railView,
    workspaceMode,
    layoutOverrides,
    runtimeConfig,
    agentProfileOpen,
    goalsPanelOpen,
    importModalOpen,
    specialistModalOpen,
    botDrawerAgentId,
    filePickerOpen,
    overlayOcclusionCount,
    sidebarCollapsed,
    rightPaneCollapsed,
    dccSetupTargetId,
    petWindowOpen,
    toastMessage,
    lightboxImageUrl,
    bootstrapEcosystem,
    setSkin,
    setRailView,
    toggleSidebar,
    toggleRightPane,
    setAgentProfileOpen,
    setFilePickerOpen,
    setLightboxImageUrl,
    openBrowserTab,
    openArtifactTab,
    captureBrowserImageToChat,
    cuemeshOnline,
    cuemeshAgents,
    leadAgentId,
    activeAgentId,
    threads,
    activeThreadId,
    feedItems,
    instances,
    rightTabs,
    activeRightTabId,
  } = workbench;
  useCuaNavigation(railView, setRailView);
  useEffect(() => {
    if (railView === 'home') cuaNavigation.commitWorkbenchReady();
  }, [railView]);
  const activeExternalSession = useExternalSessionsStore((s) => s.activeSession);
  const closeExternalSession = useExternalSessionsStore((s) => s.closeExternalSession);

  useEffect(() => {
    if (railView !== 'home' && railView !== 'settings' && activeExternalSession) {
      closeExternalSession();
    }
  }, [railView, activeExternalSession, closeExternalSession]);

  useEffect(() => {
    if (isTauriShell()) {
      void publishConversationPreferences({chatFont, theme, reasoningDisplayMode, locale});
    }
  }, [chatFont, theme, reasoningDisplayMode, locale]);

  const leadAppearance = useWorkbenchAppearance();
  const activeAppearance = useWorkbenchAppearance(activeAgentId || leadAgentId);
  useEffect(() => { publishCompanion(); }, [leadAppearance]);
  useEffect(() => {
    configureBuddyBridgeEndpoint(cuemeshClient.getStudioBridgeUrl() || null);
    const stopBuddy = useBuddyStore.getState().connectBuddy();
    const reset = () => publishCompanion(true);
    window.addEventListener('pagehide', reset);
    return () => {
      stopBuddy();
      window.removeEventListener('pagehide', reset);
      reset();
    };
  }, []);

  const quickPanelRevisionRef = useRef(Date.now());
  const quickPanelSnapshot = useMemo<QuickPanelSnapshotV1>(() => {
    const rev = quickPanelRevisionRef.current++;
    const mainAgentId = activeAgentId || leadAgentId || cuemeshAgents[0]?.id || '';
    const agentObj = cuemeshAgents.find((a) => a.id === mainAgentId);
    const agentThreads = threads.filter((t) => t.agentId === mainAgentId);
    const active = agentThreads.find((t) => t.id === activeThreadId);
    const recent = active ? [active, ...agentThreads.filter((t) => t !== active).slice(0, 5)] : agentThreads.slice(0, 6);
    const runningAny = agentThreads.some((t) => t.running);
    return {
      schema_version: QUICK_PANEL_SNAPSHOT_VERSION,
      revision: rev,
      published_at: new Date().toISOString(),
      context: {
        context_id: 'cuemesh-local',
        display_name: 'CueMesh Local',
        state: cuemeshOnline ? 'connected' : 'reconnecting',
      },
      main_agent: mainAgentId
        ? {
            id: mainAgentId,
            name: agentObj?.name || mainAgentId,
            avatar: activeAppearance.avatar?.trim() || undefined,
            skin: activeAppearance.skin,
            activity: activeAppearance.state,
            state: activeAppearance.state === 'waiting' ? 'waiting' : activeAppearance.state === 'failed' ? 'error'
              : runningAny ? 'running' : 'idle',
            active_session_id: active?.id ?? recent[0]?.id,
          }
        : null,
      recent_sessions: recent.map((t) => ({
        id: t.id,
        agent_id: t.agentId,
        title: t.title || t.id,
        updated_at: t.updatedAt || '1970-01-01T00:00:00.000Z',
        state: t.running ? 'running' : 'idle',
        subagent_count: 0,
      })),
    };
  }, [cuemeshOnline, cuemeshAgents, leadAgentId, activeAgentId, threads, activeThreadId, activeAppearance]);

  const trayFeedHeadlines = useMemo(
    () =>
      feedItems.slice(0, 6).map((item) => ({
        id: item.id,
        title: item.title,
        source: item.metrics?.source || item.sourceKind || 'Feed',
        topic: item.topicTag,
        url: item.linkUrl,
      })),
    [feedItems],
  );

  useTrayPublisher(isTauriRuntime(), quickPanelSnapshot, trayFeedHeadlines);

  const [rightExpandedWide, setRightExpandedWide] = useState(false);
  const panelWidths = usePanelWidths(workbench, rightExpandedWide);
  const [mobileTab, setMobileTab] = useState<MobilePrimaryTab>('chat');
  const [mobileThreads, setMobileThreads] = useState(false);
  const showMobilePreview = useCallback(() => {
    setMobileThreads(false);
    setAgentProfileOpen(false);
    setMobileTab('artifacts');
  }, [setAgentProfileOpen]);
  const returnToChat = useCallback(() => {
    setAgentProfileOpen(false);
    setMobileTab('chat');
    setRailView('home');
  }, [setAgentProfileOpen, setRailView]);

  // A navigation render can precede the resize event during a dock transition.
  const viewportWidth = useSyncExternalStore(subscribeToViewport, viewportSnapshot, viewportSnapshot);

  const platformCaps = useMemo(
    () => detectPlatformCapabilities(viewportWidth),
    [viewportWidth],
  );
  const isMobileHttpLayout = platformCaps.isMobileWeb;
  const mobileConversation = isMobileHttpLayout && mobileTab === 'chat' && railView !== 'memory' && railView !== 'automations';
  const host = useMemo(resolveWorkbenchHost, []);
  const linkedPanel = useMemo(() => linkedDcc(), []);
  const desktopChat = (!host.isEmbeddedDcc || !!linkedPanel) && !isMobileHttpLayout && railView === 'home' && !activeExternalSession;
  useEffect(() => {
    if (!linkedPanel || !host.isEmbeddedDcc || window.parent === window) return;
    let current = true;
    let retryDelay = 120;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let releaseInput: (() => void) | undefined;
    const confirm = async () => {
      const instances = await readLinkedInstances(linkedPanel);
      if (!current || !currentLinkedDcc(linkedPanel, linkedPanel.origin)) return;
      if (instances.length !== 1) {
        timer = setTimeout(confirm, retryDelay);
        retryDelay = Math.min(2000, retryDelay * 2);
        return;
      }
      // Readiness is not authority. Revalidate the full identity on every send.
      const message = {type:'dcc-buddy:workbench-ready', instanceId:linkedPanel.id, hostPid:linkedPanel.pid};
      for (const origin of workbenchParentOrigins) {
        window.parent.postMessage(message, origin);
      }
      releaseInput = connectLinkedInput(linkedPanel);
    };
    void confirm();
    return () => { current=false; clearTimeout(timer); releaseInput?.(); };
  }, [linkedPanel, host.isEmbeddedDcc]);
  const panelRow = usePanelContainer(viewportWidth);
  const panelWidth = panelRow.width;
  const chat = useChatLayout({
    state: workbench, width: panelWidth, sidebarWidth: panelWidths.sidebar.width,
    active: desktopChat, widePreview: rightExpandedWide,
    leaveWidePreview: () => setRightExpandedWide(false),
  });
  const supportsRightSplit = railView === 'home' || railView === 'feed' || railView === 'memory';
  const supportsSidebar = !host.isEmbeddedDcc && !['files', 'work', 'plugins', 'settings'].includes(railView);
  const showRightSplit = desktopChat ? chat.rightOpen :
    !host.isEmbeddedDcc && supportsRightSplit && !rightPaneCollapsed && rightTabs.length > 0;
  const surfaceSidebarCollapsed = isMobileHttpLayout ? !(mobileConversation && mobileThreads)
    : desktopChat ? !chat.expanded : !supportsSidebar || sidebarCollapsed;
  const surfaceRightCollapsed = isMobileHttpLayout ? mobileTab !== 'artifacts' || !rightTabs.length : !showRightSplit;

  useWorkbenchPanels({
    sidebarCollapsed: surfaceSidebarCollapsed, rightPaneCollapsed: surfaceRightCollapsed,
  }, patch => {
    if (isMobileHttpLayout) {
      if (patch.rightPaneCollapsed === false) showMobilePreview();
      else if (patch.rightPaneCollapsed || patch.sidebarCollapsed === false) returnToChat();
      if (patch.sidebarCollapsed !== undefined) setMobileThreads(!patch.sidebarCollapsed);
    } else if (desktopChat) {
      chat.setPanels(patch);
    } else {
      const left = supportsSidebar && patch.sidebarCollapsed !== undefined && patch.sidebarCollapsed !== sidebarCollapsed;
      const right = supportsRightSplit && patch.rightPaneCollapsed !== undefined && patch.rightPaneCollapsed !== rightPaneCollapsed;
      if (host.isEmbeddedDcc || (!left && !right)) return false;
      if (left) toggleSidebar();
      if (right) toggleRightPane();
    }
  });

  const [clientId] = useState(() => 'dcc-buddy-' +
    Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join(''));
  const desktopSurface = !isMobileHttpLayout && !host.isEmbeddedDcc;
  useEffect(() => desktopSurface ? attachPersonalSidebar() : undefined, [desktopSurface]);
  const sidebarAvailable = useSyncExternalStore(sidebarPanel.subscribe, isSidebarAvailable, () => false);
  const session = desktopSurface ? scopedSession(workbench) : null;
  const conversationSession = desktopSurface && !!boundConversation(workbench);
  const activeSessionId = session || threads.find(thread => thread.id === activeThreadId)?.cuemeshSessionId || activeThreadId || null;
  const supportsRightPaneInView = supportsRightSplit && !host.isEmbeddedDcc;
  const liveCallActive = useLiveCallStore((s) => isLiveCallActive(s.phase));
  const [boundSurface, setBoundSurface] = useState<SurfaceActionSource | null>(null);
  const surfaceBinding = useRef<SurfaceActionSource | null>(null);
  const targetedDispatch = Boolean(desktopSurface && boundSurface?.isCurrent());

  const resolvedActionCatalog = useMemo(
    () =>
      resolveInterfaceActionCatalog({
        cuemeshOnline,
        isMobile: isMobileHttpLayout,
        supportsRightPane: supportsRightPaneInView,
        activeCall: liveCallActive,
        scopedSession: Boolean(session),
        conversationSession,
        sidebarAvailable,
        targetedDispatch,
      }),
    [cuemeshOnline, isMobileHttpLayout, supportsRightPaneInView, liveCallActive, session, conversationSession,
      sidebarAvailable, targetedDispatch],
  );
  const callableActionIds = useMemo(() => resolvedActionCatalog
    .filter(entry => entry.callable && entry.currentlyAvailable).map(entry => entry.id), [resolvedActionCatalog]);

  const surfaceSnapshotPayload = useMemo<ClientSurfaceSnapshotPayload>(
    () => ({
      clientId,
      appName: 'DCC Buddy',
      appVersion: desktopVersion,
      workspaceMode,
      activeView: railView,
      activeSessionId,
      activeAgentId: activeAgentId || leadAgentId || null,
      sidebarCollapsed: surfaceSidebarCollapsed,
      rightPaneCollapsed: surfaceRightCollapsed,
      themePreference,
      effectiveTheme: theme,
      // This snapshot outlives a turn. Local tab IDs can encode a full resource path.
      openTabs: rightTabs.slice(0, 20).map(({ kind }, index) => ({
        id: 'slot-' + (index + 1),
        kind,
        title: kind,
      })),
      onlineDccs: instances.slice(0, 24).map((inst) => {
        const parsedPort = Number.parseInt(String(inst.port ?? ''), 10);
        return {
          id: inst.id,
          dccApp: inst.dccApp,
          name: inst.name,
          scene: inst.scene,
          port: Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : undefined,
        };
      }),
      hotspots: feedItems.slice(0, 40).map((item) => ({
        id: item.id,
        title: item.title,
        summary: [item.summaryBeforeLink, item.linkText, item.summaryAfterLink]
          .filter(Boolean)
          .join(' ')
          .trim(),
        topicTag: item.topicTag,
        source: item.metrics?.source || item.sourceKind || 'Feed',
        linkUrl: item.linkUrl,
        publishedAt: item.publishedAt,
        liked: Boolean(item.liked),
      })),
      supportedActions: callableActionIds,
      actionCatalogVersion: INTERFACE_ACTION_CATALOG_VERSION,
      actionCatalog: resolvedActionCatalog,
    }),
    [
      workspaceMode,
      railView,
      clientId,
      activeSessionId,
      activeAgentId,
      leadAgentId,
      surfaceSidebarCollapsed,
      surfaceRightCollapsed,
      themePreference,
      theme,
      rightTabs,
      instances,
      feedItems,
      callableActionIds,
      resolvedActionCatalog,
    ],
  );

  // Serialized, coalescing publisher for Desktop Surface Bridge snapshots:
  // guarantees at most one POST in flight at a time so older snapshots can never
  // overwrite newer UI state, retries failed publications, and republishes after reconnects.
  const latestSurfaceSnapshotRef = useRef<ClientSurfaceSnapshotPayload>(surfaceSnapshotPayload);
  latestSurfaceSnapshotRef.current = surfaceSnapshotPayload;
  const surfacePublisherRef = useRef<{
    inFlight: boolean;
    dirty: boolean;
    retryMs: number;
    retryTimer: number | null;
    mounted: boolean;
  }>({
    inFlight: false,
    dirty: false,
    retryMs: 2000,
    retryTimer: null,
    mounted: true,
  });

  useEffect(() => {
    const pub = surfacePublisherRef.current;
    pub.mounted = true;
    return () => {
      pub.mounted = false;
      if (pub.retryTimer !== null) {
        window.clearTimeout(pub.retryTimer);
        pub.retryTimer = null;
      }
    };
  }, []);

  const flushSurfaceSnapshot = useCallback(() => {
    const pub = surfacePublisherRef.current;
    pub.dirty = true;
    if (pub.retryTimer !== null) {
      window.clearTimeout(pub.retryTimer);
      pub.retryTimer = null;
    }
    if (pub.inFlight) return;
    pub.inFlight = true;

    const drain = async () => {
      try {
        while (pub.mounted && pub.dirty && useWorkbenchStore.getState().cuemeshOnline) {
          pub.dirty = false;
          const payload = latestSurfaceSnapshotRef.current;
          const binding = surfaceBinding.current;
          const ok = await pushClientSurfaceState(payload, binding ?? undefined);
          if (!pub.mounted) return;
          if (binding !== surfaceBinding.current) continue;
          if (ok) {
            pub.retryMs = 2000;
          } else {
            pub.dirty = true;
            const delay = pub.retryMs;
            pub.retryMs = Math.min(pub.retryMs * 2, 16_000);
            pub.retryTimer = window.setTimeout(() => {
              pub.retryTimer = null;
              flushSurfaceSnapshot();
            }, delay);
            break;
          }
        }
      } finally {
        pub.inFlight = false;
      }
    };
    void drain();
  }, []);

  // Mirror live Desktop environment + curated hotspots snapshot to CueMesh Surface Bridge
  // so every Codex / Claude / Voice turn knows current view, open tabs, DCCs, and hotspots.
  useEffect(() => {
    if (!cuemeshOnline) return undefined;
    const timer = window.setTimeout(() => {
      flushSurfaceSnapshot();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [cuemeshOnline, surfaceSnapshotPayload, flushSurfaceSnapshot]);

  // Keep effective theme synchronized with OS color scheme changes when preference is `system`.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia('(prefers-color-scheme: light)');
    if (!media) return undefined;
    const onChange = (event: MediaQueryListEvent) => {
      useWorkbenchStore.getState().syncSystemTheme(event.matches);
    };
    media.addEventListener?.('change', onChange);
    return () => {
      media.removeEventListener?.('change', onChange);
    };
  }, []);

  // Execute agent-dispatched UI actions & schedule refresh notifications from CueMesh in real time.
  const actionEpochRef = useRef(0);
  const completionTrackerRef = useRef(new ClientActionCompletionTracker());

  useEffect(() => {
    if (!cuemeshOnline || !desktopSurface) return undefined;
    const stop = subscribeClientActionCompletions(clientId, (event) => {
      completionTrackerRef.current.resolve(event);
    }, {
      onConnected: ({ instanceReset }) => {
        if (!instanceReset) return;
        completionTrackerRef.current.resolveUnknown(
          (actionId, reason) => unknownClientActionCompletion(actionId, reason, 'unknown', clientId),
          'cue_mesh_reset',
        );
      },
    });
    return () => {
      stop();
      completionTrackerRef.current.resolveUnknown(
        (actionId, reason) => unknownClientActionCompletion(actionId, reason, 'unknown', clientId),
        'completion_stream_closed',
      );
    };
  }, [clientId, cuemeshOnline, desktopSurface]);

  useEffect(() => {
    if (!cuemeshOnline) return undefined;
    const epoch = ++actionEpochRef.current;
    let lastHandledSeq = 0;
    const ensureRightPaneVisible = (st: ReturnType<typeof useWorkbenchStore.getState>) => {
      const supportsRightPane =
        st.railView === 'home' ||
        st.railView === 'feed' ||
        st.railView === 'memory';
      if (!supportsRightPane) {
        st.setRailView('home');
      }
      if (st.rightPaneCollapsed) {
        st.toggleRightPane();
      }
      setMobileTab('artifacts');
    };
    const retries = new Set<ReturnType<typeof setTimeout>>();
    const MAX_RESULT_RETRIES = 3;
    const deliver = (
      payload: ClientSurfaceActionResultPayload,
      source: SurfaceActionSource | undefined,
      current: () => boolean,
      attempt = 0,
    ) => {
      if (!current()) return;
      void pushClientSurfaceActionResult(payload, source)
        .then((ok) => {
          if (ok || !current()) return;
          if (attempt >= MAX_RESULT_RETRIES) {
            console.warn(
              `[surface-bridge] Failed to deliver action result for "${payload.action}" (${payload.actionId}, seq=${payload.seq}) after ${MAX_RESULT_RETRIES + 1} attempts.`,
            );
            return;
          }
          const timer = setTimeout(() => {
            retries.delete(timer);
            deliver(payload, source, current, attempt + 1);
          }, 500 * 2 ** attempt);
          retries.add(timer);
        })
        .catch((err) => {
          if (!current()) return;
          if (attempt >= MAX_RESULT_RETRIES) {
            console.warn(
              `[surface-bridge] Action result delivery threw for "${payload.action}" (${payload.actionId}, seq=${payload.seq}) after ${MAX_RESULT_RETRIES + 1} attempts:`,
              err,
            );
            return;
          }
          const timer = setTimeout(() => {
            retries.delete(timer);
            deliver(payload, source, current, attempt + 1);
          }, 500 * 2 ** attempt);
          retries.add(timer);
        });
    };
    const stop = subscribeClientSurfaceActions(
      (ev, source) => {
        const current = () => epoch === actionEpochRef.current && useWorkbenchStore.getState().cuemeshOnline &&
          (!source || source.isCurrent());
        if (!current() || (ev.targetClientId != null && ev.targetClientId !== clientId) ||
            !Number.isSafeInteger(ev.seq) || ev.seq <= lastHandledSeq) return;
        lastHandledSeq = ev.seq;
        const st = useWorkbenchStore.getState();
        const revision = cuemeshClient.getConnectionRevision();
        const connected = () => current() && cuemeshClient.getConnectionRevision() === revision &&
          st.leadAgentId === useWorkbenchStore.getState().leadAgentId &&
          st.activeAgentId === useWorkbenchStore.getState().activeAgentId;
        const report = ({ ok, result, error }: ScopedResult) => {
          if (!connected()) return;
          const threadId = useWorkbenchStore.getState().activeThreadId;
          deliver({ actionId: ev.id, seq: ev.seq, action: ev.action, ok, result, error }, source,
            () => connected() && threadId === useWorkbenchStore.getState().activeThreadId);
        };
        const run = (action: Promise<ScopedResult>) => {
          void action.then(report, () => report({ ok: false, error: 'action_failed' }));
        };
        const waitForCompletion = (actionId: string, current: () => boolean) => {
          const completion = completionTrackerRef.current.wait(
            actionId,
            (id, reason) => unknownClientActionCompletion(id, reason, ev.action, clientId),
          );
          if (!current()) completion.cancel();
          return completion;
        };
        const runAccepted = (action: Promise<ScopedResult>, awaitCompletion = false) => {
          report({ ok: true, result: { status: 'accepted' } });
          const completion = awaitCompletion ? waitForCompletion(ev.id, connected) : null;
          void action.then((terminal) => {
            if (!completion) {
              report({
                ...terminal,
                result: { status: terminal.ok ? 'succeeded' : 'failed', ...terminal.result },
              });
              return;
            }
            const reportCompletion = (event: ClientActionCompletionEvent) => {
              if (event.status === 'succeeded') {
                report({ ok: true, result: { status: 'succeeded', ...(event.result ?? terminal.result) } });
              } else if (event.status === 'failed') {
                report({
                  ok: false,
                  error: event.error || terminal.error || 'action_failed',
                  result: { status: 'failed', ...(event.result ?? {}) },
                });
              } else {
                report({ ok: false, error: event.error || 'completion_unknown', result: { status: 'unknown', ...(event.result ?? {}) } });
              }
            };
            void completion.promise.then(reportCompletion);
          }, () => {
            completion?.cancel();
            report({ ok: false, error: 'action_failed', result: { status: 'failed' } });
          });
        };
        const params = ev.params ?? {};
        if (typeof params !== 'object' || Array.isArray(params)) {
          report({ ok: false, error: 'invalid_params' });
          return;
        }
        const sameSession = () => connected() && st.activeThreadId === useWorkbenchStore.getState().activeThreadId;
        if (ev.targetClientId && (ev.agentId && ev.agentId !== (st.activeAgentId || st.leadAgentId) ||
            ev.sessionId && ev.sessionId !== st.threads.find(thread => thread.id === st.activeThreadId)?.cuemeshSessionId)) {
          report({ ok: false, error: 'denied' });
          return;
        }
        switch (ev.action) {
          case 'inspect_conversation':
          case 'set_conversation_display':
          case 'get_collaboration_state':
          case 'list_collaboration_items':
          case 'open_collaboration_item':
          case 'query_library':
          case 'open_library_item':
          case 'compose_home_art':
          case 'manage_sidebar':
            if (host.isEmbeddedDcc || detectPlatformCapabilities(window.innerWidth).isMobileWeb) {
              report({ ok: false, error: 'desktop_only' });
            } else {
              run(dispatchScopedAction(ev, clientId, connected));
            }
            break;
          case 'inspect_diagram':
            if ((params.surface !== 'report' && params.surface !== 'chat') || host.isEmbeddedDcc ||
              detectPlatformCapabilities(window.innerWidth).isMobileWeb) {
              report({ ok: false, error: 'invalid_surface' });
            } else {
              report(inspectContent(params.surface));
            }
            break;
          case 'open_url': {
            const url = typeof params.url === 'string' ? params.url.trim() : '';
            const title = typeof params.title === 'string' ? params.title : undefined;
            if (!url) {
              report({ ok: false, error: 'missing_url' });
              break;
            }
            if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) {
              report({ ok: false, error: 'invalid_url' });
              break;
            }
            const target = new URL(url);
            if (target.username || target.password) {
              report({ ok: false, error: 'invalid_url' });
              break;
            }
            st.openBrowserTab(url, title);
            const after = useWorkbenchStore.getState();
            ensureRightPaneVisible(after);
            report({ ok: true, result: {
              tabId: after.activeRightTabId, url, rightPaneCollapsed: useWorkbenchStore.getState().rightPaneCollapsed,
            } });
            st.showToast(`已在右侧分栏打开：${title || url}`);
            break;
          }
          case 'open_file': {
            const fp = typeof params.filePath === 'string' ? params.filePath.trim() : '';
            const title = typeof params.title === 'string' ? params.title : undefined;
            if (!fp) {
              report({ ok: false, error: 'missing_file_path' });
              break;
            }
            ensureRightPaneVisible(st);
            run(st.openFileInRightPane(fp, title).then(() => {
              if (!sameSession()) return { ok: false, error: 'stale' };
              const after = useWorkbenchStore.getState();
              const tabId = after.activeRightTabId;
              const tab = after.rightTabs.find(item => item.id === tabId);
              if (!tabId || (tabId === st.activeRightTabId && after.rightTabs === st.rightTabs) ||
                  (tab && 'mediaError' in tab && tab.mediaError)) {
                return { ok: false, error: 'file_not_opened' };
              }
              return { ok: true, result: { tabId, filePath: fp, rightPaneCollapsed: after.rightPaneCollapsed } };
            }));
            break;
          }
          case 'open_report': {
            const title = typeof params.title === 'string' ? params.title : 'Agent 报告';
            const md = typeof params.markdown === 'string' ? params.markdown : '';
            if (md) {
              st.openReportTab(title, md);
              const opened = useWorkbenchStore.getState();
              ensureRightPaneVisible(opened);
              const diagram = /^\s*(?:\x60{3,}|~{3,})\s*mermaid\b/im.test(md);
              const receipt = {
                tabId: opened.activeRightTabId, title, rightPaneCollapsed: useWorkbenchStore.getState().rightPaneCollapsed,
              };
              if (diagram) {
                run(verifyReport(receipt.tabId, true, sameSession).then(verification => ({
                  ...verification,
                  result: { ...receipt, ...verification.result, diagramRenderingVerified: verification.ok },
                })));
              } else {
                report({ ok: true, result: { ...receipt, diagramRenderingVerified: false } });
              }
            } else {
              report({ ok: false, error: 'missing_markdown' });
            }
            break;
          }
          case 'open_artifact': {
            const artifactId = typeof params.artifactId === 'string' ? params.artifactId : undefined;
            const title = typeof params.title === 'string' ? params.title : undefined;
            st.openArtifactTab({ artifactId, title });
            ensureRightPaneVisible(useWorkbenchStore.getState());
            const after = useWorkbenchStore.getState();
            report({ ok: true, result: {
              tabId: after.activeRightTabId, artifactId: artifactId ?? null, rightPaneCollapsed: after.rightPaneCollapsed,
            } });
            break;
          }
          case 'open_session_tab': {
            const sessionId =
              typeof params.session_id === 'string'
                ? params.session_id
                : typeof params.sessionId === 'string'
                  ? params.sessionId
                  : ev.sessionId || '';
            const parentSessionId =
              typeof params.parent_session_id === 'string'
                ? params.parent_session_id
                : typeof params.parentSessionId === 'string'
                  ? params.parentSessionId
                  : undefined;
            const agentId =
              typeof params.agent_id === 'string'
                ? params.agent_id
                : typeof params.agentId === 'string'
                  ? params.agentId
                  : ev.agentId;
            const label =
              typeof params.label === 'string'
                ? params.label
                : typeof params.title === 'string'
                  ? params.title
                  : undefined;
            const model = typeof params.model === 'string' ? params.model : undefined;
            const effort = typeof params.effort === 'string' ? params.effort : undefined;
            const role = typeof params.role === 'string' ? params.role : undefined;
            if (sessionId) {
              st.openSessionTab({
                sessionId,
                parentSessionId,
                agentId,
                label,
                role,
                model,
                effort,
              });
              ensureRightPaneVisible(useWorkbenchStore.getState());
              const after = useWorkbenchStore.getState();
              report({ ok: true, result: {
                tabId: after.activeRightTabId, sessionId, rightPaneCollapsed: after.rightPaneCollapsed,
              } });
              st.showToast(`已在右侧分屏打开子代理：${label || sessionId}`);
            } else {
              report({ ok: false, error: 'missing_session_id' });
            }
            break;
          }
          case 'navigate_view': {
            const view = params.view === 'library' ? 'files'
              : params.view === 'collaboration' || params.view === 'trackers' ? 'work' : params.view;
            if (!view) {
              report({ ok: false, error: 'missing_view' });
            } else if (view === 'inbox') {
              run(import('./assistant/desktopActions').then(({ navigateCollaborationInbox }) => {
                if (!sameSession() || !navigateCollaborationInbox()) return { ok: false, error: 'unavailable' };
                return { ok: true, result: { view: useWorkbenchStore.getState().railView, tab: 'needs_you' } };
              }));
            } else if (isRailView(view)) {
              st.setRailView(view);
              const actual = useWorkbenchStore.getState().railView;
              report({ ok: actual === view, result: { view: actual } });
            } else report({ ok: false, error: 'invalid_view' });
            break;
          }
          case 'toggle_right_pane':
          case 'toggle_sidebar':
          case 'collapse_side_panels':
            run(verifyPanels(ev.action, params, detectPlatformCapabilities(window.innerWidth).isMobileWeb));
            break;
          case 'get_appearance':
            report(verifyAppearance());
            break;
          case 'set_appearance':
            if (!isThemePreference(params.theme)) {
              report({ ok: false, error: 'invalid_theme_preference' });
            } else {
              report(verifyAppearance(st.setThemePreference(params.theme).saved));
            }
            break;
          case 'switch_workspace_mode': {
            const normalized = normalizeWorkspaceModeId(params.mode);
            if (normalized) {
              st.setWorkspaceMode(normalized, { applyDefaults: true });
              const workspaceMode = useWorkbenchStore.getState().workspaceMode;
              report({ ok: workspaceMode === normalized, result: { workspaceMode } });
            } else {
              report({ ok: false, error: 'invalid_workspace_mode' });
            }
            break;
          }
          case 'refresh_feed': {
            const query = typeof params.query === 'string' ? params.query : '';
            const request = query ? st.refreshFeedWithPrompt(query) : st.loadFeed(true);
            run(Promise.resolve(request).then(
              () => sameSession()
                ? { ok: true, result: { refreshed: true, query: query || null } }
                : { ok: false, error: 'stale' },
              () => ({ ok: false, result: { refreshed: false, query: query || null }, error: 'feed_refresh_failed' }),
            ));
            break;
          }
          case 'install_plugin': {
            const pluginId = typeof params.plugin_id === 'string'
              ? params.plugin_id.trim()
              : typeof params.pluginId === 'string'
                ? params.pluginId.trim()
                : '';
            if (!pluginId) {
              report({ ok: false, error: 'missing_plugin_id' });
              break;
            }
            runAccepted(cuemeshClient.installPlugin(pluginId, { actionId: ev.id, clientId, action: ev.action }).then((plugins) => {
              useWorkbenchStore.setState({ plugins });
              return { ok: true, result: { pluginId, installed: true, pluginCount: plugins.length } };
            }).catch(() => ({ ok: false, error: 'plugin_install_failed' })), true);
            break;
          }
          case 'uninstall_plugin': {
            const pluginId = typeof params.plugin_id === 'string'
              ? params.plugin_id.trim()
              : typeof params.pluginId === 'string'
                ? params.pluginId.trim()
                : '';
            if (!pluginId) {
              report({ ok: false, error: 'missing_plugin_id' });
              break;
            }
            runAccepted(cuemeshClient.uninstallPlugin(pluginId, { actionId: ev.id, clientId, action: ev.action }).then((plugins) => {
              useWorkbenchStore.setState({ plugins });
              return { ok: true, result: { pluginId, installed: false, pluginCount: plugins.length } };
            }).catch(() => ({ ok: false, error: 'plugin_uninstall_failed' })), true);
            break;
          }
          case 'toggle_plugin': {
            const pluginId = typeof params.plugin_id === 'string'
              ? params.plugin_id.trim()
              : typeof params.pluginId === 'string'
                ? params.pluginId.trim()
                : '';
            if (!pluginId || typeof params.enabled !== 'boolean') {
              report({ ok: false, error: 'invalid_plugin_toggle_params' });
              break;
            }
            const boundAgentIds = Array.isArray(params.bound_agent_ids)
              ? params.bound_agent_ids.filter((id): id is string => typeof id === 'string').slice(0, 32)
              : Array.isArray(params.boundAgentIds)
                ? params.boundAgentIds.filter((id): id is string => typeof id === 'string').slice(0, 32)
                : undefined;
            runAccepted(cuemeshClient.togglePlugin(pluginId, { enabled: params.enabled, boundAgentIds }, { actionId: ev.id, clientId, action: ev.action }).then((plugins) => {
              useWorkbenchStore.setState({ plugins });
              return { ok: true, result: { pluginId, enabled: params.enabled, pluginCount: plugins.length } };
            }).catch(() => ({ ok: false, error: 'plugin_toggle_failed' })), true);
            break;
          }
          case 'configure_plugin': {
            const pluginId = typeof params.plugin_id === 'string'
              ? params.plugin_id.trim()
              : typeof params.pluginId === 'string'
                ? params.pluginId.trim()
                : '';
            if (!pluginId) {
              report({ ok: false, error: 'missing_plugin_id' });
              break;
            }
            const configuration: { endpoint?: string; boundAgentIds?: string[] } = {};
            if (typeof params.endpoint === 'string' && /^https?:\/\//i.test(params.endpoint)) configuration.endpoint = params.endpoint;
            if (Array.isArray(params.bound_agent_ids)) configuration.boundAgentIds = params.bound_agent_ids.filter((id): id is string => typeof id === 'string').slice(0, 32);
            else if (Array.isArray(params.boundAgentIds)) configuration.boundAgentIds = params.boundAgentIds.filter((id): id is string => typeof id === 'string').slice(0, 32);
            runAccepted(cuemeshClient.configurePlugin(pluginId, configuration, { actionId: ev.id, clientId, action: ev.action }).then((plugins) => {
              useWorkbenchStore.setState({ plugins });
              const configured = plugins.find(plugin => plugin.id === pluginId);
              return { ok: true, result: { pluginId, configured: Boolean(configured), enabled: configured?.enabled ?? false } };
            }).catch(() => ({ ok: false, error: 'plugin_configure_failed' })), true);
            break;
          }
          case 'save_automation': {
            const name = typeof params.name === 'string' ? params.name.trim() : '';
            const prompt = typeof params.prompt === 'string' ? params.prompt.trim() : '';
            const scheduleExpr = typeof params.schedule_expr === 'string'
              ? params.schedule_expr.trim()
              : typeof params.scheduleExpr === 'string'
                ? params.scheduleExpr.trim()
                : '';
            const agentId = typeof params.agent_id === 'string'
              ? params.agent_id.trim()
              : typeof params.agentId === 'string'
                ? params.agentId.trim()
                : st.activeAgentId || st.leadAgentId;
            if (!name || !prompt || !scheduleExpr || !agentId) {
              report({ ok: false, error: 'invalid_automation_params' });
              break;
            }
            runAccepted(cuemeshClient.saveAutomation({
              id: typeof params.id === 'string' ? params.id : undefined,
              name,
              prompt,
              agentId,
              scheduleExpr,
              scheduleLabel: typeof params.schedule_label === 'string' ? params.schedule_label : undefined,
              targetDcc: typeof params.target_dcc === 'string' ? params.target_dcc : null,
              enabled: typeof params.enabled === 'boolean' ? params.enabled : true,
              correlation: { actionId: ev.id, clientId, action: ev.action },
            }).then((automations) => {
              useWorkbenchStore.setState({ automations });
              const saved = automations.find(job => job.name === name);
              return { ok: true, result: { automationId: saved?.id ?? null, name, count: automations.length } };
            }).catch(() => ({ ok: false, error: 'automation_save_failed' })), true);
            break;
          }
          case 'update_agent':
          case 'set_agent_model': {
            const agentId = typeof params.agent_id === 'string'
              ? params.agent_id.trim()
              : typeof params.agentId === 'string'
                ? params.agentId.trim()
                : '';
            const model = typeof params.model === 'string' ? params.model.trim() : '';
            const current = st.cuemeshAgents.find(agent => agent.id === agentId);
            if (!agentId || !current || (ev.action === 'set_agent_model' && !model)) {
              report({ ok: false, error: 'invalid_agent_update_params' });
              break;
            }
            const profile = {
              name: typeof params.name === 'string' ? params.name : current.name,
              avatar: typeof params.avatar === 'string' ? params.avatar : (current.avatar || ''),
              description: typeof params.description === 'string' ? params.description : current.description,
              instructions: typeof params.instructions === 'string' ? params.instructions : current.instructions,
            };
            runAccepted((async () => {
              if (ev.action === 'update_agent') {
                if (model) await cuemeshClient.updateAgentProfile(agentId, profile);
                else await cuemeshClient.updateAgentProfile(
                  agentId,
                  profile,
                  { actionId: ev.id, clientId, action: ev.action },
                );
              }
              if (model) {
                await cuemeshClient.setAgentModel(agentId, model, { actionId: ev.id, clientId, action: ev.action });
              }
              const agents = await cuemeshClient.listAgents();
              useWorkbenchStore.setState({ cuemeshAgents: agents });
              const updated = agents.find(agent => agent.id === agentId);
              return { ok: true, result: { agentId, name: updated?.name ?? profile.name, model: (updated?.model ?? model) || null } };
            })().catch(() => ({ ok: false, error: 'agent_update_failed' })), true);
            break;
          }
          case 'schedules_updated': {
            void st.refreshAutomations();
            const schedName =
              params.schedule && typeof (params.schedule as Record<string, unknown>).name === 'string'
                ? String((params.schedule as Record<string, unknown>).name)
                : '';
            if (params.op === 'created' && schedName) {
              st.showToast(`✓ Agent 已创建计划任务：${schedName}`);
            } else if (params.op === 'deleted') {
              st.showToast('Agent 已移除计划任务');
            }
            break;
          }
          case 'propose_ecosystem_update': {
            const rawItems = Array.isArray(params.components) ? params.components : [];
            const items: UpdatableEcosystemItem[] = [];
            for (const entry of rawItems) {
              if (!entry || typeof entry !== 'object') continue;
              const rec = entry as Record<string, unknown>;
              const id = typeof rec.id === 'string' ? rec.id : '';
              const latestVersion =
                typeof rec.latestVersion === 'string'
                  ? rec.latestVersion
                  : typeof rec.latest_version === 'string'
                    ? rec.latest_version
                    : '';
              if (!id || !latestVersion) continue;
              items.push({
                id,
                name: typeof rec.name === 'string' && rec.name ? rec.name : id,
                currentVersion:
                  typeof rec.currentVersion === 'string'
                    ? rec.currentVersion
                    : typeof rec.installed_version === 'string'
                      ? rec.installed_version
                      : null,
                latestVersion,
                tier: resolveHotUpdateTier(id),
              });
            }
            const summary = typeof params.summary === 'string' ? params.summary : undefined;
            if (items.length > 0) {
              useProactiveAgentStore.getState().pushAgentUpdateNotice({
                components: items,
                summary,
                pushedAt: Date.now(),
              });
              useProactiveAgentStore.getState().pulseUpdateCorner();
            }
            break;
          }
          case 'propose_dcc_setup': {
            const dccId = typeof params.dcc === 'string' ? params.dcc : '';
            if (dccId) {
              const displayName =
                typeof params.displayName === 'string'
                  ? params.displayName
                  : resolveFriendlyDccName(dccId);
              const version = typeof params.version === 'string' ? params.version : null;
              if (params.autoOpen === true) {
                void st.openDccSetupDrawer(dccId);
              } else {
                useProactiveAgentStore.getState().pushAgentDetectedDcc({
                  dccId,
                  displayName,
                  version,
                  executablePath:
                    typeof params.executablePath === 'string' ? params.executablePath : null,
                  source: 'agent_push',
                });
              }
            }
            break;
          }
          case 'open_update_corner': {
            useProactiveAgentStore.getState().pulseUpdateCorner();
            const updater = useDesktopUpdaterStore.getState();
            if (updater.phase === 'available' || updater.phase === 'ready') {
              updater.openUpdateModal();
            } else {
              useGuidanceStore.getState().requestSettingsTab('updates');
              st.setRailView('settings');
            }
            break;
          }
          default:
            if (ev.targetClientId) report({ ok: false, error: 'unsupported' });
            break;
        }
      },
      {
        clientId: desktopSurface ? clientId : undefined,
        onBinding: source => {
          if (epoch !== actionEpochRef.current) return;
          surfaceBinding.current = source;
          setBoundSurface(source);
        },
        onConnected: ({ reconnected, instanceReset }) => {
          if (instanceReset) lastHandledSeq = 0;
          if (reconnected || instanceReset) {
            flushSurfaceSnapshot();
          }
        },
      },
    );
    return () => {
      actionEpochRef.current += 1;
      surfaceBinding.current = null;
      for (const timer of retries) clearTimeout(timer);
      retries.clear();
      stop();
    };
  }, [clientId, cuemeshOnline, flushSurfaceSnapshot, host.isEmbeddedDcc, desktopSurface]);

  const effectiveLayout = useMemo(
    () => resolveEffectiveLayoutConfig(workspaceMode, layoutOverrides),
    [workspaceMode, layoutOverrides],
  );
  const exitModalOpen = useDesktopExitModalOpen();
  useEffect(() => startDesktopAutoUpdateDaemon(), []);

  // Periodic visibility-aware proactive sensor sweep (installed DCCs + ecosystem hot-updates)
  // and clean window helper for live diagnostics and interactive StageCut showcases.
  useEffect(() => {
    let disposed = false;
    const poll = () => {
      if (disposed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void useProactiveAgentStore.getState().pollProactiveSensors({
        checkRemoteUpdates: isTauriShell() && useDesktopUpdaterStore.getState().autoCheckEnabled,
      });
    };
    const unsubscribe = subscribeEcosystemUpdates((snapshot) => {
      useProactiveAgentStore.setState({ ecosystemComponents: snapshot.components, ecosystemPolicy: snapshot.policy });
    });
    const initialTimer = globalThis.setTimeout(poll, 1500);
    const resume = () => {
      if (Date.now() - (useProactiveAgentStore.getState().lastSensorPollAt ?? 0) >= 15 * 60_000) poll();
    };
    globalThis.document?.addEventListener('visibilitychange', resume);
    const intervalId = globalThis.setInterval(poll, 30 * 60 * 1000);
    const win = window as unknown as Record<string, unknown>;
    win.__DCC_PROACTIVE_AGENT__ = {
      getState: () => useProactiveAgentStore.getState(),
      setPreviewSignals: (signals: Parameters<ReturnType<typeof useProactiveAgentStore.getState>['setPreviewSignals']>[0]) =>
        useProactiveAgentStore.getState().setPreviewSignals(signals),
      pulseUpdateCorner: () => useProactiveAgentStore.getState().pulseUpdateCorner(),
    };
    return () => {
      disposed = true;
      globalThis.clearTimeout(initialTimer);
      globalThis.document?.removeEventListener('visibilitychange', resume);
      unsubscribe();
      globalThis.clearInterval(intervalId);
      delete win.__DCC_PROACTIVE_AGENT__;
    };
  }, []);

  // After an auto-update relaunch, run non-destructive reconnect sweeps so
  // Gateway and already-running DCC instances resync without resetting active chats.
  useEffect(() => {
    let cancelled = false;
    const timers: number[] = [];
    void consumePostUpdateHandoff().then((handoff) => {
      if (cancelled || !handoff) return;
      for (const delayMs of [1200, 3500, 7500]) {
        timers.push(
          window.setTimeout(() => {
            if (cancelled) return;
            const st = useWorkbenchStore.getState();
            void st.refreshLiveDccsAndFiles();
            if (!st.cuemeshOnline) {
              void st.bootstrapEcosystem();
            }
          }, delayMs),
        );
      }
    });
    return () => {
      cancelled = true;
      for (const id of timers) window.clearTimeout(id);
    };
  }, []);

  // Periodic visibility-aware DCC discovery so newly launched or closed hosts
  // (e.g. Houdini, Maya, Blender, Unreal, SpeedTree) reflect live without manual refresh,
  // while keeping 60s custom gateway registration leases alive on a slower cadence when hidden.
  useEffect(() => {
    let inFlight = false;
    let disposed = false;
    let lastRunAt = 0;
    const VISIBLE_INTERVAL_MS = 5000;
    const HIDDEN_LEASE_RENEWAL_MS = 25000;
    const POLL_DEADLINE_MS = 10000;
    const pollLiveDccs = (force = false) => {
      if (disposed || inFlight) return;
      const now = Date.now();
      const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      if (hidden && !force && now - lastRunAt < HIDDEN_LEASE_RENEWAL_MS) return;
      inFlight = true;
      lastRunAt = now;
      let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<void>((resolve) => {
        deadlineTimer = globalThis.setTimeout(resolve, POLL_DEADLINE_MS);
      });
      void Promise.race([
        useWorkbenchStore
          .getState()
          .refreshLiveDccs()
          .catch(() => undefined),
        deadline,
      ]).finally(() => {
        if (deadlineTimer !== undefined) globalThis.clearTimeout(deadlineTimer);
        inFlight = false;
      });
    };
    const intervalId = globalThis.setInterval(() => pollLiveDccs(false), VISIBLE_INTERVAL_MS);
    const onFocusOrVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        pollLiveDccs(true);
      }
    };
    window.addEventListener?.('focus', onFocusOrVisible);
    if (typeof document !== 'undefined') {
      document.addEventListener?.('visibilitychange', onFocusOrVisible);
    }
    return () => {
      disposed = true;
      globalThis.clearInterval(intervalId);
      window.removeEventListener?.('focus', onFocusOrVisible);
      if (typeof document !== 'undefined') {
        document.removeEventListener?.('visibilitychange', onFocusOrVisible);
      }
    };
  }, []);

  const dock = useDockTheme(host.hostId);

  useEffect(() => {
    void bootstrapEcosystem();

    const onGlobalKeyDown = (ev: KeyboardEvent) => {
      // An embedded host owns application shortcuts. Only close our own overlays.
      if (ev.defaultPrevented || ev.isComposing || ev.keyCode === 229 ||
          (host.isEmbeddedDcc && ev.key !== 'Escape')) return;
      if (useWorkbenchStore.getState().filePickerOpen) {
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'p') ev.preventDefault();
        return;
      }
      const mod = ev.ctrlKey || ev.metaKey;
      const keyLow = ev.key.toLowerCase();
      if (mod && keyLow === 'p') {
        ev.preventDefault();
        setFilePickerOpen(true);
        return;
      }
      if (mod && ev.key === ',') {
        ev.preventDefault();
        setRailView('settings');
        return;
      }
      if (mod && ev.shiftKey && keyLow === 'i') {
        ev.preventDefault();
        const cur = useWorkbenchStore.getState().agentProfileOpen;
        useWorkbenchStore.getState().setAgentProfileOpen(!cur);
        return;
      }
      if (isStartFreshShortcut(ev)) {
        ev.preventDefault();
        void useWorkbenchStore.getState().startFreshSession();
        return;
      }
      if (mod && !ev.shiftKey && (keyLow === 'b' || ev.key === '\\')) {
        const target = ev.target as HTMLElement | null;
        if (keyLow === 'b' && (target?.tagName === 'INPUT' || target?.isContentEditable)) return;
        ev.preventDefault();
        const panels = readWorkbenchPanels();
        const key = keyLow === 'b' ? 'sidebarCollapsed' : 'rightPaneCollapsed';
        if (panels) void setWorkbenchPanels({ [key]: !panels[key] });
        return;
      }
      if (ev.altKey && !mod && !ev.shiftKey && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
        const targetEl = ev.target as HTMLElement | null;
        const isEditable =
          targetEl?.tagName === 'INPUT' ||
          targetEl?.tagName === 'TEXTAREA' ||
          targetEl?.isContentEditable;
        if (!isEditable) {
          ev.preventDefault();
          if (ev.key === 'ArrowLeft') {
            void useWorkbenchStore.getState().navigateBack();
          } else {
            void useWorkbenchStore.getState().navigateForward();
          }
          return;
        }
      }
      if (ev.key === 'Escape') {
        closeDesktopExitModal();
        const st = useWorkbenchStore.getState();
        if (st.lightboxImageUrl) {
          st.setLightboxImageUrl(null);
        } else if (st.goalsPanelOpen) {
          st.setGoalsPanelOpen(false);
        } else if (st.agentProfileOpen) {
          st.setAgentProfileOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);

    const unlistenBuddyPromise = subscribeBuddyEvents((ev) => {
      if (ev.type === 'assistant_requested') publishCompanion();
      if (ev.type === 'skin_changed' && isVoxySkin(ev.skin)) {
        if (useWorkbenchStore.getState().skin !== ev.skin) {
          setSkin(ev.skin);
        }
      } else if (ev.type === 'script_automation_dispatch_result' && ev.dispatch) {
        // Consumer for the CueMesh dispatch outcome produced by script automations.
        // Without this, notifications/wakeups would fire into an unobserved event.
        const d = ev.dispatch;
        const label = d.action === 'agent' ? 'Personal Agent' : d.action;
        useWorkbenchStore
          .getState()
          .showToast(
            d.delivered
              ? `脚本自动化 · ${ev.taskName ?? ''} 已通过 ${label} 投递`
              : `脚本自动化 · ${label} 投递失败：${d.detail}`,
          );
      }
    });

    const unlistenRoutePromise = subscribeMainRouteEvents((route) => {
      const mapping: Record<string, RailViewId> = {
        settings: 'settings',
        feed: 'feed',
        memory: 'memory',
        agents: 'memory',
        topology: 'memory',
        assay: 'assay',
        plugins: 'plugins',
        files: 'files',
        automations: 'automations',
        home: 'home',
      };
      setRailView(mapping[route] ?? 'home');
    });

    if (typeof window !== 'undefined') {
      const initialView = new URLSearchParams(window.location.search).get('view');
      if (initialView === 'assay' || initialView === 'review') {
        setRailView('assay');
      } else if (initialView === 'settings') {
        setRailView('settings');
      }
    }

    const unlistenCloseRequestedPromise = subscribeCloseRequestedEvents(() => {
      requestDesktopWindowClose();
    });

    const unlistenArtifacts = subscribeArtifactWorkspaceEvents((evt) => {
      if (evt.kind === 'artifact_open_requested' && evt.artifact_id) {
        openArtifactTab({
          artifactId: evt.artifact_id,
          title: evt.title || 'Artifacts',
        });
        setMobileTab('artifacts');
      }
    });

    return () => {
      window.removeEventListener('keydown', onGlobalKeyDown);
      unlistenArtifacts();
      void unlistenBuddyPromise.then((fn) => fn());
      void unlistenRoutePromise.then((fn) => fn());
      void unlistenCloseRequestedPromise.then((fn) => fn());
    };
  }, [bootstrapEcosystem, setSkin, setRailView, setFilePickerOpen, openArtifactTab, host.isEmbeddedDcc, returnToChat]);

  const handleToggleRightExpandedWide = useCallback(() => {
    setRightExpandedWide(prev => !prev);
  }, []);

  useEffect(() => {
    if (!cuemeshOnline) return undefined;
    void useWorkbenchStore.getState().refreshNeedsYouCount();
    const id = globalThis.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void useWorkbenchStore.getState().refreshNeedsYouCount();
      }
    }, 15_000);
    return () => globalThis.clearInterval(id);
  }, [cuemeshOnline]);

  const showDockedAgentProfile =
    agentProfileOpen &&
    (railView === 'home' || railView === 'feed' || host.isEmbeddedDcc);

  // Non-chat workspaces retain their existing navigation and overlay policy.
  const isFullWidthCanvasView = railView === 'work' || railView === 'files';
  const showIconRail = desktopChat ? chat.activityRail :
    !host.isEmbeddedDcc && railView !== 'work' &&
    (effectiveLayout.showIconRail || isFullWidthCanvasView || (workspaceMode === 'studio' && sidebarCollapsed));
  const railWidthPx = showIconRail ? 48 : 0;
  const primarySidebarEligible = !surfaceSidebarCollapsed;

  const isCompactViewport = panelWidth < 960 || host.isEmbeddedDcc;
  const isSidebarOverlay = !desktopChat && primarySidebarEligible && panelWidth < 1080;
  const isRightContainerOverlay = !desktopChat && showRightSplit && isCompactViewport;
  const dockedSidebar = primarySidebarEligible && !isSidebarOverlay && !(desktopChat && chat.stacked);
  const resizeSidebar = dockedSidebar && !dccSetupTargetId;
  const dockedPreview = showRightSplit && !isRightContainerOverlay && !(desktopChat && chat.stacked);
  const centerInset = desktopChat ? chat.centerInset : workspaceMode === 'studio' && !host.isEmbeddedDcc ? 8 : 0;
  const compactRailFallbackPx =
    !host.isEmbeddedDcc && sidebarCollapsed && !showIconRail && !isFullWidthCanvasView && railView !== 'settings' && railView !== 'plugins'
      ? workspaceMode === 'grok-bots' ? 56 : 52
      : 0;
  const sidebarPx = desktopChat ? chat.drawerWidth : dccSetupTargetId ? 264 :
    drawerSize(panelWidth, railWidthPx + centerInset, dockedPreview,
      effectiveLayout.sidebarWidthPx, panelWidths.sidebar.width, rightExpandedWide);
  const leftPx = desktopChat ? chat.leftWidth : railWidthPx + compactRailFallbackPx + (dockedSidebar ? sidebarPx : 0);
  const occupied = leftPx + (resizeSidebar ? HANDLE_SIZE : 0) + centerInset;
  const isProfileOverlay = showDockedAgentProfile &&
    (isCompactViewport || (panelWidth < 1140 && (showRightSplit || primarySidebarEligible)) ||
      panelWidth < occupied + 344 + centerMinimum(panelWidth) +
        (dockedPreview ? previewMinimum(rightExpandedWide) + HANDLE_SIZE : 0));
  const profilePx = showDockedAgentProfile && !isProfileOverlay ? 344 : 0;
  const maxSidebarPx = sidebarMaximum(panelWidth, railWidthPx + centerInset + profilePx, dockedPreview, rightExpandedWide);
  const activeRightTab = rightTabs.find(tab => tab.id === activeRightTabId) ?? rightTabs[0];
  const preview = previewSize(panelWidth, occupied + profilePx, rightExpandedWide,
    activeRightTab?.kind === 'dcc-viewport', panelWidths.preview.width);
  const compactChatHeader = desktopChat && (chat.stacked ||
    panelWidth - occupied - profilePx - (dockedPreview ? preview.value + HANDLE_SIZE : 0) < 480);
  const wizardOpen = useGuidanceStore((s) => s.wizardOpen);
  const whatsNewOpen = useGuidanceStore((s) => s.whatsNewOpen);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void privateDisplay.showcaseEnabled().catch(() => false).then((showcase) => {
        if (showcase) {
          useWorkbenchStore.getState().openPrivateDisplayTab();
          return;
        }
        let updateModalOpen = false;
        try {
          updateModalOpen = Boolean(useDesktopUpdaterStore.getState().updateModalOpen);
        } catch {
          updateModalOpen = false;
        }
        useGuidanceStore.getState().evaluateLaunchGuidance({
          isEmbeddedDcc: host.isEmbeddedDcc,
          isMobileWeb: isMobileHttpLayout,
          isTauriDesktop: isTauriRuntime(),
          updateModalOpen,
        });
      });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [host.isEmbeddedDcc, isMobileHttpLayout]);

  useEffect(() => {
    if (!surfaceRightCollapsed && !host.isEmbeddedDcc && !isMobileHttpLayout) {
      useGuidanceStore.getState().markChecklistFlag('openedRightSplit');
    }
  }, [surfaceRightCollapsed, host.isEmbeddedDcc, isMobileHttpLayout]);

  const lastGuidanceSpaceRef = useRef(`${workspaceMode}:${railView}`);
  useEffect(() => {
    const spaceId = `${workspaceMode}:${railView}`;
    if (spaceId === lastGuidanceSpaceRef.current) return;
    lastGuidanceSpaceRef.current = spaceId;
    if (host.isEmbeddedDcc || isMobileHttpLayout) return;
    useGuidanceStore.getState().enterSpace(spaceId);
  }, [host.isEmbeddedDcc, isMobileHttpLayout, railView, workspaceMode]);

  const overlayOccluding = Boolean(
    panelWidths.dragging || (isSidebarOverlay && !isRightContainerOverlay) ||
    isProfileOverlay || exitModalOpen || goalsPanelOpen || importModalOpen || specialistModalOpen ||
    botDrawerAgentId || lightboxImageUrl || filePickerOpen || wizardOpen || whatsNewOpen ||
    overlayOcclusionCount > 0,
  );

  // Publish live deterministic state snapshot for Bombadil & CI invariant contracts (`window.__DCC_CONTRACT__`).
  const overlayOccludingRef = useRef(overlayOccluding);
  overlayOccludingRef.current = overlayOccluding;
  useEffect(() => {
    registerAppContractReader(() => {
      const st = useWorkbenchStore.getState();
      const activeTh = st.threads.find((th) => th.id === st.activeThreadId) ?? null;
      const threadIds = new Set(st.threads.map((th) => th.id));
      const allQueuedThreadsValid = st.queuedPrompts.every(
        (q) => !q.threadId || threadIds.has(q.threadId),
      );
      const turnIds = activeTh ? activeTh.turns.map((tr) => tr.id) : [];
      const activeTurnHasDuplicateIds = new Set(turnIds).size !== turnIds.length;
      const activeRight = st.rightTabs.find((tb) => tb.id === st.activeRightTabId) ?? st.rightTabs[0] ?? null;
      return {
        conversation: conversationSnapshot(st),
        workspaceMode: st.workspaceMode,
        railView: st.railView,
        theme: st.theme,
        activeThreadId: st.activeThreadId,
        activeThreadRunning: Boolean(activeTh?.running),
        boundProjectDir: activeTh?.projectDir ?? null,
        queuedPromptsCount: st.queuedPrompts.length,
        allQueuedThreadsValid,
        liveCallState: useLiveCallStore.getState().phase ?? 'idle',
        rightPaneCollapsed: readWorkbenchPanels()?.rightPaneCollapsed ?? st.rightPaneCollapsed,
        activeRightTabKind: activeRight?.kind ?? null,
        activeRightTabDcc: activeRight?.dccApp ?? null,
        autoFollowDccViewport: st.autoFollowDccViewport,
        onlineDccCount: st.instances.filter((i) => i.online).length,
        overlayOccluding: overlayOccludingRef.current,
        activeTurnHasDuplicateIds,
      };
    });
    return () => registerAppContractReader(null);
  }, [isMobileHttpLayout, surfaceRightCollapsed]);

  useEffect(() => {
    if (!mobileConversation) setMobileThreads(false);
  }, [mobileConversation]);

  if (isMobileHttpLayout) {
    return (
      <div data-dcc-mobile className="flex h-[100dvh] w-screen flex-col overflow-hidden bg-[var(--dcc-canvas)] text-[var(--dcc-text)]">
        {mobileConversation ? (
          <MobileConversationBar open={mobileThreads} setOpen={setMobileThreads} onPreview={showMobilePreview} />
        ) : (
          <header className="flex min-h-[46px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] px-3 pt-[env(safe-area-inset-top)] select-none">
            <button
              type="button"
              onClick={() => setAgentProfileOpen(!agentProfileOpen)}
              className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 text-left"
            >
              <WorkbenchAvatar size={28} agentId={activeAgentId || leadAgentId} />
              <span className="min-w-0 truncate text-[13.5px] font-semibold text-[var(--dcc-text)]">
                {runtimeConfig?.agentName || 'DCC Buddy'}
              </span>
              <span className="hidden min-[440px]:inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
                <Smartphone size={10} />
                <span>Mobile HTTP</span>
              </span>
            </button>

            <div className="flex shrink-0 items-center gap-0.5">
              {(
                [
                  ['work', '任务'],
                  ['files', '产物'],
                  ['memory', '记忆'],
                  ['automations', '定时'],
                ] as const
              ).map(([viewId, label]) => (
                <button
                  key={viewId}
                  type="button"
                  onClick={() => {
                    setMobileTab('chat');
                    setRailView(viewId);
                  }}
                  className={`shrink-0 whitespace-nowrap rounded-lg px-2 py-1 text-[11px] ${
                    mobileTab === 'chat' && railView === viewId
                      ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'text-[var(--dcc-muted)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </header>
        )}

        <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <DesktopTeachingCoachHost />
          {mobileTab === 'artifacts' ? (
            <RightMultiTabPane fillOverlay onMobileClose={returnToChat} />
          ) : mobileTab === 'workstation' ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [&>aside]:!w-full [&>aside]:!max-w-none">
              <InstanceSidebar forceGatewayDrawer onReturnToConversation={returnToChat} />
            </div>
          ) : mobileTab === 'feed' ? (
            <FeedView />
          ) : mobileTab === 'settings' ? (
            <RailSecondaryView onReturnToChat={returnToChat} />
          ) : railView === 'work' ? (
            <WorkTrackersAndInboxView />
          ) : railView === 'files' ? (
            <RailSecondaryView />
          ) : railView === 'memory' ? (
            <PersonalMemoryView />
          ) : railView === 'automations' ? (
            <RailSecondaryView />
          ) : activeExternalSession ? (
            <ExternalSessionLiveView />
          ) : (
            <CenterChatPane mobile />
          )}

          {agentProfileOpen && (
            <>
              <div
                onClick={() => setAgentProfileOpen(false)}
                className="absolute inset-0 z-30 bg-black/40"
              />
              <div className="absolute bottom-0 right-0 top-0 z-40 flex max-w-[92vw]">
                <Suspense fallback={null}>
                  <PersonalAgentProfileModal />
                </Suspense>
              </div>
            </>
          )}
        </main>

        <MobileBottomNav
          activeTab={mobileTab}
          onlineDccCount={instances.filter((inst) => inst.online).length}
          onSelect={(tab, mappedRail) => {
            setMobileThreads(false);
            setAgentProfileOpen(false);
            setMobileTab(tab);
            if (tab === 'artifacts') {
              openArtifactTab();
            } else if (mappedRail) {
              setRailView(mappedRail);
            }
          }}
        />

        <CreateSpecialistAgentModal />
        <AgentBotBindingDrawer />
        <MuseGoalsDrawer />
        {filePickerOpen && (
          <Suspense fallback={null}>
            <WorkspaceFilePickerModal onPreview={showMobilePreview} onAttached={returnToChat} />
          </Suspense>
        )}

        {toastMessage && (
          <div
            role="status"
            className="pointer-events-none fixed bottom-16 left-1/2 z-50 -translate-x-1/2 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] px-4 py-1.5 text-[12px] font-medium text-[var(--dcc-text)] backdrop-blur-md"
          >
            {toastMessage}
          </div>
        )}
      </div>
    );
  }

  return (
    <div {...dock?.attributes} data-dcc-embedded={host.isEmbeddedDcc || undefined}
      data-dcc-compact={dock && viewportWidth < dock.policy.compactBelow ? true : undefined}
      data-dcc-compact-desktop={isCompactViewport && !host.isEmbeddedDcc ? 'true' : undefined}
      className={`dcc-personal-workbench flex h-full w-full flex-col overflow-hidden text-[var(--dcc-text)] ${
        workspaceMode === 'studio' && !host.isEmbeddedDcc
          ? 'bg-[var(--dcc-sidebar)]'
          : 'bg-[var(--dcc-canvas)]'
      }`}>
      {linkedPanel && desktopChat ? null : host.isEmbeddedDcc ? (
        <header data-dcc-slot="header" className="dcc-dock-bar flex shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] px-2 select-none">
          <button type="button" onClick={() => setAgentProfileOpen(!agentProfileOpen)}
            aria-expanded={agentProfileOpen} className="flex min-w-0 items-center gap-2 text-left">
            <AssistantAvatar {...activeAppearance} size={32} animate={activeAgentId === leadAgentId} />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-[13px] font-semibold">{runtimeConfig?.agentName || 'DCC Buddy'}</span>
              <span role="status" data-dcc-status={activeAppearance.state} className="inline-flex min-w-0 items-center gap-1 text-[12px] text-[var(--dcc-secondary)]">
                {dock && <DccBrandLogo dccApp={dock.policy.id} size={12} />}
                <span className="truncate">{!dock && activeAppearance.state === 'idle'
                  ? 'AuroraView' : t(`personaStatus.${activeAppearance.state}`)}</span>
              </span>
            </span>
          </button>
          <nav className="flex shrink-0 items-center gap-1" aria-label="DCC Buddy">
            {(
              [
                { id: 'home' as const, label: t('dock.chat'), icon: ChatGlyph },
                { id: 'work' as const, label: '任务', icon: FolderKanban },
                { id: 'files' as const, label: '产物', icon: LayersGlyph },
                { id: 'automations' as const, label: t('dock.schedule'), icon: CalendarClock },
                { id: 'memory' as const, label: t('dock.memory'), icon: BookOpen },
              ] as const
            ).map((nav) => {
              const Icon = nav.icon;
              const active = railView === nav.id;
              return (
                <button
                  key={nav.id}
                  type="button"
                  onClick={() => {
                    setAgentProfileOpen(false);
                    setRailView(nav.id);
                  }}
                  aria-current={active ? 'page' : undefined}
                  aria-label={nav.label}
                  title={nav.label}
                  className={`inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[12px] transition-colors ${
                    active
                      ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  <Icon size={14} />
                  <span className="dcc-dock-label">{nav.label}</span>
                </button>
              );
            })}
          </nav>
        </header>
      ) : (
        <CustomTitlebar chat={desktopChat ? chat : undefined} showUpdates={!showIconRail && (railView === 'plugins' || railView === 'settings' || Boolean(dccSetupTargetId))} />
      )}

      {dock && !linkedPanel && railView === 'home' && (
        <div className="dc-host-panel shrink-0" data-dcc-slot="panel">
          <strong>{dock.policy.name}</strong>
          <span>{dock.policy.panel}</span>
        </div>
      )}
      {dock && dock.fields.length > 0 && railView === 'home' && (
        <details className="dc-host-fields shrink-0">
          <summary>{t('dock.context')}</summary>
          <dl>{dock.fields.map(({ label, value }, index) => (
            <div key={index}><dt>{label}</dt><dd title={value}>{value}</dd></div>
          ))}</dl>
        </details>
      )}
      <UpdateReleaseModal />

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <DesktopTeachingCoachHost />
        <div ref={panelRow.ref}
          className="dcc-workbench-panels relative flex min-h-0 min-w-0 flex-1 overflow-hidden [&[data-resizing]>.dcc-chat-navigation]:!transition-none [&>[data-chat-preview]]:!min-w-0"
          data-chat-layout={desktopChat ? (chat.minimal ? 'minimal' : 'standard') : undefined}
          data-chat-stacked={desktopChat && chat.stacked || undefined}
          data-resizing={panelWidths.dragging || panelRow.resizing || undefined}>
        {desktopChat ? <ChatNavigation chat={chat} availableHeight={panelRow.height} /> : !host.isEmbeddedDcc && (
          <>
            {showIconRail && <ActivityRail showUpdates={isFullWidthCanvasView || railView === 'plugins' || railView === 'settings' || Boolean(dccSetupTargetId) || (sidebarCollapsed && workspaceMode !== 'grok-bots')} />}
            {isSidebarOverlay ? (
              <>
                <div
                  onClick={toggleSidebar}
                  style={{ left: railWidthPx }}
                  className="absolute inset-0 z-20 bg-black/25 backdrop-blur-[1px]"
                />
                <div
                  style={{ left: railWidthPx, boxShadow: 'var(--dcc-shadow-pop)' }}
                  className="absolute bottom-0 top-0 z-30 flex"
                >
                  {Boolean(dccSetupTargetId) ? (
                    <InstanceSidebar />
                  ) : (
                    <WorkspaceModeSidebar />
                  )}
                </div>
              </>
            ) : (
              <>
                <WorkspaceModeSidebar width={resizeSidebar ? `${sidebarPx}px` : undefined} />
                <InstanceSidebar />
              </>
            )}

            {/* When icon rail and compact rail are both absent on a non-chat view, provide a crisp reopen button */}
            {!showIconRail &&
              compactRailFallbackPx === 0 &&
              sidebarCollapsed &&
              railView !== 'home' && !isFullWidthCanvasView &&
              railView !== 'plugins' && (
              <button
                type="button"
                onClick={toggleSidebar}
                title="展开侧边栏 (Ctrl+B)"
                aria-label="展开侧边栏"
                className="mx-1.5 mt-3 inline-flex h-8 shrink-0 items-center gap-1.5 self-start whitespace-nowrap rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[12px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
              >
                <DockLeftIcon decorative size={13.5} />
                <span className="hidden md:inline">导航</span>
              </button>
            )}
          </>
        )}

        {resizeSidebar && (
          <PanelResizeHandle axis="x" label={t('panelSize.sidebar')}
            measure={handle => {
              const track = (handle.previousElementSibling as HTMLElement | null)?.offsetWidth;
              return track ? track - (desktopChat ? railWidthPx : 0) : undefined;
            }}
            min={SIDEBAR_MIN} max={maxSidebarPx} value={sidebarPx} {...panelWidths.sidebar.handle} />
        )}

        <div
          className={`dcc-workbench-center flex min-h-0 min-w-0 flex-1 overflow-hidden ${
            workspaceMode === 'studio' && !host.isEmbeddedDcc && (!desktopChat || (!chat.fresh && !chat.minimal))
              ? 'bg-[var(--dcc-canvas)] md:my-1.5 md:mr-1.5 md:rounded-[14px] md:border md:border-[var(--dcc-divider)]'
              : ''
          }`}
        >
        {railView === 'home' ? (
          activeExternalSession ? (
            <ExternalSessionLiveView />
          ) : (
            <CenterChatPane chat={desktopChat ? chat : undefined} compactHeader={compactChatHeader}
              embedded={host.isEmbeddedDcc} submitMode={dock?.submitMode} bottomDock={dock?.policy.dock === 'bottom'} />
          )
        ) : railView === 'work' ? (
          <WorkTrackersAndInboxView collaboration={!host.isEmbeddedDcc} />
        ) : railView === 'feed' ? (
          <FeedView />
        ) : railView === 'memory' ? (
          <PersonalMemoryView />
        ) : (
          <RailSecondaryView />
        )}
        </div>

        {/* Right-Docked or Adaptive Slide-Over Personal Agent Profile & Activity Column */}
        {showDockedAgentProfile &&
          (isProfileOverlay ? (
            <>
              <div
                onClick={() => setAgentProfileOpen(false)}
                className="absolute inset-0 z-30 bg-black/25 backdrop-blur-[1px]"
              />
              <div
                className="absolute bottom-0 right-0 top-0 z-40 flex"
                style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
              >
                <Suspense fallback={null}>
                  <PersonalAgentProfileModal />
                </Suspense>
              </div>
            </>
          ) : (
            <Suspense fallback={null}>
                  <PersonalAgentProfileModal />
                </Suspense>
          ))}

        {showRightSplit &&
          (desktopChat && chat.stacked ? (
            <StackedPreview available={panelRow.height}>
              <RightMultiTabPane fillOverlay overlayOccluding={overlayOccluding} onCollapse={chat.toggleRightPane} />
            </StackedPreview>
          ) : isRightContainerOverlay ? (
            <>
              <div
                onClick={toggleRightPane}
                style={{ left: railWidthPx }}
                className="absolute inset-0 z-20 bg-black/25 backdrop-blur-[1px]"
              />
              <div
                className="absolute bottom-0 right-0 top-0 z-30 flex border-l border-[var(--dcc-divider)]"
                style={{
                  width: `min(680px, calc(100% - ${railWidthPx + 4}px))`,
                  boxShadow: 'var(--dcc-shadow-pop)',
                }}
              >
                <RightMultiTabPane
                  fillOverlay
                  overlayOccluding={overlayOccluding}
                />
              </div>
            </>
          ) : (
            <>
              <PanelResizeHandle key={rightExpandedWide ? 'wide' : 'standard'} axis="x" direction={-1}
                label={t('panelSize.preview')}
                measure={handle => (handle.nextElementSibling as HTMLElement | null)?.offsetWidth || undefined}
                min={preview.min} max={preview.max} value={preview.value} {...panelWidths.preview.handle} />

              <RightMultiTabPane
                onCollapse={desktopChat ? chat.toggleRightPane : undefined}
                widthPx={preview.value}
                maxWidthPx={preview.max}
                expandedWide={rightExpandedWide}
                onToggleExpandedWide={handleToggleRightExpandedWide}
                overlayOccluding={overlayOccluding}
              />
            </>
          ))}
        </div>
      </div>

      {/* Global Modals & Drawers */}
      <CreateSpecialistAgentModal />
      <Suspense fallback={null}>
        <ExternalImportModal />
      </Suspense>
      {wizardOpen && (
        <Suspense fallback={null}>
          <OnboardingWizardModal />
        </Suspense>
      )}
      {whatsNewOpen && (
        <Suspense fallback={null}>
          <WhatsNewShowcaseModal />
        </Suspense>
      )}
      {desktopChat && !linkedPanel && !wizardOpen && !whatsNewOpen && <AnchoredMicroTourPopover />}
      <AgentBotBindingDrawer />
      <MuseGoalsDrawer />
      {filePickerOpen && (
        <Suspense fallback={null}>
          <WorkspaceFilePickerModal
            canPreview={!host.isEmbeddedDcc}
            onPreview={() => { if (!supportsRightSplit) setRailView('home'); }}
            onAttached={() => { if (railView !== 'home') setRailView('home'); }}
          />
        </Suspense>
      )}
      <DesktopExitPromptModal />
      <AppLifecycleOverlay />
      <GlobalLiveCallHost embedded={host.isEmbeddedDcc} />

      {/* Full-Resolution Inline Render Lightbox */}
      {lightboxImageUrl && (
        <div
          onClick={() => setLightboxImageUrl(null)}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/75 p-6 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[88vh] max-w-[90vw] flex-col overflow-hidden rounded-[16px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)]"
            style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
          >
            <div className="flex items-center justify-between gap-4 border-b border-[var(--dcc-divider)] px-4 py-2.5 text-[12px]">
              <span className="truncate font-mono-tabular text-[var(--dcc-text)]">
                {decodeURIComponent(lightboxImageUrl.split('?')[0].split('/').pop() || 'preview.png')}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    openBrowserTab(
                      lightboxImageUrl,
                      lightboxImageUrl.split('?')[0].split('/').pop() || 'Render',
                    );
                    setLightboxImageUrl(null);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-1 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                >
                  <PanelRightOpen size={12.5} />
                  <span>右侧对比</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void captureBrowserImageToChat(
                      lightboxImageUrl,
                      lightboxImageUrl.split('?')[0].split('/').pop() || 'viewport.png',
                    );
                    setLightboxImageUrl(null);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--dcc-ink-btn)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
                >
                  <SnapshotCameraIcon decorative size={12.5} />
                  <span>引用到对话微调</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxImageUrl(null)}
                  className="rounded-lg p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <X size={15} />
                </button>
              </div>
            </div>
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-black/90 p-4">
              <img
                src={lightboxImageUrl}
                alt="Viewport Render Full Preview"
                className="max-h-[76vh] max-w-[86vw] object-contain"
              />
            </div>
          </div>
        </div>
      )}

      {!isTauriRuntime() && petWindowOpen && (
        <div className="fixed bottom-4 right-4 z-40 h-[216px] w-[272px]">
          <PetApp />
        </div>
      )}

      {toastMessage && (
        <div
          role="status"
          className="pointer-events-none fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] px-4 py-1.5 text-[12px] font-medium text-[var(--dcc-text)] backdrop-blur-md"
          style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
