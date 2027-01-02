import { act, createElement as h } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ViewportSnipOverlay } from './ViewportSnipOverlay';

let view: ReactTestRenderer;
const send = vi.fn();
const cancel = vi.fn();
const message = vi.fn();
const frame = { srcUrl: 'data:image/jpeg;base64,AAAA', tag: 'Test', title: 'Test' };
const node = (id: string) => view.root.findByProps({ 'data-testid': id });
const stage = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
  setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn() };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { requestAnimationFrame: (fn: () => void) => fn() }));
  const image = { ...stage, naturalWidth: 400, naturalHeight: 400 };
  act(() => { view = create(h(ViewportSnipOverlay, {
    target: frame, onCancel: cancel, onConfirmToChat: send, onCopiedToClipboard: message,
  }), { createNodeMock: el => el.type === 'img' ? image : stage }); });
  act(() => view.root.findByType('img').props.onLoad({ currentTarget: image }));
});

afterEach(() => {
  act(() => view.unmount());
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function drag(x: number, y: number, cancelDrag = false) {
  const event = (clientX: number, clientY: number) => ({
    currentTarget: stage, target: { closest: () => null }, button: 0, pointerId: 1,
    clientX, clientY, preventDefault: vi.fn(),
  });
  const handlers = () => node('snip-canvas-stage').props;
  act(() => handlers().onPointerDown(event(100, 100)));
  act(() => handlers().onPointerMove(event(x, y)));
  act(() => cancelDrag ? handlers().onPointerCancel?.(event(x, y)) : handlers().onPointerUp(event(x, y)));
}
function key(key: string, repeat = false) {
  window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key, repeat }));
}

it('does not turn a click, tiny selection or interrupted drag into a whole-frame send', async () => {
  for (const size of [100, 101, 105]) {
    drag(size, size);
    await act(async () => key('Enter'));
    expect(send).not.toHaveBeenCalled();
  }
  drag(250, 300, true);
  await act(async () => key('Enter'));
  expect(send).not.toHaveBeenCalled();
  expect(view.root.findAllByProps({ 'data-testid': 'snip-selection-box' })).toHaveLength(0);
  await act(async () => node('snip-capture-full-btn').props.onClick());
  expect(send).toHaveBeenCalledExactlyOnceWith(null);
});

it('coalesces Enter while sending, including repeated events, and normalizes reversed drags', async () => {
  let finish!: () => void;
  send.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  drag(20, 40);
  expect(node('snip-selection-box')).toBeTruthy();
  act(() => { key('Enter', true); });
  expect(send).not.toHaveBeenCalled();
  act(() => { key('Enter'); key('Enter'); });
  expect(send).toHaveBeenCalledExactlyOnceWith({ x1: 0.05, y1: 0.1, x2: 0.25, y2: 0.25 });
  expect(node('snip-confirm-chat-btn').props.disabled).toBe(true);
  await act(async () => finish());
  expect(node('snip-confirm-chat-btn').props.disabled).toBe(false);
  act(() => node('snip-reset-btn').props.onClick());
  act(() => key('Escape'));
  expect(cancel).toHaveBeenCalledOnce();
});
