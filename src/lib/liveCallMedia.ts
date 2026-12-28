import type { PeerConnectionLike, VoiceDeps } from '@dcc-mcp/live-call/peer';
import type { TFunction } from 'i18next';

const fallback = {
  unavailable: 'Live calls are unavailable here. Use text chat or open DCC Buddy with microphone and voice calling enabled.',
  microphoneDenied: 'Microphone access was denied. Allow DCC Buddy to use the microphone before calling again.',
  microphoneMissing: 'No microphone was found. Connect or enable one, then retry.',
  microphoneBusy: 'The microphone could not start. Check the device or close other apps using it, then retry.',
};

export type LiveCallMediaIssue = keyof typeof fallback;

export function isLiveCallMediaIssue(reason: string): reason is LiveCallMediaIssue {
  return Object.hasOwn(fallback, reason);
}

export function liveCallMediaMessage(issue: LiveCallMediaIssue, t: TFunction) {
  return t(`liveCall.disconnect.${issue}`, { defaultValue: fallback[issue] }) || fallback[issue];
}

export function blocksLiveCallRetry(issue: LiveCallMediaIssue | null) {
  return issue === 'unavailable' || issue === 'microphoneDenied';
}

// Only inspect API presence. Even enumerating devices is unnecessary for a preflight.
export function liveCallMediaAvailable(injected?: VoiceDeps): boolean {
  try {
    if (injected) {
      return typeof injected.getUserMedia === 'function' && typeof injected.createPeerConnection === 'function';
    }
    return globalThis.isSecureContext !== false &&
      typeof globalThis.navigator?.mediaDevices?.getUserMedia === 'function' &&
      typeof globalThis.RTCPeerConnection === 'function' &&
      typeof globalThis.MediaStream === 'function';
  } catch {
    // A restricted webview may also block access to the property itself.
    return false;
  }
}

export class LiveCallMediaError extends Error {
  constructor(readonly issue: LiveCallMediaIssue) {
    super(issue);
  }
}

export function requireLiveCallMedia(injected?: VoiceDeps) {
  if (!liveCallMediaAvailable(injected)) throw new LiveCallMediaError('unavailable');
}

function captureIssue(cause: unknown): LiveCallMediaIssue {
  switch ((cause as { name?: string } | null)?.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'PermissionDismissedError':
    case 'SecurityError':
      return 'microphoneDenied';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'microphoneMissing';
    case 'TypeError':
    case 'NotSupportedError':
      return 'unavailable';
    default:
      return 'microphoneBusy';
  }
}

export function liveCallVoiceDeps(injected?: VoiceDeps): VoiceDeps {
  return {
    setTimeout: injected?.setTimeout,
    async getUserMedia(constraints) {
      // Policy checks can suspend a dial after a button's initial preflight.
      requireLiveCallMedia(injected);
      try {
        if (injected) return await injected.getUserMedia(constraints);
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        if (typeof stream?.getAudioTracks !== 'function') throw new LiveCallMediaError('unavailable');
        if (!stream.getAudioTracks().length) {
          for (const track of stream.getTracks?.() ?? []) track.stop();
          throw new LiveCallMediaError('microphoneMissing');
        }
        return stream;
      } catch (cause) {
        if (cause instanceof LiveCallMediaError) throw cause;
        throw new LiveCallMediaError(captureIssue(cause));
      }
    },
    createPeerConnection(configuration) {
      if (injected) return injected.createPeerConnection(configuration);
      requireLiveCallMedia();
      try {
        return new RTCPeerConnection(configuration) as unknown as PeerConnectionLike;
      } catch {
        throw new LiveCallMediaError('unavailable');
      }
    },
  };
}
