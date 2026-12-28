import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import {
  configureLiveCallTransportForTest, liveCallUnavailableMessage, useLiveCallStore,
} from './useLiveCallStore';

vi.mock('../lib/uiSounds', () => ({ playUiSound: vi.fn() }));

const state = useLiveCallStore.getState;
const sessionId = 'synthetic-session';

function browser(getUserMedia: unknown) {
  const query = vi.fn();
  const enumerateDevices = vi.fn();
  const peer = vi.fn();
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, enumerateDevices }, permissions: { query } });
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('RTCPeerConnection', peer);
  vi.stubGlobal('MediaStream', class {});
  const getLiveConfig = vi.fn();
  const startLiveSession = vi.fn();
  const resolvePolicy = vi.fn();
  configureLiveCallTransportForTest({ getLiveConfig, startLiveSession });
  return { query, enumerateDevices, peer, getLiveConfig, startLiveSession, resolvePolicy };
}

afterEach(async () => {
  await state().hangUp();
  configureLiveCallTransportForTest(null);
  vi.unstubAllGlobals();
});

describe('live call media preflight', () => {
  it.each(['missing method', 'non-function', 'missing devices', 'blocked getter', 'insecure', 'missing peer', 'missing stream'])(
    'blocks %s before policy, permission, media, or service work', async (failure) => {
      const capture = vi.fn();
      const hooks = browser(capture);
      if (failure === 'missing method') vi.stubGlobal('navigator', { mediaDevices: {} });
      if (failure === 'non-function') vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: true } });
      if (failure === 'missing devices') vi.stubGlobal('navigator', {});
      if (failure === 'blocked getter') vi.stubGlobal('navigator', { get mediaDevices() { throw new Error('private'); } });
      if (failure === 'insecure') vi.stubGlobal('isSecureContext', false);
      if (failure === 'missing peer') vi.stubGlobal('RTCPeerConnection', undefined);
      if (failure === 'missing stream') vi.stubGlobal('MediaStream', undefined);
      const message = liveCallUnavailableMessage();
      expect(message).toBeTruthy();
      expect(message).not.toMatch(/liveCall\.|getUserMedia|private|TypeError/);
      const changes: string[] = [];
      const stop = useLiveCallStore.subscribe(s => changes.push(s.phase));
      try {
        await state().toggleCall({ sessionId, resolvePolicy: hooks.resolvePolicy });
        await state().retryCall();
      } finally {
        stop();
      }
      expect(changes).toEqual(['error']);
      expect(state()).toMatchObject({ caption: message, mediaIssue: 'unavailable', retrySessionId: null });
      for (const spy of [capture, ...Object.values(hooks)]) expect(spy).not.toHaveBeenCalled();
      state().dismissDisconnect();
      expect(state()).toMatchObject({ phase: 'idle', caption: '', mediaIssue: null });
    },
  );

  it.each([
    ['NotAllowedError', 'microphoneDenied', false],
    ['SecurityError', 'microphoneDenied', false],
    ['NotFoundError', 'microphoneMissing', true],
    ['NotReadableError', 'microphoneBusy', true],
    ['AbortError', 'microphoneBusy', true],
    ['TypeError', 'unavailable', false],
  ] as const)('explains %s without exposing the device error', async (name, issue, retry) => {
    const capture = vi.fn().mockRejectedValue({ name, message: 'private microphone detail' });
    const hooks = browser(capture);
    expect(liveCallUnavailableMessage()).toBeNull();
    expect(capture).not.toHaveBeenCalled();
    await state().toggleCall({ sessionId });
    expect(state()).toMatchObject({ phase: 'error', mediaIssue: issue, audioStream: null });
    expect(state().caption).toBeTruthy();
    expect(state().caption).not.toMatch(/private|liveCall\.|getUserMedia|TypeError/);
    if (i18n.exists(`liveCall.disconnect.${issue}`)) expect(state().caption).toBe(i18n.t(`liveCall.disconnect.${issue}`));
    await state().retryCall();
    expect(capture).toHaveBeenCalledTimes(retry ? 2 : 1);
    for (const spy of Object.values(hooks)) expect(spy).not.toHaveBeenCalled();
    state().dismissDisconnect();
    expect(state().phase).toBe('idle');
  });

  it('does not negotiate if a disabled capture shim returns no stream', async () => {
    const hooks = browser(async () => undefined);
    await state().toggleCall({ sessionId });
    expect(state()).toMatchObject({ phase: 'error', mediaIssue: 'unavailable', retrySessionId: null });
    expect(state().caption).not.toMatch(/getAudioTracks|undefined|TypeError/);
    expect(hooks.peer).not.toHaveBeenCalled();
    expect(hooks.startLiveSession).not.toHaveBeenCalled();
  });

  it('does not negotiate a microphone stream with no audio tracks', async () => {
    const stop = vi.fn();
    const hooks = browser(async () => ({ getAudioTracks: () => [], getTracks: () => [{ stop }] }));
    await state().toggleCall({ sessionId });
    expect(state()).toMatchObject({ phase: 'error', mediaIssue: 'microphoneMissing' });
    expect(hooks.peer).not.toHaveBeenCalled();
    expect(hooks.startLiveSession).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('honors an injected capture without browser APIs or a real device', async () => {
    vi.stubGlobal('navigator', undefined);
    const getUserMedia = vi.fn().mockRejectedValue({ name: 'NotAllowedError' });
    const createPeerConnection = vi.fn();
    configureLiveCallTransportForTest({ voiceDeps: { getUserMedia, createPeerConnection } });
    expect(liveCallUnavailableMessage()).toBeNull();
    await state().toggleCall({ sessionId });
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(createPeerConnection).not.toHaveBeenCalled();
    expect(state().mediaIssue).toBe('microphoneDenied');
  });

  it('rechecks capture after the policy lookup without requesting permission', async () => {
    const capture = vi.fn();
    const hooks = browser(capture);
    const unwatch = vi.fn();
    hooks.resolvePolicy.mockImplementation(async () => {
      vi.stubGlobal('RTCPeerConnection', undefined);
      return { mode: 'read-only', current: () => true, selected: () => true, watch: () => unwatch };
    });
    await state().toggleCall({ sessionId, resolvePolicy: hooks.resolvePolicy });
    expect(hooks.resolvePolicy).toHaveBeenCalledOnce();
    expect(capture).not.toHaveBeenCalled();
    expect(hooks.startLiveSession).not.toHaveBeenCalled();
    expect(state().mediaIssue).toBe('unavailable');
    expect(unwatch).toHaveBeenCalledOnce();
  });

  it.each(['config lookup', 'final target check'])('releases an offer when capture is disabled during %s', async stage => {
    const stop = vi.fn();
    const close = vi.fn();
    const hooks = browser(async () => ({ getAudioTracks: () => [{ enabled: true, stop }] }));
    vi.stubGlobal('RTCPeerConnection', class {
      iceGatheringState = 'complete';
      close = close;
      addTrack = vi.fn();
      createDataChannel = () => ({ close: vi.fn() });
      createOffer = async () => ({ sdp: 'synthetic-offer' });
      setLocalDescription = vi.fn();
    });
    const dispatch = vi.fn();
    const disable = () => vi.stubGlobal('navigator', { mediaDevices: {} });
    hooks.getLiveConfig.mockImplementation(async () => {
      if (stage === 'config lookup') disable();
      return null;
    });
    hooks.startLiveSession.mockImplementation(async ({ stillCurrent }) => {
      if (stage === 'final target check') disable();
      if (stillCurrent()) dispatch();
    });
    await state().toggleCall({ sessionId });
    expect(hooks.getLiveConfig).toHaveBeenCalledOnce();
    expect(hooks.startLiveSession).toHaveBeenCalledTimes(stage === 'config lookup' ? 0 : 1);
    expect(dispatch).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ mediaIssue: 'unavailable', audioStream: null });
    expect(close).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });
});
