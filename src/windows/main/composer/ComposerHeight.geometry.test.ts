import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkspaceLayoutOverrides } from '../../../config/workspaceModes';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { ComposerHeight } from './ComposerHeight';

vi.mock('../../../stores/useWorkbenchStore', async () => ({
  useWorkbenchStore: (await import('zustand')).create(() => ({})),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let view: ReturnType<typeof create>;
let host: EventTarget & { innerHeight: number };
const observers = new Map<object, () => void>();
const save = vi.fn((patch: WorkspaceLayoutOverrides) => {
  useWorkbenchStore.setState(state => ({ layoutOverrides: { ...state.layoutOverrides, ...patch } }));
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = Object.assign(new EventTarget(), { innerHeight: 800 });
  vi.stubGlobal('window', host);
  vi.stubGlobal('ResizeObserver', class {
    constructor(private measure: () => void) {}
    observe(target: object) { observers.set(target, this.measure); }
    disconnect() {
      for (const [target, measure] of observers) {
        if (measure === this.measure) observers.delete(target);
      }
    }
  });
  useWorkbenchStore.setState({ layoutOverrides: {}, updateLayoutOverride: save });
});

afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  observers.clear();
  save.mockClear();
  vi.unstubAllGlobals();
});

function textarea(parent: { clientHeight: number } | null, contentHeight: number) {
  const geometry = { contentHeight, scrollTop: 43, height: '76px' };
  const measure = vi.fn(() => geometry.contentHeight);
  const input = {
    clientWidth: 520,
    closest: (selector: string) => selector === '.dcc-chat-pane' ? parent : null,
    style: {
      overflowY: '',
      get height() { return geometry.height; },
      set height(value: string) {
        geometry.height = value;
        // Autosizing can move the scroll position even before the final height is applied.
        if (value === 'auto') geometry.scrollTop = 0;
      },
    },
    get scrollTop() { return geometry.scrollTop; },
    set scrollTop(value: number) { geometry.scrollTop = value; },
    get scrollHeight() {
      return geometry.height === 'auto' ? measure() : Math.max(parseFloat(geometry.height), geometry.contentHeight);
    },
  };
  return { input, field: { current: input as unknown as HTMLTextAreaElement }, geometry, measure };
}

function render(field: { current: HTMLTextAreaElement | null }, text = 'draft', adjustable = true, compact = false) {
  act(() => {
    const element = createElement(ComposerHeight, { field, text, adjustable, compact });
    if (view) view.update(element);
    else view = create(element);
  });
}

const separator = () => view.root.findByProps({ role: 'separator' }).props;
const resize = (target: object) => act(() => observers.get(target)!());

it('remeasures wrapping and text edits without moving the caret viewport or looping on its own height writes', () => {
  const pane = { clientHeight: 800 };
  const { input, field, geometry, measure } = textarea(pane, 340);
  render(field);
  expect(input.style).toMatchObject({ height: '180px', overflowY: 'auto' });
  expect(input.scrollTop).toBe(43);
  expect(separator()).toMatchObject({ 'aria-label': 'panelSize.composer', 'aria-valuemax': 400, 'aria-valuenow': 180 });

  resize(input);
  pane.clientHeight = 248;
  resize(pane);
  expect(measure).toHaveBeenCalledOnce();
  expect(input.style.height).toBe('92px');
  expect(separator()['aria-valuemax']).toBe(92);

  input.scrollTop = 71;
  input.clientWidth = 360;
  geometry.contentHeight = 452;
  resize(input);
  expect(measure).toHaveBeenCalledTimes(2);
  expect(input.scrollTop).toBe(71);
  expect(input.style.height).toBe('92px');

  geometry.contentHeight = 52;
  render(field, 'shorter');
  expect(measure).toHaveBeenCalledTimes(3);
  expect(input.style).toMatchObject({ height: '52px', overflowY: 'hidden' });
  expect(input.scrollTop).toBe(71);
  geometry.contentHeight = 0;
  render(field, '');
  expect(input.style).toMatchObject({ height: '26px', overflowY: 'hidden' });
  expect(save).not.toHaveBeenCalled();
});

it('clamps a manual height to leave room for sending, then restores it without persisting the clamp', () => {
  useWorkbenchStore.setState({ layoutOverrides: { composerHeightPx: 310 } });
  const pane = { clientHeight: 1000 };
  const { field, input } = textarea(pane, 108);
  render(field);
  expect(input.style).toMatchObject({ height: '310px', overflowY: 'hidden' });
  expect(separator()['aria-valuemax']).toBe(480);
  pane.clientHeight = 182;
  resize(pane);
  expect(input.style).toMatchObject({ height: '26px', overflowY: 'auto' });
  expect(view.toJSON()).toBeNull();
  pane.clientHeight = 1000;
  resize(pane);
  expect(input.style.height).toBe('310px');
  expect(separator()['aria-valuenow']).toBe(310);
  expect(save).not.toHaveBeenCalled();
});

it('resizes a scrolled draft by keyboard and returns to its current natural height on reset', () => {
  const { field, input, geometry, measure } = textarea({ clientHeight: 820 }, 315);
  const key = (key: string, shiftKey = false) => act(() => separator().onKeyDown({
    key, shiftKey, preventDefault: vi.fn(), stopPropagation: vi.fn(),
  }));
  render(field);
  key('ArrowUp', true);
  expect(input.style.height).toBe('212px');
  expect(separator()['aria-valuenow']).toBe(212);
  expect(input.scrollTop).toBe(43);
  expect(measure).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledExactlyOnceWith({ composerHeightPx: 212 });

  geometry.contentHeight = 74;
  render(field, 'edited draft');
  expect(input.style).toMatchObject({ height: '212px', overflowY: 'hidden' });
  key('Enter');
  expect(input.style.height).toBe('74px');
  expect(save.mock.calls).toStrictEqual([[{ composerHeightPx: 212 }], [{ composerHeightPx: undefined }]]);
});

it('keeps compact and fixed editors automatic even with a larger saved editor size', () => {
  useWorkbenchStore.setState({ layoutOverrides: { composerHeightPx: 330 } });
  const pane = { clientHeight: 900 };
  const { field, input } = textarea(pane, 420);
  render(field, 'long', false, true);
  expect(view.toJSON()).toBeNull();
  expect(input.style).toMatchObject({ height: '96px', overflowY: 'auto' });
  render(field, 'long', false, false);
  expect(view.toJSON()).toBeNull();
  expect(input.style.height).toBe('180px');
  pane.clientHeight = 220;
  resize(pane);
  expect(input.style.height).toBe('64px');
  expect(save).not.toHaveBeenCalled();
});

it('uses window resize without an observer or pane, ignores a zero viewport, and removes the listener', () => {
  vi.stubGlobal('ResizeObserver', undefined);
  const { input, field, measure } = textarea(null, 300);
  const resizeWindow = (height: number) => act(() => {
    host.innerHeight = height;
    host.dispatchEvent(new Event('resize'));
  });
  render(field);
  resizeWindow(246);
  expect(input.style.height).toBe('90px');
  resizeWindow(0);
  expect(input.style.height).toBe('90px');
  resizeWindow(840);
  expect(input.style.height).toBe('180px');
  expect(measure).toHaveBeenCalledOnce();
  act(() => view.unmount());
  input.clientWidth = 250;
  resizeWindow(300);
  expect(measure).toHaveBeenCalledOnce();
});

it('does not measure a detached field and stops observing the old pane when the field changes', () => {
  const first = textarea({ clientHeight: 400 }, 67);
  const second = textarea(null, 98);
  render({ current: null }, '', false);
  expect(observers.size).toBe(0);
  render(first.field);
  expect(observers.size).toBe(2);
  render(second.field);
  expect([...observers.keys()]).toEqual([second.input]);
  expect(second.input.style.height).toBe('98px');
  first.input.clientWidth = 270;
  act(() => { host.dispatchEvent(new Event('resize')); });
  expect(first.measure).toHaveBeenCalledOnce();
  act(() => view.unmount());
  expect(observers.size).toBe(0);
});
