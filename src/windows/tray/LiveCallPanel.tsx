import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Mic, MicOff, PhoneCall, PhoneOff, Volume2, X } from 'lucide-react';
import { onLiveCallEvent, speakInLiveCall, startLiveCall, stopLiveCall } from '../../api/liveCallCommands';
import {
  applyVoiceEvent,
  initialPanelState,
  isActive,
  reduceCall,
} from '@dcc-mcp/live-call';
import { dialVoiceCall, type VoiceDial } from '@dcc-mcp/live-call/peer';
import type { CallState } from '@dcc-mcp/live-call/types';
import {
  blocksLiveCallRetry, liveCallMediaAvailable, LiveCallMediaError,
  liveCallMediaMessage, liveCallVoiceDeps, requireLiveCallMedia, type LiveCallMediaIssue,
} from '../../lib/liveCallMedia';

function phaseLabel(state: CallState): string {
  switch (state.phase) {
    case 'idle':
      return '未接通';
    case 'dialing':
      return '正在拨号…';
    case 'connecting':
      return '正在接通…';
    case 'listening':
      return '通话中 · 在听';
    case 'speaking':
      return '通话中 · 正在说';
    case 'ended':
      return '已挂断';
    case 'error':
      return '通话失败';
    default:
      return state.phase;
  }
}

/**
 * A phone call with one agent. The realtime model only listens and speaks;
 * spoken requests are handed to the agent thread and its reply is read back.
 */
export function LiveCallPanel({ agentId = null }: { agentId?: string | null }) {
  const { t } = useTranslation();
  const messageId = useId();
  const [mediaIssue, setMediaIssue] = useState<LiveCallMediaIssue | null>(null);
  const [panel, setPanel] = useState(initialPanelState);
  const [muted, setMuted] = useState(false);
  const [level, setLevel] = useState(0);
  const [spoken, setSpoken] = useState('');

  const pendingDial = useRef<AbortController | null>(null);
  const dialRef = useRef<VoiceDial | null>(null);
  const sessionRef = useRef<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const meterRef = useRef<{ stop: () => void } | null>(null);

  const teardown = useCallback(() => {
    pendingDial.current?.abort();
    pendingDial.current = null;
    meterRef.current?.stop();
    meterRef.current = null;
    dialRef.current?.close();
    dialRef.current = null;
    if (sessionRef.current) {
      const sessionId = sessionRef.current;
      sessionRef.current = null;
      void stopLiveCall(sessionId).catch(() => undefined);
    }
    setLevel(0);
  }, []);

  useEffect(() => teardown, [teardown]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void onLiveCallEvent((payload) => {
      if (disposed) return;
      setPanel((current) => applyVoiceEvent(current, payload));
    }).then((dispose) => {
      if (disposed) dispose();
      else unlisten = dispose;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const startMeter = useCallback((stream: MediaStream) => {
    const AudioContextCtor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) return;
    const context = new AudioContextCtor();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const buffer = new Uint8Array(analyser.frequencyBinCount);
    let frame = 0;
    const tick = () => {
      analyser.getByteTimeDomainData(buffer);
      let sum = 0;
      for (const value of buffer) {
        const centered = (value - 128) / 128;
        sum += centered * centered;
      }
      setLevel(Math.min(1, Math.sqrt(sum / buffer.length) * 4));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    meterRef.current = {
      stop: () => {
        cancelAnimationFrame(frame);
        void context.close().catch(() => undefined);
      },
    };
  }, []);

  const dial = useCallback(async () => {
    if (pendingDial.current) return;
    if (!liveCallMediaAvailable()) {
      setMediaIssue('unavailable');
      return;
    }
    const controller = new AbortController();
    pendingDial.current = controller;
    const { signal } = controller;
    setMediaIssue(null);
    setPanel((current) => ({
      ...current,
      call: reduceCall(current.call, { type: 'dial' }),
      transcript: [],
      notice: null,
    }));
    try {
      const dialed = await dialVoiceCall(liveCallVoiceDeps(), {
        signal,
        onRemoteTrack: (track) => {
          if (!audioRef.current) return;
          const stream = new MediaStream();
          stream.addTrack(track as MediaStreamTrack);
          audioRef.current.srcObject = stream;
          void audioRef.current.play().catch(() => undefined);
        },
      });
      if (signal.aborted) return;
      dialRef.current = dialed;
      requireLiveCallMedia();
      if (dialed.stream instanceof MediaStream) startMeter(dialed.stream);
      setPanel((current) => ({
        ...current,
        call: reduceCall(current.call, { type: 'offer-ready' }),
      }));

      const result = await startLiveCall(dialed.offerSdp, { agentId: agentId ?? undefined });
      if (signal.aborted) {
        if (sessionRef.current !== result.sessionId) void stopLiveCall(result.sessionId).catch(() => undefined);
        return;
      }
      sessionRef.current = result.sessionId;
      await dialed.applyAnswer(result.answerSdp);
      if (signal.aborted) return;
      setPanel((current) => ({
        ...current,
        call: reduceCall(current.call, { type: 'connected' }),
      }));
    } catch (error) {
      if (signal.aborted) return;
      teardown();
      const issue = error instanceof LiveCallMediaError ? error.issue : null;
      setMediaIssue(issue);
      const message = issue ? liveCallMediaMessage(issue, t) : error instanceof Error ? error.message : String(error);
      setPanel((current) => ({
        ...current,
        call: reduceCall(current.call, { type: 'error', message }),
      }));
    } finally {
      if (pendingDial.current === controller) pendingDial.current = null;
    }
  }, [agentId, startMeter, t, teardown]);

  const hangup = useCallback(() => {
    teardown();
    setPanel((current) => ({ ...current, call: reduceCall(current.call, { type: 'hangup' }) }));
  }, [teardown]);

  const toggleMute = useCallback(() => {
    setMuted((current) => {
      dialRef.current?.setMuted(!current);
      return !current;
    });
  }, []);

  const speak = useCallback(async () => {
    const text = spoken.trim();
    const sessionId = sessionRef.current;
    if (!text || !sessionId) return;
    setSpoken('');
    setPanel((current) => ({
      ...current,
      call: reduceCall(current.call, { type: 'agent-speaking' }),
    }));
    try {
      await speakInLiveCall(sessionId, text);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setPanel((current) => ({ ...current, notice: message }));
    }
  }, [spoken]);

  const live = panel.call.phase === 'listening' || panel.call.phase === 'speaking';
  const busy = panel.call.phase === 'dialing' || panel.call.phase === 'connecting';
  const active = isActive(panel.call.phase);
  const unavailable = !active && !liveCallMediaAvailable();
  const issue = unavailable ? 'unavailable' : mediaIssue;
  const message = issue ? liveCallMediaMessage(issue, t) : panel.call.message;
  const dismiss = !active && !unavailable && blocksLiveCallRetry(issue);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <audio ref={audioRef} autoPlay playsInline className="hidden" />

      <div className="border-b border-[#222225] px-3 py-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span
              className={`h-2 w-2 rounded-full ${
                live
                  ? 'bg-[#22c55e]'
                  : busy
                    ? 'bg-[#3b82f6]'
                    : panel.call.phase === 'error'
                      ? 'bg-[#ef4444]'
                      : 'bg-[#5c5c62]'
              }`}
            />
            <span className="text-[12px] font-medium text-[#ececef]">
              {unavailable ? t('liveCall.phaseIdle') : issue ? t('liveCall.phaseError') : phaseLabel(panel.call)}
            </span>
          </div>
          <span className="font-mono text-[9px] text-[#5c5c62]">CODEX · WEBRTC</span>
        </div>

        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#202024]">
          <div
            className="h-full rounded-full bg-[#3b82f6] transition-[width] duration-75"
            style={{ width: `${Math.round(level * 100)}%` }}
          />
        </div>

        {message ? (
          <div id={messageId} role="alert" className="mt-2 border border-[#3f2a2a] bg-[#241a1a] px-2 py-1.5 text-[10px] leading-relaxed text-[#f0a3a3]">
            {message}
          </div>
        ) : null}

        {panel.notice ? (
          <div className="mt-2 border border-[#2a3340] bg-[#181d24] px-2 py-1.5 text-[10px] leading-relaxed text-[#9db4cc]">
            {panel.notice}
          </div>
        ) : null}

        <div className="mt-3 flex items-center gap-1.5">
          <button
            type="button"
            disabled={unavailable}
            aria-describedby={message ? messageId : undefined}
            onClick={() => {
              if (active) hangup();
              else if (dismiss) {
                setMediaIssue(null);
                setPanel(current => ({ ...current, call: initialPanelState.call }));
              } else void dial();
            }}
            className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-2.5 py-1.5 text-[11px] font-medium transition-colors disabled:opacity-40 ${
              active
                ? 'bg-[#2a1f22] text-[#f0a3a3] hover:bg-[#3a2428]'
                : 'bg-[#e4e4e7] text-[#141415] hover:bg-white'
            }`}
          >
            {active ? <PhoneOff size={12} /> : dismiss ? <X size={12} /> : <PhoneCall size={12} />}
            {active ? t('liveCall.hangUp') : dismiss ? t('liveCall.dismiss')
              : issue && !unavailable ? t('liveCall.retry') : t('liveCall.start')}
          </button>
          <button
            type="button"
            onClick={toggleMute}
            disabled={!live}
            className={`rounded p-1.5 transition-colors ${
              muted ? 'bg-[#2a1f22] text-[#f0a3a3]' : 'text-[#8e8e93] hover:bg-[#202024] hover:text-[#ececef]'
            } disabled:opacity-40`}
            title={t(muted ? 'liveCall.unmute' : 'liveCall.mute')}
          >
            {muted ? <MicOff size={13} /> : <Mic size={13} />}
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {panel.transcript.length === 0 ? (
          <p className="py-3 text-[11px] leading-relaxed text-[#5c5c62]">
            接通后直接说话。语音模型只负责听和说，真正的执行仍由该 Agent 的会话完成。
          </p>
        ) : (
          <div className="space-y-2">
            {panel.transcript.map((line) => (
              <div key={line.id} className="border-b border-[#1f1f23] pb-2 last:border-b-0">
                <div className="font-mono text-[9px] uppercase tracking-wide text-[#5c5c62]">
                  {line.role === 'user' ? '你' : 'Agent'}
                </div>
                <div className="mt-0.5 text-[11px] leading-relaxed text-[#c9c9ce]">{line.text}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-[#222225] px-3 py-2">
        <div className="flex items-center gap-1.5">
          <Volume2 size={12} className="shrink-0 text-[#5c5c62]" />
          <input
            value={spoken}
            onChange={(event) => setSpoken(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void speak();
            }}
            placeholder="让 Agent 念一段话（验证出声）"
            className="min-w-0 flex-1 rounded border border-[#2a2a2f] bg-[#17171a] px-2 py-1.5 text-[11px] text-[#e4e4e7] outline-none placeholder:text-[#4d4d54] focus:border-[#3b3b42]"
          />
          <button
            type="button"
            onClick={() => void speak()}
            disabled={!live || !spoken.trim()}
            className="rounded bg-[#202024] px-2 py-1.5 text-[10px] text-[#c9c9ce] hover:bg-[#2a2a30] disabled:opacity-40"
          >
            发送
          </button>
        </div>
      </div>
    </div>
  );
}
