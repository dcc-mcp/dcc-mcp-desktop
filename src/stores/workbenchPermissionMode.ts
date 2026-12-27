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
  try {
    const raw = localStorage.getItem(WORKBENCH_PREFS);
    const mode = raw ? (JSON.parse(raw) as { permissionMode?: unknown }).permissionMode : null;
    return mode === 'approval' ? 'approval' : 'auto';
  } catch {
    return 'auto';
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
