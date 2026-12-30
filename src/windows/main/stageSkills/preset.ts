import { pinKey, pinLimit, readPins, type Phase, type SkillPin, type SkillStatus } from './rules.js';

/** A recommendation is data. It carries neither a grant nor a source of instructions. */
export const presetFormat = 'dcc-buddy/skill-shortcuts/v1';
export const presetBytes = 16 * 1024;
export type Destination = Pick<SkillPin, 'host' | 'phase' | 'agentId'>;
export type ShortcutsPreset = {
  format: typeof presetFormat;
  host: string;
  phase: Phase;
  items: Array<Pick<SkillPin, 'skillId' | 'group'>>;
};

function fields(value: unknown, keys: string): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === keys;
}

/** Export the selected stage only. Re-project even if the caller supplied extra fields. */
export function exportPreset(pins: readonly SkillPin[], target: Destination): ShortcutsPreset | undefined {
  const { agentId, host, phase } = target;
  const items = readPins(pins).filter(pin => pin.agentId === agentId && pin.host === host && pin.phase === phase)
    .map(({ skillId, group }) => ({ skillId, group }));
  return items.length ? { format: presetFormat, host, phase, items } : undefined;
}

export function parsePreset(text: string): ShortcutsPreset | undefined {
  if (typeof text !== 'string' || !text || text.length > presetBytes ||
      new TextEncoder().encode(text).byteLength > presetBytes) return;
  let input: unknown;
  try { input = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return; }
  if (!fields(input, 'format,host,items,phase') || input.format !== presetFormat ||
      !Array.isArray(input.items) || input.items.length < 1 || input.items.length > pinLimit ||
      !input.items.every(item => fields(item, 'group,skillId'))) return;
  const validated = readPins(input.items.map(item => ({
    agentId: 'preset', host: input.host, phase: input.phase, skillId: item.skillId, group: item.group,
  })));
  if (validated.length !== input.items.length) return;
  return exportPreset(validated, validated[0]);
}

/** A preview must match the explicit editor selection. Re-run before applying. */
export function planPreset(preset: ShortcutsPreset, target: Destination, existing: readonly SkillPin[],
  status: (id: string) => SkillStatus | 'missing') {
  if (target.host !== preset.host || target.phase !== preset.phase) return { kind: 'context' } as const;
  const pins = readPins(preset.items.map(({ skillId, group }) => ({
    agentId: target.agentId, host: target.host, phase: target.phase, skillId, group,
  })));
  if (!pins.length || pins.length !== preset.items.length) return { kind: 'invalid' } as const;
  const known = new Set(existing.map(pinKey));
  const rows = pins.map(pin => ({ pin, state: known.has(pinKey(pin)) ? 'existing' as const : status(pin.skillId) }));
  // A template must never turn a disabled entry into an enabled one. Deferred references
  // remain invisible until the live catalog independently verifies them.
  const additions = rows.filter(row => row.state !== 'disabled' && row.state !== 'existing').map(row => row.pin);
  return { kind: 'preview', rows, additions, exceedsLimit: existing.length + additions.length > pinLimit } as const;
}
