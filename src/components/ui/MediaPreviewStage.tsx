/**
 * Reusable interactive Image & Video Preview Stage (`MediaPreviewStage.tsx`).
 *
 * Provides zoom/reset, click-to-lightbox, frame-stepping for video, and graceful
 * error recovery (retry / open externally / copy source) so local or bridge media
 * never renders as a silent broken icon.
 */

import { memo, useEffect, useRef, useState, type RefObject } from 'react';
import { AlertCircle, Copy, ExternalLink, RotateCw, ZoomIn, ZoomOut } from 'lucide-react';
import { openExternalUrl, openPathInOs } from '../../api/workbenchCommands';
import { classifyVideoMediaError, type ClassifiedMediaError } from '../../lib/mediaPreview';
import { detectPlatformCapabilities, isLoopbackHostname } from '../../platform/platformAdapter';
import { mediaFrameAt, type VideoFrameReport } from './videoFrame';

function externalMediaTarget(url: string | undefined, path: string | undefined, desktop: boolean) {
  if (!url) return desktop && path ? { target: path, local: true } : null;
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const source = new URL(url);
    if (source.username || source.password) return null;
    if (desktop && path && isLoopbackHostname(source.hostname)) return { target: path, local: true };
    return { target: url, local: false };
  } catch {
    return null;
  }
}

export interface MediaPreviewStageProps {
  url?: string;
  /** Original underlying file path, used for external playback actions. */
  filePath?: string;
  title: string;
  mediaKind?: 'image' | 'video';
  videoRef?: RefObject<HTMLVideoElement | null>;
  videoLoop?: boolean;
  /** Constant FPS declared by the host or source; omit for unknown/variable-rate media. */
  sourceFps?: number;
  /** True when workspace file pre-read failed (even without an HTTP status code). */
  initialError?: boolean;
  /** HTTP status code from workspace file pre-read failure (e.g. 403/404). */
  initialErrorStatus?: number;
  onVideoFrameChange?: (report: VideoFrameReport) => void;
  /** Return true when the host handled the reload; otherwise remount the exact source. */
  onReload?: (url: string) => boolean | void;
  onZoomLightbox?: (url: string) => void;
  onCopiedPath?: () => void;
}

export const MediaPreviewStage = memo(function MediaPreviewStage({
  url,
  filePath,
  title,
  mediaKind = 'image',
  videoRef,
  videoLoop = true,
  sourceFps,
  initialError,
  initialErrorStatus,
  onVideoFrameChange,
  onReload,
  onZoomLightbox,
  onCopiedPath,
}: MediaPreviewStageProps) {
  const hasInitialError = Boolean(initialError || initialErrorStatus);
  const [zoom, setZoom] = useState(1);
  const [failed, setFailed] = useState(hasInitialError);
  const [videoError, setVideoError] = useState<ClassifiedMediaError | null>(() =>
    hasInitialError ? classifyVideoMediaError(null, initialErrorStatus ?? null) : null,
  );
  const [retryNonce, setRetryNonce] = useState(0);
  const [openError, setOpenError] = useState<string | null>(null);
  const errorProbeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setZoom(1);
    setFailed(hasInitialError);
    setVideoError(hasInitialError ? classifyVideoMediaError(null, initialErrorStatus ?? null) : null);
    setRetryNonce(0);
    setOpenError(null);
    return () => {
      errorProbeAbortRef.current?.abort();
      errorProbeAbortRef.current = null;
    };
  }, [url, hasInitialError, initialErrorStatus]);

  const caps = detectPlatformCapabilities();
  const externalTarget = externalMediaTarget(url, filePath, caps.isTauri && !caps.isRemoteOrigin);

  const handleOpenExternally = (target: string, useNativePath: boolean) => {
    setOpenError(null);
    const op = useNativePath ? openPathInOs(target) : openExternalUrl(target);
    void Promise.resolve(op).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      setOpenError(`外部打开失败：${msg}`);
    });
  };

  const probeVideoErrorStatus = (sourceUrl: string, code: number | null) => {
    if (!/^(?:https?:\/\/|\/)/i.test(sourceUrl)) return;
    errorProbeAbortRef.current?.abort();
    const ac = new AbortController();
    errorProbeAbortRef.current = ac;
    void fetch(sourceUrl, { method: 'HEAD', signal: ac.signal })
      .then((res) => {
        if (ac.signal.aborted) return;
        if (
          res.status === 401 ||
          res.status === 403 ||
          res.status === 404 ||
          res.status === 410 ||
          res.status >= 500
        ) {
          setVideoError(classifyVideoMediaError(code, res.status));
        }
      })
      .catch(() => undefined);
  };

  // Retry reloads the exact source (or asks the host to do so); never mutate opaque/signed URIs.
  const effectiveUrl = url;
  const displaySource = effectiveUrl || filePath || '';

  const clampZoom = (next: number) => Math.round(Math.min(3, Math.max(0.5, next)) * 100) / 100;

  if (!effectiveUrl && !failed) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center bg-[var(--dcc-viewport-bg)] p-6 text-[12.5px] text-[var(--dcc-muted)]">
        暂无可预览的媒体资源
      </div>
    );
  }

  return (
    <div
      onWheel={(e) => {
        if (mediaKind !== 'image' || !e.ctrlKey) return;
        e.preventDefault();
        setZoom((z) => clampZoom(z + (e.deltaY < 0 ? 0.2 : -0.2)));
      }}
      className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto bg-[var(--dcc-viewport-bg)] p-5"
    >
      {mediaKind === 'image' && !failed && (
        <div className="absolute right-3 top-3 z-10 inline-flex items-center gap-0.5 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]/90 p-0.5 text-[10.5px] backdrop-blur-sm select-none">
          <button
            type="button"
            onClick={() => setZoom((z) => clampZoom(z - 0.25))}
            title="缩小"
            aria-label="缩小"
            className="grid h-6 w-6 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <ZoomOut size={12} />
          </button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            title="重置为 100%"
            className="px-1.5 font-mono-tabular text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => clampZoom(z + 0.25))}
            title="放大"
            aria-label="放大"
            className="grid h-6 w-6 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <ZoomIn size={12} />
          </button>
        </div>
      )}

      {failed ? (
        <div
          role="alert"
          className="max-w-[400px] space-y-3 rounded-[13px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-5 text-center text-[12.5px]"
        >
          <div className="mx-auto grid h-9 w-9 place-items-center rounded-full bg-[color-mix(in_srgb,var(--dcc-failed)_14%,transparent)] text-[var(--dcc-failed)]">
            <AlertCircle size={18} />
          </div>
          <div className="font-semibold text-[var(--dcc-text)]">
            {videoError?.title || '媒体资源加载失败'}
          </div>
          {videoError?.detail && (
            <p className="text-[11.5px] leading-relaxed text-[var(--dcc-secondary)]">
              {videoError.detail}
            </p>
          )}
          <div className="break-all font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
            {displaySource}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                errorProbeAbortRef.current?.abort();
                errorProbeAbortRef.current = null;
                if (onReload?.(displaySource)) return;
                setFailed(false);
                setVideoError(null);
                // Remount the exact unchanged source instead of appending cache-busting query params.
                setRetryNonce((n) => n + 1);
              }}
              className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
            >
              <RotateCw size={11.5} />
              <span>重试加载</span>
            </button>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(displaySource).catch(() => undefined);
                onCopiedPath?.();
              }}
              className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
            >
              <Copy size={11.5} />
              <span>复制地址</span>
            </button>
            {externalTarget && (
              <button
                type="button"
                onClick={() => handleOpenExternally(externalTarget.target, externalTarget.local)}
                className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
              >
                <ExternalLink size={11.5} />
                <span>外部打开</span>
              </button>
            )}
          </div>
          {openError && (
            <p className="text-[11px] text-[var(--dcc-failed)]">{openError}</p>
          )}
        </div>
      ) : mediaKind === 'video' ? (
        <video
          ref={videoRef}
          key={`${effectiveUrl}:${retryNonce}`}
          src={effectiveUrl}
          controls
          loop={videoLoop}
          playsInline
          preload="metadata"
          crossOrigin="anonymous"
          onError={(e) => {
            const code = e.currentTarget.error?.code ?? null;
            setVideoError(classifyVideoMediaError(code));
            setFailed(true);
            if (effectiveUrl) {
              probeVideoErrorStatus(effectiveUrl, code);
            }
          }}
          onTimeUpdate={(e) => {
            if (!onVideoFrameChange) return;
            onVideoFrameChange(mediaFrameAt(e.currentTarget.currentTime, sourceFps));
          }}
          onSeeked={(e) => {
            if (!onVideoFrameChange) return;
            onVideoFrameChange(mediaFrameAt(e.currentTarget.currentTime, sourceFps));
          }}
          className="max-h-full w-full max-w-[1120px] rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-viewport-panel)] object-contain shadow-2xl"
        />
      ) : (
        <img
          key={`${effectiveUrl}:${retryNonce}`}
          src={effectiveUrl}
          alt={title}
          onError={() => setFailed(true)}
          onClick={() => onZoomLightbox?.(effectiveUrl)}
          style={{ transform: `scale(${zoom})`, transformOrigin: 'center center' }}
          className="max-h-full max-w-full cursor-zoom-in rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-viewport-panel)] object-contain shadow-xl transition-transform duration-100"
        />
      )}
    </div>
  );
});
