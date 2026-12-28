import { afterEach, describe, expect, it, vi } from 'vitest';
import { WORKBENCH_PREFS } from '../lib/companionPreferences';
import {
  WORKBENCH_PERMISSION_MODE_EVENT,
  loadWorkbenchPermissionMode,
  notifyWorkbenchPermissionMode,
  subscribeWorkbenchPermissionMode,
} from './workbenchPermissionMode';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('workbenchPermissionMode', () => {
  it('preserves explicit preferences and defaults to Ask without rewriting storage', () => {
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => JSON.stringify({ permissionMode: 'approval' })),
    });
    expect(loadWorkbenchPermissionMode()).toBe('approval');

    const setItem = vi.fn();
    for (const raw of [null, '{bad json', '{"permissionMode":"other"}', '{"permissionMode":"auto"}']) {
      vi.stubGlobal('localStorage', { setItem, getItem: (key: string) => key === WORKBENCH_PREFS ? raw : null });
      expect(loadWorkbenchPermissionMode()).toBe(raw?.includes('"auto"') ? 'auto' : 'approval');
    }
    expect(setItem).not.toHaveBeenCalled();
  });

  it('notifies subscribers, dispatches window event, and supports unsubscribe', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeWorkbenchPermissionMode(listener);
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { dispatchEvent });

    notifyWorkbenchPermissionMode('approval');
    expect(listener).toHaveBeenCalledWith('approval');
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    const event = dispatchEvent.mock.calls[0]?.[0] as CustomEvent;
    expect(event.type).toBe(WORKBENCH_PERMISSION_MODE_EVENT);
    expect(event.detail).toBe('approval');

    unsubscribe();
    notifyWorkbenchPermissionMode('auto');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('still notifies in-process subscribers when window event dispatch is unavailable', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeWorkbenchPermissionMode(listener);
    vi.stubGlobal('window', undefined);

    notifyWorkbenchPermissionMode('approval');
    expect(listener).toHaveBeenCalledWith('approval');
    unsubscribe();
  });
});
