import type { SessionModelCatalog } from '../types/workbench';
import type { EmulatorPrefs } from './emulatorPrefs';
import type { OrchestrationPolicy } from './orchestrationPolicy';

export type PermissionMode = 'auto' | 'approval';

/** The legacy UI value "auto" must never request a provider's unrestricted mode. */
export function localPermissionMode(mode: PermissionMode): 'approval' | 'workspace-write' {
  return mode === 'auto' ? 'workspace-write' : 'approval';
}

/**
 * Options sent with a CueMesh run.
 *
 * Session-managed providers already have a confirmed model and effort in CueMesh.
 * Sending them as run overrides can override that choice or be rejected by the adapter.
 */
export interface RunOptions {
  skill_ids?: string[];
  model?: string;
  effort?: string;
  tier?: string;
  permission_mode?: ReturnType<typeof localPermissionMode>;
  persistent?: boolean;
  orchestration?: {
    max_nesting_depth: number;
    auto_close_completed_workers: boolean;
    allow_coordinator_approval: boolean;
  };
  mobile_emulator?: {
    enabled: boolean;
    sdk_path?: string;
    default_device: EmulatorPrefs['defaultDevice'];
  };
  [key: string]: unknown;
}

export interface RunOptionsInput {
  modelCatalog: Pick<SessionModelCatalog, 'currentModel' | 'currentEffort' | 'currentTier' | 'sessionManaged'>;
  permissionMode?: PermissionMode;
  persistentMode?: boolean;
  orchestrationPolicy?: OrchestrationPolicy;
  emulatorPrefs?: EmulatorPrefs;
}

/** Only a confirmed choice or a default published for this agent may consume a draft. */
export function resolveDispatchCatalog(
  catalog: SessionModelCatalog,
  profileModel?: string | null,
): SessionModelCatalog | null {
  if (catalog.unconfirmed) return null;
  const value = catalog.currentModel?.trim();
  const offers = (model: string) => catalog.models.some(entry => entry.value === model && !entry.disabled);
  if (value && offers(value) && (value !== 'default' || catalog.source !== 'default')) {
    return catalog;
  }
  const fallback = profileModel?.trim();
  if (!catalog.sessionManaged && fallback && fallback !== 'default' && (catalog.source === 'default' || offers(fallback))) {
    return { ...catalog, currentModel: fallback };
  }
  return null;
}

export function buildRunOptions({
  modelCatalog,
  permissionMode,
  persistentMode,
  orchestrationPolicy,
  emulatorPrefs,
}: RunOptionsInput): RunOptions {
  const options: RunOptions = {};

  if (!modelCatalog.sessionManaged) {
    const model = modelCatalog.currentModel?.trim();
    if (model && model !== 'default') options.model = model;
    const effort = modelCatalog.currentEffort?.trim();
    if (effort) options.effort = effort;
    const tier = modelCatalog.currentTier?.trim();
    if (tier) options.tier = tier;
  }

  if (permissionMode) options.permission_mode = localPermissionMode(permissionMode);
  if (persistentMode) options.persistent = true;

  if (orchestrationPolicy) {
    options.orchestration = {
      max_nesting_depth: orchestrationPolicy.maxNestingDepth,
      auto_close_completed_workers: orchestrationPolicy.autoCloseCompletedWorkers,
      allow_coordinator_approval: orchestrationPolicy.allowCoordinatorApproval,
    };
  }

  if (emulatorPrefs) {
    options.mobile_emulator = {
      enabled: emulatorPrefs.enabled,
      ...(emulatorPrefs.sdkPath.trim() ? { sdk_path: emulatorPrefs.sdkPath.trim() } : {}),
      default_device: emulatorPrefs.defaultDevice,
    };
  }

  return options;
}

/** True when the options carry anything worth sending. */
export function hasRunOptions(options: RunOptions): boolean {
  return Object.keys(options).length > 0;
}
