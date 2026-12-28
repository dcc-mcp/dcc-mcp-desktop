import { afterEach, expect, it, vi } from 'vitest';
import { guideLayout, observeGuideTarget } from './tourAnchor';

const rect = (left: number, top: number, width: number, height: number) => ({
  left, top, width, height, right: left + width, bottom: top + height,
});
const card = { width: 312, height: 134 };

it.each([
  [1080, 720, 204, 656, 40],
  [1440, 900, 296, 820, 124],
  [2560, 1392, 384, 1284, 180],
  [380, 860, 290, 792, 38],
  [320, 480, 12, 406, 31],
])('keeps the caret on the actual composer at %i x %i', (width, height, x, y, size) => {
  const trigger = rect(x, y, size, 30);
  const box = guideLayout(trigger, card, rect(0, 0, width, height), 'top');
  const tip = box.left + box.caret;
  expect(tip).toBeGreaterThanOrEqual(trigger.left);
  expect(tip).toBeLessThanOrEqual(trigger.right);
  expect(box.top + box.height).toBeLessThan(trigger.top);
  expect(box.left).toBeGreaterThanOrEqual(12);
  expect(box.left + box.width).toBeLessThanOrEqual(width - 12);
  expect(box.side).toBe('top');
});

it('accounts for a panned visual viewport without applying a second DPI factor', () => {
  const viewport = rect(138.5, 62, 610, 340);
  const button = rect(690, 70, 38, 32);
  const layout = guideLayout(button, card, viewport, 'top');
  expect(layout.side).toBe('bottom');
  expect(layout.left + layout.caret).toBeCloseTo(709);
  expect(layout.top).toBeGreaterThan(button.bottom);
  expect(layout.left + layout.width).toBeLessThanOrEqual(viewport.right - 12);
});

it('uses the roomier side and scrolls the card in a short window', () => {
  const button = rect(102, 157, 48, 30);
  const layout = guideLayout(button, { width: 312, height: 390 }, rect(0, 0, 380, 288), 'bottom');
  expect(layout.side).toBe('top');
  expect(layout.top).toBeGreaterThanOrEqual(16);
  expect(layout.height).toBeLessThan(157);
  expect(layout.top + layout.height).toBeLessThan(button.top);
});

afterEach(() => vi.unstubAllGlobals());

it('follows a moved control, ignores an exiting drawer, and releases highlights and listeners', () => {
  let x = 104;
  let expanded = false;
  let change!: () => void;
  const events = Object.assign(new EventTarget(), { innerWidth: 1080, innerHeight: 720 });
  const button = {
    closest: () => null,
    getBoundingClientRect: () => rect(x, 605, 48, 32),
    getAttribute: (name: string) => name === 'aria-expanded' && expanded ? 'true' : null,
    setAttribute: vi.fn(), removeAttribute: vi.fn(),
  };
  const exit = { ...button, closest: () => ({ inert: true }), setAttribute: vi.fn() };
  const root = { querySelectorAll: () => [exit, button], documentElement: {} };
  const panel = { getBoundingClientRect: () => card, contains: () => false };
  const stop = vi.fn();
  vi.stubGlobal('document', root);
  vi.stubGlobal('window', events);
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { change = cb; }
    observe() {}
    disconnect = stop;
  });
  const place = vi.fn();
  const dispose = observeGuideTarget(panel as unknown as HTMLElement, 3, place);
  expect(exit.setAttribute).not.toHaveBeenCalled();
  expect(placementCenter()).toBeCloseTo(128);
  x = 460;
  change();
  expect(placementCenter()).toBeCloseTo(484);
  x = 246;
  events.dispatchEvent(new Event('resize'));
  expect(placementCenter()).toBeCloseTo(270);
  expanded = true;
  events.dispatchEvent(new Event('scroll'));
  expect(place).toHaveBeenLastCalledWith(null);
  expanded = false;
  change();
  expect(placementCenter()).toBeCloseTo(270);
  dispose();
  expect(stop).toHaveBeenCalled();
  expect(button.removeAttribute).toHaveBeenCalledWith('data-tour-highlight');
  place.mockClear();
  events.dispatchEvent(new Event('resize'));
  expect(place).not.toHaveBeenCalled();
  function placementCenter() {
    const layout = place.mock.calls.at(-1)![0];
    return layout.left + layout.caret;
  }
});
