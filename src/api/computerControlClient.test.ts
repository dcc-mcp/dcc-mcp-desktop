import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMPUTER_CONTROL_SETTINGS,
  appKey,
  isAppAllowed,
  withAppAllowed,
} from './computerControlClient';

describe('computer control settings', () => {
  it('defaults everything to off', () => {
    const s = DEFAULT_COMPUTER_CONTROL_SETTINGS;
    expect(s.general_enabled).toBe(false);
    expect(s.chrome.enabled).toBe(false);
    expect(s.edge.enabled).toBe(false);
    expect(s.allowed_apps).toEqual([]);
  });

  it('keys apps by lower-cased path, falling back to name', () => {
    expect(appKey('Blender', 'C:\\B\\Blender.exe')).toBe('c:\\b\\blender.exe');
    expect(appKey(' Blender ', null)).toBe('blender');
    expect(appKey('Blender', '  ')).toBe('blender');
  });

  it('allows and revokes apps without duplicates', () => {
    const app = { name: 'Blender', path: 'C:\\B\\blender.exe' };
    const once = withAppAllowed(DEFAULT_COMPUTER_CONTROL_SETTINGS, app, true);
    const twice = withAppAllowed(once, { ...app, path: 'c:\\b\\BLENDER.EXE' }, true);
    expect(twice.allowed_apps).toHaveLength(1);
    expect(isAppAllowed(twice, { id: appKey(app.name, app.path) })).toBe(true);
    expect(withAppAllowed(twice, app, false).allowed_apps).toEqual([]);
  });

  it('does not mutate the previous settings', () => {
    const next = withAppAllowed(DEFAULT_COMPUTER_CONTROL_SETTINGS, { name: 'A', path: null }, true);
    expect(DEFAULT_COMPUTER_CONTROL_SETTINGS.allowed_apps).toEqual([]);
    expect(next).not.toBe(DEFAULT_COMPUTER_CONTROL_SETTINGS);
  });
});
