import { formatMediaTimestamp } from '@auroraview/agent-ui/media-preview';
import { memo, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  MessageSquareText,
  Mic,
  MicOff,
  Music,
  PhoneOff,
  ShieldAlert,
  Square,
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
import { useLiveCallStore, type LiveCallHangupSummary, type LiveCallTranscriptTurn, type LiveInterruptStatus } from '../../stores/useLiveCallStore';
import { blocksLiveCallRetry, liveCallMediaMessage } from '../../lib/liveCallMedia';
import type { ModelFeedback } from '../../stores/liveCallOptions';
import { RichMarkdown } from '../../components/RichMarkdown';
import { VoiceModelsConfigCard } from './settings/VoiceModelsConfigCard';
import './LiveCallBar.css';

export interface LiveCallBarProps {
  phase: LiveCallPhase;
  interruptStatus: LiveInterruptStatus;
  playback?: { responseId: string | null; active: boolean; skipped: boolean };
  onSkipPlayback?: (responseId: string) => void;
  onInterrupt: () => Promise<unknown>;
  muted: boolean;
  speakerMuted: boolean;
  expanded: boolean;
  provider: string | null;
  voiceModelLabel?: string | null;
  voiceModelVerified?: boolean;
  brainModelLabel?: string | null;
  activeEffort?: string | null;
  modelValue?: string;
  modelUnavailable?: 'conversation' | 'busy' | 'unavailable' | null;
  choices?: { value: string; label: string; disabled: boolean }[];
  onSelectModel?: (model: string) => void;
  pendingModelLabel?: string | null;
  modelFeedback?: ModelFeedback | null;
  retryElsewhere?: boolean;
  retryDisabled?: boolean;
  onRetry?: () => void;
  onDismiss?: () => void;
  environmentLabel?: string | null;
  floating?: boolean;
  pendingApprovalCount?: number;
  onFocusApprovals?: () => void;
  onReturnToChat?: () => void;
  agentName: string;
  heard: string;
  caption: string;
  progressLabel?: string;
  transcriptTurns: LiveCallTranscriptTurn[];
  ringbackStyle: RingbackStyle;
  audioStream: MediaStream | null;
  elapsedSec: number;
  onToggleMute: () => void;
  onToggleSpeakerMute: () => void;
  onToggleExpanded: () => void;
  onCycleRingtone: () => void;
  onHangUp: () => void;
  onOpenWebLink?: (url: string, label?: string) => void;
}

export function LiveCallSummaryCard({ summary, onDismiss }: { summary: LiveCallHangupSummary; onDismiss: () => void }) {
  const failed = summary.outcome === 'failed';
  const cancelled = summary.outcome === 'cancelled';
  const heading = failed
    ? '语音通话已结束，执行出现问题'
    : cancelled
      ? '语音通话已取消'
      : '语音通话已结束';
  return (
    <section
      className="mb-2 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] px-3 py-2.5 text-[11.5px]"
      data-testid="live-call-hangup-summary"
      data-outcome={summary.outcome}
    >
      <div className="flex items-start gap-2">
        {failed ? (
          <AlertCircle size={15} className="mt-0.5 shrink-0 text-[var(--dcc-failed)]" />
        ) : cancelled ? (
          <PhoneOff size={15} className="mt-0.5 shrink-0 text-[var(--dcc-muted)]" />
        ) : (
          <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-[var(--dcc-connected)]" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 font-medium text-[var(--dcc-text)]">
            <span>{heading}</span>
            <span className="font-mono-tabular text-[10px] text-[var(--dcc-muted)]">{formatMediaTimestamp(summary.elapsedSec)} · {summary.userTurns} 轮指令</span>
          </div>
          {summary.lastAssistantText && <p className="mt-1 line-clamp-2 text-[var(--dcc-secondary)]">{summary.lastAssistantText}</p>}
          {summary.lastUserText && <p className="mt-1 line-clamp-1 text-[10.5px] text-[var(--dcc-muted)]">最后请求：{summary.lastUserText}</p>}
        </div>
        <button type="button" onClick={onDismiss} aria-label="收起通话总结" title="收起通话总结" className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"><X size={13} /></button>
      </div>
    </section>
  );
}

const PHASE_I18N_KEY: Record<LiveCallPhase, string> = {
  idle: 'liveCall.phaseIdle',
  connecting: 'liveCall.phaseConnecting',
  live: 'liveCall.phaseLive',
  thinking: 'liveCall.phaseThinking',
  ended: 'liveCall.phaseEnded',
  error: 'liveCall.phaseError',
};

export function interruptButtonProps({ interruptStatus, onInterrupt }: Pick<LiveCallBarProps, 'interruptStatus' | 'onInterrupt'>) {
  const disabled = interruptStatus === 'pending' || interruptStatus === 'stopped' ||
    interruptStatus === 'unsupported' || interruptStatus === 'expired';
  return {
    'aria-disabled': disabled,
    'aria-busy': interruptStatus === 'pending',
    onClick: async () => {
      if (disabled) return;
      // The store reports errors through the same status region in both hosts.
      await onInterrupt().catch(() => undefined);
    },
  };
}

/**
 * 5-bar matte equalizer reacting to real microphone energy via Web Audio
 * AnalyserNode (throttled to <=20fps inside React.memo leaf).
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
    if (!isLiveCallActive(phase) || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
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
        void ctx?.close().catch(() => undefined);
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
          return Math.max(4, Math.min(16, Math.round(4 + (v / 255) * 12)));
        };
        setBars([sample(1), sample(3), sample(5), sample(7), sample(9)]);
      } else {
        const amp = phase === 'connecting' ? 4 : 3;
        const base = 6;
        const calc = (offset: number) =>
          Math.max(4, Math.min(14, Math.round(base + Math.sin(tick + offset) * amp)));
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

  const barTone = muted
    ? 'bg-[var(--dcc-muted)]/45'
    : phase === 'connecting' || phase === 'thinking'
      ? 'bg-[#eab308]/85'
      : 'bg-[#22c55e]/90';

  return (
    <span className="inline-flex h-[16px] shrink-0 items-center gap-[2px] px-0.5" aria-hidden="true">
      {bars.map((height, idx) => (
        <span
          key={idx}
          style={{ height: `${height}px` }}
          className={`w-[2px] rounded-full transition-[height] duration-75 ${barTone}`}
        />
      ))}
    </span>
  );
});

export const LiveCallBar = memo(function LiveCallBar({
  phase,
  interruptStatus,
  onInterrupt,
  muted,
  speakerMuted,
  playback,
  onSkipPlayback,
  expanded,
  provider,
  voiceModelLabel,
  voiceModelVerified,
  brainModelLabel,
  activeEffort = null,
  modelValue = 'default',
  modelUnavailable,
  choices = [],
  onSelectModel,
  pendingModelLabel,
  modelFeedback,
  retryElsewhere,
  retryDisabled,
  onRetry,
  onDismiss,
  environmentLabel,
  floating = false,
  pendingApprovalCount = 0,
  onFocusApprovals,
  onReturnToChat,
  agentName,
  heard,
  caption,
  progressLabel,
  transcriptTurns,
  ringbackStyle,
  audioStream,
  elapsedSec,
  onToggleMute,
  onToggleSpeakerMute,
  onToggleExpanded,
  onCycleRingtone,
  onHangUp,
  onOpenWebLink,
}: LiveCallBarProps) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const modelStatusId = useId();
  const preferencesId = useId();
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [preferencesBusy, setPreferencesBusy] = useState(false);
  const interruptHintId = useId();
  const interruptStatusId = useId();

  const active = isLiveCallActive(phase);
  const mediaIssue = useLiveCallStore(state => state.mediaIssue);
  const connected = phase === 'live' || phase === 'thinking';
  const isError = phase === 'error';
  // Automatically reveal live streaming text output whenever speaker is muted (silent mode)
  // or when the user explicitly expands the voice transcript panel.
  const showTextDrawer = active && (speakerMuted || expanded);

  useEffect(() => {
    if (!showTextDrawer || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [showTextDrawer, transcriptTurns, heard, caption]);

  if (!isLiveCallVisible(phase)) return null;

  const canConfigure = connected ? modelUnavailable !== 'conversation'
    : !active && !!onRetry && !retryElsewhere && !blocksLiveCallRetry(mediaIssue);
  const voiceLabel = t(voiceModelLabel && !voiceModelVerified ? 'liveCall.voiceRequested' : 'liveCall.voiceTransport', {
    provider: voiceModelLabel || provider?.toUpperCase() || t('liveCall.defaultModel'),
  });
  const settingsLabel = t('voiceSettings.modelsTitle');
  const settingsButton = canConfigure && (
    <button type="button" data-testid="live-call-model-settings" aria-expanded={preferencesOpen}
      aria-controls={preferencesOpen ? preferencesId : undefined}
      aria-label={connected ? `${settingsLabel} · ${voiceLabel}` : settingsLabel}
      title={settingsLabel} onClick={() => setPreferencesOpen(open => !open)}
      className="inline-flex h-8 min-w-0 max-w-full items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-xs text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]">
      <span className="min-w-0 truncate">{connected ? voiceLabel : settingsLabel}</span>
      {preferencesOpen ? <ChevronUp size={12} className="shrink-0" /> : <ChevronDown size={12} className="shrink-0" />}
    </button>
  );

  return (
    <div
      role="group"
      aria-label={t('liveCall.phaseIdle')}
      data-testid="live-call-bar"
      data-live-call-phase={phase}
      className={`dcc-live-call ${floating ? 'shadow-[var(--dcc-shadow-pop)]' : 'mb-2'} overflow-hidden rounded-[14px] border transition-colors ${
        isError
          ? 'border-[#ef4444]/35 bg-[#ef4444]/[0.06] text-[#ef4444]'
          : 'border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] text-[var(--dcc-secondary)]'
      }`}
    >
      {/* Two-tier responsive matte voice bar: Row 1 keeps primary status + actions strictly non-overlapping even in narrow split panes; Row 2 wraps metadata chips cleanly */}
      <div className="dcc-live-heading flex items-center gap-2 px-3 py-1.5 text-[11.5px]">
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
                  : 'bg-[var(--dcc-muted)]'
          }`}
        />

        {active && <LiveVoiceWave phase={phase} muted={muted} stream={audioStream} />}

        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          <span
            className={`max-w-[108px] shrink-0 truncate font-medium ${
              isError ? 'text-[#ef4444]' : 'text-[var(--dcc-text)]'
            }`}
          >
            {agentName}
          </span>
          <span className="shrink-0 text-[var(--dcc-muted)]">·</span>
          <span role="status" className="min-w-0 truncate text-[11px] text-[var(--dcc-muted)]">
            {muted && phase === 'live'
              ? t('liveCall.muted')
              : phase === 'thinking' && progressLabel
                ? progressLabel
                : t(PHASE_I18N_KEY[phase])}
          </span>
          {connected && (
            <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
              {formatMediaTimestamp(elapsedSec).padStart(5, '0')}
            </span>
          )}
        </div>

        {active && (
          <div className="dcc-live-actions ml-auto flex shrink-0 items-center gap-1">
            {connected && (
              <button
                type="button"
                data-testid="live-call-interrupt"
                aria-label={t('liveCall.stopTask')}
                aria-describedby={`${interruptHintId} ${interruptStatusId}`}
                {...interruptButtonProps({ interruptStatus, onInterrupt })}
                title={t('liveCall.stopTaskHint')}
                className="dcc-live-stop mr-1 inline-flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2 text-xs font-medium text-[var(--dcc-text)] aria-disabled:cursor-default aria-disabled:text-[var(--dcc-secondary)]"
              >
                <Square size={12} fill="currentColor" aria-hidden="true" />
                <span>{t('liveCall.stopTask')}</span>
                <span className="dcc-live-stop-short">{t('liveCall.stopShort')}</span>
              </button>
            )}
            {phase === 'connecting' && (
              <button
                type="button"
                onClick={onCycleRingtone}
                title={t('ringtone.title')}
                className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[11px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <Music size={12} />
                <span className="hidden sm:inline">{t(`ringtone.${ringbackStyle}`)}</span>
              </button>
            )}

            {active && !speakerMuted && playback?.active && !playback.skipped && playback.responseId && onSkipPlayback && (
              <button
                type="button"
                aria-label={t('liveCall.skipPlayback')}
                title={t('liveCall.skipPlayback')}
                onClick={() => { if (playback.responseId) onSkipPlayback(playback.responseId); }}
                className="inline-flex h-[26px] shrink-0 items-center gap-1 rounded-full px-2 text-[11px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)]"
              >
                <VolumeX size={12.5} />
                <span className="hidden sm:inline">{t('liveCall.skipPlayback')}</span>
              </button>
            )}

            {/* Speaker mute -> auto-engages Silent Live Text Output mode */}
            <button
              type="button"
              onClick={onToggleSpeakerMute}
              aria-label={speakerMuted ? t('liveCall.unmuteSpeaker') : t('liveCall.muteSpeaker')}
              aria-pressed={speakerMuted}
              title={
                speakerMuted
                  ? t('liveCall.unmuteSpeaker', 'Unmute speaker')
                  : t('liveCall.muteSpeaker', 'Mute speaker (switch to live text output)')
              }
              className={`inline-flex h-[26px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full transition-colors ${
                speakerMuted
                  ? 'bg-[var(--dcc-active)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)]'
                  : 'w-[26px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              {speakerMuted ? <VolumeX size={12.5} /> : <Volume2 size={12.5} />}
              {speakerMuted && (
                <span className="hidden sm:inline">
                  {t('liveCall.silentTextMode', 'Text')}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={onToggleMute}
              aria-label={muted ? t('liveCall.unmute') : t('liveCall.mute')}
              aria-pressed={muted}
              aria-keyshortcuts={hintFor('mute').aria}
              title={`${muted ? t('liveCall.unmute') : t('liveCall.mute')} (${hintFor('mute').text})`}
              className={`inline-flex h-[26px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full transition-colors ${
                muted
                  ? 'bg-[#ef4444]/12 px-2.5 text-[11px] font-medium text-[#ef4444]'
                  : 'w-[26px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              {muted ? <MicOff size={12.5} /> : <Mic size={12.5} />}
              {muted && <span className="hidden sm:inline">{t('liveCall.muted')}</span>}
            </button>

            {!speakerMuted && (
              <button
                type="button"
                onClick={onToggleExpanded}
                aria-label={expanded ? t('liveCall.collapseCard') : t('liveCall.expandCard')}
                aria-expanded={expanded}
                title={
                  expanded
                    ? t('liveCall.collapseCard', 'Collapse transcript')
                    : t('liveCall.expandCard', 'Expand transcript')
                }
                className="inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                {expanded ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
              </button>
            )}

            <button
              type="button"
              onClick={onHangUp}
              aria-label={t('liveCall.hangUp')}
              aria-keyshortcuts={hintFor('hangUp').aria}
              title={`${t('liveCall.hangUp')} (${hintFor('hangUp').text})`}
              className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[#ef4444]/12 px-2.5 text-[11px] font-medium text-[#ef4444] transition-colors hover:bg-[#ef4444]/20"
            >
              <PhoneOff size={11.5} />
              <span className="hidden sm:inline">{t('liveCall.hangUp')}</span>
            </button>
          </div>
        )}
      </div>

      {connected && (
        <>
          <span className="sr-only" id={interruptHintId}>{t('liveCall.stopTaskHint')}</span>
          <div
            id={interruptStatusId}
            data-testid="live-call-interrupt-status"
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="px-3 pb-2 text-xs leading-4 text-[var(--dcc-text)] empty:pb-0"
          >
            {interruptStatus !== 'ready' && t(`liveCall.interrupt.${interruptStatus}`)}
          </div>
        </>
      )}

      {!active && (onRetry || onDismiss) && (
        <div className="flex min-w-0 items-center gap-2 border-t border-[var(--dcc-divider)] px-3 py-2">
          <span role="alert" className="min-w-0 flex-1 break-words text-xs leading-4 text-[var(--dcc-text)]">
            {mediaIssue ? liveCallMediaMessage(mediaIssue, t) : caption || t(PHASE_I18N_KEY[phase])}
          </span>
          {onRetry && !blocksLiveCallRetry(mediaIssue) && (
            <button
              type="button" data-testid="live-call-retry" disabled={retryDisabled || preferencesBusy} onClick={onRetry}
              className="h-8 shrink-0 whitespace-nowrap rounded-lg border border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] px-3 text-xs text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
            >
              {t(retryElsewhere ? 'liveCall.returnToCall' : 'liveCall.retry')}
            </button>
          )}
          {onDismiss && (
            <button type="button" onClick={onDismiss} aria-label={t('liveCall.dismiss')}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]">
              <X size={14} />
            </button>
          )}
        </div>
      )}

      {/* Wrapped Metadata Strip (Model / Voice Transport / Environment / Approvals — never overlaps Row 1 controls) */}
      {active &&
        (connected || brainModelLabel || environmentLabel || voiceModelLabel || provider || pendingApprovalCount > 0) && (
          <div
            data-testid="live-call-meta-strip"
            className="flex flex-wrap items-center gap-1.5 border-t border-[var(--dcc-divider)]/50 px-3 py-1 text-[10.5px]"
          >
            {connected && (
              <div className="inline-flex min-w-0 max-w-full items-center gap-2 text-xs">
                <label className="inline-flex min-w-0 items-center gap-2">
                  <span className="shrink-0 whitespace-nowrap text-[var(--dcc-secondary)]">{t('liveCall.executionModel')}</span>
                  <select
                    aria-label={t('liveCall.executionModel')}
                    aria-describedby={modelStatusId}
                    aria-busy={!!pendingModelLabel}
                    data-testid="live-call-brain-model"
                    value={modelValue}
                    title={brainModelLabel || t('liveCall.defaultModel')}
                    disabled={!onSelectModel || !!modelUnavailable || !!pendingModelLabel}
                    onChange={event => onSelectModel?.(event.currentTarget.value)}
                    className="h-8 min-w-0 max-w-[200px] flex-1 truncate rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 font-medium text-[var(--dcc-text)]"
                  >
                    {!choices.some(choice => choice.value === modelValue) && (
                      <option value={modelValue} disabled>{brainModelLabel || t('liveCall.defaultModel')}</option>
                    )}
                    {choices.map(choice => (
                      <option key={choice.value} value={choice.value} disabled={choice.disabled}>
                        {choice.disabled ? `${choice.label} · ${t('liveCall.model.incompatible')}` : choice.label}
                      </option>
                    ))}
                  </select>
                </label>
                {activeEffort && (
                  <span
                    data-testid="live-call-active-effort"
                    title={t('liveCall.effort')}
                    className="shrink-0 whitespace-nowrap rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 py-[1px] text-[10px] text-[var(--dcc-secondary)]"
                  >
                    {activeEffort}
                  </span>
                )}
              </div>
            )}
            {settingsButton || ((voiceModelLabel || provider) && (
              <span className="max-w-full truncate text-xs text-[var(--dcc-secondary)]">{voiceLabel}</span>
            ))}
            {environmentLabel && (
              <button
                type="button"
                onClick={onReturnToChat}
                data-testid="live-call-env-badge"
                title={environmentLabel}
                className="max-w-[180px] truncate rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 py-[1px] text-[10px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
              >
                {environmentLabel}
              </button>
            )}
            {pendingApprovalCount > 0 && (
              <button
                type="button"
                onClick={onFocusApprovals}
                data-testid="live-call-pending-approval-badge"
                className="inline-flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] px-2 text-[10px] font-medium text-[var(--dcc-text)] transition-opacity hover:opacity-90"
              >
                <ShieldAlert size={11} className="shrink-0" />
                <span>
                  {t('approval.pendingBadge', 'Needs approval')}
                  {pendingApprovalCount > 1 ? ` (${pendingApprovalCount})` : ''}
                </span>
              </button>
            )}
          </div>
        )}

      {connected && (
        <div id={modelStatusId} role="status" aria-atomic="true" data-testid="live-call-model-status"
          className="break-words px-3 pb-2 text-xs leading-4 text-[var(--dcc-secondary)] empty:pb-0">
          {modelFeedback ? t(`liveCall.model.${modelFeedback}`) : pendingModelLabel
            ? t('liveCall.model.pending', { model: pendingModelLabel })
            : modelUnavailable && t(`liveCall.model.${modelUnavailable}`)}
        </div>
      )}

      {!active && settingsButton && <div className="px-3 pb-2">{settingsButton}</div>}
      {canConfigure && preferencesOpen && (
        <div id={preferencesId}>
          <VoiceModelsConfigCard compact activeModel={connected && !modelFeedback ? modelValue : null}
            activeVoiceModel={voiceModelLabel} onBusyChange={setPreferencesBusy} />
        </div>
      )}

      {/* Live Streaming Text Output Drawer (auto-opened when speaker is muted or expanded) */}
      {showTextDrawer && (
        <div className="border-t border-[var(--dcc-divider)]/80 bg-[var(--dcc-canvas)]/70">
          {speakerMuted && (
            <div className="flex items-center gap-1.5 border-b border-[var(--dcc-divider)]/60 px-3 py-1 text-[10.5px] text-[var(--dcc-muted)]">
              <MessageSquareText size={11} className="shrink-0 opacity-80" />
              <span className="truncate">
                {t(
                  'liveCall.silentTextHint',
                  'Speaker muted — responses stream here in live text',
                )}
              </span>
            </div>
          )}

          <div
            ref={scrollRef}
            className="max-h-[210px] space-y-2 overflow-y-auto px-3 py-2.5 text-[12.5px] leading-relaxed"
          >
            {transcriptTurns.length === 0 ? (
              <div className="py-2 text-center text-[11.5px] text-[var(--dcc-muted)]">
                {phase === 'thinking'
                  ? t('liveCall.phaseThinking')
                  : heard
                    ? heard
                    : t('liveCall.waitingReply', 'Listening — spoken replies will appear here.')}
              </div>
            ) : (
              transcriptTurns.map((turn) =>
                turn.role === 'user' ? (
                  <div key={turn.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-[12px] bg-[var(--dcc-active)] px-2.5 py-1.5 text-[12px] text-[var(--dcc-text)]">
                      {turn.text}
                    </div>
                  </div>
                ) : (
                  <div key={turn.id} className="flex justify-start">
                    <div className="min-w-0 max-w-full text-[12.5px] text-[var(--dcc-text)]">
                      <RichMarkdown
                        content={turn.text}
                        variant="assistant"
                        onOpenWebLink={onOpenWebLink}
                      />
                      {turn.streaming && (
                        <span className="ml-1 inline-block h-2 w-2 animate-pulse rounded-full bg-[var(--dcc-muted)] align-middle" />
                      )}
                    </div>
                  </div>
                ),
              )
            )}
            {heard &&
              transcriptTurns[transcriptTurns.length - 1]?.text !== heard.trim() && (
                <div className="flex justify-end">
                  <div className="max-w-[85%] rounded-[12px] border border-dashed border-[var(--dcc-border-strong)] px-2.5 py-1 text-[11.5px] text-[var(--dcc-muted)]">
                    {heard}
                  </div>
                </div>
              )}
          </div>
        </div>
      )}

      {/* Subtle inline 1-line subtitle when compact (speaker ON, collapsed) or error detail */}
      {!showTextDrawer && (active || (!onRetry && !onDismiss)) && (heard || caption) && (
        <div className="border-t border-[var(--dcc-divider)]/70 px-3 py-1.5 text-[11.5px]">
          {heard && !isError ? (
            <div className="truncate text-[11px] text-[var(--dcc-muted)]">
              <span className="font-medium text-[var(--dcc-secondary)]">
                {t('liveCall.youSaid')}:
              </span>{' '}
              {heard}
            </div>
          ) : null}
          {caption ? (
            <div
              className={`line-clamp-2 leading-relaxed ${
                isError ? 'text-[#ef4444]' : 'text-[var(--dcc-text)]'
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
