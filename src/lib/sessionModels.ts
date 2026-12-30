import type { CueMeshRuntimeEntry, ModelOptionItem, SessionModelCatalog } from '../types/workbench';

type Row = Record<string, unknown>;
const record = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' &&
  value.length > 0 && value.length <= 256 && value === value.trim() && !/[\p{Cc}\p{Cs}]/u.test(value);
const disabled = (row: Row) => row.disabled === true || row.available === false || row.readOnly === true;

/** A session-owned runtime never consumes a machine-wide or another provider's model list. */
export function usesSessionModels(agent: string, runtime?: CueMeshRuntimeEntry) {
  const entry = runtime?.entrypoints?.acp;
  if (entry?.controls?.model === 'run_options') return false;
  if (entry?.controls?.model && ['session_options', 'session_discovery'].includes(entry.controls.model)) return true;
  if (entry?.protocol && ['claude-cli', 'pi-rpc'].includes(entry.protocol)) return false;
  if (entry?.protocol && ['codex-app-server', 'acp', 'workbuddy-http-acp'].includes(entry.protocol)) return true;
  return ['codex', 'workbuddy', 'workbuddy-code', 'workbuddy-acp', 'codebuddy', 'antigravity', 'cursor'].includes(agent);
}

export function unavailableSessionModels(): SessionModelCatalog {
  return { source: 'default', sessionManaged: true, unconfirmed: true, models: [], currentModel: '',
    efforts: [], currentEffort: '', tiers: [], currentTier: '' };
}

/** Invalid or duplicated identifiers must not become writable choices. */
function choices(raw: unknown, effort: boolean): ModelOptionItem[] {
  const result: ModelOptionItem[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(raw)) return result;
  for (const group of raw) {
    if (!record(group)) continue;
    for (const choice of Array.isArray(group.options) ? group.options : [group]) {
      if (!record(choice) || !text(choice.value)) continue;
      if (seen.has(choice.value)) return [];
      seen.add(choice.value);
      const locked = disabled(group) || disabled(choice);
      if (effort && locked) continue;
      const label = choice.name ?? choice.label;
      result.push({ value: choice.value, label: text(label) ? label : choice.value,
        ...(locked && { disabled: true }) });
    }
  }
  return result;
}

/** CueMesh returns a complete snapshot. A model change may remove or replace its entire effort scale. */
export function sessionModelCatalog(
  payload: unknown, session: string, agent: string, runtime?: CueMeshRuntimeEntry,
): SessionModelCatalog | null {
  if (runtime && (runtime.agent_id !== agent || runtime.access_mode === 'disabled' ||
      runtime.entrypoints?.acp?.configured === false)) return null;
  if (!record(payload) || !Array.isArray(payload.configOptions) ||
      [payload.sessionId, payload.session_id].some(id => id !== undefined && id !== session) ||
      [payload.agentId, payload.agent_id].some(id => id !== undefined && id !== agent)) return null;
  const rows = payload.configOptions.filter(record);
  function read(category: 'model' | 'thought_level') {
    const matching = rows.filter(row => row.category === category);
    const row = matching[0];
    if (matching.length !== 1 || !text(row.id) || !text(row.currentValue) ||
        (row.type !== undefined && row.type !== 'select') ||
        rows.filter(other => other.id === row.id).length !== 1) return;
    const options = choices(row.options, category === 'thought_level');
    if (!options.some(option => option.value === row.currentValue)) return;
    return { id: row.id, current: row.currentValue, options, readOnly: disabled(row) };
  }
  const model = read('model');
  if (!model) return null;
  const controls = runtime?.entrypoints?.acp?.controls;
  const effort = !controls || ['session_options', 'session_discovery'].includes(controls.effort ?? '')
    ? read('thought_level') : undefined;
  return {
    source: 'acp_options', sessionManaged: true,
    models: model.options, currentModel: model.current, modelConfigId: model.id,
    ...(model.readOnly && { modelReadOnly: true }),
    efforts: effort?.options ?? [], currentEffort: effort?.current ?? '',
    ...(effort && { effortConfigId: effort.id }),
    ...(effort?.readOnly && { effortReadOnly: true }),
    tiers: ['standard'], currentTier: 'standard',
  };
}
