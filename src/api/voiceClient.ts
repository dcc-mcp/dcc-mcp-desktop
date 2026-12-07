import { getLocaleMeta } from '../i18n';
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

export async function startVoiceDictation(options: {
  engine: VoiceEngineId;
  locale: UiLocale;
  openAiApiKey?: string;
  instanceHint: string;
  onPartial: (text: string) => void;
  onFinal: (text: string) => void;
  onStatus?: (msg: string) => void;
}): Promise<DictationSession> {
  const { engine, locale, openAiApiKey, onPartial, onFinal, onStatus } = options;

  // Path 1: Codex / OpenAI Audio Transcription (MediaRecorder -> /v1/audio/transcriptions) when API key is configured
  if (
    engine === 'codex-openai' &&
    openAiApiKey &&
    openAiApiKey.trim().length > 12 &&
    typeof navigator !== 'undefined' &&
    navigator.mediaDevices?.getUserMedia
  ) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: BlobPart[] = [];
      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) {
          chunks.push(ev.data);
        }
      };
      recorder.start();
      onStatus?.('Codex Audio (gpt-4o-mini-transcribe) recording…');

      return {
        stop: async () => {
          await new Promise<void>((resolve) => {
            recorder.onstop = () => resolve();
            if (recorder.state !== 'inactive') {
              recorder.stop();
            } else {
              resolve();
            }
          });
          stream.getTracks().forEach((t) => t.stop());

          const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          const form = new FormData();
          form.append('file', blob, 'dictation.webm');
          form.append('model', 'gpt-4o-mini-transcribe');
          form.append('prompt', DCC_VOCAB_PROMPT);

          try {
            const resp = await fetch('https://api.openai.com/v1/audio/transcriptions', {
              method: 'POST',
              headers: { Authorization: `Bearer ${openAiApiKey.trim()}` },
              body: form,
            });
            if (resp.ok) {
              const json = (await resp.json()) as { text?: string };
              if (json.text?.trim()) {
                onFinal(json.text.trim());
                return;
              }
            }
            onStatus?.(`OpenAI transcription HTTP ${resp.status}`);
          } catch {
            onStatus?.('OpenAI transcription endpoint unreachable.');
          }
        },
      };
    } catch {
      // Microphone blocked or unavailable; fall through to native WebSpeech if supported
    }
  }

  // Path 2: Native Web Speech API (zero-key local dictation)
  const SpeechCtor = findSpeechRecognition();
  if (SpeechCtor) {
    try {
      const rec = new SpeechCtor();
      rec.lang = localeToBcp47(locale);
      rec.interimResults = true;
      rec.continuous = true;
      let latest = '';
      let delivered = false;

      rec.onresult = (ev) => {
        let interim = '';
        let finalChunk = '';
        for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
          const item = ev.results[i];
          if (item.isFinal) {
            finalChunk += item[0].transcript;
          } else {
            interim += item[0].transcript;
          }
        }
        if (finalChunk) {
          latest = `${latest}${finalChunk}`.trim();
          onPartial(latest);
        } else if (interim) {
          onPartial(`${latest} ${interim}`.trim());
        }
      };

      rec.onerror = (ev) => {
        if (ev?.error) {
          onStatus?.(`Speech recognition error: ${ev.error}`);
        }
      };

      rec.onend = () => {
        if (!delivered && latest.trim()) {
          delivered = true;
          onFinal(latest.trim());
        }
      };

      rec.start();
      onStatus?.(
        engine === 'codex-openai'
          ? 'Codex local speech bridge listening…'
          : 'System WebSpeech listening…',
      );

      return {
        stop: async () => {
          rec.stop();
          if (!delivered && latest.trim()) {
            delivered = true;
            onFinal(latest.trim());
          }
        },
      };
    } catch {
      // Fall through to unavailable notice
    }
  }

  onStatus?.('Speech recognition unavailable: connect a microphone or configure OpenAI Audio key.');
  return {
    stop: async () => {},
  };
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
