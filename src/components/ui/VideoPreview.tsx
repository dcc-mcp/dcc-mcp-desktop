import {
  memo, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState,
  type KeyboardEvent, type RefObject, type SyntheticEvent,
} from 'react';
import { hostPolicy } from '../../vendor/conversation/HostTheme';
import { useTranslation } from 'react-i18next';
import { VideoControls } from './VideoControls';
import './VideoPreview.css';

interface VideoPreviewProps {
  src: string;
  title: string;
  embedded: boolean;
  allowExternalOpen?: boolean;
  initialTimeSeconds?: number;
  videoRef?: RefObject<HTMLVideoElement | null>;
  loop?: boolean;
  crossOrigin?: 'anonymous';
  onError: (event: SyntheticEvent<HTMLVideoElement>) => void;
  onLoadedMetadata?: (event: SyntheticEvent<HTMLVideoElement>) => void;
  onTimeUpdate?: (event: SyntheticEvent<HTMLVideoElement>) => void;
  onSeeked?: (event: SyntheticEvent<HTMLVideoElement>) => void;
}

type Layout = 'native' | 'bottom' | 'side';
const target = 44;

// Reserve a single touch target on the axis with room to spare. The video
// itself always uses contain, including before metadata and after rotation.
export function videoControlLayout(
  width: number, height: number, videoWidth: number, videoHeight: number, inlineOnly: boolean,
): Layout {
  if (!inlineOnly && width >= 320 && height >= 160) return 'native';
  if (Math.min(width, height) < 2 * target) return width > height ? 'side' : 'bottom';
  if (videoWidth <= 0 || videoHeight <= 0) return 'bottom';
  const beside = Math.min((width - target) / videoWidth, height / videoHeight);
  const above = Math.min(width / videoWidth, (height - target) / videoHeight);
  return beside > above ? 'side' : 'bottom';
}

function handleKey(event: KeyboardEvent<HTMLVideoElement>, embedded: boolean, toggle: () => void) {
  if (event.defaultPrevented || event.target !== event.currentTarget || event.nativeEvent.isComposing ||
      event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const video = event.currentTarget;
  const key = event.key === ' ' ? 'Space' : event.key.replace(/^Arrow/, '');
  const host = video.closest('[data-dcc-host]')?.getAttribute('data-dcc-host');
  // A portalled dialog may not descend from the host theme element.
  if ((embedded && key === 'Space') || hostPolicy(host)?.reserve.includes(key)) return;
  if (key === 'Escape') {
    // Leave dismissal and focus restoration to the surrounding workbench.
    video.pause();
    return;
  }
  if (key === 'Enter' || key === 'Space') {
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) toggle();
    return;
  }
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration <= 0) return;
  let time: number;
  switch (key) {
    case 'Left': time = video.currentTime - 5; break;
    case 'Right': time = video.currentTime + 5; break;
    case 'Home': time = 0; break;
    case 'End': time = duration; break;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
  video.currentTime = Math.max(0, Math.min(time, duration));
}

export const VideoPreview = memo(function VideoPreview({
  src, title, embedded, allowExternalOpen = true, initialTimeSeconds = 0, videoRef, loop, crossOrigin,
  onError, onTimeUpdate, onSeeked, onLoadedMetadata,
}: VideoPreviewProps) {
  const { t } = useTranslation();
  const inlineOnly = embedded || !allowExternalOpen;
  const player = useRef<HTMLVideoElement>(null);
  const restoredSource = useRef<string | null>(null);
  const [layout, setLayout] = useState<Layout>(inlineOnly ? 'bottom' : 'native');
  const [blocked, setBlocked] = useState(false);
  useImperativeHandle(videoRef, () => player.current, []);

  useLayoutEffect(() => {
    const video = player.current;
    if (!video) return;
    // A strict-mode effect replay can reattach the same DOM element.
    if (!video.hasAttribute('src')) video.setAttribute('src', src);
    return () => {
      video.pause();
      // The source owner revokes its own blob after the decoder detaches.
      video.removeAttribute('src');
      video.load();
    };
  }, [src]);

  useLayoutEffect(() => {
    const video = player.current;
    if (!video) return;
    const panel = video.parentElement;
    const doc = video.ownerDocument;
    const pause = () => video.pause();
    const onVisibility = () => { if (doc.hidden) pause(); };
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = panel;
      if (!width || !height) {
        pause();
        return;
      }
      setLayout(videoControlLayout(width, height, video.videoWidth, video.videoHeight, inlineOnly));
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (observer) observer.observe(panel);
    else doc.defaultView?.addEventListener('resize', measure);
    video.addEventListener('loadedmetadata', measure);
    video.addEventListener('resize', measure);
    doc.addEventListener('visibilitychange', onVisibility);
    doc.defaultView?.addEventListener('pagehide', pause);
    measure();
    return () => {
      if (observer) observer.disconnect();
      else doc.defaultView?.removeEventListener('resize', measure);
      video.removeEventListener('loadedmetadata', measure);
      video.removeEventListener('resize', measure);
      doc.removeEventListener('visibilitychange', onVisibility);
      doc.defaultView?.removeEventListener('pagehide', pause);
    };
  }, [inlineOnly]);

  function restorePosition(event: SyntheticEvent<HTMLVideoElement>) {
    onLoadedMetadata?.(event);
    if (restoredSource.current === src) return;
    restoredSource.current = src;
    if (!Number.isFinite(initialTimeSeconds) || initialTimeSeconds <= 0) return;
    const video = event.currentTarget;
    if (!Number.isFinite(video.duration) || video.duration <= 0) return;
    try {
      video.currentTime = Math.min(initialTimeSeconds, video.duration);
    } catch {
      // A non-seekable source can still play from the beginning.
    }
  }

  const toggle = useCallback(() => {
    const video = player.current;
    if (!video) return;
    setBlocked(false);
    if (!video.paused) {
      video.pause();
      return;
    }
    void video.play().catch((error: unknown) => {
      if (player.current === video && (error as Error)?.name !== 'AbortError') setBlocked(true);
    });
  }, []);

  const native = layout === 'native';
  return (
    <div className="dcc-video-preview" data-controls={layout}>
      <video
        ref={player}
        aria-label={title}
        tabIndex={0}
        crossOrigin={crossOrigin}
        src={src}
        controls={native}
        controlsList={inlineOnly ? 'nodownload nofullscreen noremoteplayback' : undefined}
        disablePictureInPicture={inlineOnly}
        disableRemotePlayback={inlineOnly}
        loop={loop}
        playsInline
        preload="metadata"
        onClick={native ? undefined : toggle}
        onKeyDown={event => handleKey(event, embedded, toggle)}
        onLoadedMetadata={restorePosition}
        onError={onError}
        onTimeUpdate={onTimeUpdate}
        onSeeked={onSeeked}
      />
      {!native && <VideoControls player={player} toggle={toggle} vertical={layout === 'side'} />}
      {blocked && <span role="status">{t('chat.attachments.videoBlocked', '无法播放，请重试')}</span>}
    </div>
  );
});
