import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Music,
  PhoneOff,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { hintFor } from '@dcc-mcp/live-call/shortcuts';
import {
  isLiveCallActive,
  isLiveCallVisible,
  type LiveCallPhase,
} from '@dcc-mcp/live-call/types';
import type { RingbackStyle } from '@dcc-mcp/live-call/ringback';

interface LiveCallBarProps {
  phase: LiveCallPhase;
  muted: boolean;
  speakerMuted: boolean;
  expanded: boolean;
  provider: string | null;
  agentName: string;
  heard: string;
  caption: string;
  ringbackStyle: RingbackStyle;
  audioStream: MediaStream | null;
  elapsedSec: number;
  onToggleMute: () => void;
  onToggleSpeakerMute: () => void;
  onToggleExpanded: () => void;
  onCycleRingtone: () => void;
  onHangUp: () => void;
}

const PHASE_I18N_KEY: Record<LiveCallPhase, string> = {
  idle: 'liveCall.phaseIdle',
  connecting: 'liveCall.phaseConnecting',
  live: 'liveCall.phaseLive',
  thinking: 'liveCall.phaseThinking',
  ended: 'liveCall.phaseEnded',
  error: 'liveCall.phaseError',
};

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * 5-bar matte equalizer reacting to real microphone energy via Web Audio
 * AnalyserNode, falling back to a calm rhythmic pulse while dialling or
 * thinking. Uses matte surface colours only (no glow or gradients).
 */
const LiveVoiceWave = memo(function LiveVoiceWave({
  phase,
  muted,
  stream,
}: {
  phase: LiveCallPhase;
  muted: boolean;
  stream: MediaStream | null;
}) {
  const [bars, setBars] = useState<[number, number, number, number, number]>([4, 6, 8, 6, 4]);

  useEffect(() => {
    if (!isLiveCallActive(phase)) {
      setBars([4, 4, 4, 4, 4]);
      return undefined;
    }

    let rafId = 0;
    let ctx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let freqData: Uint8Array<ArrayBuffer> | null = null;

    if (!muted && stream && typeof AudioContext !== 'undefined') {
      try {
        ctx = new AudioContext();
        analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        analyser.smoothingTimeConstant = 0.72;
        source = ctx.createMediaStreamSource(stream);
        source.connect(analyser);
        freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      } catch {
        ctx = null;
        analyser = null;
      }
    }

    let tick = 0;
    let lastPaint = 0;
    const step = (now: number) => {
      rafId = window.requestAnimationFrame(step);
      if (now - lastPaint < 50) return;
      lastPaint = now;
      tick += 0.28;
      if (muted) {
        setBars([3, 3, 3, 3, 3]);
      } else if (analyser && freqData && phase === 'live') {
        analyser.getByteFrequencyData(freqData);
        const sample = (idx: number) => {
          const v = freqData ? freqData[idx] ?? 0 : 0;
          return Math.max(4, Math.min(18, Math.round(4 + (v / 255) * 14)));
        };
        setBars([sample(1), sample(3), sample(5), sample(7), sample(9)]);
      } else {
        // Gentle phone-call breathing rhythm during connecting / thinking.
        const amp = phase === 'connecting' ? 4.5 : 3.5;
        const base = 6;
        const calc = (offset: number) =>
          Math.max(4, Math.min(16, Math.round(base + Math.sin(tick + offset) * amp)));
        setBars([calc(0), calc(0.8), calc(1.6), calc(2.4), calc(3.2)]);
      }
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(rafId);
      try {
        source?.disconnect();
        void ctx?.close();
      } catch {
        // Ignore cleanup errors on already-closed AudioContext.
      }
    };
  }, [phase, muted, stream]);

  const barTone =
    muted
      ? 'bg-[var(--dcc-muted)]/45'
      : phase === 'connecting' || phase === 'thinking'
        ? 'bg-[#eab308]/85'
        : 'bg-[#22c55e]/90';

  return (
    <span
      className="inline-flex h-[18px] items-center gap-[2.5px] px-0.5"
      aria-hidden="true"
    >
      {bars.map((height, idx) => (
        <span
          key={idx}
          style={{ height: `${height}px` }}
          className={`w-[2.5px] rounded-full transition-[height] duration-75 ${barTone}`}
        />
      ))}
    </span>
  );
});

export const LiveCallBar = memo(function LiveCallBar({
  phase,
  muted,
  speakerMuted,
  expanded,
  provider,
  agentName,
  heard,
  caption,
  ringbackStyle,
  audioStream,
  elapsedSec,
  onToggleMute,
  onToggleSpeakerMute,
  onToggleExpanded,
  onCycleRingtone,
  onHangUp,
}: LiveCallBarProps) {
  const { t } = useTranslation();

  if (!isLiveCallVisible(phase)) return null;

  const active = isLiveCallActive(phase);
  const isError = phase === 'error';

  if (expanded && active) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="mb-2.5 overflow-hidden rounded-[18px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-3.5 text-[12px] text-[var(--dcc-secondary)]"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                phase === 'live'
                  ? muted
                    ? 'bg-[var(--dcc-muted)]'
                    : 'animate-pulse bg-[#22c55e]'
                  : 'animate-pulse bg-[#eab308]'
              }`}
            />
            <span className="truncate text-[13px] font-semibold text-[var(--dcc-text)]">
              {agentName}
            </span>
            {provider && (
              <span className="rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-1.5 py-0.5 font-mono-tabular text-[9.5px] uppercase tracking-wide text-[var(--dcc-muted)]">
                {provider}
              </span>
            )}
            {(phase === 'live' || phase === 'thinking') && (
              <span className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                {formatDuration(elapsedSec)}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onToggleExpanded}
            title={t('liveCall.collapseCard', 'Collapse voice card')}
            className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-[var(--dcc-divider)] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <Minimize2 size={12} />
          </button>
        </div>

        <div className="my-3 flex flex-col items-center justify-center gap-2 rounded-[14px] border border-[var(--dcc-divider)]/70 bg-[var(--dcc-canvas)] px-4 py-4 text-center">
          <LiveVoiceWave phase={phase} muted={muted} stream={audioStream} />
          <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">
            {phase === 'live'
              ? muted
                ? t('liveCall.muted')
                : t('liveCall.listeningPrompt', 'Listening. Ask anything.')
              : t(PHASE_I18N_KEY[phase])}
          </div>
          {heard ? (
            <div className="max-w-full text-[11.5px] text-[var(--dcc-muted)]">
              <span className="font-medium text-[var(--dcc-secondary)]">
                {t('liveCall.youSaid')}:
              </span>{' '}
              {heard}
            </div>
          ) : null}
          {caption ? (
            <div className="max-h-[110px] w-full overflow-y-auto text-[12px] leading-relaxed text-[var(--dcc-text)]">
              {caption}
            </div>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {phase === 'connecting' && (
              <button
                type="button"
                onClick={onCycleRingtone}
                title={t('ringtone.title')}
                className="inline-flex h-[28px] items-center gap-1.5 rounded-full border border-[var(--dcc-divider)] px-2.5 text-[11px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <Music size={12} />
                <span>{t(`ringtone.${ringbackStyle}`)}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onToggleSpeakerMute}
              aria-pressed={speakerMuted}
              title={
                speakerMuted
                  ? t('liveCall.unmuteSpeaker', 'Unmute speaker')
                  : t('liveCall.muteSpeaker', 'Mute speaker')
              }
              className={`inline-flex h-[28px] items-center gap-1.5 rounded-full border px-2.5 text-[11px] transition-colors ${
                speakerMuted
                  ? 'border-[#7f1d1d]/60 bg-[#2a1f22] text-[#f0a3a3]'
                  : 'border-[var(--dcc-divider)] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              {speakerMuted ? <VolumeX size={12} /> : <Volume2 size={12} />}
              <span>
                {speakerMuted
                  ? t('liveCall.speakerMuted', 'Speaker off')
                  : t('liveCall.speakerOn', 'Speaker')}
              </span>
            </button>
            <button
              type="button"
              onClick={onToggleMute}
              aria-pressed={muted}
              aria-keyshortcuts={hintFor('mute').aria}
              title={`${muted ? t('liveCall.unmute') : t('liveCall.mute')} (${hintFor('mute').text})`}
              className={`inline-flex h-[28px] items-center gap-1.5 rounded-full border px-2.5 text-[11px] transition-colors ${
                muted
                  ? 'border-[#7f1d1d]/60 bg-[#2a1f22] text-[#f0a3a3]'
                  : 'border-[var(--dcc-divider)] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              {muted ? <MicOff size={12} /> : <Mic size={12} />}
              <span>{muted ? t('liveCall.muted') : t('liveCall.mute')}</span>
            </button>
          </div>
          <button
            type="button"
            onClick={onHangUp}
            aria-keyshortcuts={hintFor('hangUp').aria}
            title={`${t('liveCall.hangUp')} (${hintFor('hangUp').text})`}
            className="inline-flex h-[28px] items-center gap-1.5 rounded-full border border-[#7f1d1d]/70 bg-[#2c1618] px-3 text-[11px] font-medium text-[#fca5a5] transition-colors hover:bg-[#3f1d20]"
          >
            <PhoneOff size={12} />
            <span>{t('liveCall.hangUp')}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={`mb-2 overflow-hidden rounded-[14px] border px-3 py-2 text-[11.5px] transition-colors ${
        isError
          ? 'border-[#7f1d1d] bg-[#2a1414] text-[#fecaca]'
          : 'border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)]'
      }`}
    >
      <div className="flex items-center gap-2.5">
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${
            phase === 'live'
              ? muted
                ? 'bg-[var(--dcc-muted)]'
                : 'animate-pulse bg-[#22c55e]'
              : phase === 'thinking' || phase === 'connecting'
                ? 'animate-pulse bg-[#eab308]'
                : isError
                  ? 'bg-[#ef4444]'
                  : 'bg-[#71717a]'
          }`}
        />

        {active && <LiveVoiceWave phase={phase} muted={muted} stream={audioStream} />}

        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`truncate font-medium ${
              isError ? 'text-[#fecaca]' : 'text-[var(--dcc-text)]'
            }`}
          >
            {agentName} · {t(PHASE_I18N_KEY[phase])}
          </span>
          {provider && active && (
            <span className="hidden rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-1.5 py-0.5 font-mono-tabular text-[9.5px] uppercase tracking-wide text-[var(--dcc-muted)] sm:inline">
              {provider}
            </span>
          )}
          {(phase === 'live' || phase === 'thinking') && (
            <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
              {formatDuration(elapsedSec)}
            </span>
          )}
        </div>

        {active && (
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {phase === 'connecting' && (
              <button
                type="button"
                onClick={onCycleRingtone}
                title={t('ringtone.title')}
                className="inline-flex h-[24px] items-center gap-1 rounded-full border border-[var(--dcc-divider)] px-2 text-[10.5px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <Music size={11} />
                <span className="hidden sm:inline">{t(`ringtone.${ringbackStyle}`)}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onToggleSpeakerMute}
              aria-pressed={speakerMuted}
              title={
                speakerMuted
                  ? t('liveCall.unmuteSpeaker', 'Unmute speaker')
                  : t('liveCall.muteSpeaker', 'Mute speaker')
              }
              className={`inline-flex h-[24px] w-[24px] items-center justify-center rounded-full border transition-colors ${
                speakerMuted
                  ? 'border-[#7f1d1d]/60 bg-[#2a1f22] text-[#f0a3a3]'
                  : 'border-[var(--dcc-divider)] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              {speakerMuted ? <VolumeX size={11} /> : <Volume2 size={11} />}
            </button>
            <button
              type="button"
              onClick={onToggleMute}
              aria-pressed={muted}
              aria-keyshortcuts={hintFor('mute').aria}
              title={`${muted ? t('liveCall.unmute') : t('liveCall.mute')} (${hintFor('mute').text})`}
              className={`inline-flex h-[24px] items-center gap-1 rounded-full border px-2 text-[10.5px] transition-colors ${
                muted
                  ? 'border-[#7f1d1d]/60 bg-[#2a1f22] text-[#f0a3a3]'
                  : 'border-[var(--dcc-divider)] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              {muted ? <MicOff size={11} /> : <Mic size={11} />}
              <span className="hidden sm:inline">
                {muted ? t('liveCall.muted') : t('liveCall.mute')}
              </span>
            </button>
            <button
              type="button"
              onClick={onToggleExpanded}
              title={t('liveCall.expandCard', 'Expand voice card')}
              className="inline-flex h-[24px] w-[24px] items-center justify-center rounded-full border border-[var(--dcc-divider)] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <Maximize2 size={11} />
            </button>
            <button
              type="button"
              onClick={onHangUp}
              aria-keyshortcuts={hintFor('hangUp').aria}
              title={`${t('liveCall.hangUp')} (${hintFor('hangUp').text})`}
              className="inline-flex h-[24px] items-center gap-1 rounded-full border border-[#7f1d1d]/70 bg-[#2c1618] px-2.5 text-[10.5px] font-medium text-[#fca5a5] transition-colors hover:bg-[#3f1d20]"
            >
              <X size={11} />
              <span>{t('liveCall.hangUp')}</span>
            </button>
          </div>
        )}
      </div>

      {(heard || caption) && (
        <div className="mt-2 space-y-1 border-t border-[var(--dcc-divider)]/80 pt-1.5">
          {heard ? (
            <div className="truncate text-[11px] text-[var(--dcc-muted)]">
              <span className="font-medium text-[var(--dcc-secondary)]">{t('liveCall.youSaid')}:</span>{' '}
              {heard}
            </div>
          ) : null}
          {caption ? (
            <div
              className={`line-clamp-3 text-[11.5px] leading-relaxed ${
                isError ? 'text-[#fecaca]' : 'text-[var(--dcc-text)]'
              }`}
            >
              {caption}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
});
