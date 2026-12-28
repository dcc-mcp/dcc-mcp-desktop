import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { useConversationScroll } from './useConversationScroll';

it('keeps the visible turn anchored through a prepend, simultaneous stream growth and approvals', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let moved = 0;
  const scroll = Object.assign(new EventTarget(), {
    scrollTop: 0, scrollHeight: 2400, clientHeight: 500, clientWidth: 620,
    getBoundingClientRect: () => ({ top: 48 }),
    querySelectorAll: () => [{
      dataset: { turnAnchor: 'r1' },
      getBoundingClientRect: () => ({ top: 138 + moved - scroll.scrollTop, bottom: 380 + moved - scroll.scrollTop }),
    }],
  });
  let resize = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  function Fixture({ id, first, count, length, approvals, loading }: {
    id: string; first: string; count: number; length: number; approvals: number; loading: boolean;
  }) {
    const { scrollRef, contentRef, beforePrepend } =
      useConversationScroll(id, first, count, length, approvals, loading);
    return h('div', { ref: scrollRef }, h('section', { ref: contentRef }), h('button', { onClick: beforePrepend }));
  }
  let tree: ReturnType<typeof create>;
  const props = { id: 's', first: 'r1', count: 10, length: 4, approvals: 0, loading: false };
  const render = () => h(Fixture, props);
  try {
    act(() => {
      tree = create(render(), { createNodeMock: (node: { type: string }) => node.type === 'div' ? scroll : {} });
    });
    expect(scroll.scrollTop).toBe(2400);
    scroll.scrollTop = 100;
    scroll.dispatchEvent(new Event('scroll'));
    for (const [width, offset] of [[420, 260], [520, 110], [420, 260], [620, 0]]) {
      scroll.clientWidth = width;
      moved = offset;
      resize();
      expect(scroll.scrollTop).toBe(100 + offset);
      scroll.dispatchEvent(new Event('scroll'));
    }
    act(() => tree.root.findByType('button').props.onClick());
    props.loading = true;
    act(() => tree.update(render()));
    moved = 800;
    scroll.scrollHeight += moved + 320;
    Object.assign(props, { first: 'older', count: 35, loading: false, length: 90 });
    act(() => tree.update(render()));
    expect(scroll.scrollTop).toBe(900);
    Object.assign(props, { length: 1000, count: 36, approvals: 1 });
    act(() => tree.update(render()));
    resize();
    expect(scroll.scrollTop).toBe(900);
    scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight;
    scroll.dispatchEvent(new Event('scroll'));
    scroll.scrollHeight += 100;
    resize();
    expect(scroll.scrollTop).toBe(scroll.scrollHeight);
    // An empty page or a failed fetch leaves first/count unchanged.
    for (const atBottom of [false, true]) {
      scroll.scrollTop = 100;
      scroll.dispatchEvent(new Event('scroll'));
      act(() => tree.root.findByType('button').props.onClick());
      props.loading = true;
      act(() => tree.update(render()));
      const position = atBottom ? scroll.scrollHeight - scroll.clientHeight : 200;
      scroll.scrollTop = position;
      scroll.dispatchEvent(new Event('scroll'));
      props.loading = false;
      act(() => tree.update(render()));
      props.length++;
      props.approvals++;
      scroll.scrollHeight += 150;
      act(() => tree.update(render()));
      expect(scroll.scrollTop).toBe(atBottom ? scroll.scrollHeight : position);
      scroll.scrollHeight += 100;
      resize();
      expect(scroll.scrollTop).toBe(atBottom ? scroll.scrollHeight : position);
    }
    scroll.scrollTop = 10;
    scroll.dispatchEvent(new Event('scroll'));
    props.id = 'another';
    act(() => tree.update(render()));
    expect(scroll.scrollTop).toBe(scroll.scrollHeight);
  } finally {
    act(() => tree?.unmount());
    vi.unstubAllGlobals();
  }
});

it('holds the clicked disclosure in view during a stream and follows again at the bottom', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let frame = () => {};
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => { frame = fn; return 9; });
  const cancelFrame = vi.fn();
  vi.stubGlobal('cancelAnimationFrame', cancelFrame);
  let resize = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  let offset = 1100;
  const scroll = Object.assign(new EventTarget(), {
    scrollTop: 0, scrollHeight: 1400, clientHeight: 480, clientWidth: 380,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ top: 30 }),
    closest: (selector: string) => selector.includes('[data-output-toggle]') ? {
      getBoundingClientRect: (): { top: number } => ({ top: offset - scroll.scrollTop }),
    } : null,
    contains: () => true,
  });
  function Fixture({ id, length }: { id: string; length: number }) {
    const { scrollRef } = useConversationScroll(id, 'one', 1, length, 0, false);
    return h('div', { ref: scrollRef });
  }
  let view!: ReturnType<typeof create>;
  try {
    act(() => { view = create(h(Fixture, { id: 'a', length: 2 }), { createNodeMock: () => scroll }); });
    scroll.scrollTop = 920;
    scroll.dispatchEvent(new Event('scroll'));
    scroll.dispatchEvent(new Event('click'));
    scroll.scrollHeight += 890;
    offset += 30;
    resize();
    expect(scroll.scrollTop).toBe(920);
    frame();
    expect(scroll.scrollTop).toBe(950);
    act(() => view.update(h(Fixture, { id: 'a', length: 3 })));
    expect(scroll.scrollTop).toBe(950);
    scroll.dispatchEvent(new Event('click'));
    scroll.scrollHeight = 1430;
    frame();
    scroll.scrollHeight += 22;
    resize();
    expect(scroll.scrollTop).toBe(scroll.scrollHeight);
    scroll.dispatchEvent(new Event('click'));
    act(() => view.update(h(Fixture, { id: 'b', length: 4 })));
    frame();
    offset += 100;
    resize();
    expect(scroll.scrollTop).toBe(scroll.scrollHeight);
    scroll.dispatchEvent(new Event('click'));
    scroll.dispatchEvent(new Event('click'));
    expect(cancelFrame).toHaveBeenCalledOnce();
  } finally {
    act(() => view?.unmount());
    vi.unstubAllGlobals();
  }
  expect(cancelFrame).toHaveBeenCalledTimes(2);
});

it('falls back to height delta when prepend has no visible anchor and ignores repeated prepend or non-toggle clicks', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const scroll = Object.assign(new EventTarget(), {
    scrollTop: 120, scrollHeight: 800, clientHeight: 400, clientWidth: 600,
    getBoundingClientRect: () => ({ top: 40 }),
    querySelectorAll: () => [{
      dataset: { turnAnchor: 'gone' },
      getBoundingClientRect: () => ({ top: 0, bottom: 20 }),
    }],
    closest: () => null,
    contains: () => true,
  });
  function Fixture({ first, count, loading }: { first: string; count: number; loading: boolean }) {
    const { scrollRef, beforePrepend } = useConversationScroll('s', first, count, 10, 0, loading);
    return h('div', { ref: scrollRef }, h('button', { onClick: beforePrepend }));
  }
  let view!: ReturnType<typeof create>;
  try {
    act(() => {
      view = create(h(Fixture, { first: 'r1', count: 10, loading: false }), { createNodeMock: () => scroll });
    });
    scroll.scrollTop = 100;
    scroll.dispatchEvent(new Event('scroll'));
    // Second beforePrepend while pending is a no-op; non-toggle click while pending is ignored.
    act(() => {
      view.root.findByType('button').props.onClick();
      view.root.findByType('button').props.onClick();
    });
    scroll.dispatchEvent(new Event('click'));
    scroll.scrollHeight = 1100;
    act(() => { view.update(h(Fixture, { first: 'r0', count: 12, loading: false })); });
    expect(scroll.scrollTop).toBe(400);
    // Non-toggle click when not pending is ignored.
    scroll.dispatchEvent(new Event('click'));
  } finally {
    act(() => view?.unmount());
    vi.unstubAllGlobals();
  }
});
