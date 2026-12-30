import { lazy, Suspense, useLayoutEffect, useRef, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';

const Player = lazy(() => import('../ui/MediaPreviewStage').then(module => ({
  default: module.MediaPreviewStage,
})));

interface Props {
  url: string;
  title: string;
  inline?: RefObject<HTMLVideoElement | null>;
  onClose: () => void;
}

/** The review stays inside the current WebView, independent of the host camera and timeline. */
export function VideoReviewDialog({ url, title, inline, onClose }: Props) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const start = useRef(inline?.current?.currentTime ?? 0);
  useOverlayOcclusion(true);

  useLayoutEffect(() => {
    const panel = dialog.current;
    if (!panel) return;
    const previous = panel.ownerDocument.activeElement;
    const original = inline?.current;
    original?.pause();
    panel.showModal();
    function pauseHidden() {
      if (panel?.ownerDocument.hidden) video.current?.pause();
    }
    panel.ownerDocument.addEventListener('visibilitychange', pauseHidden);
    return () => {
      panel.ownerDocument.removeEventListener('visibilitychange', pauseHidden);
      const player = video.current;
      player?.pause();
      if (player && original && original === inline?.current && original.isConnected &&
          original.src === url && player.readyState >= 1 && Number.isFinite(player.currentTime)) {
        original.currentTime = player.currentTime;
      }
      panel.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [inline, url]);

  if (typeof document === 'undefined' || !document.body) return null;
  return createPortal(
    <dialog ref={dialog} aria-label={title}
      className="m-auto h-[min(88vh,900px)] max-h-[calc(100vh-32px)] w-[min(96vw,1200px)] max-w-[calc(100vw-24px)] overflow-hidden rounded-xl border border-[var(--dcc-line)] bg-[var(--dcc-panel)] p-0 text-[var(--dcc-text)] backdrop:bg-black/60"
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => event.stopPropagation()}>
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--dcc-line)] pl-3">
          <span className="min-w-0 flex-1 truncate text-sm" title={title}>{title}</span>
          <button type="button" className="inline-flex h-11 w-11 shrink-0 items-center justify-center hover:bg-[var(--dcc-inset)] focus-visible:outline-2 focus-visible:outline-[var(--dcc-focus)]"
            aria-label={t('chat.attachments.closeVideo')} onClick={onClose}><X size={16} aria-hidden /></button>
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Suspense fallback={<p className="p-3 text-sm" role="status">{t('chat.attachments.loadingVideo')}</p>}>
            <Player url={url} title={title} videoRef={video} mediaKind="video" videoLoop={false}
              initialTimeSeconds={start.current} allowExternalOpen={false} />
          </Suspense>
        </div>
      </div>
    </dialog>, document.body,
  );
}
