import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataChannelLike, PeerConnectionLike } from '@dcc-mcp/live-call/peer';
import {
  CueMeshLiveError, type CueMeshLiveEvent, type CueMeshLiveOptionsReceipt,
  type CueMeshLiveSessionResponse, type subscribeCueMeshLiveEvents,
} from '../api/liveCallClient';
import { clearTelemetryLogs, getTelemetryLogs } from '../lib/telemetryLogger';
import { resolveCueMeshOrigin } from '../platform/platformAdapter';
import { configureLiveCallTransportForTest, useLiveCallStore } from './useLiveCallStore';

vi.mock('../lib/uiSounds', () => ({ playUiSound: vi.fn() }));

const state = useLiveCallStore.getState;
const sessionId = 'fixture-private-session';
const agentId = 'fixture-agent';
const binding = { stillCurrent: (id?: string | null) => id === sessionId };
const dial = { binding, sessionId, agentId, model: 'chat', modelLabel: 'Chat', effort: 'medium' };
const target = { app: 'blender', instanceId: '6c8fc058-ac66-4dca-8efa-ca4ed9a14633', pid: 45 };
const receipt = (callId: string, model = 'chat'): CueMeshLiveSessionResponse => ({
  callId, sessionId, agentId, provider: 'openai', sdp: 'fixture-answer', model,
  voice: 'fixture-voice', voiceModel: 'fixture-audio', eventsUrl: '/events',
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { resolve, reject, promise };
}

function fixture() {
  const track = { enabled: true, stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
  const stream = { getAudioTracks: () => [track] };
  const send = vi.fn();
  const channel: DataChannelLike = { readyState: 'open', onmessage: null, onopen: null, send, close: vi.fn() };
  const peer: PeerConnectionLike = {
    connectionState: 'connected', iceGatheringState: 'complete', localDescription: null,
    createOffer: async () => ({ sdp: 'fixture-offer' }),
    setLocalDescription: async () => {}, setRemoteDescription: async () => {},
    createDataChannel: () => channel, addTrack: vi.fn(), close: vi.fn(),
  };
  const getUserMedia = vi.fn(async () => stream);
  const subscribe = vi.fn<typeof subscribeCueMeshLiveEvents>();
  const unsubscribe = vi.fn();
  subscribe.mockReturnValue(unsubscribe);
  const remove = vi.fn(async () => {});
  const post = vi.fn(async () => ({ accepted: true }));
  const start = vi.fn(async () => receipt('call_a'));
  const patch = vi.fn<() => Promise<CueMeshLiveOptionsReceipt | null>>(async () => receipt('call_a'));
  const read = vi.fn(async (): Promise<CueMeshLiveOptionsReceipt> => receipt('call_a'));
  const hooks = {
    voiceDeps: { getUserMedia, createPeerConnection: () => peer },
    getLiveConfig: async () => ({
      execution_model: 'old-preference', execution_effort: 'low',
      approval: { mode: 'ui' as const, voice_max_risk: 'read' as const, always_ui: [] },
    }),
    startLiveSession: start, getLiveSession: read, updateLiveSession: patch,
    deleteLiveSession: remove, postLiveUtterance: post, subscribeLiveEvents: subscribe,
  };
  configureLiveCallTransportForTest(hooks);
  const event = (event: string, data: CueMeshLiveEvent['data'] = {}, seq = 1) =>
    subscribe.mock.lastCall![1]({ event, data, seq });
  const frame = (body: unknown) => channel.onmessage?.({ data: JSON.stringify(body) });
  const speak = (text: string) => frame({ type: 'session.input_transcript.done', text });
  const change = (value: string) => { peer.connectionState = value; peer.onconnectionstatechange?.(); };
  return { track, peer, stream, channel, send, start, getUserMedia, remove, post, patch, read, subscribe,
    unsubscribe, event, frame, speak, change, hooks };
}

beforeEach(() => {
  clearTelemetryLogs();
  vi.useFakeTimers();
});
afterEach(async () => {
  await state().hangUp();
  useLiveCallStore.setState(useLiveCallStore.getInitialState(), true);
  configureLiveCallTransportForTest(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('models used for a new voice connection', () => {
  const callModels = [{ value: 'chat', label: 'Chat' }, { value: 'speech-brain', label: 'Speech brain' }];
  const options = { ...dial, callModels };
  const config = {
    approval: { mode: 'ui' as const, voice_max_risk: 'read' as const, always_ui: [] },
    execution_model: 'speech-brain', execution_effort: 'high', voice: 'coral', voice_model: 'new-audio',
  };

  it('uses a compatible dedicated model before a composer fallback, displaying the actual service receipt', async () => {
    const f = fixture();
    configureLiveCallTransportForTest({ ...f.hooks, getLiveConfig: async () => config });
    f.start.mockResolvedValueOnce(receipt('call_a', 'speech-brain'));
    await state().toggleCall(options);
    expect(f.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      model: 'speech-brain', effort: 'high', voiceModel: 'new-audio', voice: 'coral',
    }));
    expect(state()).toMatchObject({ activeModel: 'speech-brain', activeModelLabel: 'Speech brain',
      voiceModel: 'fixture-audio', voice: 'fixture-voice' });
  });

  it('does not borrow an unlisted default or its effort from a different runtime', async () => {
    const f = fixture();
    await state().toggleCall(options);
    expect(f.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: 'chat', effort: 'medium' }));
  });

  it('does not submit a model override for a session-only agent', async () => {
    const f = fixture();
    configureLiveCallTransportForTest({ ...f.hooks, getLiveConfig: async () => ({
      ...config, execution_model: null,
    }) });
    await state().toggleCall({ ...options, callModels: null, model: null, effort: null });
    expect(f.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: null, effort: null }));
  });

  it.each(['unchanged', 'settings', 'catalog', 'rejected'] as const)(
    'resumes a confirmed in-call pick only while still applicable (%s)', async change => {
      const first = fixture();
      first.start.mockResolvedValueOnce({ ...receipt('call_a'), modelRevision: 0 });
      first.patch.mockResolvedValueOnce({ ...receipt('call_a', 'speech-brain'), modelRevision: 1 });
      await state().toggleCall(options);
      await state().syncRunOptions({ sessionId, model: 'speech-brain' });
      expect(state().activeModel).toBe('speech-brain');
      if (change === 'rejected') useLiveCallStore.setState({ modelFeedback: 'rejected' });
      first.change('failed');
      const next = fixture();
      if (change === 'settings') {
        configureLiveCallTransportForTest({ ...next.hooks, getLiveConfig: async () => ({ ...config, execution_model: 'chat' }) });
      }
      await state().retryCall({ ...options, callModels: change === 'catalog' ? [callModels[0]] : callModels });
      expect(next.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        model: change === 'unchanged' ? 'speech-brain' : 'chat',
      }));
    });

  it('does not open a session-only call with a stale per-call default that the server would apply', async () => {
    const f = fixture();
    await state().toggleCall({ ...options, callModels: null, model: null, effort: null });
    expect(f.start).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ phase: 'error', retrySessionId: sessionId });
  });

  it.each([false, true])('reads voice and execution settings again on reconnect (cleared: %s)', async clear => {
    const first = fixture();
    await state().toggleCall(options);
    first.change('failed');
    const next = fixture();
    configureLiveCallTransportForTest({ ...next.hooks, getLiveConfig: async () => clear
      ? { approval: config.approval } : config });
    await state().retryCall(options);
    expect(next.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      model: clear ? 'chat' : 'speech-brain', voiceModel: clear ? null : 'new-audio',
      voice: clear ? null : 'coral', effort: clear ? 'medium' : 'high',
    }));
  });

  it('uses provider default speech service with an explicit execution model and preserves verified voice receipts', async () => {
    const f = fixture();
    configureLiveCallTransportForTest({
      ...f.hooks,
      getLiveConfig: async () => ({
        approval: config.approval,
        voice_model: null,
        voice: 'coral',
        execution_model: 'speech-brain',
        execution_effort: 'high',
      }),
    });
    f.start.mockResolvedValueOnce({
      ...receipt('call_default_audio', 'speech-brain'),
      voiceModel: 'provider-audio-id',
      voiceModelVerified: true,
    });
    await state().toggleCall(options);
    expect(f.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      model: 'speech-brain', effort: 'high', voice: 'coral', voiceModel: null,
    }));
    expect(state()).toMatchObject({
      activeModel: 'speech-brain',
      activeEffort: 'high',
      voiceModel: 'provider-audio-id',
      voiceModelVerified: true,
      modelFeedback: null,
    });
  });

  it('refuses to omit model on dial when an unlisted default exists and no composer fallback is available', async () => {
    const f = fixture();
    configureLiveCallTransportForTest({
      ...f.hooks,
      getLiveConfig: async () => ({
        approval: config.approval,
        execution_model: 'foreign-default',
      }),
    });
    await state().toggleCall({ ...options, callModels: [], model: null, effort: null });
    expect(f.start).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ phase: 'error', retrySessionId: sessionId });
  });

  it.each([
    ['server_error', new CueMeshLiveError('http_500', 'Config read failed', 500), 'error'],
    ['auth_denied', new CueMeshLiveError('forbidden', 'Denied', 403), 'error'],
    ['network_error', new Error('offline'), 'error'],
    ['legacy_404', new CueMeshLiveError('http_404', 'Not found', 404), 'live'],
    ['legacy_405', new CueMeshLiveError('http_405', 'Method not allowed', 405), 'live'],
    ['legacy_501', new CueMeshLiveError('http_501', 'Not implemented', 501), 'live'],
  ] as const)('handles initial config read %s without silently substituting defaults', async (_name, error, expectedPhase) => {
    const f = fixture();
    configureLiveCallTransportForTest({
      ...f.hooks,
      getLiveConfig: async () => { throw error; },
    });
    await state().toggleCall(options);
    expect(state().phase).toBe(expectedPhase);
    if (expectedPhase === 'error') {
      expect(f.start).not.toHaveBeenCalled();
    } else {
      expect(f.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        model: 'chat', effort: 'medium', voice: null, voiceModel: null,
      }));
    }
  });

  it('prepares an offline managed listener outside the config deadline before reading live config', async () => {
    const f = fixture();
    let online = false;
    const events: string[] = [];
    const prepareLiveOrigin = vi.fn(async (pinListener = false) => {
      expect(pinListener).toBe(false);
      events.push('prepare:start');
      await new Promise(resolve => setTimeout(resolve, 4000));
      online = true;
      events.push('prepare:done');
      return 'http://127.0.0.1:7474';
    });
    configureLiveCallTransportForTest({
      ...f.hooks,
      prepareLiveOrigin,
      getLiveConfig: async () => {
        events.push(`config:${online ? 'online' : 'offline'}`);
        if (!online) throw new Error('offline');
        return config;
      },
    });
    const dialing = state().toggleCall(options);
    await vi.advanceTimersByTimeAsync(4000);
    await dialing;
    expect(prepareLiveOrigin).toHaveBeenCalledOnce();
    expect(events).toEqual(['prepare:start', 'prepare:done', 'config:online']);
    expect(state().phase).toBe('live');
    expect(f.start).toHaveBeenCalledOnce();
  });

  it('pins the listener only when a retry holds a captured connection', async () => {
    const f = fixture();
    const prepareLiveOrigin = vi.fn(async (pinListener = false) => {
      if (prepareLiveOrigin.mock.calls.length === 1) {
        throw new CueMeshLiveError('runtime_unreachable', 'offline', 0);
      }
      if (pinListener) {
        throw new CueMeshLiveError('runtime_changed', 'port changed', 0);
      }
      return 'http://127.0.0.1:19787';
    });
    configureLiveCallTransportForTest({
      ...f.hooks,
      prepareLiveOrigin,
    });
    // First dial fails during listener preparation before any offer/connection.
    await state().toggleCall(options);
    expect(state().phase).toBe('error');
    expect(prepareLiveOrigin).toHaveBeenNthCalledWith(1, false);

    // Retry with preflight-only context must not pin, so it can adopt the new port.
    f.start.mockResolvedValueOnce({
      ...receipt('call_pin', 'speech-brain'),
      origin: resolveCueMeshOrigin(),
    });
    await state().toggleCall(options);
    expect(state().phase).toBe('live');
    expect(prepareLiveOrigin).toHaveBeenNthCalledWith(2, false);
    expect(f.start).toHaveBeenCalledOnce();

    // Fail the live connection so the retry context holds a captured connection.
    f.change('failed');
    expect(state().phase).toBe('error');

    // Retry with a captured connection must pin the listener.
    await state().toggleCall(options);
    expect(state().phase).toBe('error');
    expect(prepareLiveOrigin).toHaveBeenNthCalledWith(3, true);
    expect(f.start).toHaveBeenCalledOnce();
  });

  it.each([
    ['model_mismatch', { ...receipt('call_m', 'substituted-model'), modelRevision: 0 }, 'unconfirmed'],
    ['receipt_mismatch', {
      ...receipt('call_r', 'speech-brain'),
      modelRevision: 0,
      lastModelReceipt: {
        callId: 'call_r', sourceCallId: 'call_r', sessionId, runId: 'run_1',
        model: 'speech-brain', modelRevision: 0, reportedModel: 'other', status: 'mismatch' as const,
      },
    }, 'unconfirmed'],
    ['verified_reported_model_mismatch', {
      ...receipt('call_v', 'speech-brain'),
      modelRevision: 0,
      lastModelReceipt: {
        callId: 'call_v', sourceCallId: 'call_v', sessionId, runId: 'run_3',
        model: 'speech-brain', modelRevision: 0, reportedModel: 'other', status: 'verified' as const,
      },
    }, 'unconfirmed'],
    ['receipt_rejected', {
      ...receipt('call_x', 'speech-brain'),
      modelRevision: 0,
      lastModelReceipt: {
        callId: 'call_x', sourceCallId: 'call_x', sessionId, runId: 'run_2',
        model: 'speech-brain', modelRevision: 0, reportedModel: 'other', status: 'rejected' as const,
      },
    }, 'rejected'],
  ])('surfaces %s on dial receipt instead of reporting the requested model as confirmed', async (_name, reply, expectedFeedback) => {
    const f = fixture();
    configureLiveCallTransportForTest({ ...f.hooks, getLiveConfig: async () => config });
    f.start.mockResolvedValueOnce(reply);
    await state().toggleCall(options);
    expect(state().modelFeedback).toBe(expectedFeedback);
    expect(state().activeModel).toBe(reply.model);
  });
});

describe('recovering an interrupted voice conversation', () => {
  it.each(['failed', 'closed', 'disconnected', 'service', 'expired', 'channel', 'remote', 'media', 'events', 'error'])(
    'retires %s once and exchanges new audio on one retry in the same conversation', async reason => {
      const old = fixture();
      await state().toggleCall(dial);
      expect(old.start).toHaveBeenCalledWith(expect.objectContaining({
        model: 'chat', effort: 'medium', replaceExisting: false, sessionId,
      }));
      const oldMessage = old.channel.onmessage!, oldState = old.peer.onconnectionstatechange!;
      const onError = old.subscribe.mock.lastCall![2]!.onError!;
      old.speak('private greeting');
      old.event('live.reply.done', { text: 'private answer' });
      state().toggleMute();
      state().toggleSpeakerMute();
      state().toggleExpanded();
      switch (reason) {
        case 'service': old.event('live.closed', { reason: 'session_expired' }); break;
        case 'expired': onError(new CueMeshLiveError('not_found', 'private failure', 410)); break;
        case 'events': onError(new Error('private network error')); break;
        case 'channel': old.channel.onclose?.(); break;
        case 'media': old.track.addEventListener.mock.calls[0][1](); break;
        case 'remote': old.frame({ type: 'session.closed', reason: 'provider lost' }); break;
        case 'error': old.frame({ type: 'error', error: { message: 'private failure' } }); break;
        default: old.change(reason);
      }
      if (reason === 'disconnected') await vi.advanceTimersByTimeAsync(4001);
      expect(state()).toMatchObject({
        phase: ['service', 'expired'].includes(reason) ? 'ended' : 'error', activeSessionId: null,
        retrySessionId: sessionId, muted: true, speakerMuted: true, expanded: false, audioStream: null,
        activeModel: null, transcriptTurns: [], playbackReady: false,
      });
      expect(state().caption).toBeTruthy();
      expect(old.track.stop).toHaveBeenCalledOnce();
      expect(old.peer.close).toHaveBeenCalledOnce();
      expect(old.unsubscribe).toHaveBeenCalledOnce();
      expect(old.remove).toHaveBeenCalledTimes(['service', 'expired'].includes(reason) ? 0 : 1);
      const fresh = fixture();
      fresh.start.mockResolvedValueOnce(receipt('call_b'));
      vi.mocked(fresh.peer.addTrack).mockImplementation(track => {
        expect(track.enabled).toBe(false);
      });
      await Promise.all([state().retryCall(), state().retryCall(), state().toggleCall(dial)]);
      await state().retryCall();
      expect(fresh.getUserMedia).toHaveBeenCalledOnce();
      expect(fresh.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId, agentId, model: 'chat' }));
      old.event('live.closed', { reason: 'replaced' });
      old.event('live.reply.done', { text: 'late private reply' });
      onError(new Error('late'));
      oldMessage({ data: '{"type":"session.closed"}' });
      oldState();
      expect(state()).toMatchObject({ phase: 'live', activeSessionId: sessionId, caption: '', heard: '' });
      expect(fresh.track.stop).not.toHaveBeenCalled();
      expect(fresh.track.enabled).toBe(false);
      expect(state()).toMatchObject({ muted: true, speakerMuted: true });
      // New speech is a deliberate action only after the user unmutes.
      state().toggleMute();
      expect(fresh.track.enabled).toBe(true);
      fresh.speak('new private greeting');
      fresh.event('live.reply.done', { text: 'new private result', spokenText: 'new spoken reply' });
      expect(fresh.post).toHaveBeenCalledExactlyOnceWith('call_b',
        expect.objectContaining({ text: 'new private greeting', final: true }), undefined);
      expect(fresh.send.mock.calls.map(([value]) => JSON.parse(value).type)).toEqual([
        'conversation.item.create', 'response.create',
      ]);
      expect(fresh.send.mock.calls[0][0]).toContain('new spoken reply');
      const logs = getTelemetryLogs({ category: 'live-call' });
      expect(logs.map(entry => entry.action)).toEqual(expect.arrayContaining([
        'live.disconnect', 'live.cleanup', 'live.retry.dispatch', 'live.connect',
      ]));
      expect(JSON.stringify(logs)).not.toMatch(/private|call_a|call_b|fixture-(agent|answer|voice)/);
    },
  );

  it('resets silence on a deliberate fresh call after dismissing the old retry', async () => {
    const old = fixture();
    await state().toggleCall(dial);
    state().toggleMute();
    state().toggleSpeakerMute();
    old.change('failed');
    expect(state()).toMatchObject({ muted: true, speakerMuted: true, retrySessionId: sessionId });
    state().dismissDisconnect();
    const fresh = fixture();
    fresh.start.mockResolvedValueOnce(receipt('call_b'));
    await state().toggleCall(dial);
    expect(state()).toMatchObject({ phase: 'live', muted: false, speakerMuted: false });
    expect(fresh.track.enabled).toBe(true);
  });

  it.each([false, true])('detaches old playback and preserves speaker mute (%s) on the replacement audio element', async speakerMuted => {
    const blocked = deferred<void>();
    const outputs: Array<{
      autoplay: boolean; srcObject: unknown; muted: boolean;
      play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn>;
    }> = [];
    vi.stubGlobal('document', {
      createElement: () => {
        const output = {
          autoplay: false, srcObject: null, muted: false, setAttribute: vi.fn(), pause: vi.fn(),
          play: vi.fn(() => outputs.length === 1 ? blocked.promise : Promise.resolve()),
        };
        outputs.push(output);
        return output;
      },
    });
    vi.stubGlobal('MediaStream', class {
      tracks: unknown[] = [];
      addTrack(track: unknown) { this.tracks.push(track); }
    });
    const old = fixture();
    await state().toggleCall(dial);
    const first = { enabled: true, stop: vi.fn() };
    old.peer.ontrack?.({ track: first });
    old.speak('greeting');
    old.event('live.reply.done', { text: 'hello' });
    if (speakerMuted) state().toggleSpeakerMute();
    old.change('failed');
    expect(first.stop).toHaveBeenCalledOnce();
    expect(outputs[0].pause).toHaveBeenCalledOnce();
    expect(outputs[0].srcObject).toBeNull();

    const fresh = fixture();
    fresh.start.mockResolvedValueOnce(receipt('call_b'));
    await state().retryCall();
    blocked.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(state().playbackReady).toBe(false);
    const remote = { enabled: true, stop: vi.fn() };
    fresh.peer.ontrack?.({ track: remote });
    fresh.speak('second greeting');
    fresh.event('live.reply.done', { text: 'hello again' });
    await vi.advanceTimersByTimeAsync(0);
    expect(outputs).toHaveLength(2);
    expect(outputs[1]).toMatchObject({ autoplay: true, muted: speakerMuted, srcObject: { tracks: [remote] } });
    expect(outputs[1].play).toHaveBeenCalledOnce();
    expect(state().playbackReady).toBe(true);
    expect(state().audioStream).toBe(fresh.stream);
    expect(fresh.post).toHaveBeenCalledOnce();
    expect(fresh.send.mock.calls[0][0]).toContain('hello again');
    await state().hangUp();
    expect(remote.stop).toHaveBeenCalledOnce();
    expect(outputs[1].srcObject).toBeNull();
  });

  it('stops a late microphone without letting the abandoned dial close a replacement', async () => {
    const old = fixture();
    const media = deferred<typeof old.stream>();
    old.getUserMedia.mockReturnValueOnce(media.promise);
    const pending = state().toggleCall(dial);
    await state().hangUp();
    await pending;
    const current = fixture();
    await state().toggleCall(dial);
    media.resolve(old.stream);
    await vi.advanceTimersByTimeAsync(0);
    expect(old.track.stop).toHaveBeenCalledOnce();
    expect(old.start).not.toHaveBeenCalled();
    expect(current.track.stop).not.toHaveBeenCalled();
    expect(state().phase).toBe('live');
  });

  it('removes a pending channel deadline on open and a stalled peer on timeout', async () => {
    const first = fixture();
    first.channel.readyState = 'connecting';
    await state().toggleCall(dial);
    first.channel.readyState = 'open';
    first.channel.onopen?.();
    await vi.advanceTimersByTimeAsync(20000);
    expect(state().phase).toBe('live');
    await state().hangUp();
    const stalled = fixture();
    stalled.peer.connectionState = 'connecting';
    await state().toggleCall(dial);
    await vi.advanceTimersByTimeAsync(16000);
    expect(state().phase).toBe('error');
    expect(stalled.track.stop).toHaveBeenCalledOnce();
    expect(stalled.unsubscribe).toHaveBeenCalledOnce();
  });

  it('tolerates a brief ICE interruption without opening another stream or losing current work', async () => {
    const voice = fixture();
    await state().toggleCall(dial);
    voice.event('live.run.progress', { detail: 'working' });
    voice.change('disconnected');
    await vi.advanceTimersByTimeAsync(2000);
    voice.change('connected');
    await vi.advanceTimersByTimeAsync(10000);
    expect(state()).toMatchObject({ phase: 'thinking', progressLabel: 'working' });
    expect(voice.track.stop).not.toHaveBeenCalled();
    expect(voice.getUserMedia).toHaveBeenCalledOnce();
  });

  it.each([true, false])('bounds a stuck DELETE and replaces only a verified old call (owned=%s)', async owned => {
    const old = fixture();
    old.remove.mockReturnValueOnce(new Promise(() => {}));
    await state().toggleCall(dial);
    old.change('failed');
    expect(old.track.stop).toHaveBeenCalledOnce();
    const fresh = fixture();
    fresh.read.mockResolvedValueOnce(receipt(owned ? 'call_a' : 'other'));
    fresh.start.mockResolvedValueOnce(receipt('call_b'));
    const request = state().retryCall();
    await vi.advanceTimersByTimeAsync(3000);
    await request;
    expect(fresh.read).toHaveBeenCalledWith('call_a', undefined);
    expect(fresh.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId, replaceExisting: owned }));
    expect(state().phase).toBe('live');
    expect(getTelemetryLogs().some(item => item.meta?.outcome === 'timeout')).toBe(true);
  });

  it('rechecks the last confirmed call after repeated offline retries before replacing it once', async () => {
    const old = fixture();
    const connection = { origin: 'http://127.0.0.1:7474', sameAccount: () => true };
    old.start.mockResolvedValueOnce({ ...receipt('call_a'), connection });
    old.remove.mockRejectedValueOnce(new Error('offline'));
    await state().toggleCall(dial);
    old.change('failed');

    for (const redial of [() => state().retryCall(), () => state().toggleCall(dial)]) {
      const offline = fixture();
      offline.read.mockRejectedValueOnce(new Error('offline'));
      offline.start.mockRejectedValueOnce(new CueMeshLiveError('runtime_unreachable', 'offline', 0));
      await redial();
      expect(offline.read).toHaveBeenCalledExactlyOnceWith('call_a', connection);
      expect(offline.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ replaceExisting: false }));
      expect(offline.remove).not.toHaveBeenCalled();
      expect(offline.track.stop).toHaveBeenCalledOnce();
      expect(state()).toMatchObject({ phase: 'error', retrySessionId: sessionId, activeSessionId: null, audioStream: null });
    }

    const fresh = fixture();
    fresh.start.mockResolvedValueOnce(receipt('call_b'));
    await Promise.all([state().retryCall(), state().toggleCall(dial)]);
    expect(fresh.read).toHaveBeenCalledExactlyOnceWith('call_a', connection);
    expect(fresh.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      sessionId, replaceExisting: true, previousCallId: 'call_a',
    }));
    old.event('live.closed', { reason: 'replaced' });
    expect(state()).toMatchObject({ phase: 'live', activeSessionId: sessionId, retrySessionId: null });
    await state().hangUp();
    expect(fresh.remove).toHaveBeenCalledExactlyOnceWith('call_b', undefined);
  });

  it('retains the original account guard when a retry fails before making an offer', async () => {
    const old = fixture();
    let current = true;
    old.start.mockResolvedValueOnce({ ...receipt('call_a'), connection: {
      origin: 'http://127.0.0.1:7474', sameAccount: () => current,
    } });
    old.remove.mockRejectedValueOnce(new Error('offline'));
    await state().toggleCall(dial);
    old.change('failed');
    const retry = fixture();
    retry.getUserMedia.mockRejectedValueOnce(new Error('unavailable'));
    await state().retryCall();
    current = false;
    await state().retryCall();
    expect(retry.getUserMedia).toHaveBeenCalledOnce();
    expect(retry.read).not.toHaveBeenCalled();
    expect(retry.start).not.toHaveBeenCalled();
    expect(state().phase).toBe('error');
  });

  it('forgets an expired call before a failed redial and never claims a later call in the same chat', async () => {
    const old = fixture();
    old.remove.mockRejectedValueOnce(new Error('offline'));
    await state().toggleCall(dial);
    old.change('failed');
    const retry = fixture();
    retry.read.mockRejectedValueOnce(new CueMeshLiveError('not_found', 'gone', 404));
    retry.start.mockRejectedValue(new CueMeshLiveError('call_in_progress', 'Active call', 409));
    await state().retryCall();
    await state().retryCall();
    expect(retry.read).toHaveBeenCalledExactlyOnceWith('call_a', undefined);
    expect(retry.start).toHaveBeenCalledTimes(2);
    expect(retry.start).not.toHaveBeenCalledWith(expect.objectContaining({ replaceExisting: true }));
    expect(retry.remove).not.toHaveBeenCalled();
    expect(state().phase).toBe('error');
  });

  it.each([
    ['session', { sessionId: 'another-chat' }],
    ['agent', { agentId: 'another-agent' }],
    ['missing agent', { agentId: undefined }],
    ['target', { dccTarget: target }],
  ] as const)('does not reuse a call ID after a contradictory %s receipt', async (_, change) => {
    const old = fixture();
    old.remove.mockRejectedValueOnce(new Error('offline'));
    await state().toggleCall(dial);
    old.change('failed');
    const retry = fixture();
    retry.read.mockResolvedValueOnce({ ...receipt('call_a'), ...change });
    retry.start.mockRejectedValue(new CueMeshLiveError('call_in_progress', 'Active call', 409));
    await state().retryCall();
    await state().retryCall();
    expect(retry.start).toHaveBeenCalledTimes(2);
    expect(retry.start).not.toHaveBeenCalledWith(expect.objectContaining({ replaceExisting: true }));
    expect(retry.remove).not.toHaveBeenCalled();
    expect(retry.read).toHaveBeenCalledOnce();
  });

  it('surfaces a conflict after a lost first receipt without adopting the call named by the error', async () => {
    const voice = fixture();
    const conflict = 'An active live call already exists (call_other)';
    voice.start.mockRejectedValueOnce(new CueMeshLiveError('runtime_unreachable', 'lost response', 0))
      .mockRejectedValue(new CueMeshLiveError('call_in_progress', conflict, 409));
    await state().toggleCall(dial);
    await Promise.all([state().retryCall(), state().retryCall()]);
    await state().retryCall();
    expect(state()).toMatchObject({ phase: 'error', caption: conflict, retrySessionId: sessionId, audioStream: null });
    expect(voice.start).toHaveBeenCalledTimes(3);
    expect(voice.start).not.toHaveBeenCalledWith(expect.objectContaining({ replaceExisting: true }));
    expect(voice.read).not.toHaveBeenCalled();
    expect(voice.remove).not.toHaveBeenCalled();
    expect(voice.subscribe).not.toHaveBeenCalled();
    expect(voice.track.stop).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(getTelemetryLogs({ category: 'live-call' }))).not.toMatch(/call_other|private|lost response/);
  });

  it('unlocks immediately on user cancellation and rejects an old answer after a new call connects', async () => {
    const old = fixture();
    const answer = deferred<void>();
    old.peer.setRemoteDescription = () => answer.promise;
    const starting = state().toggleCall(dial);
    await vi.advanceTimersByTimeAsync(0);
    expect(state().phase).toBe('connecting');
    await state().hangUp();
    const fresh = fixture();
    fresh.start.mockResolvedValueOnce(receipt('call_b'));
    await state().toggleCall(dial);
    answer.reject(new Error('abandoned peer'));
    await starting;
    expect(state()).toMatchObject({ phase: 'live', activeSessionId: sessionId });
    expect(old.remove).toHaveBeenCalledOnce();
    expect(fresh.peer.close).not.toHaveBeenCalled();
  });

  it('owns a receipt even if cancellation arrives in the next microtask', async () => {
    const voice = fixture();
    const offer = deferred<CueMeshLiveSessionResponse>();
    voice.start.mockReturnValueOnce(offer.promise);
    const pending = state().toggleCall(dial);
    await vi.advanceTimersByTimeAsync(0);
    offer.resolve(receipt('synchronous'));
    await Promise.resolve();
    await state().hangUp();
    await pending;
    expect(voice.remove).toHaveBeenCalledExactlyOnceWith('synchronous', undefined);
    expect(state().phase).toBe('idle');
  });

  it('waits for WebRTC confirmation, then fails a silent channel and accepts a header redial', async () => {
    const old = fixture();
    old.peer.connectionState = 'connecting';
    old.channel.readyState = 'connecting';
    await state().toggleCall(dial);
    expect(state().phase).toBe('connecting');
    old.change('connected');
    expect(state().phase).toBe('live');
    await vi.advanceTimersByTimeAsync(16000);
    expect(state().phase).toBe('error');
    expect(old.track.stop).toHaveBeenCalledOnce();
    const fresh = fixture();
    await state().toggleCall(dial);
    expect(fresh.getUserMedia).toHaveBeenCalledOnce();
    expect(state().phase).toBe('live');
  });

  it('unsubscribes a synchronous terminal subscription and ignores a foreign call closure', async () => {
    const old = fixture();
    old.subscribe.mockImplementationOnce((_, receive) => {
      receive({ seq: 1, event: 'live.closed', data: { reason: 'replaced' } });
      return old.unsubscribe;
    });
    await state().toggleCall(dial);
    expect(old.unsubscribe).toHaveBeenCalledOnce();
    expect(state().phase).toBe('ended');
    const fresh = fixture();
    await state().retryCall();
    fresh.event('live.closed', { callId: 'other' });
    fresh.event('live.closed', { sessionId: 'other' });
    expect(state().phase).toBe('live');
    await state().hangUp();
    expect(fresh.unsubscribe).toHaveBeenCalledOnce();
  });

  it('cleans up after answer failure and bounds hangup on an unresponsive bridge', async () => {
    const voice = fixture();
    voice.peer.setRemoteDescription = async () => { throw new Error('bad answer'); };
    await state().toggleCall(dial);
    expect(voice.remove).toHaveBeenCalledOnce();
    expect(voice.track.stop).toHaveBeenCalledOnce();
    state().dismissDisconnect();
    expect(state()).toMatchObject({ phase: 'idle', retrySessionId: null });
    const fresh = fixture();
    fresh.remove.mockReturnValueOnce(new Promise(() => {}));
    await state().toggleCall(dial);
    const hangup = state().hangUp();
    expect(fresh.track.stop).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(3000);
    await hangup;
    expect(state().phase).toBe('idle');
  });

  it('discards a delayed offer and releases the late remote receipt after timeout', async () => {
    const old = fixture();
    const pending = deferred<CueMeshLiveSessionResponse>();
    old.start.mockReturnValueOnce(pending.promise);
    const starting = state().toggleCall(dial);
    await vi.advanceTimersByTimeAsync(46000);
    await starting;
    expect(state().phase).toBe('error');
    expect(old.track.stop).toHaveBeenCalledOnce();
    pending.resolve(receipt('late'));
    await vi.advanceTimersByTimeAsync(0);
    expect(old.remove).toHaveBeenCalledWith('late', undefined);
  });

  it.each(['lost', 'mismatch', 'rejected', 'unsupported'])('never downgrades a %s bound turn', async mode => {
    const voice = fixture();
    const targetAvailable = vi.fn(() => true);
    voice.start.mockResolvedValueOnce({ ...receipt('call_a'), dccTarget: target });
    await state().toggleCall({ ...dial, binding: { ...binding, dccTarget: target, targetAvailable } });
    expect(state().phase).toBe('live');
    if (mode === 'lost') targetAvailable.mockReturnValue(false);
    if (mode === 'mismatch') voice.event('live.transcript.done', { dccTarget: { ...target, pid: 46 } });
    if (mode === 'rejected') voice.event('live.transcript.rejected', { code: 'dcc_target_changed' });
    if (mode === 'unsupported') voice.event('live.reply.done', { failed: true, text: 'HTTP 404 unknown-slug' });
    voice.speak('new request');
    expect(voice.post).not.toHaveBeenCalled();
    expect(voice.track.stop).toHaveBeenCalledOnce();
    expect(state().phase).toBe('error');
    await state().toggleCall(dial);
    expect(voice.start).toHaveBeenCalledOnce();
  });

  it('never reuses an abandoned account or retries after moving to another chat', async () => {
    const voice = fixture();
    let signedIn = true;
    voice.start.mockResolvedValueOnce({ ...receipt('call_a'), connection: {
      origin: 'http://127.0.0.1:7474', sameAccount: () => signedIn,
    } });
    await state().toggleCall(dial);
    voice.change('failed');
    await state().retryCall({ sessionId: 'other' });
    signedIn = false;
    await state().retryCall();
    expect(voice.start).toHaveBeenCalledOnce();
    expect(voice.getUserMedia).toHaveBeenCalledOnce();
  });
});

const select = (model: string) => state().syncRunOptions({ sessionId, model, modelLabel: model.toUpperCase() });

describe('voice approval receipts', () => {
  const approval = { callId: 'call_a', sessionId, runId: 'run_one', approvalId: 'card_one' };
  const closed = { ...approval, accepted: true, approvalResolved: true, decision: 'approved' };
  async function start() {
    const voice = fixture();
    await state().toggleCall(dial);
    const events = new EventTarget();
    const resolved = vi.fn();
    const requested = vi.fn();
    events.addEventListener('dcc:live-approval-requested', requested);
    events.addEventListener('dcc:live-approval-resolved', resolved);
    vi.stubGlobal('window', Object.assign(events, { setTimeout, clearTimeout, setInterval, clearInterval }));
    const announce = (data = approval) => voice.event('live.approval.requested', { ...data, title: 'Read the file' });
    return { voice, resolved, requested, announce };
  }

  it('clears exactly one pending card on a POST receipt without waiting for the stream', async () => {
    const { voice, resolved, requested, announce } = await start();
    announce();
    announce();
    voice.post.mockResolvedValueOnce(closed);
    voice.speak('同意');
    await vi.advanceTimersByTimeAsync(1);
    expect(resolved).toHaveBeenCalledOnce();
    expect(resolved.mock.calls[0][0].detail).toEqual({ sessionId, runId: 'run_one', approvalId: 'card_one' });
    expect(state().progressLabel).toBe('');
    voice.event('live.approval.audit', closed);
    voice.event('live.approval.resolved', approval);
    announce();
    expect(resolved).toHaveBeenCalledOnce();
    expect(requested).toHaveBeenCalledOnce();
    expect(voice.post).toHaveBeenCalledOnce();
  });

  it('handles a durable denial before the HTTP response without clearing newer progress', async () => {
    const { voice, resolved, announce } = await start();
    announce();
    const pending = deferred<typeof closed>();
    voice.post.mockReturnValueOnce(pending.promise);
    voice.speak('拒绝');
    voice.event('live.approval.resolved', approval);
    expect(resolved).toHaveBeenCalledOnce();
    voice.event('live.run.progress', { runId: 'new_run', detail: 'Checking next file' });
    pending.resolve({ ...closed, decision: 'denied' });
    await vi.advanceTimersByTimeAsync(1);
    expect(state().progressLabel).toBe('Checking next file');
    expect(resolved).toHaveBeenCalledOnce();
  });

  it('keeps ambiguous cards visible and accepts only a later matching committed decision', async () => {
    const { voice, resolved, announce } = await start();
    announce();
    announce({ ...approval, approvalId: 'card_two' });
    const ambiguous = { accepted: true, requiresUi: true, approvalResolved: false, reason: 'ambiguous_approval',
      callId: 'call_a', sessionId };
    voice.post.mockResolvedValueOnce(ambiguous);
    voice.speak('同意');
    await vi.advanceTimersByTimeAsync(1);
    expect(state().caption).toMatch(/多个|多项|more than one|multiple|複数/i);
    expect(resolved).not.toHaveBeenCalled();
    for (const refused of [
      { ...closed, approvalResolved: false }, { ...closed, accepted: false },
      { ...closed, callId: 'other' }, { ...closed, sessionId: 'other' },
      { ...closed, session_id: 'other' }, { ...closed, run_id: 'other' },
    ]) voice.event('live.approval.audit', refused);
    expect(resolved).not.toHaveBeenCalled();
    voice.event('live.approval.audit', { ...closed, decision: 'denied' });
    expect(resolved).toHaveBeenCalledOnce();
    expect(state().progressLabel).toBe('Read the file');
  });

  it('never accepts a mismatched or retired utterance receipt, even on a reused approval ID', async () => {
    const { voice, resolved, announce } = await start();
    announce();
    const other = { ...closed, sessionId: 'another' };
    voice.post.mockResolvedValueOnce(other);
    voice.speak('同意');
    await vi.advanceTimersByTimeAsync(1);
    const pending = deferred<typeof closed>();
    voice.post.mockReturnValueOnce(pending.promise);
    voice.speak('拒绝');
    await state().hangUp();
    pending.resolve(closed);
    await vi.advanceTimersByTimeAsync(1);
    expect(resolved).not.toHaveBeenCalled();
  });
});

describe('confirmed execution options', () => {
  it('keeps the previous model while pending and never writes a stale override on spoken turns', async () => {
    const voice = fixture();
    const ack = deferred<CueMeshLiveOptionsReceipt>();
    voice.patch.mockReturnValueOnce(ack.promise);
    await state().toggleCall(dial);
    voice.event('live.run.progress', { runId: 'first', detail: 'in progress' });
    const pending = select('second');
    await select('second');
    expect(state()).toMatchObject({ activeModel: 'chat', pendingModel: 'second', pendingModelLabel: 'SECOND' });
    expect(voice.patch).toHaveBeenCalledExactlyOnceWith('call_a', { model: 'second' }, undefined);
    voice.speak('while pending');
    ack.resolve(receipt('call_a', 'second'));
    await pending;
    expect(state()).toMatchObject({
      activeModel: 'second', activeModelLabel: 'SECOND', pendingModel: null, modelFeedback: null,
      phase: 'thinking', progressLabel: 'in progress', voiceModel: 'fixture-audio',
    });
    voice.speak('following turn');
    expect(voice.post).toHaveBeenCalledTimes(2);
    for (const args of voice.post.mock.calls as unknown[][]) {
      for (const key of ['model', 'effort', 'permissionMode']) expect(args[1]).not.toHaveProperty(key);
    }
  });

  it.each([400, 401, 403, 405])('keeps the confirmed model on HTTP %s and permits a deliberate retry', async status => {
    const voice = fixture();
    await state().toggleCall(dial);
    voice.patch.mockRejectedValueOnce(new CueMeshLiveError('rejected', 'private text', status));
    await select('alternate');
    expect(state()).toMatchObject({
      activeModel: 'chat', pendingModel: null,
      modelFeedback: status === 400 ? 'rejected' : status === 405 ? 'unsupported' : 'denied',
    });
    expect(voice.read).not.toHaveBeenCalled();
    voice.patch.mockResolvedValueOnce(receipt('call_a', 'alternate'));
    await select('alternate');
    expect(state()).toMatchObject({ activeModel: 'alternate', modelFeedback: null });
    expect(voice.patch).toHaveBeenCalledTimes(2);
    expect(voice.track.stop).not.toHaveBeenCalled();
  });

  it('allows a cold model catalog to finish without a premature readback or second write', async () => {
    const voice = fixture();
    await state().toggleCall(dial);
    const ack = deferred<CueMeshLiveOptionsReceipt>();
    voice.patch.mockReturnValueOnce(ack.promise);
    const pending = select('new');
    await vi.advanceTimersByTimeAsync(15_200);
    expect(voice.read).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ activeModel: 'chat', pendingModel: 'new', voiceModelVerified: false });
    ack.resolve(receipt('call_a', 'new'));
    await pending;
    expect(state()).toMatchObject({ activeModel: 'new', pendingModel: null, modelFeedback: null });
    expect(voice.patch).toHaveBeenCalledTimes(1);
  });

  it.each(['confirmed', 'rejected', 'unknown', 'late-event'])('reconciles a timed out change via one scoped GET (%s)', async mode => {
    const voice = fixture();
    await state().toggleCall(dial);
    const ack = deferred<CueMeshLiveOptionsReceipt>();
    const effective = deferred<CueMeshLiveOptionsReceipt>();
    voice.patch.mockReturnValueOnce(ack.promise);
    voice.read.mockReturnValueOnce(effective.promise);
    const pending = select('new');
    await vi.advanceTimersByTimeAsync(20_100);
    expect(voice.read).toHaveBeenCalledExactlyOnceWith('call_a', undefined);
    expect(state()).toMatchObject({ activeModel: 'chat', pendingModel: 'new', modelFeedback: 'checking' });
    if (mode === 'late-event') voice.event('live.options.updated', { model: 'new', revision: 4 }, 6);
    if (mode === 'unknown') await vi.advanceTimersByTimeAsync(8100);
    else effective.resolve({ ...receipt('call_a', mode === 'confirmed' ? 'new' : 'chat'), lastSeq: 5 });
    await pending;
    ack.resolve(receipt('call_a', 'late'));
    await vi.advanceTimersByTimeAsync(0);
    const updated = mode === 'confirmed' || mode === 'late-event';
    expect(state()).toMatchObject({
      activeModel: updated ? 'new' : 'chat', pendingModel: null,
      modelFeedback: updated ? null : mode === 'unknown' ? 'unconfirmed' : 'rejected',
    });
    expect(voice.patch).toHaveBeenCalledOnce();
  });

  it('accepts voice and other-client revisions and ignores older events, foreign sessions and late PATCH receipts', async () => {
    const voice = fixture();
    await state().toggleCall(dial);
    const ack = deferred<CueMeshLiveOptionsReceipt>();
    voice.patch.mockReturnValueOnce(ack.promise);
    const pending = select('alternate');
    voice.event('live.options.updated', { model: 'alternate', revision: 2 }, 4);
    expect(state()).toMatchObject({ activeModel: 'alternate', pendingModel: null });
    voice.event('live.options.updated', { model: 'voice', revision: 3 }, 5);
    voice.event('live.options.updated', { model: 'older', revision: 1 }, 6);
    voice.event('live.options.updated', { model: 'foreign', sessionId: 'elsewhere' }, 7);
    voice.event('live.options.updated', { model: 'foreign', agentId: 'elsewhere' }, 8);
    voice.event('live.options.updated', { model: 'stale' }, 3);
    ack.resolve(receipt('call_a', 'alternate'));
    await pending;
    expect(state()).toMatchObject({ activeModel: 'voice', pendingModel: null, modelFeedback: null });
    voice.event('live.options.updated', { model: 'client', revision: 4 }, 9);
    expect(state().activeModel).toBe('client');
    expect(voice.read).not.toHaveBeenCalled();
  });

  it('rejects malformed, regressing and unversioned changes once the service supplies revisions', async () => {
    const voice = fixture();
    voice.start.mockResolvedValueOnce({ ...receipt('call_a'), revision: 5 });
    await state().toggleCall(dial);
    for (const data of [
      { revision: 5 }, { revision: 4 }, { revision: -1 }, { revision: 'new' }, {},
      { revision: 6, effort: 3 }, { revision: 6, permissionMode: {} }, { revision: 6, model: '' },
    ]) {
      voice.event('live.options.updated', { model: 'invalid', ...data }, 2);
      expect(state().activeModel).toBe('chat');
    }
    voice.event('live.options.updated', { model: 'valid', revision: 6 }, 3);
    expect(state().activeModel).toBe('valid');
  });

  it('uses a resumed snapshot watermark and refuses to roll back after a newer event', async () => {
    const voice = fixture();
    await state().toggleCall(dial);
    const resume = voice.subscribe.mock.lastCall![2]!.onResume!;
    voice.read.mockResolvedValueOnce({ ...receipt('call_a', 'resumed'), lastSeq: 12 });
    resume();
    await vi.advanceTimersByTimeAsync(0);
    voice.event('live.options.updated', { model: 'replay' }, 11);
    expect(state().activeModel).toBe('resumed');
    const oldRead = deferred<CueMeshLiveOptionsReceipt>();
    voice.read.mockReturnValueOnce(oldRead.promise);
    resume();
    voice.event('live.options.updated', { model: 'other-client', effort: 'high' }, 13);
    oldRead.resolve({ ...receipt('call_a', 'stale'), lastSeq: 12 });
    await vi.advanceTimersByTimeAsync(0);
    expect(state()).toMatchObject({ activeModel: 'other-client', activeEffort: 'high' });
  });

  it('serializes selections, accepts the latest and never loses an effort-only change', async () => {
    const voice = fixture();
    await state().toggleCall(dial);
    const first = deferred<CueMeshLiveOptionsReceipt>();
    voice.patch.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ ...receipt('call_a', 'third'), effort: 'high' });
    const writing = select('second');
    await select('third');
    await state().syncRunOptions({ sessionId, effort: 'high' });
    expect(voice.patch).toHaveBeenCalledOnce();
    first.reject(new CueMeshLiveError('rejected', 'fixture', 400));
    await writing;
    expect(voice.patch).toHaveBeenLastCalledWith('call_a', { model: 'third', effort: 'high' }, undefined);
    expect(state()).toMatchObject({ activeModel: 'third', activeEffort: 'high', modelFeedback: null, pendingModel: null });
  });

  it('discards callbacks after a conversation change or a new generation reusing the call ID', async () => {
    const voice = fixture();
    await state().toggleCall(dial);
    const ack = deferred<CueMeshLiveOptionsReceipt>();
    voice.patch.mockReturnValueOnce(ack.promise).mockResolvedValueOnce({
      ...receipt('call_a', 'different'), sessionId: 'different-session',
    });
    const first = select('late');
    await state().syncEnvironmentContext({ sessionId: 'different-session' });
    ack.resolve(receipt('call_a', 'late'));
    await first;
    await select('old-session-model');
    expect(voice.patch).toHaveBeenCalledTimes(2);
    expect(state()).toMatchObject({ activeSessionId: 'different-session', activeModel: 'different', pendingModel: null });
    const delayed = deferred<CueMeshLiveOptionsReceipt>();
    voice.patch.mockReturnValueOnce(delayed.promise);
    const second = state().syncRunOptions({ sessionId: 'different-session', model: 'later' });
    await state().hangUp();
    fixture();
    await state().toggleCall(dial);
    delayed.resolve(receipt('call_a', 'later'));
    await second;
    voice.event('live.options.updated', { model: 'retired' });
    expect(state()).toMatchObject({ activeSessionId: sessionId, activeModel: 'chat', pendingModel: null });
  });

  it('retains the most recent confirmation if a newer queued selection is rejected', async () => {
    const voice = fixture();
    await state().toggleCall(dial);
    const ack = deferred<CueMeshLiveOptionsReceipt>();
    voice.patch.mockReturnValueOnce(ack.promise).mockRejectedValueOnce(new CueMeshLiveError('rejected', 'fixture', 400));
    const first = select('second');
    await select('third');
    ack.resolve(receipt('call_a', 'second'));
    await first;
    expect(state()).toMatchObject({ activeModel: 'second', pendingModel: null, modelFeedback: 'rejected' });
  });

  it('does not confuse a substituted reply with a confirmed switch', async () => {
    const voice = fixture();
    await state().toggleCall(dial);
    voice.patch.mockResolvedValueOnce(receipt('call_a', 'unrequested'));
    await select('requested');
    expect(voice.read).toHaveBeenCalledOnce();
    expect(state()).toMatchObject({ activeModel: 'chat', pendingModel: null, modelFeedback: 'rejected' });
  });

  it('never treats a malformed acknowledgement as success and releases a confirmed expired call', async () => {
    const voice = fixture();
    await state().toggleCall(dial);
    voice.patch.mockResolvedValueOnce(receipt('foreign', 'wrong'));
    voice.read.mockResolvedValueOnce({ ...receipt('call_a', 'wrong'), sessionId: 'different' });
    await select('wrong');
    expect(state()).toMatchObject({ activeModel: 'chat', modelFeedback: 'unconfirmed' });
    voice.patch.mockRejectedValueOnce(new CueMeshLiveError('not_found', 'gone', 404));
    await select('different');
    expect(state()).toMatchObject({ phase: 'ended', activeModel: null, pendingModel: null });
    expect(voice.remove).not.toHaveBeenCalled();
  });
});
