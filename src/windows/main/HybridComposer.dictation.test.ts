import { publishedCatalog } from '../../stores/modelCatalog.fixture';
import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startVoiceDictation } from '../../api/voiceClient';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { HybridComposer } from './HybridComposer';
import i18n from '../../i18n';

vi.mock('../../api/voiceClient', () => ({ startVoiceDictation: vi.fn() }));
vi.mock('../../lib/uiSounds', () => ({ playUiSound: vi.fn() }));
vi.mock('../../components/chat/AutoSpaceContextPill', () => ({ AutoSpaceContextPill: () => null }));
vi.mock('../../components/ModelProviderLogo', () => ({ ModelProviderLogo: () => null }));
vi.mock('../../components/ExternalSourceIcon', () => ({
  ExternalSourceIcon: () => null, externalSourceLabel: String, normalizeExternalSourceId: String,
}));

const initial = useWorkbenchStore.getState();
const state = useWorkbenchStore.getState;
const start = vi.mocked(startVoiceDictation);
const stop = vi.fn(async () => {});
const send = vi.fn(async () => {});
const queue = vi.fn();
const steer = vi.fn<
  (
    note?: string,
    mode?: 'preempt' | 'steer',
    opts?: {
      targetThreadId?: string;
      fallbackComposerText?: string;
      onAborted?: () => void;
    },
  ) => Promise<void>
>(async () => {});
const thread = (id: string) => ({
  id, agentId: 'fixture', cuemeshSessionId: id, title: id, isDraft: true,
  updatedAt: '', turns: [], running: false, eventCursor: -1,
});
let view: ReturnType<typeof create>;
const input = () => view.root.findByType('textarea');
const mic = () => view.root.findByProps({ title: i18n.t('composer.micTooltip') });
const toggle = () => act(async () => { mic().props.onClick(); });
const event = (key: string) => ({
  key, preventDefault: vi.fn(), nativeEvent: { key, isComposing: false, keyCode: 0 },
});
const recognition = () => start.mock.lastCall![0];
const select = (id: string) => act(async () => { await state().selectThread(id); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    innerWidth: 1200, requestAnimationFrame: vi.fn(), cancelAnimationFrame: vi.fn(),
    location: { search: '', hostname: 'localhost', pathname: '/' },
  }));
  start.mockResolvedValue({ stop });
  useWorkbenchStore.setState({
    activeAgentId: 'fixture', activeThreadId: 'a', threads: [thread('a'), thread('b')],
    composerText: '', composerVoiceMeta: null, composerRevision: {}, draftsByThreadId: { b: 'draft B' },
    voiceDraftsByThreadId: {},
    voiceListening: false, queuedPrompts: [], sendPrompt: send, enqueueComposerPrompt: queue, steerActiveTurn: steer,
  });
  act(() => { view = create(createElement(HybridComposer)); });
});

it('explains unavailable calling before creating a session or opening the microphone', async () => {
  vi.stubGlobal('navigator', { mediaDevices: {} });
  const showToast = vi.fn();
  const materializeDraftThread = vi.fn();
  act(() => { useWorkbenchStore.setState({
    threads: [{ ...thread('a'), isDraft: true }], showToast, materializeDraftThread,
  }); });
  const call = view.root.findByProps({ 'data-call-trigger': true });
  expect(call.props['aria-disabled']).toBe(true);
  await act(async () => { call.props.onClick(); });
  expect(showToast).toHaveBeenCalledWith(i18n.t('liveCall.disconnect.unavailable'));
  expect(materializeDraftThread).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

afterEach(() => {
  act(() => { view?.unmount(); });
  useWorkbenchStore.setState(initial, true);
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('ordinary composer dictation', () => {
  it('appends a final to the existing draft without sending, steering or queueing it', async () => {
    act(() => state().setComposerText('不要'));
    await toggle();
    act(() => recognition().onFinal('停止当前任务'));
    expect(state().composerText).toBe('不要停止当前任务');
    expect(state().draftsByThreadId.a).toBe(state().composerText);
    expect(state().composerVoiceMeta?.inputModality).toBe('voice_dictation');
    expect(send).not.toHaveBeenCalled();
    expect(steer).not.toHaveBeenCalled();
    expect(queue).not.toHaveBeenCalled();
    act(() => input().props.onChange({ target: { value: 'edited by the user' } }));
    await act(async () => { view.root.findByProps({ 'data-dcc-slot': 'send' }).props.onClick(); });
    expect(send).toHaveBeenCalledOnce();
  });

  it('keeps interim text out of saved drafts and restores the original on Escape', async () => {
    act(() => state().setComposerText('draft A'));
    await toggle();
    const old = recognition();
    act(() => old.onPartial('not reviewed'));
    expect(input().props.value).toContain('not reviewed');
    expect(state().draftsByThreadId.a).toBe('draft A');
    act(() => input().props.onKeyDown(event('Escape')));
    act(() => old.onFinal('late final'));
    expect(input().props.value).toBe('draft A');
    expect(state().voiceListening).toBe(false);
    expect(state().composerVoiceMeta).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects old results after a switch, including a round trip to the original thread', async () => {
    act(() => state().setComposerText('draft A'));
    await toggle();
    const old = recognition();
    await select('b');
    act(() => old.onPartial('late partial'));
    expect(state().composerText).toBe('draft B');
    await select('a');
    act(() => old.onFinal('late final'));
    expect(state().composerText).toBe('draft A');
    expect(state().draftsByThreadId.b).toBe('draft B');
    expect(state().composerVoiceMeta).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('does not restore cleared speech or overwrite a manual correction', async () => {
    await toggle();
    const old = recognition();
    act(() => old.onPartial('partial'));
    act(() => input().props.onChange({ target: { value: '' } }));
    act(() => old.onFinal('late'));
    expect(state().composerText).toBe('');
    await toggle();
    const next = recognition();
    act(() => state().setComposerText('manual correction'));
    act(() => next.onFinal('late again'));
    expect(state().composerText).toBe('manual correction');
  });

  it('releases listening and drops a late final when the route changes without a thread change', async () => {
    await toggle();
    const attempt = recognition();
    expect(mic().props['aria-pressed']).toBe(true);
    const status = view.root.findByProps({ 'data-testid': 'composer-dictation-listening' });
    expect(status.props.role).toBe('status');
    expect(view.root.findByProps({ title: i18n.t('liveCall.startHint') }).props.disabled).toBe(true);
    act(() => attempt.onPartial('temporary'));
    expect(state().voiceListening).toBe(true);
    expect(input().props.value).toBe('temporary');
    act(() => useWorkbenchStore.setState({ railView: 'plugins' }));
    expect(attempt.signal?.aborted).toBe(true);
    expect(mic().props['aria-pressed']).toBe(false);
    expect(view.root.findAllByProps({ 'data-testid': 'composer-dictation-listening' })).toHaveLength(0);
    expect(state().voiceListening).toBe(false);
    act(() => attempt.onFinal('late'));
    expect(input().props.value).toBe('');
    expect(state().composerVoiceMeta).toBeNull();
  });

  it('shows current bridge failures and ignores stale status or start rejections', async () => {
    let reject!: (error: Error) => void;
    start.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    await toggle();
    const old = recognition();
    await toggle();
    await toggle();
    await act(async () => {
      old.onStatus?.('unavailable old bridge');
      reject(new Error('abandoned start'));
    });
    expect(state().voiceListening).toBe(true);
    expect(JSON.stringify(view.toJSON())).not.toContain('unavailable old bridge');
    act(() => {
      recognition().onStatus?.('unavailable current bridge');
      recognition().onFinal('');
    });
    expect(JSON.stringify(view.toJSON())).toContain('unavailable current bridge');
    start.mockRejectedValueOnce(new Error('start failed'));
    await toggle();
    expect(state().voiceListening).toBe(false);
    expect(state().composerVoiceMeta).toBeNull();
  });

  it('never populates another composer after unmount', async () => {
    await toggle();
    const old = recognition();
    act(() => view.unmount());
    act(() => old.onFinal('late'));
    expect(state().voiceListening).toBe(false);
    expect(state().composerText).toBe('');
  });

  it('keeps a finished voice draft and its provenance with the authoring thread', async () => {
    await toggle();
    act(() => recognition().onFinal('review me'));
    await select('b');
    expect(state().composerText).toBe('draft B');
    expect(state().composerVoiceMeta).toBeNull();
    await select('a');
    expect(state().composerText).toBe('review me');
    expect(state().composerVoiceMeta?.inputModality).toBe('voice_dictation');
  });

  it('starts a new conversation without inheriting a voice draft', async () => {
    act(() => { useWorkbenchStore.setState({ threads: [{ ...thread('a'), isDraft: false }] }); });
    await toggle();
    act(() => recognition().onFinal('keep in A'));
    await act(async () => { await state().createNewThread('fixture'); });
    expect(state().activeThreadId).not.toBe('a');
    expect(state().composerText).toBe('');
    expect(state().composerVoiceMeta).toBeNull();
    expect(state().draftsByThreadId.a).toBe('keep in A');
  });

  it.each(['send', 'queue', 'steer'] as const)('does not %s a partial hypothesis or an unreviewed final', async (action) => {
    act(() => {
      useWorkbenchStore.setState({ threads: [{ ...thread('a'), running: true }] });
      state().setComposerText('prefix');
    });
    await toggle();
    const current = recognition();
    act(() => current.onPartial('incomplete'));
    stop.mockImplementationOnce(async () => { current.onFinal('corrected'); });
    const key = { ...event('Enter'), altKey: action === 'queue', ctrlKey: action === 'steer' };
    await act(async () => { input().props.onKeyDown(key); });
    expect(key.preventDefault).toHaveBeenCalledOnce();
    expect(state().composerText).toBe('prefix corrected');
    for (const fn of [send, queue, steer]) expect(fn).not.toHaveBeenCalled();
    await act(async () => { input().props.onKeyDown(key); });
    expect({ send, queue, steer }[action]).toHaveBeenCalledOnce();
  });

  it('rejects a stale send handler if a new final has not been rendered yet', async () => {
    act(() => state().setComposerText('typed'));
    await toggle();
    const click = view.root.findByProps({ 'data-dcc-slot': 'send' }).props.onClick;
    act(() => {
      recognition().onFinal('new');
      click();
    });
    expect(state().composerText).toBe('typed new');
    expect(send).not.toHaveBeenCalled();
  });

  it('requires a fresh confirmation after a trailing Web Speech correction', async () => {
    const actual = await vi.importActual<typeof import('../../api/voiceClient')>('../../api/voiceClient');
    start.mockImplementationOnce(actual.startVoiceDictation);
    let browser!: Recognition;
    class Recognition {
      onresult?: (event: { resultIndex: number; results: { isFinal: boolean; 0: { transcript: string } }[] }) => void;
      onend?: () => void;
      constructor() { browser = this; }
      start() {}
      stop = vi.fn();
      abort = vi.fn();
    }
    vi.stubGlobal('navigator', {});
    Object.assign(window, { SpeechRecognition: Recognition });
    await toggle();
    const words = (transcript: string) => ({ isFinal: true, 0: { transcript } });
    act(() => browser.onresult!({ resultIndex: 0, results: [words('继续')] }));
    act(() => input().props.onKeyDown(event('Enter')));
    expect(browser.stop).toHaveBeenCalledOnce();
    expect(state().composerText).toBe('');
    await act(async () => {
      browser.onresult!({ resultIndex: 1, results: [words('继续'), words('，不对，取消')] });
      browser.onend!();
    });
    expect(input().props.value).toBe('继续，不对，取消');
    act(() => input().props.onKeyDown({ ...event('Enter'), repeat: true }));
    expect(send).not.toHaveBeenCalled();
    act(() => input().props.onChange({ target: { value: '' } }));
    expect(state().composerText).toBe('');
    expect(state().composerVoiceMeta).toBeNull();
    expect(state().draftsByThreadId.a).toBeUndefined();
  });

  it('invalidates a pending start and never lets an old stop clear a replacement recording', async () => {
    let started!: (session: { stop: typeof stop }) => void;
    start.mockReturnValueOnce(new Promise((resolve) => { started = resolve; }));
    await toggle();
    const old = recognition();
    await toggle();
    expect(old.signal?.aborted).toBe(true);
    await toggle();
    const next = recognition();
    await act(async () => { started({ stop }); old.onFinal('old'); });
    expect(state().voiceListening).toBe(true);
    let release!: () => void;
    stop.mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve; }));
    await toggle();
    await toggle();
    const latest = recognition();
    await act(async () => { next.onFinal('stale'); release(); });
    expect(state().voiceListening).toBe(true);
    expect(state().composerText).toBe('');
    act(() => latest.onFinal('new'));
    expect(state().composerText).toBe('new');
  });

  it('does not carry dictation across a replaced session behind the same thread key', async () => {
    await toggle();
    const old = recognition();
    act(() => {
      useWorkbenchStore.setState({ threads: [{ ...thread('a'), cuemeshSessionId: 'other' }] });
      old.onFinal('stale');
    });
    expect(state().composerText).toBe('');
    expect(state().voiceListening).toBe(false);
  });

  it('keeps queued speech out of the next manually typed draft', async () => {
    act(() => { useWorkbenchStore.setState({ enqueueComposerPrompt: initial.enqueueComposerPrompt, showToast: vi.fn() }); });
    await toggle();
    act(() => recognition().onFinal('explicit queue'));
    act(() => input().props.onKeyDown({ ...event('Enter'), altKey: true }));
    expect(state().queuedPrompts).toMatchObject([{ text: 'explicit queue', threadId: 'a' }]);
    expect(state().composerText).toBe('');
    act(() => state().setComposerText('typed'));
    expect(state().composerVoiceMeta).toBeNull();
  });

  it('uses the real busy-thread queue only after the user reviews and sends the completed draft', async () => {
    act(() => {
      useWorkbenchStore.setState({
        threads: [{ ...thread('a'), isDraft: false, running: true }],
        sendPrompt: initial.sendPrompt, showToast: vi.fn(), modelCatalog: publishedCatalog(),
      });
    });
    await toggle();
    const current = recognition();
    act(() => current.onPartial('停止当前任务'));
    expect(state().queuedPrompts).toEqual([]);
    stop.mockImplementationOnce(async () => { current.onFinal('不要停止当前任务'); });
    const clickSend = () => act(async () => {
      view.root.findByProps({ 'data-dcc-slot': 'send' }).props.onClick();
    });
    await clickSend();
    expect(state().queuedPrompts).toEqual([]);
    expect(state().composerText).toBe('不要停止当前任务');
    act(() => input().props.onChange({ target: { value: 'reviewed request' } }));
    await clickSend();
    expect(state().queuedPrompts).toMatchObject([{ threadId: 'a', text: 'reviewed request' }]);
    expect(state().composerVoiceMeta).toBeNull();
  });

  it('sends only the displayed draft in the new thread even after a late voice final', async () => {
    const submissions: [string | null, string][] = [];
    send.mockImplementationOnce(async () => { submissions.push([state().activeThreadId, state().composerText]); });
    await toggle();
    const previous = recognition();
    await select('b');
    act(() => previous.onFinal('unrelated task'));
    expect(submissions).toEqual([]);
    await act(async () => { input().props.onKeyDown(event('Enter')); });
    expect(submissions).toEqual([['b', 'draft B']]);
  });

  it('restores a queued prompt in place when immediate steering is aborted', async () => {
    steer.mockImplementationOnce(async (_note, _mode, opts?: { onAborted?: () => void }) => {
      opts?.onAborted?.();
    });
    act(() => {
      useWorkbenchStore.setState({
        composerText: 'active draft',
        draftsByThreadId: { a: 'active draft' },
        queuedPrompts: [
          { id: 'q1', threadId: 'a', text: 'first queued', createdAt: '10:00' },
          { id: 'q2', threadId: 'a', text: 'second queued', createdAt: '10:01' },
        ],
      });
    });

    const steerBtn = view.root.findAllByProps({
      title: '立即插队打断当前回复并发送',
    })[0];
    await act(async () => {
      steerBtn.props.onClick();
    });

    expect(steer).toHaveBeenCalledWith(
      'first queued',
      'preempt',
      expect.objectContaining({ targetThreadId: 'a', onAborted: expect.any(Function) }),
    );
    expect(state().queuedPrompts.map((q) => q.id)).toEqual(['q1', 'q2']);
    expect(state().composerText).toBe('active draft');
    expect(state().draftsByThreadId.a).toBe('active draft');
  });
});
