import { useEffect, useRef, useState } from 'react';
import { cuemeshClient } from '../../api/cuemeshClient';
import { startVoiceDictation, type DictationFinalMeta, type DictationSession } from '../../api/voiceClient';
import { isDraftThreadId } from '../../lib/threadLifecycle';
import { playUiSound } from '../../lib/uiSounds';
import { requiresLinkedInput, useLinkedInput } from '../../platform/linkedInput.js';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { useWorkbenchStore, type WorkbenchState } from '../../stores/useWorkbenchStore';
import { appendTranscript, nativeRecognitionError } from './cuemesh/speechRecognition';

interface Recording {
  controller: AbortController;
  unsubscribe: () => void;
  session?: DictationSession;
  finishing: boolean;
}

/** Only the replacement of a local draft by a new session can retain a recording. */
function canAssignSession(previous: WorkbenchState, next: WorkbenchState) {
  const from = previous.activeThreadId;
  const to = next.activeThreadId;
  if (!from || !to || !isDraftThreadId(from) || isDraftThreadId(to)) return false;
  const draft = previous.threads.find(thread => thread.id === from);
  const session = next.threads.find(thread => thread.id === to);
  // Session creation moves the existing input. Never adopt a different
  // editor's text or a previously occupied destination, even on the same agent.
  const moved = (before: Record<string, unknown>, after: Record<string, unknown>) =>
    !Object.hasOwn(before, to) && !Object.hasOwn(after, from) && before[from] === after[to];
  return draft?.isDraft && draft.cuemeshSessionId === from && draft.agentId === next.activeAgentId &&
    session?.isDraft === false && session.cuemeshSessionId === to && session.agentId === draft.agentId &&
    !previous.threads.some(thread => thread.id === to || thread.cuemeshSessionId === to) &&
    !next.threads.some(thread => thread.id === from) &&
    moved(previous.composerRevision, next.composerRevision) &&
    moved(previous.draftsByThreadId, next.draftsByThreadId) &&
    moved(previous.voiceDraftsByThreadId, next.voiceDraftsByThreadId) &&
    !useExternalSessionsStore.getState().draftKeyAliases[from];
}

/** Partial hypotheses belong to the input, never to the saved or sendable draft. */
export function useComposerDictation(instanceHint: string) {
  const input = useLinkedInput();
  const linked = requiresLinkedInput();
  const available = !linked || !!input?.capabilities.languages.length;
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
    if (!available || linked !== requiresLinkedInput() || (linked && current.current?.finishing)) return;
    cancel();
    setError(null);
    const snapshot = useWorkbenchStore.getState();
    const {
      activeThreadId, activeAgentId, railView, workspaceMode, composerText, composerRevision,
      voiceEngine, locale, threads, draftGeneration,
    } = snapshot;
    const openAiApiKey = linked ? undefined : snapshot.openAiApiKey;
    const connection = cuemeshClient.getConnectionRevision();
    const origin = threads.find(thread => thread.id === activeThreadId);
    let threadId = activeThreadId;

    function sameInput(state: WorkbenchState, key = threadId) {
      const sameVoice = linked ? state.draftGeneration === draftGeneration && state.locale === locale
        : state.voiceEngine === voiceEngine && state.openAiApiKey === openAiApiKey;
      return cuemeshClient.getConnectionRevision() === connection && state.activeAgentId === activeAgentId &&
        sameVoice && state.railView === railView && state.workspaceMode === workspaceMode &&
        state.composerText === composerText &&
        (!key || (!!activeThreadId && state.composerRevision[key] === composerRevision[activeThreadId]));
    }

    function sameThread(state: WorkbenchState) {
      const thread = state.threads.find(item => item.id === threadId);
      const sessionId = threadId === activeThreadId ? origin?.cuemeshSessionId : threadId;
      return state.activeThreadId === threadId && thread?.cuemeshSessionId === sessionId &&
        thread?.agentId === origin?.agentId;
    }

    function validateOwner() {
      if (current.current !== record) return false;
      // A callback can arrive from an earlier subscriber before our listener runs.
      const state = useWorkbenchStore.getState();
      const confirmed = threadId === activeThreadId ||
        (activeThreadId && useExternalSessionsStore.getState().draftKeyAliases[activeThreadId] === threadId);
      if (confirmed && sameInput(state) && sameThread(state)) return true;
      release(record);
      return false;
    }

    const record: Recording = {
      controller: new AbortController(),
      finishing: false,
      // Invalidate synchronously even when A -> B -> A happens between React renders.
      unsubscribe: useWorkbenchStore.subscribe((next, previous) => {
        if (next.activeThreadId !== threadId) {
          if (threadId !== activeThreadId || previous.activeThreadId !== threadId || !sameInput(previous) ||
              !canAssignSession(previous, next) || !sameInput(next, next.activeThreadId)) {
            return release(record);
          }
          threadId = next.activeThreadId;
          // materializeDraftThread publishes the exact draft alias just after this store update.
          // Check it before accepting any callback, and revoke even if no more events arrive.
          queueMicrotask(validateOwner);
        } else if (!sameInput(next) || (next.threads !== previous.threads && !sameThread(next))) {
          release(record);
        }
      }),
    };
    current.current = record;
    playUiSound('mic-on');
    useWorkbenchStore.getState().setVoiceListening(true);
    const onFinal = (text: string, meta?: DictationFinalMeta) => {
      if (!validateOwner()) return;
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
      if (linked) {
        if (!input) return release(record);
        const languages = input.capabilities.languages;
        const language = languages.find(item => item === locale) ?? languages[0];
        record.session = input.startDictation({
          language, signal: record.controller.signal,
          onPreview: (text, partial) => {
            if (validateOwner()) setPreview(appendTranscript(composerText, appendTranscript(text, partial)));
          },
          onFinal: text => onFinal(text, { provider: 'windows-speech', source: 'local_voice', locale: language }),
          onCancel: () => release(record),
          onError: code => {
            if (!validateOwner()) return;
            setError(nativeRecognitionError(code));
            release(record);
          },
        });
        return;
      }
      record.session = await startVoiceDictation({
        engine: voiceEngine, locale, openAiApiKey, instanceHint, signal: record.controller.signal,
        onStatus: (message) => {
          if (!validateOwner()) return;
          if (/unavailable|error|无法|不可用|no recognizer|no audio|permission/i.test(message)) {
            setError(message);
          }
        },
        onPartial: (text) => {
          if (validateOwner()) setPreview(appendTranscript(composerText, text));
        },
        onFinal,
      });
    } catch {
      if (!validateOwner()) return;
      setError(linked ? nativeRecognitionError('unavailable') : '语音转文字不可用，请检查麦克风权限或在设置中配置语音引擎。');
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

  return { available, linked, preview, error, cancel, toggle, readyToSubmit };
}
