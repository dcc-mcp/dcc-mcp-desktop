import type { SessionModelCatalog } from '../types/workbench';

export type PermissionMode = 'auto' | 'approval';

/**
 * Options sent with a CueMesh run.
 *
 * The model, effort and tier are always forwarded: the catalog can come from
 * Studio Bridge (`run_options`), from live ACP options, or from a static list,
 * and the turn must still honour the user's pick in every one of those cases.
 */
export interface RunOptions {
  model?: string;
  effort?: string;
  tier?: string;
  permission_mode?: PermissionMode;
  persistent?: boolean;
  [key: string]: unknown;
}

export interface RunOptionsInput {
  modelCatalog: Pick<
    SessionModelCatalog,
    'currentModel' | 'currentEffort' | 'currentTier'
  >;
  permissionMode?: PermissionMode;
  persistentMode?: boolean;
}

export function buildRunOptions({
  modelCatalog,
  permissionMode,
  persistentMode,
}: RunOptionsInput): RunOptions {
  const options: RunOptions = {};

  const model = modelCatalog.currentModel?.trim();
  if (model) options.model = model;

  const effort = modelCatalog.currentEffort?.trim();
  if (effort) options.effort = effort;

  const tier = modelCatalog.currentTier?.trim();
  if (tier) options.tier = tier;

  if (permissionMode) options.permission_mode = permissionMode;
  if (persistentMode) options.persistent = true;

  return options;
}

/** True when the options carry anything worth sending. */
export function hasRunOptions(options: RunOptions): boolean {
  return Object.keys(options).length > 0;
}
