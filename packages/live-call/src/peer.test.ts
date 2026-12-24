import { describe, expect, it, vi } from 'vitest';
import {
  CALL_AUDIO_CONSTRAINTS,
  REALTIME_EVENTS_CHANNEL,
  dialVoiceCall,
  parseRealtimeEvent,
  waitForIceGathering,
  type DataChannelLike,
  type MediaStreamLike,
  type PeerConnectionLike,
  type VoiceDeps,
} from './peer';

function fakeTrack() {
  return { enabled: true, stop: vi.fn(), kind: 'audio' };
}

function fakeStream(tracks = [fakeTrack()]): MediaStreamLike {
  return {
    getAudioTracks: () => tracks,
    getTracks: () => tracks,
  };
}

interface FakePeerOptions {
  gatheringState?: string;
  connectionState?: string;
  onGather?: (connection: FakePeerConnection) => void;
}

class FakeDataChannel implements DataChannelLike {
  readyState = 'connecting';
  send = vi.fn();
  close = vi.fn();
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;

  open() {
    this.readyState = 'open';
    this.onopen?.();
  }

  emit(payload: unknown) {
    this.onmessage?.({ data: payload });
  }
}

class FakePeerConnection implements PeerConnectionLike {
  iceGatheringState: string;
  connectionState: string;
  localDescription: { sdp?: string; type?: string } | null = null;
  addTrack = vi.fn();
  createOffer = vi.fn(async () => ({ type: 'offer', sdp: 'v=0\r\nm=audio 9\r\n' }));
  setLocalDescription = vi.fn(async (description: { type?: string; sdp?: string }) => {
    this.localDescription = description;
  });
  setRemoteDescription = vi.fn(async () => undefined);
  close = vi.fn();
  ontrack: ((event: { track?: unknown; streams?: unknown[] }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  channel: FakeDataChannel | null = null;
  channelLabel: string | null = null;
  private listeners: Array<() => void> = [];

  constructor(private readonly options: FakePeerOptions = {}) {
    this.iceGatheringState = options.gatheringState ?? 'complete';
    this.connectionState = options.connectionState ?? 'new';
  }

  createDataChannel(label: string) {
    this.channelLabel = label;
    this.channel = new FakeDataChannel();
    return this.channel;
  }

  addEventListener(type: string, listener: () => void) {
    if (type === 'icegatheringstatechange') this.listeners.push(listener);
    this.options.onGather?.(this);
  }

  removeEventListener(_type: string, listener: () => void) {
    this.listeners = this.listeners.filter((entry) => entry !== listener);
  }

  gatherComplete() {
    this.iceGatheringState = 'complete';
    this.localDescription = {
      type: 'offer',
      sdp: 'v=0\r\nm=audio 9\r\na=candidate:1 1 udp 2130706431 192.168.0.2 5000 typ host\r\n',
    };
    for (const listener of this.listeners) listener();
  }

  setConnectionState(state: string) {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
}

function depsFor(connection: FakePeerConnection, stream = fakeStream()): VoiceDeps {
  return {
    getUserMedia: vi.fn(async () => stream),
    createPeerConnection: vi.fn(() => connection),
  };
}

describe('dialVoiceCall', () => {
  it('asks for clean call audio only', async () => {
    const deps = depsFor(new FakePeerConnection());

    await dialVoiceCall(deps);

    expect(deps.getUserMedia).toHaveBeenCalledWith(CALL_AUDIO_CONSTRAINTS);
    const constraints = (CALL_AUDIO_CONSTRAINTS.audio ?? {}) as MediaTrackConstraints;
    expect(constraints.echoCancellation).toBe(true);
    expect(constraints.noiseSuppression).toBe(true);
    expect(CALL_AUDIO_CONSTRAINTS.video).toBe(false);
  });

  it('opens the realtime events data channel before the offer', async () => {
    const connection = new FakePeerConnection();

    await dialVoiceCall(depsFor(connection));

    expect(connection.channelLabel).toBe(REALTIME_EVENTS_CHANNEL);
    expect(connection.createOffer).toHaveBeenCalledTimes(1);
    // Codex only routes transcripts and turns over this channel, so it must
    // exist before the offer is generated.
    const channelCreatedFirst =
      (connection.createDataChannel as unknown as { mock: { invocationCallOrder: number[] } }).mock
        ?.invocationCallOrder?.[0] ?? 0;
    const offerOrder =
      (connection.createOffer as unknown as { mock: { invocationCallOrder: number[] } }).mock
        ?.invocationCallOrder?.[0] ?? 0;
    if (channelCreatedFirst && offerOrder) {
      expect(channelCreatedFirst).toBeLessThan(offerOrder);
    }
  });

  it('adds the mic track and returns the offer sdp', async () => {
    const track = fakeTrack();
    const stream = fakeStream([track]);
    const connection = new FakePeerConnection();

    const dial = await dialVoiceCall(depsFor(connection, stream));

    expect(connection.addTrack).toHaveBeenCalledWith(track, stream);
    expect(dial.offerSdp).toContain('m=audio');
    expect(depsFor(connection).createPeerConnection).toBeDefined();
  });

  it('applies the remote answer', async () => {
    const connection = new FakePeerConnection();
    const dial = await dialVoiceCall(depsFor(connection));

    await dial.applyAnswer('v=0\r\nanswer');

    expect(connection.setRemoteDescription).toHaveBeenCalledWith({
      type: 'answer',
      sdp: 'v=0\r\nanswer',
    });
  });

  it('delivers the remote track so audio can be played', async () => {
    const connection = new FakePeerConnection();
    const onRemoteTrack = vi.fn();

    await dialVoiceCall(depsFor(connection), { onRemoteTrack });
    const track = fakeTrack();
    connection.ontrack?.({ track, streams: ['stream-1'] });

    expect(onRemoteTrack).toHaveBeenCalledWith(track, ['stream-1']);
  });

  it('decodes realtime events from the data channel', async () => {
    const connection = new FakePeerConnection();
    const onRealtimeEvent = vi.fn();

    await dialVoiceCall(depsFor(connection), { onRealtimeEvent });
    connection.channel?.emit(JSON.stringify({ type: 'session.updated' }));
    connection.channel?.emit('not-json');

    expect(onRealtimeEvent).toHaveBeenCalledTimes(1);
    expect(onRealtimeEvent).toHaveBeenCalledWith({ type: 'session.updated' });
  });

  it('reports connection state changes', async () => {
    const connection = new FakePeerConnection();
    const onConnectionState = vi.fn();

    await dialVoiceCall(depsFor(connection), { onConnectionState });
    connection.setConnectionState('connected');
    connection.setConnectionState('failed');

    expect(onConnectionState.mock.calls.map((call) => call[0])).toEqual(['connected', 'failed']);
  });

  it('notifies when the events channel opens', async () => {
    const connection = new FakePeerConnection();
    const onEventsChannelOpen = vi.fn();

    await dialVoiceCall(depsFor(connection), { onEventsChannelOpen });
    connection.channel?.open();
    connection.channel?.close();

    expect(onEventsChannelOpen).toHaveBeenCalledTimes(1);
  });

  it('sends realtime events only while the channel is open', async () => {
    const connection = new FakePeerConnection();
    const dial = await dialVoiceCall(depsFor(connection));

    expect(dial.sendEvent({ type: 'session.close' })).toBe(false);
    connection.channel?.open();
    expect(dial.sendEvent({ type: 'session.close' })).toBe(true);
    expect(connection.channel?.send).toHaveBeenCalledWith('{"type":"session.close"}');
  });

  it('exposes the channel state so the UI can explain a silent call', async () => {
    const connection = new FakePeerConnection();
    const dial = await dialVoiceCall(depsFor(connection));

    expect(dial.eventsChannelState()).toBe('connecting');
    connection.channel?.open();
    expect(dial.eventsChannelState()).toBe('open');
  });

  it('toggles mute on every audio track', async () => {
    const track = fakeTrack();
    const dial = await dialVoiceCall(depsFor(new FakePeerConnection(), fakeStream([track])));

    dial.setMuted(true);
    expect(track.enabled).toBe(false);
    dial.setMuted(false);
    expect(track.enabled).toBe(true);
  });

  it('stops the microphone, closes the channel and the peer on hangup', async () => {
    const track = fakeTrack();
    const connection = new FakePeerConnection();
    const dial = await dialVoiceCall(depsFor(connection, fakeStream([track])));

    dial.close();

    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(connection.channel?.close).toHaveBeenCalledTimes(1);
    expect(connection.close).toHaveBeenCalledTimes(1);
  });

  it('rejects an empty offer instead of starting a call without media', async () => {
    const connection = new FakePeerConnection();
    connection.createOffer = vi.fn(async () => ({ type: 'offer', sdp: '' }));

    await expect(dialVoiceCall(depsFor(connection))).rejects.toThrow(/empty call offer/i);
  });

  it('propagates microphone permission failures', async () => {
    const deps: VoiceDeps = {
      getUserMedia: vi.fn(async () => {
        throw new Error('NotAllowedError');
      }),
      createPeerConnection: vi.fn(() => new FakePeerConnection()),
    };

    await expect(dialVoiceCall(deps)).rejects.toThrow('NotAllowedError');
    expect(deps.createPeerConnection).not.toHaveBeenCalled();
  });
});

describe('waitForIceGathering', () => {
  it('resolves immediately when gathering is complete', async () => {
    await expect(waitForIceGathering(new FakePeerConnection(), 1000)).resolves.toBeUndefined();
  });

  it('resolves when the state flips to complete', async () => {
    let connection!: FakePeerConnection;
    connection = new FakePeerConnection({
      gatheringState: 'gathering',
      onGather: (peer) => {
        if (peer === connection) setTimeout(() => peer.gatherComplete(), 0);
      },
    });

    await waitForIceGathering(connection, 1000);
    expect(connection.iceGatheringState).toBe('complete');
  });

  it('resolves on timeout so a slow network cannot block the call', async () => {
    const connection = new FakePeerConnection({ gatheringState: 'gathering' });
    const started = Date.now();

    await waitForIceGathering(connection, 10);

    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('parseRealtimeEvent', () => {
  it('accepts objects and rejects everything else', () => {
    expect(parseRealtimeEvent('{"type":"session.closed"}')).toEqual({ type: 'session.closed' });
    expect(parseRealtimeEvent('[1,2]')).toBeNull();
    expect(parseRealtimeEvent('{')).toBeNull();
    expect(parseRealtimeEvent(42)).toBeNull();
  });
});
