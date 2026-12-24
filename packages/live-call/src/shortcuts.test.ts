import { describe, expect, it } from 'vitest';
import {
  CALL_SHORTCUTS,
  formatShortcut,
  hintFor,
  matchesBinding,
  resolveCallShortcut,
} from './shortcuts';

describe('call shortcuts', () => {
  it('uses the same bindings as OpenMausBot', () => {
    expect(CALL_SHORTCUTS.mute).toEqual({ key: 'm', ctrlOrMeta: true, shift: true });
    expect(CALL_SHORTCUTS.hangUp).toEqual({ key: 'h', ctrlOrMeta: true, shift: true });
  });

  it('resolves mute and hang up', () => {
    expect(resolveCallShortcut({ key: 'm', ctrlKey: true, shiftKey: true })).toBe('mute');
    expect(resolveCallShortcut({ key: 'M', metaKey: true, shiftKey: true })).toBe('mute');
    expect(resolveCallShortcut({ key: 'h', ctrlKey: true, shiftKey: true })).toBe('hangUp');
  });

  it('ignores plain letters so typing still works', () => {
    expect(resolveCallShortcut({ key: 'm' })).toBeNull();
    expect(resolveCallShortcut({ key: 'h' })).toBeNull();
  });

  it('ignores the same key without shift or with extra modifiers', () => {
    expect(resolveCallShortcut({ key: 'm', ctrlKey: true })).toBeNull();
    expect(resolveCallShortcut({ key: 'm', ctrlKey: true, shiftKey: true, altKey: true })).toBeNull();
  });

  it('formats hints per platform', () => {
    expect(hintFor('mute', false)).toEqual({ text: 'Ctrl+Shift+M', aria: 'Control+Shift+M' });
    expect(hintFor('hangUp', false)).toEqual({ text: 'Ctrl+Shift+H', aria: 'Control+Shift+H' });
    expect(hintFor('mute', true)).toEqual({ text: '⌘⇧M', aria: 'Meta+Shift+M' });
  });

  it('keeps aria and text in sync for every binding', () => {
    for (const binding of Object.values(CALL_SHORTCUTS)) {
      expect(formatShortcut(binding, true).aria.startsWith('Meta+')).toBe(true);
      expect(formatShortcut(binding, false).aria.startsWith('Control+')).toBe(true);
      expect(formatShortcut(binding, false).text.startsWith('Ctrl+')).toBe(true);
    }
  });

  it('matches are case insensitive on the key', () => {
    expect(matchesBinding({ key: 'M', ctrlKey: true, shiftKey: true }, CALL_SHORTCUTS.mute)).toBe(true);
    expect(matchesBinding({ key: 'm', metaKey: true, shiftKey: true }, CALL_SHORTCUTS.mute)).toBe(true);
  });
});
