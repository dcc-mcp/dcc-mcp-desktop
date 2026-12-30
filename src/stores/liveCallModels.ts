import type { CueMeshLiveConfig } from '../api/liveCallClient';
import { isIncompatibleModelBackendPair } from '../lib/modelCompatibility';
import type { ModelOptionItem } from '../types/workbench';

export interface DialModels {
  /** Omitted for explicit API callers. Null means a session-only ACP picker. */
  callModels?: readonly ModelOptionItem[] | null;
  model?: string | null;
  modelLabel?: string | null;
  effort?: string | null;
  voice?: string | null;
  voiceModel?: string | null;
}

export interface ResumeModel {
  model: string;
  configured: string | null;
  composer: string | null;
}

const encoder = new TextEncoder();

export function validCallModel(value: string) {
  return typeof value === 'string' && !!value && value.trim() === value &&
    !/[\p{Cc}\p{Cs}]/u.test(value) && encoder.encode(value).length <= 128;
}

export function callModelChoices(models: readonly ModelOptionItem[], backend?: string) {
  const seen = new Set<string>();
  return models.flatMap(({ value, label }) => {
    if (!validCallModel(value) || seen.has(value)) return [];
    seen.add(value);
    return [{ value, label: label?.trim() || value, disabled: isIncompatibleModelBackendPair(value, backend) }];
  });
}

function namedModel(raw?: string | null) {
  const value = raw?.trim();
  return value && value.toLowerCase() !== 'default' && validCallModel(value) ? value : null;
}

/** A chat selection is the fallback for calls. Direct, explicitly supplied
 * models keep their existing precedence over the account's call defaults. */
export function dialModels(options: DialModels, config?: CueMeshLiveConfig | null, resume?: ResumeModel) {
  const configured = namedModel(config?.execution_model);
  const dedicated = configured && options.callModels?.find(choice => choice.value === configured);
  const explicit = options.callModels === undefined;
  const sessionOnly = options.callModels === null;
  const fallback = namedModel(options.model);
  // Reconnecting the same conversation can retain a temporary live pick. An
  // edited default, changed composer or missing offer invalidates that pick.
  const resumed = resume && resume.configured === configured && resume.composer === fallback
    ? options.callModels?.find(choice => choice.value === resume.model) : undefined;
  const selected = resumed ?? dedicated;
  const model = sessionOnly ? null : selected?.value ?? fallback ?? (explicit ? configured : null);
  const label = selected?.label || (model && model === fallback && options.modelLabel?.trim()) || model;
  const savedEffort = config?.execution_effort?.trim();
  const effort = sessionOnly ? null : explicit
    ? options.effort?.trim() || savedEffort || null
    : ((!configured || dedicated) && savedEffort) || options.effort?.trim() || null;
  return {
    model, label, effort, configured, composer: fallback,
    voice: options.voice?.trim() || config?.voice?.trim() || null,
    voiceModel: namedModel(options.voiceModel) ?? namedModel(config?.voice_model),
  };
}
