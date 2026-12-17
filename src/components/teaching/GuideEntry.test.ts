import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { GuideEntry, guidePlacement } from './GuideEntry';

const initial = useWorkbenchStore.getState();
let view: ReturnType<typeof create>;

afterEach(() => {
  act(() => view?.unmount());
  useWorkbenchStore.setState(initial, true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('keeps the pointer on the target, flips near the bottom and hides missing anchors', () => {
  const anchor = { left: 850, right: 930, top: 5, bottom: 29 };
  const nearRight = guidePlacement(anchor, 348, 140, 950, 640);
  expect(nearRight.left).toBe(590);
  expect(nearRight.top).toBe(41);
  expect(nearRight.arrow + nearRight.left).toBe(890);
  const bottom = { ...anchor, top: 585, bottom: 609 };
  expect(guidePlacement(bottom, 348, 140, 950, 640)).toMatchObject({ flip: true, top: 433 });
  expect(guidePlacement({ ...anchor, left: 12, right: 72 }, 296, 140, 320, 640)?.left).toBe(12);
  expect(guidePlacement(anchor, 348, 140, 480, 640)).toBeNull();
  expect(guidePlacement({ ...anchor, bottom: 5 }, 348, 140, 950, 640)).toBeNull();
});

it('opens a nonmodal tip once, remembers acknowledgement and reopens the real guide on demand', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { innerWidth: 1024, innerHeight: 720, setTimeout, clearTimeout }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('getComputedStyle', () => ({ visibility: 'visible' }));
  class Observer { observe() {} disconnect() {} }
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('IntersectionObserver', Observer);
  const save = vi.fn();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: save });
  const refresh = vi.fn(async () => {});
  useWorkbenchStore.setState({ railView: 'home', refreshLiveDccs: refresh });
  const mock = {
    isConnected: true, getClientRects: () => [1],
    getBoundingClientRect: () => ({ left: 680, top: 4, bottom: 28, right: 760 }),
    offsetWidth: 348, scrollHeight: 130,
  };
  const mount = () => act(async () => {
    view = create(createElement(GuideEntry), { createNodeMock: () => mock });
  });
  const button = (label: string) => view.root.findAllByType('button').find((b) => b.children.includes(label));
  await mount();
  expect(button('知道了')).toBeUndefined();
  await act(async () => { vi.advanceTimersByTime(1300); });
  expect(view.root.findByProps({ role: 'dialog' }).props['aria-modal']).toBe('false');
  expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(1);
  await act(async () => { button('知道了').props.onClick(); });
  expect(refresh).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledWith('dcc-buddy.guide.first-connection.v1', 'seen');
  expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(0);
  act(() => view.unmount());
  await mount();
  await act(async () => { vi.advanceTimersByTime(1500); });
  expect(button('知道了')).toBeUndefined();
  await act(async () => { button('新手引导').props.onClick(); });
  expect(view.root.findByProps({ role: 'dialog' })).toBeTruthy();
  expect(button('知道了')).toBeUndefined();
});
