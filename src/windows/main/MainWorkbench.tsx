import { isVoxySkin } from '../../types/workbench';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { registerAppContractReader } from '../../lib/appContract';
import { installEmbeddedBrowserAgentGlobal } from '../../lib/embeddedBrowserAgent';

installEmbeddedBrowserAgentGlobal();
import { useLiveCallStore } from '../../stores/useLiveCallStore';
import { useBuddyStore } from '../../stores/useBuddyStore';
import { configureBuddyBridgeEndpoint } from '../../lib/buddyDispatchBridge';
import { cuemeshClient } from '../../api/cuemeshClient';
import { useTrayPublisher } from './useTrayPublisher';
import {
  QUICK_PANEL_SNAPSHOT_VERSION,
  type QuickPanelSnapshotV1,
} from '../tray/quickPanelContract';
import {
  BookOpen,
  CalendarClock,
  Camera,
  FolderKanban,
  Layers,
  MessageSquare,
  PanelLeft,
  PanelRightOpen,
  Smartphone,
  X,
} from 'lucide-react';
import { subscribeArtifactWorkspaceEvents } from '../../api/artifactsClient';
import {
  pushClientSurfaceState,
  subscribeClientSurfaceActions,
  type ClientSurfaceSnapshotPayload,
} from '../../api/surfaceBridgeClient';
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
import type { RailViewId } from '../../types/workbench';
import PetApp from '../pet/PetApp';
import { CenterChatPane } from './CenterChatPane';
import { ExternalSessionLiveView } from './ExternalSessionLiveView';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { FeedView } from './FeedView';
import { InstanceSidebar } from './InstanceSidebar';
import { MuseGoalsDrawer } from './MuseGoalsDrawer';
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
import { useCuaNavigation } from './settings/cuaNavigation';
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
  const {
    chatFont,
    theme,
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
  } = useWorkbenchStore();
  useCuaNavigation(railView, setRailView);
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

  // Responsive percentage split (0.28..0.74) + wide preview focus state
  const [rightSplitRatio, setRightSplitRatio] = useState<number>(0.50);
  const [rightExpandedWide, setRightExpandedWide] = useState(false);
  const sidebarRestorableRef = useRef(false);
  const [draggingSplit, setDraggingSplit] = useState(false);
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
  const surfaceSidebarCollapsed = isMobileHttpLayout ? !(mobileConversation && mobileThreads) : sidebarCollapsed;
  const surfaceRightCollapsed = isMobileHttpLayout ? mobileTab !== 'artifacts' || !rightTabs.length : rightPaneCollapsed;

  const surfaceSnapshotPayload = useMemo<ClientSurfaceSnapshotPayload>(
    () => ({
      clientId: 'dcc-mcp-desktop',
      appName: 'DCC Buddy',
      appVersion: '0.1.4',
      workspaceMode,
      activeView: railView,
      activeSessionId: activeThreadId || null,
      activeAgentId: activeAgentId || leadAgentId || null,
      sidebarCollapsed: surfaceSidebarCollapsed,
      rightPaneCollapsed: surfaceRightCollapsed,
      openTabs: rightTabs.slice(0, 20).map((tab) => ({
        id: tab.id,
        kind: tab.kind,
        title: tab.title,
        url: tab.url,
        filePath: tab.filePath,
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
      supportedActions: [
        'open_url',
        'open_file',
        'open_report',
        'open_artifact',
        'open_session_tab',
        'navigate_view',
        'toggle_right_pane',
        'toggle_sidebar',
        'switch_workspace_mode',
        'refresh_feed',
      ],
    }),
    [
      workspaceMode,
      railView,
      activeThreadId,
      activeAgentId,
      leadAgentId,
      surfaceSidebarCollapsed,
      surfaceRightCollapsed,
      rightTabs,
      instances,
      feedItems,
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
          const ok = await pushClientSurfaceState(payload);
          if (!pub.mounted) return;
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

  // Execute agent-dispatched UI actions & schedule refresh notifications from CueMesh in real time.
  useEffect(() => {
    if (!cuemeshOnline) return undefined;
    const ensureRightPaneVisible = (st: ReturnType<typeof useWorkbenchStore.getState>) => {
      const supportsRightPane =
        st.railView === 'home' ||
        st.railView === 'feed' ||
        st.railView === 'memory' ||
        st.railView === 'files';
      if (!supportsRightPane) {
        st.setRailView('home');
      }
      if (st.rightPaneCollapsed) {
        st.toggleRightPane();
      }
      setMobileTab('artifacts');
    };
    const stop = subscribeClientSurfaceActions(
      (ev) => {
        const st = useWorkbenchStore.getState();
        const params = ev.params || {};
        switch (ev.action) {
          case 'open_url': {
            const url = typeof params.url === 'string' ? params.url : '';
            const title = typeof params.title === 'string' ? params.title : undefined;
            if (url) {
              st.openBrowserTab(url, title);
              ensureRightPaneVisible(useWorkbenchStore.getState());
              st.showToast(`已在右侧分栏打开：${title || url}`);
            }
            break;
          }
          case 'open_file': {
            const fp = typeof params.filePath === 'string' ? params.filePath : '';
            const title = typeof params.title === 'string' ? params.title : undefined;
            if (fp) {
              ensureRightPaneVisible(useWorkbenchStore.getState());
              void st.openFileInRightPane(fp, title);
            }
            break;
          }
          case 'open_report': {
            const title = typeof params.title === 'string' ? params.title : 'Agent 报告';
            const md = typeof params.markdown === 'string' ? params.markdown : '';
            if (md) {
              st.openReportTab(title, md);
              ensureRightPaneVisible(useWorkbenchStore.getState());
            }
            break;
          }
          case 'open_artifact': {
            const artifactId = typeof params.artifactId === 'string' ? params.artifactId : undefined;
            const title = typeof params.title === 'string' ? params.title : undefined;
            st.openArtifactTab({ artifactId, title });
            ensureRightPaneVisible(useWorkbenchStore.getState());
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
              st.showToast(`已在右侧分屏打开子代理：${label || sessionId}`);
            }
            break;
          }
          case 'navigate_view': {
            const view = typeof params.view === 'string' ? (params.view as RailViewId) : null;
            if (view) {
              st.setRailView(view);
            }
            break;
          }
          case 'toggle_right_pane': {
            if (detectPlatformCapabilities(window.innerWidth).isMobileWeb) {
              setMobileTab(tab => (params.open ?? (tab !== 'artifacts')) ? 'artifacts' : 'chat');
              break;
            }
            const wantOpen = typeof params.open === 'boolean' ? params.open : null;
            if (wantOpen === null) {
              st.toggleRightPane();
            } else if (wantOpen && st.rightPaneCollapsed) {
              st.toggleRightPane();
            } else if (!wantOpen && !st.rightPaneCollapsed) {
              st.toggleRightPane();
            }
            break;
          }
          case 'toggle_sidebar': {
            if (detectPlatformCapabilities(window.innerWidth).isMobileWeb) {
              returnToChat();
              setMobileThreads(open => typeof params.open === 'boolean' ? params.open : !open);
              break;
            }
            const wantOpen = typeof params.open === 'boolean' ? params.open : null;
            if (wantOpen === null) {
              st.toggleSidebar();
            } else if (wantOpen && st.sidebarCollapsed) {
              st.toggleSidebar();
            } else if (!wantOpen && !st.sidebarCollapsed) {
              st.toggleSidebar();
            }
            break;
          }
          case 'switch_workspace_mode': {
            const normalized = normalizeWorkspaceModeId(params.mode);
            if (normalized) {
              st.setWorkspaceMode(normalized, { applyDefaults: true });
            }
            break;
          }
          case 'refresh_feed': {
            const query = typeof params.query === 'string' ? params.query : '';
            if (query) {
              void st.refreshFeedWithPrompt(query);
            } else {
              void st.loadFeed(true);
            }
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
            break;
        }
      },
      {
        onConnected: ({ reconnected, instanceReset }) => {
          if (reconnected || instanceReset) {
            flushSurfaceSnapshot();
          }
        },
      },
    );
    return () => stop();
  }, [cuemeshOnline, flushSurfaceSnapshot, returnToChat]);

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

  const host = useMemo(resolveWorkbenchHost, []);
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
      if (mod && !ev.shiftKey && keyLow === 'b') {
        const tag = (ev.target as HTMLElement | null)?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
          ev.preventDefault();
          if (detectPlatformCapabilities(window.innerWidth).isMobileWeb) {
            returnToChat();
            setMobileThreads(open => !open);
          } else useWorkbenchStore.getState().toggleSidebar();
          return;
        }
      }
      if (mod && ev.key === '\\') {
        ev.preventDefault();
        if (detectPlatformCapabilities(window.innerWidth).isMobileWeb) {
          setMobileTab(tab => tab === 'artifacts' ? 'chat' : 'artifacts');
        } else useWorkbenchStore.getState().toggleRightPane();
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

  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (ev: MouseEvent) => {
      const vw = Math.max(800, window.innerWidth);
      const ratio = (vw - ev.clientX) / vw;
      setRightSplitRatio(Math.max(0.28, Math.min(0.74, ratio)));
    };
    const onUp = () => setDraggingSplit(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingSplit]);

  const handleToggleRightExpandedWide = useCallback(() => {
    setRightExpandedWide((prev) => {
      const next = !prev;
      const st = useWorkbenchStore.getState();
      if (next) {
        if (!st.sidebarCollapsed) {
          sidebarRestorableRef.current = true;
          st.toggleSidebar();
        } else {
          sidebarRestorableRef.current = false;
        }
      } else if (sidebarRestorableRef.current && st.sidebarCollapsed) {
        sidebarRestorableRef.current = false;
        st.toggleSidebar();
      }
      return next;
    });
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

  const supportsRightSplit = railView === 'home' || railView === 'feed' || railView === 'memory';
  const showRightSplit = !rightPaneCollapsed && !host.isEmbeddedDcc && supportsRightSplit;

  const showDockedAgentProfile =
    agentProfileOpen &&
    (railView === 'home' || railView === 'feed' || host.isEmbeddedDcc);

  // Adaptive Multi-Resolution Breakpoints:
  // Collaboration owns its navigation. The library uses the activity rail.
  // - < 960px (`isCompactViewport`): Sidebars & Right Container slide over as crisp overlay drawers.
  // - 960px..1379px: 2-column split docks cleanly; if Agent Profile is also opened simultaneously, it overlays the right edge.
  // - >= 1380px: Full 3-column studio workspace with pixel-clamped bounds.
  const isFullWidthCanvasView = railView === 'work' || railView === 'files';
  const showIconRail =
    !host.isEmbeddedDcc && railView !== 'work' &&
    (effectiveLayout.showIconRail || isFullWidthCanvasView || (workspaceMode === 'studio' && sidebarCollapsed));
  const railWidthPx = showIconRail ? 48 : 0;
  const primarySidebarEligible =
    !host.isEmbeddedDcc &&
    !sidebarCollapsed &&
    railView !== 'plugins' &&
    !isFullWidthCanvasView &&
    (railView === 'home' || railView === 'assay' || !effectiveLayout.showIconRail);

  const isCompactViewport = viewportWidth < 960 || host.isEmbeddedDcc;
  const isSidebarOverlay =
    primarySidebarEligible && viewportWidth < 1080;
  const isProfileOverlay =
    showDockedAgentProfile &&
    (isCompactViewport ||
      (viewportWidth < 1140 && (showRightSplit || primarySidebarEligible)));
  const wizardOpen = useGuidanceStore((s) => s.wizardOpen);
  const whatsNewOpen = useGuidanceStore((s) => s.whatsNewOpen);
  const microTourOpen = useGuidanceStore((s) => s.microTourOpen);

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
    if (!rightPaneCollapsed && !host.isEmbeddedDcc && !isMobileHttpLayout) {
      useGuidanceStore.getState().markChecklistFlag('openedRightSplit');
    }
  }, [rightPaneCollapsed, host.isEmbeddedDcc, isMobileHttpLayout]);

  const lastGuidanceSpaceRef = useRef(`${workspaceMode}:${railView}`);
  useEffect(() => {
    const spaceId = `${workspaceMode}:${railView}`;
    if (spaceId === lastGuidanceSpaceRef.current) return;
    lastGuidanceSpaceRef.current = spaceId;
    if (host.isEmbeddedDcc || isMobileHttpLayout) return;
    useGuidanceStore.getState().enterSpace(spaceId);
  }, [host.isEmbeddedDcc, isMobileHttpLayout, railView, workspaceMode]);

  const isRightContainerOverlay = showRightSplit && isCompactViewport;
  const overlayOccluding = Boolean(
    isProfileOverlay || exitModalOpen || goalsPanelOpen || importModalOpen || specialistModalOpen ||
    botDrawerAgentId || lightboxImageUrl || filePickerOpen || wizardOpen || whatsNewOpen ||
    (microTourOpen && !host.isEmbeddedDcc) || overlayOcclusionCount > 0,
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
        workspaceMode: st.workspaceMode,
        railView: st.railView,
        theme: st.theme,
        activeThreadId: st.activeThreadId,
        activeThreadRunning: Boolean(activeTh?.running),
        boundProjectDir: activeTh?.projectDir ?? null,
        queuedPromptsCount: st.queuedPrompts.length,
        allQueuedThreadsValid,
        liveCallState: useLiveCallStore.getState().phase ?? 'idle',
        rightPaneCollapsed: isMobileHttpLayout ? surfaceRightCollapsed : st.rightPaneCollapsed,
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

  const compactRailFallbackPx =
    !host.isEmbeddedDcc && sidebarCollapsed && !showIconRail && !isFullWidthCanvasView && railView !== 'settings' && railView !== 'plugins'
      ? workspaceMode === 'grok-bots'
        ? 56
        : 52
      : 0;
  const effectiveDockedSidebarPx = showRightSplit
    ? Math.max(198, effectiveLayout.sidebarWidthPx - 28)
    : effectiveLayout.sidebarWidthPx;
  const dockedLeftWidth =
    railWidthPx +
    compactRailFallbackPx +
    (primarySidebarEligible && !isSidebarOverlay
      ? effectiveDockedSidebarPx
      : 0);
  const dockedProfileWidth = showDockedAgentProfile && !isProfileOverlay ? 344 : 0;
  const minCenterBreathPx = viewportWidth >= 1200 ? 440 : 360;
  const maxAllowedDockedRightPx = Math.max(
    320,
    viewportWidth - dockedLeftWidth - dockedProfileWidth - minCenterBreathPx - 7,
  );
  const activeRightTab = rightTabs.find((tb) => tb.id === activeRightTabId) ?? rightTabs[0] ?? null;
  const targetRightRatio = rightExpandedWide
    ? 0.68
    : activeRightTab?.kind === 'dcc-viewport'
      ? Math.max(rightSplitRatio, 0.54)
      : rightSplitRatio;
  const clampedDockedRightPx = Math.max(
    320,
    Math.min(Math.round(viewportWidth * targetRightRatio), maxAllowedDockedRightPx),
  );

  useEffect(() => {
    if (!mobileConversation) setMobileThreads(false);
  }, [mobileConversation]);

  // Auto-collapse primary sidebar cleanly when desktop window shrinks below 900px
  // so narrow/minimized companion windows never open with a jammed overlay drawer.
  const prevNarrowRef = useRef<boolean>(viewportWidth < 900);
  useEffect(() => {
    const isNowNarrow = viewportWidth < 900;
    if (isNowNarrow && !prevNarrowRef.current && !sidebarCollapsed && !host.isEmbeddedDcc) {
      toggleSidebar();
    }
    prevNarrowRef.current = isNowNarrow;
  }, [viewportWidth, sidebarCollapsed, host.isEmbeddedDcc, toggleSidebar]);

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
      {host.isEmbeddedDcc ? (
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
                { id: 'home' as const, label: t('dock.chat'), icon: MessageSquare },
                { id: 'work' as const, label: '任务', icon: FolderKanban },
                { id: 'files' as const, label: '产物', icon: Layers },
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
        <CustomTitlebar showUpdates={!showIconRail && (railView === 'plugins' || railView === 'settings' || Boolean(dccSetupTargetId))} />
      )}

      {dock && railView === 'home' && (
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
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {!host.isEmbeddedDcc && (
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
                <WorkspaceModeSidebar />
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
                <PanelLeft size={13.5} />
                <span className="hidden md:inline">导航</span>
              </button>
            )}
          </>
        )}

        <div
          className={`flex min-h-0 min-w-0 flex-1 overflow-hidden ${
            workspaceMode === 'studio' && !host.isEmbeddedDcc
              ? 'bg-[var(--dcc-canvas)] md:my-1.5 md:mr-1.5 md:rounded-[14px] md:border md:border-[var(--dcc-divider)]'
              : ''
          }`}
        >
        {railView === 'home' ? (
          activeExternalSession ? (
            <ExternalSessionLiveView />
          ) : (
            <CenterChatPane embedded={host.isEmbeddedDcc} submitMode={dock?.submitMode} bottomDock={dock?.policy.dock === 'bottom'} />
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
          (isRightContainerOverlay ? (
            <>
              <div
                onClick={toggleRightPane}
                style={{ left: railWidthPx }}
                className="absolute inset-0 z-20 bg-black/25 backdrop-blur-[1px]"
              />
              <div
                className="absolute bottom-0 right-0 top-0 z-30 flex border-l border-[var(--dcc-divider)]"
                style={{
                  width: `min(680px, calc(100vw - ${railWidthPx + 4}px))`,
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
              {/* Crisp Visible Vertical Splitter + Interactive Drag Handle */}
              <div
                role="separator"
                aria-orientation="vertical"
                onMouseDown={(e) => {
                  e.preventDefault();
                  setDraggingSplit(true);
                }}
                title="拖拽调节右侧内置容器宽度"
                className="group relative z-10 flex w-[7px] shrink-0 cursor-col-resize items-center justify-center bg-transparent select-none"
              >
                <div
                  className={`h-full w-[1px] transition-colors ${
                    draggingSplit
                      ? 'bg-[var(--dcc-splitter-hover)]'
                      : 'bg-[var(--dcc-splitter)] group-hover:bg-[var(--dcc-splitter-hover)]'
                  }`}
                />
              </div>

              <RightMultiTabPane
                widthPx={clampedDockedRightPx}
                maxWidthPx={maxAllowedDockedRightPx}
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
      <AnchoredMicroTourPopover isEmbeddedDcc={host.isEmbeddedDcc} />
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
                  <Camera size={12.5} />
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
