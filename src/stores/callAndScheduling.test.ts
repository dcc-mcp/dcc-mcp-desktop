import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configureLiveCallTransportForTest,
  useLiveCallStore,
} from './useLiveCallStore';
import { useWorkbenchStore } from './useWorkbenchStore';
import { clearTelemetryLogs, getTelemetryLogs } from '../lib/telemetryLogger';
import type { PeerConnectionLike, VoiceDeps } from '@dcc-mcp/live-call/peer';
import type { CueMeshLiveEvent } from '../api/liveCallClient';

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
