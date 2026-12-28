import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startLiveCall, stopLiveCall } from '../../api/liveCallCommands';
import { LiveCallPanel } from './LiveCallPanel';

vi.mock('../../api/liveCallCommands', () => ({
  onLiveCallEvent: vi.fn(async () => vi.fn()),
  startLiveCall: vi.fn(),
  stopLiveCall: vi.fn(async () => {}),
  speakInLiveCall: vi.fn(),
}));

const i18n = createInstance();
let view: ReturnType<typeof create>;
const start = () => view.root.findAllByType('button')[0];
const message = () => view.root.findByProps({ role: 'alert' }).children.join('');

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('MediaStream', class {});
  vi.stubGlobal('RTCPeerConnection', vi.fn());
  await i18n.init({ lng: 'en', resources: { en: { translation: {
    liveCall: {
      start: 'Call', hangUp: 'Hang up', dismiss: 'Dismiss', retry: 'Retry',
      disconnect: { unavailable: 'Unavailable here', microphoneDenied: 'Allow access', microphoneBusy: 'Check device' },
    },
  } } } });
});

afterEach(() => {
  act(() => view?.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function mount() {
  await act(async () => { view = create(h(I18nextProvider, { i18n }, h(LiveCallPanel))); });
}

it('shows the unavailable reason immediately in a profile without capture', async () => {
  const query = vi.fn();
  vi.stubGlobal('navigator', { mediaDevices: {}, permissions: { query } });
  await mount();
  expect(start().props.disabled).toBe(true);
  expect(message()).toBe('Unavailable here');
  expect(start().props['aria-describedby']).toBe(view.root.findByProps({ role: 'alert' }).props.id);
  expect(query).not.toHaveBeenCalled();
  expect(startLiveCall).not.toHaveBeenCalled();
});

it('ignores a late microphone denial after the pending dial is hung up', async () => {
  let deny!: (error: Error) => void;
  const capture = new Promise<never>((_, reject) => { deny = reject; });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => capture } });
  await mount();
  await act(async () => { start().props.onClick(); });
  expect(start().children).toContain('Hang up');
  await act(async () => { start().props.onClick(); });
  await act(async () => { deny(Object.assign(new Error('private detail'), { name: 'NotAllowedError' })); });
  expect(view.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
  expect(start().children).toContain('Call');
  expect(startLiveCall).not.toHaveBeenCalled();
});

it('disables unavailable calls and defends a stale start handler without requesting permission', async () => {
  const capture = vi.fn();
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: capture } });
  await mount();
  expect(start().props.disabled).toBeFalsy();
  const dial = start().props.onClick;
  vi.stubGlobal('navigator', { mediaDevices: {} });
  await act(async () => { dial(); });
  expect(start().props.disabled).toBe(true);
  expect(message()).toBe('Unavailable here');
  expect(capture).not.toHaveBeenCalled();
  expect(startLiveCall).not.toHaveBeenCalled();
  expect(stopLiveCall).not.toHaveBeenCalled();
});

it.each([
  ['NotAllowedError', 'Allow access'],
  ['NotReadableError', 'Check device'],
])('localizes a %s before any session can start', async (name, text) => {
  const capture = vi.fn().mockRejectedValue(Object.assign(new Error('private microphone detail'), { name }));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: capture } });
  await mount();
  await act(async () => { start().props.onClick(); });
  expect(message()).toBe(text);
  expect(JSON.stringify(view.toJSON())).not.toContain('private microphone detail');
  expect(capture).toHaveBeenCalledOnce();
  expect(startLiveCall).not.toHaveBeenCalled();
  expect(stopLiveCall).not.toHaveBeenCalled();
  if (name === 'NotAllowedError') {
    expect(start().children).toContain('Dismiss');
    await act(async () => { start().props.onClick(); });
    expect(capture).toHaveBeenCalledOnce();
    expect(start().children).toContain('Call');
  } else {
    expect(start().children).toContain('Retry');
  }
});

it.each(['before dispatch', 'during setup', 'after connection'])('handles media disabled %s', async when => {
  const stop = vi.fn();
  const close = vi.fn();
  const disable = () => vi.stubGlobal('navigator', { mediaDevices: {} });
  const getUserMedia = vi.fn(async () => ({ getAudioTracks: () => [{ enabled: true, stop }] }));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('RTCPeerConnection', class {
    iceGatheringState = 'complete';
    close = close;
    addTrack = vi.fn();
    createDataChannel = () => ({ close: vi.fn() });
    createOffer = async () => {
      if (when === 'before dispatch') disable();
      return { sdp: 'synthetic-offer' };
    };
    setLocalDescription = vi.fn();
    setRemoteDescription = vi.fn();
  });
  const receipt = {
    sessionId: 'synthetic', threadId: 'thread', realtimeSessionId: 'call', answerSdp: 'synthetic-answer',
  };
  let answer!: () => void;
  if (when === 'during setup') {
    vi.mocked(startLiveCall).mockImplementationOnce(() => new Promise<typeof receipt>(resolve => {
      answer = () => resolve(receipt);
    }));
  } else vi.mocked(startLiveCall).mockResolvedValue(receipt);
  await mount();
  await act(async () => { start().props.onClick(); });
  if (when === 'before dispatch') {
    expect(startLiveCall).not.toHaveBeenCalled();
    expect(message()).toBe('Unavailable here');
  } else if (when === 'during setup') {
    expect(startLiveCall).toHaveBeenCalledOnce();
    disable();
    await act(async () => { start().props.onClick(); });
    await act(async () => { answer(); });
    expect(stopLiveCall).toHaveBeenCalledExactlyOnceWith('synthetic');
    expect(message()).toBe('Unavailable here');
  } else {
    expect(startLiveCall).toHaveBeenCalledOnce();
    disable();
    await act(async () => { view.root.findAllByType('button')[1].props.onClick(); });
    expect(start().children).toContain('Hang up');
    expect(start().props.disabled).toBe(false);
    await act(async () => { start().props.onClick(); });
    expect(stopLiveCall).toHaveBeenCalledExactlyOnceWith('synthetic');
  }
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});
