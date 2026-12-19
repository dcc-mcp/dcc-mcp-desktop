import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DraftVoiceInput } from './VoiceInput';

const mocks = vi.hoisted(() => ({
  ready: vi.fn(), transcribe: vi.fn(), invoke: vi.fn(), listen: vi.fn(),
  windowLabel: 'tray', useAui: vi.fn(() => { throw new Error('No composer in the tray'); }),
}));
vi.mock('@assistant-ui/react', () => ({ useAui: mocks.useAui }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: mocks.invoke }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: mocks.windowLabel }) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }));
vi.mock('../../../api/localVoiceClient', () => ({
  isLocalVoiceReady: mocks.ready, transcribeBlobViaLocalVoice: mocks.transcribe,
}));
vi.mock('@auroraview/agent-ui/composer-controls', () => ({ AgentVoiceButton: 'button' }));

const onText = vi.fn();
const onListeningChange = vi.fn();
const stopTrack = vi.fn();
const stream = { getTracks: () => [{ stop: stopTrack }] };
const getUserMedia = vi.fn();
const start = vi.fn();
const abort = vi.fn();
let web: WebSpeech;
class WebSpeech {
  onresult?: (event: unknown) => void;
  start() { web = this; start(); }
  abort = abort;
}
class Recorder {
  state = 'inactive';
  onstop?: () => void;
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.onstop?.(); }
}

let tree: ReturnType<typeof create>;
const draft = (text = 'Draft', disabled = false) =>
  h(DraftVoiceInput, { disabled, text, onText, onListeningChange });
const button = () => tree.root.findAllByType('button')[0];
const click = async () => { await act(async () => { button().props.onClick(); }); };
function hide() {
  Object.assign(document, { hidden: true });
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  Object.assign(document, { hidden: false });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.windowLabel = 'tray';
  mocks.ready.mockResolvedValue(false);
  mocks.invoke.mockResolvedValue(undefined);
  getUserMedia.mockResolvedValue(stream);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('window', Object.assign(new EventTarget(), { SpeechRecognition: WebSpeech }));
  vi.stubGlobal('navigator', { userAgent: 'Windows', language: 'en', mediaDevices: { getUserMedia } });
  vi.stubGlobal('MediaRecorder', Recorder);
  act(() => { tree = create(draft()); });
});

afterEach(() => {
  act(() => tree.unmount());
  vi.unstubAllGlobals();
});

it('requires fresh web consent, appends finals to the latest draft and rejects callbacks after hiding', async () => {
  expect(mocks.useAui).not.toHaveBeenCalled();
  expect(mocks.ready).not.toHaveBeenCalled();
  expect(getUserMedia).not.toHaveBeenCalled();
  await click();
  expect(start).not.toHaveBeenCalled();
  hide();
  await click();
  expect(start).not.toHaveBeenCalled();
  await click();
  expect(start).toHaveBeenCalledOnce();
  expect(mocks.invoke).not.toHaveBeenCalled();
  expect(onListeningChange).toHaveBeenLastCalledWith(true);
  act(() => tree.update(draft('Edited')));
  const result = web.onresult!;
  const final = (transcript: string) => result({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript } }] });
  act(() => { final('one'); final('two'); });
  expect(onText.mock.calls).toEqual([['Edited one'], ['Edited one two']]);
  hide();
  expect(abort).toHaveBeenCalledOnce();
  expect(onListeningChange).toHaveBeenLastCalledWith(false);
  act(() => final('late'));
  expect(onText).toHaveBeenCalledTimes(2);
});

it('allows offline-only tray dictation and stops tracks before transcription completes', async () => {
  Reflect.deleteProperty(window, 'SpeechRecognition');
  act(() => tree.update(draft()));
  expect(button().props.disabled).toBe(false);
  mocks.ready.mockResolvedValue(true);
  let resolve!: (value: { text: string }) => void;
  mocks.transcribe.mockReturnValue(new Promise((done) => { resolve = done; }));
  await click();
  expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
  await click();
  expect(stopTrack).toHaveBeenCalledOnce();
  expect(mocks.transcribe).toHaveBeenCalledOnce();
  hide();
  await act(async () => { resolve({ text: 'late' }); });
  expect(onText).not.toHaveBeenCalled();
  expect(onListeningChange.mock.calls).toEqual([[true], [false]]);
  expect(mocks.invoke).not.toHaveBeenCalled();
});

it('appends offline text without requesting browser or native recognition', async () => {
  mocks.ready.mockResolvedValue(true);
  mocks.transcribe.mockResolvedValue({ text: 'offline' });
  await click();
  act(() => tree.update(draft('Updated')));
  await click();
  expect(onText).toHaveBeenCalledExactlyOnceWith('Updated offline');
  expect(start).not.toHaveBeenCalled();
  expect(mocks.invoke).not.toHaveBeenCalled();
});

it.each(['hide', 'disable', 'unmount'])('discards a permission grant after %s without fallback', async (reason) => {
  mocks.ready.mockResolvedValue(true);
  let grant!: (value: typeof stream) => void;
  getUserMedia.mockReturnValue(new Promise((done) => { grant = done; }));
  await click();
  if (reason === 'hide') hide();
  if (reason === 'disable') {
    act(() => tree.update(draft('', true)));
    act(() => tree.update(draft()));
  }
  if (reason === 'unmount') act(() => tree.unmount());
  await act(async () => { grant(stream); });
  expect(stopTrack).toHaveBeenCalledOnce();
  expect(onListeningChange.mock.calls).toEqual([[true], [false]]);
  expect(mocks.invoke).not.toHaveBeenCalled();
  expect(onText).not.toHaveBeenCalled();
  if (reason !== 'unmount') {
    mocks.ready.mockResolvedValue(false);
    await click();
    expect(start).not.toHaveBeenCalled();
  }
});

it('cancels a main-window native session on blur and ignores queued finals', async () => {
  mocks.windowLabel = 'main';
  const off = vi.fn();
  mocks.listen.mockResolvedValue(off);
  act(() => tree.update(draft()));
  await click();
  const [, { sessionId }] = mocks.invoke.mock.calls[0];
  const event = mocks.listen.mock.calls[0][1];
  const send = (kind: string) => event({ payload: { session_id: sessionId, kind, text: 'native' } });
  act(() => { send('ready'); send('final'); });
  expect(onText).toHaveBeenCalledExactlyOnceWith('Draft native');
  await act(async () => { window.dispatchEvent(new Event('blur')); });
  expect(mocks.invoke).toHaveBeenLastCalledWith('cancel_native_voice', { sessionId });
  expect(off).toHaveBeenCalledOnce();
  act(() => send('final'));
  expect(onText).toHaveBeenCalledOnce();
  expect(onListeningChange).toHaveBeenLastCalledWith(false);
});

it.each(['pagehide', 'unmount'])('releases an active recording on %s without transcribing', async (reason) => {
  mocks.ready.mockResolvedValue(true);
  await click();
  expect(onListeningChange).toHaveBeenLastCalledWith(true);
  act(() => {
    if (reason === 'pagehide') window.dispatchEvent(new Event('pagehide'));
    else tree.unmount();
  });
  expect(stopTrack).toHaveBeenCalledOnce();
  expect(onListeningChange.mock.calls).toEqual([[true], [false]]);
  expect(mocks.transcribe).not.toHaveBeenCalled();
  expect(onText).not.toHaveBeenCalled();
});
