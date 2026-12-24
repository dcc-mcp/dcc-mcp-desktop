import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import PetApp from './PetApp';

const bridge = vi.hoisted(() => ({ receive: vi.fn(), dispose: vi.fn() }));
vi.mock('../../api/workbenchCommands', () => ({
  subscribeBuddyEvents: async (callback: typeof bridge.receive) => {
    bridge.receive = callback;
    return bridge.dispose;
  },
  emitBuddyEvent: vi.fn(),
}));
vi.mock('../../api/cuemeshClient', () => ({ cuemeshClient: { getRuntimeConfig: async () => null } }));

it('pauses the pet player for low battery, reduced motion and yield, and rejects stale activity', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
  const battery = Object.assign(new EventTarget(), { level: 0.2, charging: false });
  const reduced = Object.assign(new EventTarget(), { matches: false });
  const schedule = vi.fn(() => 1);
  const cancel = vi.fn();
  const view = {
    navigator: { getBattery: async () => battery },
    matchMedia: () => reduced,
    requestAnimationFrame: schedule, cancelAnimationFrame: cancel,
    IntersectionObserver: class {
      constructor(private notify: (items: unknown[]) => void) {}
      observe() { this.notify([{ isIntersecting: true, intersectionRatio: 1 }]); }
      disconnect() {}
    },
  };
  const canvas = {
    dataset: {}, ownerDocument: Object.assign(new EventTarget(), { defaultView: view, hidden: false }),
    getContext: () => ({ clearRect() {} }),
  };
  const decoded: string[] = [];
  vi.stubGlobal('Image', class {
    src = '';
    naturalWidth = 1536;
    naturalHeight = 1280;
    async decode() { decoded.push(this.src); }
  });
  let tree: ReturnType<typeof create>;
  const event = async (value: unknown) => act(async () => { bridge.receive(value); });
  try {
    await act(async () => {
      tree = create(createElement(PetApp), { createNodeMock: (n: { type: string }) => n.type === 'canvas' ? canvas : null });
    });
    expect(tree.root.findByType('img').props.src).toContain('/branding/voxy/fold/idle.svg');
    expect(tree.root.findAllByProps({ className: 'dc-persona dcc-persona-css-motion' })).toHaveLength(1);
    await event({ type: 'assistant_changed', revision: 4, appearance: { skin: 'fold', state: 'cua' } });
    expect(tree.root.findByType('img').props.src).toBe('/branding/voxy/fold/work.svg');
    await event({ type: 'assistant_changed', revision: 3, appearance: { skin: 'classic', state: 'mcp' } });
    expect(tree.root.findByType('img').props.src).toBe('/branding/voxy/fold/work.svg');
    await event({ type: 'assistant_changed', revision: 5, appearance: { skin: 'fold', state: 'waiting' } });
    expect(tree.root.findByType('img').props.src).toBe('/branding/voxy/fold/look.svg');
    await event({ type: 'yield_overlay', ttl_ms: 500 });
    expect(tree.root.findAllByProps({ className: 'dc-persona dcc-persona-css-motion' })).toHaveLength(0);
    await event({ type: 'yield_overlay', ttl_ms: 800 });
    act(() => { vi.advanceTimersByTime(510); });
    expect(tree.root.findAllByProps({ className: 'dc-persona dcc-persona-css-motion' })).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(tree.root.findAllByProps({ className: 'dc-persona dcc-persona-css-motion' })).toHaveLength(1);
  } finally {
    await act(async () => { tree?.unmount(); });
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
  expect(bridge.dispose).toHaveBeenCalledOnce();
});
