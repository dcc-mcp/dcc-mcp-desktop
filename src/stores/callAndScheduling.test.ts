import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configureLiveCallTransportForTest,
  useLiveCallStore,
} from './useLiveCallStore';
import { useWorkbenchStore } from './useWorkbenchStore';
import { clearTelemetryLogs, getTelemetryLogs } from '../lib/telemetryLogger';
import type { PeerConnectionLike, VoiceDeps } from '@dcc-mcp/live-call/peer';
import {
  CueMeshLiveError,
  type CueMeshLiveEvent,
  type CueMeshLiveInterruptResponse,
  type CueMeshLiveUtteranceResponse,
} from '../api/liveCallClient';

function createFakeVoiceDeps() {
  let channelOnMessage: ((ev: { data: string }) => void) | null = null;
  const sentEvents: string[] = [];
  const fakeTrack = {
    kind: 'audio',
    enabled: true,
    stop: vi.fn(),
  };
  const fakeStream = {
    getTracks: () => [fakeTrack],
    getAudioTracks: () => [fakeTrack],
  };

  const fakeChannel = {
    readyState: 'open',
    send: (data: string) => {
      sentEvents.push(data);
    },
    close: vi.fn(),
    set onmessage(fn: ((ev: { data: string }) => void) | null) {
      channelOnMessage = fn;
    },
    get onmessage() {
      return channelOnMessage;
    },
    onopen: null as (() => void) | null,
    onclose: null as (() => void) | null,
    onerror: null as ((err: unknown) => void) | null,
  };

  const fakePc: PeerConnectionLike = {
    connectionState: 'connected',
    iceGatheringState: 'complete',
    localDescription: { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n' },
    ontrack: null,
    onconnectionstatechange: null,
    addTrack: vi.fn(),
    createDataChannel: () => fakeChannel as unknown as ReturnType<PeerConnectionLike['createDataChannel']>,
    createOffer: async () => ({ type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n' }),
    setLocalDescription: async () => undefined,
    setRemoteDescription: async () => undefined,
    close: vi.fn(),
  };

  const voiceDeps: VoiceDeps = {
    getUserMedia: async () => fakeStream as unknown as Awaited<ReturnType<VoiceDeps['getUserMedia']>>,
    createPeerConnection: () => fakePc,
  };

  return {
    voiceDeps,
    fakeTrack,
    fakePc,
    sentEvents,
    emitRealtime: (payload: Record<string, unknown>) => {
      channelOnMessage?.({ data: JSON.stringify(payload) });
    },
  };
}

describe('Live call environment switching, automated voice loop & thread scheduling isolation', () => {
  beforeEach(() => {
    clearTelemetryLogs();
    configureLiveCallTransportForTest(null);
  });

  afterEach(async () => {
    await useLiveCallStore.getState().hangUp();
    configureLiveCallTransportForTest(null);
  });

  it('skips only current direct voice playback without network stop and resumes at the next audio start', async () => {
    const voice = createFakeVoiceDeps();
    const audio = { muted: false, paused: false, srcObject: null, setAttribute: vi.fn(), play: vi.fn().mockResolvedValue(undefined) };
    vi.stubGlobal('document', { createElement: () => audio });
    vi.stubGlobal('MediaStream', class { addTrack() {} });
    const interruptLiveSession = vi.fn();
    const deleteLiveSession = vi.fn().mockResolvedValue(undefined);
    configureLiveCallTransportForTest({
      voiceDeps: voice.voiceDeps,
      getLiveConfig: async () => null,
      startLiveSession: async () => ({ callId: 'playback', sessionId: 's', agentId: 'a', provider: 'openai', voice: 'alloy', sdp: 'v=0', eventsUrl: '/events' }),
      subscribeLiveEvents: () => () => {},
      interruptLiveSession,
      deleteLiveSession,
    });
    try {
      await useLiveCallStore.getState().toggleCall({ sessionId: 's' });
      voice.fakePc.ontrack?.({ track: voice.fakeTrack });
      await Promise.resolve();
      const snapshot = useLiveCallStore.getState;
      expect(snapshot().playbackReady).toBe(true);
      voice.emitRealtime({ type: 'output_audio_buffer.started', response_id: 'voice-a' });
      snapshot().skipPlayback('stale');
      expect(audio.muted).toBe(false);
      snapshot().skipPlayback('voice-a');
      expect(audio.muted).toBe(true);
      expect(snapshot().speakerMuted).toBe(false);
      voice.emitRealtime({ type: 'output_audio_buffer.stopped', response_id: 'voice-a' });
      voice.emitRealtime({ type: 'output_audio_buffer.started', response_id: 'voice-a' });
      expect(audio.muted).toBe(true);
      expect(snapshot().playback.active).toBe(false);
      voice.emitRealtime({ type: 'output_audio_buffer.started', response_id: 'voice-b' });
      voice.emitRealtime({ type: 'output_audio_buffer.cleared', response_id: 'voice-a' });
      expect(audio.muted).toBe(false);
      expect(snapshot().playback).toMatchObject({ responseId: 'voice-b', active: true, skipped: false });
      snapshot().toggleSpeakerMute();
      voice.emitRealtime({ type: 'output_audio_buffer.started', response_id: 'voice-c' });
      expect(audio.muted).toBe(true);
      expect(snapshot().phase).toBe('live');
      expect(interruptLiveSession).not.toHaveBeenCalled();
      expect(deleteLiveSession).not.toHaveBeenCalled();
      expect(voice.sentEvents).toEqual([]);
      expect(voice.fakeTrack.stop).not.toHaveBeenCalled();
    } finally {
      await useLiveCallStore.getState().hangUp();
      vi.unstubAllGlobals();
    }
  });

  it('allows switching environments during an active call without dropping call phase', async () => {
    useLiveCallStore.setState({
      phase: 'live',
      activeSessionId: 'sess_main',
      activeEnvironmentLabel: 'Main Chat',
      activeProjectDir: null,
      activeDccApp: null,
      activeRailView: 'home',
    });

    await useLiveCallStore.getState().syncEnvironmentContext({
      sessionId: 'sess_maya',
      environmentLabel: 'Maya Lighting · Rigging',
      projectDir: 'D:/projects/hero_rig',
      dccApp: 'maya',
      railView: 'plugins',
    });

    const state = useLiveCallStore.getState();
    expect(state.phase).toBe('live');
    expect(state.activeSessionId).toBe('sess_maya');
    expect(state.activeEnvironmentLabel).toBe('Maya Lighting · Rigging');
    expect(state.activeProjectDir).toBe('D:/projects/hero_rig');
    expect(state.activeDccApp).toBe('maya');
    expect(state.activeRailView).toBe('plugins');

    const logs = getTelemetryLogs({ category: 'live-call' });
    expect(logs.some((e) => e.action === 'live.environment.switched')).toBe(true);
  });

  it('drives a full zero-mic live voice conversation, mid-call environment switch, silent text mode, and clean hangup', async () => {
    const fakeVoice = createFakeVoiceDeps();
    let emitSse: ((ev: CueMeshLiveEvent) => void) | null = null;
    const postedUtterances: Array<{ callId: string; text: string }> = [];
    const patchedSessions: Array<{ callId: string; sessionId?: string | null; context?: string }> = [];
    const deletedCalls: string[] = [];

    configureLiveCallTransportForTest({
      voiceDeps: fakeVoice.voiceDeps,
      getLiveConfig: async () => ({
        approval: { mode: 'auto', voice_max_risk: 'read', always_ui: [] },
        execution_model: 'hunyuan-4-flash',
        execution_effort: 'medium',
        voice: 'alloy',
        voice_model: 'realtime-v1',
      }),
      startLiveSession: async () => ({
        callId: 'call_auto_01',
        sessionId: 'personal_voxy-lead',
        agentId: 'voxy-lead',
        provider: 'openai',
        voice: 'alloy',
        voiceModel: 'realtime-v1',
        model: 'hunyuan-4-flash',
        effort: 'medium',
        sdp: 'v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\n',
        eventsUrl: '/api/v1/live/sessions/call_auto_01/events',
      }),
      updateLiveSession: async (callId, body) => {
        patchedSessions.push({
          callId,
          sessionId: body.sessionId,
          context: body.context,
        });
        return {
          callId,
          sessionId: body.sessionId ?? 'personal_voxy-lead',
          model: 'hunyuan-4-flash',
          effort: 'medium',
          permissionMode: undefined,
          context: body.context,
        };
      },
      deleteLiveSession: async (callId) => {
        deletedCalls.push(callId);
      },
      postLiveUtterance: async (callId, body) => {
        postedUtterances.push({ callId, text: body.text });
        return { accepted: true, runId: 'run_voice_01' };
      },
      subscribeLiveEvents: (_callId, onEvent) => {
        emitSse = onEvent;
        return () => {
          emitSse = null;
        };
      },
    });

    // 1. Connect without a physical microphone
    await useLiveCallStore.getState().toggleCall({
      sessionId: 'personal_voxy-lead',
      agentId: 'voxy-lead',
      model: 'hunyuan-4-flash',
    });

    expect(useLiveCallStore.getState().phase).toBe('live');
    expect(useLiveCallStore.getState().provider).toBe('openai');
    expect(useLiveCallStore.getState().audioStream).not.toBeNull();

    // 2. Deliver synthetic spoken user transcription over the realtime data channel
    fakeVoice.emitRealtime({
      type: 'conversation.item.input_audio_transcription.completed',
      transcript: 'Check Maya scene lights and switch to live viewport',
    });

    expect(postedUtterances).toEqual([
      {
        callId: 'call_auto_01',
        text: 'Check Maya scene lights and switch to live viewport',
      },
    ]);
    expect(useLiveCallStore.getState().phase).toBe('thinking');
    expect(useLiveCallStore.getState().transcriptTurns).toHaveLength(1);
    expect(useLiveCallStore.getState().transcriptTurns[0]).toMatchObject({
      role: 'user',
      text: 'Check Maya scene lights and switch to live viewport',
    });

    // 3. Emit CueMesh tool progress and switch environments mid-call
    emitSse?.({
      seq: 1,
      event: 'live.run.progress',
      data: { tool: 'maya.get_scene_info', status: 'running', detail: 'Inspecting Maya scene lights' },
    });
    expect(useLiveCallStore.getState().progressLabel).toBe('Inspecting Maya scene lights');

    await useLiveCallStore.getState().syncEnvironmentContext({
      sessionId: 'personal_voxy-lead',
      environmentLabel: 'Maya Viewport · Shrine Cabinet',
      dccApp: 'maya',
      railView: 'files',
    });
    expect(useLiveCallStore.getState().phase).toBe('thinking');
    expect(useLiveCallStore.getState().activeDccApp).toBe('maya');
    expect(patchedSessions.some((p) => p.callId === 'call_auto_01' && p.context?.includes('maya'))).toBe(true);

    // 4. Mute speaker (Silent Live Text Output) & receive streaming reply deltas
    useLiveCallStore.getState().toggleSpeakerMute();
    expect(useLiveCallStore.getState().speakerMuted).toBe(true);

    emitSse?.({ seq: 2, event: 'live.reply.delta', data: { delta: 'Found 3 Arnold lights ' } });
    emitSse?.({ seq: 3, event: 'live.reply.delta', data: { delta: 'in Shrine Cabinet.ma.' } });
    emitSse?.({
      seq: 4,
      event: 'live.reply.done',
      data: {
        text: 'Found 3 Arnold lights in Shrine Cabinet.ma.',
        spokenText: 'Found 3 Arnold lights in Shrine Cabinet.',
      },
    });

    const liveState = useLiveCallStore.getState();
    expect(liveState.phase).toBe('live');
    expect(liveState.transcriptTurns).toHaveLength(2);
    expect(liveState.transcriptTurns[1]).toMatchObject({
      role: 'assistant',
      text: 'Found 3 Arnold lights in Shrine Cabinet.ma.',
      streaming: false,
    });

    // 5. Hang up cleanly
    await useLiveCallStore.getState().hangUp();
    expect(useLiveCallStore.getState().phase).toBe('idle');
    expect(useLiveCallStore.getState().audioStream).toBeNull();
    expect(deletedCalls).toEqual(['call_auto_01']);
    expect(fakeVoice.fakeTrack.stop).toHaveBeenCalled();
  });

  describe('live input transcripts', () => {
    async function connectInput(provider: 'codex' | 'openai') {
      const voice = createFakeVoiceDeps();
      const posts: Array<{ text: string; utteranceId: string; final?: boolean }> = [];
      let receive!: (event: CueMeshLiveEvent) => void;
      configureLiveCallTransportForTest({
        voiceDeps: voice.voiceDeps,
        getLiveConfig: async () => ({ approval: { mode: 'ui', voice_max_risk: 'none', always_ui: [] } }),
        startLiveSession: async () => ({
          callId: 'call', sessionId: 'session', provider, sdp: 'answer', voice: 'alloy', eventsUrl: '/events',
        }),
        postLiveUtterance: async (_, body) => {
          posts.push(body);
          return { accepted: true };
        },
        subscribeLiveEvents: (_, callback) => { receive = callback; return () => {}; },
        deleteLiveSession: async () => {},
      });
      await useLiveCallStore.getState().toggleCall();
      return { emit: voice.emitRealtime, posts, receive, state: useLiveCallStore.getState };
    }

    it('keeps a paused caption provisional until the corrected final arrives', async () => {
      const { emit, posts, receive, state } = await connectInput('codex');
      vi.useFakeTimers();
      // The node test environment otherwise skips the browser timeout path.
      vi.stubGlobal('window', { setTimeout, clearTimeout });
      try {
        emit({ type: 'session.input_transcript.delta', delta: 'stop' });
        vi.advanceTimersByTime(1200);
        expect(state()).toMatchObject({ heard: 'stop', phase: 'live', transcriptTurns: [] });
        expect(posts).toHaveLength(0);
        emit({ type: 'session.input_transcript.done', text: 'do not stop', event_id: 'first' });
        emit({ type: 'session.input_transcript.done', text: 'do not stop', event_id: 'echo' });
        expect(posts).toMatchObject([{ text: 'do not stop', final: true }]);
        emit({ type: 'session.input_transcript.delta', delta: 'new' });
        receive({ seq: 1, event: 'live.transcript.done', data: { role: 'user', ...posts[0] } });
        vi.advanceTimersByTime(30000);
        expect(state().heard).toBe('new');
        receive({ seq: 2, event: 'live.transcript.done', data: { role: 'user', text: 'new turn', utteranceId: 'srv_2' } });
        expect(state().transcriptTurns.map(t => t.text)).toEqual(['do not stop', 'new turn']);
        expect(posts).toHaveLength(1);
      } finally {
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    });

    it('retains speech identities past the visible transcript window', async () => {
      const { emit, posts, receive, state } = await connectInput('openai');
      const type = 'conversation.item.input_audio_transcription.completed';
      for (let i = 0; i < 40; i++) {
        emit({ type, item_id: 'item-' + i, transcript: 'command ' + i });
      }
      expect(state().transcriptTurns).toHaveLength(24);
      emit({ type, item_id: 'item-0', transcript: 'command 0' });
      receive({ seq: 1, event: 'live.transcript.done', data: { role: 'user', ...posts[0] } });
      expect(posts).toHaveLength(40);
      expect(state().heard).toBe('command 39');
      expect(state().transcriptTurns.at(-1)?.text).toBe('command 39');
    });

    it('keeps a newer preview intact when the preceding receipt arrives late', async () => {
      const { emit, receive, state, posts } = await connectInput('codex');
      const type = 'session.input_transcript.delta';
      emit({ type, delta: 'next ' });
      receive({ seq: 1, event: 'live.transcript.done', data: { role: 'user', text: 'previous', utteranceId: 'old' } });
      emit({ type, delta: 'question' });
      expect(state().heard).toBe('next question');
      expect(state().transcriptTurns.map(t => t.text)).toEqual(['previous']);
      expect(posts).toHaveLength(0);
    });

    it('keeps an in-progress item separate from another item finishing late', async () => {
      const { emit, state, posts } = await connectInput('openai');
      const delta = 'conversation.item.input_audio_transcription.delta';
      const type = 'conversation.item.input_audio_transcription.completed';
      emit({ type: delta, item_id: 'one', delta: 'old' });
      emit({ type: delta, item_id: 'two', delta: 'next ' });
      emit({ type, item_id: 'one', transcript: 'older task' });
      emit({ type: delta, item_id: 'two', delta: 'scope' });
      expect(state().heard).toBe('next scope');
      expect(posts).toMatchObject([{ text: 'older task' }]);
      emit({ type, item_id: 'two', transcript: 'next scope' });
      expect(posts).toHaveLength(2);
    });

    it('does not carry completed speech IDs into a new call', async () => {
      const frame = { type: 'session.input_transcript.done', text: 'check', item_id: 'first' };
      const a = await connectInput('codex');
      a.emit(frame);
      a.emit(frame);
      await a.state().hangUp();
      const b = await connectInput('codex');
      b.emit(frame);
      expect(a.posts).toHaveLength(1);
      expect(b.posts).toHaveLength(1);
    });

    it('keeps distinct server receipts even when the user repeats the same words', async () => {
      const { emit, receive, state, posts } = await connectInput('codex');
      const receipt = (seq: number, utteranceId: string) =>
        receive({ seq, event: 'live.transcript.done', data: { role: 'user', text: 'yes', utteranceId } });
      receipt(1, 'first');
      receipt(2, 'first');
      receipt(3, 'second');
      emit({ type: 'session.input_transcript.done', text: 'yes' });
      expect(state().transcriptTurns.map(t => t.text)).toEqual(['yes', 'yes']);
      expect(posts).toHaveLength(0);
    });

    it('ignores a replay without swallowing a new item with the same words', async () => {
      const { emit, posts, state } = await connectInput('openai');
      const type = 'conversation.item.input_audio_transcription.completed';
      emit({ type, item_id: 'one', transcript: 'repeat' });
      emit({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'two', delta: 're' });
      emit({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'one', delta: 'old' });
      emit({ type, item_id: 'one', transcript: 'repeat' });
      expect(state().heard).toBe('re');
      expect(posts).toHaveLength(1);
      emit({ type, item_id: 'two', transcript: 'repeat' });
      expect(posts).toHaveLength(2);
      expect(state().transcriptTurns.map(t => t.text)).toEqual(['repeat', 'repeat']);
    });
  });

  describe('interrupting a live turn without hanging up', () => {
    const stopped = { accepted: true, interrupted: true, runId: 'run_a', transport: 'client_managed' } as const;
    const state = useLiveCallStore.getState;

    async function connect(callId = 'call_1') {
      const voice = createFakeVoiceDeps();
      const interrupt = vi.fn(async (): Promise<CueMeshLiveInterruptResponse> => stopped);
      const utterance = vi.fn(async (): Promise<CueMeshLiveUtteranceResponse> => ({
        accepted: true, interrupted: true, cancelledRunId: 'run_a',
      }));
      const remove = vi.fn(async () => undefined);
      const unsubscribe = vi.fn();
      let send!: (event: CueMeshLiveEvent) => void;
      let streamError: ((cause: unknown) => void) | undefined;
      let seq = 0;
      configureLiveCallTransportForTest({
        voiceDeps: voice.voiceDeps,
        getLiveConfig: async () => ({ approval: { mode: 'ui', voice_max_risk: 'none', always_ui: [] } }),
        startLiveSession: async () => ({
          callId, sessionId: 'session_1', provider: 'openai', sdp: 'answer', voice: 'alloy', eventsUrl: '/events',
        }),
        interruptLiveSession: interrupt,
        postLiveUtterance: utterance,
        deleteLiveSession: remove,
        subscribeLiveEvents: (_, callback, options) => {
          send = callback;
          streamError = options?.onError;
          return unsubscribe;
        },
      });
      await state().toggleCall();
      const emit = (event: string, runId: string, data = {}) => send({ seq: ++seq, event, data: { runId, ...data } });
      emit('live.run.progress', 'run_a', { detail: 'running A' });
      return { voice, interrupt, utterance, remove, unsubscribe, emit, streamError };
    }

    it('keeps the call badge and interrupt on the confirmed conversation until a matching receipt', async () => {
      const { interrupt, remove } = await connect();
      type Receipt = { callId: string; sessionId?: string | null } | null;
      let receipt: Receipt = { callId: 'call_1', sessionId: 'session_1' };
      configureLiveCallTransportForTest({
        updateLiveSession: async () => receipt,
        interruptLiveSession: interrupt,
        deleteLiveSession: remove,
      });
      await state().syncEnvironmentContext({ sessionId: 'session_1', environmentLabel: 'First', projectDir: 'one' });
      const confirmed = { activeSessionId: 'session_1', activeEnvironmentLabel: 'First', activeProjectDir: 'one' };
      const next = { sessionId: 'session_2', environmentLabel: 'Second', projectDir: 'two' };

      // CueMesh can acknowledge the options PATCH while retaining its original session.
      const pending = state().syncEnvironmentContext(next);
      expect(state()).toMatchObject(confirmed);
      await pending;
      expect(state()).toMatchObject(confirmed);
      await state().syncEnvironmentContext({ sessionId: 'draft:local', environmentLabel: 'Draft' });
      expect(state()).toMatchObject(confirmed);
      for (const invalid of [null, { callId: 'call_1' }, { callId: 'other', sessionId: 'session_2' }]) {
        receipt = invalid;
        await state().syncEnvironmentContext(next);
        expect(state()).toMatchObject(confirmed);
      }
      await state().interruptTurn();
      expect(interrupt).toHaveBeenCalledTimes(1);
      expect(interrupt.mock.calls[0]).toContain('call_1');
      expect(remove).not.toHaveBeenCalled();
      expect(getTelemetryLogs({ category: 'live-call' }).filter(
        entry => entry.action === 'live.environment.switched',
      )).toHaveLength(1);

      receipt = { callId: 'call_1', sessionId: 'session_2' };
      await state().syncEnvironmentContext(next);
      expect(state()).toMatchObject({
        activeSessionId: 'session_2', activeEnvironmentLabel: 'Second', activeProjectDir: 'two',
      });
    });

    it('coalesces concurrent interrupts, accepts one terminal reply and keeps media and SSE live', async () => {
      expect(await state().interruptTurn()).toBeNull();
      const { voice, interrupt, utterance, remove, unsubscribe, emit } = await connect();
      const stream = state().audioStream;
      emit('live.reply.delta', 'run_a', { delta: 'partial' });
      await expect(Promise.all([state().interruptTurn(), state().interruptTurn()])).resolves.toEqual([stopped, stopped]);
      expect(interrupt).toHaveBeenCalledTimes(1);
      expect(interrupt.mock.calls[0]).toContain('call_1');
      emit('live.interrupted', 'run_a', { transport: 'client_managed' });
      for (let i = 0; i < 2; i++) emit('live.reply.done', 'run_a', { cancelled: true, text: 'Stopped A' });
      emit('live.run.progress', 'run_a', { detail: 'late' });
      emit('live.reply.delta', 'run_a', { delta: 'stale' });
      expect(state()).toMatchObject({ phase: 'live', progressLabel: '', caption: 'Stopped A' });
      expect(state().transcriptTurns).toMatchObject([
        { text: 'partial', streaming: false }, { text: 'Stopped A', streaming: false },
      ]);
      expect(voice.sentEvents).toEqual([]);
      expect(state().audioStream).toBe(stream);
      expect(voice.fakeTrack.stop).not.toHaveBeenCalled();
      expect(voice.fakePc.close).not.toHaveBeenCalled();
      expect(utterance).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(unsubscribe).not.toHaveBeenCalled();
      emit('live.run.progress', 'run_b', { detail: 'running B' });
      expect(state().progressLabel).toBe('running B');
    });

    it('shares pending feedback across views, keeps both mute settings and rearms on a bare run start', async () => {
      const { emit, interrupt, voice } = await connect();
      state().toggleMute();
      state().toggleSpeakerMute();
      const request = state().interruptTurn();
      expect(state().interruptStatus).toBe('pending');
      await request;
      expect(state()).toMatchObject({
        interruptStatus: 'stopped', phase: 'live', muted: true, speakerMuted: true,
      });
      expect(voice.fakeTrack.enabled).toBe(false);
      expect(await state().interruptTurn()).toBeNull();
      expect(interrupt).toHaveBeenCalledOnce();
      emit('live.run.progress', 'run_b', { stage: 'started' });
      expect(state()).toMatchObject({ interruptStatus: 'ready', phase: 'thinking' });
      emit('live.reply.done', 'run_a', { cancelled: true, text: 'Old stop' });
      expect(state()).toMatchObject({ interruptStatus: 'ready', phase: 'thinking', caption: '' });
    });

    it('prefers a confirmed SSE stop over a late transport failure and releases the next turn', async () => {
      const { emit, interrupt } = await connect();
      let reject!: (error: Error) => void;
      interrupt.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
      const request = state().interruptTurn();
      emit('live.interrupted', 'run_a');
      expect(state().interruptStatus).toBe('stopped');
      emit('live.run.progress', 'run_b', { detail: 'B' });
      interrupt.mockResolvedValueOnce({ ...stopped, runId: 'run_b' });
      const next = state().interruptTurn();
      expect(state().interruptStatus).toBe('pending');
      reject(new Error('lost'));
      await expect(request).resolves.toBeNull();
      await expect(next).resolves.toMatchObject({ runId: 'run_b' });
      expect(state().interruptStatus).toBe('stopped');
      expect(interrupt).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['interrupt_unsupported', 404, 'unsupported'],
      ['not_found', 404, 'expired'],
      ['runtime_changed', 0, 'changed'],
      ['forbidden', 403, 'denied'],
      ['unauthorized', 401, 'denied'],
      ['not_found', 403, 'denied'],
      ['interrupt_unconfirmed', 0, 'unconfirmed'],
      ['http_500', 500, 'unconfirmed'],
    ] as const)('reports %s without replacing the progress or closing the call', async (code, status, expected) => {
      const { interrupt, remove, voice } = await connect();
      const error = new CueMeshLiveError(code, 'private service detail', status);
      interrupt.mockRejectedValueOnce(error);
      await expect(state().interruptTurn()).rejects.toBe(error);
      expect(state()).toMatchObject({
        phase: 'thinking', interruptStatus: expected, progressLabel: 'running A', caption: '',
      });
      expect(remove).not.toHaveBeenCalled();
      expect(voice.fakePc.close).not.toHaveBeenCalled();
      await state().hangUp();
      expect(state().interruptStatus).toBe('ready');
    });

    it('reports an empty queue without claiming success, then clears the notice on new work', async () => {
      const { emit, interrupt } = await connect();
      interrupt.mockResolvedValueOnce({ ...stopped, interrupted: false, runId: null });
      await state().interruptTurn();
      expect(state().interruptStatus).toBe('empty');
      emit('live.run.progress', 'run_b', { stage: 'started' });
      expect(state().interruptStatus).toBe('ready');
    });

    it('ignores a late rejection after newer work has taken over', async () => {
      const { emit, interrupt } = await connect();
      interrupt.mockRejectedValueOnce(new Error('lost'));
      const request = state().interruptTurn();
      emit('live.run.progress', 'run_b', { detail: 'running B' });
      await expect(request).resolves.toBeNull();
      expect(state()).toMatchObject({ interruptStatus: 'ready', progressLabel: 'running B' });
    });

    it('protects new speech before the next run gets an ID and keeps partial text without a terminal event', async () => {
      const { emit, voice, interrupt } = await connect();
      emit('live.reply.delta', 'run_a', { delta: 'partial A' });
      await state().interruptTurn();
      expect(state().transcriptTurns).toMatchObject([{ text: 'partial A', streaming: false }]);
      voice.emitRealtime({ type: 'session.input_transcript.done', text: 'next task' });
      emit('live.reply.done', 'run_a', { cancelled: true, text: 'late A' });
      expect(state()).toMatchObject({ interruptStatus: 'ready', phase: 'thinking' });
      expect(state().transcriptTurns.map((turn) => turn.text)).toEqual(['partial A', 'next task']);
      interrupt.mockResolvedValueOnce({ ...stopped, runId: 'run_b' });
      const next = state().interruptTurn();
      emit('live.run.progress', 'run_b', { stage: 'started' });
      await expect(next).resolves.toMatchObject({ runId: 'run_b' });
      expect(state().interruptStatus).toBe('stopped');
    });

    it('clears pending when the old stop event overtakes HTTP after another task has started', async () => {
      const { emit, interrupt } = await connect();
      const request = state().interruptTurn();
      emit('live.run.progress', 'run_b', { detail: 'running B' });
      emit('live.interrupted', 'run_a');
      expect(state()).toMatchObject({ interruptStatus: 'ready', progressLabel: 'running B' });
      await expect(request).resolves.toBeNull();
      interrupt.mockResolvedValueOnce({ ...stopped, runId: 'run_b' });
      await state().interruptTurn();
      expect(interrupt).toHaveBeenCalledTimes(2);
    });

    it('never reopens a failed call on a late stop acknowledgement', async () => {
      const { interrupt, voice, emit } = await connect();
      const request = state().interruptTurn();
      voice.fakePc.connectionState = 'failed';
      voice.fakePc.onconnectionstatechange?.();
      await expect(request).resolves.toBeNull();
      emit('live.interrupted', 'run_a');
      voice.fakePc.connectionState = 'connected';
      voice.fakePc.onconnectionstatechange?.();
      expect(state()).toMatchObject({ phase: 'error', interruptStatus: 'ready' });
      expect(interrupt).toHaveBeenCalledOnce();
    });

    it('honors a spoken stop once and never re-posts it as an interrupt', async () => {
      const { voice, utterance, interrupt, emit } = await connect();
      voice.emitRealtime({ type: 'session.input_transcript.done', text: '停止' });
      await vi.waitFor(() => expect(state().phase).toBe('live'));
      expect(utterance).toHaveBeenCalledOnce();
      expect(interrupt).not.toHaveBeenCalled();
      emit('live.interrupted', 'run_a', { reason: 'voice_stop' });
      emit('live.reply.done', 'run_a', { cancelled: true, text: 'Stopped A' });
      expect(state().transcriptTurns.map((turn) => turn.text)).toEqual(['停止', 'Stopped A']);
    });

    it('returns to listening when CueMesh accepts a spoken stop with no task', async () => {
      const { voice, emit, utterance, interrupt } = await connect();
      emit('live.reply.done', 'run_a', { text: 'Complete' });
      utterance.mockResolvedValueOnce({ accepted: true, interrupted: false, cancelledRunId: null });
      voice.emitRealtime({ type: 'session.input_transcript.done', text: 'stop' });
      await vi.waitFor(() => expect(state().interruptStatus).toBe('empty'));
      expect(state()).toMatchObject({ phase: 'live', caption: 'Complete' });
      expect(interrupt).not.toHaveBeenCalled();
    });

    it('keeps a successful reply if completion beats the interrupt response', async () => {
      const { emit, interrupt } = await connect();
      interrupt.mockResolvedValueOnce({ ...stopped, interrupted: false, runId: null });
      const request = state().interruptTurn();
      emit('live.reply.done', 'run_a', { text: 'Complete' });
      await request;
      expect(state()).toMatchObject({ phase: 'live', caption: 'Complete', interruptStatus: 'ready' });
      expect(state().transcriptTurns.map((turn) => turn.text)).toEqual(['Complete']);
    });

    it('keeps a delayed successful reply out of the newer turn and never speaks it twice', async () => {
      const { emit, voice, interrupt } = await connect();
      emit('live.reply.delta', 'run_a', { delta: 'partial A' });
      interrupt.mockResolvedValueOnce({ ...stopped, interrupted: false, runId: null });
      const request = state().interruptTurn();
      emit('live.reply.delta', 'run_b', { delta: 'partial B' });
      await request;
      for (let i = 0; i < 2; i++) emit('live.reply.done', 'run_a', { text: 'Complete A' });
      expect(state()).toMatchObject({ caption: 'partial B', interruptStatus: 'ready' });
      expect(state().transcriptTurns).toMatchObject([
        { text: 'Complete A', streaming: false }, { text: 'partial B', streaming: true },
      ]);
      expect(voice.sentEvents).toEqual([]);
    });

    it('does not let a lost utterance response undo a confirmed spoken interruption', async () => {
      const { voice, emit, utterance, interrupt } = await connect();
      utterance.mockRejectedValueOnce(new Error('lost response'));
      voice.emitRealtime({ type: 'session.input_transcript.done', text: 'stop' });
      emit('live.interrupted', 'run_a', { reason: 'voice_stop' });
      emit('live.reply.done', 'run_a', { cancelled: true, text: 'Stopped A' });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(state()).toMatchObject({ phase: 'live', progressLabel: '', caption: 'Stopped A' });
      expect(utterance).toHaveBeenCalledOnce();
      expect(interrupt).not.toHaveBeenCalled();
    });

    it('accepts the authoritative stop even when the spoken request fails before the event', async () => {
      const { voice, emit, utterance, interrupt, remove } = await connect();
      utterance.mockRejectedValueOnce(new Error('private service detail'));
      voice.emitRealtime({ type: 'session.input_transcript.done', text: 'stop' });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(state().caption).not.toContain('private service detail');
      emit('live.interrupted', 'run_a');
      emit('live.reply.done', 'run_a', { cancelled: true, text: 'Stopped A' });
      expect(state()).toMatchObject({ phase: 'live', interruptStatus: 'stopped', caption: 'Stopped A' });
      expect(utterance).toHaveBeenCalledOnce();
      expect(interrupt).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(voice.fakeTrack.stop).not.toHaveBeenCalled();
    });

    it.each([
      { accepted: true, interrupted: false, cancelledRunId: 'run_a' },
      { accepted: true, interrupted: true, cancelledRunId: null },
      { accepted: false, interrupted: true, cancelledRunId: 'run_a' },
    ])('never confirms a contradictory spoken stop %j', async (ack) => {
      const { voice, utterance, interrupt } = await connect();
      utterance.mockResolvedValueOnce(ack);
      voice.emitRealtime({ type: 'session.input_transcript.done', text: 'stop' });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(state()).toMatchObject({ phase: 'thinking', progressLabel: 'running A', interruptStatus: 'unconfirmed' });
      expect(interrupt).not.toHaveBeenCalled();
    });

    it('keeps newer run progress when a late interrupt and cancellation refer to another run', async () => {
      const { emit, interrupt } = await connect();
      const result = state().interruptTurn();
      emit('live.run.progress', 'run_b', { detail: 'running B' });
      await expect(state().interruptTurn()).resolves.toBeNull();
      expect(interrupt).toHaveBeenCalledTimes(1);
      await result;
      emit('live.interrupted', 'run_a');
      emit('live.reply.done', 'run_a', { text: 'Stopped A', cancelled: true });
      expect(state()).toMatchObject({ progressLabel: 'running B', phase: 'thinking', caption: '' });
      emit('live.interrupted', 'run_b');
      expect(state()).toMatchObject({ progressLabel: '', phase: 'live' });
    });

    it('separates a new reply from the interrupted partial even if the terminal event is late', async () => {
      const { emit } = await connect();
      emit('live.reply.delta', 'run_a', { delta: 'partial A' });
      emit('live.interrupted', 'run_a');
      emit('live.reply.delta', 'run_b', { delta: 'new B' });
      emit('live.reply.done', 'run_a', { cancelled: true, text: 'Stopped A' });
      expect(state().caption).toBe('new B');
      expect(state().transcriptTurns).toMatchObject([
        { text: 'partial A', streaming: false }, { text: 'new B', streaming: true },
      ]);
    });

    it('does not claim cancellation or retry on idle, unsupported or lost responses', async () => {
      const { interrupt, remove, utterance } = await connect();
      interrupt.mockResolvedValueOnce({ ...stopped, interrupted: false, runId: null })
        .mockRejectedValueOnce(new CueMeshLiveError('interrupt_unsupported', 'unsupported', 405))
        .mockRejectedValueOnce(new Error('lost'));
      await expect(state().interruptTurn()).resolves.toMatchObject({ interrupted: false });
      await expect(state().interruptTurn()).rejects.toMatchObject({ code: 'interrupt_unsupported' });
      await expect(state().interruptTurn()).rejects.toThrow('lost');
      expect(interrupt).toHaveBeenCalledTimes(3);
      expect(remove).not.toHaveBeenCalled();
      expect(utterance).not.toHaveBeenCalled();
      expect(state()).toMatchObject({ phase: 'thinking', progressLabel: 'running A' });
    });

    it('keeps a terminal call closed when an interrupt fails late', async () => {
      const { emit, interrupt } = await connect();
      interrupt.mockRejectedValueOnce(new Error('lost'));
      const response = state().interruptTurn();
      emit('live.closed', 'run_a');
      await expect(response).resolves.toBeNull();
      await expect(state().interruptTurn()).resolves.toBeNull();
      expect(state().phase).toBe('ended');
      expect(interrupt).toHaveBeenCalledOnce();
    });

    it('ends an expired event subscription locally without sending DELETE or replaying the stop', async () => {
      const { voice, interrupt, remove, unsubscribe, streamError } = await connect();
      const pending = state().interruptTurn();
      streamError?.(new CueMeshLiveError('not_found', 'private detail', 404));
      expect(await pending).toBeNull();
      expect(state()).toMatchObject({ phase: 'ended', activeSessionId: null, audioStream: null });
      expect(voice.fakeTrack.stop).toHaveBeenCalledOnce();
      expect(unsubscribe).toHaveBeenCalledOnce();
      expect(interrupt).toHaveBeenCalledOnce();
      expect(remove).not.toHaveBeenCalled();
      const next = await connect('call_2');
      streamError?.(new CueMeshLiveError('not_found', 'old call', 404));
      expect(state().progressLabel).toBe('running A');
      expect(next.voice.fakeTrack.stop).not.toHaveBeenCalled();
    });

    it('reconciles an ambiguous POST through the real event client and store without a second stop', async () => {
      vi.useFakeTimers();
      const voice = createFakeVoiceDeps();
      const remove = vi.fn(async () => undefined);
      const progress = 'id: 1\nevent: live.run.progress\ndata: {"runId":"a","stage":"started"}\n\n';
      const wire = vi.fn(async (url: string, init: RequestInit) => {
        if (init.method === 'POST') return new Response('{"accepted":true}', { status: 202 });
        if (url.endsWith('after=0')) return new Response(progress);
        return new Response(progress +
          'id: 2\nevent: live.interrupted\ndata: {"runId":"a","transport":"client_managed"}\n\n' +
          'id: 3\nevent: live.reply.done\ndata: {"runId":"a","cancelled":true,"text":"Stopped"}\n\n');
      });
      vi.stubGlobal('fetch', wire);
      configureLiveCallTransportForTest({
        voiceDeps: voice.voiceDeps,
        getLiveConfig: async () => ({ approval: { mode: 'ui', voice_max_risk: 'none', always_ui: [] } }),
        startLiveSession: async () => ({
          callId: 'call', sessionId: 'session', provider: 'openai', sdp: 'answer', voice: 'alloy', eventsUrl: '/events',
        }),
        deleteLiveSession: remove,
      });
      try {
        await state().toggleCall();
        await vi.advanceTimersByTimeAsync(0);
        await expect(state().interruptTurn()).rejects.toMatchObject({ code: 'interrupt_unconfirmed' });
        expect(state()).toMatchObject({ phase: 'thinking', interruptStatus: 'unconfirmed' });
        await vi.advanceTimersByTimeAsync(500);
        expect(state()).toMatchObject({ phase: 'live', interruptStatus: 'stopped', caption: 'Stopped' });
        expect(state().transcriptTurns.map((turn) => turn.text)).toEqual(['Stopped']);
        expect(voice.sentEvents).toEqual([]);
        expect(voice.fakeTrack.stop).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        await state().hangUp();
        await vi.advanceTimersByTimeAsync(30000);
        expect(wire.mock.calls.map(([url, init]) => [init.method, url.split('/call/')[1]])).toEqual([
          ['GET', 'events?after=0'], ['POST', 'interrupt'], ['GET', 'events?after=1'],
        ]);
      } finally {
        vi.useRealTimers();
        vi.unstubAllGlobals();
      }
    });

    it('does not poll after a failed peer connection or let old events resurrect it', async () => {
      const { voice, unsubscribe, emit } = await connect();
      voice.fakePc.connectionState = 'failed';
      voice.fakePc.onconnectionstatechange?.();
      emit('live.interrupted', 'run_a');
      expect(unsubscribe).toHaveBeenCalledOnce();
      expect(state().phase).toBe('error');
    });

    it('discards old acknowledgements and events after hangup and redial', async () => {
      const old = await connect();
      let release!: (ack: CueMeshLiveInterruptResponse) => void;
      old.interrupt.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
      const first = state().interruptTurn();
      await state().hangUp();
      const next = await connect('call_2');
      release(stopped);
      expect(await first).toBeNull();
      old.emit('live.interrupted', 'run_a');
      old.emit('live.reply.done', 'run_a', { cancelled: true, text: 'Old call' });
      expect(state()).toMatchObject({ phase: 'thinking', progressLabel: 'running A', caption: '' });
      await state().interruptTurn();
      expect(next.interrupt.mock.calls[0]).toContain('call_2');
    });
  });

  it('keeps a DCC call on its admitted session, PID and model across view changes', async () => {
    const voice = createFakeVoiceDeps();
    const dccTarget = { app: 'blender', instanceId: '6c8fc058-ac66-4dca-8efa-ca4ed9a14633', pid: 43 };
    const binding = { dccTarget, stillCurrent: () => true };
    const media = vi.spyOn(voice.voiceDeps, 'getUserMedia');
    const update = vi.fn();
    const stop = vi.fn().mockResolvedValue(undefined);
    const start = vi.fn().mockResolvedValue({
      callId: 'call_bound', sessionId: 'ses_bound', agentId: 'assistant', dccTarget,
      provider: 'openai', model: 'local-session-model', sdp: 'v=0', eventsUrl: '/events',
    });
    configureLiveCallTransportForTest({
      voiceDeps: voice.voiceDeps,
      getLiveConfig: async () => ({
        approval: { mode: 'auto', voice_max_risk: 'read', always_ui: [] },
        execution_model: 'other-saved-model',
      }),
      startLiveSession: start, updateLiveSession: update, deleteLiveSession: stop,
      subscribeLiveEvents: () => () => undefined,
    });
    const options = { binding, sessionId: 'ses_bound', agentId: 'assistant', model: 'local-session-model' };
    const store = useLiveCallStore.getState;
    await Promise.all([store().toggleCall(options), store().toggleCall(options)]);
    await store().toggleCall(options);
    expect(start).toHaveBeenCalledTimes(1);
    expect(media).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({
      dccTarget, sessionId: options.sessionId, model: options.model, replaceExisting: false,
    }));
    expect(stop).not.toHaveBeenCalled();
    await store().syncEnvironmentContext({ sessionId: 'ses_foreign', dccApp: 'maya' });
    await store().syncRunOptions({ sessionId: 'ses_foreign', model: 'foreign' });
    expect(update).not.toHaveBeenCalled();
    expect(store().activeSessionId).toBe('ses_bound');
    expect(store().activeDccTarget).toEqual(dccTarget);
    expect(store().activeModel).toBe(options.model);
    store().toggleMute();
    expect(voice.fakeTrack.enabled).toBe(false);
    await store().hangUp();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(voice.fakeTrack.stop).toHaveBeenCalled();
    expect(store().activeDccTarget).toBeNull();
  });

  it('refuses stale bindings both before media and before the session POST', async () => {
    const voice = createFakeVoiceDeps();
    const media = vi.spyOn(voice.voiceDeps, 'getUserMedia');
    const start = vi.fn();
    let live = false;
    const binding = {
      dccTarget: { app: 'maya', instanceId: '6c8fc058-ac66-4dca-8efa-ca4ed9a14633', pid: 33 },
      stillCurrent: () => live,
    };
    configureLiveCallTransportForTest({
      voiceDeps: voice.voiceDeps,
      getLiveConfig: async () => { live = false; return null; },
      startLiveSession: start,
    });
    const options = { binding, sessionId: 'ses_bound' };
    await expect(useLiveCallStore.getState().toggleCall(options)).rejects.toThrow();
    expect(media).not.toHaveBeenCalled();
    live = true;
    await useLiveCallStore.getState().toggleCall(options);
    expect(media).toHaveBeenCalledTimes(1);
    expect(voice.fakeTrack.stop).toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(useLiveCallStore.getState().activeDccTarget).toBeNull();
  });

  it('serializes concurrent dials from two UI entries into a single call', async () => {
    const fakeVoice = createFakeVoiceDeps();
    let getUserMediaCalls = 0;
    let startSessionCalls = 0;
    const originalGetUserMedia = fakeVoice.voiceDeps.getUserMedia;
    fakeVoice.voiceDeps.getUserMedia = async (constraints) => {
      getUserMediaCalls += 1;
      return originalGetUserMedia(constraints);
    };

    configureLiveCallTransportForTest({
      voiceDeps: fakeVoice.voiceDeps,
      getLiveConfig: async () => ({
        approval: { mode: 'auto', voice_max_risk: 'read', always_ui: [] },
        execution_model: 'hunyuan-4-flash',
        execution_effort: 'medium',
        voice: 'alloy',
        voice_model: 'realtime-v1',
      }),
      startLiveSession: async () => {
        startSessionCalls += 1;
        return {
          callId: 'call_concurrent_01',
          sessionId: 'personal_voxy-lead',
          agentId: 'voxy-lead',
          provider: 'openai',
          voice: 'alloy',
          voiceModel: 'realtime-v1',
          model: 'hunyuan-4-flash',
          effort: 'medium',
          sdp: 'v=0\r\no=- 3 3 IN IP4 127.0.0.1\r\n',
          eventsUrl: '/api/v1/live/sessions/call_concurrent_01/events',
        };
      },
      subscribeLiveEvents: () => () => undefined,
      deleteLiveSession: async () => undefined,
    });

    // Two independent UI entries dial in the same tick. `activeDial` is still
    // null at this point; only a store-level in-flight guard prevents a second
    // microphone stream and peer connection.
    const first = useLiveCallStore.getState().toggleCall({ sessionId: 'personal_voxy-lead' });
    const second = useLiveCallStore.getState().toggleCall({ sessionId: 'personal_voxy-lead' });
    await Promise.all([first, second]);

    expect(getUserMediaCalls).toBe(1);
    expect(startSessionCalls).toBe(1);
    expect(useLiveCallStore.getState().phase).toBe('live');
  });

  it('keeps the confirmed call identity when an environment PATCH fails', async () => {
    const fakeVoice = createFakeVoiceDeps();
    let failPatch = true;
    configureLiveCallTransportForTest({
      voiceDeps: fakeVoice.voiceDeps,
      getLiveConfig: async () => ({
        approval: { mode: 'auto', voice_max_risk: 'read', always_ui: [] },
        execution_model: 'hunyuan-4-flash',
        execution_effort: 'medium',
        voice: 'alloy',
        voice_model: 'realtime-v1',
      }),
      startLiveSession: async () => ({
        callId: 'call_patch_01',
        sessionId: 'sess_old',
        agentId: 'voxy-lead',
        provider: 'openai',
        voice: 'alloy',
        voiceModel: 'realtime-v1',
        model: 'hunyuan-4-flash',
        effort: 'medium',
        sdp: 'v=0\r\no=- 5 5 IN IP4 127.0.0.1\r\n',
        eventsUrl: '/api/v1/live/sessions/call_patch_01/events',
      }),
      updateLiveSession: async (callId, body) => {
        if (failPatch) throw new Error('backend rejected sessionId');
        return { callId, sessionId: body.sessionId ?? 'sess_old' };
      },
      subscribeLiveEvents: () => () => undefined,
      deleteLiveSession: async () => undefined,
    });

    await useLiveCallStore.getState().toggleCall({ sessionId: 'sess_old' });
    expect(useLiveCallStore.getState().activeSessionId).toBe('sess_old');

    // Failed PATCH leaves the confirmed identity unchanged.
    await useLiveCallStore.getState().syncEnvironmentContext({ sessionId: 'sess_new' });
    expect(useLiveCallStore.getState().activeSessionId).toBe('sess_old');
    expect(getTelemetryLogs({ category: 'live-call' }).some(
      (e) => e.action === 'live.environment.sync_fallback',
    )).toBe(true);

    // A later successful PATCH commits the new identity.
    failPatch = false;
    await useLiveCallStore.getState().syncEnvironmentContext({ sessionId: 'sess_new' });
    expect(useLiveCallStore.getState().activeSessionId).toBe('sess_new');
  });

  it('retains an earlier successful PATCH when a newer overlapping PATCH fails', async () => {
    const fakeVoice = createFakeVoiceDeps();
    type Ack = { callId: string; sessionId?: string | null };
    const patchCalls: Array<{ sessionId: string | null | undefined; settle: (ok: boolean) => void }> = [];
    configureLiveCallTransportForTest({
      voiceDeps: fakeVoice.voiceDeps,
      getLiveConfig: async () => ({
        approval: { mode: 'auto', voice_max_risk: 'read', always_ui: [] },
        execution_model: 'hunyuan-4-flash',
        execution_effort: 'medium',
        voice: 'alloy',
        voice_model: 'realtime-v1',
      }),
      startLiveSession: async () => ({
        callId: 'call_seq_01',
        sessionId: 'sess_0',
        agentId: 'voxy-lead',
        provider: 'openai',
        voice: 'alloy',
        voiceModel: 'realtime-v1',
        model: 'hunyuan-4-flash',
        effort: 'medium',
        sdp: 'v=0\r\no=- 6 6 IN IP4 127.0.0.1\r\n',
        eventsUrl: '/api/v1/live/sessions/call_seq_01/events',
      }),
      updateLiveSession: async (callId, body) => new Promise<Ack | null>((resolve, reject) => {
        patchCalls.push({
          sessionId: body.sessionId,
          settle: (ok) => {
            if (ok) resolve({ callId, sessionId: body.sessionId ?? 'sess_0' });
            else reject(new Error('newer PATCH rejected'));
          },
        });
      }),
      subscribeLiveEvents: () => () => undefined,
      deleteLiveSession: async () => undefined,
    });

    await useLiveCallStore.getState().toggleCall({ sessionId: 'sess_0' });
    const b1 = useLiveCallStore.getState().syncEnvironmentContext({ sessionId: 'sess_1' });
    const b2 = useLiveCallStore.getState().syncEnvironmentContext({ sessionId: 'sess_2' });
    await Promise.resolve();
    expect(patchCalls).toHaveLength(2);

    // First PATCH succeeds, second fails: the settled identity must be sess_1.
    patchCalls[0].settle(true);
    patchCalls[1].settle(false);
    await Promise.all([b1, b2]);
    expect(useLiveCallStore.getState().activeSessionId).toBe('sess_1');
  });

  it('releases late resources when hang-up cancels a pending call start', async () => {
    const fakeVoice = createFakeVoiceDeps();
    type Started = {
      callId: string; sessionId: string; agentId: string; provider: string;
      voice: string; voiceModel: string; model: string; effort: string;
      sdp: string; eventsUrl: string;
    };
    let resolveStart: ((value: Started) => void) | null = null;
    let signalStartCalled: (() => void) | null = null;
    const startedPromise = new Promise<Started>((resolve) => { resolveStart = resolve; });
    const startCalled = new Promise<void>((resolve) => { signalStartCalled = resolve; });
    const deletedCalls: string[] = [];
    configureLiveCallTransportForTest({
      voiceDeps: fakeVoice.voiceDeps,
      getLiveConfig: async () => ({
        approval: { mode: 'auto', voice_max_risk: 'read', always_ui: [] },
        execution_model: 'hunyuan-4-flash',
        execution_effort: 'medium',
        voice: 'alloy',
        voice_model: 'realtime-v1',
      }),
      startLiveSession: async () => {
        signalStartCalled?.();
        return startedPromise;
      },
      subscribeLiveEvents: () => () => undefined,
      deleteLiveSession: async (callId) => { deletedCalls.push(callId); },
    });

    const starting = useLiveCallStore.getState().toggleCall({ sessionId: 'sess_late' });
    // Wait until startSession is actually pending, then cancel via hang-up so
    // the post-start cancellation branch must release the late session.
    await startCalled;
    await useLiveCallStore.getState().hangUp();
    resolveStart?.({
      callId: 'call_late_01', sessionId: 'sess_late', agentId: 'voxy-lead',
      provider: 'openai', voice: 'alloy', voiceModel: 'realtime-v1',
      model: 'hunyuan-4-flash', effort: 'medium',
      sdp: 'v=0\r\no=- 9 9 IN IP4 127.0.0.1\r\n',
      eventsUrl: '/api/v1/live/sessions/call_late_01/events',
    });
    await starting;

    expect(useLiveCallStore.getState().phase).toBe('idle');
    expect(deletedCalls).toContain('call_late_01');
    expect(fakeVoice.fakeTrack.stop).toHaveBeenCalled();
  });

  it('preserves per-thread composer drafts when switching between threads', async () => {
    const store = useWorkbenchStore.getState();
    useWorkbenchStore.setState({
      activeThreadId: 'thread_a',
      composerText: '',
      draftsByThreadId: {},
      threads: [
        {
          id: 'thread_a',
          cuemeshSessionId: 'thread_a',
          agentId: 'voxy-lead',
          title: 'Thread A',
          updatedAt: new Date().toISOString(),
          turns: [],
          running: false,
          eventCursor: -1,
          isDraft: true,
        },
        {
          id: 'thread_b',
          cuemeshSessionId: 'thread_b',
          agentId: 'voxy-lead',
          title: 'Thread B',
          updatedAt: new Date().toISOString(),
          turns: [],
          running: false,
          eventCursor: -1,
          isDraft: true,
        },
      ],
    });

    useWorkbenchStore.getState().setComposerText('Draft intended only for Thread A');
    await store.selectThread('thread_b');
    expect(useWorkbenchStore.getState().composerText).toBe('');

    useWorkbenchStore.getState().setComposerText('Draft for Thread B');
    await store.selectThread('thread_a');
    expect(useWorkbenchStore.getState().composerText).toBe('Draft intended only for Thread A');
  });

  it('tags manually enqueued prompts with the active threadId to prevent cross-thread leakage', () => {
    useWorkbenchStore.setState({
      activeThreadId: 'thread_maya',
      composerText: 'Check Maya shader bindings',
      queuedPrompts: [],
    });

    useWorkbenchStore.getState().enqueueComposerPrompt();

    const queued = useWorkbenchStore.getState().queuedPrompts;
    expect(queued).toHaveLength(1);
    expect(queued[0].threadId).toBe('thread_maya');
    expect(queued[0].text).toBe('Check Maya shader bindings');
    expect(useWorkbenchStore.getState().composerText).toBe('');
  });
});
