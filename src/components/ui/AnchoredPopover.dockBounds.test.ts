import { act, createElement as h, type ReactNode } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnchoredPopover, type AnchoredPopoverProps } from './AnchoredPopover';

const mocks = vi.hoisted(() => ({
  portal: vi.fn((node: ReactNode, _body: unknown) => node),
  pushOverlayOcclusion: vi.fn(),
  popOverlayOcclusion: vi.fn(),
}));
vi.mock('react-dom', () => ({ createPortal: mocks.portal }));
vi.mock('../../stores/useWorkbenchStore', () => ({ useWorkbenchStore: { getState: () => mocks } }));

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height });

let view: ReturnType<typeof create> | undefined;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(() => {
  act(() => { view?.unmount(); });
  view = undefined;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function dock() {
  const doc = Object.assign(new EventTarget(), {
    body: {}, activeElement: null as unknown,
    querySelector: vi.fn((_selector: string): { contains: (node: unknown) => boolean } | null => null),
  });
  const frame = vi.fn((_callback: FrameRequestCallback) => 41);
  const win = Object.assign(new EventTarget(), {
    innerWidth: 380, innerHeight: 860, requestAnimationFrame: frame, cancelAnimationFrame: vi.fn(),
  });
  const lane = { parentElement: null };
  const toolbar = { parentElement: lane };
  const anchor = {
    parentElement: toolbar,
    getBoundingClientRect: vi.fn(() => rect(290, 792, 38, 30)),
    contains: vi.fn(() => false),
    focus: vi.fn(),
  };
  const anchorRef = { current: anchor as unknown as HTMLElement | null };
  const panel = {
    ownerDocument: doc,
    getBoundingClientRect: vi.fn(() => rect(0, 0, 348, 24)),
    contains: vi.fn(() => false),
    querySelectorAll: vi.fn(() => [] as Array<{ focus: () => void }>),
  };
  const innerPanel = { ...panel };
  const observe = vi.fn();
  const disconnect = vi.fn();
  let measure!: () => void;
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { measure = callback; }
    observe = observe;
    disconnect = disconnect;
  });

  const onClose = vi.fn();
  function render(overrides: Partial<AnchoredPopoverProps> = {}) {
    const node = h(AnchoredPopover, {
      open: true, role: 'dialog', anchorRef, onClose, fitAvailable: true, side: 'top',
      estimatedWidth: 444, estimatedHeight: 340, margin: 16, dataTestId: 'composer-model-picker',
      children: 'Loading', ...overrides,
    });
    act(() => {
      if (view) view.update(node);
      else view = create(node, {
        createNodeMock: ({ props }) => Object.assign(props.id === 'inner' ? innerPanel : panel, {
          hasAttribute: (name: string) => Object.hasOwn(props, name),
        }),
      });
    });
  }
  const props = () => view!.root.findByProps({ 'data-testid': 'composer-model-picker' }).props;
  return {
    win, doc, frame, panel, innerPanel, anchor, anchorRef, toolbar, lane, onClose, render, props, observe, disconnect,
    flush: () => act(() => { frame.mock.calls.at(-1)![0](16); }),
    resize: () => act(() => { measure(); }),
  };
}

describe('anchored portal sheets in a 380 × 860 dock', () => {
  it('pins the near edge while the model sheet grows and follows a fixed-size trigger moved by its lane', () => {
    const d = dock();
    d.render();
    expect(mocks.portal).toHaveBeenLastCalledWith(expect.anything(), d.doc.body);
    expect(mocks.pushOverlayOcclusion).toHaveBeenCalledOnce();
    for (const element of [d.panel, d.anchor, d.toolbar, d.lane]) expect(d.observe).toHaveBeenCalledWith(element);

    const edge = 'clamp(16px, 786px, 100dvh - 16px)';
    expect(d.props().style).toMatchObject({
      position: 'fixed', top: edge, translate: '0 -100%', zIndex: 60,
      left: 'clamp(16px, 16px, 100dvw - 16px - min(444px, 100dvw - 32px))',
      maxWidth: 'calc(100vw - 32px)',
      maxHeight: `max(0px, min(770px, calc(${edge} - 16px)))`,
    });
    const loading = d.props().style;
    d.panel.getBoundingClientRect.mockReturnValue(rect(16, 16, 348, 920));
    d.render({ children: 'Loaded models' });
    d.flush();
    expect(d.props().style).toEqual(loading);

    d.anchor.getBoundingClientRect.mockReturnValue(rect(280, 601.75, 38, 30));
    d.resize();
    expect(d.props().style.top).toBe('clamp(16px, 595px, 100dvh - 16px)');
    expect(d.props().style.maxHeight).toContain('min(579px,');
    expect(d.props().style.translate).toBe('0 -100%');
  });

  it('opens downward on home, updates an unchanged edge on viewport shrink and flips before lazy content fills', () => {
    const d = dock();
    d.anchor.getBoundingClientRect.mockReturnValue(rect(172, 268, 36, 32));
    d.panel.getBoundingClientRect.mockReturnValue(rect(0, 0, 0, 0));
    d.render({ side: 'bottom', align: 'center', estimatedWidth: 336, estimatedHeight: 284 });
    const edge = 'clamp(16px, 306px, 100dvh - 16px)';
    expect(d.props().style).toMatchObject({
      top: edge,
      left: 'clamp(16px, 22px, 100dvw - 16px - min(336px, 100dvw - 32px))',
      maxHeight: `max(0px, min(538px, calc(100dvh - ${edge} - 16px)))`,
    });
    expect(d.props().style.translate).toBeUndefined();
    d.win.innerHeight = 720;
    act(() => { d.win.dispatchEvent(new Event('resize')); });
    expect(d.props().style.top).toBe(edge);
    expect(d.props().style.maxHeight).toContain('min(398px,');

    d.panel.getBoundingClientRect.mockReturnValue(rect(0, 0, 336, 26));
    d.anchor.getBoundingClientRect.mockReturnValue(rect(172, 500, 36, 32));
    act(() => { d.win.dispatchEvent(new Event('scroll')); });
    expect(d.props().style).toMatchObject({ top: 'clamp(16px, 494px, 100dvh - 16px)', translate: '0 -100%' });
  });

  it('rechecks the measured content when a loading row becomes taller than the space below', () => {
    const d = dock();
    d.anchor.getBoundingClientRect.mockReturnValue(rect(322, 500, 32, 30));
    d.panel.getBoundingClientRect.mockReturnValue(rect(0, 0, 336, 24));
    d.render({ side: 'bottom', align: 'end', estimatedWidth: 336, estimatedHeight: 284 });
    expect(d.props().style.top).toBe('clamp(16px, 536px, 100dvh - 16px)');
    expect(d.props().style.translate).toBeUndefined();
    d.panel.getBoundingClientRect.mockReturnValue(rect(0, 0, 336, 429));
    d.resize();
    expect(d.props().style).toMatchObject({
      top: 'clamp(16px, 494px, 100dvh - 16px)', translate: '0 -100%',
    });
    expect(d.props().style.maxHeight).toContain('min(478px,');

    // A collapsed dock may temporarily have no room on either side.
    d.win.innerHeight = 64;
    d.anchor.getBoundingClientRect.mockReturnValue(rect(322, 16, 32, 32));
    act(() => { d.win.dispatchEvent(new Event('resize')); });
    expect(d.props().style.maxHeight).toContain('max(0px, min(0px,');
  });

  it('keeps an unmeasurable sheet hidden and releases the observer, frame and occlusion when closed', () => {
    const d = dock();
    const trigger = d.anchorRef.current;
    d.anchorRef.current = null;
    d.render();
    expect(d.props().style.visibility).toBe('hidden');
    expect(d.observe).toHaveBeenCalledTimes(1);
    d.anchorRef.current = trigger;
    d.flush();
    expect(d.props().style.visibility).toBeUndefined();
    expect(d.props().style.top).toContain('786px');
    d.render({ open: false });
    expect(view!.toJSON()).toBeNull();
    expect(d.disconnect).toHaveBeenCalledOnce();
    expect(d.win.cancelAnimationFrame).toHaveBeenCalledWith(41);
    expect(mocks.popOverlayOcclusion).toHaveBeenCalledOnce();
    d.anchor.getBoundingClientRect.mockClear();
    d.win.dispatchEvent(new Event('resize'));
    d.doc.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
    expect(d.anchor.getBoundingClientRect).not.toHaveBeenCalled();
    expect(d.onClose).not.toHaveBeenCalled();
    d.anchorRef.current = null;
    d.render();
    expect(d.props().style.visibility).toBe('hidden');
  });

  it('uses actual panel measurements for a regular popup without ResizeObserver or an animation frame', () => {
    const d = dock();
    vi.stubGlobal('ResizeObserver', undefined);
    Object.assign(d.win, { requestAnimationFrame: undefined });
    d.panel.getBoundingClientRect.mockReturnValue(rect(0, 0, 0, 0));
    d.render({ fitAvailable: false, margin: 8, estimatedWidth: 220, estimatedHeight: 200 });
    expect(d.props().style).toMatchObject({ left: 152, top: 586, maxHeight: 'calc(100vh - 16px)' });
    d.panel.getBoundingClientRect.mockReturnValue(rect(0, 0, 162, 100));
    act(() => { d.win.dispatchEvent(new Event('resize')); });
    expect(d.props().style).toMatchObject({ left: 210, top: 686 });
    expect(d.props().onKeyDown).toBeUndefined();
    d.doc.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
    expect(d.onClose).toHaveBeenCalledOnce();
    expect(d.anchor.focus).not.toHaveBeenCalled();
    d.render({ open: false });
    expect(d.win.cancelAnimationFrame).not.toHaveBeenCalled();
  });
});

it('leaves IME and unrelated keys alone and returns focus without scrolling on keyboard dismissal', () => {
  const d = dock();
  d.render({ role: 'menu', fitAvailable: false });
  expect(d.observe).toHaveBeenCalledTimes(2);
  const key = (name: string, composing = false) => {
    const event = {
      key: name, nativeEvent: { isComposing: composing }, currentTarget: d.panel,
      preventDefault: vi.fn(), stopPropagation: vi.fn(),
    };
    act(() => { d.props().onKeyDown(event); });
    return event;
  };
  expect(key('Escape', true).stopPropagation).not.toHaveBeenCalled();
  expect(key('ArrowRight').preventDefault).not.toHaveBeenCalled();
  expect(key('ArrowDown').preventDefault).toHaveBeenCalledOnce();
  const consumed = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
  consumed.preventDefault();
  d.doc.dispatchEvent(consumed);
  d.doc.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape', isComposing: true }));
  expect(d.onClose).not.toHaveBeenCalled();
  expect(d.anchor.focus).not.toHaveBeenCalled();
  d.doc.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  expect(d.anchor.focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(d.onClose).toHaveBeenCalledOnce();
});

it('refocuses a changed menu page and lets Shift+Tab leave the portal from its anchor', () => {
  const d = dock();
  const item = () => ({ focus() { d.doc.activeElement = this; } });
  const first = item();
  const last = item();
  d.panel.querySelectorAll.mockReturnValue([first, last]);
  d.render({ role: 'menu', initialMenuFocus: 'last', fitAvailable: false });
  expect(d.doc.activeElement).toBe(last);
  const back = item();
  d.panel.querySelectorAll.mockReturnValue([back, first]);
  d.render({ role: 'menu', initialMenuFocus: 'first', fitAvailable: false });
  expect(d.doc.activeElement).toBe(back);

  const order: string[] = [];
  d.anchor.focus.mockImplementation(() => { order.push('focus'); });
  d.onClose.mockImplementation(() => { order.push('close'); });
  const tab = {
    key: 'Tab', shiftKey: true, currentTarget: d.panel, nativeEvent: {},
    preventDefault: vi.fn(), stopPropagation: vi.fn(),
  };
  act(() => { d.props().onKeyDown(tab); });
  expect(tab.preventDefault).not.toHaveBeenCalled();
  expect(tab.stopPropagation).toHaveBeenCalledOnce();
  expect(d.anchor.focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(order).toEqual(['focus', 'close']);
});

// React forwards portal events through its tree, while native events can be
// retargeted to a shadow host. Exercise both delivery paths with the same key.
function escape(path: unknown[] = [], keyCode = 27) {
  return Object.assign(new Event('keydown', { cancelable: true }), {
    key: 'Escape', keyCode, isComposing: false, composedPath: () => path,
  });
}

function menuKey(d: ReturnType<typeof dock>, native: ReturnType<typeof escape>) {
  const event = {
    nativeEvent: native, key: native.key, keyCode: native.keyCode, currentTarget: d.panel,
    defaultPrevented: native.defaultPrevented, preventDefault: vi.fn(() => native.preventDefault()),
    stopPropagation: vi.fn(),
  };
  act(() => { d.props().onKeyDown(event); });
  return event;
}

describe('dismissal stays with the active surface', () => {
  it.each(['consumed', 'IME 229'])('leaves %s Escape alone in the menu and document handlers', reason => {
    const d = dock();
    d.render({ role: 'menu', fitAvailable: false });
    const key = escape([], reason === 'IME 229' ? 229 : 27);
    if (reason === 'consumed') key.preventDefault();
    const event = menuKey(d, key);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(event.stopPropagation).not.toHaveBeenCalled();
    d.doc.dispatchEvent(key);
    expect(d.onClose).not.toHaveBeenCalled();
    expect(d.anchor.focus).not.toHaveBeenCalled();
  });

  it('does not dismiss a dialog on IME 229 when isComposing is already false', () => {
    const d = dock();
    d.render();
    d.doc.dispatchEvent(escape([], 229));
    expect(d.onClose).not.toHaveBeenCalled();
    d.doc.dispatchEvent(escape());
    expect(d.onClose).toHaveBeenCalledOnce();
  });

  it('lets a composed descendant dialog receive its native cancel before the outer menu can close', () => {
    const d = dock();
    d.render({ role: 'menu', fitAvailable: false });
    const dialog = { tagName: 'DIALOG', open: true };
    const key = escape([{}, dialog, {}, d.panel, d.doc]);
    const event = menuKey(d, key);
    d.doc.dispatchEvent(key);
    expect(event.stopPropagation).not.toHaveBeenCalled();
    expect(key.defaultPrevented).toBe(false);
    expect(d.anchor.focus).not.toHaveBeenCalled();
    expect(d.onClose).not.toHaveBeenCalled();
  });

  it('handles one Escape per level when a child portal opens after its parent menu', () => {
    const d = dock();
    const closeChild = vi.fn();
    const menu = { role: 'menu', fitAvailable: false };
    d.render(menu);
    d.render({ ...menu, children: h(AnchoredPopover, {
      open: true, id: 'inner', role: 'dialog', anchorRef: d.anchorRef, onClose: closeChild, children: null,
    }) });
    const childKey = escape([{}, d.innerPanel, d.doc.body, d.doc]);
    expect(menuKey(d, childKey).stopPropagation).not.toHaveBeenCalled();
    d.doc.dispatchEvent(childKey);
    expect(childKey.defaultPrevented).toBe(true);
    expect(closeChild).toHaveBeenCalledOnce();
    expect(d.onClose).not.toHaveBeenCalled();
    expect(d.anchor.focus).not.toHaveBeenCalled();

    d.render(menu);
    const menuEscape = escape([{}, d.panel, d.doc]);
    menuKey(d, menuEscape);
    d.doc.dispatchEvent(menuEscape);
    expect(d.onClose).toHaveBeenCalledOnce();
    expect(d.anchor.focus).toHaveBeenCalledOnce();
  });

  it('lets an ARIA modal handle Escape but still dismisses ordinary dialog content', () => {
    const d = dock();
    d.render();
    const section = { getAttribute: (name: string) => name === 'role' ? 'dialog' : null };
    const modal = { getAttribute: (name: string) => name === 'aria-modal' ? 'true' : section.getAttribute(name) };
    const key = escape([{}, modal, section, d.panel, d.doc]);
    d.doc.dispatchEvent(key);
    expect(d.onClose).not.toHaveBeenCalled();
    expect(key.defaultPrevented).toBe(false);
    d.doc.dispatchEvent(escape([{}, section, d.panel, d.doc]));
    expect(d.onClose).toHaveBeenCalledOnce();
  });

  it('still closes the innermost menu when the dialog is its ancestor', () => {
    const d = dock();
    d.render({ role: 'menu', fitAvailable: false });
    const parent = { tagName: 'DIALOG', open: true, contains: (node: unknown) => node === d.panel };
    d.doc.querySelector.mockReturnValue(parent);
    const key = escape([{}, d.panel, parent, d.doc]);
    const event = menuKey(d, key);
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(key.defaultPrevented).toBe(true);
    expect(d.anchor.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(d.onClose).toHaveBeenCalledOnce();
  });

  it('defers to the focused top dialog even when a lower modal contains the menu', () => {
    const d = dock();
    d.render({ role: 'menu' });
    d.doc.querySelector.mockReturnValue({ contains: node => node === d.panel });
    d.doc.activeElement = { closest: (selector: string) => selector === 'dialog:modal' ? { contains: () => false } : null };
    const key = escape();
    menuKey(d, key);
    d.doc.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(false);
    expect(d.onClose).not.toHaveBeenCalled();
    expect(d.anchor.focus).not.toHaveBeenCalled();
  });

  it('recognizes retargeted pointer events inside the anchor or portal', () => {
    const d = dock();
    d.render();
    for (const target of [d.panel, d.anchor]) {
      d.doc.dispatchEvent(Object.assign(new Event('pointerdown'), { composedPath: () => [{}, target, d.doc] }));
    }
    expect(d.onClose).not.toHaveBeenCalled();
    d.doc.dispatchEvent(new Event('pointerdown'));
    expect(d.onClose).toHaveBeenCalledOnce();
  });

  it('preserves a background popover while the native modal owns focus, pointer input and Escape', () => {
    const d = dock();
    d.render();
    const original = d.props().style;
    const trigger = d.anchorRef.current;
    d.doc.querySelector.mockReturnValue({ contains: () => false });
    Object.assign(d.anchor, { inert: true, checkVisibility: () => false });
    d.anchor.getBoundingClientRect.mockReturnValue(rect(0, 0, 0, 0));
    d.resize();
    d.doc.dispatchEvent(new Event('pointerdown'));
    const key = escape();
    d.doc.dispatchEvent(key);
    d.anchorRef.current = null;
    d.resize();
    d.flush();
    expect(key.defaultPrevented).toBe(false);
    expect(d.onClose).not.toHaveBeenCalled();
    expect(d.props().style).toEqual(original);
    expect(mocks.popOverlayOcclusion).not.toHaveBeenCalled();

    d.doc.querySelector.mockReturnValue(null);
    d.anchorRef.current = trigger;
    d.anchor.getBoundingClientRect.mockReturnValue(rect(10, 40, 34, 30));
    d.resize();
    expect(d.props().style.top).toContain('76px');
    d.doc.dispatchEvent(escape());
    expect(d.onClose).toHaveBeenCalledOnce();
  });
});

describe('responsive anchor lifetime', () => {
  it.each(['null ref', 'detached element'])('hides a previously placed sheet and dismisses once for a persistent %s', reason => {
    const d = dock();
    d.render();
    if (reason === 'null ref') d.anchorRef.current = null;
    else Object.assign(d.anchor, { isConnected: false });
    d.resize();
    expect(d.props().style.visibility).toBe('hidden');
    expect(d.onClose).not.toHaveBeenCalled();
    expect(mocks.popOverlayOcclusion).toHaveBeenCalledOnce();
    d.flush();
    expect(d.onClose).toHaveBeenCalledOnce();
    d.resize();
    expect(d.onClose).toHaveBeenCalledOnce();
  });

  it('rechecks a pending removal after the native dialog closes and uses the latest callback', () => {
    const d = dock();
    d.render();
    d.anchorRef.current = null;
    d.resize();
    const close = vi.fn();
    d.doc.querySelector.mockReturnValue({ contains: () => false });
    d.render({ onClose: close });
    d.flush();
    expect(close).not.toHaveBeenCalled();
    expect(d.onClose).not.toHaveBeenCalled();

    d.doc.querySelector.mockReturnValue(null);
    act(() => { d.doc.dispatchEvent(new Event('close')); });
    d.flush();
    expect(close).toHaveBeenCalledOnce();
    expect(d.onClose).not.toHaveBeenCalled();
  });

  it('hides a detached regular popup on commit without relying on a resize or a frame', () => {
    const d = dock();
    vi.stubGlobal('ResizeObserver', undefined);
    Object.assign(d.win, { requestAnimationFrame: undefined });
    Object.assign(d.panel, { ownerDocument: undefined });
    d.render({ fitAvailable: false });
    Object.assign(d.anchor, { isConnected: false });
    d.render({ fitAvailable: false });
    expect(d.props().style.visibility).toBe('hidden');
    expect(d.onClose).toHaveBeenCalledOnce();
  });

  it('follows a new button assigned to the same ref even if the old one is still connected', () => {
    const d = dock();
    d.render();
    const next = { ...d.anchor, getBoundingClientRect: () => rect(10, 50, 34, 30), focus: vi.fn() };
    d.anchorRef.current = next as unknown as HTMLElement;
    d.render({ children: 'Different option' });
    expect(d.props().style.top).toContain('86px');
    expect(d.observe).toHaveBeenCalledWith(next);
    expect(d.onClose).not.toHaveBeenCalled();
  });

  it('allows a transient ref gap during a value switch and cancels an outstanding loss check on unmount', () => {
    const d = dock();
    d.render();
    d.anchorRef.current = null;
    d.resize();
    const next = { ...d.anchor, getBoundingClientRect: () => rect(14, 44, 32, 30) };
    d.anchorRef.current = next as unknown as HTMLElement;
    d.flush();
    expect(d.props().style.visibility).toBeUndefined();
    expect(d.props().style.top).toContain('80px');
    expect(d.observe).toHaveBeenCalledWith(next);
    expect(d.onClose).not.toHaveBeenCalled();
    d.anchorRef.current = null;
    d.resize();
    const pending = d.frame.mock.calls.at(-1)![0];
    d.render({ open: false });
    act(() => { pending(32); });
    expect(d.onClose).not.toHaveBeenCalled();
  });
});
