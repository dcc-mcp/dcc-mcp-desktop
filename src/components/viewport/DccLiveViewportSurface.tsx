import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Camera,
  Columns2,
  ExternalLink,
  Hand,
  Maximize2,
  MousePointerClick,
  Pause,
  Play,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { cuemeshClient } from '../../api/cuemeshClient';
import { DccBrandLogo } from '../DccBrandLogo';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { DccLiveFramePayload, RightTab } from '../../types/workbench';
import {
  DCC_VIEWPORT_INPUT_UNAVAILABLE,
  isDccViewportInputAuthorized,
} from '../../lib/dccViewportInputAuthorization';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3.0;

export function DccLiveViewportSurface({ tab }: { tab: RightTab }) {
  const { t } = useTranslation();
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

  // Remote-desktop zoom, pan, and interactive pass-through control state.
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [remoteControl, setRemoteControl] = useState(false);
  const [clickRipple, setClickRipple] = useState<{ x: number; y: number; id: number } | null>(null);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const panDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null,
  );
  const remoteDragRef = useRef<{
    startNx: number;
    startNy: number;
    startClientX: number;
    startClientY: number;
    button: 'left' | 'right' | 'middle';
  } | null>(null);

  // The legacy viewport route has no exact DCC-CUA task, HWND, process, and
  // observation binding. Keep it preview-only until one is supplied by the
  // native task flow.
  const viewportInputAuthorized = isDccViewportInputAuthorized(null, frame?.pid);

  const dccChoices = useMemo(() => {
    const base = ['maya', 'blender', 'houdini', 'unreal', 'krita'];
    for (const inst of instances) {
      const k = inst.dccApp.toLowerCase();
      if (!base.includes(k)) base.unshift(k);
    }
    return base;
  }, [instances]);

  const fetchFrame = useCallback(async () => {
    const data = await cuemeshClient.getDccLiveFrame(targetDcc);
    setFrame(data);
    setLoading(false);
  }, [targetDcc]);

  useEffect(() => {
    setLoading(true);
    void fetchFrame();
    if (!streaming) return;
    // Faster polling cadence (~500ms) during active remote pass-through control.
    const intervalMs = remoteControl ? 500 : 1800;
    const timer = window.setInterval(() => {
      void fetchFrame();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [targetDcc, streaming, remoteControl, fetchFrame]);

  const scheduleImmediateRefresh = useCallback(() => {
    window.setTimeout(() => {
      void fetchFrame();
    }, 120);
  }, [fetchFrame]);

  const clampZoom = (next: number) =>
    Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next)) * 100) / 100;

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const toNormalizedCoords = (clientX: number, clientY: number): { nx: number; ny: number } | null => {
    const img = imgRef.current;
    if (!img) return null;
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const nx = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const ny = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    return { nx, ny };
  };

  const showRippleAt = (nx: number, ny: number) => {
    const id = Date.now();
    setClickRipple({ x: nx * 100, y: ny * 100, id });
    window.setTimeout(() => {
      setClickRipple((curr) => (curr?.id === id ? null : curr));
    }, 420);
  };

  const handleStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || !remoteControl) {
      if (e.ctrlKey || zoom !== 1) {
        e.preventDefault();
        const step = e.deltaY < 0 ? 0.2 : -0.2;
        setZoom((prev) => {
          const next = clampZoom(prev + step);
          if (next <= 1) setPan({ x: 0, y: 0 });
          return next;
        });
      }
      return;
    }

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

    if (!remoteControl) {
      if (zoom > 1 && e.button === 0) {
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
    if (!drag) return;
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
    if (!remoteControl) return;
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

  const handleCaptureToChat = () => {
    if (!frame?.frameUrl) return;
    const dataUrl = frame.frameUrl;
    const base64Data =
      dataUrl.startsWith('data:') && dataUrl.includes(',') ? dataUrl.split(',')[1]! : '';
    const label = `${targetDcc}_live_viewport_${Date.now().toString(36)}.bmp`;
    useWorkbenchStore.setState((s) => ({
      pendingImages: [
        ...s.pendingImages,
        {
          id: `img_dcc_${Date.now()}`,
          name: label,
          mimeType: dataUrl.startsWith('data:image/bmp') ? 'image/bmp' : 'image/jpeg',
          dataUrl,
          base64Data,
          kind: 'viewport',
        },
      ],
      railView: 'home',
    }));
    showToast(
      t('viewport.capturedToChat', 'Captured {{dcc}} viewport frame to chat composer', {
        dcc: targetDcc.toUpperCase(),
      }),
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-viewport-bg)]">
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
                className={`inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11px] whitespace-nowrap transition-colors ${
                  active
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'border-transparent text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-secondary)]'
                }`}
              >
                <DccBrandLogo dccApp={dccKey} size={12} />
                <span className="capitalize">{dccKey}</span>
                {online && <span className="h-1.5 w-1.5 rounded-full bg-[var(--dcc-connected)]" />}
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {/* Interactive Remote Pass-Through Control Toggle */}
          <button
            type="button"
            disabled={!viewportInputAuthorized}
            onClick={() => {
              if (!viewportInputAuthorized) {
                showToast(DCC_VIEWPORT_INPUT_UNAVAILABLE);
                return;
              }
              setRemoteControl((prev) => {
                const next = !prev;
                showToast(
                  next
                    ? t(
                        'viewport.remoteControlOnToast',
                        '{{dcc}} remote pass-through enabled (clicks, drags, scroll, and shortcuts forward directly)',
                        { dcc: targetDcc.toUpperCase() },
                      )
                    : t('viewport.remoteControlOffToast', 'Switched back to view & zoom mode'),
                );
                return next;
              });
            }}
            title={t(
              'viewport.remoteControlTooltip',
              'Forward clicks, drags, scroll, and keyboard shortcuts directly to the target DCC window',
            )}
            className={`inline-flex h-[26px] shrink-0 items-center gap-1 rounded-[7px] border px-2 text-[10.5px] whitespace-nowrap ${
              remoteControl
                ? 'border-[color-mix(in_srgb,var(--dcc-running)_60%,transparent)] bg-[color-mix(in_srgb,var(--dcc-running)_15%,transparent)] font-medium text-[var(--dcc-running)]'
                : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
            }`}
          >
            {remoteControl ? <MousePointerClick size={11} /> : <Hand size={11} />}
            <span>
              {remoteControl
                ? t('viewport.controlling', 'Controlling')
                : t('viewport.remoteControl', 'Remote Control')}
            </span>
          </button>

          {/* Zoom Controls */}
          <div className="hidden items-center rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-0.5 sm:inline-flex">
            <button
              type="button"
              onClick={() => setZoom((z) => clampZoom(z - 0.25))}
              title={t('viewport.zoomOut', 'Zoom out')}
              className="grid h-[20px] w-[20px] place-items-center rounded text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
            >
              <ZoomOut size={11} />
            </button>
            <button
              type="button"
              onClick={resetView}
              title={t('viewport.resetZoom', 'Reset zoom and pan (100%)')}
              className="px-1.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => clampZoom(z + 0.25))}
              title={t('viewport.zoomIn', 'Zoom in')}
              className="grid h-[20px] w-[20px] place-items-center rounded text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
            >
              <ZoomIn size={11} />
            </button>
            {zoom !== 1 && (
              <button
                type="button"
                onClick={resetView}
                title={t('viewport.fitWindow', 'Fit to window')}
                className="grid h-[20px] w-[20px] place-items-center rounded text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
              >
                <Maximize2 size={10} />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setStreaming((v) => !v)}
            title={
              streaming
                ? t('viewport.pauseStream', 'Pause DWM live viewport stream')
                : t('viewport.resumeStream', 'Resume DWM live viewport stream')
            }
            className={`inline-flex h-[26px] shrink-0 items-center gap-1 rounded-[7px] border px-2 text-[10.5px] whitespace-nowrap ${
              streaming
                ? 'border-[color-mix(in_srgb,var(--dcc-connected)_40%,transparent)] bg-[color-mix(in_srgb,var(--dcc-connected)_10%,transparent)] text-[var(--dcc-connected)]'
                : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)]'
            }`}
          >
            {streaming ? <Pause size={10.5} /> : <Play size={10.5} />}
            <span>{streaming ? 'LIVE' : t('viewport.paused', 'Paused')}</span>
          </button>

          <button
            type="button"
            onClick={() => void snapLocalDccWindow(targetDcc, 'snap-side-by-side')}
            title={t(
              'viewport.magneticSnapTooltip',
              'Snap native DCC window side-by-side to the right 62% of the screen for zero-latency native input',
            )}
            className="inline-flex h-[26px] shrink-0 items-center gap-1 rounded-[7px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2 text-[11px] font-medium whitespace-nowrap text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
          >
            <Columns2 size={11.5} />
            <span className="hidden lg:inline">{t('viewport.magneticSnap', 'Snap Split')}</span>
          </button>

          <button
            type="button"
            onClick={() => void snapLocalDccWindow(targetDcc, 'focus-dcc')}
            title={t('viewport.focusWindow', 'Bring target DCC window to foreground')}
            className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
          >
            <ExternalLink size={11.5} />
          </button>

          {frame?.frameUrl && (
            <button
              type="button"
              onClick={handleCaptureToChat}
              className="inline-flex h-[26px] shrink-0 items-center gap-1 rounded-[7px] bg-[var(--dcc-send-bg)] px-2 text-[11px] font-medium whitespace-nowrap text-[var(--dcc-send-fg)]"
            >
              <Camera size={11.5} />
              <span className="hidden xl:inline">{t('viewport.captureToChat', 'Capture')}</span>
            </button>
          )}
        </div>
      </div>

      <div
        ref={stageRef}
        tabIndex={0}
        onWheel={handleStageWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onKeyDown={handleKeyDown}
        onContextMenu={(e) => {
          if (remoteControl) e.preventDefault();
        }}
        className={`relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden p-4 outline-none ${
          remoteControl
            ? 'cursor-crosshair'
            : zoom > 1
              ? 'cursor-grab active:cursor-grabbing'
              : 'cursor-default'
        }`}
      >
        {loading && !frame ? (
          <div className="text-[12.5px] text-white/70">
            {t('viewport.connecting', 'Connecting to {{dcc}} viewport via non-invasive DWM stream...', {
              dcc: targetDcc.toUpperCase(),
            })}
          </div>
        ) : frame?.frameUrl ? (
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
                src={frame.frameUrl}
                alt={frame.windowTitle || targetDcc}
                draggable={false}
                className={`max-h-[calc(100vh-190px)] max-w-full rounded-[11px] border bg-[var(--dcc-viewport-panel)] object-contain shadow-2xl select-none ${
                  remoteControl ? 'border-[color-mix(in_srgb,var(--dcc-running)_60%,transparent)]' : 'border-white/10'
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

            <div className="mt-2.5 flex w-full flex-wrap items-center justify-between gap-2 text-[11px] text-white/65">
              <span className="min-w-0 truncate font-mono-tabular">
                {frame.source === 'win32_dwm'
                  ? t('viewport.streamActive', '● DWM Live Stream · {{title}} (PID {{pid}})', {
                      title: frame.windowTitle,
                      pid: frame.pid,
                    })
                  : t(
                      'viewport.snapshotFallback',
                      '○ No foreground {{dcc}} window detected · Showing latest snapshot ({{name}})',
                      { dcc: targetDcc.toUpperCase(), name: frame.snapshotName || 'latest' },
                    )}
              </span>
              <span className="shrink-0 text-white/45">
                {remoteControl
                  ? t(
                      'viewport.remoteActiveHint',
                      'Remote control active · Click, drag, scroll, and shortcuts forward to window · Ctrl+Wheel to zoom',
                    )
                  : t(
                      'viewport.viewHint',
                      'Ctrl+Wheel to zoom · Drag to pan when zoomed · Enable Remote Control for input pass-through',
                    )}
              </span>
            </div>
          </>
        ) : (
          <div className="max-w-[380px] space-y-2 rounded-[13px] border border-white/10 bg-[var(--dcc-viewport-panel)] p-5 text-center text-[12.5px] text-white/80">
            <div className="font-semibold">
              {t('viewport.noWindowTitle', '{{dcc}} window not detected', {
                dcc: targetDcc.toUpperCase(),
              })}
            </div>
            <div className="text-[11.5px] text-white/55">
              {t(
                'viewport.noWindowDesc',
                'Launch {{dcc}} to stream its live viewport via Windows DWM with zoom/pan, remote input pass-through, and side-by-side snap.',
                { dcc: targetDcc.toUpperCase() },
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
