import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { useConversationScroll } from './useConversationScroll';

it('keeps the visible turn anchored through a prepend, simultaneous stream growth and approvals', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let moved = 0;
  const scroll = Object.assign(new EventTarget(), {
    scrollTop: 0, scrollHeight: 2400, clientHeight: 500,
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
