import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Camera,
  Check,
  ChevronDown,
  Columns2,
  Crop,
  ExternalLink,
  Eye,
  Hand,
  Layers,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  Monitor,
  MoreHorizontal,
  MousePointerClick,
  Pause,
  Play,
  Radio,
  Scissors,
  SplitSquareHorizontal,
  Square,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { cuemeshClient } from '../../api/cuemeshClient';
import { getDccViewportStreamUrlNative } from '../../api/workbenchCommands';
import { DccBrandLogo } from '../DccBrandLogo';
import { ViewportBuddyOverlay, type ViewportOverlayBounds } from './ViewportBuddyOverlay';
import { ViewportSnipOverlay, type SnipSessionTarget } from './ViewportSnipOverlay';
import {
  clientPointToImageNormalized,
  compositeMonitorWallToDataUrl,
  computeRenderedImageRect,
  computeWheelZoom,
  formatChannelNumber,
  resolveMonitorGridLayout,
  resolveViewportSnapshotToAttachment,
  VIEWPORT_MAX_ZOOM,
  VIEWPORT_MIN_ZOOM,
  type MonitorWallTileSnapshot,
  type NormalizedRegion,
  type ViewportGridPreset,
} from './viewportGeometry';
import { useBuddyStore } from '../../stores/useBuddyStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import {
  formatInstanceTypeBadge,
  isHeadlessDccInstance,
  resolveGuiWindowPid,
} from '../../lib/dccTopology';
import type { ActiveBuddyDispatch } from '../../lib/buddyDispatchBridge';
import { resolveBuddyDispatchForDcc, sharedActivityHosts } from '../../lib/buddyViewport';
import {
  DCC_VIEWPORT_INPUT_UNAVAILABLE,
  isDccViewportInputAuthorized,
} from '../../lib/dccViewportInputAuthorization';
import type {
  AttachedImageRef,
  DccInstanceType,
  DccLiveFramePayload,
  RightTab,
} from '../../types/workbench';

interface DccChoiceItem {
  key: string;
  dccApp: string;
  pid?: number;
  parentPid?: number;
  port?: string;
  protocol?: string;
  endpointUrl?: string;
  instanceType: DccInstanceType;
  label: string;
  scene?: string;
  online: boolean;
  mcpConnected: boolean;
}

type ViewportFpsPreset = 24 | 30 | 60;

const FRAME_PROBE_MS = 4000;

function viewportVisible() {
  return typeof document === 'undefined' || (!document.hidden && document.visibilityState !== 'hidden');
}

function watchVisibility(notify: () => void) {
  if (typeof document === 'undefined') return () => {};
  document.addEventListener('visibilitychange', notify);
  return () => document.removeEventListener('visibilitychange', notify);
}

// A bridge can return HTTP 200 with an empty envelope. Only real frames merit the FPS budget.
function nextFrameDelay(frame: DccLiveFramePayload | undefined, started: number, budget: number, minimum: number) {
  if (!frame?.ok || !frame.frameUrl || frame.iconic || frame.liveWindowFound === false) return FRAME_PROBE_MS;
  return Math.max(minimum, Math.round(budget - (performance.now() - started)));
}

const MONITOR_WALL_PRESETS: Array<{ preset: ViewportGridPreset; label: string; desc: string }> = [
  { preset: 'auto', label: '自适应', desc: '按在线 DCC 实例数自动排布监视墙' },
  { preset: 1, label: '1屏', desc: '单屏聚焦 + 滚轮自由缩放' },
  { preset: 2, label: '2屏', desc: '双通道联动监视' },
  { preset: 4, label: '4屏', desc: '2×2 工作室监视墙' },
  { preset: 8, label: '8屏', desc: '4×2 多实例监视墙' },
  { preset: 16, label: '16屏', desc: '4×4 管线集群监视墙' },
  { preset: 24, label: '24屏', desc: '6×4 大规模渲染/资产监视墙' },
];

function parsePidFromInstanceName(name?: string): number | undefined {
  if (!name) return undefined;
  const m = name.match(/\bpid\s+(\d+)\b/i);
  return m ? Number(m[1]) : undefined;
}

function formatCleanDccTitle(dccApp: string): string {
  const lower = dccApp.toLowerCase();
  if (lower === 'houdini') return 'Houdini';
  if (lower === 'unreal' || lower === 'ue' || lower === 'ue5') return 'Unreal';
  if (lower === '3dsmax' || lower === 'max') return '3ds Max';
  if (lower === 'speedtree') return 'SpeedTree';
  if (lower === 'cinema4d' || lower === 'c4d') return 'Cinema 4D';
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function HeadlessWorkerTelemetryTile({
  choice,
  channelLabel,
  dense,
  onJumpToParent,
}: {
  choice: DccChoiceItem;
  channelLabel?: string;
  dense?: boolean;
  onJumpToParent?: () => void;
}) {
  const badge = formatInstanceTypeBadge({ instanceType: choice.instanceType }) || 'Standalone';
  return (
    <div
      data-testid="viewport-headless-telemetry"
      className="relative flex h-full w-full flex-col items-center justify-center gap-2 overflow-hidden bg-[var(--dcc-viewport-bg)] p-4 text-center select-none"
    >
      <div className="flex items-center gap-2">
        <DccBrandLogo dccApp={choice.dccApp} size={dense ? 18 : 24} />
        <span className="rounded border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[10px] font-medium uppercase text-[var(--dcc-text)]">
          {badge}
        </span>
      </div>
      <div className={dense ? 'text-[11px] font-medium text-[var(--dcc-text)]' : 'text-[13px] font-semibold text-[var(--dcc-text)]'}>
        {choice.label}
      </div>
      {!dense && (
        <div className="flex flex-wrap items-center justify-center gap-2 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
          {channelLabel && <span>{channelLabel}</span>}
          {choice.pid && <span>PID {choice.pid}</span>}
          {choice.parentPid && <span>Parent #{choice.parentPid}</span>}
          {choice.port && <span>:{choice.port}</span>}
        </div>
      )}
      {!dense && choice.endpointUrl && (
        <div className="max-w-[340px] truncate rounded-[6px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-2.5 py-1 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
          {choice.endpointUrl}
        </div>
      )}
      {!dense && choice.scene && choice.scene !== 'connected' && (
        <div className="max-w-[320px] truncate text-[11px] text-[var(--dcc-muted)]">
          场景 / 任务：{choice.scene}
        </div>
      )}
      {!dense && (
        <div className="text-[10.5px] text-[var(--dcc-muted)] opacity-85">
          无头 Standalone / Worker 进程通过 DCC-MCP 网关在线受控（无独立 3D GUI 视口）
        </div>
      )}
      {!dense && onJumpToParent && (
        <button
          type="button"
          onClick={onJumpToParent}
          className="mt-1 inline-flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
        >
          <Monitor size={11.5} />
          <span>切回父主机 GUI 视口 (#{choice.parentPid})</span>
        </button>
      )}
    </div>
  );
}

function MonitorStandbyBackdrop({
  channelLabel,
  dense,
  subtitle,
}: {
  channelLabel: string;
  dense: boolean;
  subtitle?: string;
}) {
  return (
    <div
      data-testid={`monitor-standby-${channelLabel.toLowerCase()}`}
      className="relative flex h-full w-full flex-col items-center justify-center overflow-hidden bg-[var(--dcc-viewport-bg)] p-2 text-center select-none"
    >
      {/* Subtle Studio Broadcast Reticle (Matte Dark, Zero Neon Glow) */}
      <div className="pointer-events-none absolute inset-2">
        <span className="absolute top-0 left-0 h-2.5 w-2.5 border-t border-l border-[var(--dcc-divider)]" />
        <span className="absolute top-0 right-0 h-2.5 w-2.5 border-t border-r border-[var(--dcc-divider)]" />
        <span className="absolute bottom-0 left-0 h-2.5 w-2.5 border-b border-l border-[var(--dcc-divider)]" />
        <span className="absolute right-0 bottom-0 h-2.5 w-2.5 border-r border-b border-[var(--dcc-divider)]" />
      </div>
      <div className="pointer-events-none relative flex items-center justify-center">
        <span className="h-[1px] w-7 bg-[var(--dcc-divider)]" />
        <span className="absolute h-7 w-[1px] bg-[var(--dcc-divider)]" />
        <span className="h-2.5 w-2.5 rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-viewport-bg)]" />
      </div>
      <div
        className={`mt-2 font-mono-tabular tracking-wider text-[var(--dcc-muted)] ${
          dense ? 'text-[9px]' : 'text-[10.5px]'
        }`}
      >
        {channelLabel} · NO SIGNAL
      </div>
      {!dense && (
        <div className="mt-1 max-w-[220px] text-[10px] text-[var(--dcc-muted)] opacity-80">
          {subtitle || '待接入 DCC 信号 · 支持 40+ 款软件自动发现'}
        </div>
      )}
    </div>
  );
}

function MultiScreenViewportTile({
  slotIndex,
  tileCount,
  choice,
  allChoices,
  visible,
  streaming,
  fps,
  maxWidth,
  isFocused,
  isAgentTargeted,
  buddyDispatch,
  onFrameReady,
  onSelectChoice,
  onFocusSingle,
  onQuickCaptureTile,
  onSnipTile,
  onWakeSuccess,
}: {
  slotIndex: number;
  tileCount: number;
  choice: DccChoiceItem | null;
  allChoices: DccChoiceItem[];
  visible: boolean;
  streaming: boolean;
  fps: number;
  maxWidth: number;
  isFocused: boolean;
  isAgentTargeted: boolean;
  buddyDispatch: ActiveBuddyDispatch | null;
  onFrameReady: (slotIndex: number, frameUrl: string | null) => void;
  onSelectChoice: (key: string) => void;
  onFocusSingle: (choice: DccChoiceItem) => void;
  onQuickCaptureTile: (choice: DccChoiceItem, channelLabel: string, frameUrl: string) => void;
  onSnipTile: (choice: DccChoiceItem, channelLabel: string, frameUrl: string) => void;
  onWakeSuccess: (title: string) => void;
}) {
  const [frame, setFrame] = useState<DccLiveFramePayload | null>(null);
  const [waking, setWaking] = useState(false);

  const channelLabel = formatChannelNumber(slotIndex);
  const dense = tileCount >= 8;
  const ultraDense = tileCount >= 16;
  const dcc = choice?.dccApp || '';
  const pid = choice?.pid ?? null;
  const capturable = Boolean(choice && !isHeadlessDccInstance(choice));

  const refreshFrame = useCallback(async () => {
    if (!choice) return;
    const data = await cuemeshClient.getDccLiveFrame(dcc, pid, maxWidth);
    setFrame(data);
    onFrameReady(slotIndex, data.frameUrl || null);
  }, [choice, dcc, pid, maxWidth, onFrameReady, slotIndex]);

  useEffect(() => {
    if (!capturable) {
      setFrame(null);
      onFrameReady(slotIndex, null);
      return;
    }
    if (!visible) return;
    let cancelled = false;
    let timer: number | null = null;
    const budgetMs = Math.max(16, Math.round(1000 / Math.max(1, fps)));
    const tick = async () => {
      const started = performance.now();
      let data: DccLiveFramePayload | undefined;
      try {
        data = await cuemeshClient.getDccLiveFrame(dcc, pid, maxWidth);
        if (!cancelled) {
          setFrame(data);
          onFrameReady(slotIndex, data.frameUrl || null);
        }
      } catch {
        // Keep last good frame visible across transient contention
      }
      if (!cancelled && streaming) {
        const delayMs = nextFrameDelay(data, started, budgetMs, 8);
        timer = window.setTimeout(() => void tick(), delayMs);
      }
    };
    timer = window.setTimeout(() => void tick(), (slotIndex % 8) * 35);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [capturable, dcc, pid, maxWidth, visible, streaming, fps, slotIndex, onFrameReady]);

  const imgSrc = frame?.frameUrl || null;

  const handleWake = async () => {
    if (!choice) return;
    setWaking(true);
    try {
      const res = await cuemeshClient.wakeDccWindowBehind(dcc, pid ?? frame?.pid ?? null);
      if (res.ok) {
        onWakeSuccess(res.title || choice.label);
        window.setTimeout(() => void refreshFrame(), 320);
      }
    } finally {
      setWaking(false);
    }
  };

  return (
    <div
      data-testid={`viewport-grid-tile-${slotIndex}`}
      className={`group relative flex min-h-0 flex-col overflow-hidden rounded-[8px] border bg-[var(--dcc-viewport-panel)] transition-colors ${
        isAgentTargeted
          ? 'border-[color-mix(in_srgb,var(--dcc-running)_75%,transparent)] shadow-lg'
          : isFocused && choice
            ? 'border-[var(--dcc-border-strong)]'
            : 'border-[var(--dcc-card-border)]'
      }`}
    >
      {/* Compact Studio Monitor Header */}
      <div
        className={`flex shrink-0 items-center justify-between gap-1 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-2 ${
          ultraDense ? 'h-[21px] text-[9.5px]' : 'h-[26px] text-[10.5px]'
        }`}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 font-mono-tabular text-[9.5px] font-semibold text-[var(--dcc-muted)]">
            {channelLabel}
          </span>
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              isAgentTargeted
                ? 'dcc-pulse bg-[var(--dcc-running)]'
                : choice && (choice.online || frame?.liveWindowFound)
                  ? 'bg-[var(--dcc-connected)]'
                  : 'bg-[var(--dcc-muted)] opacity-45'
            }`}
          />
          {choice && <DccBrandLogo dccApp={choice.dccApp} size={ultraDense ? 10 : 11.5} />}
          {allChoices.length > 0 ? (
            <select
              aria-label={`Viewport slot ${slotIndex + 1}`}
              value={choice?.key || ''}
              onChange={(e) => onSelectChoice(e.target.value)}
              className="min-w-0 max-w-[132px] cursor-pointer truncate rounded bg-transparent text-[10.5px] font-medium text-[var(--dcc-text)] outline-none"
            >
              <option value="" className="bg-[var(--dcc-pane)] text-[var(--dcc-muted)]">
                待机通道
              </option>
              {allChoices.map((opt) => (
                <option
                  key={opt.key}
                  value={opt.key}
                  className="bg-[var(--dcc-pane)] text-[var(--dcc-text)]"
                >
                  {opt.label}
                </option>
              ))}
            </select>
          ) : (
            <span className="truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
              STANDBY
            </span>
          )}
          {!dense && choice?.scene && (
            <span className="hidden max-w-[110px] truncate text-[10px] text-[var(--dcc-muted)] sm:inline">
              · {choice.scene}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {isAgentTargeted && !ultraDense && (
            <span className="mr-0.5 shrink-0 rounded-full bg-[color-mix(in_srgb,var(--dcc-running)_16%,transparent)] px-1.5 py-0.5 text-[9px] font-medium whitespace-nowrap text-[var(--dcc-running)]">
              操控中
            </span>
          )}
          {choice && imgSrc && (
            <>
              <button
                type="button"
                data-testid={`viewport-tile-snip-${slotIndex}`}
                onClick={() => onSnipTile(choice, channelLabel, imgSrc)}
                title={`放大并框选截取 ${channelLabel} · ${choice.label}`}
                className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded text-[var(--dcc-muted)] opacity-75 transition-opacity group-hover:opacity-100 hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <Scissors size={10} />
              </button>
              <button
                type="button"
                data-testid={`viewport-tile-capture-${slotIndex}`}
                onClick={() => onQuickCaptureTile(choice, channelLabel, imgSrc)}
                title={`一键截取 ${channelLabel} · ${choice.label} 发至对话`}
                className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded text-[var(--dcc-muted)] opacity-75 transition-opacity group-hover:opacity-100 hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <Camera size={10} />
              </button>
            </>
          )}
          {choice && (
            <button
              type="button"
              data-testid={`viewport-tile-focus-${slotIndex}`}
              onClick={() => onFocusSingle(choice)}
              title="聚焦单屏"
              className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <Maximize2 size={10} />
            </button>
          )}
        </div>
      </div>

      {/* Live Stream Canvas or Broadcast Standby Reticle */}
      <div
        onDoubleClick={() => {
          if (choice) onFocusSingle(choice);
        }}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[var(--dcc-viewport-bg)] p-0.5"
      >
        {!choice ? (
          <MonitorStandbyBackdrop channelLabel={channelLabel} dense={dense} />
        ) : isHeadlessDccInstance({ instanceType: choice.instanceType }) ? (
          <HeadlessWorkerTelemetryTile
            choice={choice}
            channelLabel={channelLabel}
            dense={dense}
          />
        ) : imgSrc ? (
          <img
            src={imgSrc}
            alt={frame?.windowTitle || choice.label}
            draggable={false}
            className="h-full w-full rounded-[4px] object-contain select-none"
          />
        ) : frame?.iconic ? (
          <div className="flex flex-col items-center gap-1.5 px-2 text-center text-[10px] text-[var(--dcc-secondary)]">
            <span className="truncate font-medium text-[var(--dcc-text)]">
              {choice.label} 已最小化
            </span>
            <button
              type="button"
              disabled={waking}
              onClick={() => void handleWake()}
              className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] bg-[var(--dcc-send-bg)] px-2 text-[9.5px] font-medium text-[var(--dcc-send-fg)]"
            >
              <Eye size={9.5} />
              <span>{waking ? '唤醒中…' : '后台唤醒'}</span>
            </button>
          </div>
        ) : (
          <MonitorStandbyBackdrop
            channelLabel={channelLabel}
            dense={dense}
            subtitle={choice.online ? `正在同步 ${choice.label} 视口…` : `${choice.label} 离线待机`}
          />
        )}
        <ViewportBuddyOverlay dispatch={buddyDispatch} compact tileDensity={tileCount} />
      </div>
    </div>
  );
}

export function DccLiveViewportSurface({ tab }: { tab: RightTab }) {
  const { t } = useTranslation();
  const {
    instances,
    runningDccWindows,
    threads,
    activeThreadId,
    activeBuddyDispatches,
    autoFollowDccViewport,
    setAutoFollowDccViewport,
    openDccLiveViewportTab,
    openBrowserTab,
    snapLocalDccWindow,
    cancelActiveRun,
    showToast,
  } = useWorkbenchStore();
  const daemonBuddySessions = useBuddyStore((s) => s.sessions);

  const targetDcc = (
    tab.dccApp ||
    instances[0]?.dccApp ||
    runningDccWindows[0]?.dccApp ||
    ''
  ).toLowerCase();
  const targetPid = tab.dccPid ?? undefined;
  const targetKey = `${targetDcc}:${targetPid ?? ''}`;

  const [frameState, setFrameState] = useState<{
    targetKey: string;
    payload: DccLiveFramePayload;
  } | null>(null);
  const frame = frameState?.targetKey === targetKey ? frameState.payload : null;
  const activeTargetKeyRef = useRef(targetKey);
  const [streaming, setStreaming] = useState(true);
  const [fpsPreset, setFpsPreset] = useState<ViewportFpsPreset>(60);
  const [measuredFps, setMeasuredFps] = useState<number>(0);
  const [nativeStreamState, setNativeStreamState] = useState<{
    targetKey: string;
    url: string;
  } | null>(null);
  const nativeStreamUrl = nativeStreamState?.targetKey === targetKey ? nativeStreamState.url : null;
  const [loading, setLoading] = useState(true);
  const [streamHealthy, setStreamHealthy] = useState(false);
  const [streamFailed, setStreamFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [brokenFrame, setBrokenFrame] = useState<string | null>(null);
  useEffect(() => {
    activeTargetKeyRef.current = targetKey;
    setFrameState((prev) => (prev?.targetKey === targetKey ? prev : null));
    setNativeStreamState((prev) => (prev?.targetKey === targetKey ? prev : null));
  }, [targetKey]);
  useEffect(() => {
    setStreamFailed(false);
    setStreamHealthy(false);
    setBrokenFrame(null);
  }, [targetDcc, targetPid, streaming, retry]);
  const [waking, setWaking] = useState(false);
  const [gridPreset, setGridPreset] = useState<ViewportGridPreset>(1);
  const [layoutMenuOpen, setLayoutMenuOpen] = useState(false);
  const [slotKeys, setSlotKeys] = useState<Record<number, string>>({});
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 1280, h: 720 });
  const [imageOverlayBounds, setImageOverlayBounds] = useState<ViewportOverlayBounds | null>(null);
  const [snipTarget, setSnipTarget] = useState<SnipSessionTarget | null>(null);
  // Monotonic session id: cancelled/reopened snips invalidate an in-flight
  // capture so it cannot inject into or close a different snip session.
  const snipSessionTokenRef = useRef(0);
  const openSnip = useCallback((target: SnipSessionTarget) => {
    snipSessionTokenRef.current += 1;
    setSnipTarget(target);
  }, []);
  const closeSnip = useCallback(() => {
    snipSessionTokenRef.current += 1;
    setSnipTarget(null);
  }, []);
  const frameCounterRef = useRef({ count: 0, windowStart: Date.now() });
  const tileFramesRef = useRef<Map<number, string | null>>(new Map());

  // Remote-desktop zoom, pan, interactive pass-through, and Before/After diff state.
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [remoteControl, setRemoteControl] = useState(false);
  // No DCC-CUA task, observation, or HWND binding is available on this route.
  // The viewport stays usable as a preview and physical input fails closed.
  const directControlAuthorized = isDccViewportInputAuthorized(null, targetPid);
  const [clickRipple, setClickRipple] = useState<{ x: number; y: number; id: number } | null>(null);

  // Automatic Before / After Scene Diff Curtain
  const [beforeFrameUrl, setBeforeFrameUrl] = useState<string | null>(null);
  const [afterFrameUrl, setAfterFrameUrl] = useState<string | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareSplitPct, setCompareSplitPct] = useState(50);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const compareStageRef = useRef<HTMLDivElement | null>(null);
  const compareDraggingRef = useRef(false);
  const panDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const remoteDragRef = useRef<{
    startNx: number;
    startNy: number;
    startClientX: number;
    startClientY: number;
    button: 'left' | 'right' | 'middle';
  } | null>(null);
  const wasRunningRef = useRef(false);

  // Active Agent manipulation telemetry from the current conversation thread
  const activeThread = useMemo(
    () => threads.find((th) => th.id === activeThreadId) ?? threads[0] ?? null,
    [threads, activeThreadId],
  );
  const activeRunning = Boolean(activeThread?.running);
  const latestTurn = activeThread?.turns[activeThread.turns.length - 1] ?? null;
  const activeStep = useMemo(() => {
    if (!latestTurn?.steps?.length) return null;
    return (
      [...latestTurn.steps].reverse().find((st) => st.status === 'running') ??
      latestTurn.steps[latestTurn.steps.length - 1] ??
      null
    );
  }, [latestTurn]);

  // True 60 FPS high-fluidity stream budget (configurable 24 / 30 / 60fps; zero-copy loopback MJPEG when available).
  const targetFps = activeRunning || remoteControl ? fpsPreset : Math.min(fpsPreset, 30);

  // Zero hardcoded DCC placeholders — populate dynamically from real discovered
  // DCC-MCP instances plus any locally running DCC host windows (viewport-only
  // until registered into the active gateway or bound via custom MCP endpoint).
  const dccChoices = useMemo<DccChoiceItem[]>(() => {
    const items: DccChoiceItem[] = [];
    const seen = new Set<string>();
    const countsByApp = new Map<string, number>();
    for (const inst of instances) {
      const app = inst.dccApp.toLowerCase();
      countsByApp.set(app, (countsByApp.get(app) || 0) + 1);
    }
    const mcpPidsByApp = new Map<string, Set<number>>();
    const mcpAppsWithoutPid = new Set<string>();
    for (const inst of instances) {
      const app = inst.dccApp.toLowerCase();
      const isHeadless = isHeadlessDccInstance(inst);
      const pid = isHeadless ? inst.pid : resolveGuiWindowPid(inst);
      if (pid) {
        const set = mcpPidsByApp.get(app) ?? new Set<number>();
        set.add(pid);
        mcpPidsByApp.set(app, set);
      } else if (!isHeadless) {
        mcpAppsWithoutPid.add(app);
      }
      const key = pid ? `${app}:${pid}:${inst.port}` : `${app}:${inst.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const cleanName = formatCleanDccTitle(app);
      const typeBadge = formatInstanceTypeBadge(inst);
      const hasMultipleSameApp = (countsByApp.get(app) || 0) > 1;
      const baseLabel = typeBadge
        ? `${cleanName} ${typeBadge}${pid ? ` #${pid}` : ` :${inst.port}`}`
        : hasMultipleSameApp && pid
          ? `${cleanName} #${pid}`
          : cleanName;
      items.push({
        key,
        dccApp: app,
        pid,
        parentPid: inst.parentPid,
        port: inst.port,
        protocol: inst.protocol,
        endpointUrl: inst.endpointUrl,
        instanceType: inst.instanceType ?? 'gui',
        label: baseLabel,
        scene: inst.scene,
        online: inst.online,
        mcpConnected: true,
      });
    }
    for (const win of runningDccWindows) {
      const app = win.dccApp.toLowerCase();
      if (mcpPidsByApp.get(app)?.has(win.pid) || mcpAppsWithoutPid.has(app)) continue;
      const key = `${app}:${win.pid}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const cleanName = formatCleanDccTitle(app);
      items.push({
        key,
        dccApp: app,
        pid: win.pid,
        instanceType: 'gui',
        label: cleanName,
        scene: `${win.title} · 未接入当前网关`,
        online: true,
        mcpConnected: false,
      });
    }
    return items;
  }, [instances, runningDccWindows]);

  const sharedHosts = useMemo(
    () =>
      sharedActivityHosts([
        ...dccChoices,
        ...runningDccWindows.map((win) => ({ dccApp: win.dccApp, online: true, pid: win.pid })),
      ]),
    [dccChoices, runningDccWindows],
  );
  const activeSingleBuddyDispatch = useMemo(
    () =>
      targetDcc
        ? resolveBuddyDispatchForDcc(
            targetDcc, activeBuddyDispatches, daemonBuddySessions, true, targetPid ?? frame?.pid, sharedHosts,
          )
        : null,
    [targetDcc, targetPid, frame?.pid, activeBuddyDispatches, daemonBuddySessions, sharedHosts],
  );

  const gridLayout = useMemo(
    () => resolveMonitorGridLayout(gridPreset, dccChoices.length, stageSize.w, stageSize.h),
    [gridPreset, dccChoices.length, stageSize.w, stageSize.h],
  );
  const gridMode = gridLayout.slotCount;

  const activeSingleChoice = useMemo(
    () => dccChoices.find((c) => c.dccApp === targetDcc && (targetPid == null || c.pid === targetPid)) ?? null,
    [dccChoices, targetDcc, targetPid],
  );
  const activeChoiceKey = activeSingleChoice?.key || dccChoices[0]?.key || '';

  // Resolve distinct live hosts for 2/4/8/16/24-channel monitor wall slots; excess slots stay null (Broadcast Standby)
  const resolvedGridChoices = useMemo<Array<DccChoiceItem | null>>(() => {
    if (gridMode === 1) return [];
    const onlineFirst = [...dccChoices].sort((a, b) => Number(b.online) - Number(a.online));
    const ordered: DccChoiceItem[] = [];
    const primary = dccChoices.find((c) => c.key === activeChoiceKey);
    if (primary) ordered.push(primary);
    for (const c of onlineFirst) {
      if (!ordered.some((o) => o.key === c.key)) ordered.push(c);
    }
    const result: Array<DccChoiceItem | null> = [];
    for (let i = 0; i < gridMode; i += 1) {
      const hasOverride = Object.prototype.hasOwnProperty.call(slotKeys, i);
      if (hasOverride) {
        const overrideKey = slotKeys[i];
        result.push(overrideKey ? dccChoices.find((c) => c.key === overrideKey) ?? null : null);
      } else {
        result.push(ordered[i] ?? null);
      }
    }
    return result;
  }, [gridMode, dccChoices, activeChoiceKey, slotKeys]);

  // Infer which DCC host the current running Agent step is actively manipulating
  const activeAgentDccHint = useMemo<string | null>(() => {
    const txt = (activeStep?.text || '').toLowerCase();
    if (!txt) return null;
    for (const app of ['blender', 'maya', 'houdini', 'speedtree', '3dsmax', 'nuke', 'photoshop', 'godot', 'unity']) {
      if (txt.includes(app)) return app;
    }
    if (txt.includes('unreal') || txt.includes('ue5')) return 'unreal';
    return null;
  }, [activeStep?.text]);

  const matchedInstance = useMemo(
    () =>
      (targetPid
        ? instances.find(
            (inst) =>
              inst.dccApp.toLowerCase() === targetDcc &&
              parsePidFromInstanceName(inst.name) === targetPid,
          )
        : null) ??
      instances.find((inst) => inst.dccApp.toLowerCase() === targetDcc && inst.online) ??
      instances.find((inst) => inst.dccApp.toLowerCase() === targetDcc) ??
      null,
    [instances, targetDcc, targetPid],
  );

  const recordFrameDelivered = useCallback(() => {
    const now = Date.now();
    const bucket = frameCounterRef.current;
    bucket.count += 1;
    const elapsed = now - bucket.windowStart;
    if (elapsed >= 900) {
      const nextFps = Math.max(1, Math.round((bucket.count * 1000) / elapsed));
      setMeasuredFps(nextFps);
      bucket.count = 0;
      bucket.windowStart = now;
    }
  }, []);

  const fetchFrame = useCallback(async (isCurrent?: () => boolean): Promise<DccLiveFramePayload> => {
    if (!targetDcc) {
      setFrameState(null);
      setLoading(false);
      return { ok: false, liveWindowFound: false, dcc: '' } as DccLiveFramePayload;
    }
    const data = await cuemeshClient.getDccLiveFrame(targetDcc, targetPid ?? null, 1080);
    if ((isCurrent && !isCurrent()) || activeTargetKeyRef.current !== targetKey) return data;
    setFrameState({ targetKey, payload: data });
    setLoading(false);
    if (data.frameUrl) recordFrameDelivered();
    return data;
  }, [targetDcc, targetPid, targetKey, recordFrameDelivered]);

  // Track stage container size for responsive 1/2/4/8/16/24-channel monitor layouts
  // and exact painted image rect for DPI- and zoom-independent Agent Buddy positioning.
  const syncImageOverlayBounds = useCallback(() => {
    const stage = stageRef.current;
    const img = imgRef.current;
    if (!stage) return;
    const sRect = stage.getBoundingClientRect();
    setStageSize((prev) =>
      Math.abs(prev.w - sRect.width) > 2 || Math.abs(prev.h - sRect.height) > 2
        ? { w: sRect.width, h: sRect.height }
        : prev,
    );
    if (!img || gridMode !== 1) {
      setImageOverlayBounds(null);
      return;
    }
    const iRect = img.getBoundingClientRect();
    if (iRect.width <= 16 || iRect.height <= 16) {
      setImageOverlayBounds(null);
      return;
    }
    const painted = computeRenderedImageRect(
      {
        left: iRect.left - sRect.left,
        top: iRect.top - sRect.top,
        width: iRect.width,
        height: iRect.height,
      },
      img.naturalWidth || 16,
      img.naturalHeight || 9,
    );
    // Clamp overlay bounds strictly inside the visible stage area when zoomed in
    const left = Math.max(0, painted.left);
    const top = Math.max(0, painted.top);
    const right = Math.min(sRect.width, painted.left + painted.width);
    const bottom = Math.min(sRect.height, painted.top + painted.height);
    if (right - left > 24 && bottom - top > 24) {
      setImageOverlayBounds({ left, top, width: right - left, height: bottom - top });
    } else {
      setImageOverlayBounds(null);
    }
  }, [gridMode]);

  useEffect(() => {
    syncImageOverlayBounds();
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => syncImageOverlayBounds());
    ro.observe(stage);
    return () => ro.disconnect();
  }, [syncImageOverlayBounds, zoom, pan.x, pan.y, frame?.frameUrl]);

  const activeSingleIsHeadless = isHeadlessDccInstance(activeSingleChoice);
  // A matching discovery wakes a slow probe. Unrelated inventory updates must not restart it.
  const targetOnline = Boolean(activeSingleChoice?.online);
  const visible = useSyncExternalStore(watchVisibility, viewportVisible, viewportVisible);
  const singleVisible = visible && gridMode === 1 && !activeSingleIsHeadless;

  useEffect(() => {
    let active = true;
    if (!singleVisible || !targetDcc || !streaming || frame?.iconic || frame?.liveWindowFound === false) {
      setNativeStreamState(null);
      return;
    }
    void getDccViewportStreamUrlNative(targetDcc, targetPid ?? frame?.pid ?? null, targetFps, 1080)
      .then((url) => {
        if (active) setNativeStreamState(url ? { targetKey, url } : null);
      })
      .catch(() => {
        if (active) setNativeStreamState(null);
      });
    return () => {
      active = false;
    };
  }, [singleVisible, streaming, frame?.iconic, frame?.liveWindowFound, frame?.pid, targetDcc, targetPid, targetKey, targetFps]);

  const liveMjpegUrl = useMemo(() => {
    if (!singleVisible || !targetDcc || !streaming || frame?.iconic || frame?.liveWindowFound === false) return null;
    return (
      nativeStreamUrl ||
      cuemeshClient.getDccLiveStreamUrl(targetDcc, targetPid ?? frame?.pid ?? null, targetFps)
    );
  }, [singleVisible, nativeStreamUrl, streaming, frame?.iconic, frame?.liveWindowFound, frame?.pid, targetDcc, targetPid, targetFps]);

  const parentGuiChoiceForActive = useMemo(() => {
    if (!activeSingleChoice?.parentPid) return null;
    return (
      dccChoices.find(
        (c) =>
          !isHeadlessDccInstance(c) &&
          c.pid === activeSingleChoice.parentPid,
      ) ?? null
    );
  }, [dccChoices, activeSingleChoice]);

  useEffect(() => {
    if (!targetDcc || activeSingleIsHeadless) {
      setFrameState(null);
      setLoading(false);
      setStreamHealthy(false);
      setStreamFailed(false);
      return;
    }
    if (!singleVisible) {
      setStreamHealthy(false);
      return;
    }
    let cancelled = false;
    let timer: number | null = null;
    setLoading(true);
    frameCounterRef.current = { count: 0, windowStart: Date.now() };
    const runLoop = async () => {
      const started = performance.now();
      let data: DccLiveFramePayload | undefined;
      try {
        data = await fetchFrame(() => !cancelled);
      } catch {
        // Keep a previous valid frame. A rejected first request must leave loading.
        if (!cancelled) setLoading(false);
      }
      if (cancelled || !streaming) return;
      const budgetMs = streamHealthy
        ? FRAME_PROBE_MS
        : Math.max(16, Math.round(1000 / Math.max(1, targetFps)));
      const delayMs = nextFrameDelay(data, started, budgetMs, 1);
      timer = window.setTimeout(() => void runLoop(), delayMs);
    };
    void runLoop();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [targetDcc, targetPid, targetOnline, activeSingleIsHeadless, singleVisible, streaming,
    targetFps, streamHealthy, fetchFrame, retry]);

  // Automatic Before / After keyframe capture aligned to Agent run lifecycle
  useEffect(() => {
    if (!targetDcc || !singleVisible) return;
    if (activeRunning && !wasRunningRef.current) {
      wasRunningRef.current = true;
      void fetchFrame().then((snap) => {
        if (snap.frameUrl) setBeforeFrameUrl(snap.frameUrl);
      });
    } else if (!activeRunning && wasRunningRef.current) {
      wasRunningRef.current = false;
      const timer = window.setTimeout(() => {
        void fetchFrame().then((snap) => {
          if (snap.frameUrl) setAfterFrameUrl(snap.frameUrl);
        });
      }, 280);
      return () => window.clearTimeout(timer);
    }
  }, [activeRunning, targetDcc, singleVisible, fetchFrame]);

  const scheduleImmediateRefresh = useCallback(() => {
    window.setTimeout(() => {
      void fetchFrame();
    }, 120);
  }, [fetchFrame]);

  const clampZoom = (next: number) =>
    Math.round(Math.min(VIEWPORT_MAX_ZOOM, Math.max(VIEWPORT_MIN_ZOOM, next)) * 100) / 100;

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const toNormalizedCoords = (clientX: number, clientY: number): { nx: number; ny: number } | null => {
    const img = imgRef.current;
    if (!img) return null;
    const rect = img.getBoundingClientRect();
    const painted = computeRenderedImageRect(
      { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      img.naturalWidth || 0,
      img.naturalHeight || 0,
    );
    return clientPointToImageNormalized(clientX, clientY, painted);
  };

  const showRippleAt = (nx: number, ny: number) => {
    const id = Date.now();
    setClickRipple({ x: nx * 100, y: ny * 100, id });
    window.setTimeout(() => {
      setClickRipple((curr) => (curr?.id === id ? null : curr));
    }, 420);
  };

  const handleWakeBehind = async () => {
    setWaking(true);
    try {
      const res = await cuemeshClient.wakeDccWindowBehind(targetDcc, targetPid ?? frame?.pid ?? null);
      if (res.ok) {
        showToast(
          t(
            'viewport.wokenBehindToast',
            '已在后台静默唤醒 {{title}} 视口（未打断当前焦点）',
            { title: res.title || targetDcc.toUpperCase() },
          ),
        );
        window.setTimeout(() => {
          void fetchFrame();
        }, 350);
      } else {
        showToast(res.reason || `未找到可唤醒的 ${targetDcc.toUpperCase()} 窗口`);
      }
    } finally {
      setWaking(false);
    }
  };

  const handleMarkBefore = async () => {
    const snap = await fetchFrame();
    if (snap.frameUrl) {
      setBeforeFrameUrl(snap.frameUrl);
      showToast('已记录当前视口为 Before 对比基准帧');
    }
  };

  const handleToggleCompare = async () => {
    if (compareOpen) {
      setCompareOpen(false);
      return;
    }
    const latest = await fetchFrame();
    const afterUrl = latest.frameUrl || afterFrameUrl || frame?.frameUrl || null;
    const beforeUrl = beforeFrameUrl || afterUrl;
    if (!beforeUrl || !afterUrl) {
      showToast('暂无可对比的视口帧，请先连接实时视口');
      return;
    }
    setBeforeFrameUrl(beforeUrl);
    setAfterFrameUrl(afterUrl);
    setCompareSplitPct(50);
    setCompareOpen(true);
  };

  const stepCompareFromPointer = (clientX: number) => {
    const el = compareStageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.round(Math.min(98, Math.max(2, ((clientX - rect.left) / rect.width) * 100)));
    setCompareSplitPct(pct);
  };

  const handleTileFrameReady = useCallback((slotIndex: number, frameUrl: string | null) => {
    tileFramesRef.current.set(slotIndex, frameUrl);
  }, []);

  const injectCapturedImageToChat = useCallback(
    async (payload: {
      dataUrl: string;
      tag: string;
      roi: NormalizedRegion | null;
      width?: number;
      height?: number;
    }) => {
      // Capture thread/draft identity BEFORE awaiting the image read. A thread
      // switch during resolution must not redirect the image to a new composer.
      const store = useWorkbenchStore.getState();
      const threadId = store.activeThreadId ?? '';
      const revision = store.composerRevision[threadId] ?? 0;
      const hadDraft = Boolean(store.composerText);
      const snipToken = snipSessionTokenRef.current;

      // Snapshot frames may be HTTP URLs; resolve to bytes before queueing or
      // the upload loop silently drops the attachment while a success toast shows.
      const attachment = await resolveViewportSnapshotToAttachment(payload.dataUrl);
      if (!attachment) {
        showToast('截取画面读取失败，请重试');
        return;
      }
      const safeTag = payload.tag.toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
      const filename = `${safeTag}_${payload.roi ? 'snip' : 'viewport'}_${Date.now().toString(36)}.jpg`;
      const coordsTag = payload.roi
        ? `[${payload.tag.toUpperCase()} 视口框选区域 x:${Math.round(payload.roi.x1 * 100)}%-${Math.round(payload.roi.x2 * 100)}%, y:${Math.round(payload.roi.y1 * 100)}%-${Math.round(payload.roi.y2 * 100)}%] `
        : '';
      const prompt = coordsTag ? (hadDraft ? coordsTag : `${coordsTag}请分析并优化框选区域的细节：`) : '';
      const image: AttachedImageRef = {
        id: `img_vp_${Date.now()}`,
        name: filename,
        mimeType: attachment.mimeType,
        dataUrl: attachment.dataUrl,
        base64Data: attachment.base64Data,
        kind: 'viewport',
      };
      // Stage against the ORIGINATING thread. If that thread is no longer active,
      // flush returns 'staged' and selectThread will apply it on switching back.
      // A canceled/reopened snip does not consume the captured identity.
      if (threadId) {
        useWorkbenchStore.getState().stageImageHandoff({ threadId, revision, image, prompt });
        useWorkbenchStore.getState().flushStagedImageHandoffs(threadId);
      }
      // Only close the snip that initiated this capture, and only if it is still
      // the active session (a cancel/reopen increments the token).
      if (snipToken === snipSessionTokenRef.current) closeSnip();
      useWorkbenchStore.setState({ railView: 'home' });
      showToast(
        payload.roi
          ? `已截取 ${payload.tag.toUpperCase()} 局部画面并附带至对话输入框`
          : `已截取 ${payload.tag.toUpperCase()} 画面并附带至对话输入框`,
      );
    },
    [showToast, closeSnip],
  );

  const buildMonitorWallComposite = useCallback(async (): Promise<string> => {
    const snapshots: MonitorWallTileSnapshot[] = resolvedGridChoices.map((choice, idx) => ({
      slotIndex: idx,
      channelLabel: formatChannelNumber(idx),
      title: choice ? choice.label : 'STANDBY',
      frameUrl: choice ? (tileFramesRef.current.get(idx) ?? null) : null,
      online: Boolean(choice?.online),
    }));
    return await compositeMonitorWallToDataUrl(snapshots, gridLayout.cols, gridLayout.rows);
  }, [resolvedGridChoices, gridLayout.cols, gridLayout.rows]);

  const handleOpenSnipOverlay = useCallback(async () => {
    setCompareOpen(false);
    setRemoteControl(false);
    setToolsMenuOpen(false);
    setLayoutMenuOpen(false);
    if (gridMode !== 1) {
      const compositeUrl = await buildMonitorWallComposite();
      if (!compositeUrl) {
        showToast('监视墙暂无可截取画面');
        return;
      }
      openSnip({
        srcUrl: compositeUrl,
        tag: `MONITOR-WALL-${gridMode}CH`,
        title: `${gridMode} 屏监视墙全景（或点击单通道剪刀放大框选）`,
      });
      return;
    }
    const snap = frame?.frameUrl ? frame : await fetchFrame();
    if (!snap.frameUrl) {
      showToast('当前视口暂无可截取画面，请先连接运行中的 DCC 窗口');
      return;
    }
    openSnip({
      srcUrl: snap.frameUrl,
      tag: (targetDcc || 'DCC').toUpperCase(),
      title: `${formatCleanDccTitle(targetDcc || 'DCC')} 实时视口`,
    });
  }, [gridMode, buildMonitorWallComposite, frame, fetchFrame, targetDcc, showToast]);

  const handleQuickCaptureTile = useCallback(
    (choice: DccChoiceItem, channelLabel: string, frameUrl: string) => {
      void injectCapturedImageToChat({
        dataUrl: frameUrl,
        tag: `${channelLabel}_${choice.dccApp.toUpperCase()}`,
        roi: null,
      });
    },
    [injectCapturedImageToChat],
  );

  const handleSnipTile = useCallback((choice: DccChoiceItem, channelLabel: string, frameUrl: string) => {
    setCompareOpen(false);
    setRemoteControl(false);
    setToolsMenuOpen(false);
    setLayoutMenuOpen(false);
    openSnip({
      srcUrl: frameUrl,
      tag: choice.dccApp.toUpperCase(),
      title: `${channelLabel} · ${choice.label}`,
    });
  }, []);

  const handleStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (snipTarget || compareOpen) return;
    // In single-screen browse mode, mouse wheel ALWAYS zooms smoothly (no Ctrl needed!)
    // In remote-control pass-through mode, plain wheel forwards to DCC while Ctrl+Wheel zooms locally.
    if (gridMode === 1 && (!remoteControl || e.ctrlKey)) {
      e.preventDefault();
      setZoom((prev) => {
        const next = computeWheelZoom(prev, e.deltaY);
        if (next <= 1) setPan({ x: 0, y: 0 });
        return next;
      });
      return;
    }

    if (!directControlAuthorized || gridMode !== 1 || !remoteControl || !targetDcc) return;
    const pt = toNormalizedCoords(e.clientX, e.clientY);
    if (!pt) return;
    e.preventDefault();
    void cuemeshClient
      .sendDccViewportInput(targetDcc, {
        kind: 'wheel',
        nx: pt.nx,
        ny: pt.ny,
        deltaY: e.deltaY,
      })
      .then(scheduleImmediateRefresh);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    stageRef.current?.focus();
    if (snipTarget || gridMode !== 1) return;

    if (!remoteControl || !directControlAuthorized) {
      if ((zoom > 1 || e.button === 1) && (e.button === 0 || e.button === 1)) {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        panDragRef.current = {
          startX: e.clientX,
          startY: e.clientY,
          origX: pan.x,
          origY: pan.y,
        };
      }
      return;
    }

    if (!targetDcc) return;
    const pt = toNormalizedCoords(e.clientX, e.clientY);
    if (!pt) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const button: 'left' | 'right' | 'middle' =
      e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    remoteDragRef.current = {
      startNx: pt.nx,
      startNy: pt.ny,
      startClientX: e.clientX,
      startClientY: e.clientY,
      button,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panDragRef.current) {
      const dx = e.clientX - panDragRef.current.startX;
      const dy = e.clientY - panDragRef.current.startY;
      setPan({ x: panDragRef.current.origX + dx, y: panDragRef.current.origY + dy });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panDragRef.current) {
      panDragRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      return;
    }

    const drag = remoteDragRef.current;
    if (!directControlAuthorized || !drag || !targetDcc) return;
    remoteDragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    const endPt = toNormalizedCoords(e.clientX, e.clientY) ?? {
      nx: drag.startNx,
      ny: drag.startNy,
    };
    const dist = Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY);
    showRippleAt(endPt.nx, endPt.ny);

    if (dist > 6) {
      void cuemeshClient
        .sendDccViewportInput(targetDcc, {
          kind: 'drag',
          nx: drag.startNx,
          ny: drag.startNy,
          endNx: endPt.nx,
          endNy: endPt.ny,
          button: drag.button,
        })
        .then(scheduleImmediateRefresh);
    } else {
      const kind = drag.button === 'right' ? 'rightclick' : e.detail >= 2 ? 'dblclick' : 'click';
      void cuemeshClient
        .sendDccViewportInput(targetDcc, {
          kind,
          nx: endPt.nx,
          ny: endPt.ny,
          button: drag.button,
        })
        .then(scheduleImmediateRefresh);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Only forward keys in single-screen mode, matching the wheel/pointer guards.
    // The monitor wall has interactive controls (pause, takeover) whose keyboard
    // behavior must not be stolen or forwarded to the DCC.
    if (!directControlAuthorized || gridMode !== 1 || !remoteControl || !targetDcc) return;
    if ((e.target as HTMLElement).closest('button, input, textarea, select, a[href], [contenteditable="true"]')) return;
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    e.preventDefault();
    void cuemeshClient
      .sendDccViewportInput(targetDcc, {
        kind: 'key',
        key: e.key,
        ctrl: e.ctrlKey || e.metaKey,
        shift: e.shiftKey,
        alt: e.altKey,
      })
      .then(scheduleImmediateRefresh);
  };

  const handleCaptureToChat = async () => {
    if (gridMode !== 1) {
      const compositeUrl = await buildMonitorWallComposite();
      if (!compositeUrl) {
        showToast('监视墙暂无可截取画面');
        return;
      }
      await injectCapturedImageToChat({
        dataUrl: compositeUrl,
        tag: `MONITOR-WALL-${gridMode}CH`,
        roi: null,
      });
      return;
    }
    const snap = frame?.frameUrl ? frame : await fetchFrame();
    if (!snap.frameUrl) {
      showToast('当前视口暂无可截取画面');
      return;
    }
    await injectCapturedImageToChat({
      dataUrl: snap.frameUrl,
      tag: (targetDcc || 'DCC').toUpperCase(),
      roi: null,
    });
  };

  const still = frame?.frameUrl !== brokenFrame ? frame?.frameUrl : null;
  const activeImgSrc = (!streamFailed && liveMjpegUrl) || still;
  const hasWindow = frame?.iconic || matchedInstance?.online;
  const retryPreview = () => setRetry((previous) => previous + 1);
  const retryButton = (
    <button type="button" data-testid="viewport-retry" onClick={retryPreview}
      className="shrink-0 whitespace-nowrap rounded-lg border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3 py-1.5 text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]">
      {t('viewport.retry')}
    </button>
  );
  const effectivePid = targetPid ?? frame?.pid ?? null;

  return (
    <div
      data-testid="dcc-live-viewport-stage"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--dcc-viewport-bg)] text-[var(--dcc-text)]"
    >
      {/* Unified Minimalist Single-Row Studio Header */}
      <div className="relative z-30 flex h-[34px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-2.5 text-[11px] select-none">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {dccChoices.length === 0 ? (
            <span
              data-testid="viewport-standby-status"
              className="inline-flex h-[24px] shrink-0 items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[10.5px] whitespace-nowrap text-[var(--dcc-muted)]"
            >
              <Monitor size={11} className="shrink-0 opacity-75" />
              <span>监看墙待机 · 0 实例在线</span>
            </span>
          ) : (
            dccChoices.map((choice) => {
              const active =
                choice.dccApp === targetDcc &&
                (choice.pid == null || targetPid == null || choice.pid === targetPid);
              return (
                <button
                  key={choice.key}
                  type="button"
                  data-dcc-pid={choice.pid ?? ''}
                  onClick={() =>
                    openDccLiveViewportTab(
                      choice.dccApp,
                      choice.pid ? `${choice.label} #${choice.pid}` : `${choice.label} 实时视口`,
                      choice.pid,
                    )
                  }
                  title={
                    choice.scene
                      ? `${choice.label}${choice.pid ? ` (PID ${choice.pid})` : ''} · ${choice.scene}`
                      : `${choice.label}${choice.pid ? ` (PID ${choice.pid})` : ''}`
                  }
                  className={`inline-flex h-[24px] shrink-0 items-center gap-1.5 rounded-full border px-2 text-[11px] whitespace-nowrap transition-colors ${
                    active
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'border-transparent text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-secondary)]'
                  }`}
                >
                  <DccBrandLogo dccApp={choice.dccApp} size={12} />
                  <span>{choice.label}</span>
                  {choice.online && (
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        choice.mcpConnected ? 'bg-[var(--dcc-connected)]' : 'bg-[var(--dcc-deferred)]'
                      }`}
                    />
                  )}
                </button>
              );
            })
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* Dynamic Multi-Screen Monitor Wall Selector: Auto / 1 / 2 / 4 / 8 / 16 / 24 */}
          <div className="relative" data-testid="viewport-layout-switcher">
            <button
              type="button"
              data-testid="viewport-layout-trigger"
              onClick={() => {
                setToolsMenuOpen(false);
                setLayoutMenuOpen((v) => !v);
              }}
              title="切换监视墙画面布局（支持自适应 / 1 / 2 / 4 / 8 / 16 / 24 屏）"
              className={`inline-flex h-[25px] shrink-0 items-center gap-1 rounded-[7px] border px-2 text-[10.5px] font-medium whitespace-nowrap transition-colors ${
                layoutMenuOpen || gridMode > 1
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <LayoutGrid size={10.5} className="shrink-0" />
              <span>{gridPreset === 'auto' ? `自适应(${gridMode}屏)` : `${gridMode}屏`}</span>
              <ChevronDown size={10} className="shrink-0 opacity-75" />
            </button>

            {layoutMenuOpen && (
              <div
                data-testid="viewport-layout-popover"
                className="absolute right-0 top-[31px] z-50 w-[212px] space-y-0.5 rounded-[10px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-pane)] p-1.5 text-[11px] shadow-2xl"
              >
                <div className="px-2 py-1 text-[10px] font-medium text-[var(--dcc-muted)]">
                  多屏监看墙布局（无硬编码占位）
                </div>
                {MONITOR_WALL_PRESETS.map(({ preset, label, desc }) => {
                  const selected = gridPreset === preset;
                  return (
                    <button
                      key={String(preset)}
                      type="button"
                      data-testid={`viewport-layout-${preset}`}
                      onClick={() => {
                        setCompareOpen(false);
                        closeSnip();
                        setLayoutMenuOpen(false);
                        setToolsMenuOpen(false);
                        setGridPreset(preset);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left transition-colors ${
                        selected
                          ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                          : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-medium leading-tight">{label}</div>
                        <div className="truncate text-[9.5px] text-[var(--dcc-muted)]">{desc}</div>
                      </div>
                      {selected && <Check size={11} className="shrink-0 text-[var(--dcc-connected)]" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            data-testid="viewport-annotate-btn"
            onClick={() => void handleOpenSnipOverlay()}
            title={
              gridMode > 1
                ? '框选监视墙任意区域截图（也可点击单个通道右上角剪刀放大框选）'
                : '精确框选视口局部区域截图（支持发送对话与复制）'
            }
            className={`grid h-[25px] w-[25px] shrink-0 place-items-center rounded-[7px] border transition-colors ${
              snipTarget
                ? 'border-[color-mix(in_srgb,var(--dcc-running)_60%,transparent)] bg-[color-mix(in_srgb,var(--dcc-running)_16%,transparent)] text-[var(--dcc-running)]'
                : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <Crop size={11.5} />
          </button>

          <button
            type="button"
            data-testid="viewport-capture-btn"
            onClick={() => void handleCaptureToChat()}
            title={gridMode > 1 ? `一键截取 ${gridMode} 屏全景监视墙发给对话` : '一键截取当前视口发给对话'}
            className="grid h-[25px] w-[25px] shrink-0 place-items-center rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-active)] hover:text-[var(--dcc-text)]"
          >
            <Camera size={11.5} />
          </button>

          <button
            type="button"
            data-testid="viewport-open-dcc-assistant-btn"
            onClick={() => {
              const origin =
                typeof window !== 'undefined' && /^https?:$/i.test(window.location.protocol)
                  ? window.location.origin
                  : 'http://127.0.0.1:4173';
              const params = new URLSearchParams({
                surface: 'auroraview',
                dcc: targetDcc,
              });
              if (typeof window !== 'undefined') {
                const parentCuemesh = new URLSearchParams(window.location.search).get('cuemesh');
                if (parentCuemesh) params.set('cuemesh', parentCuemesh);
              }
              const dockUrl = `${origin}/?${params.toString()}`;
              openBrowserTab(dockUrl, `${formatCleanDccTitle(targetDcc)} AI 助手`);
              showToast(`已打开 ${formatCleanDccTitle(targetDcc)} 内嵌 AI 助手同步面板`);
            }}
            title={`在右侧预览或联动 ${formatCleanDccTitle(targetDcc)} 内嵌 AI 助手（共享 CueMesh 主脑会话）`}
            className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[10.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
          >
            <MessageSquare size={10.5} className="shrink-0" />
            <span className="hidden xl:inline">AI 助手联动</span>
          </button>

          {/* Selectable High-FPS Target Pill (24 / 30 / 60 FPS) */}
          <button
            type="button"
            data-testid="viewport-fps-btn"
            onClick={() => {
              const next: ViewportFpsPreset = fpsPreset === 24 ? 30 : fpsPreset === 30 ? 60 : 24;
              setFpsPreset(next);
              showToast(`实时视口帧率目标已切换为 ${next} FPS`);
            }}
            title="点击切换实时视口帧率上限 (24 / 30 / 60 FPS)"
            className="inline-flex h-[25px] shrink-0 items-center rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 font-mono-tabular text-[10px] font-medium whitespace-nowrap text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
          >
            {targetFps} FPS
          </button>

          {/* Compact Live Pulse Dot with Real-Time Measured FPS */}
          <button
            type="button"
            data-testid="viewport-live-pill"
            onClick={() => setStreaming((v) => !v)}
            title={
              streaming
                ? `实时流运行中 (目标 ${targetFps}fps · 实测 ${measuredFps || targetFps}fps) · 点击暂停`
                : '实时流已暂停 · 点击恢复'
            }
            className={`inline-flex h-[25px] shrink-0 items-center gap-1 rounded-full border px-2 text-[10px] font-medium whitespace-nowrap transition-colors ${
              streaming
                ? 'border-[color-mix(in_srgb,var(--dcc-connected)_35%,transparent)] bg-[color-mix(in_srgb,var(--dcc-connected)_10%,transparent)] text-[var(--dcc-connected)]'
                : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                streaming ? (activeRunning ? 'dcc-pulse bg-[var(--dcc-running)]' : 'bg-[var(--dcc-connected)]') : 'bg-[var(--dcc-muted)]'
              }`}
            />
            <span>{streaming ? (measuredFps > 0 ? `LIVE ${measuredFps}` : 'LIVE') : '暂停'}</span>
          </button>

          {/* Overflow Director Tools Menu (`···`) — Keeps Header Ultra-Calm */}
          <div className="relative">
            <button
              type="button"
              data-testid="viewport-more-tools-btn"
              onClick={() => setToolsMenuOpen((v) => !v)}
              title="更多视口控制（跟随 Agent · 前后对比 · 直接操控 · 缩放）"
              className={`grid h-[25px] w-[25px] shrink-0 place-items-center rounded-[7px] border transition-colors ${
                toolsMenuOpen || compareOpen || remoteControl
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <MoreHorizontal size={12.5} />
            </button>

            {toolsMenuOpen && (
              <div
                data-testid="viewport-tools-popover"
                className="absolute right-0 top-[31px] z-50 w-[212px] space-y-1 rounded-[10px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-pane)] p-1.5 text-[11px] shadow-2xl"
              >
                <button
                  type="button"
                  data-testid="viewport-autofollow-btn"
                  onClick={() => setAutoFollowDccViewport(!autoFollowDccViewport)}
                  className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                >
                  <span className="inline-flex items-center gap-2 whitespace-nowrap">
                    <Radio size={11.5} className={autoFollowDccViewport ? 'text-[var(--dcc-connected)]' : 'text-[var(--dcc-muted)]'} />
                    <span>跟随 Agent 自动切屏</span>
                  </span>
                  {autoFollowDccViewport && <Check size={11} className="text-[var(--dcc-connected)]" />}
                </button>

                <button
                  type="button"
                  data-testid="viewport-compare-btn"
                  onClick={() => {
                    setToolsMenuOpen(false);
                    void handleToggleCompare();
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                >
                  <span className="inline-flex items-center gap-2 whitespace-nowrap">
                    <SplitSquareHorizontal size={11.5} className="text-[var(--dcc-secondary)]" />
                    <span>前后对比卷帘</span>
                  </span>
                  {compareOpen && <Check size={11} className="text-[var(--dcc-connected)]" />}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setToolsMenuOpen(false);
                    void handleMarkBefore();
                  }}
                  className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <Layers size={11.5} />
                  <span>{beforeFrameUrl ? '更新 Before 基准帧' : '标记 Before 基准帧'}</span>
                </button>

                <button
                  type="button"
                  data-testid="viewport-remote-control-btn"
                  onClick={() => {
                    closeSnip();
                    setCompareOpen(false);
                    setToolsMenuOpen(false);
                    if (!directControlAuthorized) {
                      showToast(DCC_VIEWPORT_INPUT_UNAVAILABLE);
                      setToolsMenuOpen(false);
                      return;
                    }
                    setRemoteControl((prev) => {
                      const next = !prev;
                      showToast(
                        next
                          ? t('viewport.remoteControlOnToast', '已开启 {{dcc}} 直接操控透传', { dcc: targetDcc.toUpperCase() })
                          : t('viewport.remoteControlOffToast', '已切回浏览模式'),
                      );
                      return next;
                    });
                  }}
                  disabled={!directControlAuthorized}
                  title={directControlAuthorized ? '使用精确 DCC-CUA 任务绑定后操作窗口' : DCC_VIEWPORT_INPUT_UNAVAILABLE}
                  className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="inline-flex items-center gap-2 whitespace-nowrap">
                    {remoteControl ? <MousePointerClick size={11.5} className="text-[var(--dcc-running)]" /> : <Hand size={11.5} className="text-[var(--dcc-secondary)]" />}
                    <span>{directControlAuthorized ? (remoteControl ? '退出直接操控' : '开启直接操控') : '仅预览（需要 DCC-CUA 绑定）'}</span>
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setToolsMenuOpen(false);
                    void snapLocalDccWindow(targetDcc, 'snap-side-by-side');
                  }}
                  className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <Columns2 size={11.5} />
                  <span>磁吸窗口至右侧分屏</span>
                </button>

                <div className="my-1 border-t border-[var(--dcc-divider)]" />

                <div className="flex items-center justify-between px-2 py-1 text-[10.5px] text-[var(--dcc-secondary)]">
                  <span>画面缩放</span>
                  <div className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-1 py-0.5">
                    <button type="button" onClick={() => setZoom((z) => clampZoom(z - 0.25))} className="p-0.5 hover:text-[var(--dcc-text)]">
                      <ZoomOut size={10.5} />
                    </button>
                    <button type="button" onClick={resetView} className="px-1 font-mono-tabular text-[10px] text-[var(--dcc-text)]">
                      {Math.round(zoom * 100)}%
                    </button>
                    <button type="button" onClick={() => setZoom((z) => clampZoom(z + 0.25))} className="p-0.5 hover:text-[var(--dcc-text)]">
                      <ZoomIn size={10.5} />
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setToolsMenuOpen(false);
                    setStreaming((v) => !v);
                  }}
                  className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  {streaming ? <Pause size={11.5} /> : <Play size={11.5} />}
                  <span>{streaming ? '暂停实时流' : '恢复实时流'}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Main Live Stage — Maximum Clean Canvas Area */}
      <div
        ref={stageRef}
        tabIndex={0}
        onWheel={handleStageWheel}
        onDoubleClick={(e) => {
          if (gridMode === 1 && !remoteControl && !snipTarget && !compareOpen && !(e.target as HTMLElement).closest('button')) {
            resetView();
          }
        }}
        onPointerDown={(e) => {
          if (toolsMenuOpen) setToolsMenuOpen(false);
          if (layoutMenuOpen) setLayoutMenuOpen(false);
          handlePointerDown(e);
        }}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onKeyDown={handleKeyDown}
        onContextMenu={(e) => {
          if (remoteControl) e.preventDefault();
        }}
        className={`relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden p-2 outline-none ${
          gridMode === 1 && remoteControl
            ? 'cursor-crosshair'
            : gridMode === 1 && zoom > 1
              ? 'cursor-grab active:cursor-grabbing'
              : 'cursor-default'
        }`}
      >
        {/* Multi-Screen Studio Monitor Wall (2 / 4 / 8 / 16 / 24 Channels) */}
        {gridMode !== 1 ? (
          <div className="flex h-full w-full min-h-0 flex-col gap-2">
            <div
              data-testid={`viewport-multigrid-${gridMode}`}
              style={{
                gridTemplateColumns: `repeat(${gridLayout.cols}, minmax(0, 1fr))`,
                gridTemplateRows: `repeat(${gridLayout.rows}, minmax(0, 1fr))`,
              }}
              className={`grid min-h-0 flex-1 ${gridMode >= 16 ? 'gap-1' : 'gap-1.5'}`}
            >
              {resolvedGridChoices.map((choice, idx) => (
                <MultiScreenViewportTile
                  key={`slot-${idx}-${choice?.key || 'standby'}`}
                  slotIndex={idx}
                  tileCount={gridMode}
                  choice={choice}
                  allChoices={dccChoices}
                  visible={visible}
                  streaming={streaming}
                  fps={Math.min(fpsPreset, gridLayout.maxFps)}
                  maxWidth={gridLayout.captureMaxWidth}
                  isFocused={Boolean(choice && choice.key === activeChoiceKey)}
                  isAgentTargeted={
                    activeRunning &&
                    Boolean(
                      choice &&
                        ((activeAgentDccHint && choice.dccApp === activeAgentDccHint) ||
                          (!activeAgentDccHint && choice.key === activeChoiceKey)),
                    )
                  }
                  buddyDispatch={resolveBuddyDispatchForDcc(
                    choice?.dccApp,
                    activeBuddyDispatches,
                    daemonBuddySessions,
                    false,
                    choice?.pid,
                    sharedHosts,
                  )}
                  onFrameReady={handleTileFrameReady}
                  onSelectChoice={(nextKey) => {
                    setSlotKeys((prev) => ({ ...prev, [idx]: nextKey }));
                  }}
                  onFocusSingle={(picked) => {
                    setGridPreset(1);
                    openDccLiveViewportTab(
                      picked.dccApp,
                      picked.pid ? `${picked.label} #${picked.pid}` : `${picked.label} 实时视口`,
                      picked.pid,
                    );
                  }}
                  onQuickCaptureTile={handleQuickCaptureTile}
                  onSnipTile={handleSnipTile}
                  onWakeSuccess={(title) =>
                    showToast(`已在后台静默唤醒 ${title} 视口`)
                  }
                />
              ))}
            </div>

            {(activeRunning || activeStep) && (
              <div
                data-testid="viewport-agent-hud"
                className="flex h-[32px] shrink-0 items-center justify-between gap-2 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] px-3 text-[11px] text-[var(--dcc-secondary)]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      activeRunning ? 'dcc-pulse bg-[var(--dcc-running)]' : 'bg-[var(--dcc-connected)]'
                    }`}
                  />
                  <span className="truncate text-[var(--dcc-text)]">
                    {activeRunning && activeStep
                      ? activeStep.text
                      : activeStep
                        ? `已完成 · ${activeStep.text}`
                        : `${gridMode}屏实时伴随视口就绪`}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {latestTurn?.steps && latestTurn.steps.length >= 2 && (
                    <span className="font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                      {latestTurn.steps.filter((s) => s.status === 'done').length}/{latestTurn.steps.length}
                    </span>
                  )}
                  {activeRunning && (
                    <button
                      type="button"
                      onClick={() => void cancelActiveRun()}
                      className="inline-flex h-[20px] shrink-0 items-center gap-1 rounded-[5px] border border-[color-mix(in_srgb,var(--dcc-danger)_45%,transparent)] bg-[color-mix(in_srgb,var(--dcc-danger)_12%,transparent)] px-2 text-[10px] font-medium whitespace-nowrap text-[var(--dcc-danger)]"
                    >
                      <Square size={8.5} />
                      <span>暂停</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
        <>
        {/* Unobstructed Single-Screen Stage — removed redundant floating telemetry bar */}

        {activeSingleIsHeadless && activeSingleChoice ? (
          <HeadlessWorkerTelemetryTile
            choice={activeSingleChoice}
            onJumpToParent={
              parentGuiChoiceForActive
                ? () =>
                    openDccLiveViewportTab(
                      parentGuiChoiceForActive.dccApp,
                      parentGuiChoiceForActive.label,
                      parentGuiChoiceForActive.pid,
                    )
                : undefined
            }
          />
        ) : loading && !frame ? (
          <div className="text-[12.5px] text-[var(--dcc-secondary)]">
            {t('viewport.connecting', '正在连接 {{dcc}} 实时伴随视口流…', {
              dcc: targetDcc.toUpperCase(),
            })}
          </div>
        ) : compareOpen && beforeFrameUrl && afterFrameUrl ? (
          /* Interactive Before / After Scene Diff Curtain (Dual Pointer + Range Guardrail) */
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 pt-8">
            <div
              ref={compareStageRef}
              data-testid="viewport-diff-curtain"
              onPointerDown={(e) => {
                compareDraggingRef.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                stepCompareFromPointer(e.clientX);
              }}
              onPointerMove={(e) => {
                if (compareDraggingRef.current || e.buttons === 1) {
                  stepCompareFromPointer(e.clientX);
                }
              }}
              onPointerUp={(e) => {
                compareDraggingRef.current = false;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
              className="relative max-h-[calc(100vh-230px)] max-w-full cursor-ew-resize overflow-hidden rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-viewport-panel)] shadow-2xl select-none"
            >
              <img
                src={afterFrameUrl}
                alt="After"
                draggable={false}
                className="block max-h-[calc(100vh-230px)] max-w-full object-contain"
              />
              <img
                src={beforeFrameUrl}
                alt="Before"
                draggable={false}
                style={{ clipPath: `inset(0 ${100 - compareSplitPct}% 0 0)` }}
                className="pointer-events-none absolute inset-0 h-full w-full object-contain"
              />
              <div
                style={{ left: `${compareSplitPct}%` }}
                className="pointer-events-none absolute top-0 bottom-0 w-[2px] -translate-x-1/2 bg-[var(--dcc-text)] shadow-lg"
              >
                <div className="absolute top-1/2 left-1/2 grid h-7 w-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] text-[10px] font-semibold text-[var(--dcc-text)] shadow-xl">
                  ⇄
                </div>
              </div>
              <span className="pointer-events-none absolute top-3 left-3 rounded-md border border-[var(--dcc-card-border)] bg-[color-mix(in_srgb,var(--dcc-viewport-panel)_85%,transparent)] px-2 py-0.5 text-[10px] font-semibold text-[var(--dcc-text)]">
                BEFORE
              </span>
              <span className="pointer-events-none absolute top-3 right-3 rounded-md border border-[var(--dcc-card-border)] bg-[color-mix(in_srgb,var(--dcc-viewport-panel)_85%,transparent)] px-2 py-0.5 text-[10px] font-semibold text-[var(--dcc-connected)]">
                AFTER
              </span>
            </div>
            <div className="flex w-full max-w-[420px] items-center gap-3 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-1.5 text-[11px] text-[var(--dcc-secondary)]">
              <span className="shrink-0 font-mono-tabular text-[10px]">BEFORE</span>
              <input
                type="range"
                data-testid="viewport-diff-slider"
                min={2}
                max={98}
                value={compareSplitPct}
                onInput={(e) => {
                  const val = Number((e.target as HTMLInputElement).value);
                  if (Number.isFinite(val)) setCompareSplitPct(val);
                }}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (Number.isFinite(val)) setCompareSplitPct(val);
                }}
                className="h-1.5 flex-1 cursor-ew-resize accent-[var(--dcc-running)]"
              />
              <span
                data-testid="viewport-diff-readout"
                className="w-10 shrink-0 text-right font-mono-tabular text-[10.5px] font-medium text-[var(--dcc-text)]"
              >
                {compareSplitPct}%
              </span>
              <button
                type="button"
                onClick={() => setCompareOpen(false)}
                className="shrink-0 rounded-full border border-[var(--dcc-border-strong)] px-2 py-0.5 text-[10px] whitespace-nowrap text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
              >
                返回实时
              </button>
            </div>
          </div>
        ) : activeImgSrc ? (
          <>
            <div
              className="relative flex max-h-full max-w-full items-center justify-center transition-transform duration-75"
              style={{
                transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                transformOrigin: 'center center',
              }}
            >
              <img
                ref={imgRef}
                data-testid="dcc-live-viewport-img"
                src={activeImgSrc}
                alt={frame?.windowTitle || targetDcc}
                draggable={false}
                onLoad={() => {
                  recordFrameDelivered();
                  if (!streamFailed && liveMjpegUrl) setStreamHealthy(true);
                  window.requestAnimationFrame(syncImageOverlayBounds);
                }}
                onError={() => {
                  if (!streamFailed && liveMjpegUrl) {
                    setStreamHealthy(false);
                    setStreamFailed(true);
                  } else {
                    setBrokenFrame(activeImgSrc);
                  }
                }}
                className={`max-h-[calc(100vh-124px)] max-w-full rounded-[10px] border bg-[var(--dcc-viewport-panel)] object-contain shadow-xl select-none ${
                  activeRunning
                    ? 'border-[color-mix(in_srgb,var(--dcc-running)_55%,transparent)]'
                    : remoteControl
                      ? 'border-[color-mix(in_srgb,var(--dcc-connected)_55%,transparent)]'
                      : 'border-[var(--dcc-card-border)]'
                }`}
              />
              {clickRipple && (
                <span
                  key={clickRipple.id}
                  style={{ left: `${clickRipple.x}%`, top: `${clickRipple.y}%` }}
                  className="pointer-events-none absolute h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--dcc-running)] bg-[color-mix(in_srgb,var(--dcc-running)_25%,transparent)] animate-ping"
                />
              )}
            </div>

            {/* Decoupled DPI-Safe Buddy Overlay (tracks exact painted image bounds, never bloated by CSS zoom!) */}
            <ViewportBuddyOverlay
              dispatch={activeSingleBuddyDispatch}
              tileDensity={1}
              contentBounds={imageOverlayBounds}
              suppressed={compareOpen || Boolean(snipTarget)}
            />

            {/* Floating Compact Wheel-Zoom Readout Pill (bottom-right) */}
            <div
              data-testid="viewport-zoom-hud"
              className="absolute right-3 bottom-3 z-20 inline-flex items-center gap-0.5 rounded-full border border-[var(--dcc-card-border)] bg-[color-mix(in_srgb,var(--dcc-pane)_90%,transparent)] px-1.5 py-0.5 text-[10px] text-[var(--dcc-secondary)] backdrop-blur-sm"
            >
              <button
                type="button"
                data-testid="viewport-zoom-out-btn"
                onClick={() =>
                  setZoom((z) => {
                    const next = clampZoom(z - 0.25);
                    if (next <= 1) setPan({ x: 0, y: 0 });
                    return next;
                  })
                }
                title="缩小画面（支持滚轮直接缩放）"
                className="grid h-[18px] w-[18px] place-items-center rounded-full hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <ZoomOut size={10} />
              </button>
              <button
                type="button"
                data-testid="viewport-zoom-readout"
                onClick={resetView}
                title="点击或双击画面重置 100% 适配"
                className="px-1 font-mono-tabular font-medium text-[var(--dcc-text)] hover:opacity-80"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                data-testid="viewport-zoom-in-btn"
                onClick={() => setZoom((z) => clampZoom(z + 0.25))}
                title="放大画面（支持滚轮直接缩放）"
                className="grid h-[18px] w-[18px] place-items-center rounded-full hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <ZoomIn size={10} />
              </button>
            </div>

            {/* Single Slim Unified Bottom Action Bar */}
            {(activeRunning || activeStep) && (
              <div
                data-testid="viewport-agent-hud"
                className="mt-2 flex h-[32px] w-full shrink-0 items-center justify-between gap-2 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] px-3 text-[11px] text-[var(--dcc-secondary)]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      activeRunning ? 'dcc-pulse bg-[var(--dcc-running)]' : 'bg-[var(--dcc-connected)]'
                    }`}
                  />
                  <span className="truncate text-[var(--dcc-text)]">
                    {activeRunning && activeStep
                      ? activeStep.text
                      : activeStep
                        ? `已完成 · ${activeStep.text}`
                        : `${formatCleanDccTitle(targetDcc || 'DCC')} 实时视口就绪`}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {latestTurn?.steps && latestTurn.steps.length >= 2 && (
                    <span
                      data-testid="viewport-pipeline-chapters"
                      className="font-mono-tabular text-[10px] text-[var(--dcc-muted)]"
                    >
                      {latestTurn.steps.filter((s) => s.status === 'done').length}/{latestTurn.steps.length}
                    </span>
                  )}
                  {activeRunning && (
                    <button
                      type="button"
                      onClick={() => void cancelActiveRun()}
                      className="inline-flex h-[20px] shrink-0 items-center gap-1 rounded-[5px] border border-[color-mix(in_srgb,var(--dcc-danger)_45%,transparent)] bg-[color-mix(in_srgb,var(--dcc-danger)_12%,transparent)] px-2 text-[10px] font-medium whitespace-nowrap text-[var(--dcc-danger)]"
                    >
                      <Square size={8.5} />
                      <span>暂停</span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="viewport-agent-hud-remote-control"
                    disabled={!directControlAuthorized}
                    onClick={() => {
                      if (!directControlAuthorized) {
                        showToast(DCC_VIEWPORT_INPUT_UNAVAILABLE);
                        return;
                      }
                      setRemoteControl((v) => !v);
                    }}
                    title={directControlAuthorized ? 'Use the exact DCC-CUA task binding to control the window' : DCC_VIEWPORT_INPUT_UNAVAILABLE}
                    className="inline-flex h-[20px] shrink-0 items-center rounded-[5px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[10px] whitespace-nowrap text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {remoteControl ? '退出接管' : '接管'}
                  </button>
                </div>
              </div>
            )}
          </>
        ) : !hasWindow && targetDcc && (streamFailed || brokenFrame || frame?.liveWindowFound) ? (
          <div role="status" className="flex max-h-full min-w-0 max-w-full flex-col items-center gap-3 overflow-y-auto p-4 text-center text-sm text-[var(--dcc-secondary)]">
            <Monitor size={22} aria-hidden />
            <span className="max-w-full break-words">{t('viewport.noFrame', { dcc: formatCleanDccTitle(targetDcc) })}</span>
            {retryButton}
          </div>
        ) : hasWindow ? (
          <div className="dcc-scroll-thin max-h-full w-full max-w-[440px] space-y-3 overflow-y-auto rounded-[13px] border border-[color-mix(in_srgb,var(--dcc-connected)_35%,transparent)] bg-[var(--dcc-viewport-panel)] p-4 text-center text-[12.5px] text-[var(--dcc-text)]">
            <div className="inline-flex items-center gap-2 rounded-full border border-[color-mix(in_srgb,var(--dcc-connected)_40%,transparent)] bg-[color-mix(in_srgb,var(--dcc-connected)_12%,transparent)] px-3 py-1 text-[11px] font-medium text-[var(--dcc-connected)]">
              <span className="h-2 w-2 rounded-full bg-[var(--dcc-connected)]" />
              <span>
                {frame?.iconic
                  ? `${targetDcc.toUpperCase()} 窗口处于最小化状态（DWM 暂停重绘）`
                  : `${targetDcc.toUpperCase()} 已通过 DCC-MCP 网关在线连接`}
              </span>
            </div>
            <div className="truncate font-semibold">
              {frame?.windowTitle || matchedInstance?.name || targetDcc.toUpperCase()}
            </div>
            <div className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
              {matchedInstance?.scene || matchedInstance?.protocol || 'MCP Connected'}
              {effectivePid ? ` · PID ${effectivePid}` : ''}
            </div>
            <div className="text-[11.5px] leading-relaxed text-[var(--dcc-secondary)]">
              {frame?.iconic ? '可尝试在后台恢复窗口以继续预览。' : t('viewport.noFrame', { dcc: formatCleanDccTitle(targetDcc) })}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {!frame?.iconic && retryButton}
              <button
                type="button"
                data-testid="viewport-wake-behind-btn"
                disabled={waking}
                onClick={() => void handleWakeBehind()}
                className="inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] bg-[var(--dcc-send-bg)] px-3.5 text-[11.5px] font-medium text-[var(--dcc-send-fg)] hover:opacity-90 disabled:opacity-60"
              >
                <Eye size={12} />
                <span>{waking ? '正在后台唤醒…' : '后台静默唤醒视口（不抢焦点）'}</span>
              </button>
              <button
                type="button"
                onClick={() => void snapLocalDccWindow(targetDcc, 'focus-dcc')}
                className="inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
              >
                <ExternalLink size={11.5} />
                <span>前置窗口</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex h-full w-full flex-col overflow-hidden rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-viewport-panel)]">
            <div className="flex h-[26px] shrink-0 items-center justify-between border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-2.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--dcc-muted)] opacity-50" />
                <span>CH-01 · MONITOR STANDBY</span>
              </span>
              <span>{targetDcc ? formatCleanDccTitle(targetDcc).toUpperCase() : 'AUTO DISCOVERY'}</span>
            </div>
            <div className="min-h-0 flex-1">
              <MonitorStandbyBackdrop
                channelLabel="CH-01"
                dense={false}
                subtitle={
                  targetDcc
                    ? `${formatCleanDccTitle(targetDcc)} 暂未检测到运行窗口 · 可在右上角切换 4/8/16/24 屏监看墙`
                    : '尚未连接 DCC 实例 · 启动任意支持的创作软件后自动上墙，亦可直接切换 4/8/16/24 屏监看墙'
                }
              />
            </div>
          </div>
        )}
        </>
        )}

        {/* Full-Stage Magnified Snipaste-Style Screenshot Overlay (Single & Multi-Screen) */}
        {snipTarget && (
          <ViewportSnipOverlay
            target={snipTarget}
            onConfirmToChat={injectCapturedImageToChat}
            onCopiedToClipboard={(msg) => showToast(msg)}
            onCancel={closeSnip}
          />
        )}
      </div>
    </div>
  );
}
