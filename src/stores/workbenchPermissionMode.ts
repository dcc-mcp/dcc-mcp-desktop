import { WORKBENCH_PREFS } from '../lib/companionPreferences';

export type ComposerPermissionMode = 'auto' | 'approval';

/**
 * Read the composer's persisted permission mode without coupling to the
 * workbench store. CueMeshView subscribes to `storage` events so mode toggles
 * in the main workbench take effect before the next prompt.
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
