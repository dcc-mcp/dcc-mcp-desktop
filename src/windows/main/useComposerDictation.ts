import { useEffect, useRef, useState } from 'react';
import { startVoiceDictation, type DictationFinalMeta, type DictationSession } from '../../api/voiceClient';
import { playUiSound } from '../../lib/uiSounds';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { appendTranscript } from './cuemesh/speechRecognition';

interface Recording {
  controller: AbortController;
  unsubscribe: () => void;
  session?: DictationSession;
  finishing: boolean;
}

/** Partial hypotheses belong to the input, never to the saved or sendable draft. */
export function useComposerDictation(instanceHint: string) {
  const current = useRef<Recording | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function release(record: Recording, unmount = false) {
    if (current.current !== record) return;
    current.current = null;
    record.unsubscribe();
    record.controller.abort();
    if (!unmount) setPreview(null);
    useWorkbenchStore.getState().setVoiceListening(false);
  }

  useEffect(() => () => {
    if (current.current) release(current.current, true);
  }, []);

  function cancel() {
    if (!current.current) return false;
    release(current.current);
    return true;
  }

  async function finish(record: Recording) {
    if (record.finishing) return;
    record.finishing = true;
    playUiSound('mic-off');
    if (!record.session) {
      release(record);
      return;
    }
    useWorkbenchStore.getState().setVoiceListening(false);
    try {
      await record.session.stop();
    } catch {
      // Failed capture leaves the original draft intact.
    } finally {
      release(record);
    }
  }

  async function toggle() {
    if (current.current && !current.current.finishing) return finish(current.current);
    cancel();
    setError(null);
    const { activeThreadId, activeAgentId, composerText, composerRevision, voiceEngine, locale, openAiApiKey, threads } =
      useWorkbenchStore.getState();
    const sessionId = threads.find((thread) => thread.id === activeThreadId)?.cuemeshSessionId;
    const record: Recording = {
      controller: new AbortController(),
      finishing: false,
      // Invalidate synchronously even when A -> B -> A happens between React renders.
      unsubscribe: useWorkbenchStore.subscribe((next, previous) => {
        if (next.activeThreadId !== activeThreadId || next.activeAgentId !== activeAgentId ||
            next.voiceEngine !== voiceEngine || next.openAiApiKey !== openAiApiKey ||
            (next.threads !== previous.threads &&
              next.threads.find((thread) => thread.id === activeThreadId)?.cuemeshSessionId !== sessionId) ||
            next.composerText !== composerText ||
            (activeThreadId && next.composerRevision[activeThreadId] !== composerRevision[activeThreadId])) {
          release(record);
        }
      }),
    };
    current.current = record;
    playUiSound('mic-on');
    useWorkbenchStore.getState().setVoiceListening(true);
    const onFinal = (text: string, meta?: DictationFinalMeta) => {
      if (current.current !== record) return;
      const state = useWorkbenchStore.getState();
      if (text.trim()) {
        state.setComposerText(appendTranscript(composerText, text), {
          inputModality: 'voice_dictation',
          provider: meta?.provider ?? voiceEngine,
          locale: meta?.locale ?? locale,
          possibleHomophones: true,
        });
      }
      release(record);
    };
    try {
      record.session = await startVoiceDictation({
        engine: voiceEngine, locale, openAiApiKey, instanceHint, signal: record.controller.signal,
        onStatus: (message) => {
          if (/unavailable|error|无法|不可用|no recognizer|no audio|permission/i.test(message)) {
            setError(message);
          }
        },
        onPartial: (text) => {
          if (current.current === record) setPreview(appendTranscript(composerText, text));
        },
        onFinal,
      });
    } catch {
      setError('语音转文字不可用，请检查麦克风权限或在设置中配置语音引擎。');
      release(record);
    }
  }

  function readyToSubmit(threadId: string | null, text: string) {
    const state = useWorkbenchStore.getState();
    if (state.activeThreadId !== threadId || state.composerText !== text) return false;
    if (current.current) {
      void finish(current.current);
      return false;
    }
    return true;
  }

  return { preview, error, cancel, toggle, readyToSubmit };
}
