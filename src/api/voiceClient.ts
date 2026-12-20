import { getLocaleMeta } from '../i18n';
import { isLocalVoiceReady, transcribeBlobViaLocalVoice } from './localVoiceClient';
import { applyDccVoiceGlossary, loadCustomGlossaryTerms } from '../lib/voiceGlossary';
import type { UiLocale, VoiceEngineId } from '../types/workbench';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

function speechRecognitionStatus(error: string | undefined): string {
  switch ((error || '').toLowerCase()) {
    case 'not-allowed':
    case 'service-not-allowed':
      return '麦克风权限被拒绝，请允许当前窗口使用麦克风后重试';
    case 'audio-capture':
      return '没有检测到可用的麦克风设备';
    case 'no-speech':
      return '没有检测到语音，请靠近麦克风后重试';
    case 'network':
      return '浏览器语音服务不可用，请在设置中配置本地语音运行时';
    default:
      return `语音识别失败：${error || '未知错误'}`;
  }
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

const DCC_VOCAB_PROMPT =
  'DCC Buddy, CueMesh, DCC-MCP, DCC-CUA, Maya, Blender, Houdini, Unreal Engine, 3ds Max, AuroraView, poleVectorConstraint, IK/FK, AgX Punchy, USD Stage, P0 YieldOverlay.';

function localeToBcp47(locale: UiLocale): string {
  return getLocaleMeta(locale).bcp47;
}

function findSpeechRecognition(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as unknown as Record<string, unknown>;
  const ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;
  return typeof ctor === 'function' ? (ctor as SpeechRecognitionConstructor) : null;
}

export interface DictationSession {
  stop: () => Promise<void>;
}

export interface DictationFinalMeta {
  provider: string;
  source: 'local_voice' | 'cloud_stt' | 'web_speech';
  locale: UiLocale;
}

const inactive: DictationSession = { stop: async () => {} };
const WEB_STOP_TIMEOUT_MS = 1500;
const NATIVE_STOP_TIMEOUT_MS = 2500;

function isTauriRenderer(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function startNativeWindowsDictation(options: {
  locale: UiLocale;
  onPartial: (text: string) => void;
  onFinal: (text: string, meta?: DictationFinalMeta) => void;
  onStatus?: (msg: string) => void;
  signal?: AbortSignal;
}): Promise<DictationSession | null> {
  if (!isTauriRenderer() || options.signal?.aborted) return null;
  const [{ invoke }, { listen }] = await Promise.all([
    import('@tauri-apps/api/core'),
    import('@tauri-apps/api/event'),
  ]);
  const sessionId = `composer_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let finalText = '';
  let ended = false;
  let stopRequested = false;
  let resolveEnded = () => {};
  const endedPromise = new Promise<void>((resolve) => {
    resolveEnded = resolve;
  });
  const unlisten = await listen<{ session_id?: string; kind?: string; text?: string }>(
    'native-voice',
    ({ payload }) => {
      if (payload.session_id !== sessionId || ended) return;
      const kind = payload.kind || '';
      const text = payload.text || '';
      if (kind === 'ready') {
        options.onStatus?.('Windows 本地听写已启动');
      } else if (kind === 'interim') {
        options.onPartial(`${finalText} ${text}`.trim());
      } else if (kind === 'final') {
        finalText = `${finalText} ${text}`.trim();
        options.onPartial(finalText);
      } else if (kind === 'error') {
        options.onStatus?.(`Windows 本地听写不可用：${text || '未知错误'}`);
        resolveEnded();
        cleanup();
        options.onFinal('', {
          provider: 'windows-speech',
          source: 'web_speech',
          locale: options.locale,
        });
      } else if (kind === 'ended') {
        resolveEnded();
        if (!stopRequested) {
          options.onStatus?.('Windows 本地听写已结束，请检查系统语音设置。');
          cleanup();
          options.onFinal(finalText, {
            provider: 'windows-speech',
            source: 'web_speech',
            locale: options.locale,
          });
        }
      }
    },
  );

  const cleanup = () => {
    if (ended) return;
    ended = true;
    unlisten();
    options.signal?.removeEventListener('abort', abort);
  };
  const abort = () => {
    void invoke('cancel_native_voice', { sessionId }).catch(() => undefined);
    cleanup();
  };
  options.signal?.addEventListener('abort', abort, { once: true });
  try {
    await invoke('start_native_voice', {
      sessionId,
      language: localeToBcp47(options.locale),
    });
  } catch {
    cleanup();
    return null;
  }

  return {
    stop: async () => {
      if (ended) return;
      stopRequested = true;
      try {
        await invoke('finish_native_voice', { sessionId });
        await Promise.race([
          endedPromise,
          new Promise<void>((resolve) => setTimeout(resolve, NATIVE_STOP_TIMEOUT_MS)),
        ]);
      } catch {
        await invoke('cancel_native_voice', { sessionId }).catch(() => undefined);
      } finally {
        cleanup();
      }
      options.onFinal(finalText, {
        provider: 'windows-speech',
        source: 'web_speech',
        locale: options.locale,
      });
    },
  };
}

async function openRecorder(signal: AbortSignal | undefined, onFailure: () => void) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  let released = false;
  function release() {
    if (released) return;
    released = true;
    stream.getTracks().forEach((track) => track.stop());
  }
  if (signal?.aborted) {
    release();
    return null;
  }
  try {
    const recorder = new MediaRecorder(stream);
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = ({ data }) => {
      if (!signal?.aborted && data.size) chunks.push(data);
    };
    let complete!: () => void;
    const stopped = new Promise<void>((resolve) => { complete = resolve; });
    let failed = false;
    recorder.onstop = () => {
      release();
      complete();
    };
    const cancel = () => {
      recorder.ondataavailable = null;
      recorder.onerror = null;
      try {
        if (recorder.state !== 'inactive') recorder.stop();
      } catch {
        // A revoked recording can already have been closed by the host.
      } finally {
        release();
        complete();
      }
    };
    recorder.onerror = () => {
      if (signal?.aborted || released) return;
      failed = true;
      cancel();
      onFailure();
    };
    recorder.start();
    signal?.addEventListener('abort', cancel, { once: true });
    return async () => {
      try {
        if (recorder.state !== 'inactive') {
          recorder.stop();
          await stopped;
        }
        return failed || signal?.aborted ? null : new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      } finally {
        signal?.removeEventListener('abort', cancel);
        release();
      }
    };
  } catch (error) {
    release();
    throw error;
  }
}

export async function startVoiceDictation(options: {
  engine: VoiceEngineId;
  locale: UiLocale;
  openAiApiKey?: string;
  instanceHint: string;
  signal?: AbortSignal;
  onPartial: (text: string) => void;
  onFinal: (text: string, meta?: DictationFinalMeta) => void;
  onStatus?: (msg: string) => void;
}): Promise<DictationSession> {
  const { engine, locale, openAiApiKey, onPartial, onFinal, onStatus, signal } = options;
  if (signal?.aborted) return inactive;
  const canRecord = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  const local = canRecord && await isLocalVoiceReady().catch(() => false);
  const cloud = engine === 'codex-openai' && openAiApiKey && openAiApiKey.trim().length > 12;
  if (signal?.aborted) return inactive;

  if (canRecord && (local || cloud)) {
    const finish = await openRecorder(signal, () => onFinal('')).catch(() => null);
    if (signal?.aborted) return inactive;
    if (finish) {
      onStatus?.(local ? 'Local Voice (whisper.cpp offline) recording…' : 'Codex Audio (gpt-4o-mini-transcribe) recording…');
      const transcribe = async () => {
        const blob = await finish();
        if (!blob || signal?.aborted) return;
        if (local) {
          const result = await transcribeBlobViaLocalVoice(blob, localeToBcp47(locale)).catch(() => null);
          if (signal?.aborted) return;
          if (result?.text.trim() || result?.filteredSilence) {
            if (result.filteredSilence) onStatus?.('No speech detected.');
            onFinal(result.filteredSilence ? '' : result.text.trim(), { provider: result.provider, source: 'local_voice', locale });
            return;
          }
          onStatus?.('Local voice bridge unavailable.');
        }
        // A stored key alone is not consent to upload a local recording.
        if (!cloud) return;
        const form = new FormData();
        form.append('file', blob, 'dictation.webm');
        form.append('model', 'gpt-4o-mini-transcribe');
        form.append('prompt', DCC_VOCAB_PROMPT);
        try {
          const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
            method: 'POST',
            headers: { Authorization: `Bearer ${openAiApiKey.trim()}` },
            body: form,
            signal,
          });
          if (!response.ok) {
            if (!signal?.aborted) onStatus?.(`OpenAI transcription HTTP ${response.status}`);
            return;
          }
          const json = (await response.json()) as { text?: string };
          if (!signal?.aborted && json.text?.trim()) {
            const text = applyDccVoiceGlossary(json.text.trim(), loadCustomGlossaryTerms()).text;
            onFinal(text, { provider: 'codex-openai', source: 'cloud_stt', locale });
          }
        } catch {
          if (!signal?.aborted) onStatus?.('OpenAI transcription endpoint unreachable.');
        }
      };
      let result: Promise<void> | undefined;
      return { stop: () => result ??= transcribe() };
    }
  }

  // WebView2 does not consistently expose SpeechRecognition. Desktop uses the
  // same Windows speech bridge as the dedicated voice surface before falling
  // back to browser recognition, while webspeech remains an explicit browser
  // choice when that API is available.
  if (engine !== 'webspeech') {
    const native = await startNativeWindowsDictation(options).catch(() => null);
    if (native) return native;
  }

  const SpeechCtor = findSpeechRecognition();
  if (SpeechCtor) {
    const rec = new SpeechCtor();
    rec.lang = localeToBcp47(locale);
    rec.interimResults = true;
    rec.continuous = true;
    let latest = '';
    let ended = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let complete!: () => void;
    const done = new Promise<void>((resolve) => { complete = resolve; });
    function end(accept: boolean) {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      rec.onresult = rec.onend = rec.onerror = null;
      if (!accept) {
        try { rec.abort(); } catch { /* The browser may already have closed the session. */ }
      }
      complete();
      if (!signal?.aborted) onFinal(accept ? latest : '', { provider: 'webspeech', source: 'web_speech', locale });
    }
    function cancel() { end(false); }
    rec.onresult = (event) => {
      if (ended) return;
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const item = event.results[i];
        if (item.isFinal) latest += item[0].transcript;
        else interim += item[0].transcript;
      }
      onPartial(`${latest} ${interim}`.trim());
    };
    rec.onerror = (event) => {
      if (!ended) onStatus?.(speechRecognitionStatus(event.error));
      cancel();
    };
    rec.onend = () => end(true);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      rec.start();
      onStatus?.('System WebSpeech listening…');
    } catch {
      cancel();
      return inactive;
    }
    return {
      stop: () => {
        // stop() only requests finalization. Corrections can arrive before onend.
        if (!ended && timer === undefined) {
          timer = setTimeout(cancel, WEB_STOP_TIMEOUT_MS);
          try { rec.stop(); } catch { cancel(); }
        }
        return done;
      },
    };
  }

  const native = await startNativeWindowsDictation(options).catch(() => null);
  if (native) return native;

  onStatus?.('Speech recognition unavailable: connect a microphone or configure OpenAI Audio key.');
  onFinal('');
  return inactive;
}

export function speakCompanionReply(text: string, locale: UiLocale): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const clean = text.replace(/[`*_#<>]/g, '').slice(0, 220);
    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = localeToBcp47(locale);
    utter.rate = 1.05;
    window.speechSynthesis.speak(utter);
  } catch {
    // Ignore speech synthesis errors on systems without audio devices
  }
}

export function stopCompanionSpeech(): void {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore
    }
  }
}
