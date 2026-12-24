/**
 * Keyboard shortcuts for a live call.
 *
 * The bindings intentionally match OpenMausBot's call UI (`Ctrl/⌘+Shift+M` to
 * mute, `Ctrl/⌘+Shift+H` to hang up) so muscle memory carries across tools.
 * Matching is a pure function so it can be tested without a DOM.
 */

export type CallAction = 'mute' | 'hangUp';

export interface KeyBinding {
  key: string;
  ctrlOrMeta: boolean;
  shift: boolean;
  alt?: boolean;
}

export const CALL_SHORTCUTS: Record<CallAction, KeyBinding> = {
  mute: { key: 'm', ctrlOrMeta: true, shift: true },
  hangUp: { key: 'h', ctrlOrMeta: true, shift: true },
};

export interface ShortcutHint {
  /** Human text for tooltips, already platform-specific. */
  text: string;
  /** Value for `aria-keyshortcuts`. */
  aria: string;
}

const isMacPlatform = (): boolean =>
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

export function formatShortcut(binding: KeyBinding, mac = isMacPlatform()): ShortcutHint {
  const key = binding.key.toUpperCase();
  const shift = binding.shift ? 'Shift+' : '';
  const alt = binding.alt ? 'Alt+' : '';
  if (mac) {
    return {
      text: `⌘${binding.shift ? '⇧' : ''}${binding.alt ? '⌥' : ''}${key}`,
      aria: `Meta+${shift}${alt}${key}`,
    };
  }
  return {
    text: `Ctrl+${shift}${alt}${key}`,
    aria: `Control+${shift}${alt}${key}`,
  };
}

export function hintFor(action: CallAction, mac?: boolean): ShortcutHint {
  return formatShortcut(CALL_SHORTCUTS[action], mac);
}

export interface ShortcutEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

export function matchesBinding(event: ShortcutEventLike, binding: KeyBinding): boolean {
  if (event.key.toLowerCase() !== binding.key) return false;
  if (Boolean(binding.shift) !== Boolean(event.shiftKey)) return false;
  if (Boolean(binding.alt) !== Boolean(event.altKey)) return false;
  const ctrlOrMeta = Boolean(event.ctrlKey || event.metaKey);
  return binding.ctrlOrMeta === ctrlOrMeta;
}

/** Resolve which call action (if any) a keydown represents. */
export function resolveCallShortcut(event: ShortcutEventLike): CallAction | null {
  for (const action of Object.keys(CALL_SHORTCUTS) as CallAction[]) {
    if (matchesBinding(event, CALL_SHORTCUTS[action])) return action;
  }
  return null;
}
