import type {
  ModelPreferenceScope,
  ModelPreferenceValues,
  SessionModelCatalog,
} from '../types/workbench';

const STORAGE_PREFIX = 'dcc_buddy_model_pref_v1';
const LEGACY_MODEL_PREFIX = 'dcc_selected_model_';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function storage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function encodeScopePart(value: string | null | undefined): string {
  const part = typeof value === 'string' ? value.trim() : '';
  if (!part) return '-';
  // A literal dash must not share the encoding used for an absent part.
  if (part === '-') return '%2D';
  let encoded = part.replaceAll('%', '%25').replaceAll('::', '%3A%3A');
  // Escape boundary colons so a trailing colon in one part cannot combine
  // with the "::" separator and a leading colon in the next part.
  if (encoded.startsWith(':')) encoded = `%3A${encoded.slice(1)}`;
  if (encoded.endsWith(':')) encoded = `${encoded.slice(0, -1)}%3A`;
  return encoded;
}

function scopedKey(scope: ModelPreferenceScope): string {
  const parts = [scope.userId, scope.endpoint, scope.backend, scope.agentId, scope.sessionId]
    .map(encodeScopePart);
  return [STORAGE_PREFIX, ...parts].join('::');
}

function legacyKeys(scope: ModelPreferenceScope): string[] {
  const keys: string[] = [];
  const backend = scope.backend?.trim();
  const agentId = scope.agentId?.trim();
  const sessionId = scope.sessionId?.trim();
  if (sessionId && agentId) keys.push(`${LEGACY_MODEL_PREFIX}${sessionId}:${agentId}`);
  if (sessionId) keys.push(`${LEGACY_MODEL_PREFIX}${sessionId}`);
  if (agentId) keys.push(`${LEGACY_MODEL_PREFIX}${agentId}`);
  if (backend) keys.push(`${LEGACY_MODEL_PREFIX}${backend}`);
  return keys;
}

function isNonSensitiveText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 200 &&
    /^[a-zA-Z0-9_.:/@\[\]-]+$/.test(value) && !value.startsWith('-')
  );
}

function readValues(store: StorageLike, key: string): ModelPreferenceValues | null {
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const savedAt = typeof parsed.savedAt === 'number' ? parsed.savedAt : 0;
    if (!Number.isFinite(savedAt) || savedAt <= 0 || savedAt > Date.now() + 60_000) return null;
    return {
      model: isNonSensitiveText(parsed.model) ? parsed.model : undefined,
      effort: isNonSensitiveText(parsed.effort) ? parsed.effort : undefined,
      tier: isNonSensitiveText(parsed.tier) ? parsed.tier : undefined,
      savedAt,
    };
  } catch {
    return null;
  }
}

function readLegacyModel(store: StorageLike, scope: ModelPreferenceScope): string | undefined {
  for (const key of legacyKeys(scope)) {
    try {
      const value = store.getItem(key);
      if (isNonSensitiveText(value)) return value;
    } catch {
      // Continue with the next legacy key.
    }
  }
  return undefined;
}

export function loadModelPreference(scope: ModelPreferenceScope): ModelPreferenceValues | null {
  const store = storage();
  if (!store) return null;
  const key = scopedKey(scope);
  const current = readValues(store, key);
  if (current) return current;
  // An existing but invalid session entry cannot establish a preference.
  // Let the live catalog/profile decide instead of resurrecting a legacy value.
  try {
    if (store.getItem(key) !== null) return null;
  } catch {
    return null;
  }
  if (scope.sessionId) {
    const defaults = readValues(store, scopedKey({ ...scope, sessionId: undefined }));
    if (defaults) return defaults;
  }
  // Old keys were never tied to a remote account or a service address.
  if (scope.userId !== 'local' || !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(scope.endpoint || '')) return null;
  const model = readLegacyModel(store, scope);
  return model ? { model, savedAt: 0 } : null;
}

export function saveModelPreference(
  scope: ModelPreferenceScope,
  values: Pick<ModelPreferenceValues, 'model' | 'effort' | 'tier'>,
  target: 'agent' | 'session' = 'agent',
): void {
  // A session ACP write conveys no choice for new conversations.
  if (target === 'session' && !scope.sessionId?.trim()) return;
  const store = storage();
  if (!store) return;
  const savedAt = Date.now();
  const next: ModelPreferenceValues = {
    model: isNonSensitiveText(values.model) ? values.model : undefined,
    effort: isNonSensitiveText(values.effort) ? values.effort : undefined,
    tier: isNonSensitiveText(values.tier) ? values.tier : undefined,
    savedAt,
  };
  try {
    const serialized = JSON.stringify(next);
    store.setItem(scopedKey(scope), serialized);
    if (target === 'agent' && scope.sessionId) {
      store.setItem(scopedKey({ ...scope, sessionId: undefined }), serialized);
    }
  } catch {
    // Ignore storage failures; in-memory state remains authoritative.
  }
}

export function resolvePreferenceValues(
  preference: ModelPreferenceValues | null,
  catalog: SessionModelCatalog,
): { model: string; effort: string; tier: string } {
  const hasValue = (items: ReadonlyArray<{ value: string }>, value?: string) =>
    Boolean(value && items.some((item) => item.value === value));
  return {
    model: hasValue(catalog.models, preference?.model)
      ? preference!.model!
      : catalog.currentModel || catalog.models[0]?.value || 'default',
    effort: hasValue(catalog.efforts, preference?.effort)
      ? preference!.effort!
      : catalog.currentEffort || catalog.efforts[0]?.value || 'medium',
    tier: hasValue(catalog.tiers.map((value) => ({ value })), preference?.tier)
      ? preference!.tier!
      : catalog.currentTier || catalog.tiers[0] || 'standard',
  };
}
