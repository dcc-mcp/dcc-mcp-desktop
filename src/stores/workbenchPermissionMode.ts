const PREFS_KEY = 'dcc_buddy_workbench_prefs_v2';

export type ComposerPermissionMode = 'auto' | 'approval';

/** Read the composer's persisted permission mode without pulling in the workbench store. */
export function loadWorkbenchPermissionMode(): ComposerPermissionMode {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    const mode = raw ? (JSON.parse(raw) as { permissionMode?: unknown }).permissionMode : null;
    return mode === 'approval' ? 'approval' : 'auto';
  } catch {
    return 'auto';
  }
}
