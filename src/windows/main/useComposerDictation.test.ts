import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient, type CueMeshRawSession } from '../../api/cuemeshClient';
import { isLocalVoiceReady, transcribeBlobViaLocalVoice } from '../../api/localVoiceClient';
import { useLinkedInput } from '../../platform/linkedInput.js';
import { publishedCatalog } from '../../stores/modelCatalog.fixture';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { useComposerDictation } from './useComposerDictation';

vi.mock('../../lib/uiSounds', () => ({ playUiSound: vi.fn() }));
vi.mock('../../platform/linkedInput.js', async load => ({
  ...await load<typeof import('../../platform/linkedInput.js')>(), useLinkedInput: vi.fn(),
}));
vi.mock('../../api/localVoiceClient', () => ({
  isLocalVoiceReady: vi.fn(), transcribeBlobViaLocalVoice: vi.fn(),
}));
const native = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn(), unlisten: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke, isTauri: () => false }));
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen }));

const initial = useWorkbenchStore.getState();
const external = useExternalSessionsStore.getState();
const state = useWorkbenchStore.getState;
const agent = 'fixture';
const sessionId = 'ses_qa';
let view: ReturnType<typeof create>;
let dictation: ReturnType<typeof useComposerDictation>;
let assignSession: () => void;
let opening: Promise<string | null>;
let emit: (kind: string, text?: string) => void;

function Probe() {
  dictation = useComposerDictation(agent);
  return null;
}

async function materialize() {
  await act(async () => {
    assignSession();
    await opening;
  });
  expect(state().activeThreadId).toBe(sessionId);
  expect(cuemeshClient.createSession).toHaveBeenCalledOnce();
}

async function listen() {
  await act(async () => { await dictation.toggle(); });
  expect(state().voiceListening).toBe(true);
}

function expectCommitted(provider: string) {
  expect(state().composerText).toBe('Draft Q A replay');
  expect(state().draftsByThreadId[sessionId]).toBe('Draft Q A replay');
  // One original edit and exactly one committed dictation, across the ID change.
  expect(state().composerRevision[sessionId]).toBe(2);
  expect(state().composerVoiceMeta).toMatchObject({ inputModality: 'voice_dictation', provider });
  expect(state().voiceListening).toBe(false);
  expect(dictation.preview).toBeNull();
  expect(dictation.readyToSubmit(sessionId, 'Draft')).toBe(false);
  expect(dictation.readyToSubmit(sessionId, state().composerText)).toBe(true);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {}, setTimeout: globalThis.setTimeout });
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected request'); }));
  vi.spyOn(cuemeshClient, 'discoverModelCatalog').mockResolvedValue(publishedCatalog());
  vi.spyOn(cuemeshClient, 'createSession').mockImplementation(() => new Promise<CueMeshRawSession>(resolve => {
    assignSession = () => resolve({ id: sessionId, agent_id: agent, updated_at: '' });
  }));
  let id: string;
  native.invoke.mockImplementation(async (command, args) => {
    if (command === 'start_native_voice') id = args.sessionId;
  });
  native.listen.mockImplementation(async (_, callback) => {
    emit = (kind, text = '') => callback({ payload: { session_id: id, kind, text } });
    return native.unlisten;
  });
  useWorkbenchStore.setState({
    activeThreadId: null, activeAgentId: agent, threads: [], railView: 'home', workspaceMode: 'muse',
    bootstrapPhase: 'ready', cuemeshOnline: true, voiceEngine: 'codex-openai', openAiApiKey: '',
    voiceListening: false, composerText: '', composerVoiceMeta: null, draftsByThreadId: {},
    voiceDraftsByThreadId: {}, composerRevision: {},
  });
  opening = state().createNewThread(agent);
  state().setComposerText('Draft');
  act(() => { view = create(createElement(Probe)); });
});

afterEach(async () => {
  act(() => { view.unmount(); });
  assignSession();
  await opening;
  useWorkbenchStore.setState(initial, true);
  useExternalSessionsStore.setState(external, true);
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe('linked workbench dictation', () => {
  type Client = NonNullable<ReturnType<typeof useLinkedInput>>;
  const start = vi.fn<Client['startDictation']>();
  const microphone = vi.fn();
  const options = (): Parameters<Client['startDictation']>[0] => start.mock.lastCall![0] as Parameters<Client['startDictation']>[0];
  function connect(languages: Client['capabilities']['languages']) {
    Object.assign(window, { parent: {} });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: microphone } });
    vi.mocked(useLinkedInput).mockReturnValue({
      capabilities: { folder: false, languages }, pickFolder: vi.fn(), startDictation: start,
    });
    start.mockReturnValue({ stop: vi.fn(async () => {}) });
    useWorkbenchStore.setState({ locale: 'zh-CN' });
    act(() => { view.update(createElement(Probe)); });
  }

  it('does not start any recorder before an explicit action or when no language is supported', async () => {
    connect([]);
    expect(dictation.available).toBe(false);
    await act(async () => { await dictation.toggle(); });
    expect(state().voiceListening).toBe(false);
    expect(start).not.toHaveBeenCalled();
    expect(microphone).not.toHaveBeenCalled();
    expect(native.invoke).not.toHaveBeenCalled();
  });

  it('uses only advertised Windows speech, previews without saving, and commits once to the same draft', async () => {
    connect(['en-US', 'zh-CN']);
    expect(dictation.available).toBe(true);
    expect(start).not.toHaveBeenCalled();
    await listen();
    const recording = options();
    expect(recording.language).toBe('zh-CN');
    expect(recording).not.toHaveProperty('sessionId');
    expect(recording).not.toHaveProperty('openAiApiKey');
    act(() => recording.onPreview('Q', 'A'));
    expect(dictation.preview).toBe('Draft Q A');
    expect(state().composerText).toBe('Draft');
    act(() => { recording.onFinal('Q A'); recording.onFinal('late'); });
    expect(state().composerText).toBe('Draft Q A');
    expect(state().composerVoiceMeta).toMatchObject({ provider: 'windows-speech', locale: 'zh-CN' });
    expect(state().voiceListening).toBe(false);
    expect(microphone).not.toHaveBeenCalled();
    expect(native.invoke).not.toHaveBeenCalled();
  });

  it.each(['draft', 'edit', 'cancel', 'disconnect'])('rejects late results after %s', async cause => {
    connect(['en-US']);
    await listen();
    const recording = options();
    expect(recording.language).toBe('en-US');
    act(() => {
      recording.onPreview('', 'provisional');
      if (cause === 'draft') useWorkbenchStore.setState({ draftGeneration: state().draftGeneration + 1 });
      if (cause === 'edit') state().setComposerText('Edited');
      if (cause === 'cancel') dictation.cancel();
      if (cause === 'disconnect') recording.onCancel();
      recording.onFinal('stale');
    });
    expect(recording.signal.aborted).toBe(true);
    expect(state().voiceListening).toBe(false);
    expect(dictation.preview).toBeNull();
    expect(state().composerText).toBe(cause === 'edit' ? 'Edited' : 'Draft');
    expect(state().composerVoiceMeta).toBeNull();
  });

  it('reports native recognition errors and ignores stale errors after cancellation', async () => {
    connect(['en-US']);
    await listen();
    const recording = options();
    act(() => { recording.onError('permission_denied'); });
    expect(dictation.error).toBeTruthy();
    expect(state().voiceListening).toBe(false);
    expect(state().composerText).toBe('Draft');
    act(() => { recording.onError('unavailable'); });
    expect(state().voiceListening).toBe(false);
  });
});

describe('dictation while Muse assigns the new conversation ID', () => {
  it.each(['listening', 'finishing'])('keeps native interim text and commits once when %s', async phase => {
    await listen();
    act(() => { emit('ready'); emit('interim', 'Q A'); });
    expect(dictation.preview).toBe('Draft Q A');
    if (phase === 'finishing') act(() => { expect(dictation.readyToSubmit(state().activeThreadId, 'Draft')).toBe(false); });
    await materialize();
    expect(dictation.preview).toBe('Draft Q A');
    expect(state().voiceListening).toBe(phase === 'listening');
    expect(state().composerText).toBe('Draft');
    expect(state().draftsByThreadId[sessionId]).toBe('Draft');
    expect(state().composerRevision[sessionId]).toBe(1);
    await act(async () => {
      if (phase === 'listening') expect(dictation.readyToSubmit(sessionId, 'Draft')).toBe(false);
      emit('final', 'Q A replay');
      expect(state().composerText).toBe('Draft');
      emit('ended'); emit('ended'); emit('final', 'late');
    });
    expect(native.invoke.mock.calls.map(([cmd]) => cmd)).toEqual(['start_native_voice', 'finish_native_voice']);
    expectCommitted('windows-speech');
  });

  it('keeps Web Speech corrections until end', async () => {
    let recognition!: WebSpeech;
    class WebSpeech {
      constructor() { recognition = this; }
      onresult!: (event: { resultIndex: number; results: { isFinal: boolean; 0: { transcript: string } }[] }) => void;
      onend!: () => void;
      start() {}
      stop() {}
      abort = vi.fn();
    }
    Object.assign(window, { SpeechRecognition: WebSpeech });
    useWorkbenchStore.setState({ voiceEngine: 'webspeech' });
    await listen();
    const result = (transcript: string, isFinal: boolean) =>
      recognition.onresult({ resultIndex: 0, results: [{ isFinal, 0: { transcript } }] });
    act(() => result('Q A', false));
    await materialize();
    expect(recognition.abort).not.toHaveBeenCalled();
    expect(dictation.preview).toBe('Draft Q A');
    await act(async () => {
      const stop = dictation.toggle();
      result('Q A replay', true);
      expect(state().composerText).toBe('Draft');
      recognition.onend();
      await stop;
    });
    expectCommitted('webspeech');
  });

  it('keeps the offline recorder and releases the track once', async () => {
    const stop = vi.fn();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) } });
    vi.stubGlobal('MediaRecorder', class {
      state = 'inactive';
      onstop?: () => void;
      ondataavailable?: (event: { data: Blob }) => void;
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['synthetic']) });
        this.onstop?.();
      }
    });
    vi.mocked(isLocalVoiceReady).mockResolvedValue(true);
    vi.mocked(transcribeBlobViaLocalVoice).mockResolvedValue({
      text: 'Q A replay', provider: 'local-whisper', filteredSilence: false,
    });
    await listen();
    await materialize();
    expect(stop).not.toHaveBeenCalled();
    await act(async () => { await dictation.toggle(); });
    expect(stop).toHaveBeenCalledOnce();
    expect(transcribeBlobViaLocalVoice).toHaveBeenCalledOnce();
    expectCommitted('local-whisper');
  });

  it.each(['missing', 'stale', 'wrong target', 'existing thread', 'occupied draft', 'changed text', 'changed revision', 'changed voice'])(
    'rejects a same-agent replacement with a %s draft mapping', async reason => {
      const from = state().activeThreadId!;
      const replacement = {
        ...state().threads[0], id: sessionId, cuemeshSessionId: sessionId, isDraft: false,
      };
      if (reason === 'existing thread') useWorkbenchStore.setState({ threads: [...state().threads, replacement] });
      if (reason === 'occupied draft') {
        useWorkbenchStore.setState({ draftsByThreadId: { ...state().draftsByThreadId, [sessionId]: 'Draft' } });
      }
      if (reason === 'stale') useExternalSessionsStore.getState().migrateExternalRefDraftKey(from, sessionId);
      await listen();
      await act(async () => {
        emit('interim', 'provisional');
        useWorkbenchStore.setState({
          threads: [replacement], activeThreadId: sessionId,
          draftsByThreadId: { [sessionId]: reason === 'changed text' ? 'Another draft' : 'Draft' },
          composerRevision: { [sessionId]: reason === 'changed revision' ? 2 : 1 },
          voiceDraftsByThreadId: reason === 'changed voice'
            ? { [sessionId]: { inputModality: 'voice_dictation', possibleHomophones: true } } : {},
        });
        if (reason !== 'missing' && reason !== 'stale') {
          useExternalSessionsStore.getState().migrateExternalRefDraftKey(from, reason === 'wrong target' ? 'other' : sessionId);
        }
        emit('final', 'late'); emit('ended');
      });
      expect(state().voiceListening).toBe(false);
      expect(dictation.preview).toBeNull();
      expect(state().composerText).toBe('Draft');
      expect(state().composerVoiceMeta).toBeNull();
    },
  );

  it('revokes an unconfirmed replacement even when the recognizer stays silent', async () => {
    await listen();
    await act(async () => {
      const replacement = { ...state().threads[0], id: sessionId, cuemeshSessionId: sessionId, isDraft: false };
      useWorkbenchStore.setState({ threads: [replacement], activeThreadId: sessionId,
        draftsByThreadId: { [sessionId]: 'Draft' }, composerRevision: { [sessionId]: 1 } });
    });
    expect(state().voiceListening).toBe(false);
    expect(native.invoke.mock.calls.map(([cmd]) => cmd)).toEqual(['start_native_voice', 'cancel_native_voice']);
  });

  it('checks the current owner if an earlier subscriber delivers a final during navigation', async () => {
    const unsubscribe = useWorkbenchStore.subscribe((next, previous) => {
      if (next.activeThreadId === 'other' && previous.activeThreadId === sessionId) {
        emit('final', 'wrong draft');
        emit('ended');
      }
    });
    try {
      await listen();
      await materialize();
      act(() => {
        const other = { ...state().threads[0], id: 'other', cuemeshSessionId: 'other' };
        useWorkbenchStore.setState({ threads: [other, ...state().threads], activeThreadId: other.id });
      });
      expect(state().draftsByThreadId.other).toBeUndefined();
      expect(state().composerText).toBe('Draft');
      expect(state().voiceListening).toBe(false);
    } finally {
      unsubscribe();
    }
  });

  it('drops a callback after an account change without waiting for a store update', async () => {
    await listen();
    act(() => {
      vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(999);
      emit('final', 'late'); emit('ended');
    });
    expect(state().composerText).toBe('Draft');
    expect(state().composerVoiceMeta).toBeNull();
    expect(state().voiceListening).toBe(false);
  });

  it.each(['thread', 'agent', 'route', 'workspace', 'edit', 'account', 'session', 'owner'])(
    'rejects a trailing native final after a real %s change', async change => {
      await listen();
      act(() => { emit('ready'); emit('interim', 'Q A'); });
      await materialize();
      expect(state().voiceListening).toBe(true);
      act(() => {
        if (change === 'thread') {
          useWorkbenchStore.setState({ activeThreadId: 'elsewhere' });
          useWorkbenchStore.setState({ activeThreadId: sessionId });
        }
        if (change === 'agent') useWorkbenchStore.setState({ activeAgentId: 'other' });
        if (change === 'route') useWorkbenchStore.setState({ railView: 'plugins' });
        if (change === 'workspace') useWorkbenchStore.setState({ workspaceMode: 'studio' });
        if (change === 'edit') state().setComposerText('Draft');
        if (change === 'account') vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(999);
        if (change === 'owner') useWorkbenchStore.setState({ threads: [{ ...state().threads[0], agentId: 'other' }] });
        if (change === 'session') useWorkbenchStore.setState({
          threads: [{ ...state().threads[0], cuemeshSessionId: 'replacement' }],
        });
        emit('final', 'late'); emit('ended');
      });
      expect(state().composerText).toBe('Draft');
      expect(state().composerVoiceMeta).toBeNull();
      expect(state().voiceListening).toBe(false);
      expect(dictation.preview).toBeNull();
    },
  );
});
