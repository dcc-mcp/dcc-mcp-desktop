import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { cuemeshClient } from '../../api/cuemeshClient';
import { CueMeshLiveError, type CueMeshLiveOptionsReceipt, type subscribeCueMeshLiveEvents } from '../../api/liveCallClient';
import type { DataChannelLike } from '@dcc-mcp/live-call/peer';
import { createLiveOptionSync } from '../../stores/liveCallOptions';
import { configureLiveCallTransportForTest, useLiveCallStore } from '../../stores/useLiveCallStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { bindLiveChatModels, liveCallControls, liveChatOptions } from './liveCallControls';

const initialCall = useLiveCallStore.getState();
const initialChat = useWorkbenchStore.getState();
const sessionId = 'one';
const agentId = 'fixture';
const callId = 'call-one';
const choices = ['small', 'large'].map(value => ({ value, label: value.toUpperCase() }));
const catalog = {
  ...initialChat.modelCatalog, source: 'acp_options' as const,
  modelConfigId: 'model-id', models: choices, currentModel: 'small',
};
const controls = () => liveCallControls(useWorkbenchStore.getState(), useLiveCallStore.getState()).props;
let unbind: () => void;

function setup(perTurn = false) {
  let live = 'small';
  let effective = 'small';
  let lastSeq = 1;
  let modelRevision = 0;
  const state = useLiveCallStore.getState;
  const snapshot = () => ({
    callId, sessionId, agentId, model: live, lastSeq, ...(perTurn && { modelRevision }),
  });
  const read = vi.fn<() => Promise<CueMeshLiveOptionsReceipt>>(async () => snapshot());
  const patch = vi.fn(async ({ model, expectedModelRevision }: { model?: string | null; expectedModelRevision?: number }) => {
    if (perTurn) {
      expect(expectedModelRevision).toBe(modelRevision);
      modelRevision++;
    }
    if (model) live = model;
    lastSeq++;
    return snapshot();
  });
  const api = vi.spyOn(cuemeshClient, 'requestAcpOptions').mockImplementation(async <T>(op: Parameters<typeof cuemeshClient.requestAcpOptions>[0]) => {
    expect(op.session_id).toBe(sessionId);
    if (op.kind === 'set_session_acp_option') {
      expect(op.config_id).toBe(catalog.modelConfigId);
      effective = op.value;
    }
    return { configOptions: [{ id: catalog.modelConfigId, category: 'model', currentValue: effective, options: choices }] } as T;
  });
  const sync = createLiveOptionSync({
    callId, sessionId, agentId, current: () => state().activeSessionId === sessionId,
    state, publish: useLiveCallStore.setState, signal: new AbortController().signal,
    ...(perTurn && { modelRevision }), read, patch, terminal: () => false,
  });
  useWorkbenchStore.setState({
    activeThreadId: sessionId, activeAgentId: agentId, modelCatalog: catalog,
    cuemeshRuntimes: [{ agent_id: agentId, entrypoints: { acp: { protocol: 'codex-app-server' } } }],
    threads: ['one', 'two'].map(id => ({
      id, cuemeshSessionId: id, agentId, title: id, updatedAt: '', turns: [], running: false, eventCursor: 0,
    })),
  });
  useLiveCallStore.setState({
    activeAgentId: agentId, activeSessionId: sessionId, phase: 'live', activeModel: 'small', syncRunOptions: sync.sync,
    liveModelRevision: perTurn ? 0 : null,
  });
  unbind = bindLiveChatModels();
  return {
    state, api, patch, sync, read, effective: () => effective,
    puts: () => api.mock.calls.filter(([op]) => op.kind === 'set_session_acp_option'),
  };
}

afterEach(() => {
  unbind?.();
  useLiveCallStore.setState(initialCall, true);
  useWorkbenchStore.setState(initialChat, true);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('session-scoped live execution model binding', () => {
  it('uses the call revision without requiring a legacy ACP picker id', async () => {
    const f = setup(true);
    useWorkbenchStore.setState({ modelCatalog: { ...catalog, modelConfigId: undefined } });
    expect(controls().modelUnavailable).toBeNull();
    controls().onSelectModel('large');
    await vi.waitFor(() => expect(f.state().activeModel).toBe('large'));
    expect(f.patch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: 'large', expectedModelRevision: 0 }));
    expect(f.api).not.toHaveBeenCalled();
  });

  it('retires an attached session picker when a later receipt enables call-scoped switching', async () => {
    const f = setup();
    await vi.waitFor(() => expect(f.state().modelFeedback).toBeNull());
    const owner = { callId, sessionId, agentId };
    f.sync.event({ seq: 2, event: 'live.options.updated', data: { ...owner, model: 'small', modelRevision: 0 } });
    expect(f.state().liveModelRevision).toBe(0);
    f.patch.mockResolvedValueOnce({ ...owner, model: 'large', modelRevision: 1, lastSeq: 3 });
    controls().onSelectModel('large');
    expect(f.patch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expectedModelRevision: 0 }));
    await vi.waitFor(() => expect(f.state().activeModel).toBe('large'));
    expect(f.puts()).toHaveLength(0);
  });

  it('offers the same distinct, usable model IDs at dial and while connected', () => {
    setup(true);
    useWorkbenchStore.setState({ modelCatalog: {
      ...catalog, models: [...choices, choices[0], { value: ' ', label: 'Empty' },
        { value: 'x'.repeat(129), label: 'Too long' }, { value: 'claude-opus', label: 'Other engine' }],
    } });
    expect(controls().choices.filter(choice => !choice.disabled).map(choice => choice.value)).toEqual(['small', 'large']);
    expect(liveChatOptions(sessionId).callModels).toEqual(choices);
  });

  it.each(['thread', 'catalog', 'audio', 'revision'])('rejects stale run-option picks after a %s change', change => {
    const f = setup(true);
    useWorkbenchStore.setState({ modelCatalog: { ...catalog, source: 'run_options' } });
    const pick = controls().onSelectModel;
    if (change === 'thread') useWorkbenchStore.setState({ activeThreadId: 'two' });
    if (change === 'catalog') useWorkbenchStore.setState({ modelCatalog: { ...catalog, models: [...choices] } });
    if (change === 'audio') useLiveCallStore.setState({ audioStream: {} as MediaStream });
    if (change === 'revision') useLiveCallStore.setState({ liveModelRevision: 3 });
    pick('large');
    expect(f.patch).not.toHaveBeenCalled();
    expect(f.api).not.toHaveBeenCalled();
  });

  it('uses the admitted connection for model changes, resume and provider controls', async () => {
    const state = useLiveCallStore.getState;
    const connection = { origin: cuemeshClient.getBaseUrl(), sameAccount: () => true };
    const owner = { callId, sessionId, agentId };
    const switched = { ...owner, model: 'large', modelRevision: 1 };
    const channel: DataChannelLike = {
      readyState: 'open', onmessage: null, onopen: null, send: vi.fn(), close: vi.fn(),
    };
    const subscribe = vi.fn<typeof subscribeCueMeshLiveEvents>().mockReturnValue(vi.fn());
    const patch = vi.fn().mockResolvedValue(switched);
    const read = vi.fn().mockResolvedValue({ ...switched, lastSeq: 3 });
    const acp = vi.spyOn(cuemeshClient, 'requestAcpOptions').mockRejectedValue(new Error('Unexpected ACP request'));
    configureLiveCallTransportForTest({
      voiceDeps: {
        getUserMedia: async () => ({ getAudioTracks: () => [{ enabled: true, stop: vi.fn() }] }),
        createPeerConnection: () => ({
          connectionState: 'connected', iceGatheringState: 'complete', localDescription: null,
          createOffer: async () => ({ sdp: 'fixture-offer' }),
          setLocalDescription: async () => {}, setRemoteDescription: async () => {},
          createDataChannel: () => channel, addTrack: vi.fn(), close: vi.fn(),
        }),
      },
      startLiveSession: async () => ({ ...owner, connection, model: 'small', modelRevision: 0, provider: 'codex',
        voice: 'fixture', sdp: 'fixture-answer', eventsUrl: '/events' }),
      getLiveConfig: async () => null, getLiveSession: read, updateLiveSession: patch,
      subscribeLiveEvents: subscribe, deleteLiveSession: async () => {},
      postLiveUtterance: async () => ({ accepted: true, control: 'model', model: 'small', modelRevision: 2 }),
    });
    useWorkbenchStore.setState({
      activeThreadId: sessionId, activeAgentId: agentId, modelCatalog: catalog,
      threads: [{ id: sessionId, cuemeshSessionId: sessionId, agentId, title: 'QA', updatedAt: '',
        turns: [], running: false, eventCursor: 0 }],
    });
    unbind = bindLiveChatModels();
    try {
      await state().toggleCall({ agentId, sessionId });
      controls().onSelectModel('large');
      await vi.waitFor(() => expect(state().activeModel).toBe('large'));
      expect(patch).toHaveBeenCalledExactlyOnceWith(callId,
        expect.objectContaining({ model: 'large', expectedModelRevision: 0 }), connection);
      expect(read).not.toHaveBeenCalled();
      const [, emit, options] = subscribe.mock.calls[0];
      options?.onResume?.();
      await vi.waitFor(() => expect(read).toHaveBeenCalledExactlyOnceWith(callId, connection));
      emit({ seq: 4, event: 'live.run.model', data: {
        ...switched, sourceCallId: callId, runId: 'run', status: 'rejected', reportedModel: 'small',
      } });
      expect(state().modelFeedback).toBe('rejected');
      channel.onmessage?.({ data: JSON.stringify({ type: 'session.input_transcript.done', text: 'switch model to small' }) });
      emit({ seq: 5, event: 'live.options.updated', data: { ...owner, model: 'small', modelRevision: 2 } });
      await vi.waitFor(() => expect(state().phase).toBe('live'));
      expect(state().activeModel).toBe('small');
      expect(read).toHaveBeenCalledOnce();
      expect(patch).toHaveBeenCalledOnce();
      expect(acp).not.toHaveBeenCalled();
    } finally {
      await state().hangUp();
      configureLiveCallTransportForTest(null);
    }
  });

  it('updates the call and chat only after one explicit, verified ACP selection', async () => {
    const f = setup();
    const pick = controls().onSelectModel;
    pick('large');
    pick('large');
    expect(f.state()).toMatchObject({ activeModel: 'small', pendingModel: 'large' });
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('small');
    await vi.waitFor(() => expect(controls().modelValue).toBe('large'));
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('large');
    expect(f.effective()).toBe('large');
    expect(f.puts()).toHaveLength(1);
    expect(f.patch).toHaveBeenCalledOnce();
    expect(f.patch.mock.calls[0][0]).not.toHaveProperty('execution');
    useWorkbenchStore.setState({ activeThreadId: 'two', modelCatalog: { ...catalog, models: [...choices] } });
    expect(controls().modelUnavailable).toBe('conversation');
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('small');
    useWorkbenchStore.setState({ activeThreadId: 'one', modelCatalog: catalog });
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('large');
    await vi.waitFor(() => expect(f.state().modelFeedback).toBeNull());
    expect(f.puts()).toHaveLength(1);
  });

  it('uses the server revision and restores the saved selection after a call-scoped switch', async () => {
    const f = setup(true);
    const remember = vi.spyOn(cuemeshClient, 'rememberModelSelection');
    await vi.waitFor(() => expect(f.state().liveModelRevision).toBe(0));
    controls().onSelectModel('large');
    await vi.waitFor(() => expect(f.state().liveModelRevision).toBe(1));
    expect(f.state().activeModel).toBe('large');
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('large');
    expect(f.effective()).toBe('small');
    expect(f.patch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: 'large', expectedModelRevision: 0 }));
    expect(f.read).not.toHaveBeenCalled();
    expect(f.puts()).toHaveLength(0);
    expect(remember).not.toHaveBeenCalled();
    useLiveCallStore.setState({ activeSessionId: null, phase: 'idle' });
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('small');
  });

  it('keeps the current session model implicit for a session-only ACP agent', () => {
    const f = setup(true);
    useWorkbenchStore.setState({
      cuemeshRuntimes: [{ agent_id: agentId, entrypoints: { acp: { protocol: 'acp' } } }],
    });
    useLiveCallStore.setState({ activeModel: null, activeModelLabel: null });
    expect(liveChatOptions(sessionId)).toMatchObject({ model: null, effort: null });
    expect(controls().modelValue).toBe('small');
    expect(controls().modelUnavailable).toBe('unavailable');
    controls().onSelectModel('large');
    expect(f.patch).not.toHaveBeenCalled();
    expect(f.api).not.toHaveBeenCalled();
  });

  it('uses the admitted per-turn model when runtime discovery has not completed', async () => {
    const f = setup(true);
    useWorkbenchStore.setState({ cuemeshRuntimes: [] });
    expect(liveChatOptions(sessionId).model).toBeNull();
    expect(controls().modelUnavailable).toBeNull();
    controls().onSelectModel('large');
    await vi.waitFor(() => expect(f.state().activeModel).toBe('large'));
    expect(f.api).not.toHaveBeenCalled();
  });

  it('reconciles a conflict with one GET and never retries against the winning revision', async () => {
    const f = setup(true);
    f.patch.mockRejectedValueOnce(new CueMeshLiveError('model_revision_conflict', 'Conflict', 409));
    f.read.mockResolvedValueOnce({ callId, sessionId, agentId, model: 'small', modelRevision: 2, lastSeq: 4 });
    controls().onSelectModel('large');
    await vi.waitFor(() => expect(f.state().pendingModel).toBeNull());
    expect(f.state()).toMatchObject({ activeModel: 'small', liveModelRevision: 2, modelFeedback: 'rejected' });
    expect(f.patch).toHaveBeenCalledOnce();
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.api).not.toHaveBeenCalled();
  });

  it('retains runtime rejection from the timeout GET even if the live selection matches', async () => {
    vi.useFakeTimers();
    const f = setup(true);
    f.patch.mockReturnValueOnce(new Promise(() => {}));
    const selected = { callId, sessionId, modelRevision: 1, model: 'large' };
    f.read.mockResolvedValueOnce({
      ...selected, agentId, lastSeq: 6,
      lastModelReceipt: { ...selected, sourceCallId: callId, runId: 'run', reportedModel: 'small', status: 'rejected' },
    });
    controls().onSelectModel('large');
    await vi.advanceTimersByTimeAsync(8100);
    expect(f.read).not.toHaveBeenCalled();
    expect(f.state().pendingModel).toBe('large');
    await vi.advanceTimersByTimeAsync(12000);
    expect(f.state()).toMatchObject({ pendingModel: null, modelFeedback: 'rejected', liveModelRevision: 1 });
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.api).not.toHaveBeenCalled();
  });

  it('does not let delayed acknowledgements or replayed evidence overwrite the current call', async () => {
    const f = setup(true);
    let acknowledge!: () => void;
    f.patch.mockImplementationOnce(() => new Promise(resolve => {
      acknowledge = () => resolve({ callId, sessionId, agentId, model: 'large', modelRevision: 1, lastSeq: 2 });
    }));
    const current = { callId, sessionId, agentId };
    controls().onSelectModel('large');
    f.sync.event({ seq: 2, event: 'live.options.updated', data: { ...current, model: 'large', modelRevision: 1 } });
    f.sync.event({ seq: 3, event: 'live.options.updated', data: { ...current, model: 'small', modelRevision: 2 } });
    const evidence = { ...current, model: 'small', modelRevision: 2, sourceCallId: callId, runId: 'run',
      status: 'mismatch', reportedModel: 'large' };
    f.sync.event({ seq: 4, event: 'live.run.model', data: evidence });
    expect(f.state().modelFeedback).toBe('unconfirmed');
    f.sync.event({ seq: 5, event: 'live.run.model', data: { ...evidence, sourceCallId: 'previous', status: 'rejected' } });
    f.sync.event({ seq: 6, event: 'live.options.rejected', data: { ...evidence, modelRevision: 1, code: 'forbidden' } });
    acknowledge();
    await Promise.resolve();
    await Promise.resolve();
    expect(f.state()).toMatchObject({ activeModel: 'small', liveModelRevision: 2, modelFeedback: 'unconfirmed' });
    expect(f.read).not.toHaveBeenCalled();
    expect(f.puts()).toHaveLength(0);
    f.sync.event({ seq: 7, event: 'live.options.rejected', data: { ...current, model: 'small', modelRevision: 2, code: 'forbidden' } });
    expect(f.state().modelFeedback).toBe('denied');
  });

  it('reports a denied session write without publishing the live acknowledgement', async () => {
    const f = setup();
    await vi.waitFor(() => expect(f.state().modelFeedback).toBeNull());
    const original = f.api.getMockImplementation()!;
    f.api.mockImplementation(async <T>(op: Parameters<typeof cuemeshClient.requestAcpOptions>[0]) => {
      if (op.kind === 'set_session_acp_option') throw new Error('CueMesh HTTP 403 (fixture)');
      return original(op) as Promise<T>;
    });
    controls().onSelectModel('large');
    await vi.waitFor(() => expect(f.state().modelFeedback).toBe('denied'));
    expect(f.state()).toMatchObject({ activeModel: 'small', pendingModel: null });
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('small');
    expect(f.puts()).toHaveLength(1);
    expect(f.patch).toHaveBeenCalledOnce();
  });

  it.each(['thread', 'agent', 'runtime', 'config', 'connection', 'call'])(
    'ignores a stale selection after the %s changes', async change => {
      const f = setup();
      await vi.waitFor(() => expect(f.state().modelFeedback).toBeNull());
      const pick = controls().onSelectModel;
      if (change === 'thread') useWorkbenchStore.setState({ activeThreadId: 'two' });
      if (change === 'agent') useLiveCallStore.setState({ activeAgentId: 'other' });
      if (change === 'runtime') useWorkbenchStore.setState({ runtimeChangePending: true });
      if (change === 'config') useWorkbenchStore.setState({ modelCatalog: { ...catalog, modelConfigId: 'different' } });
      if (change === 'connection') vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(99);
      if (change === 'call') useLiveCallStore.setState({ audioStream: {} as MediaStream });
      pick('large');
      await Promise.resolve();
      expect(f.patch).not.toHaveBeenCalled();
      expect(f.puts()).toHaveLength(0);
      expect(f.state().pendingModel).toBeNull();
    },
  );

  it('does not infer write permission from an event or a rediscovered catalog', async () => {
    const f = setup();
    f.sync.event({ seq: 2, event: 'live.options.updated', data: { model: 'large' } });
    await vi.waitFor(() => expect(f.state().modelFeedback).toBe('unconfirmed'));
    expect(controls().modelValue).toBe('small');
    useWorkbenchStore.setState({ modelCatalog: { ...catalog, models: [...choices] } });
    await vi.waitFor(() => expect(f.state().modelFeedback).toBe('unconfirmed'));
    expect(f.puts()).toHaveLength(0);
    expect(f.patch).not.toHaveBeenCalled();
  });

  it('silently ignores live.transcript.ignored and renders code-specific feedback on live.transcript.rejected', async () => {
    const state = useLiveCallStore.getState;
    const owner = { callId, sessionId, agentId };
    const subscribe = vi.fn<typeof subscribeCueMeshLiveEvents>().mockReturnValue(vi.fn());
    const channel: DataChannelLike = {
      readyState: 'open', onmessage: null, onopen: null, send: vi.fn(), close: vi.fn(),
    };
    configureLiveCallTransportForTest({
      voiceDeps: {
        getUserMedia: async () => ({ getAudioTracks: () => [{ enabled: true, stop: vi.fn() }] }),
        createPeerConnection: () => ({
          connectionState: 'connected', iceGatheringState: 'complete', localDescription: null,
          createOffer: async () => ({ sdp: 'fixture-offer' }),
          setLocalDescription: async () => {}, setRemoteDescription: async () => {},
          createDataChannel: () => channel, addTrack: vi.fn(), close: vi.fn(),
        }),
      },
      startLiveSession: async () => ({
        ...owner, model: 'small', modelRevision: 0, provider: 'codex',
        voice: 'fixture', sdp: 'fixture-answer', eventsUrl: '/events',
      }),
      getLiveConfig: async () => null,
      getLiveSession: async () => ({ ...owner, model: 'small', modelRevision: 0 }),
      updateLiveSession: async () => ({ ...owner, model: 'small', modelRevision: 0 }),
      subscribeLiveEvents: subscribe,
      deleteLiveSession: async () => {},
      postLiveUtterance: async () => ({ accepted: true }),
    });
    try {
      await state().toggleCall({ agentId, sessionId });
      const [, emit] = subscribe.mock.calls[0];
      useLiveCallStore.setState({ caption: 'Listening smoothly' });
      emit({ seq: 1, event: 'live.transcript.ignored', data: { ...owner, reason: 'breath_filler' } });
      expect(state().caption).toBe('Listening smoothly');

      emit({ seq: 2, event: 'live.transcript.rejected', data: { ...owner, code: 'unsupported_model', message: 'server detail' } });
      expect(state().caption).toBe(i18n.t('liveCall.rejection.unsupportedModel'));

      emit({ seq: 3, event: 'live.transcript.rejected', data: { ...owner, code: 'custom_backend_error', message: 'Provider quota exhausted' } });
      expect(state().caption).toBe('Provider quota exhausted');
    } finally {
      await state().hangUp();
      configureLiveCallTransportForTest(null);
    }
  });
});
