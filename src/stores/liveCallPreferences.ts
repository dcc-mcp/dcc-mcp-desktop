import {
  getCueMeshLiveConfig, patchCueMeshLiveConfig, withLiveDeadline,
  type CueMeshLiveApprovalConfig, type CueMeshLiveConfig,
} from '../api/liveCallClient';
import { validCallModel } from './liveCallModels';

export interface CallPreferences {
  voice_model: string;
  voice: string;
  execution_model: string;
  execution_effort: string;
  approval: CueMeshLiveApprovalConfig;
}

const fields = ['voice_model', 'voice', 'execution_model', 'execution_effort'] as const;
const unavailable = () => new Error('Unconfirmed call settings');

function preferences(config: CueMeshLiveConfig): CallPreferences {
  const approval = config?.approval;
  if (!approval || !['ui', 'voice', 'auto'].includes(approval.mode) ||
      !['none', 'read', 'write'].includes(approval.voice_max_risk) ||
      !Array.isArray(approval.always_ui) || !approval.always_ui.every(value => typeof value === 'string') ||
      fields.some(field => config[field] != null && typeof config[field] !== 'string')) throw unavailable();
  return {
    voice_model: config.voice_model?.trim() || '',
    voice: config.voice?.trim() || 'juniper',
    execution_model: config.execution_model?.trim() || '',
    execution_effort: config.execution_effort?.trim() || '',
    approval,
  };
}

function sameApproval(a: CueMeshLiveApprovalConfig, b: CueMeshLiveApprovalConfig) {
  return a.mode === b.mode && a.voice_max_risk === b.voice_max_risk &&
    a.always_ui.length === b.always_ui.length && a.always_ui.every((name, i) => name === b.always_ui[i]);
}

export function changedCallPreferences(before: CallPreferences, next: CallPreferences) {
  return fields.some(field => before[field] !== next[field].trim()) || !sameApproval(before.approval, next.approval);
}

export async function readCallPreferences() {
  return preferences(await withLiveDeadline(getCueMeshLiveConfig(), 8000));
}

/** A successful PATCH alone cannot establish persistence. Only compare edited
 * fields so a voice change neither requests owner-only execution permissions
 * nor overwrites independent approval settings. */
export async function saveCallPreferences(before: CallPreferences, next: CallPreferences, current: () => boolean) {
  const changed = fields.filter(field => before[field] !== next[field].trim());
  const approvalChanged = !sameApproval(before.approval, next.approval);
  if (!current() || (!changed.length && !approvalChanged)) throw unavailable();
  const matches = (actual: CallPreferences, expected: CallPreferences) =>
    changed.every(field => actual[field] === expected[field].trim()) &&
    (!approvalChanged || sameApproval(actual.approval, expected.approval));

  // The client serializes this as JSON. Undefined omits approval entirely.
  const patch: CueMeshLiveConfig = { approval: approvalChanged ? next.approval : undefined };
  for (const field of changed) {
    const value = next[field].trim();
    if (value && !validCallModel(value)) throw unavailable();
    patch[field] = value || null;
  }
  const latest = await readCallPreferences();
  if (!current() || !matches(latest, before)) throw unavailable();
  const receipt = preferences(await withLiveDeadline(patchCueMeshLiveConfig(patch), 8000));
  if (!current() || !matches(receipt, next)) throw unavailable();
  const saved = await readCallPreferences();
  if (!current() || !matches(saved, next)) throw unavailable();
  return saved;
}
