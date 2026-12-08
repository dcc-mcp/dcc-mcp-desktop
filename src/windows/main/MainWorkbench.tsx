import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  CalendarClock,
  Camera,
  MessageSquare,
  PanelRightOpen,
  Smartphone,
  X,
} from 'lucide-react';
import { subscribeArtifactWorkspaceEvents } from '../../api/artifactsClient';
import {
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
import {
  MobileBottomNav,
  type MobilePrimaryTab,
} from '../../components/mobile/MobileBottomNav';
import { DesktopUpdateBanner } from '../../components/updater/DesktopUpdateBanner';
import { VoxyAvatar } from '../../components/VoxyMascot';
import { detectPlatformCapabilities } from '../../platform/platformAdapter';
import { startDesktopAutoUpdateDaemon } from '../../services/desktopUpdater';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { RailViewId } from '../../types/workbench';
import PetApp from '../pet/PetApp';
import { CenterChatPane } from './CenterChatPane';
import { FeedView } from './FeedView';
import { InstanceSidebar } from './InstanceSidebar';
import { PersonalAgentProfileModal } from './PersonalAgentProfileModal';
import { PersonalMemoryView } from './PersonalMemoryView';
import { RailSecondaryView } from './RailSecondaryViews';
import { RightMultiTabPane } from './RightMultiTabPane';
import { AgentBotBindingDrawer, CreateSpecialistAgentModal } from './SpecialistAgentModals';
import { ActivityRail, CustomTitlebar } from './TitlebarAndRail';
import { WorkspaceFilePickerModal } from './WorkspaceFilePickerModal';

export default function MainWorkbench() {
  const {
    railView,
    skin,
    oraPhase,
    runtimeConfig,
    agentProfileOpen,
    sidebarCollapsed,
    rightPaneCollapsed,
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
    instances,
  } = useWorkbenchStore();

  // Responsive percentage split (0.28..0.62) + live viewport breakpoint observer across 360px..4K
  const [rightSplitRatio, setRightSplitRatio] = useState<number>(0.46);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobilePrimaryTab>('chat');
  const exitModalOpen = useDesktopExitModalOpen();
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440,
  );

  useEffect(() => startDesktopAutoUpdateDaemon(), []);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const auroraDockMeta = useMemo(() => {
    if (typeof window === 'undefined') return { isAuroraDock: false, dcc: '' };
    const qs = new URLSearchParams(window.location.search);
    const explicitHost = (qs.get('dccHost') || '').trim().toLowerCase();
    const surface = (qs.get('surface') || '').toLowerCase();
    const dcc = (explicitHost || qs.get('dcc') || 'maya').toLowerCase();
    return {
      isAuroraDock: Boolean(explicitHost) || surface === 'auroraview' || surface === 'dcc-dock',
      dcc,
    };
  }, []);

  useEffect(() => {
    void bootstrapEcosystem();

    const onGlobalKeyDown = (ev: KeyboardEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'p') {
        ev.preventDefault();
        setFilePickerOpen(true);
      }
      if (ev.key === 'Escape') {
        closeDesktopExitModal();
        if (useWorkbenchStore.getState().lightboxImageUrl) {
          useWorkbenchStore.getState().setLightboxImageUrl(null);
        } else if (useWorkbenchStore.getState().agentProfileOpen) {
          useWorkbenchStore.getState().setAgentProfileOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);

    const unlistenBuddyPromise = subscribeBuddyEvents((ev) => {
      if (ev.type === 'skin_changed' && (ev.skin === 'classic' || ev.skin === 'fold')) {
        if (useWorkbenchStore.getState().skin !== ev.skin) {
          setSkin(ev.skin);
        }
      }
    });

    const unlistenRoutePromise = subscribeMainRouteEvents((route) => {
      const mapping: Record<string, RailViewId> = {
        settings: 'settings',
        feed: 'feed',
        memory: 'memory',
        agents: 'memory',
        topology: 'memory',
        plugins: 'plugins',
        files: 'files',
        automations: 'automations',
        home: 'home',
      };
      setRailView(mapping[route] ?? 'home');
    });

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
  }, [bootstrapEcosystem, setSkin, setRailView, setFilePickerOpen, openArtifactTab]);

  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (ev: MouseEvent) => {
      const vw = Math.max(800, window.innerWidth);
      const ratio = (vw - ev.clientX) / vw;
      setRightSplitRatio(Math.max(0.28, Math.min(0.64, ratio)));
    };
    const onUp = () => setDraggingSplit(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingSplit]);

  const showRightSplit =
    !rightPaneCollapsed &&
    !auroraDockMeta.isAuroraDock &&
    (railView === 'home' || railView === 'feed' || railView === 'memory' || railView === 'files');

  const showDockedAgentProfile =
    agentProfileOpen &&
    (railView === 'home' || railView === 'feed' || auroraDockMeta.isAuroraDock);

  // Adaptive Multi-Resolution Breakpoints:
  // - < 980px (`isCompactViewport`): Sidebars & Right Container slide over as crisp overlay drawers (zero crushed center pane!)
  // - 980px..1379px (`isMediumViewport`): 2-column split docks cleanly; if Agent Profile is also opened simultaneously, it overlays the right edge so `Today` never clips!
  // - >= 1380px (`isWideViewport`): Full 3-column studio workspace with pixel-clamped bounds.
  const isCompactViewport = viewportWidth < 960 || auroraDockMeta.isAuroraDock;
  const isSidebarOverlay =
    !auroraDockMeta.isAuroraDock &&
    viewportWidth < 1080 &&
    !sidebarCollapsed &&
    (railView === 'home' || railView === 'files');
  const isProfileOverlay =
    showDockedAgentProfile &&
    (isCompactViewport ||
      (viewportWidth < 1140 && (showRightSplit || (!sidebarCollapsed && railView === 'home'))));
  const isRightContainerOverlay = showRightSplit && isCompactViewport;

  const dockedLeftWidth =
    (auroraDockMeta.isAuroraDock ? 0 : 50) +
    (!auroraDockMeta.isAuroraDock && !isSidebarOverlay && !sidebarCollapsed && (railView === 'home' || railView === 'files')
      ? 264
      : 0);
  const dockedProfileWidth = showDockedAgentProfile && !isProfileOverlay ? 344 : 0;
  const minCenterBreathPx = viewportWidth >= 1200 ? 400 : 350;
  const maxAllowedDockedRightPx = Math.max(
    310,
    viewportWidth - dockedLeftWidth - dockedProfileWidth - minCenterBreathPx - 7,
  );
  const clampedDockedRightPx = Math.max(
    310,
    Math.min(Math.round(viewportWidth * rightSplitRatio), maxAllowedDockedRightPx),
  );

  const platformCaps = useMemo(
    () => detectPlatformCapabilities(viewportWidth),
    [viewportWidth],
  );
  const isMobileHttpLayout = platformCaps.isMobileWeb;

  if (isMobileHttpLayout) {
    return (
      <div className="flex h-[100dvh] w-screen flex-col overflow-hidden bg-[var(--dcc-canvas)] text-[var(--dcc-text)]">
        <header className="flex h-[46px] shrink-0 items-center justify-between border-b border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] px-3.5 pt-[env(safe-area-inset-top)] select-none">
          <button
            type="button"
            onClick={() => setAgentProfileOpen(!agentProfileOpen)}
            className="flex items-center gap-2 text-left"
          >
            <VoxyAvatar skin={skin} size={24} animated active={oraPhase !== 'idle'} />
            <span className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
              {runtimeConfig?.agentName || '光仔'}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
              <Smartphone size={10} />
              <span>Mobile HTTP</span>
            </span>
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setMobileTab('chat');
                setRailView('memory');
              }}
              className={`rounded-lg px-2 py-1 text-[11px] ${
                mobileTab === 'chat' && railView === 'memory'
                  ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'text-[var(--dcc-muted)]'
              }`}
            >
              记忆
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileTab('chat');
                setRailView('automations');
              }}
              className={`rounded-lg px-2 py-1 text-[11px] ${
                mobileTab === 'chat' && railView === 'automations'
                  ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'text-[var(--dcc-muted)]'
              }`}
            >
              定时
            </button>
          </div>
        </header>

        <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {mobileTab === 'artifacts' ? (
            <RightMultiTabPane fillOverlay />
          ) : mobileTab === 'workstation' ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [&>aside]:!w-full [&>aside]:!max-w-none">
              <InstanceSidebar />
            </div>
          ) : mobileTab === 'feed' ? (
            <FeedView />
          ) : mobileTab === 'settings' ? (
            <RailSecondaryView />
          ) : railView === 'memory' ? (
            <PersonalMemoryView />
          ) : railView === 'automations' ? (
            <RailSecondaryView />
          ) : (
            <CenterChatPane />
          )}

          {agentProfileOpen && (
            <>
              <div
                onClick={() => setAgentProfileOpen(false)}
                className="absolute inset-0 z-30 bg-black/40"
              />
              <div className="absolute bottom-0 right-0 top-0 z-40 flex max-w-[92vw]">
                <PersonalAgentProfileModal />
              </div>
            </>
          )}
        </main>

        <MobileBottomNav
          activeTab={mobileTab}
          onlineDccCount={instances.filter((inst) => inst.online).length}
          onSelect={(tab, mappedRail) => {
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
        <WorkspaceFilePickerModal />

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
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--dcc-canvas)] text-[var(--dcc-text)]">
      {auroraDockMeta.isAuroraDock ? (
        <header className="flex h-[42px] shrink-0 items-center justify-between border-b border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] px-3 select-none">
          <div className="flex items-center gap-2">
            <VoxyAvatar skin={skin} size={24} animated active={oraPhase !== 'idle'} />
            <span className="text-[12.5px] font-semibold text-[var(--dcc-text)]">
              {runtimeConfig?.agentName || 'Voxy'}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
              <DccBrandLogo dccApp={auroraDockMeta.dcc} size={11} />
              <span>AuroraView · {auroraDockMeta.dcc.toUpperCase()}</span>
            </span>
          </div>
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'home' as const, label: '对话', icon: MessageSquare },
                { id: 'automations' as const, label: '定时', icon: CalendarClock },
                { id: 'memory' as const, label: '记忆', icon: BookOpen },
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
                  className={`inline-flex h-[26px] items-center gap-1 rounded-md px-2 text-[11px] transition-colors ${
                    active
                      ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  <Icon size={12} />
                  <span>{nav.label}</span>
                </button>
              );
            })}
          </div>
        </header>
      ) : (
        <CustomTitlebar />
      )}

      <DesktopUpdateBanner />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {!auroraDockMeta.isAuroraDock && (
          <>
            <ActivityRail />
            {isSidebarOverlay ? (
              <>
                <div
                  onClick={toggleSidebar}
                  className="absolute inset-0 left-[50px] z-20 bg-black/25 backdrop-blur-[1px]"
                />
                <div
                  className="absolute bottom-0 left-[50px] top-0 z-30 flex"
                  style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
                >
                  <InstanceSidebar />
                </div>
              </>
            ) : (
              <InstanceSidebar />
            )}
          </>
        )}

        {railView === 'home' ? (
          <CenterChatPane />
        ) : railView === 'feed' ? (
          <FeedView />
        ) : railView === 'memory' ? (
          <PersonalMemoryView />
        ) : (
          <RailSecondaryView />
        )}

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
                <PersonalAgentProfileModal />
              </div>
            </>
          ) : (
            <PersonalAgentProfileModal />
          ))}

        {showRightSplit &&
          (isRightContainerOverlay ? (
            <>
              <div
                onClick={toggleRightPane}
                className="absolute inset-0 left-[50px] z-20 bg-black/25 backdrop-blur-[1px]"
              />
              <div
                className="absolute bottom-0 right-0 top-0 z-30 flex w-[min(680px,calc(100vw-54px))] border-l border-[var(--dcc-divider)]"
                style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
              >
                <RightMultiTabPane
                  fillOverlay
                  overlayOccluding={Boolean(isProfileOverlay || exitModalOpen)}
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
                overlayOccluding={Boolean(isProfileOverlay || exitModalOpen)}
              />
            </>
          ))}
      </div>

      {/* Global Modals & Drawers */}
      <CreateSpecialistAgentModal />
      <AgentBotBindingDrawer />
      <WorkspaceFilePickerModal />
      <DesktopExitPromptModal />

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
