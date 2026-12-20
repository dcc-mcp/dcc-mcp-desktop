import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { isLocalVoiceReady, transcribeBlobViaLocalVoice } from '../../../api/localVoiceClient';
import VoiceInput from './VoiceInput';

const composer = vi.hoisted(() => ({
  getState: () => ({ text: 'preserve' }), setText: vi.fn(), send: vi.fn(),
}));
vi.mock('@assistant-ui/react', () => ({ useAui: () => ({ composer }) }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('../../../api/localVoiceClient', () => ({
  isLocalVoiceReady: vi.fn(), transcribeBlobViaLocalVoice: vi.fn(),
}));

let view: ReturnType<typeof create>;
const track = { stop: vi.fn() };
const button = () => view.root.findByProps({ 'data-voice-primary': true });
const click = () => act(async () => { button().props.onClick(); });
const disable = (disabled: boolean) => act(() => view.update(createElement(VoiceInput, { disabled })));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', {});
  vi.stubGlobal('navigator', {
    userAgent: 'Windows fixture', language: 'zh-CN',
    mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [track] })) },
  });
  vi.stubGlobal('MediaRecorder', class {
    state = 'recording';
    onstop?: () => void;
    start() {}
    stop() { this.onstop?.(); }
  });
  vi.mocked(isLocalVoiceReady).mockResolvedValue(true);
  act(() => { view = create(createElement(VoiceInput, { disabled: false })); });
});

afterEach(() => {
  act(() => view?.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('does not start Windows dictation from a cancelled local readiness check', async () => {
  let resolve!: (ok: boolean) => void;
  vi.mocked(isLocalVoiceReady).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  await click();
  disable(true);
  disable(false);
  await act(async () => { resolve(false); });
  expect(invoke).not.toHaveBeenCalled();
  expect(composer.setText).not.toHaveBeenCalled();
});

it('discards late transcription and permits a new recording after re-enable', async () => {
  let resolve!: (text: Awaited<ReturnType<typeof transcribeBlobViaLocalVoice>>) => void;
  vi.mocked(transcribeBlobViaLocalVoice).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  await click();
  await click();
  expect(track.stop).toHaveBeenCalledOnce();
  disable(true);
  disable(false);
  await act(async () => { resolve({ text: 'stale', provider: 'local-whisper', filteredSilence: false }); });
  expect(composer.setText).not.toHaveBeenCalled();
  expect(composer.send).not.toHaveBeenCalled();
  expect(button().props.disabled).toBe(false);
  await click();
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(2);
});
