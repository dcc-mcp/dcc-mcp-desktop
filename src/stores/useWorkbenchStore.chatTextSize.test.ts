import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WORKBENCH_PREFS } from '../lib/companionPreferences';

function storageWith(prefs: object) {
  const cache = new Map([[WORKBENCH_PREFS, JSON.stringify(prefs)]]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => cache.get(key) ?? null,
    setItem: (key: string, value: string) => { cache.set(key, value); },
    removeItem: (key: string) => { cache.delete(key); },
  });
  return cache;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('desktop conversation text size preference', () => {
  // Module cold-start cost is setup, not a preference operation. Prepare the default case once.
  beforeAll(async () => {
    storageWith({});
    await import('./useWorkbenchStore');
  }, 60000);

  it.each([
    [undefined, 'standard'],
    ['invalid', 'standard'],
    ['compact', 'compact'],
    ['standard', 'standard'],
    ['comfortable', 'comfortable'],
  ])('restores %s as %s', async (saved, expected) => {
    storageWith({ chatTextSize: saved });
    const { useWorkbenchStore } = await import('./useWorkbenchStore');
    expect(useWorkbenchStore.getState().chatTextSize).toBe(expected);
  });

  it('updates immediately, persists without changing font, and resets to standard', async () => {
    const cache = storageWith({ chatFont: 'crisp-medium', brightness: 1 });
    const { useWorkbenchStore } = await import('./useWorkbenchStore');
    const store = useWorkbenchStore;
    const changed = vi.fn();
    const unsubscribe = store.subscribe(changed);
    try {
      store.getState().setChatTextSize('compact');
      expect(store.getState().chatTextSize).toBe('compact');
      expect(changed).toHaveBeenCalledTimes(1);
      expect(JSON.parse(cache.get(WORKBENCH_PREFS)!)).toMatchObject({
        chatTextSize: 'compact', chatFont: 'crisp-medium', brightness: 1,
      });
      store.getState().setChatTextSize('comfortable');
      expect(store.getState().chatTextSize).toBe('comfortable');
      expect(JSON.parse(cache.get(WORKBENCH_PREFS)!).chatTextSize).toBe('comfortable');
      store.getState().setChatTextSize('standard');
      expect(store.getState().chatTextSize).toBe('standard');
      expect(JSON.parse(cache.get(WORKBENCH_PREFS)!)).toMatchObject({
        chatTextSize: 'standard', chatFont: 'crisp-medium', brightness: 1,
      });
      vi.resetModules();
      const { useWorkbenchStore: reloaded } = await import('./useWorkbenchStore');
      expect(reloaded.getState()).toMatchObject({ chatTextSize: 'standard', chatFont: 'crisp-medium' });
    } finally {
      unsubscribe();
    }
  });
});
