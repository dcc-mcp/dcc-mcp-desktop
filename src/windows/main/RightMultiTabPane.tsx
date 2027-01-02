import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DocumentIcon, DownloadsIcon, FitViewIcon, SnapshotCameraIcon, TimelineBranchIcon } from '@auroraview/icons/ui';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileCode2,
  Film,
  FolderOpen,
  Minimize2,
  MonitorPlay,
  PanelRightClose,
  Plus,
  Presentation,
  RefreshCw,
  Repeat,
  Search,
  SkipBack,
  SkipForward,
  Table,
  TerminalSquare,
  X,
} from 'lucide-react';
import { LIVE_BRIDGE_HTTP } from '../../api/workbenchCommands';
import { mediaFrameAt, resolveSourceFrameRate, type MediaFrameReport } from '@auroraview/agent-ui/media-preview';
import { cuemeshClient } from '../../api/cuemeshClient';
import { DccBrandLogo } from '../../components/DccBrandLogo';
import {
  FloatingLinkContextMenu,
  resolvePreviewableImageUrl,
  RichMarkdown,
  type LinkContextMenuState,
} from '../../components/RichMarkdown';
import { captureDraftGuard, useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { WorkspaceFileItem } from '../../types/workbench';
import type { ArtifactViewerComment } from '../../types/artifacts';

const LazyUniversalAssetViewport = lazy(() =>
  import('../../components/UniversalAssetViewport').then((m) => ({
    default: m.UniversalAssetViewport,
  })),
);
const LazyMagpieArtifactSurface = lazy(() =>
  import('../../components/artifacts/MagpieArtifactSurface').then((m) => ({
    default: m.MagpieArtifactSurface,
  })),
);
const LazyStandardBrowserSurface = lazy(() =>
  import('../../components/browser/StandardBrowserSurface').then((m) => ({
    default: m.StandardBrowserSurface,
  })),
);
const LazyRightMarkdownEditorSurface = lazy(() =>
  import('../../components/editor/RightMarkdownEditorSurface').then((m) => ({
    default: m.RightMarkdownEditorSurface,
  })),
);
const LazyScreenWorkspace = lazy(() => import('../../components/viewport/ScreenWorkspace'));
const LazySubagentSessionSplitSurface = lazy(() =>
  import('../../components/subagents/SubagentSessionSplitSurface').then((m) => ({
    default: m.SubagentSessionSplitSurface,
  })),
);
const LazyMediaPreviewStage = lazy(() =>
  import('../../components/ui/MediaPreviewStage').then((m) => ({
    default: m.MediaPreviewStage,
  })),
);
const LazyPresentationPreviewSurface = lazy(() =>
  import('../../components/presentation/PresentationPreviewSurface').then((m) => ({
    default: m.PresentationPreviewSurface,
  })),
);

function RightPanelLoadingFallback({ label, testId }: { label: string; testId?: string }) {
  return (
    <div
      data-testid={testId}
      data-lazy-loading={testId ? 'true' : undefined}
      className="grid flex-1 place-items-center bg-[var(--dcc-canvas)] text-[12px] text-[var(--dcc-muted)]"
    >
      {label}
    </div>
  );
}

export function RightMultiTabPane({
  widthRatio,
  widthPx,
  maxWidthPx,
  fillOverlay = false,
  onMobileClose,
  onCollapse,
  expandedWide: controlledExpandedWide,
  onToggleExpandedWide,
  overlayOccluding = false,
}: {
  widthRatio?: number;
  widthPx?: number;
  maxWidthPx?: number;
  fillOverlay?: boolean;
  onMobileClose?: () => void;
  onCollapse?: () => void;
  expandedWide?: boolean;
  onToggleExpandedWide?: () => void;
  overlayOccluding?: boolean;
}) {
  const { t } = useTranslation();
  const {
    rightPaneCollapsed,
    toggleRightPane,
    rightTabs,
    activeRightTabId,
    runtimeConfig,
    instances,
    gitDiff,
    loadedFiles,
    workspaceFiles,
    sceneOutlinerObjects,
    sceneOutlinerDcc,
    specialistModalOpen,
    botDrawerAgentId,
    filePickerOpen,
    lightboxImageUrl,
    selectRightTab,
    closeRightTab,
    openFileInRightPane,
    openDccLiveViewportTab,
    openPrivateDisplayTab,
    openBrowserTab,
    openNewLauncherTab,
    openSlideshowTab,
    captureBrowserImageToChat,
    setLightboxImageUrl,
    setFilePickerOpen,
    attachWorkspaceFile,
    refreshLiveDccsAndFiles,
    triggerDccDeepLink,
    setComposerText,
    showToast,
  } = useWorkbenchStore();

  const [copiedCode, setCopiedCode] = useState(false);
  const [localExpandedWide, setLocalExpandedWide] = useState(false);
  const expandedWide = controlledExpandedWide ?? localExpandedWide;
  const toggleExpandedWide = () => {
    if (onToggleExpandedWide) onToggleExpandedWide();
    else setLocalExpandedWide((v) => !v);
  };
  const [launcherQuery, setLauncherQuery] = useState('');
  const [slideIdx, setSlideIdx] = useState(0);
  const [ctxMenu, setCtxMenu] = useState<LinkContextMenuState | null>(null);
  const [csvRawMode, setCsvRawMode] = useState(false);
  const [videoLoop, setVideoLoop] = useState(true);
  const [videoSpeed, setVideoSpeed] = useState<number>(1);
  const [videoFrameReport, setVideoFrameReport] = useState<MediaFrameReport>({ time: 0 });
  const mediaVideoRef = useRef<HTMLVideoElement | null>(null);
  const pendingArtifactSubmissions = useRef(new Map<string, Promise<ArtifactViewerComment>>());

  const activeTab = rightTabs.find((tab) => tab.id === activeRightTabId) ?? rightTabs[0];
  const videoSourceFps = resolveSourceFrameRate(activeTab?.sourceFps);
  const videoTabIdentity = activeTab?.mediaKind === 'video' ? activeTab.id : undefined;
  const videoTabUrl = activeTab?.mediaKind === 'video' ? activeTab.url : undefined;
  useEffect(() => {
    setVideoFrameReport(mediaFrameAt(0, videoSourceFps));
  }, [videoTabIdentity, videoTabUrl, videoSourceFps]);

  const activeTabRef = useRef<HTMLDivElement | null>(null);
  const activeLoadedFile =
    (activeTab?.kind === 'code' || activeTab?.kind === 'asset') && activeTab.filePath
      ? loadedFiles[activeTab.filePath]
      : null;

  const fileHeading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    activeTabRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTab?.id, rightPaneCollapsed, widthPx, expandedWide]);
  useLayoutEffect(() => {
    // Mobile replaces the whole conversation. Start at the file, before its actions.
    if (onMobileClose) fileHeading.current?.focus({ preventScroll: true });
  }, [activeTab?.id, onMobileClose]);

  const renderSlides = useMemo(() => {
    return workspaceFiles
      .filter((f) => /\.(png|jpe?g|webp)$/i.test(f.name) && f.source === 'dcc_output')
      .map((f) => ({
        name: f.name,
        path: f.path,
        url:
          resolvePreviewableImageUrl(f.path) ||
          `${LIVE_BRIDGE_HTTP}/artifacts/${encodeURIComponent(f.name)}`,
        updatedAt: f.updatedAt,
        sizeKb: (f.sizeBytes / 1024).toFixed(1),
      }));
  }, [workspaceFiles]);

  const launcherMatches = useMemo(() => {
    const q = launcherQuery.trim().toLowerCase();
    if (!q) return { files: [], objects: [] };
    const exact: WorkspaceFileItem[] = [];
    const partial: WorkspaceFileItem[] = [];
    for (const file of workspaceFiles) {
      const name = file.name.toLowerCase();
      const path = file.relativePath.toLowerCase();
      if (name === q || path === q) exact.push(file);
      else if (name.includes(q) || path.includes(q)) partial.push(file);
    }
    return {
      files: [...exact, ...partial].slice(0, 6),
      objects: sceneOutlinerObjects
        .filter((o) => o.name.toLowerCase().includes(q) || o.path.toLowerCase().includes(q))
        .slice(0, 5),
    };
  }, [launcherQuery, workspaceFiles, sceneOutlinerObjects]);

  const anyModalOpen = Boolean(
    specialistModalOpen ||
      botDrawerAgentId ||
      filePickerOpen ||
      lightboxImageUrl ||
      overlayOccluding,
  );

  if ((rightPaneCollapsed && !onMobileClose) || !activeTab) {
    return null;
  }

  const copyFileContent = async (text: string) => {
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setCopiedCode(true);
    showToast(t('toast.copied'));
    window.setTimeout(() => setCopiedCode(false), 1400);
  };

  const openLauncherFile = (file: WorkspaceFileItem) => {
    void openFileInRightPane(file.path, file.name);
    setLauncherQuery('');
  };

  const handleLauncherSubmit = (ev: React.FormEvent) => {
    ev.preventDefault();
    const raw = launcherQuery.trim();
    if (!raw) return;
    if (/^dcc:\/\//i.test(raw)) {
      void triggerDccDeepLink(raw);
      setLauncherQuery('');
      return;
    }

    // A file extension looks like a domain suffix. Only an explicit URL outranks a file.
    const explicitUrl = /^https?:\/\//i.test(raw);
    const file = launcherMatches.files[0];
    if (file && !explicitUrl) {
      openLauncherFile(file);
      return;
    }

    const local = /^(?:127\.0\.0\.1|localhost)(?=[:/?#]|$)/i.test(raw);
    if (!explicitUrl && !local && !/^(?:[a-z0-9-]+\.)+[a-z]{2,}(?=[:/?#]|$)/i.test(raw)) return;
    const url = explicitUrl ? raw : (local ? 'http://' : 'https://') + raw;
    openBrowserTab(url, raw.replace(/^https?:\/\//i, '').slice(0, 24));
    setLauncherQuery('');
  };

  const baseWidthStyle: React.CSSProperties = fillOverlay
    ? { width: '100%', height: '100%', minWidth: 0 }
    : expandedWide
      ? { width: widthPx ? `${widthPx}px` : '68%', minWidth: 360 }
      : widthPx
        ? { width: `${widthPx}px`, minWidth: 300 }
        : typeof widthRatio === 'number'
          ? { width: `${(widthRatio * 100).toFixed(1)}%`, minWidth: 320 }
          : { width: '50%', minWidth: 340 };

  const widthStyle: React.CSSProperties =
    !fillOverlay && typeof maxWidthPx === 'number'
      ? { ...baseWidthStyle, maxWidth: `${maxWidthPx}px` }
      : baseWidthStyle;

  const stepVideoFrame = (deltaFrames: number) => {
    const vid = mediaVideoRef.current;
    if (!vid || !videoSourceFps) return;
    vid.pause();
    const nextTime = Math.max(
      0,
      Math.min(vid.duration || 999, vid.currentTime + deltaFrames / videoSourceFps),
    );
    vid.currentTime = nextTime;
    setVideoFrameReport(mediaFrameAt(nextTime, videoSourceFps));
  };

  const snapshotCurrentVideoFrameToChat = () => {
    const vid = mediaVideoRef.current;
    if (!vid || !vid.videoWidth) {
      showToast('视频尚未就绪，请播放或加载后再截帧');
      return;
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = vid.videoWidth;
      canvas.height = vid.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/png');
      const base64Data = dataUrl.includes(',') ? dataUrl.split(',')[1]! : '';
      const currentReport = mediaFrameAt(vid.currentTime, videoSourceFps);
      const frameId = currentReport.frame !== undefined
        ? String(currentReport.frame).padStart(3, '0')
        : currentReport.time.toFixed(2).replace('.', '_') + 's';
      const frameLabel = `${(activeTab.title || 'video').replace(/\.[^.]+$/, '')}_frame_${frameId}.png`;
      useWorkbenchStore.setState((s) => ({
        pendingImages: [
          ...s.pendingImages,
          {
            id: `img_vf_${Date.now()}`,
            name: frameLabel,
            mimeType: 'image/png',
            dataUrl,
            base64Data,
            kind: 'viewport',
          },
        ],
        railView: 'home',
      }));
      showToast(`已截取「${frameLabel}」加入输入框`);
    } catch {
      showToast('当前视频无法导出截帧（可能受跨域限制），请外部打开或确认源站允许跨域读取');
    }
  };

  return (
    <aside
      style={widthStyle}
      data-chat-preview={onCollapse ? true : undefined}
      className="flex h-full min-w-0 shrink-0 flex-col overflow-hidden bg-[var(--dcc-pane)] text-[var(--dcc-text)]"
    >
      {/* Compact Single-Row Multi-Tab Header Bar */}
      <div className="flex h-[36px] shrink-0 items-center justify-between gap-1 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-2 select-none">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-0.5">
          {rightTabs.map((tab) => {
            const active = tab.id === activeTab?.id;
            return (
              <div
                key={tab.id}
                ref={active ? activeTabRef : undefined}
                onClick={() => selectRightTab(tab.id)}
                onContextMenu={(e) => {
                  if (tab.url) {
                    e.preventDefault();
                    setCtxMenu({
                      x: e.clientX,
                      y: e.clientY,
                      url: tab.url,
                      label: tab.title,
                    });
                  }
                }}
                title={tab.url ? `${tab.title}（右键可在外部浏览器打开）` : tab.title}
                className={`group flex h-[25px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[7px] border px-2 text-[11px] transition-colors ${
                  active
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-tab-active)] font-medium text-[var(--dcc-text)] shadow-sm'
                    : 'border-[var(--dcc-divider)] bg-[var(--dcc-hover)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-card-border)] hover:bg-[var(--dcc-active)] hover:text-[var(--dcc-text)]'
                }`}
              >
                {tab.kind === 'diff' ? (
                  <span className="font-mono-tabular text-[11px]">
                    <span className="text-[var(--dcc-connected)]">+{gitDiff.totalAdded}</span>{' '}
                    <span className="text-[var(--dcc-failed)]">
                      -{gitDiff.totalRemoved}
                    </span>
                  </span>
                ) : tab.kind === 'session' ? (
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--dcc-running)]" />
                    <span className="max-w-[132px] truncate">{tab.title}</span>
                  </span>
                ) : (
                  <span className="max-w-[148px] truncate">{tab.title}</span>
                )}
                {rightTabs.length > 1 && (
                  <button
                    type="button"
                    aria-label={`关闭 ${tab.title}`}
                    title="关闭标签页"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeRightTab(tab.id);
                    }}
                    className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded text-[var(--dcc-muted)] opacity-60 hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] group-hover:opacity-100"
                  >
                    <X size={10.5} />
                  </button>
                )}
              </div>
            );
          })}

          <button
            type="button"
            data-testid="right-pane-open-screen"
            onClick={openPrivateDisplayTab}
            className={`inline-flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] border px-2 text-[11px] font-medium transition-colors ${
              activeTab?.kind === 'dcc-viewport'
                ? 'border-[color-mix(in_srgb,var(--dcc-connected)_50%,transparent)] bg-[color-mix(in_srgb,var(--dcc-connected)_14%,transparent)] text-[var(--dcc-connected)]'
                : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
            }`}
            title={t('screen.tabTitle', { defaultValue: '屏幕' })}
          >
            <MonitorPlay size={12} />
            <span>{t('screen.tabTitle', { defaultValue: '屏幕' })}</span>
          </button>

          <button
            type="button"
            onClick={openNewLauncherTab}
            className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-[7px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            title="新建标签页"
          >
            <Plus size={13.5} />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-0.5 text-[var(--dcc-muted)]">
          <button
            type="button"
            data-testid="right-pane-expand-wide"
            onClick={toggleExpandedWide}
            className={onMobileClose ? 'hidden' : 'grid h-[26px] w-[26px] place-items-center rounded-md hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'}
            title={expandedWide ? '恢复标准宽度并展开侧边栏' : '宽幅预览（收起侧边栏并放大预览面）'}
          >
            {expandedWide ? <Minimize2 size={12.5} /> : <FitViewIcon decorative size={12.5} />}
          </button>
          <button
            type="button"
            onClick={onMobileClose ?? onCollapse ?? toggleRightPane}
            className={onMobileClose ? 'grid h-11 w-11 shrink-0 place-items-center rounded-md' : 'grid h-[26px] w-[26px] place-items-center rounded-md hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'}
            aria-label={onMobileClose ? t('conversationNav.back') : undefined}
            title={onMobileClose ? t('conversationNav.back') : t('rightPane.collapseTitle')}
          >
            <PanelRightClose size={13.5} />
          </button>
        </div>
      </div>

      {/* TAB KIND: Codex-style Named Subagent Split Session (`session`) */}
      {activeTab.kind === 'session' && (
        <Suspense fallback={<RightPanelLoadingFallback label="正在加载子智能体会话视图…" />}>
          <LazySubagentSessionSplitSurface tab={activeTab} />
        </Suspense>
      )}

      {/* TAB KIND: Personal Memory & Workspace Markdown Editor (`editor`) */}
      {activeTab.kind === 'editor' && (
        <Suspense fallback={<RightPanelLoadingFallback label="正在加载 Markdown 编辑器…" />}>
          <LazyRightMarkdownEditorSurface tab={activeTab} />
        </Suspense>
      )}

      {/* TAB KIND: Non-Invasive Live DCC Window Stream & Local 0ms Magnetic Snap (`dcc-viewport`) */}
      {activeTab.kind === 'dcc-viewport' && (
        <Suspense fallback={<RightPanelLoadingFallback testId="dcc-live-viewport-stage" label="正在加载实时 DCC 视口…" />}>
          <LazyScreenWorkspace tab={activeTab} />
        </Suspense>
      )}

      {/* TAB KIND: Universal 3D Model, EXR/HDR, Folder & Pending Asset Preview (`asset`) */}
      {activeTab.kind === 'asset' && activeLoadedFile && (
        <Suspense
          fallback={
            <div className="grid flex-1 place-items-center bg-[var(--dcc-viewport-bg)] text-[12.5px] text-[var(--dcc-secondary)]">
              正在加载 Three.js 3D 与全格式资产检视引擎…
            </div>
          }
        >
          {activeLoadedFile.mediaKind === 'presentation' ? (
            <LazyPresentationPreviewSurface file={activeLoadedFile} title={activeTab.title} />
          ) : <LazyUniversalAssetViewport
            file={activeLoadedFile}
            studioOrigin={cuemeshClient.getStudioBridgeUrl()}
            agentName={runtimeConfig?.agentName || 'DCC Buddy'}
            onOpenFile={(fp, tName) => void openFileInRightPane(fp, tName)}
            onAskAgentToGenerate={(promptText) => {
              setComposerText(promptText);
              useWorkbenchStore.setState({ railView: 'home' });
              showToast('已将生成/导出指令填入聊天框，可确认后直接发送');
            }}
            onCaptureToChat={(dataUrl, label) => {
              const base64Data = dataUrl.includes(',') ? dataUrl.split(',')[1]! : '';
              useWorkbenchStore.setState((s) => ({
                pendingImages: [
                  ...s.pendingImages,
                  {
                    id: `img_3d_${Date.now()}`,
                    name: `${label.replace(/[^a-zA-Z0-9._-]/g, '_')}.png`,
                    mimeType: 'image/png',
                    dataUrl,
                    base64Data,
                    kind: 'viewport',
                  },
                ],
                railView: 'home',
              }));
              showToast(`已截取「${label}」加入输入框`);
            }}
          />}
        </Suspense>
      )}

      {activeTab.kind === 'presentation' && (
        <Suspense fallback={<RightPanelLoadingFallback label="正在加载 PPTX 演示编辑器…" />}>
          <LazyPresentationPreviewSurface sourceUrl={activeTab.presentationUrl || activeTab.url} title={activeTab.title} />
        </Suspense>
      )}

      {/* TAB KIND: DCC Animator Cinema Media Studio (`media`) */}
      {activeTab.kind === 'media' && (
        <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)]">
          <div className="flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3.5 text-[12px] select-none">
            <div className="flex min-w-0 items-center gap-2">
              {activeTab.mediaKind === 'video' ? (
                <Film size={13.5} className="shrink-0 text-[var(--dcc-link)]" />
              ) : (
                <SnapshotCameraIcon decorative size={13.5} className="shrink-0 text-[var(--dcc-link)]" />
              )}
              <span className="truncate font-mono-tabular font-semibold text-[var(--dcc-text)]">
                {activeTab.title}
              </span>
              {activeTab.mediaKind === 'video' ? (
                videoSourceFps !== undefined && videoFrameReport.frame !== undefined ? (
                  <span className="shrink-0 rounded-full bg-[var(--dcc-active)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
                    F {String(videoFrameReport.frame).padStart(3, '0')} · {videoFrameReport.time.toFixed(2)}s
                  </span>
                ) : (
                  <span className="shrink-0 rounded-full bg-[var(--dcc-active)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
                    {videoFrameReport.time.toFixed(2)}s
                  </span>
                )
              ) : (
                /\.gif(?:$|[?#])/i.test(activeTab.url || activeTab.title) && (
                  <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--dcc-connected)_12%,transparent)] px-2 py-0.5 font-mono-tabular text-[10px] font-semibold text-[var(--dcc-connected)]">
                    GIF · ANIMATED
                  </span>
                )
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {activeTab.mediaKind === 'video' ? (
                <>
                  <span title={videoSourceFps ? `上一帧 (-1f @ ${videoSourceFps}fps)` : '需要源文件声明恒定帧率才能逐帧步进'}>
                    <button
                      type="button"
                      onClick={() => stepVideoFrame(-1)}
                      disabled={!videoSourceFps}
                      className="inline-flex h-[26px] items-center gap-0.5 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <SkipBack size={11} />
                      <span>-1f</span>
                    </button>
                  </span>
                  <span title={videoSourceFps ? `下一帧 (+1f @ ${videoSourceFps}fps)` : '需要源文件声明恒定帧率才能逐帧步进'}>
                    <button
                      type="button"
                      onClick={() => stepVideoFrame(1)}
                      disabled={!videoSourceFps}
                      className="inline-flex h-[26px] items-center gap-0.5 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <span>+1f</span>
                      <SkipForward size={11} />
                    </button>
                  </span>

                  <button
                    type="button"
                    onClick={() => {
                      const next = videoSpeed === 1 ? 0.5 : videoSpeed === 0.5 ? 2 : 1;
                      setVideoSpeed(next);
                      if (mediaVideoRef.current) {
                        mediaVideoRef.current.playbackRate = next;
                      }
                    }}
                    title="切换播放倍速 (0.5x / 1x / 2x)"
                    className="h-[26px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 font-mono-tabular text-[10.5px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
                  >
                    {videoSpeed}x
                  </button>

                  <button
                    type="button"
                    onClick={() => setVideoLoop((v) => !v)}
                    title="循环播放开关"
                    className={`grid h-[26px] w-[26px] place-items-center rounded-[7px] border ${
                      videoLoop
                        ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                        : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)]'
                    }`}
                  >
                    <Repeat size={11.5} />
                  </button>

                  <button
                    type="button"
                    onClick={snapshotCurrentVideoFrameToChat}
                    title="截取当前画面帧附加到对话框"
                    className="inline-flex h-[26px] items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
                  >
                    <SnapshotCameraIcon decorative size={11.5} />
                    <span>截帧微调</span>
                  </button>
                </>
              ) : (
                activeTab.url && (
                  <>
                    <button
                      type="button"
                      onClick={() => void captureBrowserImageToChat(activeTab.url!, activeTab.title)}
                      className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
                    >
                      <SnapshotCameraIcon decorative size={11.5} className="shrink-0" />
                      <span>引用到对话</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setLightboxImageUrl(activeTab.url!)}
                      className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                    >
                      <FitViewIcon decorative size={11.5} className="shrink-0" />
                      <span>放大</span>
                    </button>
                  </>
                )
              )}
              {activeTab.url && (
                <a
                  href={activeTab.url}
                  download={activeTab.title}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                >
                  <DownloadsIcon decorative size={11.5} className="shrink-0" />
                  <span>下载</span>
                </a>
              )}
            </div>
          </div>

          <Suspense fallback={<RightPanelLoadingFallback label="正在加载媒体预览舞台…" />}>
            <LazyMediaPreviewStage
              url={activeTab.url}
              filePath={activeTab.filePath}
              title={activeTab.title}
              mediaKind={activeTab.mediaKind === 'video' ? 'video' : 'image'}
              videoRef={mediaVideoRef}
              videoLoop={videoLoop}
              sourceFps={videoSourceFps}
              initialError={activeTab.mediaError}
              initialErrorStatus={activeTab.mediaErrorStatus}
              onReload={
                activeTab.filePath && (activeTab.mediaError || activeTab.mediaErrorStatus)
                  ? () => {
                      void openFileInRightPane(activeTab.filePath!, activeTab.title, {
                        isDecodedPath: true,
                      });
                      return true;
                    }
                  : undefined
              }
              onVideoFrameChange={(report) => {
                setVideoFrameReport((prev) =>
                  prev.time === report.time && prev.frame === report.frame && prev.fps === report.fps ? prev : report,
                );
              }}
              onZoomLightbox={(u) => setLightboxImageUrl(u)}
              onCopiedPath={() => showToast('已复制媒体路径')}
            />
          </Suspense>
        </div>
      )}

      {/* TAB KIND: Editorial Markdown Report (`report`) */}
      {activeTab.kind === 'report' && (
        <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)]">
          <div className="flex h-[38px] shrink-0 items-center justify-between border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-4 text-[12px]">
            <span className="truncate font-semibold text-[var(--dcc-text)]">{activeTab.title}</span>
            <button
              type="button"
              onClick={() => void copyFileContent(activeTab.markdown || '')}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
            >
              {copiedCode ? <Check size={11.5} /> : <Copy size={11.5} />}
              <span>复制全文</span>
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-6 py-5">
            <div className="mx-auto max-w-[680px]" data-buddy-report={activeTab.id}>
              <RichMarkdown
                content={activeTab.markdown || ''}
                surface="report"
                onOpenFile={(fp) => void openFileInRightPane(fp)}
                onOpenWebLink={(url, label) => openBrowserTab(url, label)}
                onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
                onZoomImage={(url) => setLightboxImageUrl(url)}
              />
            </div>
          </div>
        </div>
      )}

      {/* TAB KIND: Launcher (`newtab`) */}
      {activeTab.kind === 'newtab' && (
        <div className="flex flex-1 flex-col items-center justify-center bg-[var(--dcc-canvas)] px-6 pb-10 select-none">
          <div className="w-full max-w-[430px] space-y-6">
            <div className="relative">
              <form onSubmit={handleLauncherSubmit}>
                <div className="flex h-[40px] items-center gap-2.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-4 transition-colors focus-within:border-[var(--dcc-focus-border)]">
                  <Search size={14} className="shrink-0 text-[var(--dcc-muted)]" />
                  <input
                    type="text"
                    value={launcherQuery}
                    onChange={(e) => setLauncherQuery(e.target.value)}
                    placeholder="搜索文件、输入 URL 或 dcc:// 模型路径"
                    className="w-full bg-transparent text-[12.5px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)]"
                  />
                </div>
              </form>

              {(launcherMatches.files.length > 0 || launcherMatches.objects.length > 0) && (
                <div
                  className="absolute left-0 right-0 top-[46px] z-30 max-h-[250px] overflow-y-auto rounded-[14px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1.5 text-[12px]"
                  style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
                >
                  {launcherMatches.objects.map((obj) => (
                    <button
                      key={obj.uri}
                      type="button"
                      onClick={() => {
                        void triggerDccDeepLink(obj.uri);
                        setLauncherQuery('');
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-[9px] px-3 py-1.5 text-left hover:bg-[var(--dcc-hover)]"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <DccBrandLogo dccApp={sceneOutlinerDcc} size={14} />
                        <span className="truncate font-mono-tabular text-[var(--dcc-link)]">
                          {obj.name}
                        </span>
                      </span>
                      <span className="shrink-0 text-[10.5px] text-[var(--dcc-muted)]">
                        定位选中
                      </span>
                    </button>
                  ))}
                  {launcherMatches.files.map((file) => (
                    <button
                      key={file.path}
                      type="button"
                      onClick={() => openLauncherFile(file)}
                      className="flex w-full items-center justify-between gap-2 rounded-[9px] px-3 py-1.5 text-left hover:bg-[var(--dcc-hover)]"
                    >
                      <span className="truncate font-mono-tabular text-[var(--dcc-text)]">
                        {file.relativePath}
                      </span>
                      <span className="shrink-0 text-[10.5px] text-[var(--dcc-muted)]">
                        {(file.sizeBytes / 1024).toFixed(1)} KB
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2.5">
              <div className="px-1 text-[11.5px] font-medium text-[var(--dcc-muted)]">快速打开</div>
              <div className="grid grid-cols-4 gap-2.5">
                <button
                  type="button"
                  onClick={() => selectRightTab('tab-diff')}
                  className="flex h-[74px] flex-col justify-between rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3 text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
                >
                  <TerminalSquare size={15} className="text-[var(--dcc-secondary)]" />
                  <span className="text-[12px] font-medium text-[var(--dcc-text)]">代码变更</span>
                </button>

                <button
                  type="button"
                  onClick={() => openBrowserTab('http://127.0.0.1:9765/instances', 'DCC-MCP 网关')}
                  className="flex h-[74px] flex-col justify-between rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3 text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
                >
                  <DocumentIcon decorative size={15} className="text-[var(--dcc-secondary)]" />
                  <span className="text-[12px] font-medium text-[var(--dcc-text)]">网关状态</span>
                </button>

                <button
                  type="button"
                  onClick={() => setFilePickerOpen(true)}
                  className="flex h-[74px] flex-col justify-between rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3 text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
                >
                  <FolderOpen size={15} className="text-[var(--dcc-secondary)]" />
                  <span className="text-[12px] font-medium text-[var(--dcc-text)]">工作区文件</span>
                </button>

                <button
                  type="button"
                  onClick={openSlideshowTab}
                  className="flex h-[74px] flex-col justify-between rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3 text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
                >
                  <Presentation size={15} className="text-[var(--dcc-secondary)]" />
                  <span className="text-[12px] font-medium text-[var(--dcc-text)]">渲染图集</span>
                </button>

                <button
                  type="button"
                  onClick={() => openDccLiveViewportTab(sceneOutlinerDcc || 'maya')}
                  className="col-span-2 flex h-[74px] flex-col justify-between rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3 text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
                >
                  <MonitorPlay size={15} className="shrink-0 text-[var(--dcc-secondary)]" />
                  <span className="text-[12px] font-medium text-[var(--dcc-text)]">
                    DCC 实时视口与本机 0ms 磁吸分屏
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void openFileInRightPane('P:/tmp/dcc_buddy_e2e', '3D 与渲染资产库')}
                  className="col-span-2 flex h-[74px] flex-col justify-between rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3 text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
                >
                  <FolderOpen size={15} className="shrink-0 text-[var(--dcc-secondary)]" />
                  <span className="text-[12px] font-medium text-[var(--dcc-text)]">
                    3D 模型 (FBX/OBJ/GLB) 与 EXR 资产画廊
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB KIND: Viewport Render Slideshow (`slides`) */}
      {activeTab.kind === 'slides' && (
        <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)] p-4">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <div className="text-[13px] font-semibold text-[var(--dcc-text)]">
                DCC 视口实拍与渲染图集 ({renderSlides.length})
              </div>
              <div className="text-[11px] text-[var(--dcc-muted)]">
                实时读取 `P:/tmp/dcc_buddy_e2e` 中回传的视口快照
              </div>
            </div>
            <button
              type="button"
              onClick={() => void refreshLiveDccsAndFiles()}
              className="grid h-7 w-7 place-items-center rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
            >
              <RefreshCw size={13} />
            </button>
          </div>

          {renderSlides.length === 0 ? (
            <div className="grid flex-1 place-items-center rounded-[14px] border border-dashed border-[var(--dcc-divider)] text-[12px] text-[var(--dcc-muted)]">
              暂无已生成的视口渲染截图
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-3">
              {(() => {
                const safeIdx = slideIdx % renderSlides.length;
                const current = renderSlides[safeIdx]!;
                return (
                  <>
                    <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-[14px] border border-[var(--dcc-card-border)] bg-black/[0.04] p-3 dark:bg-black/30">
                      <img
                        src={current.url}
                        alt={current.name}
                        onClick={() => setLightboxImageUrl(current.url)}
                        className="max-h-full max-w-full cursor-zoom-in rounded-lg object-contain"
                      />
                      {renderSlides.length > 1 && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setSlideIdx((i) => (i - 1 + renderSlides.length) % renderSlides.length)
                            }
                            className="absolute left-2.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                          >
                            <ChevronLeft size={15} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setSlideIdx((i) => (i + 1) % renderSlides.length)}
                            className="absolute right-2.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                          >
                            <ChevronRight size={15} />
                          </button>
                        </>
                      )}
                    </div>

                    <div className="flex items-center justify-between rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2 text-[11.5px]">
                      <div className="min-w-0">
                        <div className="truncate font-mono-tabular font-medium text-[var(--dcc-text)]">
                          {current.name}
                        </div>
                        <div className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                          {safeIdx + 1} / {renderSlides.length} · {current.sizeKb} KB
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void captureBrowserImageToChat(current.url, current.name)}
                        className="inline-flex items-center gap-1.5 rounded-[8px] bg-[var(--dcc-ink-btn)] px-3 py-1 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
                      >
                        <SnapshotCameraIcon decorative size={12.5} />
                        <span>引用微调</span>
                      </button>
                    </div>
                  </>
                );
              })()}
            </div>
          )}
        </div>
      )}

      {/* TAB KIND: Real Workspace Git Diff (`diff`) */}
      {activeTab.kind === 'diff' && (
        <div className="flex-1 space-y-4 overflow-y-auto bg-[var(--dcc-canvas)] p-4">
          <div className="flex items-center justify-between rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-2 text-[12px]">
              <TimelineBranchIcon decorative size={14} className="shrink-0 text-[var(--dcc-secondary)]" />
              <span className="text-[var(--dcc-muted)]">{t('rightPane.branchLabel')}:</span>
              <code className="truncate font-mono-tabular font-medium text-[var(--dcc-text)]">
                {gitDiff.branch}
              </code>
            </div>
            <button
              type="button"
              aria-label="刷新 Git Diff"
              title="刷新 Git Diff 与在线 DCC 状态"
              onClick={() => void refreshLiveDccsAndFiles()}
              className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <RefreshCw size={12.5} />
            </button>
          </div>

          <div className="space-y-1.5">
            {(() => {
              const gitDiffFiles = Array.isArray(gitDiff?.files) ? gitDiff.files : [];
              return (
                <>
                  <div className="text-[11.5px] font-medium text-[var(--dcc-muted)]">
                    {t('rightPane.changedFilesHeader', { count: gitDiffFiles.length })}
                  </div>

                  {gitDiffFiles.length === 0 ? (
                    <div className="rounded-[12px] border border-dashed border-[var(--dcc-divider)] p-6 text-center text-[12px] text-[var(--dcc-muted)]">
                      {t('rightPane.noGitChanges')}
                    </div>
                  ) : (
                    <div className="space-y-1">
                      {gitDiffFiles.slice(0, 32).map((file) => (
                  <button
                    key={file.relativePath}
                    type="button"
                    onClick={() =>
                      void openFileInRightPane(file.fullPath, file.relativePath.split('/').pop())
                    }
                    className="flex w-full items-center justify-between gap-2 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2 text-left text-[12px] transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="w-4 shrink-0 font-mono-tabular text-[10.5px] font-semibold text-[var(--dcc-link)]">
                        {file.status}
                      </span>
                      <span className="truncate font-mono-tabular text-[var(--dcc-text)]">
                        {file.relativePath}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono-tabular text-[11px]">
                      {file.added > 0 && (
                        <span className="text-[var(--dcc-connected)]">+{file.added} </span>
                      )}
                      {file.removed > 0 && (
                        <span className="text-[var(--dcc-failed)]">-{file.removed}</span>
                      )}
                    </span>
                  </button>
                ))}
                    </div>
                  )}
                </>
              );
            })()}
          </div>

          {gitDiff?.patchPreview && (
            <div className="overflow-hidden rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-code-block)]">
              <div className="border-b border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-3 py-1.5 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                git diff (live workspace)
              </div>
              <pre className="max-h-[340px] overflow-auto p-3 font-mono-tabular text-[11.5px] leading-[1.55]">
                {gitDiff.patchPreview
                  .split('\n')
                  .slice(0, 120)
                  .map((line, i) => {
                    const cls =
                      line.startsWith('+') && !line.startsWith('+++')
                        ? 'bg-[color-mix(in_srgb,var(--dcc-connected)_10%,transparent)] text-[var(--dcc-connected)]'
                        : line.startsWith('-') && !line.startsWith('---')
                          ? 'bg-[color-mix(in_srgb,var(--dcc-failed)_10%,transparent)] text-[var(--dcc-failed)]'
                          : line.startsWith('@@')
                            ? 'text-[var(--dcc-link)]'
                            : 'text-[var(--dcc-secondary)]';
                    return (
                      <div key={i} className={`px-1 ${cls}`}>
                        {line || ' '}
                      </div>
                    );
                  })}
              </pre>
            </div>
          )}
        </div>
      )}

      {/* TAB KIND: Real Workspace File & CSV Data Table Viewer (`code`) */}
      {activeTab.kind === 'code' && (
        <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)]">
          <div className="dcc-file-toolbar flex min-h-[38px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 text-[11.5px]">
            <h2 ref={fileHeading} tabIndex={-1} className="flex min-w-0 items-center gap-1.5 rounded font-mono-tabular text-[var(--dcc-secondary)]">
              <FileCode2 size={13} className="shrink-0 text-[var(--dcc-link)]" />
              <span className="min-w-0 truncate">
                {activeLoadedFile?.readOnly ? activeLoadedFile.name : activeLoadedFile?.path || activeTab.filePath}
              </span>
            </h2>

            {activeLoadedFile && (
              <div className="flex shrink-0 items-center gap-1.5">
                {/\.(csv|tsv)$/i.test(activeLoadedFile.name) && (
                  <button
                    type="button"
                    onClick={() => setCsvRawMode((v) => !v)}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                  >
                    <Table size={11.5} />
                    <span>{csvRawMode ? '表格视图' : '源码'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const item = workspaceFiles.find(file => file.path === activeLoadedFile.path);
                    void attachWorkspaceFile(item ?? {
                      ...activeLoadedFile, relativePath: activeLoadedFile.name, source: 'workspace',
                    });
                    onMobileClose?.();
                  }}
                  className="shrink-0 whitespace-nowrap rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                >
                  {t('rightPane.attachToChat')}
                </button>
                <button
                  type="button"
                  onClick={() => void copyFileContent(activeLoadedFile.content)}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                >
                  {copiedCode ? <Check size={11.5} /> : <Copy size={11.5} />}
                  <span>{t('rightPane.copyBtn')}</span>
                </button>
              </div>
            )}
          </div>

          {activeLoadedFile && /\.(csv|tsv)$/i.test(activeLoadedFile.name) && !csvRawMode ? (
            <div className="flex-1 overflow-auto bg-[var(--dcc-canvas)] p-4">
              {(() => {
                const delim = activeLoadedFile.name.toLowerCase().endsWith('.tsv') ? '\t' : ',';
                const rows = activeLoadedFile.content
                  .split(/\r?\n/)
                  .filter((l) => l.trim().length > 0)
                  .slice(0, 200)
                  .map((line) => line.split(delim));
                const headers = rows[0] ?? [];
                const bodyRows = rows.slice(1);
                return (
                  <div className="overflow-x-auto rounded-[11px] border border-[var(--dcc-card-border)]">
                    <table className="w-full border-collapse text-left font-mono-tabular text-[12px]">
                      <thead className="border-b border-[var(--dcc-divider)] bg-[var(--dcc-card)] text-[11px] text-[var(--dcc-secondary)]">
                        <tr>
                          {headers.map((h, i) => (
                            <th key={i} className="px-3 py-2 font-semibold">
                              {h.replace(/^"|"$/g, '')}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--dcc-divider)]">
                        {bodyRows.map((r, ri) => (
                          <tr key={ri} className="hover:bg-[var(--dcc-hover)]">
                            {r.map((cell, ci) => (
                              <td key={ci} className="px-3 py-1.5 text-[var(--dcc-text)]">
                                {cell.replace(/^"|"$/g, '')}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              })()}
            </div>
          ) : (
            <div className="flex-1 overflow-auto bg-[var(--dcc-code-block)] p-3 font-mono-tabular text-[12px] leading-[1.62]">
              {activeLoadedFile ? (
                activeLoadedFile.content.split('\n').map((line, idx) => (
                  <div key={idx} className="flex hover:bg-[var(--dcc-hover)]">
                    <span className="w-10 shrink-0 pr-3 text-right text-[var(--dcc-subtle)] select-none">
                      {idx + 1}
                    </span>
                    <span className="whitespace-pre text-[var(--dcc-text)]">{line || ' '}</span>
                  </div>
                ))
              ) : (
                <div className="p-4 text-[var(--dcc-muted)]">Loading file…</div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB KIND: Magpie-Compatible Interactive Artifacts & Gateway `#3069` Review Ledger (`artifact`) */}
      {activeTab.kind === 'artifact' && (
        <Suspense fallback={<RightPanelLoadingFallback label="正在加载交互式 Artifact 面板…" />}>
          <LazyMagpieArtifactSurface
            key={JSON.stringify([activeTab.id, activeTab.artifactId, activeTab.gatewayReviewId])}
            pendingSubmissions={pendingArtifactSubmissions.current}
            initialArtifactId={activeTab.artifactId}
            initialGatewayReviewId={activeTab.gatewayReviewId}
            agentDisplayName={runtimeConfig?.agentName || 'DCC Buddy'}
            onOpenTopLevelUrl={(url, title) => openBrowserTab(url, title)}
            onOpenAssetUrl={(url, title) => void openFileInRightPane(url, title)}
            captureFeedbackRecipient={() => {
              const before = useWorkbenchStore.getState();
              const threadId = before.activeThreadId;
              if (!threadId || !before.threads.some(thread => thread.id === threadId)) return;
              const stillOwnsDraft = captureDraftGuard(before);
              const revision = before.composerRevision[threadId] ?? 0;
              return feedback => {
                const now = useWorkbenchStore.getState();
                if (!stillOwnsDraft(now) || (now.composerRevision[threadId] ?? 0) !== revision ||
                    now.composerText !== before.composerText) return;
                now.setComposerText(before.composerText ? before.composerText + '\n\n' + feedback : feedback);
                useWorkbenchStore.setState({ railView: 'home' });
                now.showToast('已将评审批注填入对话主脑输入框');
              };
            }}
          />
        </Suspense>
      )}

      {/* TAB KIND: Standard Full-Kernel Built-in Browser (`browser`) */}
      {activeTab.kind === 'browser' && (
        <Suspense fallback={<RightPanelLoadingFallback label="正在加载内置浏览器容器…" />}>
          <LazyStandardBrowserSurface
            tab={activeTab}
            anyModalOpen={anyModalOpen}
            onOpenLightbox={(url) => setLightboxImageUrl(url)}
          />
        </Suspense>
      )}

      <FloatingLinkContextMenu menu={ctxMenu} onClose={() => setCtxMenu(null)} />
    </aside>
  );
}
