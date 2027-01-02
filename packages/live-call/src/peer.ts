/**
 * Microphone and peer-connection plumbing for a live call.
 *
 * Everything is injected so the negotiation can be tested without a browser:
 * the renderer creates the offer, Rust hands it to Codex, and the answer comes
 * back through the `live_call_start` command.
 */

export interface AudioTrackLike {
  enabled: boolean;
  stop: () => void;
  kind?: string;
  addEventListener?: (type: 'ended', listener: () => void) => void;
  removeEventListener?: (type: 'ended', listener: () => void) => void;
}

export interface MediaStreamLike {
  getAudioTracks: () => AudioTrackLike[];
  getTracks?: () => AudioTrackLike[];
}

export interface DataChannelLike {
  readyState: string;
  send: (data: string) => void;
  close: () => void;
  onopen: (() => void) | null;
  onclose?: (() => void) | null;
  onerror?: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export interface TrackEventLike {
  track?: AudioTrackLike | null;
  streams?: unknown[];
}

export interface PeerConnectionLike {
  iceGatheringState: string;
  connectionState?: string;
  localDescription: { sdp?: string; type?: string } | null;
  addTrack: (track: AudioTrackLike, stream: MediaStreamLike) => unknown;
  createDataChannel: (label: string) => DataChannelLike;
  createOffer: () => Promise<{ sdp?: string; type?: string }>;
  setLocalDescription: (description: { type?: string; sdp?: string }) => Promise<void>;
  setRemoteDescription: (description: { type: 'answer'; sdp: string }) => Promise<void>;
  close: () => void;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
  ontrack?: ((event: TrackEventLike) => void) | null;
  onconnectionstatechange?: (() => void) | null;
}

export interface VoiceDeps {
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStreamLike>;
  createPeerConnection: (configuration: RTCConfiguration) => PeerConnectionLike;
  setTimeout?: (handler: () => void, timeout: number) => unknown;
}

/**
 * Codex speaks the OpenAI realtime event protocol over this channel. The
 * offer must include it, otherwise the session negotiates media only and
 * neither transcripts nor turn events ever reach the client.
 */
export const REALTIME_EVENTS_CHANNEL = 'oai-events';

export type CallConnectionState = 'connecting' | 'connected' | 'disconnected' | 'failed' | 'closed';

export interface DialOptions {
  signal?: AbortSignal;
  /** Preserve the user's mute intent before attaching any outbound microphone track. */
  inputMuted?: () => boolean;
  iceGatheringTimeoutMs?: number;
  onMediaEnded?: () => void;
  onEventsChannelClosed?: () => void;
  /** Receives the remote audio track once media starts flowing. */
  onRemoteTrack?: (track: AudioTrackLike, streams: unknown[]) => void;
  /** Raw realtime events from the data channel, already JSON-decoded. */
  onRealtimeEvent?: (event: Record<string, unknown>) => void;
  onConnectionState?: (state: CallConnectionState) => void;
  onEventsChannelOpen?: () => void;
}

export interface VoiceDial {
  offerSdp: string;
  stream: MediaStreamLike;
  applyAnswer: (answerSdp: string) => Promise<void>;
  setMuted: (muted: boolean) => void;
  /** Send a realtime client event; returns false when the channel is not open. */
  sendEvent: (event: Record<string, unknown>) => boolean;
  /** Live state of the realtime events channel, for diagnostics in the UI. */
  eventsChannelState: () => string;
  connectionState: () => CallConnectionState | null;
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

export function parseRealtimeEvent(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function mapConnectionState(state: string | undefined): CallConnectionState | null {
  switch (state) {
    case 'connected':
      return 'connected';
    case 'disconnected':
    case 'failed':
      return state;
    case 'closed':
      return 'closed';
    case 'new':
    case 'connecting':
      return 'connecting';
    default:
      return null;
  }
}

export async function dialVoiceCall(
  deps: VoiceDeps,
  options: DialOptions = {},
): Promise<VoiceDial> {
  const { signal } = options;
  signal?.throwIfAborted();
  const stream = await deps.getUserMedia(CALL_AUDIO_CONSTRAINTS);
  let connection: PeerConnectionLike | undefined;
  let events: DataChannelLike | undefined;
  let closed = false;
  const tracks = new Set(stream.getAudioTracks());
  const ended = () => { if (!closed) options.onMediaEnded?.(); };

  // Closing the peer can itself fire terminal events. Detach listeners before
  // stopping media, and release every track even if a device has disappeared.
  function close() {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', close);
    if (connection) connection.ontrack = connection.onconnectionstatechange = null;
    if (events) {
      events.onopen = events.onmessage = events.onclose = events.onerror = null;
      try { events.close(); } catch { /* Already closed. */ }
    }
    for (const track of tracks) {
      track.removeEventListener?.('ended', ended);
      try { track.stop(); } catch { /* Device already removed. */ }
    }
    try { connection?.close(); } catch { /* Already closed. */ }
  }

  try {
    signal?.throwIfAborted();
    signal?.addEventListener('abort', close, { once: true });
    const peer = connection = deps.createPeerConnection({ iceServers: [] });
    peer.ontrack = (event) => {
      if (closed || !event.track) return;
      tracks.add(event.track);
      event.track.addEventListener?.('ended', ended);
      options.onRemoteTrack?.(event.track, event.streams ?? []);
    };
    peer.onconnectionstatechange = () => {
      const mapped = mapConnectionState(peer.connectionState);
      if (!closed && mapped) options.onConnectionState?.(mapped);
    };
    for (const track of tracks) {
      if (options.inputMuted) track.enabled = !options.inputMuted();
      track.addEventListener?.('ended', ended);
      peer.addTrack(track, stream);
    }

    // The events channel must be part of the initial SDP offer.
    const channel = events = peer.createDataChannel(REALTIME_EVENTS_CHANNEL);
    channel.onopen = () => { if (!closed) options.onEventsChannelOpen?.(); };
    channel.onclose = channel.onerror = () => { if (!closed) options.onEventsChannelClosed?.(); };
    channel.onmessage = (message) => {
      const parsed = parseRealtimeEvent(message.data);
      if (!closed && parsed) options.onRealtimeEvent?.(parsed);
    };

    const offer = await peer.createOffer();
    signal?.throwIfAborted();
    await peer.setLocalDescription(offer);
    signal?.throwIfAborted();
    await waitForIceGathering(peer, options.iceGatheringTimeoutMs ?? 3000, deps);
    signal?.throwIfAborted();
    const offerSdp = peer.localDescription?.sdp ?? offer.sdp ?? '';
    if (!offerSdp.trim()) throw new Error('The browser produced an empty call offer.');

    return {
      offerSdp,
      stream,
      applyAnswer: (sdp) => peer.setRemoteDescription({ type: 'answer', sdp }),
      setMuted: (muted) => {
        for (const track of stream.getAudioTracks()) track.enabled = !muted;
      },
      sendEvent: (event) => {
        if (closed || channel.readyState !== 'open') return false;
        try {
          channel.send(JSON.stringify(event));
          return true;
        } catch {
          return false;
        }
      },
      eventsChannelState: () => channel.readyState,
      connectionState: () => mapConnectionState(peer.connectionState),
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
