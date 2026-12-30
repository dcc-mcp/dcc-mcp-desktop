import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveCallBarProps } from '../../../../tests/fixtures/LiveCallBarFixture';
import * as api from '../../../api/liveCallClient';
import { cuemeshClient } from '../../../api/cuemeshClient';
import i18n from '../../../i18n';
import { useWorkbenchStore as chat } from '../../../stores/useWorkbenchStore';
import { LiveCallBar, type LiveCallBarProps } from '../LiveCallBar';
import { DEFAULT_APPROVAL, VoiceModelsConfigCard } from './VoiceModelsConfigCard';

describe('voice approval defaults', () => {
  it('allows spoken confirmation for read-level actions by default', () => {
    expect(DEFAULT_APPROVAL).toMatchObject({ mode: 'voice', voice_max_risk: 'read' });
    expect(DEFAULT_APPROVAL.always_ui).toContain('delete');
  });
});

vi.mock('../../../components/RichMarkdown', () => ({ RichMarkdown: () => null }));

const initial = chat.getState();
const language = i18n.language;
const approval = { mode: 'voice', voice_max_risk: 'read', always_ui: ['publish'] } as const;
const choices = ['gpt-first', 'gpt-next', 'claude-other'].map(value => ({ label: value, value }));
let saved: api.CueMeshLiveConfig;
let view: ReturnType<typeof create>;
let writes: Partial<api.CueMeshLiveConfig>[];

const control = (id: string) => view.root.findByProps({ 'data-testid': id });
const save = () => control('save-voice-models-btn');
const speech = () => control('voice-speech-model-input');
const brain = () => control('voice-exec-model-select');
const markup = () => JSON.stringify(view.toJSON());
const choose = (value: string) => act(() => { brain().props.onChange({ target: { value } }); });
const enter = (value: string) => act(() => { speech().props.onChange({ target: { value } }); });
const submit = async () => act(async () => { save().props.onClick(); });
const mount = async () => act(async () => { view = create(h(VoiceModelsConfigCard)); });

async function bar(props: Partial<LiveCallBarProps> = {}) {
  const actions = {
    onRetry: vi.fn(), onSelectModel: vi.fn(), onHangUp: vi.fn(), onToggleMute: vi.fn(),
    onInterrupt: vi.fn(), onToggleSpeakerMute: vi.fn(), onToggleExpanded: vi.fn(), onCycleRingtone: vi.fn(),
  };
  await act(async () => {
    view = create(h(LiveCallBar, {
      ...liveCallBarProps, ...actions, voiceModelLabel: 'active-audio', modelValue: 'gpt-next',
      choices: choices.slice(0, 2).map(item => ({ ...item, disabled: false })), ...props,
    }));
  });
  return actions;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: true }), location: new URL('http://127.0.0.1:7474/'),
    localStorage: { getItem: () => null },
  });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  await i18n.changeLanguage('zh-CN');
  saved = {
    approval: { ...approval, always_ui: [...approval.always_ui] },
    execution_model: 'gpt-first', execution_effort: 'medium', voice_model: 'custom-voice-model', voice: 'sage',
  };
  writes = [];
  vi.spyOn(api, 'getCueMeshLiveConfig').mockImplementation(async () => structuredClone(saved));
  vi.spyOn(api, 'patchCueMeshLiveConfig').mockImplementation(async input => {
    const payload = JSON.parse(JSON.stringify(input));
    writes.push(payload);
    saved = { ...saved, ...payload };
    return structuredClone(saved);
  });
  chat.setState({
    activeThreadId: 'one', activeAgentId: 'codex',
    threads: ['one', 'two'].map(id => ({
      id, cuemeshSessionId: id, agentId: 'codex', title: id, turns: [], eventCursor: 0, running: false, updatedAt: '',
    })),
    modelCatalog: { ...initial.modelCatalog, source: 'run_options', models: choices, currentModel: 'gpt-first' },
  });
});

afterEach(() => {
  act(() => { view?.unmount(); });
  view = undefined;
  chat.setState(initial, true);
  expect(fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  return i18n.changeLanguage(language).then(() => undefined);
});

describe('persistent call model controls', () => {
  it('shares conversation permissions without writing a second voice policy', async () => {
    await mount();
    expect(control('voice-session-access')).toBeDefined();
    expect(markup()).not.toContain('voiceSettings.approvalAuto');
    expect(writes).toEqual([]);
  });

  it('offers only compatible execution choices, reloads both saved selections and preserves independent settings', async () => {
    await mount();
    expect(brain().findAllByType('option').map(item => item.props.value)).toEqual(['', 'gpt-first', 'gpt-next']);
    expect(speech().props.value).toBe('custom-voice-model');
    expect(save().props.disabled).toBe(true);
    choose('gpt-next');
    enter('  speech-model-v2  ');
    await submit();
    expect(writes).toEqual([{ execution_model: 'gpt-next', voice_model: 'speech-model-v2' }]);
    expect(saved.approval).toEqual(approval);
    expect(markup()).toContain(i18n.t('voiceSettings.savedToast'));
    act(() => { view.unmount(); });
    await mount();
    expect(brain().props.value).toBe('gpt-next');
    expect(speech().props.value).toBe('speech-model-v2');
  });

  it('allows a voice-only update without submitting execution, approval, effort or persona', async () => {
    await mount();
    act(() => { view.root.findByProps({ title: 'gpt-realtime-mini' }).props.onClick(); });
    await submit();
    expect(writes).toEqual([{ voice_model: 'gpt-realtime-mini' }]);
    expect(api.getCueMeshLiveConfig).toHaveBeenCalledTimes(3);
  });

  it('clears overrides by sending null and verifies omitted defaults after reloading', async () => {
    await mount();
    choose('');
    enter('');
    vi.mocked(api.getCueMeshLiveConfig).mockResolvedValueOnce(saved).mockResolvedValueOnce({ approval: saved.approval });
    await submit();
    expect(writes).toEqual([{ voice_model: null, execution_model: null }]);
    expect(save().props.disabled).toBe(true);
    expect(markup()).toContain(i18n.t('voiceSettings.savedToast'));
  });

  it('keeps a stored foreign model visible but disabled and allows returning to the chat selection', async () => {
    saved.execution_model = 'other-engine-model';
    await mount();
    expect(brain().findAllByType('option').at(-1)?.props.disabled).toBe(true);
    choose('claude-other');
    expect(save().props.disabled).toBe(true);
    choose('');
    await submit();
    expect(writes).toEqual([{ execution_model: null }]);
  });

  it('does not install defaults or write anything when the initial configuration read fails', async () => {
    vi.mocked(api.getCueMeshLiveConfig).mockRejectedValueOnce(new Error('private diagnostic'));
    await mount();
    expect(markup()).not.toContain('private diagnostic');
    expect(view.root.findAllByType('input')).toHaveLength(0);
    await act(async () => { view.root.findByType('button').props.onClick(); });
    expect(speech().props.value).toBe('custom-voice-model');
    expect(writes).toEqual([]);
  });

  it('does not load or save settings from a different workbench connection', async () => {
    vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue('http://127.0.0.1:48501');
    await mount();
    expect(api.getCueMeshLiveConfig).not.toHaveBeenCalled();
    expect(markup()).toContain(i18n.t('liveCall.disconnect.runtimeChanged'));
    expect(writes).toEqual([]);
  });

  it('does not allow overlong or multiline voice IDs', async () => {
    await mount();
    for (const invalid of ['音'.repeat(43), 'audio\nsecond']) {
      enter(invalid);
      expect(save().props.disabled).toBe(true);
    }
    expect(writes).toEqual([]);
  });

  it.each(['foreign call', 'foreign retry'])('does not open another conversation’s defaults from a %s', async kind => {
    await bar(kind === 'foreign call'
      ? { modelUnavailable: 'conversation' } : { phase: 'error', retryElsewhere: true });
    expect(view.root.findAllByProps({ 'data-testid': 'live-call-model-settings' })).toHaveLength(0);
    expect(api.getCueMeshLiveConfig).not.toHaveBeenCalled();
  });

  it.each(['concurrent', 'receipt', 'readback', 'denied'])('rejects an unconfirmed %s save and preserves the edit', async failure => {
    await mount();
    enter('new-speech');
    if (failure === 'concurrent') saved.voice_model = 'other-editor';
    if (failure === 'receipt') vi.mocked(api.patchCueMeshLiveConfig).mockResolvedValueOnce(saved);
    if (failure === 'readback') vi.mocked(api.getCueMeshLiveConfig).mockResolvedValueOnce(saved).mockResolvedValueOnce(saved);
    if (failure === 'denied') vi.mocked(api.patchCueMeshLiveConfig).mockRejectedValueOnce(
      new api.CueMeshLiveError('forbidden', 'private diagnostic', 403));
    await submit();
    expect(speech().props.value).toBe('new-speech');
    expect(view.root.findByProps({ role: 'alert' })).toBeTruthy();
    expect(markup()).not.toContain('private diagnostic');
    expect(markup()).not.toContain(i18n.t('voiceSettings.savedToast'));
    expect(api.patchCueMeshLiveConfig).toHaveBeenCalledTimes(failure === 'concurrent' ? 0 : 1);
  });

  it.each(['thread', 'connection'])('drops a pending save before writing after the %s changes', async change => {
    await mount();
    enter('new-speech');
    let resolve!: (data: api.CueMeshLiveConfig) => void;
    vi.mocked(api.getCueMeshLiveConfig).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    act(() => { save().props.onClick(); });
    await act(async () => {
      if (change === 'thread') chat.setState({ activeThreadId: 'two' });
      else vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(cuemeshClient.getConnectionRevision() + 1);
      resolve(saved);
    });
    expect(writes).toHaveLength(0);
    expect(markup()).not.toContain(i18n.t('voiceSettings.savedToast'));
  });

  it('serializes quick saves and does not overwrite a concurrently changed unrelated setting', async () => {
    await mount();
    enter('new-speech');
    saved.execution_effort = 'high';
    await act(async () => { save().props.onClick(); save().props.onClick(); });
    expect(writes).toEqual([{ voice_model: 'new-speech' }]);
    expect(saved.execution_effort).toBe('high');
  });

  it.each(['live', 'thinking', 'error', 'ended'] as const)('lets users confirm defaults in %s without redial or a live PATCH', async phase => {
    const actions = await bar({ phase });
    expect(api.getCueMeshLiveConfig).not.toHaveBeenCalled();
    await act(async () => { control('live-call-model-settings').props.onClick(); });
    expect(markup()).toContain('下次通话');
    if (phase === 'live' || phase === 'thinking') {
      act(() => { control('voice-use-active-model').props.onClick(); });
      expect(brain().props.value).toBe('gpt-next');
    }
    enter('audio-next');
    if (phase === 'error' || phase === 'ended') expect(control('live-call-retry').props.disabled).toBe(true);
    await submit();
    expect(saved.voice_model).toBe('audio-next');
    expect(actions.onRetry).not.toHaveBeenCalled();
    expect(actions.onHangUp).not.toHaveBeenCalled();
    expect(actions.onSelectModel).not.toHaveBeenCalled();
    if (phase === 'error' || phase === 'ended') expect(control('live-call-retry').props.disabled).toBe(false);
    else expect(markup()).toContain('active-audio');
  });
});
