import { act, createElement, StrictMode } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import i18n from '../../i18n';
import course from '../../../config/wecom-live.json';
import GuideCoach, { GuideCoach as NamedCoach } from './GuideCoach';
import strings from './guideCoachLocales.json';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
const wire = vi.mocked(invoke);
type Language = keyof typeof strings;
const text = (key: string, lng: Language = 'zh-CN') => i18n.t('desktopGuide.live.' + key, { lng });
const hint = (index = 1, mode = 'anchor', side = 'left', session = 'demo') => ({
  state: {
    step: course.steps[index], status: 'active',
    binding: { session_id: session, guide_id: course.id, seq: index + 1, step_id: course.steps[index].id, surface: 'workbench' },
  },
  mode, side, offset: 76,
});
let tree: ReactTestRenderer;
let events: EventTarget;
let publish: (detail: unknown) => void;
const unlisten = vi.fn();
const content = () => JSON.stringify(tree.toJSON());
const arrow = () => tree.root.findAll(node => Boolean(node.props['data-guide-arrow']))[0];
const button = (label: string) => tree.root.findAllByType('button').find(b => b.children.includes(label) || b.props['aria-label'] === label);
const press = async (label: string) => {
  const control = button(label);
  expect(control).toBeDefined();
  expect(control!.props.disabled).not.toBe(true);
  await act(async () => { control!.props.onClick({ detail: 1 }); });
};
const mount = async (language: Language = 'zh-CN') => {
  await act(async () => { tree = create(createElement(StrictMode, null, createElement(GuideCoach, { language }))); });
};
const push = async (detail: unknown) => {
  await act(async () => { publish(detail); });
};

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  events = new EventTarget();
  vi.stubGlobal('window', Object.assign(events, {
    __TAURI_INTERNALS__: {}, document: new EventTarget(), innerWidth: 288, innerHeight: 152, devicePixelRatio: 2,
  }));
  vi.mocked(listen).mockImplementation(async (_event, handler) => {
    publish = (payload) => handler({ event: 'guide-coach-state', id: 1, payload: payload as never });
    return unlisten;
  });
  await i18n.changeLanguage('zh-CN');
});
afterEach(() => {
  act(() => tree?.unmount());
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it.each(['zh-CN', 'en-US', 'ja-JP'] as const)('keeps the binding and localizes Xiao C in %s', async language => {
  expect(GuideCoach).toBe(NamedCoach);
  const first = hint();
  wire.mockResolvedValueOnce(first).mockResolvedValueOnce(hint(2, 'manual', 'window')).mockResolvedValueOnce({ closed: true });
  await mount(language);
  expect(wire).toHaveBeenCalledExactlyOnceWith('guide_coach_done', { binding: null, refresh: false });
  expect(content()).toContain(strings[language].name);
  expect(tree.root.findByType('h1').children).toEqual([strings[language].workspace]);
  expect(content()).toContain(text('workspace', language));
  expect(content()).toContain('chick-speaking.webp');
  expect(content()).toContain(strings[language].left);
  expect(tree.root.findAllByType('input')).toHaveLength(0);
  await press(text('next', language));
  expect(wire).toHaveBeenLastCalledWith('guide_coach_done', { binding: first.state.binding, refresh: true });
  expect(content()).toContain(text('bot', language));
  expect(tree.root.findByType('h1').children).toEqual([strings[language].bot]);
  expect(content()).toContain(strings[language].manual);
  await press(text('hide', language));
  expect(wire).toHaveBeenLastCalledWith('guide_coach_done', { binding: hint(2).state.binding, refresh: true });
  expect(tree.toJSON()).toBeNull();
});

it('uses native logical offsets on both edges, including the legacy viewport, without rescaling twice', async () => {
  wire.mockResolvedValueOnce({ ...hint(), offset: 14 });
  await mount();
  expect(arrow().props.style).toEqual({ top: 14, left: 0 });
  expect(arrow().props['data-guide-arrow']).toBe('left');
  expect(tree.root.findByType('main').props.style.paddingLeft).toBe(12);
  await push({ ...hint(1, 'anchor', 'right'), offset: 41.5 });
  expect(arrow().props.style).toEqual({ top: 41.5, right: 0 });
  expect(arrow().props['data-guide-arrow']).toBe('right');
  expect(tree.root.findByType('main').props.style).toEqual({ paddingLeft: 0, paddingRight: 12 });
  await push({ ...hint(), offset: 138 });
  expect(arrow().props.style.top).toBe(138);
  Object.assign(events, { innerWidth: 336, innerHeight: 258 });
  await act(async () => { events.dispatchEvent(new Event('resize')); });
  expect(arrow()).toBeUndefined();
  await push({ ...hint(), offset: 244 });
  expect(arrow().props.style).toEqual({ top: 244, left: 0 });
  expect(wire).toHaveBeenCalledOnce();
});

it('withdraws an invalid or lost pointer and keeps manual recovery available', async () => {
  wire.mockResolvedValueOnce(hint());
  await mount();
  for (const detail of [
    hint(1, 'anchor', 'window'), hint(1, 'window'), hint(1, 'manual'),
    ...[undefined, null, NaN, Infinity, '76', -2, 0, 13, 139, 152].map(offset => ({ ...hint(), offset })),
  ]) {
    await push(detail);
    expect(arrow()).toBeUndefined();
    expect(button(text('locate'))).toBeDefined();
    expect(button(text('next'))).toBeDefined();
  }
  expect(content()).toContain(strings['zh-CN'].missing);
  expect(wire).toHaveBeenCalledOnce();
});

it('does not resurrect the old arrow after the window is hidden or a refresh is pending', async () => {
  let resolve!: (value: unknown) => void;
  wire.mockResolvedValueOnce(hint()).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await mount();
  const visibility = async (hidden: boolean) => {
    Object.assign(window.document, { hidden });
    await act(async () => { window.document.dispatchEvent(new Event('visibilitychange')); });
  };
  await visibility(true);
  expect(arrow()).toBeUndefined();
  await push(hint());
  await visibility(false);
  expect(arrow()).toBeUndefined();
  await push(hint());
  expect(arrow()).toBeDefined();
  await press(text('locate'));
  expect(arrow()).toBeUndefined();
  expect(button(text('next'))).toBeUndefined();
  await act(async () => { resolve(hint(1, 'window', 'window')); });
  expect(content()).toContain(strings['zh-CN'].missing);
  expect(arrow()).toBeUndefined();
});

it('clears a stale arrow without automatically probing or advancing', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  wire.mockResolvedValueOnce(hint()).mockResolvedValueOnce(hint(1, 'anchor', 'right'));
  await mount();
  await act(async () => { vi.advanceTimersByTime(2400); });
  expect(arrow()).toBeUndefined();
  expect(content()).toContain(strings['zh-CN'].stale);
  expect(content()).not.toContain(strings['zh-CN'].left);
  expect(wire).toHaveBeenCalledTimes(1);
  await press(text('locate'));
  expect(wire).toHaveBeenLastCalledWith('guide_coach_done', { binding: null, refresh: true });
  expect(content()).toContain(strings['zh-CN'].right);
  await act(async () => { events.dispatchEvent(new Event('blur')); });
  expect(arrow()).toBeUndefined();
  expect(content()).not.toContain(strings['zh-CN'].right);
  expect(wire).toHaveBeenCalledTimes(2);
});

it('requires manual confirmation after dispatch and ignores unrelated or stale host updates', async () => {
  wire.mockResolvedValueOnce(hint(1, 'navigating')).mockResolvedValueOnce({ closed: true });
  await mount();
  expect(arrow().props.style).toEqual({ top: 76, left: 0 });
  expect(tree.root.findAllByType('button')).toHaveLength(1);
  expect(button(strings['zh-CN'].exit)).toBeDefined();
  expect(button(text('next'))).toBeUndefined();
  expect(button(text('locate'))).toBeUndefined();
  await push(hint(2, 'manual', 'window', 'other'));
  expect(content()).toContain(strings['zh-CN'].navigating);
  await push({ ...hint(2, 'navigating', 'right'), offset: 103 });
  expect(arrow().props.style).toEqual({ top: 103, right: 0 });
  expect(button(text('hide'))).toBeUndefined();
  expect(tree.root.findByType('h1').children).toEqual([strings['zh-CN'].bot]);
  await push(hint(2, 'dispatched'));
  await push(hint(1));
  await push(hint(2, 'anchor'));
  await push(hint(2, 'navigating'));
  expect(arrow()).toBeUndefined();
  expect(button(text('locate'))).toBeUndefined();
  expect(content()).toContain(strings['zh-CN'].dispatched);
  expect(content()).toContain(text('bot'));
  expect(content()).not.toContain(strings['zh-CN'].left);
  expect(wire).toHaveBeenCalledTimes(1);
  await press(text('hide'));
  expect(wire).toHaveBeenLastCalledWith('guide_coach_done', { binding: hint(2).state.binding, refresh: true });
});

it('allows exit during a pending request and cannot resurrect a closed coach', async () => {
  let resolve!: (value: unknown) => void;
  wire.mockReturnValueOnce(new Promise(done => { resolve = done; })).mockResolvedValueOnce({ closed: true });
  await mount();
  await press(strings['zh-CN'].exit);
  expect(wire).toHaveBeenLastCalledWith('guide_coach_done', { binding: null, refresh: false, exit: true });
  await act(async () => { resolve(hint()); });
  expect(tree.toJSON()).toBeNull();
});

it('allows only read-only retry after failure and discards double clicks', async () => {
  wire.mockRejectedValueOnce('no private details').mockResolvedValueOnce(hint(1, 'window', 'window'))
    .mockRejectedValueOnce('changed');
  await mount();
  expect(content()).not.toContain('no private details');
  expect(button(text('next'))).toBeUndefined();
  await press(text('locate'));
  expect(wire).toHaveBeenLastCalledWith('guide_coach_done', { binding: null, refresh: true });
  expect(content()).toContain(text('noMatch'));
  const next = button(text('next'))!.props.onClick;
  await act(async () => { next({ detail: 1 }); next({ detail: 1 }); });
  expect(wire).toHaveBeenCalledTimes(3);
  expect(button(text('next'))).toBeUndefined();
  expect(button(text('locate'))).toBeUndefined();
  expect(content()).toContain(strings['zh-CN'].stop);
});

it('subscribes before the first request and retains the newer automatic result', async () => {
  let resolve!: (reply: unknown) => void;
  wire.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await mount();
  expect(listen).toHaveBeenCalledExactlyOnceWith('guide-coach-state', expect.any(Function), { target: 'guide-coach' });
  expect(vi.mocked(listen).mock.invocationCallOrder[0]).toBeLessThan(wire.mock.invocationCallOrder[0]);
  await push(hint(2, 'dispatched', 'window'));
  await push(hint(1, 'navigating'));
  await push(hint(2, 'anchor'));
  await act(async () => { resolve(hint(1, 'navigating', 'window')); });
  expect(content()).toContain(strings['zh-CN'].dispatched);
  expect(content()).toContain(text('bot'));
  expect(button(text('locate'))).toBeUndefined();
  expect(wire).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
  expect(unlisten).toHaveBeenCalledOnce();
  await push(hint(1));
  expect(tree.toJSON()).toBeNull();
});

it('preserves the action target when an old handler fires after a host update', async () => {
  wire.mockResolvedValueOnce(hint(1, 'window', 'window'));
  await mount();
  const old = button(text('next'))!.props.onClick;
  await push(hint(2, 'manual', 'window'));
  await act(async () => { old({ detail: 1 }); });
  expect(wire).toHaveBeenCalledTimes(1);
  expect(content()).toContain(text('bot'));
});

it('does not initiate navigation when the progress subscription failed', async () => {
  vi.mocked(listen).mockRejectedValueOnce(new Error('not allowed'));
  wire.mockResolvedValueOnce({ closed: true });
  await mount();
  expect(wire).not.toHaveBeenCalled();
  expect(content()).toContain(strings['zh-CN'].stop);
  await press(strings['zh-CN'].exit);
  expect(wire).toHaveBeenCalledExactlyOnceWith('guide_coach_done', { binding: null, refresh: false, exit: true });
});

it('keeps the second advisory target pointed and reserves delivery for receipts', async () => {
  wire.mockResolvedValueOnce(hint(1, 'navigating', 'window'));
  await mount('zh-CN');
  await push(hint(2, 'anchor', 'right'));
  expect(arrow().props['data-guide-arrow']).toBe('right');
  expect(content()).not.toContain(strings['zh-CN'].dispatched);
  expect(button(text('hide'))).toBeDefined();
  await push(hint(2, 'uncertain', 'window'));
  expect(content()).toContain(strings['zh-CN'].uncertain);
  expect(button(text('locate'))).toBeUndefined();
});
