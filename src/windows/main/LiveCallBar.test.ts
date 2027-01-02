import React, { createElement as h, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'react-test-renderer';
import { LiveCallBarFixture } from '../../../tests/fixtures/LiveCallBarFixture';
import en from '../../locales/en-US.json';
import ja from '../../locales/ja-JP.json';
import zh from '../../locales/zh-CN.json';
import { useLiveCallStore } from '../../stores/useLiveCallStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { bindLiveChatModels, liveCallControls, liveChatOptions } from './liveCallControls';
import { GlobalLiveCallHost } from './GlobalLiveCallHost';
import { HybridComposer } from './HybridComposer';
import { LiveCallBar, interruptButtonProps, type LiveCallBarProps } from './LiveCallBar';

vi.mock('../../components/RichMarkdown', () => ({ RichMarkdown: () => null }));
vi.mock('../../components/ModelProviderLogo', () => ({ ModelProviderLogo: () => null }));
vi.mock('../../components/ExternalSourceIcon', () => ({
  ExternalSourceIcon: () => null,
  externalSourceLabel: (id: string) => id,
  normalizeExternalSourceId: (id: string) => id,
}));

const capture = vi.hoisted(() => vi.fn<(props: LiveCallBarProps) => void>());
vi.mock('./LiveCallBar', async (load) => {
  const actual = await load<typeof import('./LiveCallBar')>();
  return {
    ...actual,
    LiveCallBar: (props: LiveCallBarProps) => {
      capture(props);
      return h(actual.LiveCallBar, props);
    },
  };
});

const initialCall = useLiveCallStore.getState();
const initialWorkbench = useWorkbenchStore.getState();
const i18n = createInstance();
const render = (element: ReactElement) => renderToStaticMarkup(h(I18nextProvider, { i18n }, element));
const stopButton = (html: string) => html.match(/<button[^>]*data-testid="live-call-interrupt"[^>]*>/)?.[0];

beforeEach(async () => {
  // Read the current fixture state instead of Zustand's initial server snapshot.
  vi.spyOn(React, 'useSyncExternalStore').mockImplementation((_subscribe, snapshot) => snapshot());
  await i18n.init({
    lng: 'zh-CN',
    resources: {
      'zh-CN': { translation: structuredClone(zh) }, 'en-US': { translation: en }, 'ja-JP': { translation: ja },
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  capture.mockClear();
  useLiveCallStore.setState(initialCall, true);
  useWorkbenchStore.setState(initialWorkbench, true);
});

describe('Live Call task control', () => {
  it.each(['inline', 'floating'] as const)('routes only the %s stop action to the call store', async (host) => {
    const interruptTurn = vi.fn().mockRejectedValue(new Error('private server detail'));
    const hangUp = vi.fn(), toggleCall = vi.fn(), toggleMute = vi.fn(), toggleSpeakerMute = vi.fn();
    const cancelActiveRun = vi.fn();
    useWorkbenchStore.setState({ railView: host === 'inline' ? 'home' : 'plugins', cancelActiveRun });
    useLiveCallStore.setState({
      phase: 'thinking', interruptTurn, hangUp, toggleCall, toggleMute, toggleSpeakerMute,
    });
    const show = () => render(host === 'inline' ? h(HybridComposer) : h(GlobalLiveCallHost));
    const press = () => interruptButtonProps(capture.mock.lastCall![0]).onClick();
    const html = show();
    expect(html.match(/data-testid="live-call-interrupt"/g)).toHaveLength(1);
    expect(stopButton(html)).not.toContain('aria-keyshortcuts');
    await press();
    expect(interruptTurn).toHaveBeenCalledExactlyOnceWith();
    for (const other of [hangUp, toggleCall, toggleMute, toggleSpeakerMute, cancelActiveRun]) {
      expect(other).not.toHaveBeenCalled();
    }

    for (const interruptStatus of ['pending', 'stopped', 'unsupported', 'expired'] as const) {
      useLiveCallStore.setState({ interruptStatus });
      const updated = show();
      expect(stopButton(updated)).toContain('aria-disabled="true"');
      expect(stopButton(updated)).toContain(`aria-busy="${interruptStatus === 'pending'}"`);
      expect(updated).toContain(zh.liveCall.interrupt[interruptStatus]);
      await press();
    }
    expect(interruptTurn).toHaveBeenCalledOnce();
    useLiveCallStore.setState({ phase: 'live', interruptStatus: 'ready' });
    expect(stopButton(show())).toContain('aria-disabled="false"');
    for (const phase of ['connecting', 'ended', 'error', 'idle'] as const) {
      useLiveCallStore.setState({ phase });
      expect(stopButton(show())).toBeUndefined();
    }
  });

  it.each(['inline', 'floating'] as const)('exposes response-scoped playback control only with confirmed audio in %s', (host) => {
    const skipPlayback = vi.fn();
    const interruptTurn = vi.fn();
    useWorkbenchStore.setState({ railView: host === 'inline' ? 'home' : 'plugins' });
    useLiveCallStore.setState({
      phase: 'live', playbackReady: false, skipPlayback, interruptTurn,
      playback: { responseId: 'reply-a', active: true, skipped: false },
    });
    const show = () => render(host === 'inline' ? h(HybridComposer) : h(GlobalLiveCallHost));
    expect(show()).not.toContain(zh.liveCall.skipPlayback);
    useLiveCallStore.setState({ playbackReady: true });
    expect(show()).toContain(`aria-label="${zh.liveCall.skipPlayback}"`);
    capture.mock.lastCall![0].onSkipPlayback?.('reply-a');
    expect(skipPlayback).toHaveBeenCalledExactlyOnceWith('reply-a');
    expect(interruptTurn).not.toHaveBeenCalled();
    useLiveCallStore.setState({ playback: { responseId: 'reply-a', active: true, skipped: true } });
    expect(show()).not.toContain(zh.liveCall.skipPlayback);
  });

  it('shows the same pending request and result after switching from chat to the floating dock', async () => {
    const interruptTurn = vi.fn().mockResolvedValue(null);
    useWorkbenchStore.setState({ railView: 'home' });
    useLiveCallStore.setState({ phase: 'live', interruptTurn });
    expect(stopButton(render(h(GlobalLiveCallHost)))).toBeUndefined();
    render(h(HybridComposer));
    await interruptButtonProps(capture.mock.lastCall![0]).onClick();
    useLiveCallStore.setState({ interruptStatus: 'pending' });
    useWorkbenchStore.setState({ railView: 'plugins' });
    expect(render(h(GlobalLiveCallHost))).toContain(zh.liveCall.interrupt.pending);
    await interruptButtonProps(capture.mock.lastCall![0]).onClick();
    expect(interruptTurn).toHaveBeenCalledOnce();
    useLiveCallStore.setState({ interruptStatus: 'unconfirmed' });
    expect(render(h(GlobalLiveCallHost))).toContain(zh.liveCall.interrupt.unconfirmed);
    useWorkbenchStore.setState({ railView: 'home' });
    expect(render(h(HybridComposer))).toContain(zh.liveCall.interrupt.unconfirmed);
  });

  it.each([['zh-CN', zh], ['en-US', en], ['ja-JP', ja]] as const)(
    'renders the named control and linked live feedback in %s', async (locale, catalog) => {
      await i18n.changeLanguage(locale);
      const html = render(h(LiveCallBarFixture));
      expect(html).toContain('00:42');
      const button = stopButton(html);
      expect(button).toContain('type="button"');
      expect(button).toContain(`aria-label="${catalog.liveCall.stopTask}"`);
      expect(button).toContain(`title="${catalog.liveCall.stopTaskHint}"`);
      expect(html).toContain(`>${catalog.liveCall.stopTask}</span>`);
      const descriptions = button?.match(/aria-describedby="([^"]+)"/)?.[1].split(' ');
      expect(descriptions).toHaveLength(2);
      expect(html).toContain(`id="${descriptions![0]}">${catalog.liveCall.stopTaskHint}`);
      expect(html).toContain(`id="${descriptions![1]}" data-testid="live-call-interrupt-status" role="status" aria-live="polite"`);
    },
  );
});

const conversation = (id: string) => ({
  id, cuemeshSessionId: id, agentId: 'codex', title: id, updatedAt: '', turns: [], running: false, eventCursor: 0,
});

function chatFixture() {
  const syncRunOptions = vi.fn().mockResolvedValue(undefined);
  const retryCall = vi.fn().mockResolvedValue(undefined);
  const dismissDisconnect = vi.fn();
  const selectThread = vi.fn().mockResolvedValue(undefined);
  const catalog = {
    ...initialWorkbench.modelCatalog,
    source: 'run_options' as const,
    currentModel: 'gpt-first',
    currentEffort: 'medium',
    models: [
      { value: 'gpt-first', label: 'First model' },
      { value: 'gpt-next', label: 'Next model' },
      { value: 'claude-sonnet', label: 'Incompatible' },
    ],
  };
  useWorkbenchStore.setState({
    activeThreadId: 'one', threads: [conversation('one'), conversation('two')],
    modelCatalog: catalog, activeAgentId: 'codex', selectThread,
  });
  useLiveCallStore.setState({
    phase: 'live', activeSessionId: 'one', activeAgentId: 'codex', activeModel: 'gpt-first',
    provider: 'openai', voiceModel: 'realtime-only', syncRunOptions, retryCall, dismissDisconnect,
  });
  return { catalog, syncRunOptions, retryCall, dismissDisconnect, selectThread };
}

describe('call model and recovery controls', () => {
  const controls = () => liveCallControls(useWorkbenchStore.getState(), useLiveCallStore.getState());
  it.each(['inline', 'floating'] as const)('renders the confirmed model in both %s sizes and labels only the pending choice', host => {
    const { syncRunOptions } = chatFixture();
    useWorkbenchStore.setState({ railView: host === 'inline' ? 'home' : 'plugins' });
    const show = () => render(host === 'inline' ? h(HybridComposer) : h(GlobalLiveCallHost));
    for (const expanded of [false, true]) {
      useLiveCallStore.setState({ expanded });
      const html = show();
      expect(html).toContain('data-testid="live-call-brain-model"');
      expect(html).toContain('value="gpt-first" selected="">First model');
      expect(html).toContain('value="claude-sonnet" disabled=""');
      expect(html).toContain(zh.liveCall.model.incompatible);
      expect(html).toContain('realtime-only');
    }
    useLiveCallStore.setState({ activeEffort: 'xhigh' });
    expect(show()).toContain('data-testid="live-call-active-effort"');
    expect(show()).toContain('>xhigh</span>');
    useLiveCallStore.setState({ activeEffort: null });
    expect(show()).not.toContain('data-testid="live-call-active-effort"');
    const props = capture.mock.lastCall![0];
    props.onSelectModel?.('claude-sonnet');
    props.onSelectModel?.('missing');
    expect(syncRunOptions).not.toHaveBeenCalled();
    props.onSelectModel?.('gpt-next');
    expect(syncRunOptions).toHaveBeenCalledExactlyOnceWith({ sessionId: 'one', model: 'gpt-next', modelLabel: 'Next model' });
    useLiveCallStore.setState({ pendingModel: 'gpt-next', pendingModelLabel: 'Next model' });
    const pending = show();
    expect(pending).toContain('value="gpt-first" selected="">First model');
    expect(pending).toContain(i18n.t('liveCall.model.pending', { model: 'Next model' }));
    capture.mock.lastCall![0].onSelectModel?.('gpt-first');
    expect(syncRunOptions).toHaveBeenCalledOnce();
    useLiveCallStore.setState({ pendingModel: null, pendingModelLabel: null, modelFeedback: 'denied' });
    expect(show()).toContain(zh.liveCall.model.denied);
    useLiveCallStore.setState({ activeSessionId: 'two', activeModel: 'other', activeModelLabel: 'Other call' });
    const foreign = show();
    expect(foreign).toContain(zh.liveCall.model.conversation);
    expect(foreign).toContain('Other call');
    expect(capture.mock.lastCall![0].choices).toEqual([]);
  });

  it.each(['inline', 'floating'] as const)('keeps %s media failures dismissible without offering a blocked retry', host => {
    chatFixture();
    useWorkbenchStore.setState({ railView: host === 'inline' ? 'home' : 'plugins' });
    for (const issue of ['unavailable', 'microphoneDenied', 'microphoneMissing', 'microphoneBusy'] as const) {
      i18n.addResource('zh-CN', 'translation', `liveCall.disconnect.${issue}`, `Localized ${issue}`);
      useLiveCallStore.setState({ phase: 'error', mediaIssue: issue, activeSessionId: null, caption: 'Stale message' });
      const html = render(host === 'inline' ? h(HybridComposer) : h(GlobalLiveCallHost));
      expect(html).toContain(`Localized ${issue}`);
      expect(html).not.toContain('Stale message');
      expect(html).toContain(`aria-label="${zh.liveCall.dismiss}"`);
      expect(html.includes('data-testid="live-call-retry"')).toBe(
        issue === 'microphoneMissing' || issue === 'microphoneBusy',
      );
    }
  });

  it.each(['inline', 'floating'] as const)('offers retry and dismissal after loss in the %s host', host => {
    const { retryCall, dismissDisconnect, selectThread } = chatFixture();
    useWorkbenchStore.setState({ railView: host === 'inline' ? 'home' : 'plugins' });
    const show = () => render(host === 'inline' ? h(HybridComposer) : h(GlobalLiveCallHost));
    for (const phase of ['error', 'ended'] as const) {
      useLiveCallStore.setState({ phase, retrySessionId: 'one', activeSessionId: null, caption: 'Voice connection expired' });
      const html = show();
      expect(html).toContain('data-testid="live-call-retry"');
      expect(html).toContain('Voice connection expired');
      expect(html).not.toContain('data-testid="live-call-brain-model"');
    }
    const props = capture.mock.lastCall![0];
    props.onRetry?.();
    expect(retryCall).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 'one', model: 'gpt-first' }));
    props.onDismiss?.();
    expect(dismissDisconnect).toHaveBeenCalledOnce();
    useWorkbenchStore.setState({ activeThreadId: 'two' });
    expect(show()).toContain(zh.liveCall.returnToCall);
    capture.mock.lastCall![0].onRetry?.();
    expect(selectThread).toHaveBeenCalledExactlyOnceWith('one');
    expect(retryCall).toHaveBeenCalledOnce();
  });

  it('synchronizes confirmed call and chat changes without echo PATCHes or cross-thread writes', () => {
    const { catalog, syncRunOptions } = chatFixture();
    const unbind = bindLiveChatModels();
    try {
      expect(liveChatOptions('one')).toMatchObject({ sessionId: 'one', model: 'gpt-first', effort: 'medium' });
      expect(liveChatOptions('two')).not.toHaveProperty('model');
      useLiveCallStore.setState({ activeModel: 'gpt-next' });
      expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('gpt-next');
      expect(syncRunOptions).not.toHaveBeenCalled();
      useWorkbenchStore.setState({ modelCatalog: { ...catalog, currentEffort: 'high' } });
      expect(syncRunOptions).toHaveBeenCalledExactlyOnceWith({
        sessionId: 'one', model: 'gpt-first', modelLabel: 'First model', effort: 'high',
      });
      useWorkbenchStore.setState({ activeThreadId: 'two', modelCatalog: { ...catalog, models: [...catalog.models] } });
      useLiveCallStore.setState({ activeModel: 'gpt-first' });
      useLiveCallStore.setState({ activeModel: 'gpt-next' });
      expect(controls().ownsChat).toBe(false);
      expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('gpt-first');
      useWorkbenchStore.setState({ activeThreadId: 'one' });
      expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('gpt-next');
      expect(syncRunOptions).toHaveBeenCalledOnce();
      useWorkbenchStore.setState({ runtimeChangePending: true });
      expect(controls().props.modelUnavailable).toBe('busy');
      useWorkbenchStore.setState({ runtimeChangePending: false, modelCatalog: { ...catalog, models: [] } });
      expect(controls().props.modelUnavailable).toBe('unavailable');
    } finally {
      unbind();
    }
  });
});

describe('mounted call controls', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('sends the selected option through the card and keeps keyboard and approval controls on the admitted chat', async () => {
    const { syncRunOptions, selectThread } = chatFixture();
    const setRailView = vi.fn(), openBrowserTab = vi.fn(), hangUp = vi.fn().mockResolvedValue(undefined);
    const toggleMute = vi.fn(), toggleSpeakerMute = vi.fn(), toggleExpanded = vi.fn();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', Object.assign(new EventTarget(), { matchMedia: () => ({ matches: true }) }));
    useWorkbenchStore.setState({ railView: 'plugins', setRailView, openBrowserTab });
    useLiveCallStore.setState({ hangUp, toggleMute, toggleSpeakerMute, toggleExpanded });
    render(h(GlobalLiveCallHost));
    const props = capture.mock.lastCall![0];
    let view!: ReturnType<typeof create>;
    React.act(() => { view = create(h(I18nextProvider, { i18n }, h(LiveCallBar, props))); });
    try {
      const select = view.root.findByType('select');
      expect(select.props.value).toBe('gpt-first');
      React.act(() => select.props.onChange({ currentTarget: { value: 'gpt-next' } }));
      expect(syncRunOptions).toHaveBeenCalledExactlyOnceWith({
        sessionId: 'one', model: 'gpt-next', modelLabel: 'Next model',
      });
      const press = (label: string) => view.root.findByProps({ 'aria-label': label }).props.onClick();
      React.act(() => {
        press(zh.liveCall.mute);
        press(zh.liveCall.muteSpeaker);
        press(zh.liveCall.expandCard);
        press(zh.liveCall.hangUp);
      });
      expect(toggleMute).toHaveBeenCalledOnce();
      expect(toggleSpeakerMute).toHaveBeenCalledOnce();
      expect(toggleExpanded).toHaveBeenCalledOnce();
      expect(hangUp).toHaveBeenCalledOnce();
    } finally {
      React.act(() => view.unmount());
    }
    useWorkbenchStore.setState({ activeThreadId: 'two' });
    render(h(GlobalLiveCallHost));
    const other = capture.mock.lastCall![0];
    other.onFocusApprovals?.();
    other.onReturnToChat?.();
    other.onOpenWebLink?.('https://example.invalid', 'Example');
    expect(selectThread).toHaveBeenCalledTimes(2);
    expect(selectThread).toHaveBeenCalledWith('one');
    expect(setRailView).toHaveBeenCalledWith('home');
    expect(openBrowserTab).toHaveBeenCalledWith('https://example.invalid', 'Example');
  });

  it('renders a measured waveform, scopes the skip action and closes its analyzer on teardown', () => {
    chatFixture();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const requestFrame = vi.fn(), cancelFrame = vi.fn();
    vi.stubGlobal('window', {
      requestAnimationFrame: requestFrame, cancelAnimationFrame: cancelFrame,
      matchMedia: () => ({ matches: false }),
    });
    const disconnect = vi.fn(), close = vi.fn(async () => {});
    const read = vi.fn((buffer: Uint8Array) => { buffer.fill(192); });
    vi.stubGlobal('AudioContext', class {
      createAnalyser() { return { frequencyBinCount: 32, getByteFrequencyData: read }; }
      createMediaStreamSource() { return { connect: vi.fn(), disconnect }; }
      close = close;
    });
    const skipPlayback = vi.fn();
    useWorkbenchStore.setState({ railView: 'plugins' });
    useLiveCallStore.setState({
      skipPlayback, audioStream: {} as MediaStream, playbackReady: true,
      playback: { active: true, skipped: false, responseId: 'reply' },
    });
    render(h(GlobalLiveCallHost));
    let view!: ReturnType<typeof create>;
    React.act(() => {
      view = create(h(I18nextProvider, { i18n }, h(LiveCallBar, capture.mock.lastCall![0])));
    });
    try {
      const frame = requestFrame.mock.calls[0][0];
      React.act(() => { frame(60); frame(65); });
      expect(read).toHaveBeenCalledOnce();
      React.act(() => view.root.findByProps({ 'aria-label': zh.liveCall.skipPlayback }).props.onClick());
      expect(skipPlayback).toHaveBeenCalledExactlyOnceWith('reply');
    } finally {
      React.act(() => view.unmount());
    }
    expect(cancelFrame).toHaveBeenCalledOnce();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it('keeps the floating summary outside chat without covering an embedded host', () => {
    useWorkbenchStore.setState({ railView: 'plugins' });
    useLiveCallStore.setState({
      phase: 'idle',
      lastHangupSummary: {
        id: 'summary', callId: 'call', sessionId: 'one', elapsedSec: 3672, userTurns: 1, assistantTurns: 1,
        outcome: 'completed', lastUserText: 'question', lastAssistantText: 'reply', createdAt: 0,
      },
    });
    const summary = render(h(GlobalLiveCallHost));
    expect(summary).toContain('global-live-call-summary');
    expect(summary).toContain('1:01:12');
    expect(render(h(GlobalLiveCallHost, { embedded: true }))).toBe('');
  });
});
