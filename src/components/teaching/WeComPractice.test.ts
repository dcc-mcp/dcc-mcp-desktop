import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Dispatch, Snapshot, Step } from '../../vendor/guidekit/runtime.js';
import course from '../../../config/wecom-practice.json';
import { createPracticeSession } from './practiceSession';
import WeComPractice from './WeComPractice';
import zhCatalog from '../../locales/zh-CN.json';
import enCatalog from '../../locales/en-US.json';
import jaCatalog from '../../locales/ja-JP.json';

const locales = {
  'zh-CN': zhCatalog.desktopGuide.practice,
  'en-US': enCatalog.desktopGuide.practice,
  'ja-JP': jaCatalog.desktopGuide.practice,
};

vi.mock('./practiceSession', () => ({ createPracticeSession: vi.fn() }));

const make = vi.mocked(createPracticeSession);
const close = vi.fn();
const zh = locales['zh-CN'];
let language: ReturnType<typeof createInstance>;
let view: ReturnType<typeof create>;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  language = createInstance();
  const resources = Object.fromEntries(Object.entries(locales).map(([code, practice]) =>
    [code, { translation: { desktopGuide: { practice } } }]));
  await language.init({ lng: 'zh-CN', fallbackLng: false, resources, interpolation: { escapeValue: false } });
});

afterEach(() => {
  act(() => { view?.unmount(); });
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function snapshot(id: string, status: Snapshot['status'] = 'active', seq = 1): Snapshot {
  const checkpoint = course.steps.findIndex((item) => item.id === id);
  const step = course.steps[checkpoint] as Step;
  const surface = status === 'waiting' || status === 'returning' ? step.target! : step.surface;
  const facts = course.steps.slice(0, checkpoint).filter((item) => item.kind === 'fact').map((item) => item.id);
  return {
    step, status, total: course.steps.length, facts,
    binding: {
      v: 1, session_id: 'test', guide_id: course.id, step_id: id, checkpoint, surface,
      seq, correlation_id: 1, expires_at: null,
    },
  };
}

// Supply snapshots for presentation tests. The runtime owns transition and evidence checks.
function session(...states: Snapshot[]) {
  const dispatch = vi.fn<Dispatch>();
  for (const state of states) dispatch.mockResolvedValueOnce(state);
  const instance = { dispatch, failOnce: vi.fn(), close: vi.fn() };
  make.mockResolvedValueOnce(instance);
  return instance;
}

async function mount() {
  await act(async () => {
    view = create(createElement(I18nextProvider, { i18n: language },
      createElement(WeComPractice, { onClose: close })));
  });
}

const text = () => JSON.stringify(view.toJSON());
const buttons = () => view.root.findAllByType('button');
function button(label: string) {
  const node = buttons().find((item) => item.children.includes(label));
  expect(node, label).toBeDefined();
  return node!;
}
async function click(label: string) {
  const node = button(label);
  expect(node.props.disabled).not.toBe(true);
  await act(async () => { node.props.onClick({ detail: 1 }); });
}

it.each(Object.keys(locales) as (keyof typeof locales)[])('renders the complete simulated handoff in %s', async (locale) => {
  const copy = locales[locale];
  const steps = [
    snapshot('open'), snapshot('open', 'waiting'), snapshot('workspace'), snapshot('assistant'),
    snapshot('manual'), snapshot('configured'), snapshot('return'), snapshot('return', 'returning'),
    snapshot('subscribed'), snapshot('subscribed', 'completed'), snapshot('open'),
  ];
  const { dispatch, failOnce } = session(...steps);
  await language.changeLanguage(locale);
  await mount();
  const actions = [
    [copy.actions.open, 'use'], [copy.enter, 'enter'], [copy.actions.workspace, 'use'],
    [copy.actions.assistant, 'use'], [copy.ack, 'ack'], [copy.actions.configured, 'use'],
    [copy.actions.return, 'use'], [copy.back, 'enter'], [copy.actions.subscribed, 'use'],
    [copy.replay, 'replay'],
  ];
  for (const [i, [label, action]] of actions.entries()) {
    const { binding, status, step } = steps[i];
    expect(text()).toContain(copy.badge);
    expect(text()).toContain(copy.notice);
    expect(view.root.findByProps({ 'aria-current': 'location' }).children).toContain(
      binding.surface === 'client' ? copy.client : copy.workbench);
    const phase = status === 'active' ? step.id : status;
    expect(view.root.findByType('h3').children).toContain(copy.result[phase as keyof typeof copy.result]);
    if (step.kind === 'fact') {
      expect(button(label).props['aria-current']).toBe('step');
      expect(view.root.findAllByType('li').map((row) => row.props['data-selected']).filter(Boolean))
        .toEqual(steps[i].facts);
    }
    if (status === 'active') expect(text()).toContain(copy.lesson[step.id as keyof typeof copy.lesson]);
    expect(text()).not.toContain('desktopGuide.practice.');
    expect(view.root.findByType('progress').props.value).toBe(status === 'completed' ? steps[i].total : binding.checkpoint);
    if (step.kind === 'private') {
      expect(buttons().map((item) => item.children.join('')).sort()).toEqual([copy.ack, copy.cancel].sort());
      expect(view.root.findAllByType('ul')).toHaveLength(0);
      expect(view.root.findAll((item) => ['input', 'textarea', 'select', 'iframe', 'dialog'].includes(item.type)
        || item.props.contentEditable || item.props.onKeyDown || item.props.onPaste)).toHaveLength(0);
      expect(text()).not.toContain('gk-layer');
      expect(text()).toContain(copy.lesson.manual);
    }
    if (status === 'completed') expect(text()).toContain(copy.completed);
    expect(dispatch).toHaveBeenCalledTimes(i + 1);
    await click(label);
    expect(dispatch.mock.calls[i + 1][0]).toEqual({ binding, action });
  }
  expect(view.root.findByType('progress').props.value).toBe(0);
  expect(failOnce).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it('retains the same session and step across locale changes, pause, resume and cancellation', async () => {
  const { dispatch } = session(snapshot('workspace'), snapshot('workspace', 'paused'),
    snapshot('workspace'), snapshot('workspace', 'cancelled'));
  await mount();
  await click(zh.pause);
  await act(async () => { await language.changeLanguage('ja-JP'); });
  const ja = locales['ja-JP'];
  expect(text()).toContain(ja.paused);
  expect(make).toHaveBeenCalledOnce();
  expect(dispatch).toHaveBeenCalledTimes(2);
  await click(ja.resume);
  expect(text()).toContain(ja.lesson.workspace);
  expect(text()).toContain(ja.restored);
  await click(ja.cancel);
  expect(text()).toContain(ja.cancelled);
  await click(ja.close);
  expect(close).toHaveBeenCalledOnce();
  expect(dispatch.mock.calls.map(([intent]) => intent?.action)).toEqual([undefined, 'pause', 'resume', 'cancel']);
});

it('forces one failure, then waits for an explicit new verification after retry', async () => {
  const { dispatch, failOnce } = session(snapshot('subscribed'), snapshot('subscribed', 'failed'),
    snapshot('subscribed'), snapshot('subscribed', 'completed'));
  await mount();
  const fail = button(zh.simulateFailure).props.onClick;
  await act(async () => { fail({ detail: 1 }); fail({ detail: 1 }); });
  expect(text()).toContain(zh.failed);
  expect(failOnce).toHaveBeenCalledOnce();
  expect(dispatch).toHaveBeenCalledTimes(2);
  await click(zh.retry);
  expect(text()).toContain(zh.lesson.subscribed);
  expect(text()).toContain(zh.retryReady);
  const verify = button(zh.actions.subscribed).props.onClick;
  await act(async () => { fail({ detail: 1 }); });
  expect(dispatch).toHaveBeenCalledTimes(3);
  expect(failOnce).toHaveBeenCalledOnce();
  await act(async () => { verify({ detail: 2 }); verify({ detail: 3 }); });
  expect(dispatch).toHaveBeenCalledTimes(4);
  expect(text()).toContain(zh.completed);
});

it('accepts a fast click on each new control but never auto-confirms the private step', async () => {
  const { dispatch } = session(snapshot('open'), snapshot('open', 'waiting', 2), snapshot('workspace', 'active', 3),
    snapshot('assistant', 'active', 4), snapshot('manual', 'active', 5), snapshot('configured', 'active', 6));
  await mount();
  const labels = [zh.actions.open, zh.enter, zh.actions.workspace, zh.actions.assistant];
  for (const [index, label] of labels.entries()) {
    const press = button(label).props.onClick;
    await act(async () => { press({ detail: index + 1 }); press({ detail: index + 2 }); });
    expect(dispatch).toHaveBeenCalledTimes(index + 2);
  }
  await act(async () => { button(zh.ack).props.onClick({ detail: 2 }); });
  expect(text()).toContain(zh.ackSeparately);
  expect(dispatch).toHaveBeenCalledTimes(5);
  await click(zh.ack);
  expect(text()).toContain(zh.result.configured);
  expect(dispatch).toHaveBeenCalledTimes(6);
});

it('shows in-flight feedback and warns when the runtime returns an unchanged snapshot', async () => {
  const initial = snapshot('workspace');
  const { dispatch } = session(initial);
  let finish!: (value: Snapshot) => void;
  dispatch.mockReturnValueOnce(new Promise<Snapshot>((resolve) => { finish = resolve; }));
  await mount();
  await click(zh.actions.workspace);
  expect(text()).toContain(zh.working);
  expect(button(zh.actions.workspace).props.disabled).toBe(true);
  await act(async () => { finish(initial); });
  expect(text()).toContain(zh.actionError);
  expect(text()).not.toContain(zh.result.assistant);
  expect(button(zh.actions.workspace).props.disabled).toBe(false);
});

it('refreshes an expired request without automatically repeating the original action', async () => {
  const { dispatch } = session(snapshot('open', 'waiting'));
  dispatch.mockRejectedValueOnce(new Error('internal details')).mockResolvedValueOnce(snapshot('open', 'expired'))
    .mockResolvedValueOnce(snapshot('open'));
  await mount();
  await click(zh.enter);
  expect(text()).toContain(zh.expired);
  expect(text()).not.toContain('internal details');
  expect(dispatch.mock.calls[2]).toEqual([]);
  await click(zh.retry);
  expect(text()).toContain(zh.lesson.open);
  expect(dispatch).toHaveBeenCalledTimes(4);
});

it('cancels the current verification binding and ignores a late rejection', async () => {
  const { dispatch } = session(snapshot('subscribed'));
  const checking = snapshot('subscribed', 'verifying', 2);
  let reject!: (error: Error) => void;
  dispatch.mockReturnValueOnce(new Promise<Snapshot>((_, fail) => { reject = fail; }))
    .mockResolvedValueOnce(checking).mockResolvedValueOnce(snapshot('subscribed', 'cancelled', 3));
  await mount();
  await click(zh.actions.subscribed);
  expect(text()).toContain(zh.verifying);
  expect(button(zh.simulateFailure).props.disabled).toBe(true);
  await click(zh.cancel);
  expect(dispatch.mock.calls[3][0]).toEqual({ action: 'cancel', binding: checking.binding });
  expect(dispatch.mock.calls[1][1]?.(checking.binding)).toBe(false);
  await act(async () => { reject(new Error('late')); });
  expect(text()).toContain(zh.cancelled);
  expect(text()).not.toContain(zh.actionError);
  expect(dispatch).toHaveBeenCalledTimes(4);
});

it('closes late sessions and never dispatches after unmount', async () => {
  let resolve!: (session: Awaited<ReturnType<typeof createPracticeSession>>) => void;
  make.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  await mount();
  act(() => view.unmount());
  const late = session();
  await act(async () => { resolve(late); });
  expect(late.close).toHaveBeenCalledOnce();
  expect(late.dispatch).not.toHaveBeenCalled();
});

it('cancels a private step without checkpointing or starting verification', async () => {
  const { dispatch, failOnce } = session(snapshot('manual'), snapshot('manual', 'cancelled'));
  await mount();
  await click(zh.cancel);
  expect(dispatch.mock.calls.map(([intent]) => intent?.action)).toEqual([undefined, 'cancel']);
  expect(failOnce).not.toHaveBeenCalled();
  expect(text()).toContain(zh.cancelled);
});

it('revokes acceptance on unmount and ignores late verification errors', async () => {
  const { dispatch, close: release } = session(snapshot('subscribed'));
  let reject!: (error: Error) => void;
  dispatch.mockReturnValueOnce(new Promise<Snapshot>((_, fail) => { reject = fail; }));
  await mount();
  await click(zh.actions.subscribed);
  const accept = dispatch.mock.calls[1][1]!;
  act(() => view.unmount());
  expect(release).toHaveBeenCalledOnce();
  expect(accept(snapshot('subscribed', 'verifying').binding)).toBe(false);
  await act(async () => { reject(new Error('stale')); });
  expect(dispatch).toHaveBeenCalledTimes(2);
});

it('recovers from an initialization error without exposing provider details', async () => {
  make.mockRejectedValueOnce(new Error('private details'));
  const recovered = session(snapshot('open'));
  await mount();
  expect(text()).toContain(zh.loadError);
  expect(text()).not.toContain('private details');
  await click(zh.reload);
  expect(text()).toContain(zh.lesson.open);
  act(() => view.unmount());
  expect(recovered.close).toHaveBeenCalledOnce();
});
