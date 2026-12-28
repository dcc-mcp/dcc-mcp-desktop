import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkspaceLayoutOverrides } from '../../config/workspaceModes';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { StackedPreview } from './StackedPreview';

vi.mock('../../stores/useWorkbenchStore', async () => ({
  useWorkbenchStore: (await import('zustand')).create(() => ({})),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let view: ReturnType<typeof create>;
const save = vi.fn((patch: WorkspaceLayoutOverrides) => {
  useWorkbenchStore.setState(state => ({ layoutOverrides: { ...state.layoutOverrides, ...patch } }));
});
const enterOverlay = vi.fn();
const exitOverlay = vi.fn();
const handle = () => view.root.findByProps({ role: 'separator' }).props;
const height = () => view.root.findByType('div').props.style?.height;

function render(available: number) {
  const element = createElement(StackedPreview, { available, children: createElement('article', {}, 'Preview') });
  act(() => {
    if (view) view.update(element);
    else view = create(element);
  });
}

function key(key: string, modifiers = {}) {
  const event = { key, ...modifiers, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  act(() => handle().onKeyDown(event));
  return event;
}

function pointerSurface() {
  const host = new EventTarget();
  const node = {
    ownerDocument: { defaultView: host },
    focus: vi.fn(), setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn(),
    // The bottom edge remains anchored while the logical preview grows at 125% display scale.
    parentElement: {
      get clientHeight() { return height(); },
      getBoundingClientRect: () => ({ top: 1000 - height() * 1.25, height: height() * 1.25, bottom: 1000 }),
    },
  };
  const point = (clientY: number, pointerId = 7, clientX = 20) => ({
    currentTarget: node, pointerId, clientX, clientY, button: 0, preventDefault: vi.fn(), stopPropagation: vi.fn(),
  });
  return { host, node, point };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useWorkbenchStore.setState({
    layoutOverrides: { composerHeightPx: 104, stackedSidebarHeightPx: 187 },
    updateLayoutOverride: save, pushOverlayOcclusion: enterOverlay, popOverlayOcclusion: exitOverlay,
  });
});

afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('keeps preview content mounted through unknown, cramped and tall rows without saving a clamp', () => {
  useWorkbenchStore.setState({ layoutOverrides: { stackedPreviewHeightPx: 530 } });
  render(0);
  const content = view.root.findByType('article');
  expect(height()).toBeUndefined();
  expect(view.root.findAllByProps({ role: 'separator' })).toHaveLength(0);
  render(222);
  expect(height()).toBe(58);
  expect(view.root.findAllByProps({ role: 'separator' })).toHaveLength(0);
  render(480);
  expect(height()).toBe(212);
  expect(handle()['aria-valuemax']).toBe(212);
  render(970);
  expect(height()).toBe(530);
  expect(view.root.findByType('article')).toBe(content);
  expect(save).not.toHaveBeenCalled();
});

it('applies vertical keyboard travel, refuses unrelated shortcuts and resets to a responsive height', () => {
  render(800);
  expect(handle()).toMatchObject({
    tabIndex: 0, 'aria-label': 'panelSize.previewHeight', 'aria-orientation': 'horizontal',
    'aria-valuemin': 96, 'aria-valuemax': 520, 'aria-valuenow': 320, 'aria-valuetext': '320 px',
  });
  expect(key('ArrowLeft').preventDefault).not.toHaveBeenCalled();
  expect(key('ArrowUp', { ctrlKey: true }).preventDefault).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(key('ArrowUp').preventDefault).toHaveBeenCalledOnce();
  expect(height()).toBe(328);
  key('ArrowDown', { shiftKey: true });
  expect(height()).toBe(296);
  key('End');
  key('ArrowUp');
  expect(height()).toBe(520);
  key('Home');
  key('ArrowDown');
  expect(height()).toBe(96);
  key('Enter');
  expect(height()).toBe(320);
  render(900);
  expect(height()).toBe(360);
  expect(save.mock.calls).toStrictEqual([328, 296, 520, 96, undefined].map(stackedPreviewHeightPx => [
    { stackedPreviewHeightPx },
  ]));
  expect(useWorkbenchStore.getState().layoutOverrides).toMatchObject({ composerHeightPx: 104, stackedSidebarHeightPx: 187 });
});

it('leaves automatic sizing intact after a secondary press or a click without vertical travel', () => {
  render(800);
  const { node, point } = pointerSurface();
  act(() => handle().onPointerDown({ ...point(606), button: 2 }));
  expect(node.setPointerCapture).not.toHaveBeenCalled();
  act(() => handle().onPointerDown(point(606)));
  act(() => handle().onPointerMove(point(Number.NaN)));
  act(() => handle().onPointerUp(point(606, 7, 450)));
  expect(node.releasePointerCapture).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  render(1000);
  expect(height()).toBe(400);
});

it('tracks the captured pointer in logical pixels and commits only the final release coordinate', () => {
  render(800);
  const { node, point } = pointerSurface();
  act(() => handle().onPointerDown(point(606)));
  expect(node.focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(node.setPointerCapture).toHaveBeenCalledWith(7);
  expect(enterOverlay).toHaveBeenCalledOnce();
  act(() => handle().onPointerMove(point(606, 7, 700)));
  act(() => handle().onPointerUp(point(200, 12)));
  expect(height()).toBe(320);
  expect(handle()['data-dragging']).toBe(true);
  act(() => handle().onPointerMove(point(556)));
  expect(height()).toBe(360);
  expect(handle()['aria-valuetext']).toBe('360 px');
  expect(save).not.toHaveBeenCalled();
  act(() => handle().onPointerUp(point(531)));
  expect(height()).toBe(380);
  expect(save).toHaveBeenCalledExactlyOnceWith({ stackedPreviewHeightPx: 380 });
  expect(node.releasePointerCapture).toHaveBeenCalledWith(7);
  expect(exitOverlay).toHaveBeenCalledOnce();

  render(400);
  expect(height()).toBe(176);
  render(900);
  expect(height()).toBe(380);
  act(() => handle().onDoubleClick(point(531)));
  expect(save.mock.calls[1]).toStrictEqual([{ stackedPreviewHeightPx: undefined }]);
  expect(height()).toBe(360);
});

it.each(['pointer cancel', 'escape', 'blur', 'layout collapse'])('discards a visible drag on %s and keeps the previous preference', reason => {
  useWorkbenchStore.setState({ layoutOverrides: { stackedPreviewHeightPx: 390 } });
  render(800);
  const { node, host, point } = pointerSurface();
  act(() => handle().onPointerDown(point(520)));
  act(() => handle().onPointerMove(point(420)));
  expect(height()).toBe(470);
  if (reason === 'pointer cancel') act(() => handle().onPointerCancel(point(420)));
  if (reason === 'escape') key('Escape');
  if (reason === 'blur') act(() => { host.dispatchEvent(new Event('blur')); });
  if (reason === 'layout collapse') {
    render(220);
    expect(view.root.findAllByProps({ role: 'separator' })).toHaveLength(0);
    render(800);
  }
  expect(node.releasePointerCapture).toHaveBeenCalledOnce();
  expect(exitOverlay).toHaveBeenCalledOnce();
  expect(handle()['data-dragging']).toBeUndefined();
  expect(height()).toBe(390);
  expect(save).not.toHaveBeenCalled();
});
