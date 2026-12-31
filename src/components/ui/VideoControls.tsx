import { formatMediaTimestamp } from '@auroraview/agent-ui/media-preview';
import { memo, useLayoutEffect, useRef, useState, type FormEvent, type PointerEvent, type RefObject } from 'react';
import { PauseStreamIcon, PlayStreamIcon } from '@auroraview/icons/ui';
import { Volume2, VolumeX } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface VideoControlsProps {
  player: RefObject<HTMLVideoElement | null>;
  toggle: () => void;
  vertical: boolean;
}

// Keep the ticking readout local to compact controls. Native playback and
// the surrounding workbench do not need a second playback clock.
export const VideoControls = memo(function VideoControls({ player, toggle, vertical }: VideoControlsProps) {
  const { t } = useTranslation();
  const track = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);

  useLayoutEffect(() => {
    const video = player.current;
    if (!video) return;
    let lastUpdate = -Infinity;
    const sync = (event?: Event) => {
      if (event?.type === 'timeupdate' && event.timeStamp - lastUpdate < 50) return;
      if (event) lastUpdate = event.timeStamp;
      setPlaying(!video.paused && !video.ended);
      setMuted(video.muted);
      setDuration(Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0);
      setTime(Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : 0);
    };
    const events = ['play', 'pause', 'ended', 'volumechange', 'durationchange', 'timeupdate', 'seeked'];
    events.forEach(name => video.addEventListener(name, sync));
    sync();
    return () => events.forEach(name => video.removeEventListener(name, sync));
  }, [player]);

  const seek = (seconds: number) => {
    if (!player.current || !duration || !Number.isFinite(seconds)) return;
    const next = Math.max(0, Math.min(duration, seconds));
    if (player.current.currentTime !== next) player.current.currentTime = next;
    setTime(next);
  };
  const readRange = (event: FormEvent<HTMLInputElement>) => seek(event.currentTarget.valueAsNumber);
  const drag = (event: PointerEvent<HTMLInputElement>) => {
    const rect = (track.current ?? event.currentTarget).getBoundingClientRect();
    const length = vertical ? rect.height : rect.width;
    if (length > 0) seek(duration * (vertical ? rect.bottom - event.clientY : event.clientX - rect.left) / length);
  };
  const playback = playing ? t('chat.attachments.pauseVideo', '暂停') : t('chat.attachments.playVideo', '播放');
  const sound = muted ? t('chat.attachments.unmuteVideo', '取消静音') : t('chat.attachments.muteVideo', '静音');
  const progress = duration ? Math.min(100, 100 * time / duration) + '%' : '0%';
  const elapsed = formatMediaTimestamp(time);
  const total = duration ? formatMediaTimestamp(duration) : '–:––';
  const position = elapsed + ' / ' + total;

  return (
    <div className="dcc-video-controls">
      <button type="button" aria-label={playback} title={playback} onClick={toggle}>
        {playing ? <PauseStreamIcon decorative size={16} /> : <PlayStreamIcon decorative size={16} />}
      </button>
      <div className="dcc-video-timeline" title={position}>
        <span aria-hidden="true">{elapsed}<span> / {total}</span></span>
        <div className="dcc-video-track" ref={track} aria-hidden="true">
          <div style={vertical ? { height: progress } : { width: progress }} />
        </div>
        <input
          type="range" min={0} max={duration || 1} step="any" disabled={!duration}
          value={Math.min(time, duration)} aria-label={t('chat.attachments.videoProgress', '播放进度')} aria-valuetext={position}
          aria-orientation={vertical ? 'vertical' : 'horizontal'}
          onInput={readRange} onChange={readRange}
          onPointerDown={event => {
            if (event.button !== 0 || !duration) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            drag(event);
          }}
          onPointerMove={event => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) drag(event);
          }}
        />
      </div>
      <button type="button" aria-label={sound} title={sound}
        onClick={() => { if (player.current) player.current.muted = !player.current.muted; }}>
        {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
      </button>
    </div>
  );
});
