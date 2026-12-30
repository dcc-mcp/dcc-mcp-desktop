import type { CueMeshClient } from './cuemeshClient';
import { SessionPolicyError } from './sessionPolicy';
import type { SessionModelCatalog } from '../types/workbench';

export type ChoiceKind = 'model' | 'effort';
export interface SessionSelection {
  kind: ChoiceKind;
  value: string;
  expectedModel: string;
  expectedEffort: string | null;
  expectedRevision: number;
}

/** Selection IDs come from the exact session. Callers cannot submit arbitrary ACP config keys. */
export function sessionChoiceId(catalog: SessionModelCatalog, kind: ChoiceKind, value: string) {
  if (catalog.source !== 'acp_options' || !catalog.sessionManaged || catalog.unconfirmed || catalog.refreshing ||
      (kind !== 'model' && kind !== 'effort')) return;
  const model = kind === 'model';
  const id = model ? catalog.modelConfigId : catalog.effortConfigId;
  const choices = model ? catalog.models : catalog.efforts;
  if (!id || /(?:permission|approval|sandbox|^mode$)/i.test(id) ||
      (model ? catalog.modelReadOnly : catalog.effortReadOnly) ||
      choices.filter(item => item.value === value && !item.disabled).length !== 1) return;
  return id;
}

export function confirmsSessionChoice(
  before: SessionModelCatalog, after: SessionModelCatalog, kind: ChoiceKind,
  configId: string, value: string, resolvedDefault: boolean,
) {
  if (after.unconfirmed || after.refreshing || !after.sessionManaged ||
      !after.models.some(option => option.value === after.currentModel && !option.disabled)) return false;
  if (kind === 'model') return after.modelConfigId === configId && after.currentModel === value;
  return after.currentModel === before.currentModel && after.effortConfigId === configId &&
    (after.currentEffort === value || (value === 'enabled' && resolvedDefault)) &&
    after.efforts.some(option => option.value === after.currentEffort && !option.disabled);
}

export function validateSelection(client: CueMeshClient, agent: string, session: string,
  catalog: SessionModelCatalog, selection: SessionSelection) {
  if (!client.isCurrentModelCatalog(catalog, agent, session)) throw new SessionPolicyError('stale');
  if (!selection || typeof selection.value !== 'string' || !selection.value ||
      (selection.kind !== 'model' && selection.kind !== 'effort')) throw new SessionPolicyError('invalid');
  if (selection.expectedModel !== catalog.currentModel ||
      selection.expectedEffort !== (catalog.currentEffort || null)) throw new SessionPolicyError('conflict');
  const id = sessionChoiceId(catalog, selection.kind, selection.value);
  if (!id) throw new SessionPolicyError('unsupported');
  return id;
}
