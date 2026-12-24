import React, { createElement as h, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveCallBarFixture } from '../../../tests/fixtures/LiveCallBarFixture';
import en from '../../locales/en-US.json';
import ja from '../../locales/ja-JP.json';
import zh from '../../locales/zh-CN.json';
import { useLiveCallStore } from '../../stores/useLiveCallStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { GlobalLiveCallHost } from './GlobalLiveCallHost';
import { HybridComposer } from './HybridComposer';
import { interruptButtonProps, type LiveCallBarProps } from './LiveCallBar';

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
      'zh-CN': { translation: zh }, 'en-US': { translation: en }, 'ja-JP': { translation: ja },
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
