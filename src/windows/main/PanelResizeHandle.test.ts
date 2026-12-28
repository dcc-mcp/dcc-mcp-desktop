import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PanelResizeHandle, type PanelResizeHandleProps } from './PanelResizeHandle';

const overlay = vi.hoisted(() => vi.fn());
vi.mock('../../lib/useOverlayOcclusion', () => ({ useOverlayOcclusion: overlay }));
let view: ReturnType<typeof create>;
let props: PanelResizeHandleProps;
let host: EventTarget;
let node: ReturnType<typeof surface>;
const separator = () => view.root.findByProps({ role: 'separator' }).props;
const pointer = (x: number, y = 0, id = 1) => ({
  currentTarget: node, pointerId: id, button: 0, clientX: x, clientY: y,
  preventDefault: vi.fn(), stopPropagation: vi.fn(),
});
function surface() {
  return {
    focus: vi.fn(), setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(), hasPointerCapture: () => true,
    ownerDocument: { defaultView: host },
    parentElement: {
      clientWidth: 800, clientHeight: 600,
      getBoundingClientRect: () => ({ left: 140, right: 1140, width: 1000, top: 100, bottom: 850, height: 750 }),
    },
  };
}
function render(patch: Partial<PanelResizeHandleProps> = {}) {
  props = { ...props, ...patch };
  act(() => {
    const el = createElement(PanelResizeHandle, props);
    if (view) view.update(el);
    else view = create(el);
  });
}
function key(key: string, shiftKey = false) {
  const event = { key, shiftKey, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  act(() => separator().onKeyDown(event));
  return event;
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = new EventTarget();
  node = surface();
  props = { axis: 'x', label: 'Resize sidebar', value: 280, min: 198, max: 420,
    onChange: vi.fn(), onCommit: vi.fn(), onReset: vi.fn(), onDraggingChange: vi.fn() };
});
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('anchors at the actual grabbed position, clamps at both ends and reverses immediately', () => {
  render();
  act(() => separator().onPointerDown(pointer(499)));
  expect(node.setPointerCapture).toHaveBeenCalledWith(1);
  expect(overlay).toHaveBeenLastCalledWith(true);
  act(() => separator().onPointerMove(pointer(524)));
  expect(props.onChange).toHaveBeenLastCalledWith(300);
  act(() => separator().onPointerMove(pointer(1100)));
  expect(props.onChange).toHaveBeenLastCalledWith(420);
  act(() => separator().onPointerMove(pointer(1075)));
  expect(props.onChange).toHaveBeenLastCalledWith(400);
  act(() => separator().onPointerMove(pointer(150)));
  expect(props.onChange).toHaveBeenLastCalledWith(198);
  expect(props.onCommit).not.toHaveBeenCalled();
  act(() => separator().onPointerUp(pointer(175)));
  expect(props.onCommit).toHaveBeenCalledExactlyOnceWith(218);
  expect(node.releasePointerCapture).toHaveBeenCalledOnce();
  expect(overlay).toHaveBeenLastCalledWith(false);
});

it('tracks the containing edge for a right pane even while the container moves', () => {
  render({ direction: -1 });
  act(() => separator().onPointerDown(pointer(788)));
  node.parentElement.getBoundingClientRect = () => ({ left: 190, right: 1190, width: 1000, top: 100, bottom: 850, height: 750 });
  act(() => separator().onPointerMove(pointer(838)));
  expect(props.onChange).not.toHaveBeenCalled();
  act(() => separator().onPointerMove(pointer(813)));
  expect(props.onChange).toHaveBeenLastCalledWith(300);
  act(() => separator().onPointerUp(pointer(863)));
  expect(props.onCommit).toHaveBeenCalledExactlyOnceWith(260);
});

it('resizes a bottom pane vertically with an accessible horizontal separator', () => {
  render({ axis: 'y', direction: -1 });
  expect(separator()).toMatchObject({ tabIndex: 0, 'aria-label': props.label, 'aria-orientation': 'horizontal',
    'aria-valuemin': 198, 'aria-valuemax': 420, 'aria-valuenow': 280 });
  act(() => separator().onPointerDown(pointer(40, 500)));
  act(() => separator().onPointerMove(pointer(320, 450)));
  expect(props.onChange).toHaveBeenLastCalledWith(320);
  act(() => separator().onPointerUp(pointer(320, 450)));
  expect(props.onCommit).toHaveBeenCalledExactlyOnceWith(320);
  key('ArrowUp');
  expect(props.onCommit).toHaveBeenLastCalledWith(288);
  expect(key('ArrowLeft').preventDefault).not.toHaveBeenCalled();
});

it.each(['cancel', 'lost', 'blur', 'escape', 'unmount'])('rolls back a drag on %s without saving', reason => {
  render();
  act(() => separator().onPointerDown(pointer(500)));
  act(() => separator().onPointerMove(pointer(550)));
  act(() => {
    if (reason === 'cancel') separator().onPointerCancel(pointer(550));
    if (reason === 'lost') separator().onLostPointerCapture(pointer(550));
    if (reason === 'blur') host.dispatchEvent(new Event('blur'));
    if (reason === 'escape') separator().onKeyDown({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() });
    if (reason === 'unmount') view.unmount();
  });
  expect(props.onChange).toHaveBeenLastCalledWith(280);
  expect(props.onCommit).not.toHaveBeenCalled();
  expect(props.onDraggingChange).toHaveBeenLastCalledWith(false);
  expect(node.releasePointerCapture).toHaveBeenCalledOnce();
});

it('ignores other pointers and clicks and preserves a no-op preference', () => {
  render();
  act(() => separator().onPointerDown({ ...pointer(340), button: 2 }));
  expect(node.setPointerCapture).not.toHaveBeenCalled();
  act(() => separator().onPointerDown(pointer(341)));
  act(() => separator().onPointerMove(pointer(420, 0, 2)));
  act(() => separator().onPointerCancel(pointer(420, 0, 2)));
  act(() => separator().onPointerUp(pointer(341)));
  expect(props.onChange).not.toHaveBeenCalled();
  expect(props.onCommit).not.toHaveBeenCalled();
});

it('uses physical arrow directions, range boundaries and a keyboard or double-click reset', () => {
  render({ direction: -1 });
  expect(separator()['aria-orientation']).toBe('vertical');
  key('ArrowRight');
  expect(props.onCommit).toHaveBeenLastCalledWith(272);
  key('ArrowLeft', true);
  expect(props.onCommit).toHaveBeenLastCalledWith(312);
  key('Home');
  expect(props.onCommit).toHaveBeenLastCalledWith(198);
  key('End');
  expect(props.onCommit).toHaveBeenLastCalledWith(420);
  key('Enter');
  act(() => separator().onDoubleClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() }));
  expect(props.onReset).toHaveBeenCalledTimes(2);
});

it('uses the visible width mid-transition and never writes a preference on a click', () => {
  render({ value: 388, measure: () => 280 });
  act(() => separator().onPointerDown(pointer(500)));
  expect(props.onChange).toHaveBeenLastCalledWith(280);
  act(() => separator().onPointerUp(pointer(500)));
  expect(props.onChange).toHaveBeenLastCalledWith(388);
  expect(props.onCommit).not.toHaveBeenCalled();
  act(() => separator().onPointerDown(pointer(500)));
  act(() => separator().onPointerUp(pointer(525)));
  expect(props.onCommit).toHaveBeenCalledExactlyOnceWith(300);
});

it('coalesces moves into one frame, then flushes the last coordinate within the current range', () => {
  const frames = new Map<number, () => void>();
  Object.assign(host, {
    requestAnimationFrame(fn: () => void) { frames.set(1, fn); return 1; },
    cancelAnimationFrame(id: number) { frames.delete(id); },
  });
  render();
  act(() => separator().onPointerDown(pointer(500)));
  for (const x of [525, 550, 575]) act(() => separator().onPointerMove(pointer(x)));
  expect(frames.size).toBe(1);
  expect(props.onChange).not.toHaveBeenCalled();
  act(() => frames.get(1)!());
  expect(props.onChange).toHaveBeenCalledExactlyOnceWith(340);
  render({ max: 310, value: 310 });
  act(() => separator().onPointerMove(pointer(650)));
  act(() => separator().onPointerUp(pointer(625)));
  expect(frames.size).toBe(0);
  expect(props.onCommit).toHaveBeenCalledExactlyOnceWith(290);
});

it('leaves the logical preference alone if the row shrinks during a stationary press', () => {
  render({ value: 392 });
  act(() => separator().onPointerDown(pointer(500)));
  render({ value: 320, max: 320 });
  act(() => separator().onPointerUp(pointer(500)));
  expect(props.onCommit).not.toHaveBeenCalled();
});

it('falls back to the owning window when capture is refused and removes those listeners on release', () => {
  node.setPointerCapture.mockImplementation(() => { throw new Error('capture unavailable'); });
  render();
  const dispatch = (type: string, x: number) => act(() => {
    host.dispatchEvent(Object.assign(new Event(type), { clientX: x, clientY: 0, pointerId: 1 }));
  });
  act(() => separator().onPointerDown(pointer(500)));
  dispatch('pointermove', 550);
  expect(props.onChange).toHaveBeenLastCalledWith(320);
  dispatch('pointerup', 525);
  dispatch('pointermove', 600);
  dispatch('pointerup', 625);
  expect(props.onCommit).toHaveBeenCalledExactlyOnceWith(300);
  expect(props.onChange).toHaveBeenCalledTimes(2);
});

it('does not stick when focus leaves the separator', () => {
  render();
  act(() => separator().onPointerDown(pointer(435)));
  act(() => separator().onPointerMove(pointer(460)));
  act(() => separator().onBlur());
  expect(props.onChange).toHaveBeenLastCalledWith(280);
  expect(props.onCommit).not.toHaveBeenCalled();
  expect(overlay).toHaveBeenLastCalledWith(false);
});

it('discards a queued frame when capture is lost before it paints', () => {
  let tick: () => void;
  const cancelAnimationFrame = vi.fn();
  Object.assign(host, {
    requestAnimationFrame(fn: () => void) { tick = fn; return 8; },
    cancelAnimationFrame,
  });
  render();
  act(() => separator().onPointerDown(pointer(500)));
  act(() => separator().onPointerMove(pointer(550)));
  act(() => separator().onLostPointerCapture(pointer(550)));
  expect(cancelAnimationFrame).toHaveBeenCalledWith(8);
  act(() => tick());
  expect(props.onChange).not.toHaveBeenCalled();
  expect(props.onCommit).not.toHaveBeenCalled();
});
