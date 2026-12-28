import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ComposerBuddy } from './ComposerBuddy';
import { flightBounds, inFlight, returnFlight } from './buddyFlight';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../../components/AssistantAvatar', () => ({ AssistantAvatar: () => null }));

const home = { left: 471, right: 507, top: 221, bottom: 257 };
const lane = { left: 70, right: 612, top: 30, bottom: 676 };
const viewport = { left: 120, right: 570, top: 0, bottom: 585 };
const bounds = flightBounds(home, lane, viewport);
const origin = { x: 0, y: 0 };
it('reserves the canopy and side rails even with an offset visual viewport', () => {
  expect(inFlight({ x: -1000, y: -2000 }, bounds)).toEqual({ x: -335, y: -147 });
  expect(inFlight({ x: 1000, y: 2000 }, bounds)).toEqual({ x: 47, y: 322 });
  expect(inFlight(origin, flightBounds(home, home, home))).toEqual(origin);
});

it.each([origin, { x: -335, y: -147 }, { x: 12, y: 322 }, { x: -73, y: 8 }])(
  'opens smoothly, stays within the conversation and lands at rest from %j', start => {
    const { duration, frames } = returnFlight(start, bounds);
    expect(duration).toBeGreaterThan(500);
    expect(duration).toBeLessThanOrEqual(1450);
    expect(frames[0]).toMatchObject({ ...start, offset: 0 });
    expect(frames.at(-1)).toEqual({ x: 0, y: 0, offset: 1, tilt: 0 });
    expect(Math.min(...frames.map(frame => frame.y))).toBeLessThan(-50);
    for (const frame of frames) expect(frame).toMatchObject(inFlight(frame, bounds));
  },
);

let view: ReactTestRenderer;
let page: EventTarget;
let reduced: boolean;
const captures = new Set<number>();
function animate() { return { cancel: vi.fn(), onfinish: null as (() => void) | null }; }
const target = {
  style: { transform: '', setProperty: vi.fn(), removeProperty(key: string) { if (key === 'transform') this.transform = ''; } },
  dataset: {} as { flight?: string },
  setPointerCapture: (id: number) => captures.add(id),
  releasePointerCapture: (id: number) => captures.delete(id),
  hasPointerCapture: (id: number) => captures.has(id),
  getBoundingClientRect: () => home,
  animate: vi.fn(animate),
};
const props = () => view.root.findByType('button').props;
const at = (x: number, y: number, pointerId = 7) => ({
  button: 0, currentTarget: target, isPrimary: true, pointerId, clientX: x, clientY: y,
});
const pickup = () => props().onPointerDown(at(488, 239));

beforeEach(() => {
  reduced = false;
  captures.clear();
  vi.clearAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  page = new EventTarget();
  vi.stubGlobal('window', Object.assign(page, { innerWidth: 800, innerHeight: 700, matchMedia: () => ({ matches: reduced }) }));
  vi.stubGlobal('document', new EventTarget());
  const body = Object.assign(new EventTarget(), { getBoundingClientRect: () => lane });
  const anchor = { closest: () => body, getBoundingClientRect: () => home };
  act(() => { view = create(createElement(ComposerBuddy), { createNodeMock: el => el.type === 'button' ? target : anchor }); });
});
afterEach(() => {
  act(() => view.unmount());
  vi.unstubAllGlobals();
});

it('tracks a single captured pointer and ignores the synthetic post-drag click', () => {
  pickup();
  expect(captures.has(7)).toBe(true);
  props().onPointerMove(at(180, 130, 8));
  expect(target.style.transform).toContain('0px,0px');
  props().onPointerMove(at(249, 147));
  expect(target.style.transform).toContain('-239px,-92px');
  props().onPointerUp(at(249, 147));
  props().onClick({ detail: 1, stopPropagation: vi.fn() });
  expect(captures.size).toBe(0);
  expect(target.dataset.flight).toBe('return');
  expect(target.animate).toHaveBeenCalledOnce();
  const first = target.animate.mock.results[0].value;
  pickup();
  expect(first.cancel).toHaveBeenCalledOnce();
  first.onfinish();
  expect(target.dataset.flight).toBe('held');
  props().onPointerUp(at(220, 140));
  target.animate.mock.results[1].value.onfinish();
  expect(target.dataset.flight).toBeUndefined();
  expect(target.style.transform).toBe('');
});

it.each(['resize', 'blur', 'pointercancel', 'lostpointercapture', 'Escape'])('returns immediately on %s', key => {
  pickup();
  props().onPointerMove(at(247, 225));
  if (key === 'Escape') props().onKeyDown({ key, preventDefault: vi.fn(), stopPropagation: vi.fn() });
  else if (key === 'pointercancel') props().onPointerCancel(at(247, 225));
  else if (key === 'lostpointercapture') props().onLostPointerCapture(at(247, 225));
  else page.dispatchEvent(new Event(key));
  expect(target.style.transform).toBe('');
  expect(target.dataset.flight).toBeUndefined();
  expect(captures.size).toBe(0);
  expect(target.animate).not.toHaveBeenCalled();
});

it('respects reduced motion on release and previews with a keyboard click', () => {
  reduced = true;
  pickup();
  props().onPointerUp(at(125, 99));
  expect(target.animate).not.toHaveBeenCalled();
  expect(target.style.transform).toBe('');
  reduced = false;
  props().onClick({ detail: 0, stopPropagation: vi.fn() });
  expect(target.animate).toHaveBeenCalledOnce();
  act(() => view.unmount());
  expect(target.animate.mock.results[0].value.cancel).toHaveBeenCalledOnce();
});
