import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AnchoredPopover,
  computeClampedPointPosition,
  computeClampedPopoverPosition,
} from './AnchoredPopover';

describe('overlap-free vertical menu bounds', () => {
  it.each([[380, 480], [880, 620], [1440, 900], [2560, 1380]])('keeps the trigger reachable at %ix%i', (width, height) => {
    for (const ratio of [.12, .51, .93]) {
      const top = Math.round(height * ratio);
      const anchor = { left: 51, right: 163, width: 112, top, bottom: top + 30, height: 30 };
      const layout = computeClampedPopoverPosition(anchor, { width: 444, height: 420 },
        { width, height }, { side: 'bottom', fitAvailable: true, margin: 16 });
      const actualHeight = Math.min(420, layout.maxHeight!);
      expect(layout.top).toBeGreaterThanOrEqual(16);
      expect(layout.top + actualHeight).toBeLessThanOrEqual(height - 16);
      if (layout.resolvedSide === 'top') expect(layout.top + actualHeight).toBeLessThanOrEqual(anchor.top - 6);
      else expect(layout.top).toBeGreaterThanOrEqual(anchor.bottom + 6);
    }
  });
});

describe('AnchoredPopover keyboard menus', () => {
  let view: ReturnType<typeof create>;
  afterEach(() => {
    act(() => { view?.unmount(); });
    vi.unstubAllGlobals();
  });

  function renderMenu(initialMenuFocus: 'first' | 'last' = 'first') {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const doc = Object.assign(new EventTarget(), { activeElement: null as unknown });
    vi.stubGlobal('document', doc);
    const onClose = vi.fn();
    const anchor = { focus: vi.fn(), contains: vi.fn(() => false) };
    const items = [0, 1, 2].map(() => ({
      focus() { doc.activeElement = this; },
    }));
    const panel = { ownerDocument: doc, querySelectorAll: () => items, contains: vi.fn(() => false) };
    act(() => {
      view = create(createElement(AnchoredPopover, {
        open: true, role: 'menu', anchorRef: { current: anchor as unknown as HTMLButtonElement },
        initialMenuFocus, onClose, children: null,
      }), { createNodeMock: () => panel });
    });
    function key(key: string) {
      const event = { key, currentTarget: panel, nativeEvent: {}, preventDefault: vi.fn(), stopPropagation: vi.fn() };
      act(() => { view.root.findByType('div').props.onKeyDown(event); });
      return event;
    }
    return { key, doc, items, anchor, onClose, panel };
  }

  it('focuses the first item and cycles with arrows, Home and End', () => {
    const { key, doc, items } = renderMenu();
    expect(doc.activeElement).toBe(items[0]);
    key('ArrowUp');
    expect(doc.activeElement).toBe(items[2]);
    key('ArrowDown');
    expect(doc.activeElement).toBe(items[0]);
    key('End');
    expect(doc.activeElement).toBe(items[2]);
    key('Home');
    expect(doc.activeElement).toBe(items[0]);
  });

  it.each(['Escape', 'ArrowLeft', 'Tab'])('returns focus to the anchor on %s', (value) => {
    const { key, doc, items, onClose, anchor } = renderMenu('last');
    expect(doc.activeElement).toBe(items[2]);
    const event = key(value);
    expect(event.preventDefault).toHaveBeenCalledTimes(value === 'Tab' ? 0 : 1);
    expect(onClose).toHaveBeenCalledOnce();
    expect(anchor.focus).toHaveBeenCalledOnce();
  });

  it('dismisses on an outside pointer without taking focus from its target', () => {
    const { doc, onClose, anchor, panel } = renderMenu();
    panel.contains.mockReturnValueOnce(true);
    doc.dispatchEvent(new Event('pointerdown'));
    anchor.contains.mockReturnValueOnce(true);
    doc.dispatchEvent(new Event('pointerdown'));
    expect(onClose).not.toHaveBeenCalled();
    doc.dispatchEvent(new Event('pointerdown'));
    expect(onClose).toHaveBeenCalledOnce();
    expect(anchor.focus).not.toHaveBeenCalled();
  });
});

describe('AnchoredPopover viewport clamping', () => {
  const trigger = { left: 8, right: 228, top: 132, bottom: 162, width: 220, height: 30 };
  const menu = { width: 224, height: 276 };

  it('opens More beside its trigger, aligning the top without consuming sidebar space', () => {
    expect(computeClampedPopoverPosition(trigger, menu, { width: 1440, height: 900 }, {
      side: 'right', offset: 16, margin: 16,
    })).toEqual({ left: 244, top: 132, resolvedSide: 'right' });
  });

  it('flips horizontally when only the opposite side fits and aligns on the vertical axis', () => {
    expect(computeClampedPopoverPosition(
      { ...trigger, left: 840, right: 1060, top: 400, bottom: 430 },
      menu, { width: 1080, height: 720 }, { side: 'right', align: 'end' },
    )).toEqual({ left: 610, top: 154, resolvedSide: 'left' });
    expect(computeClampedPopoverPosition(
      { ...trigger, top: 400, bottom: 430 }, menu, { width: 1080, height: 720 },
      { side: 'left', align: 'center' },
    )).toEqual({ left: 234, top: 277, resolvedSide: 'right' });
  });

  it('clamps the menu on narrow surfaces even if neither side has enough room', () => {
    expect(computeClampedPopoverPosition(
      { ...trigger, top: 710, bottom: 740 }, menu, { width: 380, height: 860 },
      { side: 'right', margin: 16 },
    )).toEqual({ left: 140, top: 568, resolvedSide: 'right' });
    expect(computeClampedPopoverPosition(
      trigger, { width: 400, height: 500 }, { width: 280, height: 300 }, { side: 'right', margin: 16 },
    )).toEqual({ left: 16, top: 16, resolvedSide: 'right' });
  });

  it('prevents left-edge clipping for end-aligned sidebar customizer popovers', () => {
    const pos = computeClampedPopoverPosition(
      { left: 155, right: 183, top: 12, bottom: 40, width: 28, height: 28 },
      { width: 206, height: 240 },
      { width: 960, height: 720 },
      { side: 'bottom', align: 'end', offset: 6, margin: 8 },
    );

    expect(pos.left).toBe(8);
    expect(pos.top).toBe(46);
    expect(pos.resolvedSide).toBe('bottom');
  });

  it('prevents right-edge clipping for start-aligned popovers on narrow viewports', () => {
    const pos = computeClampedPopoverPosition(
      { left: 320, right: 360, top: 600, bottom: 630, width: 40, height: 30 },
      { width: 320, height: 260 },
      { width: 480, height: 680 },
      { side: 'top', align: 'start', offset: 6, margin: 8 },
    );

    expect(pos.left).toBe(152);
    expect(pos.left + 320).toBeLessThanOrEqual(480 - 8);
    expect(pos.resolvedSide).toBe('top');
  });

  it('auto-flips vertically when the preferred bottom side overflows the viewport', () => {
    const pos = computeClampedPopoverPosition(
      { left: 20, right: 48, top: 640, bottom: 668, width: 28, height: 28 },
      { width: 204, height: 220 },
      { width: 1024, height: 700 },
      { side: 'bottom', align: 'end', offset: 6, margin: 8 },
    );

    expect(pos.resolvedSide).toBe('top');
    expect(pos.top).toBe(414);
    expect(pos.left).toBe(8);
  });

  it('clamps context menu point coordinates on all four edges', () => {
    expect(
      computeClampedPointPosition(
        -20,
        -10,
        { width: 216, height: 136 },
        { width: 800, height: 600 },
        8,
      ),
    ).toEqual({ left: 8, top: 8 });

    expect(
      computeClampedPointPosition(
        780,
        590,
        { width: 216, height: 136 },
        { width: 800, height: 600 },
        8,
      ),
    ).toEqual({ left: 576, top: 456 });
  });
});
