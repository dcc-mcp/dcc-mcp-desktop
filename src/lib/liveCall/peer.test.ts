import { describe, expect, it, vi } from 'vitest';
import {
  CALL_AUDIO_CONSTRAINTS,
  dialVoiceCall,
  waitForIceGathering,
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
  localSdp?: string;
  gatheringState?: string;
  onGather?: (connection: FakePeerConnection) => void;
}

class FakePeerConnection implements PeerConnectionLike {
  iceGatheringState: string;
  localDescription: { sdp?: string; type?: string } | null = null;
  addTrack = vi.fn();
  createOffer = vi.fn(async () => ({ type: 'offer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' }));
  setLocalDescription = vi.fn(async (description: { type?: string; sdp?: string }) => {
    this.localDescription = description;
  });
  setRemoteDescription = vi.fn(async () => undefined);
  close = vi.fn();
  private listeners: Array<() => void> = [];

  constructor(private readonly options: FakePeerOptions = {}) {
    this.iceGatheringState = options.gatheringState ?? 'complete';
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
      sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=candidate:1 1 udp 2130706431 192.168.0.2 5000 typ host\r\n',
    };
    for (const listener of this.listeners) listener();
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
    const stream = fakeStream();
    const deps = depsFor(new FakePeerConnection(), stream);

    await dialVoiceCall(deps);

    expect(deps.getUserMedia).toHaveBeenCalledWith(CALL_AUDIO_CONSTRAINTS);
    const constraints = (CALL_AUDIO_CONSTRAINTS.audio ?? {}) as MediaTrackConstraints;
    expect(constraints.echoCancellation).toBe(true);
    expect(constraints.noiseSuppression).toBe(true);
    expect(CALL_AUDIO_CONSTRAINTS.video).toBe(false);
  });

  it('adds the mic track and returns the offer sdp', async () => {
    const track = fakeTrack();
    const stream = fakeStream([track]);
    const connection = new FakePeerConnection();
    const deps = depsFor(connection, stream);

    const dial = await dialVoiceCall(deps);

    expect(connection.addTrack).toHaveBeenCalledWith(track, stream);
    expect(connection.createOffer).toHaveBeenCalledTimes(1);
    expect(dial.offerSdp).toContain('m=audio');
    expect(deps.createPeerConnection).toHaveBeenCalledWith({ iceServers: [] });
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

  it('toggles mute on every audio track', async () => {
    const track = fakeTrack();
    const dial = await dialVoiceCall(depsFor(new FakePeerConnection(), fakeStream([track])));

    dial.setMuted(true);
    expect(track.enabled).toBe(false);
    dial.setMuted(false);
    expect(track.enabled).toBe(true);
  });

  it('stops the microphone and closes the peer on hangup', async () => {
    const track = fakeTrack();
    const connection = new FakePeerConnection();
    const dial = await dialVoiceCall(depsFor(connection, fakeStream([track])));

    dial.close();

    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(connection.close).toHaveBeenCalledTimes(1);
  });

  it('rejects an empty offer instead of starting a call without media', async () => {
    const connection = new FakePeerConnection({ localSdp: '' });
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
    const connection = new FakePeerConnection({ gatheringState: 'complete' });
    await expect(waitForIceGathering(connection, 1000)).resolves.toBeUndefined();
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
