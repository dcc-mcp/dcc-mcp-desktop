import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  ArrowRight,
  Bold,
  BookOpen,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  Download,
  Eye,
  ExternalLink,
  FileCode2,
  FileText,
  Film,
  FolderOpen,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Globe,
  Italic,
  KeyRound,
  List,
  ListOrdered,
  Maximize2,
  Minimize2,
  MonitorPlay,
  MousePointerClick,
  PanelRightClose,
  Pause,
  Pencil,
  Play,
  Plus,
  Presentation,
  RefreshCw,
  Repeat,
  RotateCw,
  Save,
  Search,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Table,
  TerminalSquare,
  X,
} from 'lucide-react';
import { cuemeshClient } from '../../api/cuemeshClient';
import {
  type BrowserAuthLiveStatus,
  embeddedBrowserAction,
  fetchBrowserAuthLiveStatus,
  isTauriRuntime,
  launchSharedCdpBrowser,
  LIVE_BRIDGE_HTTP,
  openExternalUrl,
  syncEmbeddedBrowser,
} from '../../api/workbenchCommands';
import { DccBrandLogo } from '../../components/DccBrandLogo';
import {
  FloatingLinkContextMenu,
  resolvePreviewableImageUrl,
  resolvePreviewableMediaUrl,
  RichMarkdown,
  type LinkContextMenuState,
} from '../../components/RichMarkdown';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { DccLiveFramePayload, RightTab, WebReaderPayload } from '../../types/workbench';

const LazyUniversalAssetViewport = lazy(() =>
  import('../../components/UniversalAssetViewport').then((m) => ({
    default: m.UniversalAssetViewport,
  })),
);

function DccLiveViewportSurface({ tab }: { tab: RightTab }) {
  const {
    instances,
    openDccLiveViewportTab,
    snapLocalDccWindow,
    showToast,
  } = useWorkbenchStore();

  const targetDcc = (tab.dccApp || instances[0]?.dccApp || 'maya').toLowerCase();
  const [frame, setFrame] = useState<DccLiveFramePayload | null>(null);
  const [streaming, setStreaming] = useState(true);
  const [loading, setLoading] = useState(true);

  const dccChoices = useMemo(() => {
    const base = ['maya', 'blender', 'houdini', 'unreal', 'krita'];
    for (const inst of instances) {
      const k = inst.dccApp.toLowerCase();
      if (!base.includes(k)) base.unshift(k);
    }
    return base;
  }, [instances]);

  const fetchFrame = async () => {
    const data = await cuemeshClient.getDccLiveFrame(targetDcc);
    setFrame(data);
    setLoading(false);
  };

  useEffect(() => {
    setLoading(true);
    void fetchFrame();
    if (!streaming) return;
    const timer = window.setInterval(() => {
      void fetchFrame();
    }, 1800);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetDcc, streaming]);

  const handleCaptureToChat = () => {
    if (!frame?.frameUrl) return;
    const dataUrl = frame.frameUrl;
    const base64Data = dataUrl.startsWith('data:') && dataUrl.includes(',')
      ? dataUrl.split(',')[1]
      : '';
    const label = `${targetDcc}_live_viewport_${Date.now().toString(36)}.jpg`;
    useWorkbenchStore.setState((s) => ({
      pendingImages: [
        ...s.pendingImages,
        {
          id: `img_dcc_${Date.now()}`,
          name: label,
          mimeType: 'image/jpeg',
          dataUrl,
          base64Data,
          kind: 'viewport',
        },
      ],
      railView: 'home',
    }));
    showToast(`已截取 ${targetDcc.toUpperCase()} 当前视口画面到输入框`);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#111216]">
      <div className="flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 text-[11.5px] select-none">
        <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
          {dccChoices.map((dccKey) => {
            const active = dccKey === targetDcc;
            const online = instances.some((i) => i.dccApp.toLowerCase() === dccKey && i.online);
            return (
              <button
                key={dccKey}
                type="button"
                onClick={() => openDccLiveViewportTab(dccKey)}
                className={`inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11px] transition-colors ${
                  active
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'border-transparent text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-secondary)]'
                }`}
              >
                <DccBrandLogo dccApp={dccKey} size={12} />
                <span className="capitalize">{dccKey}</span>
                {online && <span className="h-1.5 w-1.5 rounded-full bg-[#22c55e]" />}
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setStreaming((v) => !v)}
            title={streaming ? '暂停 DWM 实时画面流' : '开启 DWM 实时画面流'}
            className={`inline-flex h-[26px] items-center gap-1 rounded-[7px] border px-2 text-[10.5px] ${
              streaming
                ? 'border-[#22c55e]/40 bg-[#22c55e]/10 text-[#22c55e]'
                : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)]'
            }`}
          >
            {streaming ? <Pause size={10.5} /> : <Play size={10.5} />}
            <span>{streaming ? 'LIVE' : '已暂停'}</span>
          </button>

          <button
            type="button"
            onClick={() => void snapLocalDccWindow(targetDcc, 'snap-side-by-side')}
            title="将本机 DCC 原生窗口磁吸分屏至屏幕右侧 62%，享受 0.0ms 原生键鼠与压感手感（不侵入 DCC 进程）"
            className="inline-flex h-[26px] items-center gap-1 rounded-[7px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
          >
            <Columns2 size={11.5} />
            <span>磁吸分屏 (0ms 原生)</span>
          </button>

          <button
            type="button"
            onClick={() => void snapLocalDccWindow(targetDcc, 'focus-dcc')}
            title="唤起目标 DCC 原生窗口至前台"
            className="grid h-[26px] w-[26px] place-items-center rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
          >
            <ExternalLink size={11.5} />
          </button>

          {frame?.frameUrl && (
            <button
              type="button"
              onClick={handleCaptureToChat}
              className="inline-flex h-[26px] items-center gap-1 rounded-[7px] bg-[var(--dcc-send-bg)] px-2.5 text-[11px] font-medium text-[var(--dcc-send-fg)]"
            >
              <Camera size={11.5} />
              <span>截帧对话</span>
            </button>
          )}
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto p-4">
        {loading && !frame ? (
          <div className="text-[12.5px] text-white/70">
            正在通过非侵入 DWM 通道连接 {targetDcc.toUpperCase()} 窗口视口…
          </div>
        ) : frame?.frameUrl ? (
          <>
            <img
              src={frame.frameUrl}
              alt={frame.windowTitle || targetDcc}
              className="max-h-full max-w-full rounded-[11px] border border-white/10 bg-[#181920] object-contain shadow-2xl"
            />
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-3 text-[11px] text-white/65">
              <span className="font-mono-tabular">
                {frame.source === 'win32_dwm'
                  ? `● DWM 非侵入实时窗口流 · ${frame.windowTitle} (PID ${frame.pid})`
                  : `○ 当前本机未打开 ${targetDcc.toUpperCase()} 前台窗口 · 展示最近视口快照 (${frame.snapshotName || 'latest'})`}
              </span>
              <span className="text-white/45">
                零 SetParent 句柄注入 · DCC 崩溃风险 0% · 支持后续无缝切换远端 WebRTC 云节点
              </span>
            </div>
          </>
        ) : (
          <div className="max-w-[380px] space-y-2 rounded-[13px] border border-white/10 bg-[#181920] p-5 text-center text-[12.5px] text-white/80">
            <div className="font-semibold">{targetDcc.toUpperCase()} 尚未启动前台窗口</div>
            <div className="text-[11.5px] text-white/55">
              启动 {targetDcc.toUpperCase()} 后，此处将自动通过 Windows DWM 非侵入采集实时视口画面，也可点击右上角「磁吸分屏」一键并排操作。
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function getPersonalDocHeaderNote(fileName: string, agentName: string): string | null {
  const upper = fileName.toUpperCase();
  if (upper === 'IDENTITY.MD') {
    return `About this file. This is how ${agentName} describes itself. It records the name you gave ${agentName}, its character, and how it comes across. ${agentName} reads it at the start of each conversation so it stays consistent, and updates it when the two of you change these things together. You can edit it at any time. This note is not part of the file.`;
  }
  if (upper === 'SOUL.MD') {
    return `About this file. This is ${agentName}'s operating philosophy, tone, and craft boundaries across your DCC creative pipeline. ${agentName} loads it in Layer 1 of every turn. Edit with care. This note is not part of the file.`;
  }
  if (upper === 'MEMORY.MD') {
    return `About this file. This is ${agentName}'s curated long-term memory. It holds durable facts, studio conventions, and preferences ${agentName} has gathered across conversations over time. ${agentName} reads it at the start of each turn, and idle sleep-consolidation keeps it tidy. You can edit anything here, or ask ${agentName} to forget something. This note is not part of the file.`;
  }
  if (upper === 'HEARTBEAT.MD') {
    return `About this file. This checklist drives ${agentName}'s proactive background worker in CueMesh. On scheduled or manual pulses, ${agentName} reviews live DCC state and active tasks against these rules. This note is not part of the file.`;
  }
  return null;
}

function rewriteRelativeReaderMarkdownUrls(markdown: string, baseUrl: string): string {
  if (!markdown || !baseUrl) return markdown;
  return markdown.replace(/(!?\[[^\]]*\]\()([^)\s]+)(\))/g, (full, prefix, rawHref, suffix) => {
    const trimmed = String(rawHref).trim();
    if (
      !trimmed ||
      /^(https?:|data:|mailto:|dcc:|file:|#)/i.test(trimmed)
    ) {
      return full;
    }
    try {
      const abs = new URL(trimmed, baseUrl).href;
      return `${prefix}${abs}${suffix}`;
    } catch {
      return full;
    }
  });
}

function RightMarkdownEditorSurface({ tab }: { tab: RightTab }) {
  const {
    runtimeConfig,
    refreshPersonalMemory,
    refreshTraceLogs,
    traceLogCategory,
    openFileInRightPane,
    openBrowserTab,
    openMediaInRightPane,
    triggerDccDeepLink,
    setLightboxImageUrl,
    showToast,
  } = useWorkbenchStore();

  const [draft, setDraft] = useState(tab.markdown || '');
  const [savedBaseline, setSavedBaseline] = useState(tab.markdown || '');
  const [expectedHash, setExpectedHash] = useState(tab.editorHash || '');
  const [mode, setMode] = useState<'split' | 'edit' | 'preview'>(
    tab.editorScope === 'workspace' ? 'preview' : 'split',
  );
  const [saving, setSaving] = useState(false);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setDraft(tab.markdown || '');
    setSavedBaseline(tab.markdown || '');
    setExpectedHash(tab.editorHash || '');
    setMode(tab.editorScope === 'workspace' ? 'preview' : 'split');
  }, [tab.id, tab.editorPath, tab.editorScope, tab.markdown, tab.editorHash]);

  const isDirty = draft !== savedBaseline;
  const agentName = runtimeConfig?.agentName || 'Voxy';
  const headerNote = getPersonalDocHeaderNote(tab.title, agentName);

  const applyWrap = (before: string, after = '') => {
    const el = editorRef.current;
    if (!el) {
      setDraft((d) => `${d}${before}${after}`);
      return;
    }
    const start = el.selectionStart ?? draft.length;
    const end = el.selectionEnd ?? draft.length;
    const selected = draft.slice(start, end) || 'text';
    const next = `${draft.slice(0, start)}${before}${selected}${after}${draft.slice(end)}`;
    setDraft(next);
    window.setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + before.length, start + before.length + selected.length);
    }, 10);
  };

  const applyLinePrefix = (prefix: string) => {
    const el = editorRef.current;
    if (!el) {
      setDraft((d) => `${d}\n${prefix}`);
      return;
    }
    const start = el.selectionStart ?? draft.length;
    const lineStart = draft.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const next = `${draft.slice(0, lineStart)}${prefix}${draft.slice(lineStart)}`;
    setDraft(next);
    window.setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length);
    }, 10);
  };

  const handleSave = async () => {
    if (!tab.editorPath || saving) return;
    setSaving(true);
    try {
      if (tab.editorScope === 'personal-memory') {
        const res = await cuemeshClient.writePersonalMemoryFile({
          agentId: 'voxy-lead',
          path: tab.editorPath,
          content: draft,
          expectedHash: expectedHash || undefined,
        });
        setExpectedHash(res.hash);
        await refreshPersonalMemory();
      } else {
        await cuemeshClient.saveWorkspaceFile(tab.editorPath, draft);
      }
      setSavedBaseline(draft);
      useWorkbenchStore.setState((s) => ({
        rightTabs: s.rightTabs.map((t) =>
          t.id === tab.id ? { ...t, markdown: draft, editorHash: expectedHash } : t,
        ),
      }));
      void cuemeshClient.postTraceLog({
        category: 'memory',
        action: 'memory.file_edited',
        summary: `Saved ${tab.title} (${tab.editorScope || 'workspace'}, ${draft.length} chars)`,
        data: { path: tab.editorPath, scope: tab.editorScope, bytes: draft.length },
      });
      void refreshTraceLogs(traceLogCategory);
      showToast(`✓ 已保存 ${tab.title}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)]">
      {/* OpenMausBot / Muse Style Formatting & Mode Header (`media_1796618277390_bd959bb5.png`) */}
      <div className="flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3.5 text-[12px] select-none">
        <div className="flex min-w-0 items-center gap-2">
          <FileText size={13.5} className="shrink-0 text-[var(--dcc-secondary)]" />
          <span className="truncate font-semibold text-[var(--dcc-text)]">{tab.title}</span>
          <span
            className={`shrink-0 font-mono-tabular text-[10.5px] ${
              isDirty ? 'text-[#f59e0b]' : 'text-[var(--dcc-muted)]'
            }`}
          >
            {isDirty ? '● 未保存' : '已同步'}
          </span>
        </div>

        {/* Center Formatting Controls */}
        <div className="flex items-center gap-0.5 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-1 py-0.5 text-[var(--dcc-secondary)]">
          <button
            type="button"
            title="加粗 (Bold)"
            onClick={() => applyWrap('**', '**')}
            className="grid h-6 w-6 place-items-center rounded hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <Bold size={12.5} />
          </button>
          <button
            type="button"
            title="斜体 (Italic)"
            onClick={() => applyWrap('*', '*')}
            className="grid h-6 w-6 place-items-center rounded hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <Italic size={12.5} />
          </button>
          <span className="mx-0.5 h-3.5 w-[1px] bg-[var(--dcc-divider)]" />
          {(['H1', 'H2', 'H3'] as const).map((h, idx) => (
            <button
              key={h}
              type="button"
              onClick={() => applyLinePrefix(`${'#'.repeat(idx + 1)} `)}
              className="h-6 rounded px-1.5 font-mono-tabular text-[11px] font-semibold hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              {h}
            </button>
          ))}
          <span className="mx-0.5 h-3.5 w-[1px] bg-[var(--dcc-divider)]" />
          <button
            type="button"
            title="无序列表"
            onClick={() => applyLinePrefix('- ')}
            className="grid h-6 w-6 place-items-center rounded hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <List size={13} />
          </button>
          <button
            type="button"
            title="有序列表"
            onClick={() => applyLinePrefix('1. ')}
            className="grid h-6 w-6 place-items-center rounded hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <ListOrdered size={13} />
          </button>
        </div>

        {/* Mode & Save Actions */}
        <div className="flex shrink-0 items-center gap-1.5">
          <div className="flex items-center rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-0.5 text-[11px]">
            {(
              [
                { id: 'edit' as const, label: '编辑', icon: Pencil },
                { id: 'split' as const, label: '对照', icon: FileText },
                { id: 'preview' as const, label: '阅读', icon: Eye },
              ] as const
            ).map((m) => {
              const active = mode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMode(m.id)}
                  className={`rounded-[5px] px-2 py-0.5 transition-colors ${
                    active
                      ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={saving || !isDirty}
            onClick={() => void handleSave()}
            className={`inline-flex h-[27px] items-center gap-1 rounded-[7px] px-2.5 text-[11.5px] font-medium transition-opacity ${
              isDirty
                ? 'bg-[var(--dcc-send-bg)] text-[var(--dcc-send-fg)] hover:opacity-90'
                : 'border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)]'
            }`}
          >
            <Save size={12} />
            <span>{saving ? '保存中…' : '保存'}</span>
          </button>
        </div>
      </div>

      {/* Document Body */}
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[720px] space-y-5">
          {headerNote && (
            <div className="border-l-2 border-[var(--dcc-border-strong)] pl-4 text-[12.8px] italic leading-[1.62] text-[var(--dcc-secondary)]">
              <strong className="font-semibold text-[var(--dcc-text)]">About this file.</strong>{' '}
              {headerNote.replace(/^About this file\.\s*/i, '')}
            </div>
          )}

          {mode === 'edit' && (
            <textarea
              ref={editorRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault();
                  void handleSave();
                }
              }}
              spellCheck={false}
              className="min-h-[480px] w-full resize-y rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4 font-mono-tabular text-[13px] leading-[1.68] text-[var(--dcc-text)] outline-none focus:border-[var(--dcc-focus-border)]"
            />
          )}

          {mode === 'preview' && (
            <div className="rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-5 py-4">
              <RichMarkdown
                content={draft}
                onOpenFile={(fp) => void openFileInRightPane(fp)}
                onOpenWebLink={(url, label) => openBrowserTab(url, label)}
                onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
                onZoomImage={(url) => setLightboxImageUrl(url)}
                onPinImageToBrowser={(url, title) => {
                  const media = resolvePreviewableMediaUrl(url);
                  openMediaInRightPane(url, title, media?.kind || 'image');
                }}
              />
            </div>
          )}

          {mode === 'split' && (
            <div className="space-y-4">
              <textarea
                ref={editorRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    void handleSave();
                  }
                }}
                spellCheck={false}
                rows={11}
                className="w-full resize-y rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3.5 font-mono-tabular text-[12.8px] leading-[1.64] text-[var(--dcc-text)] outline-none focus:border-[var(--dcc-focus-border)]"
              />
              <div className="rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-5 py-4">
                <RichMarkdown
                  content={draft}
                  onOpenFile={(fp) => void openFileInRightPane(fp)}
                  onOpenWebLink={(url, label) => openBrowserTab(url, label)}
                  onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
                  onZoomImage={(url) => setLightboxImageUrl(url)}
                  onPinImageToBrowser={(url, title) => {
                    const media = resolvePreviewableMediaUrl(url);
                    openMediaInRightPane(url, title, media?.kind || 'image');
                  }}
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function RightMultiTabPane({
  widthRatio,
  widthPx,
  maxWidthPx,
  fillOverlay = false,
}: {
  widthRatio?: number;
  widthPx?: number;
  maxWidthPx?: number;
  fillOverlay?: boolean;
}) {
  const { t } = useTranslation();
  const {
    rightPaneCollapsed,
    toggleRightPane,
    rightTabs,
    activeRightTabId,
    browserAddressInput,
    runtimeConfig,
    gitDiff,
    loadedFiles,
    workspaceFiles,
    sceneOutlinerObjects,
    sceneOutlinerDcc,
    specialistModalOpen,
    botDrawerAgentId,
    filePickerOpen,
    selectRightTab,
    closeRightTab,
    openFileInRightPane,
    openMediaInRightPane,
    openDccLiveViewportTab,
    openBrowserTab,
    openNewLauncherTab,
    openSlideshowTab,
    captureBrowserImageToChat,
    setLightboxImageUrl,
    setFilePickerOpen,
    navigateActiveBrowserTab,
    setBrowserAddressInput,
    attachWorkspaceFile,
    refreshLiveDccsAndFiles,
    saveRuntimeConfig,
    triggerDccDeepLink,
    setQuotedSelection,
    setComposerText,
    showToast,
  } = useWorkbenchStore();

  const [copiedCode, setCopiedCode] = useState(false);
  const [iframeTick, setIframeTick] = useState(0);
  const [expandedWide, setExpandedWide] = useState(false);
  const [addressFocused, setAddressFocused] = useState(false);
  const [launcherQuery, setLauncherQuery] = useState('');
  const [slideIdx, setSlideIdx] = useState(0);
  const [readerCache, setReaderCache] = useState<Record<string, WebReaderPayload>>({});
  const [readerLoading, setReaderLoading] = useState(false);
  const [forceIframeMode, setForceIframeMode] = useState<'auto' | 'reader' | 'iframe'>('auto');
  const [ctxMenu, setCtxMenu] = useState<LinkContextMenuState | null>(null);
  const [authPopoverOpen, setAuthPopoverOpen] = useState(false);
  const [authStatus, setAuthStatus] = useState<BrowserAuthLiveStatus | null>(null);
  const [csvRawMode, setCsvRawMode] = useState(false);
  const [videoLoop, setVideoLoop] = useState(true);
  const [videoSpeed, setVideoSpeed] = useState<number>(1);
  const [videoFrame, setVideoFrame] = useState<number>(1);
  const mediaVideoRef = useRef<HTMLVideoElement | null>(null);
  const browserContainerRef = useRef<HTMLDivElement | null>(null);

  const activeTab = rightTabs.find((tab) => tab.id === activeRightTabId) ?? rightTabs[0];
  const activeLoadedFile =
    (activeTab?.kind === 'code' || activeTab?.kind === 'asset') && activeTab.filePath
      ? loadedFiles[activeTab.filePath]
      : null;
  const activeBrowserUrl =
    activeTab?.kind === 'browser'
      ? activeTab.url || 'http://127.0.0.1:7474/api/v1/runtime'
      : '';

  const isVideoUrl = Boolean(
    activeBrowserUrl &&
      (/\.(mp4|webm|mov)(\?.*)?$/i.test(activeBrowserUrl) ||
        (activeBrowserUrl.includes('/api/media?') &&
          /\.(mp4|webm|mov)(?:$|&)/i.test(decodeURIComponent(activeBrowserUrl)))),
  );

  const isImageUrl = Boolean(
    activeBrowserUrl &&
      !isVideoUrl &&
      (/\.(png|jpe?g|webp|gif|svg)(\?.*)?$/i.test(activeBrowserUrl) ||
        activeBrowserUrl.includes('/api/image-preview?') ||
        activeBrowserUrl.includes('/api/media?')),
  );

  const isLoopbackUrl = Boolean(
    activeBrowserUrl &&
      /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?/i.test(activeBrowserUrl),
  );

  // Fetch reader representation for non-image HTTP(S) URLs so sites with X-Frame-Options: DENY render cleanly!
  useEffect(() => {
    setForceIframeMode('auto');
    if (
      rightPaneCollapsed ||
      activeTab?.kind !== 'browser' ||
      !activeBrowserUrl ||
      isImageUrl ||
      isVideoUrl
    ) {
      return;
    }
    if (readerCache[activeBrowserUrl]) return;

    let cancelled = false;
    setReaderLoading(true);
    cuemeshClient
      .fetchWebReader(activeBrowserUrl)
      .then((payload) => {
        if (cancelled) return;
        setReaderCache((prev) => ({ ...prev, [activeBrowserUrl]: payload }));
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setReaderLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeBrowserUrl, activeTab?.kind, isImageUrl, readerCache, rightPaneCollapsed, iframeTick]);

  const activeReader = activeBrowserUrl ? readerCache[activeBrowserUrl] : undefined;
  const showReaderInsteadOfIframe = useMemo(() => {
    if (isImageUrl || isVideoUrl) return false;
    if (forceIframeMode === 'reader') return true;
    if (forceIframeMode === 'iframe') return false;
    if (isLoopbackUrl) return false;
    // In Tauri Desktop, mount the REAL native WebView2 (`~/.dcc-buddy/browser-profile`) by default — zero X-Frame-Options limits & persistent login cookies!
    if (isTauriRuntime()) return false;
    // In Web Mode, show Codex-grade structured PR/Issue/Repo view for GitHub entities by default; for other sites use full HTML/CSS Web Proxy iframe!
    if (activeReader?.githubEntity) return true;
    return false;
  }, [activeReader, forceIframeMode, isImageUrl, isVideoUrl, isLoopbackUrl]);

  useEffect(() => {
    if (!authPopoverOpen) return;
    void fetchBrowserAuthLiveStatus().then(setAuthStatus);
  }, [authPopoverOpen]);

  const displayAddressValue = useMemo(() => {
    if (addressFocused) return browserAddressInput;
    return browserAddressInput.replace(/^https?:\/\//i, '').replace(/\/$/, '');
  }, [addressFocused, browserAddressInput]);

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
    return {
      files: workspaceFiles
        .filter(
          (f) => f.name.toLowerCase().includes(q) || f.relativePath.toLowerCase().includes(q),
        )
        .slice(0, 6),
      objects: sceneOutlinerObjects
        .filter((o) => o.name.toLowerCase().includes(q) || o.path.toLowerCase().includes(q))
        .slice(0, 5),
    };
  }, [launcherQuery, workspaceFiles, sceneOutlinerObjects]);

  const anyModalOpen = Boolean(
    specialistModalOpen || botDrawerAgentId || filePickerOpen || authPopoverOpen,
  );
  const shouldShowNativeWebview = Boolean(
    isTauriRuntime() &&
      !rightPaneCollapsed &&
      activeTab?.kind === 'browser' &&
      !isImageUrl &&
      !isVideoUrl &&
      !showReaderInsteadOfIframe &&
      !anyModalOpen &&
      activeBrowserUrl,
  );

  useEffect(() => {
    if (!isTauriRuntime()) return;

    const pushBounds = () => {
      const el = browserContainerRef.current;
      if (!el || !shouldShowNativeWebview) {
        void syncEmbeddedBrowser({
          url: activeBrowserUrl || 'about:blank',
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          visible: false,
        });
        return;
      }
      const rect = el.getBoundingClientRect();
      void syncEmbeddedBrowser({
        url: activeBrowserUrl,
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.max(0, Math.round(rect.width)),
        height: Math.max(0, Math.round(rect.height)),
        visible: rect.width > 40 && rect.height > 40,
      });
    };

    pushBounds();
    const ro = new ResizeObserver(() => pushBounds());
    if (browserContainerRef.current) {
      ro.observe(browserContainerRef.current);
    }
    window.addEventListener('resize', pushBounds);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', pushBounds);
      void syncEmbeddedBrowser({
        url: activeBrowserUrl || 'about:blank',
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        visible: false,
      });
    };
  }, [
    shouldShowNativeWebview,
    activeBrowserUrl,
    rightPaneCollapsed,
    expandedWide,
    widthRatio,
    widthPx,
  ]);

  if (rightPaneCollapsed || !activeTab) {
    return null;
  }

  const copyFileContent = async (text: string) => {
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setCopiedCode(true);
    showToast(t('toast.copied'));
    window.setTimeout(() => setCopiedCode(false), 1400);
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
    if (
      /^https?:\/\//i.test(raw) ||
      /^127\.0\.0\.1|^localhost/i.test(raw) ||
      /^[a-z0-9-]+\.[a-z]{2,}/i.test(raw)
    ) {
      const normalized = /^https?:\/\//i.test(raw)
        ? raw
        : raw.startsWith('127.0.0.1') || raw.startsWith('localhost')
          ? `http://${raw}`
          : `https://${raw}`;
      openBrowserTab(normalized, raw.replace(/^https?:\/\//i, '').slice(0, 24));
      setLauncherQuery('');
      return;
    }
    if (launcherMatches.files[0]) {
      void openFileInRightPane(launcherMatches.files[0].path, launcherMatches.files[0].name);
      setLauncherQuery('');
    }
  };

  const handleDownloadActiveUrl = () => {
    if (!activeBrowserUrl) return;
    const a = document.createElement('a');
    a.href = activeBrowserUrl;
    a.download = activeBrowserUrl.split('?')[0].split('/').pop() || 'artifact';
    a.target = '_blank';
    a.rel = 'noreferrer';
    a.click();
  };

  const baseWidthStyle: React.CSSProperties = fillOverlay
    ? { width: '100%', height: '100%', minWidth: 0 }
    : expandedWide
      ? { width: '58%', minWidth: 360 }
      : widthPx
        ? { width: `${widthPx}px`, minWidth: 300 }
        : typeof widthRatio === 'number'
          ? { width: `${(widthRatio * 100).toFixed(1)}%`, minWidth: 320 }
          : { width: '46%', minWidth: 340 };

  const widthStyle: React.CSSProperties =
    !fillOverlay && typeof maxWidthPx === 'number'
      ? { ...baseWidthStyle, maxWidth: `${maxWidthPx}px` }
      : baseWidthStyle;

  const stepVideoFrame = (deltaFrames: number) => {
    const vid = mediaVideoRef.current;
    if (!vid) return;
    vid.pause();
    const fps = 24;
    const nextTime = Math.max(
      0,
      Math.min(vid.duration || 999, vid.currentTime + deltaFrames / fps),
    );
    vid.currentTime = nextTime;
    setVideoFrame(Math.max(1, Math.round(nextTime * fps) + 1));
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
      const base64Data = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
      const frameLabel = `${(activeTab.title || 'video').replace(/\.[^.]+$/, '')}_frame_${String(
        videoFrame,
      ).padStart(3, '0')}.png`;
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
      showToast(`已截取第 ${videoFrame} 帧「${frameLabel}」加入输入框`);
    } catch {
      void captureBrowserImageToChat(activeTab.url || '', activeTab.title);
    }
  };

  return (
    <aside
      style={widthStyle}
      className="flex h-full min-w-0 shrink-0 flex-col overflow-hidden bg-[var(--dcc-pane)] text-[var(--dcc-text)]"
    >
      {/* Clean Multi-Tab Header Bar (100% Theme-Clean Tokens + Right-Click Support) */}
      <div className="flex h-[42px] shrink-0 items-center justify-between gap-1 border-b border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] px-2.5 select-none">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
          {rightTabs.map((tab) => {
            const active = tab.id === activeTab?.id;
            return (
              <div
                key={tab.id}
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
                className={`group flex h-[28px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] border px-2.5 text-[11.5px] transition-colors ${
                  active
                    ? 'border-[var(--dcc-card-border)] bg-[var(--dcc-tab-active)] font-medium text-[var(--dcc-text)]'
                    : 'border-transparent text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-secondary)]'
                }`}
              >
                {tab.kind === 'diff' ? (
                  <span className="font-mono-tabular text-[11px]">
                    <span className="text-[#16a34a] dark:text-[#22c55e]">+{gitDiff.totalAdded}</span>{' '}
                    <span className="text-[#dc2626] dark:text-[#f87171]">-{gitDiff.totalRemoved}</span>
                  </span>
                ) : (
                  <span className="max-w-[148px] truncate">{tab.title}</span>
                )}
                {rightTabs.length > 1 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeRightTab(tab.id);
                    }}
                    className="rounded p-0.5 text-[var(--dcc-muted)] opacity-60 hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] group-hover:opacity-100"
                  >
                    <X size={10.5} />
                  </button>
                )}
              </div>
            );
          })}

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
            onClick={() => setExpandedWide((v) => !v)}
            className="grid h-[26px] w-[26px] place-items-center rounded-md hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            title={expandedWide ? '恢复标准宽度' : '拓宽右侧内置容器'}
          >
            {expandedWide ? <Minimize2 size={12.5} /> : <Maximize2 size={12.5} />}
          </button>
          <button
            type="button"
            onClick={toggleRightPane}
            className="grid h-[26px] w-[26px] place-items-center rounded-md hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            title={t('rightPane.collapseTitle')}
          >
            <PanelRightClose size={13.5} />
          </button>
        </div>
      </div>

      {/* TAB KIND: Live Personal Memory & Workspace Markdown Editor (`editor`) */}
      {activeTab.kind === 'editor' && <RightMarkdownEditorSurface tab={activeTab} />}

      {/* TAB KIND: Non-Invasive Live DCC Window Stream & Local 0ms Magnetic Snap (`dcc-viewport`) */}
      {activeTab.kind === 'dcc-viewport' && <DccLiveViewportSurface tab={activeTab} />}

      {/* TAB KIND: Universal 3D Model (FBX/GLB/OBJ/STL/PLY/USDZ), EXR/HDR, Folder & Pending Asset Preview (`asset`) */}
      {activeTab.kind === 'asset' && activeLoadedFile && (
        <Suspense
          fallback={
            <div className="grid flex-1 place-items-center bg-[#121317] text-[12.5px] text-white/75">
              正在加载 Three.js 3D 与全格式资产检视引擎…
            </div>
          }
        >
          <LazyUniversalAssetViewport
            file={activeLoadedFile}
            agentName={runtimeConfig?.agentName || '光仔'}
            onOpenFile={(fp, tName) => void openFileInRightPane(fp, tName)}
            onAskAgentToGenerate={(promptText) => {
              setComposerText(promptText);
              useWorkbenchStore.setState({ railView: 'home' });
              showToast('已将生成/导出指令填入聊天框，可确认后直接发送');
            }}
            onCaptureToChat={(dataUrl, label) => {
              const base64Data = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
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
          />
        </Suspense>
      )}

      {/* TAB KIND: DCC Animator Cinema Media Studio (`media`) — Video Frame-Step, Speed, Loop & GIF */}
      {activeTab.kind === 'media' && (
        <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)]">
          <div className="flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3.5 text-[12px] select-none">
            <div className="flex min-w-0 items-center gap-2">
              {activeTab.mediaKind === 'video' ? (
                <Film size={13.5} className="shrink-0 text-[var(--dcc-link)]" />
              ) : (
                <Camera size={13.5} className="shrink-0 text-[var(--dcc-link)]" />
              )}
              <span className="truncate font-mono-tabular font-semibold text-[var(--dcc-text)]">
                {activeTab.title}
              </span>
              {activeTab.mediaKind === 'video' ? (
                <span className="shrink-0 rounded-full bg-[var(--dcc-active)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
                  F {String(videoFrame).padStart(3, '0')}
                </span>
              ) : (
                /\.gif(?:$|[?#])/i.test(activeTab.url || activeTab.title) && (
                  <span className="shrink-0 rounded-full bg-[#22c55e]/15 px-2 py-0.5 font-mono-tabular text-[10px] font-semibold text-[#16a34a] dark:text-[#4ade80]">
                    GIF · ANIMATED
                  </span>
                )
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {activeTab.mediaKind === 'video' ? (
                <>
                  <button
                    type="button"
                    onClick={() => stepVideoFrame(-1)}
                    title="上一帧 (-1f @ 24fps)"
                    className="inline-flex h-[26px] items-center gap-0.5 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                  >
                    <SkipBack size={11} />
                    <span>-1f</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => stepVideoFrame(1)}
                    title="下一帧 (+1f @ 24fps)"
                    className="inline-flex h-[26px] items-center gap-0.5 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                  >
                    <span>+1f</span>
                    <SkipForward size={11} />
                  </button>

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
                    <Camera size={11.5} />
                    <span>截帧微调</span>
                  </button>
                </>
              ) : (
                activeTab.url && (
                  <>
                    <button
                      type="button"
                      onClick={() => void captureBrowserImageToChat(activeTab.url!, activeTab.title)}
                      className="inline-flex h-[26px] items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
                    >
                      <Camera size={11.5} />
                      <span>引用到对话</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setLightboxImageUrl(activeTab.url!)}
                      className="inline-flex h-[26px] items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                    >
                      <Maximize2 size={11.5} />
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
                  className="inline-flex h-[26px] items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                >
                  <Download size={11.5} />
                  <span>下载</span>
                </a>
              )}
            </div>
          </div>

          {/* Balanced Dark Matte Theater Canvas (Eliminates awkward washed-out whitespace on maximized displays!) */}
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto bg-[#111114] p-5">
            {activeTab.mediaKind === 'video' ? (
              <video
                ref={mediaVideoRef}
                key={activeTab.url}
                src={activeTab.url}
                controls
                autoPlay
                loop={videoLoop}
                playsInline
                preload="metadata"
                crossOrigin="anonymous"
                onTimeUpdate={(e) => {
                  const f = Math.max(1, Math.round(e.currentTarget.currentTime * 24) + 1);
                  if (f !== videoFrame) setVideoFrame(f);
                }}
                className="max-h-full w-full max-w-[1120px] rounded-[12px] border border-white/10 bg-black object-contain shadow-2xl"
              />
            ) : (
              <img
                key={activeTab.url}
                src={activeTab.url}
                alt={activeTab.title}
                onClick={() => activeTab.url && setLightboxImageUrl(activeTab.url)}
                className="max-h-full max-w-full cursor-zoom-in rounded-[12px] border border-white/10 bg-[#18181c] object-contain shadow-xl"
              />
            )}
          </div>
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
            <div className="mx-auto max-w-[680px]">
              <RichMarkdown
                content={activeTab.markdown || ''}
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
                      <span className="shrink-0 text-[10.5px] text-[var(--dcc-muted)]">定位选中</span>
                    </button>
                  ))}
                  {launcherMatches.files.map((file) => (
                    <button
                      key={file.path}
                      type="button"
                      onClick={() => {
                        const imgUrl = resolvePreviewableImageUrl(file.path);
                        if (imgUrl) {
                          openBrowserTab(imgUrl, file.name);
                        } else {
                          void openFileInRightPane(file.path, file.name);
                        }
                        setLauncherQuery('');
                      }}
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
                  <FileText size={15} className="text-[var(--dcc-secondary)]" />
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
                  <MonitorPlay size={15} className="text-[#38bdf8]" />
                  <span className="text-[12px] font-medium text-[var(--dcc-text)]">
                    DCC 实时视口与本机 0ms 磁吸分屏
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void openFileInRightPane('P:/tmp/dcc_buddy_e2e', '3D 与渲染资产库')}
                  className="col-span-2 flex h-[74px] flex-col justify-between rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3 text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
                >
                  <FolderOpen size={15} className="text-[#f59e0b]" />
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
                const current = renderSlides[safeIdx];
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
                        <Camera size={12.5} />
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
              <GitBranch size={14} className="shrink-0 text-[var(--dcc-secondary)]" />
              <span className="text-[var(--dcc-muted)]">{t('rightPane.branchLabel')}:</span>
              <code className="truncate font-mono-tabular font-medium text-[var(--dcc-text)]">
                {gitDiff.branch}
              </code>
            </div>
            <button
              type="button"
              onClick={() => void refreshLiveDccsAndFiles()}
              className="grid h-6 w-6 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <RefreshCw size={12.5} />
            </button>
          </div>

          <div className="space-y-1.5">
            <div className="text-[11.5px] font-medium text-[var(--dcc-muted)]">
              {t('rightPane.changedFilesHeader', { count: gitDiff.files.length })}
            </div>

            {gitDiff.files.length === 0 ? (
              <div className="rounded-[12px] border border-dashed border-[var(--dcc-divider)] p-6 text-center text-[12px] text-[var(--dcc-muted)]">
                {t('rightPane.noGitChanges')}
              </div>
            ) : (
              <div className="space-y-1">
                {gitDiff.files.slice(0, 32).map((file) => (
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
                        <span className="text-[#16a34a] dark:text-[#22c55e]">+{file.added} </span>
                      )}
                      {file.removed > 0 && (
                        <span className="text-[#dc2626] dark:text-[#f87171]">-{file.removed}</span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {gitDiff.patchPreview && (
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
                        ? 'bg-[#22c55e]/12 text-[#15803d] dark:text-[#86efac]'
                        : line.startsWith('-') && !line.startsWith('---')
                          ? 'bg-[#ef4444]/12 text-[#b91c1c] dark:text-[#fca5a5]'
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
          <div className="flex h-[38px] shrink-0 items-center justify-between border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 text-[11.5px]">
            <div className="flex min-w-0 items-center gap-1.5 font-mono-tabular text-[var(--dcc-muted)]">
              <FileCode2 size={13} className="shrink-0 text-[var(--dcc-link)]" />
              <span className="truncate">{activeLoadedFile?.path || activeTab.filePath}</span>
            </div>

            {activeLoadedFile && (
              <div className="flex shrink-0 items-center gap-1.5">
                {/\.(csv|tsv)$/i.test(activeLoadedFile.name) && (
                  <button
                    type="button"
                    onClick={() => setCsvRawMode((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                  >
                    <Table size={11.5} />
                    <span>{csvRawMode ? '表格视图' : '源码'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const found = workspaceFiles.find((w) => w.path === activeLoadedFile.path);
                    if (found) {
                      void attachWorkspaceFile(found);
                    }
                  }}
                  className="rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                >
                  {t('rightPane.attachToChat')}
                </button>
                <button
                  type="button"
                  onClick={() => void copyFileContent(activeLoadedFile.content)}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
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

      {/* TAB KIND: Built-in Web & Reader Container (`browser`) */}
      {activeTab.kind === 'browser' && (
        <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)]">
          {/* Navigation & Mode Toolbar */}
          <div className="flex h-[42px] shrink-0 items-center gap-1 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-2.5">
            <button
              type="button"
              onClick={() => void embeddedBrowserAction('back')}
              className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              title={t('rightPane.back')}
            >
              <ArrowLeft size={13.5} />
            </button>
            <button
              type="button"
              onClick={() => void embeddedBrowserAction('forward')}
              className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              title={t('rightPane.forward')}
            >
              <ArrowRight size={13.5} />
            </button>
            <button
              type="button"
              onClick={() => {
                setReaderCache((prev) => {
                  const next = { ...prev };
                  delete next[activeBrowserUrl];
                  return next;
                });
                setIframeTick((n) => n + 1);
                void embeddedBrowserAction('reload');
              }}
              className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              title={t('rightPane.refresh')}
            >
              <RotateCw size={13} />
            </button>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (/^dcc:\/\//i.test(browserAddressInput.trim())) {
                  void triggerDccDeepLink(browserAddressInput.trim());
                } else {
                  navigateActiveBrowserTab(browserAddressInput);
                }
              }}
              className="min-w-0 flex-1"
            >
              <div
                onContextMenu={(e) => {
                  if (activeBrowserUrl) {
                    e.preventDefault();
                    setCtxMenu({
                      x: e.clientX,
                      y: e.clientY,
                      url: activeBrowserUrl,
                      label: activeTab.title,
                    });
                  }
                }}
                className="flex h-[29px] items-center gap-2 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 transition-colors focus-within:border-[var(--dcc-focus-border)]"
              >
                <Globe size={12} className="shrink-0 text-[var(--dcc-muted)]" />
                <input
                  value={displayAddressValue}
                  onFocus={() => setAddressFocused(true)}
                  onBlur={() => setAddressFocused(false)}
                  onChange={(e) => setBrowserAddressInput(e.target.value)}
                  className="w-full bg-transparent font-mono-tabular text-[11.5px] text-[var(--dcc-text)]"
                />
              </div>
            </form>

            {!isImageUrl && !isVideoUrl && (
              <button
                type="button"
                onClick={() =>
                  setForceIframeMode((m) =>
                    showReaderInsteadOfIframe ? 'iframe' : m === 'reader' ? 'iframe' : 'reader',
                  )
                }
                title={showReaderInsteadOfIframe ? '切换为内嵌实时网页 (WebView / Proxy)' : '切换为结构化阅读 / PR 视图'}
                className={`inline-flex h-[26px] shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] transition-colors ${
                  showReaderInsteadOfIframe
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'border-transparent text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                }`}
              >
                <BookOpen size={12} />
                <span className="hidden xl:inline">
                  {showReaderInsteadOfIframe ? '切换网页' : '阅读视图'}
                </span>
              </button>
            )}

            {/* Claude / Codex Style Browser Login-State & Agent Session Sharing Popover */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setAuthPopoverOpen((v) => !v)}
                title="登录态共享与 Agent 浏览器鉴权设置"
                className={`inline-flex h-[26px] shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] transition-colors ${
                  authPopoverOpen
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'border-transparent text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                }`}
              >
                <KeyRound size={12} className="text-[#22c55e]" />
                <span className="hidden 2xl:inline">登录态</span>
              </button>

              {authPopoverOpen && (
                <div
                  style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
                  className="absolute right-0 top-[34px] z-50 w-[336px] space-y-3 rounded-[14px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-3.5 text-[12px] text-[var(--dcc-text)]"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <ShieldCheck size={14} className="text-[#22c55e]" />
                      <span>WebView 登录态与 Agent 共享</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAuthPopoverOpen(false)}
                      className="rounded p-0.5 text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                    >
                      <X size={13} />
                    </button>
                  </div>

                  {/* Master Agent Auth Sharing Toggle */}
                  <div className="flex items-center justify-between rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2">
                    <div>
                      <div className="font-medium text-[var(--dcc-text)]">
                        允许 Agent 访问已授权登录态
                      </div>
                      <div className="text-[10.5px] text-[var(--dcc-muted)]">
                        对标 Claude / Codex 浏览器鉴权共享机制
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const cur = runtimeConfig?.browserAuth ?? {
                          agentAccessEnabled: true,
                          mode: 'persistent-webview' as const,
                          cdpEndpoint: 'http://127.0.0.1:9222',
                          authorizedDomains: ['github.com', 'pypi.org', 'feishu.cn'],
                        };
                        void saveRuntimeConfig({
                          browserAuth: {
                            ...cur,
                            agentAccessEnabled: !cur.agentAccessEnabled,
                          },
                        });
                      }}
                      className={`h-[20px] w-[36px] rounded-full p-0.5 transition-colors ${
                        runtimeConfig?.browserAuth?.agentAccessEnabled !== false
                          ? 'bg-[#22c55e]'
                          : 'bg-[var(--dcc-hover)]'
                      }`}
                    >
                      <span
                        className={`block h-[16px] w-[16px] rounded-full bg-white transition-transform ${
                          runtimeConfig?.browserAuth?.agentAccessEnabled !== false
                            ? 'translate-x-[16px]'
                            : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>

                  {/* Active Auth Channels */}
                  <div className="space-y-1.5 text-[11px]">
                    <div className="rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-2">
                      <div className="flex items-center justify-between font-medium text-[var(--dcc-text)]">
                        <span>1. Tauri 原生持久化 WebView2</span>
                        <span className="font-mono-tabular text-[10px] text-[#22c55e]">
                          {isTauriRuntime() ? '● 原生无限制' : '桌面端生效'}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                        {authStatus?.webviewProfileDir || '~/.dcc-buddy/browser-profile'}
                      </div>
                    </div>

                    <div className="rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-2">
                      <div className="flex items-center justify-between font-medium text-[var(--dcc-text)]">
                        <span>2. GitHub 认证会话共享 (`gh`)</span>
                        <span className="font-mono-tabular text-[10px] text-[#22c55e]">
                          {authStatus?.githubUser ? `● @${authStatus.githubUser}` : '未登录'}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-[var(--dcc-muted)]">
                        已授权右侧 PR / Issue 检视器与 Agent 直接复用本机登录态
                      </div>
                    </div>

                    <div className="rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-2">
                      <div className="flex items-center justify-between font-medium text-[var(--dcc-text)]">
                        <span>3. Chrome / Edge CDP 登录态桥接</span>
                        <span
                          className={`font-mono-tabular text-[10px] ${
                            authStatus?.cdpOnline ? 'text-[#22c55e]' : 'text-[var(--dcc-muted)]'
                          }`}
                        >
                          {authStatus?.cdpOnline
                            ? `● ${authStatus.cdpBrowserName || '9222 在线'}`
                            : '127.0.0.1:9222 未连接'}
                        </span>
                      </div>
                      <div className="mt-1.5 flex items-center justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            const msg = await launchSharedCdpBrowser(
                              'chrome',
                              9222,
                              activeBrowserUrl,
                            );
                            if (!isTauriRuntime()) {
                              await navigator.clipboard.writeText(msg).catch(() => undefined);
                              showToast('已复制 Chrome CDP 共享登录态启动命令');
                            } else {
                              showToast(msg);
                              window.setTimeout(() => {
                                void fetchBrowserAuthLiveStatus().then(setAuthStatus);
                              }, 1500);
                            }
                          }}
                          className="rounded-md border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2 py-1 text-[10.5px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                        >
                          {isTauriRuntime() ? '一键启动共享 Chrome' : '复制 CDP 启动命令'}
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Authorized Domain Allowlist */}
                  <div className="space-y-1">
                    <div className="text-[10.5px] font-medium text-[var(--dcc-secondary)]">
                      已授权登录态共享域名
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {(
                        runtimeConfig?.browserAuth?.authorizedDomains ?? [
                          'github.com',
                          'pypi.org',
                          'feishu.cn',
                          'huggingface.co',
                        ]
                      ).map((dom) => (
                        <span
                          key={dom}
                          className="rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]"
                        >
                          {dom}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleDownloadActiveUrl}
              className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              title="保存当前视图产物到本地"
            >
              <Download size={13.5} />
            </button>
            <button
              type="button"
              onClick={() => {
                setQuotedSelection(`[右侧容器上下文: ${activeBrowserUrl}]`);
                showToast('已引用当前容器地址到输入框');
              }}
              className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              title="引用当前页面上下文到对话"
            >
              <MousePointerClick size={13.5} />
            </button>
            <button
              type="button"
              onClick={() => void openExternalUrl(activeBrowserUrl)}
              className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              title="在系统外部浏览器中打开"
            >
              <ExternalLink size={13.5} />
            </button>
          </div>

          {/* Container Body: Video Stream / Image Preview / Crisp Editorial Reader / Live Iframe */}
          <div ref={browserContainerRef} className="relative min-h-0 flex-1 overflow-hidden bg-[var(--dcc-canvas)]">
            {isVideoUrl ? (
              <div className="flex h-full w-full items-center justify-center overflow-auto bg-black/80 p-4">
                <video
                  key={`${activeBrowserUrl}-${iframeTick}`}
                  src={activeBrowserUrl}
                  controls
                  autoPlay
                  playsInline
                  preload="metadata"
                  className="max-h-full max-w-full rounded-[10px] border border-[var(--dcc-card-border)] bg-black object-contain"
                />
              </div>
            ) : isImageUrl ? (
              <div className="flex h-full w-full items-center justify-center overflow-auto bg-black/[0.03] p-4 dark:bg-black/25">
                <img
                  key={`${activeBrowserUrl}-${iframeTick}`}
                  src={activeBrowserUrl}
                  alt={activeTab.title}
                  onClick={() => setLightboxImageUrl(activeBrowserUrl)}
                  className="max-h-full max-w-full cursor-zoom-in rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] object-contain"
                />
              </div>
            ) : showReaderInsteadOfIframe ? (
              <div className="h-full overflow-y-auto px-6 py-5">
                <div className="mx-auto max-w-[920px] space-y-5">
                  {/* Codex Screenshot 5 Style Native GitHub PR / Issue Inspector (`media_1796624369727_2784ec81.png`) */}
                  {activeReader?.githubEntity &&
                  (activeReader.githubEntity.kind === 'pull' ||
                    activeReader.githubEntity.kind === 'issue') ? (
                    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_210px]">
                      <div className="min-w-0 space-y-4">
                        <div className="space-y-2 border-b border-[var(--dcc-divider)] pb-4">
                          <div className="flex flex-wrap items-center gap-2 text-[12px]">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold text-white ${
                                activeReader.githubEntity.state === 'merged'
                                  ? 'bg-[#8250df]'
                                  : activeReader.githubEntity.state === 'open'
                                    ? 'bg-[#1a7f37]'
                                    : 'bg-[#cf222e]'
                              }`}
                            >
                              {activeReader.githubEntity.state === 'merged' ? (
                                <GitMerge size={11.5} />
                              ) : (
                                <GitPullRequest size={11.5} />
                              )}
                              <span>
                                {activeReader.githubEntity.state === 'merged'
                                  ? '已合并'
                                  : activeReader.githubEntity.state === 'open'
                                    ? '已打开'
                                    : '已关闭'}
                              </span>
                            </span>
                            <span className="font-mono-tabular text-[var(--dcc-muted)]">
                              {activeReader.githubEntity.repo} #{activeReader.githubEntity.number}
                            </span>
                            {typeof activeReader.githubEntity.additions === 'number' && (
                              <span className="font-mono-tabular text-[11px]">
                                <span className="text-[#16a34a] dark:text-[#22c55e]">
                                  +{activeReader.githubEntity.additions}
                                </span>{' '}
                                <span className="text-[#dc2626] dark:text-[#f87171]">
                                  -{activeReader.githubEntity.deletions ?? 0}
                                </span>
                              </span>
                            )}
                          </div>

                          <h1 className="text-[20px] font-bold leading-snug tracking-[-0.02em] text-[var(--dcc-text)]">
                            {activeReader.githubEntity.title}
                          </h1>

                          <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--dcc-muted)]">
                            <span className="font-medium text-[var(--dcc-secondary)]">
                              @{activeReader.githubEntity.author}
                            </span>
                            {activeReader.githubEntity.headRef && (
                              <>
                                <code className="rounded bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[11px] text-[var(--dcc-text)]">
                                  {activeReader.githubEntity.headRef}
                                </code>
                                <span>→</span>
                                <code className="rounded bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[11px] text-[var(--dcc-text)]">
                                  {activeReader.githubEntity.baseRef}
                                </code>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
                          <RichMarkdown
                            content={rewriteRelativeReaderMarkdownUrls(
                              activeReader.githubEntity.body || '*(无描述正文)*',
                              activeBrowserUrl,
                            )}
                            onOpenFile={(fp) => void openFileInRightPane(fp)}
                            onOpenWebLink={(url, label) => openBrowserTab(url, label)}
                            onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
                            onZoomImage={(url) => setLightboxImageUrl(url)}
                          />
                        </div>

                        {(activeReader.githubEntity.timeline?.length ?? 0) > 0 && (
                          <div className="space-y-2.5 pt-1">
                            <div className="text-[12.5px] font-semibold text-[var(--dcc-secondary)]">
                              活动 ({activeReader.githubEntity.timeline!.length})
                            </div>
                            {activeReader.githubEntity.timeline!.map((cmt) => (
                              <div
                                key={cmt.id}
                                className="rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2.5 text-[12.5px]"
                              >
                                <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--dcc-muted)]">
                                  <span className="font-semibold text-[var(--dcc-text)]">
                                    @{cmt.actor}
                                  </span>
                                  <span className="font-mono-tabular">
                                    {cmt.createdAt.slice(0, 10)}
                                  </span>
                                </div>
                                <RichMarkdown
                                  content={cmt.body}
                                  onOpenWebLink={(url, label) => openBrowserTab(url, label)}
                                />
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Right Metadata Rail (Reviewers / Labels / WebView Switch) */}
                      <div className="space-y-4 text-[12px]">
                        <div className="space-y-1.5 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3">
                          <div className="text-[11px] font-semibold text-[var(--dcc-muted)]">
                            审阅与归属
                          </div>
                          <div className="text-[var(--dcc-secondary)]">
                            {activeReader.githubEntity.reviewers?.length
                              ? activeReader.githubEntity.reviewers.map((r) => `@${r}`).join(', ')
                              : '未请求审阅者'}
                          </div>
                        </div>

                        <div className="space-y-1.5 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3">
                          <div className="text-[11px] font-semibold text-[var(--dcc-muted)]">
                            标签
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {activeReader.githubEntity.labels?.length ? (
                              activeReader.githubEntity.labels.map((lb) => (
                                <span
                                  key={lb}
                                  className="rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-text)]"
                                >
                                  {lb}
                                </span>
                              ))
                            ) : (
                              <span className="text-[var(--dcc-muted)]">无标签</span>
                            )}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => setForceIframeMode('iframe')}
                          className="flex w-full items-center justify-center gap-1.5 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] py-2 text-[11.5px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
                        >
                          <Globe size={12.5} />
                          <span>切换完整网页代理视图</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dcc-divider)] pb-3 text-[11.5px] text-[var(--dcc-muted)]">
                        <span className="font-mono-tabular">
                          来源 · {activeReader?.host || activeBrowserUrl}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setForceIframeMode('iframe')}
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
                          >
                            <Globe size={11} />
                            <span>切换实时网页视图</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void openExternalUrl(activeBrowserUrl)}
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
                          >
                            <span>外部浏览器打开</span>
                            <ExternalLink size={11} />
                          </button>
                        </div>
                      </div>

                      {readerLoading && !activeReader ? (
                        <div className="py-10 text-center text-[13px] text-[var(--dcc-muted)]">
                          正在加载页面内容…
                        </div>
                      ) : activeReader?.markdown ? (
                        <RichMarkdown
                          content={rewriteRelativeReaderMarkdownUrls(
                            activeReader.markdown,
                            activeBrowserUrl,
                          )}
                          onOpenFile={(fp) => void openFileInRightPane(fp)}
                          onOpenWebLink={(url, label) => openBrowserTab(url, label)}
                          onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
                          onZoomImage={(url) => setLightboxImageUrl(url)}
                          onPinImageToBrowser={(url, title) => {
                            const media = resolvePreviewableMediaUrl(url);
                            openMediaInRightPane(url, title, media?.kind || 'image');
                          }}
                        />
                      ) : (
                        <div className="rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4 text-[13px] text-[var(--dcc-secondary)]">
                          {activeReader?.error || '无法解析正文，可切换实时网页视图或在外部浏览器中打开。'}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            ) : (
              !shouldShowNativeWebview &&
              activeBrowserUrl && (
                <iframe
                  key={`${activeBrowserUrl}-${iframeTick}`}
                  src={
                    isLoopbackUrl || activeReader?.frameAllowed
                      ? activeBrowserUrl
                      : activeReader?.proxyUrl ||
                        `${LIVE_BRIDGE_HTTP}/api/web-proxy?url=${encodeURIComponent(activeBrowserUrl)}`
                  }
                  title={activeTab.title}
                  className="h-full w-full border-0 bg-[var(--dcc-canvas)]"
                />
              )
            )}
          </div>
        </div>
      )}

      <FloatingLinkContextMenu
        menu={ctxMenu}
        onClose={() => setCtxMenu(null)}
      />
    </aside>
  );
}
