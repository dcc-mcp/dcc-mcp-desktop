import { useAui } from '@assistant-ui/react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { AgentVoiceButton } from '@auroraview/agent-ui/composer-controls';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useLayoutEffect, useRef, useState } from 'react';
import { isLocalVoiceReady, transcribeBlobViaLocalVoice } from '../../../api/localVoiceClient';
import {
  appendTranscript,
  nativeRecognitionError,
  recognitionError,
  recognitionStartError,
  recognitionText,
  type RecognitionEvent,
} from './speechRecognition';

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type RecognitionConstructor = new () => Recognition;
type NativeEvent = { session_id: string; kind: 'ready' | 'interim' | 'final' | 'error' | 'ended'; text: string };
type NativeSession = {
  id: string;
  cancelled: boolean;
  finishing: boolean;
  terminal: boolean;
  unlisten?: UnlistenFn;
  started: boolean;
  ready: boolean;
  startTimer?: ReturnType<typeof setTimeout>;
  startPromise?: Promise<void>;
  done: Promise<void>;
  markDone: () => void;
};
type VoiceState = 'idle' | 'starting' | 'listening' | 'stopping';
type WebResultPolicy = 'reject' | 'live' | 'final-only';
const WEB_STOP_TIMEOUT_MS = 1500;
const NATIVE_START_TIMEOUT_MS = 90000;
const LOCAL_UNAVAILABLE = '本地离线语音服务暂不可用，请重试或在设置中检查离线语音状态。';
const WEB_CONSENT_NOTICE = '浏览器语音识别可能联网并发送音频。再次点击确认使用，按 Esc 取消。';
let nativeBarrier: Promise<void> = Promise.resolve();
let unconfirmedNativeSession: string | null = null;
const UNCERTAIN_NATIVE_RELEASE = '无法确认本地听写已停止，请重试或重启应用后检查麦克风占用。';
const nativeReleaseListeners = new Set<(sessionId: string | null) => void>();

function setUnconfirmedNativeSession(sessionId: string | null) {
  unconfirmedNativeSession = sessionId;
  for (const listener of nativeReleaseListeners) listener(sessionId);
}

function detachRecognition(target: Recognition) {
  target.onresult = null;
  target.onerror = null;
  target.onend = null;
}

function createNativeSession(id: string): NativeSession {
  let markDone = () => {};
  const done = new Promise<void>((resolve) => { markDone = resolve; });
  return {
    id,
    cancelled: false,
    finishing: false,
    terminal: false,
    started: false,
    ready: false,
    done,
    markDone,
  };
}

function clearNativeStartTimer(session: NativeSession) {
  if (session.startTimer === undefined) return;
  clearTimeout(session.startTimer);
  session.startTimer = undefined;
}

function recognitionConstructor(): RecognitionConstructor | undefined {
  const browser = window as unknown as Window & {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

export default function VoiceInput({ disabled }: { disabled: boolean }) {
  const { composer } = useAui();
  return <VoiceControl disabled={disabled} composer={composer} />;
}

interface DraftVoiceInputProps {
  disabled: boolean;
  text: string;
  onText: (text: string) => void;
  onListeningChange?: (active: boolean) => void;
}

export function DraftVoiceInput({ disabled, text, onText, onListeningChange }: DraftVoiceInputProps) {
  const draft = useRef({ text, onText });
  useLayoutEffect(() => {
    draft.current = { text, onText };
  }, [text, onText]);

  return <VoiceControl disabled={disabled} isolated onListeningChange={onListeningChange} composer={{
    getState: () => draft.current,
    setText: (next) => {
      // Consecutive finals can arrive before the parent renders the first one.
      draft.current.text = next;
      draft.current.onText(next);
    },
  }} />;
}

function VoiceControl({ disabled, composer, isolated = false, onListeningChange }: {
  disabled: boolean;
  composer: { getState(): { text: string }; setText(text: string): void };
  isolated?: boolean;
  onListeningChange?: (active: boolean) => void;
}) {
  const listeningChange = useRef(onListeningChange);
  useLayoutEffect(() => { listeningChange.current = onListeningChange; }, [onListeningChange]);
  const recognition = useRef<Recognition | null>(null);
  const localRecorder = useRef<{ recorder: MediaRecorder; stream: MediaStream; chunks: BlobPart[] } | null>(null);
  const localSessionToken = useRef(0);
  const localStarting = useRef(false);
  const localFailedFallback = useRef(false);
  const webResultPolicy = useRef<WebResultPolicy>('reject');
  const webStopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const native = useRef<NativeSession | null>(null);
  const mounted = useRef(true);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [notice, setNotice] = useState(() => unconfirmedNativeSession ? UNCERTAIN_NATIVE_RELEASE : '');
  const [interim, setInterim] = useState('');
  const [nativeFallback, setNativeFallback] = useState(false);
  const [webConsentPending, setWebConsentPending] = useState(false);
  const desktop = isTauri();
  // The native command only accepts the main window. Tray can use the local bridge.
  const nativeAvailable = desktop && /Windows/i.test(navigator.userAgent || '') &&
    (!isolated || getCurrentWindow().label === 'main');
  const offlineAvailable = isolated && desktop && !!navigator.mediaDevices?.getUserMedia &&
    typeof MediaRecorder !== 'undefined';
  const supported = !!recognitionConstructor();

  function clearWebStopTimer() {
    if (!webStopTimer.current) return;
    clearTimeout(webStopTimer.current);
    webStopTimer.current = null;
  }

  function releaseWebRecognition(target: Recognition, abort: boolean) {
    webResultPolicy.current = 'reject';
    clearWebStopTimer();
    if (recognition.current === target) recognition.current = null;
    detachRecognition(target);
    if (!abort) return;
    try { target.abort(); } catch { /* The browser may already have released it. */ }
  }

  function stopWebRecognition(target: Recognition, acceptFinal: boolean) {
    if (recognition.current !== target) return;
    webResultPolicy.current = acceptFinal ? 'final-only' : 'reject';
    setInterim('');
    setVoiceState('stopping');
    clearWebStopTimer();
    webStopTimer.current = setTimeout(() => {
      webStopTimer.current = null;
      if (recognition.current !== target) return;
      releaseWebRecognition(target, true);
      setVoiceState('idle');
      setNotice('语音输入停止超时，已释放本次识别会话。');
    }, WEB_STOP_TIMEOUT_MS);
    try {
      target.stop();
    } catch {
      releaseWebRecognition(target, true);
      setVoiceState('idle');
      setNotice('无法停止语音输入，已释放本次识别会话。');
    }
  }

  function closeNativeSession(session: NativeSession) {
    if (session.terminal) return;
    clearNativeStartTimer(session);
    session.terminal = true;
    session.finishing = false;
    if (native.current === session) native.current = null;
    try { session.unlisten?.(); } catch { /* The listener may already be gone. */ }
    session.markDone();
  }

  async function cancelNativeBackend(session: NativeSession): Promise<boolean> {
    if (session.startPromise && !session.started) {
      // The backend may already own a microphone even when the start IPC has
      // not returned. Request an early stop, but do not treat it as final:
      // the start command might still be queued behind this cancellation.
      try { void invoke('cancel_native_voice', { sessionId: session.id }).catch(() => {}); }
      catch { /* Final cancellation below remains authoritative. */ }
      try {
        await session.startPromise;
      } catch { /* Start IPC may fail after the backend command was accepted. */ }
    }
    try {
      await invoke('cancel_native_voice', { sessionId: session.id });
      return true;
    } catch {
      return false;
    }
  }

  function cancelNative(session: NativeSession) {
    if (session.cancelled || session.terminal) return;
    clearNativeStartTimer(session);
    session.cancelled = true;
    session.finishing = false;
    session.terminal = true;
    if (native.current === session) native.current = null;
    try { session.unlisten?.(); } catch { /* The listener may already be gone. */ }
    const previousBarrier = nativeBarrier;
    const cancellation = cancelNativeBackend(session).then((stopped) => {
      session.markDone();
      if (stopped) {
        if (unconfirmedNativeSession === session.id) setUnconfirmedNativeSession(null);
      } else {
        setUnconfirmedNativeSession(session.id);
      }
    });
    nativeBarrier = Promise.allSettled([previousBarrier, cancellation]).then(() => {});
  }

  function finishNative(session: NativeSession) {
    if (session.cancelled || session.terminal || session.finishing) return;
    const token = localSessionToken.current;
    session.finishing = true;
    setInterim('');
    setVoiceState('stopping');
    const previousBarrier = nativeBarrier;
    const finish = (async () => {
      try {
        if (session.startPromise && !session.started) await session.startPromise;
        if (session.cancelled || session.terminal || !session.started) return;
        await invoke('finish_native_voice', { sessionId: session.id });
        await session.done;
      } catch {
        if (session.terminal) return;
        session.cancelled = true;
        session.finishing = false;
        session.terminal = true;
        if (native.current === session) native.current = null;
        try { session.unlisten?.(); } catch { /* The listener may already be gone. */ }
        session.markDone();
        const stopped = await cancelNativeBackend(session);
        if (stopped && unconfirmedNativeSession === session.id) setUnconfirmedNativeSession(null);
        if (!stopped) setUnconfirmedNativeSession(session.id);
        if (mounted.current && (!isolated || localSessionToken.current === token)) {
          setInterim('');
          setVoiceState('idle');
          setNotice(stopped
            ? '无法等待本地听写结束，已强制停止。'
            : '无法等待本地听写结束，也无法确认后台进程已停止。请重启应用。');
          if (supported) setNativeFallback(false);
        }
      }
    })();
    nativeBarrier = Promise.allSettled([previousBarrier, finish]).then(() => {});
  }

  function failNative(session: NativeSession, error: string) {
    if (session.cancelled || session.terminal) return;
    clearNativeStartTimer(session);
    session.cancelled = true;
    session.finishing = false;
    const token = localSessionToken.current;
    const retainedError = nativeRecognitionError(error);
    setInterim('');
    setVoiceState('stopping');
    setNotice(retainedError);
    const previousBarrier = nativeBarrier;
    const release = cancelNativeBackend(session).then((stopped) => {
      closeNativeSession(session);
      if (stopped && unconfirmedNativeSession === session.id) setUnconfirmedNativeSession(null);
      if (!stopped) setUnconfirmedNativeSession(session.id);
      if (!mounted.current || (isolated && localSessionToken.current !== token)) return;
      setVoiceState('idle');
      if (!stopped) setNotice(`${retainedError} 后台进程未能确认停止，请重启应用。`);
      else if (supported) setWebConsentPending(true);
    });
    nativeBarrier = Promise.allSettled([previousBarrier, release]).then(() => {});
  }

  function cancelLocalVoice() {
    localSessionToken.current += 1;
    localStarting.current = false;
    const active = localRecorder.current;
    if (!active) return;
    localRecorder.current = null;
    try {
      active.recorder.ondataavailable = null;
      active.recorder.onstop = null;
      if (active.recorder.state !== 'inactive') active.recorder.stop();
    } catch {
      // ignore stop errors on teardown
    }
    try {
      active.stream.getTracks().forEach((t) => t.stop());
    } catch {
      // ignore track release errors
    }
  }

  function releaseVoice() {
    cancelLocalVoice();
    if (native.current) cancelNative(native.current);
    if (recognition.current) releaseWebRecognition(recognition.current, true);
  }

  function resetVoice() {
    releaseVoice();
    localFailedFallback.current = false;
    setNativeFallback(false);
    setWebConsentPending(false);
    setNotice(unconfirmedNativeSession ? UNCERTAIN_NATIVE_RELEASE : '');
    setInterim('');
    setVoiceState('idle');
  }

  useLayoutEffect(() => {
    mounted.current = true;
    const onReleaseChange = (sessionId: string | null) => setNotice((current) =>
      sessionId ? UNCERTAIN_NATIVE_RELEASE : current === UNCERTAIN_NATIVE_RELEASE ? '' : current);
    nativeReleaseListeners.add(onReleaseChange);
    if (unconfirmedNativeSession) onReleaseChange(unconfirmedNativeSession);
    return () => {
      mounted.current = false;
      nativeReleaseListeners.delete(onReleaseChange);
      releaseVoice();
    };
  }, []);

  useLayoutEffect(() => {
    if (!isolated) return;
    const visibility = () => { if (document.hidden) resetVoice(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', resetVoice);
    window.addEventListener('blur', resetVoice);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', resetVoice);
      window.removeEventListener('blur', resetVoice);
    };
  }, [isolated]);

  useLayoutEffect(() => {
    if (disabled && isolated) {
      resetVoice();
      return;
    }
    if (disabled) {
      setWebConsentPending(false);
      setNotice((current) => current === WEB_CONSENT_NOTICE ? '' : current);
      if (localRecorder.current || localStarting.current) {
        cancelLocalVoice();
        setInterim('');
        setVoiceState('idle');
      } else {
        // Invalidate any in-flight local transcription promise so stale text is never inserted.
        localSessionToken.current += 1;
      }
    }
    if (disabled && recognition.current) {
      releaseWebRecognition(recognition.current, true);
      setInterim('');
      setVoiceState('idle');
    }
    if (disabled && native.current) {
      cancelNative(native.current);
      setInterim('');
      setVoiceState('idle');
    }
  }, [disabled, isolated]);

  async function startNative() {
    if (!nativeAvailable || native.current) return;
    const session = createNativeSession(crypto.randomUUID());
    native.current = session;
    setNotice(unconfirmedNativeSession ? UNCERTAIN_NATIVE_RELEASE : '');
    setInterim(''); setVoiceState('starting');
    session.startTimer = setTimeout(() => {
      session.startTimer = undefined;
      if (native.current === session && !session.ready && !session.cancelled && !session.terminal) {
        failNative(session, 'start_timeout');
      }
    }, NATIVE_START_TIMEOUT_MS);
    try {
      await nativeBarrier;
      if (session.cancelled) return;
      if (unconfirmedNativeSession) {
        try {
          await invoke('cancel_native_voice', { sessionId: unconfirmedNativeSession });
          setUnconfirmedNativeSession(null);
        } catch {
          if (session.cancelled) return;
          session.cancelled = true;
          closeNativeSession(session);
          setInterim('');
          setVoiceState('idle');
          setNotice(UNCERTAIN_NATIVE_RELEASE);
          return;
        }
      }
      if (session.cancelled) return;
      session.unlisten = await listen<NativeEvent>('native-voice', ({ payload }) => {
        if (native.current !== session || session.cancelled || payload.session_id !== session.id || disabledRef.current) return;
        if (payload.kind === 'ready' && !session.finishing) {
          clearNativeStartTimer(session);
          session.ready = true;
          session.started = true;
          setVoiceState('listening');
        }
        if (payload.kind === 'interim' && !session.finishing) setInterim(payload.text);
        if (payload.kind === 'final') {
          setInterim('');
          const current = composer.getState().text;
          const next = appendTranscript(current, payload.text);
          if (next !== current) composer.setText(next);
        }
        if (payload.kind === 'error') {
          failNative(session, payload.text);
          if (supported) setNativeFallback(false);
        }
        if (payload.kind === 'ended') {
          const expected = session.finishing || session.cancelled;
          const error = session.ready ? 'recognition_ended' : 'start_failed';
          closeNativeSession(session);
          setInterim('');
          setVoiceState('idle');
          if (!expected) setNotice(nativeRecognitionError(error));
        }
      });
      if (session.cancelled) {
        try { session.unlisten(); } catch { /* Teardown may already have occurred. */ }
        return;
      }
      session.startPromise = invoke<void>('start_native_voice', { sessionId: session.id, language: navigator.language || 'zh-CN' })
        .then(() => { session.started = true; });
      await session.startPromise;
    } catch {
      if (native.current === session && !session.cancelled) {
        cancelNative(session); setInterim(''); setVoiceState('idle'); setNotice('无法启动本地听写，请检查系统语音设置。');
        if (supported) setNativeFallback(false);
      }
    }
  }

  async function startLocalVoice(): Promise<boolean> {
    if (
      localStarting.current ||
      localRecorder.current ||
      localFailedFallback.current ||
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      return false;
    }
    const token = ++localSessionToken.current;
    localStarting.current = true;
    let acquiredStream: MediaStream | null = null;
    try {
      const ready = await isLocalVoiceReady().catch(() => false);
      if (!ready || !mounted.current || disabledRef.current || localSessionToken.current !== token) {
        return false;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      acquiredStream = stream;
      if (!mounted.current || disabledRef.current || localSessionToken.current !== token) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      const chunks: BlobPart[] = [];
      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.start();
      localRecorder.current = { recorder, stream, chunks };
      acquiredStream = null;
      setNotice('');
      setInterim('');
      setVoiceState('listening');
      return true;
    } catch {
      acquiredStream?.getTracks().forEach((t) => t.stop());
      return false;
    } finally {
      if (localSessionToken.current === token) {
        localStarting.current = false;
      }
    }
  }

  async function stopLocalVoice() {
    const active = localRecorder.current;
    if (!active) return;
    const token = localSessionToken.current;
    localRecorder.current = null;
    setVoiceState('stopping');
    try {
      const stopped = new Promise<void>((resolve) => {
        active.recorder.onstop = () => resolve();
        if (active.recorder.state !== 'inactive') active.recorder.stop();
        else resolve();
      });
      // Release the microphone even if the webview hides before the stop event.
      active.stream.getTracks().forEach((t) => t.stop());
      await stopped;
    } catch {
      if (mounted.current && localSessionToken.current === token) {
        setVoiceState('idle');
        setNotice(LOCAL_UNAVAILABLE);
      }
      return;
    }
    if (!mounted.current || disabledRef.current || localSessionToken.current !== token) {
      return;
    }
    const blob = new Blob(active.chunks, { type: active.recorder.mimeType || 'audio/webm' });
    try {
      const res = await transcribeBlobViaLocalVoice(blob, navigator.language || 'zh-CN');
      if (!mounted.current || disabledRef.current || localSessionToken.current !== token) {
        return;
      }
      if (res.text.trim()) {
        const current = composer.getState().text;
        const next = appendTranscript(current, res.text);
        if (next !== current) composer.setText(next);
      }
      localFailedFallback.current = false;
      setNotice('');
    } catch {
      if (!mounted.current || localSessionToken.current !== token) return;
      localFailedFallback.current = nativeAvailable || supported;
      if (nativeAvailable) {
        setNotice('本地离线语音服务暂不可用，下次点击将自动切换系统听写。');
      } else if (supported) {
        setWebConsentPending(true);
        setNotice('本地离线语音服务暂不可用，可再次点击使用浏览器语音识别。');
      } else {
        setNotice(LOCAL_UNAVAILABLE);
      }
    } finally {
      if (mounted.current && localSessionToken.current === token) {
        setInterim('');
        setVoiceState('idle');
      }
    }
  }

  function toggle() {
    if (!mounted.current || disabledRef.current || (isolated && document.hidden)) return;
    if (voiceState === 'stopping') return;
    if (localStarting.current) {
      if (isolated) resetVoice();
      return;
    }
    if (localRecorder.current) {
      void stopLocalVoice();
      return;
    }
    if (native.current) {
      if (voiceState === 'starting') {
        cancelNative(native.current);
        setInterim('');
        setVoiceState('idle');
      } else {
        finishNative(native.current);
      }
      return;
    }
    if (recognition.current) { stopWebRecognition(recognition.current, true); return; }
    if (!webConsentPending) {
      if (localFailedFallback.current) {
        localFailedFallback.current = false;
        if (nativeAvailable) {
          void startNative();
        } else if (supported) {
          setWebConsentPending(true);
          setNotice(WEB_CONSENT_NOTICE);
        }
        return;
      }
      const attempt = startLocalVoice();
      const token = localSessionToken.current;
      if (isolated && localStarting.current) setVoiceState('starting');
      void attempt.then((started) => {
        if (started || !mounted.current || disabledRef.current || token !== localSessionToken.current) return;
        if (nativeAvailable) {
          void startNative();
        } else if (!supported) {
          setVoiceState('idle');
          setNotice(LOCAL_UNAVAILABLE);
        } else {
          setVoiceState('idle');
          setWebConsentPending(true);
          setNotice(WEB_CONSENT_NOTICE);
        }
      });
      return;
    }
    setWebConsentPending(false);
    const Constructor = recognitionConstructor();
    if (!Constructor) return;
    let next: Recognition;
    try { next = new Constructor(); }
    catch { setNotice('无法启动语音输入'); if (nativeAvailable) setNativeFallback(true); return; }
    next.lang = navigator.language || 'zh-CN';
    next.continuous = true;
    next.interimResults = true;
    next.onresult = (event) => {
      if (disabledRef.current || recognition.current !== next) return;
      const policy = webResultPolicy.current;
      if (policy === 'reject') return;
      const text = recognitionText(event);
      setInterim(policy === 'live' ? text.interim : '');
      if (text.final) {
        const current = composer.getState().text;
        composer.setText(appendTranscript(current, text.final));
      }
    };
    next.onerror = ({ error }) => {
      if (recognition.current !== next) return;
      releaseWebRecognition(next, true);
      setInterim('');
      setVoiceState('idle');
      setNotice(recognitionError(error));
      if (nativeAvailable && ['network', 'service-not-allowed', 'language-not-supported'].includes(error)) setNativeFallback(true);
    };
    next.onend = () => {
      if (recognition.current !== next) return;
      releaseWebRecognition(next, false);
      setInterim(''); setVoiceState('idle');
    };
    recognition.current = next;
    webResultPolicy.current = 'live';
    setNotice('');
    try { next.start(); setVoiceState('listening'); }
    catch (error) {
      releaseWebRecognition(next, true);
      setVoiceState('idle');
      const message = recognitionStartError(error);
      setNotice(message);
      if (nativeAvailable && message) setNativeFallback(true);
    }
  }

  const active = voiceState !== 'idle';
  useLayoutEffect(() => {
    if (!active) return;
    listeningChange.current?.(true);
    return () => listeningChange.current?.(false);
  }, [active]);
  return <span className="cm-voice-input">
    <AgentVoiceButton state={voiceState} className={active ? 'cm-voice-button is-listening' : 'cm-voice-button'}
      disabled={disabled || voiceState === 'stopping' || (!supported && !nativeAvailable && !offlineAvailable)} onClick={toggle}
      onKeyDown={(event) => { if (event.key === 'Escape' && webConsentPending) { setWebConsentPending(false); setNotice(''); } }}
      label={voiceState === 'starting' ? '取消启动语音输入' : voiceState === 'stopping' ? '正在停止语音输入' : voiceState === 'listening' ? '停止语音输入' : webConsentPending ? '使用浏览器语音，可能联网' : '语音输入'}
      title={supported || nativeAvailable || offlineAvailable ? (active ? '停止语音输入' : webConsentPending ? '使用浏览器语音，可能联网' : nativeAvailable ? '使用 Windows 本地听写' : '语音输入') : '当前系统的 WebView 不支持语音识别'} />
    {voiceState === 'starting' && <span className="cm-voice-status" role="status">正在启动语音输入</span>}
    {voiceState === 'listening' && <span className="cm-voice-status" role="status">正在聆听</span>}
    {voiceState === 'stopping' && <span className="cm-voice-status" role="status">正在停止语音输入</span>}
    {interim && <span className="cm-voice-status cm-voice-interim" aria-live="polite">{interim}</span>}
    {notice && <span className="cm-voice-status" role="alert">{notice}</span>}
    {webConsentPending && nativeAvailable && <span className="cm-voice-status">浏览器语音识别可能联网并发送音频。点击确认使用，按 Esc 取消。</span>}
    {webConsentPending && <button type="button" className="cm-voice-cancel" onClick={() => { setWebConsentPending(false); setNotice(''); }}>取消</button>}
    {nativeFallback && !active && <span className="cm-voice-status">再次点击麦克风可使用 Windows 本地听写。</span>}
  </span>;
}
