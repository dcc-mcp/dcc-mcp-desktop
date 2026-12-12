import { isVoxySkin, type VoxySkin } from '../types/workbench';

export const WORKBENCH_PREFS = 'dcc_buddy_workbench_prefs_v2';
const LEGACY_PREFS = 'dcc_buddy_workbench_prefs_v1';

/** Migrate only the selected skin. Never copy credentials or overwrite unrelated choices. */
export function readCompanionSkin(migrate = false, fallback: VoxySkin = 'classic'): VoxySkin {
  try {
    const raw = localStorage.getItem(WORKBENCH_PREFS);
    const prefs = raw ? JSON.parse(raw) : {};
    if (!prefs || Array.isArray(prefs) || typeof prefs !== 'object') return fallback;
    if (isVoxySkin(prefs.skin)) return prefs.skin;
    const legacy = localStorage.getItem(LEGACY_PREFS);
    const skin = legacy && JSON.parse(legacy)?.skin;
    if (isVoxySkin(skin)) {
      try {
        if (migrate) localStorage.setItem(WORKBENCH_PREFS, JSON.stringify({ ...prefs, skin }));
      } catch {
        // A read-only host can still display the user's choice.
      }
      return skin;
    }
  } catch {
    // Storage is optional in embedded hosts.
  }
  return fallback;
}
