import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, RotateCcw, X } from 'lucide-react';
import { SnapshotCameraIcon } from '@auroraview/icons/ui/snapshot-camera';
import {
  clientPointToImageNormalized,
  computeRenderedImageRect,
  cropFrameToDataUrl,
  normalizeRegion,
  type BoxRect,
  type NormalizedRegion,
} from './viewportGeometry';

export interface SnipSessionTarget {
  /** Frame image data URL or snapshot URL to snip from. */
  srcUrl: string;
  /** Short tag injected into chat, e.g. `SPEEDTREE`, `UNREAL`, or `MONITOR-WALL-4CH`. */
  tag: string;
  /** Human-readable header caption, e.g. `CH-01 · SpeedTree 10.0.0`. */
  title: string;
}

interface ViewportSnipOverlayProps {
  target: SnipSessionTarget;
  onConfirmToChat: (payload: {
    dataUrl: string;
    tag: string;
    roi: NormalizedRegion | null;
    width: number;
    height: number;
  }) => Promise<void>;
  onCopiedToClipboard: (message: string) => void;
  onCancel: () => void;
}

export function ViewportSnipOverlay({
  target,
  onConfirmToChat,
  onCopiedToClipboard,
  onCancel,
}: ViewportSnipOverlayProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragStartRef = useRef<{ nx: number; ny: number } | null>(null);

  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [paintedRect, setPaintedRect] = useState<BoxRect | null>(null);
  const [selection, setSelection] = useState<NormalizedRegion | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);

  const syncPaintedRect = useCallback(() => {
    const stage = stageRef.current;
    const img = imgRef.current;
    if (!stage || !img) return;
    const sRect = stage.getBoundingClientRect();
    const iRect = img.getBoundingClientRect();
    const content = computeRenderedImageRect(
      {
        left: iRect.left - sRect.left,
        top: iRect.top - sRect.top,
        width: iRect.width,
        height: iRect.height,
      },
      img.naturalWidth || naturalSize.w,
      img.naturalHeight || naturalSize.h,
    );
    setPaintedRect(content);
  }, [naturalSize.w, naturalSize.h]);

  useEffect(() => {
    syncPaintedRect();
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => syncPaintedRect());
    ro.observe(stage);
    return () => ro.disconnect();
  }, [syncPaintedRect]);

  const toNormalized = (clientX: number, clientY: number) => {
    const stage = stageRef.current;
    if (!stage || !paintedRect) return null;
    const sRect = stage.getBoundingClientRect();
    return clientPointToImageNormalized(clientX - sRect.left, clientY - sRect.top, paintedRect);
  };

  const commitCrop = useCallback(
    async (fullFrame = false) => {
      setBusy(true);
      try {
        if (fullFrame || !selection) {
          await onConfirmToChat({
            dataUrl: target.srcUrl,
            tag: target.tag,
            roi: null,
            width: naturalSize.w,
            height: naturalSize.h,
          });
          return;
        }
        const norm = normalizeRegion(selection);
        if (norm.x2 - norm.x1 < 0.015 || norm.y2 - norm.y1 < 0.015) {
          await onConfirmToChat({
            dataUrl: target.srcUrl,
            tag: target.tag,
            roi: null,
            width: naturalSize.w,
            height: naturalSize.h,
          });
          return;
        }
        const cropped = await cropFrameToDataUrl(target.srcUrl, norm);
        if (!cropped) {
          onCopiedToClipboard('局部裁剪失败，请重新框选后重试');
          return;
        }
        await onConfirmToChat({
          dataUrl: cropped.dataUrl,
          tag: target.tag,
          roi: norm,
          width: cropped.width,
          height: cropped.height,
        });
      } finally {
        setBusy(false);
      }
    },
    [selection, target, naturalSize, onConfirmToChat],
  );

  const copyCrop = useCallback(async () => {
    setBusy(true);
    try {
      const cropped = selection ? await cropFrameToDataUrl(target.srcUrl, selection) : null;
      if (selection && !cropped) {
        onCopiedToClipboard('局部裁剪失败，请重新框选后重试');
        return;
      }
      const dataUrl = cropped?.dataUrl ?? target.srcUrl;
      if (typeof navigator !== 'undefined' && navigator.clipboard && 'write' in navigator.clipboard && typeof ClipboardItem !== 'undefined') {
        const res = await fetch(dataUrl);
        const blob = await res.blob();
        const pngBlob = blob.type === 'image/png' ? blob : await convertBlobToPng(dataUrl);
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
        onCopiedToClipboard(`已复制 ${target.title} 截图到剪贴板`);
      } else {
        onCopiedToClipboard('当前环境不支持直接写入图片剪贴板，请点“发送到对话”');
      }
    } catch {
      onCopiedToClipboard('复制图片失败，可直接点“发送到对话”');
    } finally {
      setBusy(false);
    }
  }, [selection, target, onCopiedToClipboard]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      } else if (e.key === 'Enter' && selection && !dragging) {
        e.preventDefault();
        void commitCrop(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel, selection, dragging, commitCrop]);

  const norm = selection ? normalizeRegion(selection) : null;
  const hasValidBox = Boolean(norm && norm.x2 - norm.x1 >= 0.015 && norm.y2 - norm.y1 >= 0.015);
  const pixelW = norm && naturalSize.w > 0 ? Math.round((norm.x2 - norm.x1) * naturalSize.w) : 0;
  const pixelH = norm && naturalSize.h > 0 ? Math.round((norm.y2 - norm.y1) * naturalSize.h) : 0;

  return (
    <div
      data-testid="viewport-snip-overlay"
      className="absolute inset-0 z-40 flex flex-col bg-[color-mix(in_srgb,var(--dcc-viewport-bg)_96%,transparent)] select-none"
    >
      {/* Top Snip Mode Control Strip */}
      <div className="flex h-[34px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-border-strong)] bg-[var(--dcc-pane)] px-3 text-[11px]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--dcc-running)]" />
          <span className="truncate font-medium text-[var(--dcc-text)]">
            精确截图 · {target.title}
          </span>
          <span className="hidden truncate text-[10.5px] text-[var(--dcc-muted)] sm:inline">
            拖动框选局部区域 · Enter 发送 · Esc 退出
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            data-testid="snip-capture-full-btn"
            disabled={busy}
            onClick={() => void commitCrop(true)}
            className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[10.5px] text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
          >
            <SnapshotCameraIcon decorative size={10.5} />
            <span>截全图发对话</span>
          </button>
          <button
            type="button"
            data-testid="snip-cancel-btn"
            onClick={onCancel}
            className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[10.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
          >
            <X size={11} />
            <span>取消</span>
          </button>
        </div>
      </div>

      {/* Magnified Interactive Snip Canvas */}
      <div
        ref={stageRef}
        data-testid="snip-canvas-stage"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          if ((e.target as HTMLElement).closest('button')) return;
          const pt = toNormalized(e.clientX, e.clientY);
          if (!pt) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          dragStartRef.current = { nx: pt.nx, ny: pt.ny };
          setDragging(true);
          setSelection({ x1: pt.nx, y1: pt.ny, x2: pt.nx, y2: pt.ny });
        }}
        onPointerMove={(e) => {
          if (!dragStartRef.current) return;
          const pt = toNormalized(e.clientX, e.clientY);
          if (!pt) return;
          setSelection({
            x1: dragStartRef.current.nx,
            y1: dragStartRef.current.ny,
            x2: pt.nx,
            y2: pt.ny,
          });
        }}
        onPointerUp={(e) => {
          if (!dragStartRef.current) return;
          dragStartRef.current = null;
          setDragging(false);
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
        className="relative flex min-h-0 flex-1 cursor-crosshair items-center justify-center overflow-hidden p-3"
      >
        <img
          ref={imgRef}
          src={target.srcUrl}
          alt={target.title}
          draggable={false}
          onLoad={(e) => {
            const el = e.currentTarget;
            setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
            window.requestAnimationFrame(syncPaintedRect);
          }}
          className="h-full w-full rounded-[8px] object-contain"
        />

        {/* Exact Painted-Image Coordinate Overlay */}
        {paintedRect && paintedRect.width > 16 && paintedRect.height > 16 && (
          <div
            style={{
              left: `${paintedRect.left}px`,
              top: `${paintedRect.top}px`,
              width: `${paintedRect.width}px`,
              height: `${paintedRect.height}px`,
            }}
            className="pointer-events-none absolute overflow-visible rounded-[6px]"
          >
            {/* Subtle dimmed veil over unselected regions */}
            {norm && hasValidBox ? (
              <>
                <div
                  style={{
                    left: `${norm.x1 * 100}%`,
                    top: `${norm.y1 * 100}%`,
                    width: `${(norm.x2 - norm.x1) * 100}%`,
                    height: `${(norm.y2 - norm.y1) * 100}%`,
                    boxShadow: '0 0 0 9999px color-mix(in srgb, var(--dcc-viewport-bg) 56%, transparent)',
                  }}
                  data-testid="snip-selection-box"
                  className="absolute rounded-[3px] border-2 border-[var(--dcc-running)]"
                >
                  {/* Dimension & Percentage Readout */}
                  <div className="absolute -top-6 left-0 inline-flex items-center gap-1.5 whitespace-nowrap rounded bg-[var(--dcc-pane)] px-1.5 py-0.5 font-mono-tabular text-[10px] font-medium text-[var(--dcc-text)] shadow-md">
                    {pixelW > 0 && pixelH > 0 ? <span>{pixelW}×{pixelH}px</span> : null}
                    <span className="text-[var(--dcc-muted)]">
                      x{Math.round(norm.x1 * 100)}-{Math.round(norm.x2 * 100)}% y{Math.round(norm.y1 * 100)}-{Math.round(norm.y2 * 100)}%
                    </span>
                  </div>

                  {/* Floating Snipaste-Style Confirm Toolbar */}
                  {!dragging && (
                    <div
                      style={{
                        top: norm.y2 > 0.84 ? 'auto' : 'calc(100% + 8px)',
                        bottom: norm.y2 > 0.84 ? 'calc(100% + 8px)' : 'auto',
                      }}
                      className="pointer-events-auto absolute right-0 z-50 flex items-center gap-1 rounded-[8px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-pane)] p-1 shadow-2xl"
                    >
                      <button
                        type="button"
                        data-testid="snip-confirm-chat-btn"
                        disabled={busy}
                        onClick={() => void commitCrop(false)}
                        className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] bg-[var(--dcc-send-bg)] px-2.5 text-[10.5px] font-medium text-[var(--dcc-send-fg)] hover:opacity-90 disabled:opacity-60"
                      >
                        <Check size={11} />
                        <span>发送到对话</span>
                      </button>
                      <button
                        type="button"
                        data-testid="snip-copy-btn"
                        disabled={busy}
                        onClick={() => void copyCrop()}
                        className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[10.5px] text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
                      >
                        <Copy size={10.5} />
                        <span>复制</span>
                      </button>
                      <button
                        type="button"
                        data-testid="snip-reset-btn"
                        onClick={() => setSelection(null)}
                        title="重新框选"
                        className="grid h-[24px] w-[24px] shrink-0 place-items-center rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                      >
                        <RotateCcw size={10.5} />
                      </button>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="flex h-full w-full items-center justify-center">
                <div className="rounded-full border border-[var(--dcc-border-strong)] bg-[color-mix(in_srgb,var(--dcc-pane)_88%,transparent)] px-3 py-1 text-[11px] text-[var(--dcc-text)] shadow-lg">
                  在画面上按住左键拖动框选局部区域
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

async function convertBlobToPng(dataUrl: string): Promise<Blob> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('load failed'));
    img.src = dataUrl;
  });
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || 1;
  canvas.height = img.naturalHeight || 1;
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.drawImage(img, 0, 0);
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('png encode failed'))), 'image/png');
  });
}
