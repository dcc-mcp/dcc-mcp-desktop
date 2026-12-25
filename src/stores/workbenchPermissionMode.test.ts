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
  it('loads persisted mode and defaults to auto on missing or invalid storage', () => {
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => JSON.stringify({ permissionMode: 'approval' })),
    });
    expect(loadWorkbenchPermissionMode()).toBe('approval');

    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key: string) => (key === WORKBENCH_PREFS ? JSON.stringify({ permissionMode: 'other' }) : null)),
    });
    expect(loadWorkbenchPermissionMode()).toBe('auto');

    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => '{bad json'),
    });
    expect(loadWorkbenchPermissionMode()).toBe('auto');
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
