/**
 * Reusable interactive Image & Video Preview Stage (`MediaPreviewStage.tsx`).
 *
 * Provides zoom/reset, click-to-lightbox, frame-stepping for video, and graceful
 * error recovery (retry / open externally / copy source) so local or bridge media
 * never renders as a silent broken icon.
 */

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject, type SyntheticEvent } from 'react';
import { ZoomInIcon, ZoomOutIcon } from '@auroraview/icons/ui';
import { AlertCircle, Copy, ExternalLink, RotateCw } from 'lucide-react';
import { openExternalUrl, openPathInOs } from '../../api/workbenchCommands';
import { classifyVideoMediaError, type ClassifiedMediaError } from '../../lib/mediaPreview';
import { detectPlatformCapabilities, isLoopbackHostname } from '../../platform/platformAdapter';
import { VideoPreview } from './VideoPreview';
import { mediaFrameAt, type MediaFrameReport } from '@auroraview/agent-ui/media-preview';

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
  /** Defaults to true. Restricted previews expose only in-panel recovery. */
  allowExternalOpen?: boolean;
  /** Seek once per video load after metadata arrives. Never starts playback. */
  initialTimeSeconds?: number;
  /** Constant FPS declared by the host or source; omit for unknown/variable-rate media. */
  sourceFps?: number;
  /** True when workspace file pre-read failed (even without an HTTP status code). */
  initialError?: boolean;
  /** HTTP status code from workspace file pre-read failure (e.g. 403/404). */
  initialErrorStatus?: number;
  onVideoFrameChange?: (report: MediaFrameReport) => void;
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
  allowExternalOpen = true,
  initialTimeSeconds,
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
  const [openError, setOpenError] = useState<string | null>(null);
  const errorProbeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setZoom(1);
    setFailed(hasInitialError);
    setVideoError(hasInitialError ? classifyVideoMediaError(null, initialErrorStatus ?? null) : null);
    setOpenError(null);
    return () => {
      errorProbeAbortRef.current?.abort();
      errorProbeAbortRef.current = null;
    };
  }, [url, mediaKind, hasInitialError, initialErrorStatus]);

  const caps = detectPlatformCapabilities();
  const inlineOnly = !allowExternalOpen || (mediaKind === 'video' && caps.isAuroraDock);
  const localDesktop = caps.isTauri && !caps.isRemoteOrigin;
  const externalTarget = useMemo(() => failed && !inlineOnly
    ? externalMediaTarget(url, filePath, localDesktop) : null, [failed, inlineOnly, url, filePath, localDesktop]);
  const activeTarget = useRef<typeof externalTarget>(null);
  useLayoutEffect(() => {
    activeTarget.current = externalTarget;
    return () => { activeTarget.current = null; };
  }, [externalTarget]);

  const handleOpenExternally = () => {
    // A retained action must not survive a source or permission change.
    if (!activeTarget.current || activeTarget.current !== externalTarget) return;
    setOpenError(null);
    const { target, local } = activeTarget.current;
    const op = local ? openPathInOs(target) : openExternalUrl(target);
    void Promise.resolve(op).catch((err: unknown) => {
      if (activeTarget.current !== externalTarget) return;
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

  const displaySource = url || filePath || '';

  function reportFrame(event: SyntheticEvent<HTMLVideoElement>) {
    onVideoFrameChange?.(mediaFrameAt(event.currentTarget.currentTime, sourceFps));
  }

  const clampZoom = (next: number) => Math.round(Math.min(3, Math.max(0.5, next)) * 100) / 100;

  if (!url && !failed) {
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
      className={mediaKind === 'video'
        ? 'dcc-scroll-thin relative flex h-full w-full min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto bg-[var(--dcc-viewport-bg)]'
        : 'relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto bg-[var(--dcc-viewport-bg)] p-5'}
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
            <ZoomOutIcon decorative size={12} />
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
            <ZoomInIcon decorative size={12} />
          </button>
        </div>
      )}

      {failed ? (
        <div
          role="alert"
          className="m-auto w-full min-w-0 max-w-[400px] shrink-0 space-y-3 break-words rounded-[13px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-[min(5%,20px)] text-center text-[12.5px]"
        >
          <div className="mx-auto grid h-9 w-9 place-items-center rounded-full bg-[color-mix(in_srgb,var(--dcc-failed)_14%,transparent)] text-[var(--dcc-failed)]">
            <AlertCircle size={18} />
          </div>
          <div className="font-semibold text-[var(--dcc-text)]">
            {videoError?.title || '媒体资源加载失败'}
          </div>
          {inlineOnly ? (
            <p className="text-xs leading-relaxed text-[var(--dcc-secondary)]">
              {videoError?.kind === 'unsupported' ? '请检查文件格式和编码，或重新选择文件。' : '请检查文件和访问权限后重试。'}
            </p>
          ) : videoError?.detail && (
            <p className="text-[11.5px] leading-relaxed text-[var(--dcc-secondary)]">
              {videoError.detail}
            </p>
          )}
          {!inlineOnly && <div className="break-all font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
            {displaySource}
          </div>}
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {(!inlineOnly || url || onReload) && <button
              type="button"
              onClick={() => {
                errorProbeAbortRef.current?.abort();
                errorProbeAbortRef.current = null;
                if (onReload?.(displaySource)) return;
                setFailed(false);
                setVideoError(null);
              }}
              className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] bg-[var(--dcc-ink-btn)] px-2 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 [@media(pointer:coarse)]:h-11"
            >
              <RotateCw size={11.5} />
              <span>重试加载</span>
            </button>}
            {!inlineOnly && <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(displaySource).catch(() => undefined);
                onCopiedPath?.();
              }}
              className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
            >
              <Copy size={11.5} />
              <span>复制地址</span>
            </button>}
            {externalTarget && (
              <button
                type="button"
                onClick={handleOpenExternally}
                className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
              >
                <ExternalLink size={11.5} />
                <span>外部打开</span>
              </button>
            )}
          </div>
          {!inlineOnly && openError && (
            <p className="text-[11px] text-[var(--dcc-failed)]">{openError}</p>
          )}
        </div>
      ) : mediaKind === 'video' ? (
        <VideoPreview
          key={url}
          videoRef={videoRef}
          title={title}
          embedded={caps.isAuroraDock}
          allowExternalOpen={allowExternalOpen}
          initialTimeSeconds={initialTimeSeconds}
          src={url}
          loop={videoLoop}
          crossOrigin="anonymous"
          onError={(e) => {
            const code = e.currentTarget.error?.code ?? null;
            setVideoError(classifyVideoMediaError(code));
            setFailed(true);
            if (!inlineOnly && url) {
              probeVideoErrorStatus(url, code);
            }
          }}
          onTimeUpdate={reportFrame}
          onSeeked={reportFrame}
        />
      ) : (
        <img
          key={url}
          src={url}
          alt={title}
          onError={() => setFailed(true)}
          onClick={() => onZoomLightbox?.(url)}
          style={{ transform: `scale(${zoom})`, transformOrigin: 'center center' }}
          className="max-h-full max-w-full cursor-zoom-in rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-viewport-panel)] object-contain shadow-xl transition-transform duration-100"
        />
      )}
    </div>
  );
});
