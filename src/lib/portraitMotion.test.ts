import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { AssistantAvatar } from '../components/AssistantAvatar';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WORKBENCH_PREFS } from './companionPreferences';
import { PORTRAIT_MOTION_KEY, readPortraitMotion, setPortraitMotion } from './portraitMotion';
import { PortraitMotionControl } from '../windows/main/settings/PortraitMotionControl';
import en from '../locales/en-US.json';

afterEach(() => {
  vi.unstubAllGlobals();
});

function storage() {
  const values = new Map([[WORKBENCH_PREFS, '{"skin":"chick","workspaceMode":"codex-dots"}']]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  return values;
}

describe('DCC Buddy assistant motion preference', () => {
  it('follows the system on first use or corrupt data and persists only explicit choices', async () => {
    const values = storage();
    expect(readPortraitMotion()).toBe('system');
    expect(values.has(PORTRAIT_MOTION_KEY)).toBe(false);
    for (const invalid of ['true', '1', 'ON', 'auto', '']) {
      values.set(PORTRAIT_MOTION_KEY, invalid);
      expect(readPortraitMotion()).toBe('system');
    }
    for (const choice of ['on', 'off', 'system'] as const) {
      setPortraitMotion(choice);
      vi.resetModules();
      expect((await import('./portraitMotion')).readPortraitMotion()).toBe(choice);
      expect(values.get(WORKBENCH_PREFS)).toBe('{"skin":"chick","workspaceMode":"codex-dots"}');
    }
  });

  it('can opt in under reduced motion, stop immediately and resume following the system', async () => {
    const values = storage();
    const i18n = createInstance();
    await i18n.init({ lng: 'en-US', resources: { 'en-US': { translation: en } } });
    const reduced = Object.assign(new EventTarget(), { matches: true });
    const requests: string[] = [];
    const schedule = vi.fn(() => 1);
    const cancel = vi.fn();
    const view = {
      matchMedia: vi.fn(() => reduced),
      navigator: {}, requestAnimationFrame: schedule, cancelAnimationFrame: cancel,
      IntersectionObserver: class {
        callback: IntersectionObserverCallback;
        constructor(callback: IntersectionObserverCallback) { this.callback = callback; }
        observe() { this.callback([{ isIntersecting: true, intersectionRatio: 1 } as IntersectionObserverEntry], null!); }
        disconnect() {}
      },
    };
    const canvas = {
      ownerDocument: Object.assign(new EventTarget(), { defaultView: view, hidden: false }),
      dataset: {}, getContext: () => ({ clearRect() {} }),
    };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('Image', class {
      src = '';
      naturalWidth = 1536;
      naturalHeight = 1280;
      async decode() { requests.push(this.src); }
    });
    let tree: ReturnType<typeof create>;
    try {
      await act(async () => {
        tree = create(createElement(I18nextProvider, { i18n },
          createElement(PortraitMotionControl),
          createElement(AssistantAvatar, { skin: 'chick', animate: true, state: 'speaking' }),
          createElement(AssistantAvatar, { skin: 'fold', animate: true, history: true }),
          createElement(AssistantAvatar, { skin: 'classic' }),
        ), { createNodeMock: (node: { type: string }) => node.type === 'canvas' ? canvas : null });
      });
      const choose = (value: string) => act(async () => {
        tree.root.findByProps({ type: 'radio', value }).props.onChange();
      });
      expect(requests).toEqual([]);
      expect(schedule).not.toHaveBeenCalled();
      await choose('on');
      expect(values.get(PORTRAIT_MOTION_KEY)).toBe('on');
      expect(requests).toEqual(['/branding/portraits/motion/chick/speaking.webp']);
      expect(schedule).toHaveBeenCalledTimes(1);
      expect(tree.root.findAllByType('canvas')).toHaveLength(1);
      await choose('off');
      expect(cancel).toHaveBeenCalledWith(1);
      expect(tree.root.findAllByType('canvas')).toHaveLength(0);
      await choose('system');
      expect(schedule).toHaveBeenCalledTimes(1);
      expect(reduced.matches).toBe(true);
      reduced.matches = false;
      await act(async () => { reduced.dispatchEvent(new Event('change')); });
      expect(schedule).toHaveBeenCalledTimes(2);
      values.set(PORTRAIT_MOTION_KEY, 'off');
      await act(async () => { window.dispatchEvent(Object.assign(new Event('storage'), { key: PORTRAIT_MOTION_KEY })); });
      expect(tree.root.findAllByType('canvas')).toHaveLength(0);
      expect(values.get(WORKBENCH_PREFS)).toBe('{"skin":"chick","workspaceMode":"codex-dots"}');
    } finally {
      await act(async () => tree?.unmount());
    }
  });

  it('supports a session-only choice when storage is unavailable', async () => {
    vi.resetModules();
    const settings = await import('./portraitMotion');
    vi.stubGlobal('localStorage', {
      getItem() { throw new Error('denied'); },
      setItem() { throw new Error('denied'); },
    });
    expect(settings.readPortraitMotion()).toBe('system');
    settings.setPortraitMotion('on');
    expect(settings.readPortraitMotion()).toBe('on');
    vi.resetModules();
    expect((await import('./portraitMotion')).readPortraitMotion()).toBe('system');
  });
});
