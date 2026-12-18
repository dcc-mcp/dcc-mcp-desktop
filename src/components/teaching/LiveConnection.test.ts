import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import i18n from '../../i18n';
import GuideCoach from './GuideCoach';
import { manualStep } from './GuideMarker';
import type { Snapshot } from '../../vendor/guidekit/runtime.js';
import LiveConnection from './LiveConnection';
import course from '../../../config/wecom-live.json';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
const wire = vi.mocked(invoke);
const t = (key: string) => i18n.t('desktopGuide.live.' + key);
let view: ReturnType<typeof create>;
const button = (key: string) => view.root.findAllByType('button').find(b => b.children.includes(t(key)));
const press = async (key: string) => {
  const b = button(key);
  expect(b, key).toBeDefined();
  expect(b.props.disabled).not.toBe(true);
  await act(async () => { b.props.onClick({ detail: 1 }); });
};
const content = () => JSON.stringify(view.toJSON());
const response = (index: number, status = 'active') => ({
  target: { pid: 123, hwnd: 456, runtime: '1.31.0', guide_target: true },
  state: { step: course.steps[index], status, binding: {
    session_id: 'attempt', seq: index + 1, surface: course.steps[index].surface, step_id: course.steps[index].id,
  } },
});
const mount = (regular = true) => act(async () => { view = create(createElement(LiveConnection, { onClose: vi.fn(), onSettings: regular ? vi.fn() : undefined })); });
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  await i18n.changeLanguage('zh-CN');
  wire.mockResolvedValue(null);
});
afterEach(() => {
  act(() => view?.unmount());
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it.each(['zh-CN', 'en-US', 'ja-JP'])('requires a fresh explicit verification after returning (%s)', async (language) => {
  await i18n.changeLanguage(language);
  wire.mockResolvedValueOnce(response(0)).mockResolvedValueOnce(response(1))
    .mockResolvedValueOnce(response(5))
    .mockResolvedValueOnce([{ id: 'selected', bot_name: 'Test', connected: true }])
    .mockResolvedValueOnce({ ...response(5, 'failed'), error: 'unverified' })
    .mockResolvedValueOnce(response(5, 'completed'));
  await mount();
  expect(content()).toContain('provider=dcc-cua');
  expect(content()).not.toContain('desktopGuide.live.');
  await press('open');
  expect(content()).toContain(t('private'));
  expect(view.root.findAllByType('input')).toHaveLength(0);
  await press('return');
  expect(button('verify').props.disabled).toBe(true);
  expect(wire).toHaveBeenCalledTimes(3);
  await press('list');
  expect(view.root.findAllByType('input')).toHaveLength(0);
  await act(async () => { view.root.findByType('select').props.onChange({ currentTarget: { value: 'selected' } }); });
  for (const outcome of ['errors.unverified', 'success']) {
    await press('verify');
    expect(wire).toHaveBeenLastCalledWith('verify_live_channel', {
      binding: response(5).state.binding, installationId: 'selected',
    });
    expect(content()).toContain(t(outcome));
  }
  expect(button('verify')).toBeUndefined();
});

it('does not launch until asked or resubmit an ambiguous switch', async () => {
  wire.mockRejectedValueOnce('notRunning').mockResolvedValueOnce(response(0)).mockRejectedValueOnce('focus');
  await mount();
  expect(wire).toHaveBeenCalledTimes(1);
  await press('launch');
  expect(wire).toHaveBeenLastCalledWith('live_guide', { command: { op: 'launch' } });
  await press('open');
  expect(content()).toContain(t('errors.focus'));
  expect(wire).toHaveBeenCalledTimes(3);
  expect(button('return')).toBeUndefined();
});

it('only offers automatic navigation with a negotiated capability and explicit activation', async () => {
  const session = response(0);
  wire.mockResolvedValueOnce({ ...session, target: { ...session.target, navigation: true } })
    .mockResolvedValueOnce(response(1)).mockResolvedValueOnce(null).mockResolvedValueOnce(session);
  await mount();
  expect(content()).toContain(t('automatic'));
  expect(wire).toHaveBeenCalledTimes(1);
  await press('autoOpen');
  expect(wire).toHaveBeenLastCalledWith('live_guide', { command: {
    op: 'open', binding: session.state.binding, locale: 'zh-CN', automatic: true,
  } });
  await press('restart');
  expect(wire.mock.calls.slice(-2).map(([,args]) => (args as {command:{op:string}}).command.op))
    .toEqual(['close', 'prepare']);
  expect(button('autoOpen')).toBeUndefined();
  expect(button('open')).toBeDefined();
});

it('keeps an existing channel pending and never opens a second subscription', async () => {
  wire.mockResolvedValueOnce(response(0)).mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...response(5), target: null })
    .mockResolvedValueOnce([{ id: 'selected', bot_name: 'Test bot', connected: true }])
    .mockResolvedValueOnce([{ id: 'selected', bot_name: 'Test bot', connected: false }]);
  await mount();
  await press('existing');
  await press('list');
  await act(async () => view.root.findByType('select').props.onChange({ currentTarget: { value: 'selected' } }));
  expect(content()).toContain(t('reportedOnline'));
  await press('refresh');
  expect(button('verify').props.disabled).toBe(true);
  await act(async () => view.root.findByType('select').props.onChange({ currentTarget: { value: 'selected' } }));
  expect(content()).toContain(t('reportedOffline'));
  expect(button('verify').props.disabled).toBe(true);
  expect(content()).not.toContain(t('success'));
  expect(wire.mock.calls.some(([cmd]) => cmd === 'verify_live_channel')).toBe(false);
});

it('does not offer a credential form or report success in the isolated preview', async () => {
  wire.mockResolvedValueOnce(response(0)).mockResolvedValueOnce(response(1)).mockResolvedValueOnce(response(5));
  await mount(false);
  await press('open');
  await press('return');
  expect(content()).toContain(t('noService'));
  expect(button('verify')).toBeUndefined();
  expect(view.root.findAllByType('input')).toHaveLength(0);
});

it('never enables visual marking for navigation, credentials or acknowledgements', () => {
  const state = response(1).state as unknown as Snapshot;
  expect(manualStep({ state, mode: 'manual' })).toEqual(state.binding);
  for (const mode of ['navigating', 'dispatched', 'anchor']) {
    expect(manualStep({ state, mode })).toBeUndefined();
  }
  for (const index of [0, 3, 4, 5]) {
    expect(manualStep({ state: response(index).state as unknown as Snapshot, mode: 'window' })).toBeUndefined();
  }
});

it('localizes two opt-in hints and does not treat the window edge as a label match', async () => {
  wire.mockResolvedValueOnce({ state: response(1).state, side: 'window' })
    .mockResolvedValueOnce({ state: response(2).state, side: 'window' })
    .mockResolvedValueOnce({ closed: true });
  await act(async () => { view = create(createElement(GuideCoach, { language: 'zh-CN' })); });
  expect(content()).toContain(t('noMatch'));
  expect(content()).toContain(t('workspace'));
  await press('next');
  expect(content()).toContain(t('bot'));
  await press('hide');
  expect(wire.mock.calls.map(([cmd]) => cmd)).toEqual(Array(3).fill('guide_coach_done'));
  expect(view.root.findAllByType('input')).toHaveLength(0);
});

it('uses a native single-use binding once for an explicit direct launch', async () => {
  const prepared = response(0);
  wire.mockResolvedValueOnce({ ...prepared, direct: true, target: { ...prepared.target, navigation: true } })
    .mockResolvedValueOnce(response(1));
  await mount(false);
  expect(wire).toHaveBeenLastCalledWith('live_guide', { command: {
    op: 'open', binding: prepared.state.binding, locale: 'zh-CN', automatic: true,
  } });
  await act(async () => { await i18n.changeLanguage('en-US'); });
  expect(wire).toHaveBeenCalledTimes(2);
});

it('shows the Buddy from initial discovery through an explicit grant failure', async () => {
  let finish!: (data: unknown) => void;
  wire.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockRejectedValueOnce('grantTimeout');
  await mount(false);
  expect(content()).toContain('/branding/portraits/chick.webp');
  expect(content()).toContain(t('loading'));
  await act(async () => finish(response(0)));
  await press('open');
  expect(content()).toContain('/branding/portraits/chick.webp');
  expect(content()).toContain(t('errors.grantTimeout'));
  expect(button('return')).toBeUndefined();
});

it('retains an early scoped rejection even if the open reply arrives later', async () => {
  const off = vi.fn();
  let fail!: () => void;
  vi.stubGlobal('window', { __TAURI_INTERNALS__: { transformCallback: vi.fn() } });
  vi.mocked(listen).mockImplementationOnce(async (_, cb) => {
    fail = () => cb({ event: 'guide-surface-status', id: 1, payload: { session_id: 'attempt', code: 'navigationRefused' } });
    return off;
  });
  wire.mockResolvedValueOnce(response(0)).mockImplementationOnce(async () => {
    fail();
    return response(1);
  });
  await mount();
  await press('open');
  expect(content()).toContain(t('errors.navigationRefused'));
  expect(wire).toHaveBeenCalledTimes(2);
  act(() => view.unmount());
  expect(off).toHaveBeenCalledOnce();
});

it('resumes an existing desktop only at verification, with no external discovery', async () => {
  wire.mockResolvedValueOnce({ ...response(5), target: null });
  await act(async () => {
    view = create(createElement(LiveConnection, { onClose: vi.fn(), onSettings: vi.fn(), verifyOnly: true }));
  });
  expect(wire).toHaveBeenCalledExactlyOnceWith('live_guide', { command: { op: 'existing' } });
  expect(content()).toContain(t('verification'));
});

it.each(['zh-CN','en-US','ja-JP'])('continues read-only at Smart Bot without an initial Workbench click (%s)', async language => {
  await i18n.changeLanguage(language);
  const prepared = response(0);
  wire.mockResolvedValueOnce({ ...prepared, target: { ...prepared.target, navigation: true, navigation_hints: true, navigation_bot: false } })
    .mockResolvedValueOnce(response(1));
  await mount();
  await press('alreadyInWorkbench');
  expect(wire).toHaveBeenCalledTimes(1);
  expect(button('autoOpen')).toBeUndefined();
  expect(button('autoBot')).toBeUndefined();
  await press('locateBot');
  expect(button('return')).toBeUndefined();
  expect(content()).toContain(t('waitForBot'));
  expect(wire).toHaveBeenLastCalledWith('live_guide', { command: {
    op: 'open', binding: prepared.state.binding, locale: language, from_workbench: true,
  } });
});

it('keeps an older single-bot grant read-only when automatic presentation is unavailable', async () => {
  const prepared = response(0);
  wire.mockResolvedValueOnce({ ...prepared, target: { ...prepared.target, navigation: true, navigation_hints: true, navigation_bot: true } });
  await mount();
  await press('alreadyInWorkbench');
  expect(button('autoBot')).toBeUndefined();
  expect(button('locateBot')).toBeDefined();
  expect(content()).toContain(t('botReadOnly'));
  expect(content()).not.toContain(t('botOnlyInfo'));
  expect(wire).toHaveBeenCalledTimes(1);
});

it('never inherits approval for the full route when starting at Smart Bot', async () => {
  const prepared = response(0);
  wire.mockResolvedValueOnce({ ...prepared, target: { ...prepared.target, navigation: true, navigation_hints: true, navigation_bot: true, workbench_auto: true } })
    .mockRejectedValueOnce('navigationRefused');
  await mount();
  await press('alreadyInWorkbench');
  expect(button('guideOnly')).toBeDefined();
  await press('autoBot');
  expect(wire).toHaveBeenCalledTimes(2);
  expect(wire).toHaveBeenLastCalledWith('live_guide', { command: {
    op: 'open', binding: prepared.state.binding, locale: 'zh-CN', from_workbench: true, automatic: true,
  } });
  expect(content()).toContain(t('errors.navigationRefused'));
  expect(button('return')).toBeUndefined();
});

it('requires the resumed guide to hand over before presenting private steps or verification', async () => {
  const prepared = response(0);
  let signal!: (id: string) => void;
  vi.stubGlobal('window', { __TAURI_INTERNALS__: { transformCallback: vi.fn() } });
  vi.mocked(listen).mockImplementationOnce(async (_, cb) => {
    signal = id => cb({ event: 'guide-surface-status', id: 1, payload: { session_id: id, code: 'handoffReady' } });
    return vi.fn();
  });
  wire.mockResolvedValueOnce({ ...prepared, target: { ...prepared.target, navigation: true, navigation_hints: true, navigation_bot: true, workbench_auto: true } })
    .mockResolvedValueOnce(response(1));
  await mount();
  await press('alreadyInWorkbench');
  await press('autoBot');
  expect(button('return')).toBeUndefined();
  expect(content()).not.toContain(t('setup'));
  await act(async () => signal('old'));
  expect(button('return')).toBeUndefined();
  await act(async () => signal('attempt'));
  expect(content()).toContain(t('botHandoff'));
  expect(content()).not.toContain(t('path'));
  expect(button('return')).toBeDefined();
  expect(content()).toContain(t('setup'));
  expect(content()).not.toContain(t('success'));
});


it.each(['zh-CN', 'en-US', 'ja-JP'])('reports an unverified app area without an implicit retry (%s)', async language => {
  await i18n.changeLanguage(language);
  const prepared = response(0);
  wire.mockResolvedValueOnce({ ...prepared, target: { ...prepared.target, navigation: true, navigation_hints: true, navigation_bot: true, workbench_auto: true } })
    .mockRejectedValueOnce('autoHostHidden');
  await mount();
  await press('alreadyInWorkbench');
  await press('autoBot');
  expect(wire).toHaveBeenCalledTimes(2);
  expect(content()).toContain(t('errors.autoHostHidden'));
  expect(content()).not.toContain(t('success'));
  expect(button('return')).toBeUndefined();
  expect(button('verify')).toBeUndefined();
});
