import { act, createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentThreadIssuePill, AgentThreadOutputsPopover } from '@auroraview/agent-ui/deliverables';
import { AgentSubagentHeaderControl } from '@auroraview/agent-ui/subagents';
import { create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { HeaderPopoverBoundary } from './HeaderPopoverBoundary';

const occlusion = vi.hoisted(() => vi.fn());
vi.mock('../../lib/useOverlayOcclusion', () => ({ useOverlayOcclusion: occlusion }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('keeps shared triggers directly under the responsive header tool selectors', () => {
  const controls = [
    h(AgentThreadIssuePill, {}),
    h(AgentThreadOutputsPopover, { items: [] }),
    h(AgentSubagentHeaderControl, { workers: [] }),
  ];
  for (const children of controls) {
    const markup = renderToStaticMarkup(h(HeaderPopoverBoundary, { children }));
    // The narrow toolbar rule targets .dcc-chat-header-tools > div > button.
    expect(markup).toMatch(/^<div class="[^"]*\bdcc-chat-header-tools\b[^"]*"><div\b[^>]*><button\b/);
  }
});

it('closes a shared popover without losing focus to a native surface or swallowing IME Escape', () => {
  const doc = new EventTarget();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let observe: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal('MutationObserver', class {
    constructor(cb: () => void) { observe = cb; }
    observe() {}
    disconnect = disconnect;
  });
  let expanded = true;
  const trigger = { click: vi.fn(() => { expanded = false; observe(); }), focus: vi.fn() };
  const host = { querySelector: (selector: string) => selector.startsWith('button') && expanded ? trigger : null };
  let view: ReturnType<typeof create>;
  act(() => {
    view = create(h(HeaderPopoverBoundary, { children: 'menu' }), { createNodeMock: () => host });
  });
  expect(occlusion).toHaveBeenLastCalledWith(true);
  const escape = (composing = false) => Object.assign(new Event('keydown', { cancelable: true }), {
    key: 'Escape', isComposing: composing,
  });
  const inside = Object.assign(new Event('pointerdown'), { composedPath: () => [host] });
  doc.dispatchEvent(inside);
  doc.dispatchEvent(escape(true));
  expect(trigger.click).not.toHaveBeenCalled();
  const close = escape();
  act(() => { doc.dispatchEvent(close); });
  expect(close.defaultPrevented).toBe(true);
  expect(trigger.focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(occlusion).toHaveBeenLastCalledWith(false);
  act(() => { expanded = true; observe(); });
  act(() => { doc.dispatchEvent(new Event('pointerdown')); });
  expect(trigger.click).toHaveBeenCalledTimes(2);
  expect(trigger.focus).toHaveBeenCalledOnce();
  act(() => view.unmount());
  expect(disconnect).toHaveBeenCalledOnce();
});

it('keeps both popover edges visible across narrow and wide panes without accumulating offsets', () => {
  const viewport = Object.assign(new EventTarget(), { innerWidth: 380 });
  vi.stubGlobal('window', viewport);
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} });
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect = disconnect; });
  let left = -27;
  const style = { translate: '', maxWidth: '' };
  const panel = {
    style, closest: () => ({}),
    getBoundingClientRect: () => ({ left: left + (parseFloat(style.translate) || 0), width: 301 }),
  };
  const host = { querySelector: (selector: string) => selector.includes('dialog') ? panel : {} };
  let view: ReturnType<typeof create>;
  act(() => {
    view = create(h(HeaderPopoverBoundary, { children: 'menu' }), { createNodeMock: () => host });
  });
  expect(panel.getBoundingClientRect().left).toBe(12);
  viewport.dispatchEvent(new Event('resize'));
  expect(panel.getBoundingClientRect().left).toBe(12);
  left = 100;
  viewport.dispatchEvent(new Event('resize'));
  expect(panel.getBoundingClientRect().left + 301).toBe(368);
  viewport.innerWidth = 1440;
  viewport.dispatchEvent(new Event('resize'));
  expect(style.translate).toBe('');
  act(() => view.unmount());
  expect(disconnect).toHaveBeenCalledOnce();
});

it('refits a panel when the trigger moves after the dock resize notification', () => {
  let runFrame!: () => void;
  const cancelAnimationFrame = vi.fn();
  const viewport = Object.assign(new EventTarget(), { innerWidth: 1080, cancelAnimationFrame,
    requestAnimationFrame: vi.fn((callback: () => void) => { runFrame = callback; return 3; }) });
  vi.stubGlobal('window', viewport);
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} });
  const layout = new EventTarget();
  let left = 286, width = 315;
  const style = { translate: '', maxWidth: '' };
  const panel = { style, closest: () => layout, getBoundingClientRect: () =>
    ({ left: left + (parseFloat(style.translate) || 0), width }) };
  const host = { querySelector: (selector: string) => selector.includes('dialog') ? panel : {} };
  let view: ReturnType<typeof create>;
  act(() => { view = create(h(HeaderPopoverBoundary, { children: 'menu' }), { createNodeMock: () => host }); });
  runFrame();
  viewport.innerWidth = 380;
  width = 0;
  viewport.dispatchEvent(new Event('resize'));
  left = 264;
  width = 315;
  runFrame();
  expect(panel.getBoundingClientRect().left + width).toBe(368);
  left = -56;
  layout.dispatchEvent(new Event('transitionend'));
  expect(panel.getBoundingClientRect().left).toBe(12);
  act(() => view.unmount());
  expect(cancelAnimationFrame).toHaveBeenCalledWith(3);
  expect(style.translate).toBe('');
});
