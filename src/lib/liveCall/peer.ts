/**
 * Microphone and peer-connection plumbing for a live call.
 *
 * Everything is injected so the negotiation can be tested without a browser:
 * the renderer creates the offer, Rust hands it to Codex, and the answer comes
 * back through the `voice_start` command.
 */

export interface AudioTrackLike {
  enabled: boolean;
  stop: () => void;
  kind?: string;
}

export interface MediaStreamLike {
  getAudioTracks: () => AudioTrackLike[];
  getTracks?: () => AudioTrackLike[];
}

export interface PeerConnectionLike {
  iceGatheringState: string;
  localDescription: { sdp?: string; type?: string } | null;
  addTrack: (track: AudioTrackLike, stream: MediaStreamLike) => unknown;
  createOffer: () => Promise<{ sdp?: string; type?: string }>;
  setLocalDescription: (description: { type?: string; sdp?: string }) => Promise<void>;
  setRemoteDescription: (description: { type: 'answer'; sdp: string }) => Promise<void>;
  close: () => void;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
  /** Assigned by the dialer so remote audio can be attached to an element. */
  ontrack?: ((event: { streams?: unknown[] }) => void) | null;
}

export interface VoiceDeps {
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStreamLike>;
  createPeerConnection: (configuration: RTCConfiguration) => PeerConnectionLike;
  now?: () => number;
  setTimeout?: (handler: () => void, timeout: number) => unknown;
}

export interface DialOptions {
  iceGatheringTimeoutMs?: number;
  /** Receives the remote media stream once the call is negotiated. */
  onRemoteStream?: (stream: unknown) => void;
}

export interface VoiceDial {
  offerSdp: string;
  stream: MediaStreamLike;
  applyAnswer: (answerSdp: string) => Promise<void>;
  setMuted: (muted: boolean) => void;
  close: () => void;
}

/** Constraints tuned for a phone call: kill echo and room noise first. */
export const CALL_AUDIO_CONSTRAINTS: MediaStreamConstraints = {
  video: false,
  audio: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
  },
};

export function waitForIceGathering(
  connection: PeerConnectionLike,
  timeoutMs: number,
  deps: Pick<VoiceDeps, 'setTimeout'> = {},
): Promise<void> {
  if (connection.iceGatheringState === 'complete') return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      connection.removeEventListener?.('icegatheringstatechange', check);
      resolve();
    };
    const check = () => {
      if (connection.iceGatheringState === 'complete') finish();
    };
    connection.addEventListener?.('icegatheringstatechange', check);
    const schedule = deps.setTimeout ?? ((handler, timeout) => setTimeout(handler, timeout));
    schedule(finish, timeoutMs);
  });
}

export async function dialVoiceCall(
  deps: VoiceDeps,
  options: DialOptions = {},
): Promise<VoiceDial> {
  const stream = await deps.getUserMedia(CALL_AUDIO_CONSTRAINTS);
  const connection = deps.createPeerConnection({ iceServers: [] });

  if (options.onRemoteStream) {
    connection.ontrack = (event) => {
      options.onRemoteStream?.(event.streams?.[0] ?? null);
    };
  }

  for (const track of stream.getAudioTracks()) {
    connection.addTrack(track, stream);
  }

  const offer = await connection.createOffer();
  await connection.setLocalDescription(offer);
  await waitForIceGathering(connection, options.iceGatheringTimeoutMs ?? 3000, deps);

  const offerSdp = connection.localDescription?.sdp ?? offer.sdp ?? '';
  if (!offerSdp.trim()) {
    throw new Error('The browser produced an empty call offer.');
  }

  return {
    offerSdp,
    stream,
    applyAnswer: async (answerSdp: string) => {
      await connection.setRemoteDescription({ type: 'answer', sdp: answerSdp });
    },
    setMuted: (muted: boolean) => {
      for (const track of stream.getAudioTracks()) {
        track.enabled = !muted;
      }
    },
    close: () => {
      for (const track of stream.getAudioTracks()) {
        track.stop();
      }
      connection.close();
    },
  };
}
