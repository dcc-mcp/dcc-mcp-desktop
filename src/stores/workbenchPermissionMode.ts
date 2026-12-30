import { WORKBENCH_PREFS } from '../lib/companionPreferences';

export type ComposerPermissionMode = 'auto' | 'approval';

export const WORKBENCH_PERMISSION_MODE_EVENT = 'dcc-buddy:permission-mode';
const listeners = new Set<(mode: ComposerPermissionMode) => void>();

/**
 * Read the composer's persisted permission mode without coupling to the
 * workbench store. `storage` events only fire in other windows, so mode
 * changes are broadcast in-window through `notifyWorkbenchPermissionMode`.
 */
export function loadWorkbenchPermissionMode(): ComposerPermissionMode {
  return readPermissionPreference() ?? 'approval';
}

/** Missing preferences allow negotiation. Unreadable or malformed preferences stay interactive. */
export function readPermissionPreference(): ComposerPermissionMode | undefined {
  try {
    const raw = localStorage.getItem(WORKBENCH_PREFS);
    if (raw === null) return undefined;
    const prefs = JSON.parse(raw);
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return 'approval';
    const mode = prefs.permissionMode;
    if (mode === undefined || mode === 'inherit') return undefined;
    return mode === 'auto' ? 'auto' : 'approval';
  } catch {
    return 'approval';
  }
}

export function subscribeWorkbenchPermissionMode(
  listener: (mode: ComposerPermissionMode) => void,
): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyWorkbenchPermissionMode(mode: ComposerPermissionMode): void {
  for (const listener of listeners) listener(mode);
  try {
    window.dispatchEvent(new CustomEvent(WORKBENCH_PERMISSION_MODE_EVENT, { detail: mode }));
  } catch {
    // Non-browser test contexts have no window event target; in-process listeners still fire.
  }
}
