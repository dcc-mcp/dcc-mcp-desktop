// CueMesh deserializes RunOptions with deny_unknown_fields. Server capabilities are
// discovered from /api/v1/runtime; desktop-only preferences must never reach a turn.
export interface CueMeshRunCapabilities {
  persistent: boolean;
}

export type CueMeshRuntimeCapabilitiesSource = {
  run_options?: Record<string, unknown> | null;
  capabilities?: Record<string, unknown> | null;
  features?: Record<string, unknown> | null;
};

const scalarOptions = [
  'model',
  'effort',
  'tier',
  'permission_mode',
] as const;

/** Resolve the continuous-execution wire policy from runtime capabilities. */
export function resolveRunCapabilities(
  runtime?: CueMeshRuntimeCapabilitiesSource | null,
): CueMeshRunCapabilities {
  const options = runtime?.run_options;
  const capability =
    options?.persistent ??
    runtime?.capabilities?.persistent ??
    runtime?.features?.persistent;
  return { persistent: capability === true };
}

/** Preserve permission rules and cancellation; only forward supported options. */
export function cueMeshRunOptions(
  source?: Readonly<Record<string, unknown>>,
  capabilities: CueMeshRunCapabilities = { persistent: false },
): Record<string, string | string[] | boolean> {
  const wire: Record<string, string | string[] | boolean> = {};
  if (!source) return wire;
  for (const key of scalarOptions) {
    const value = source[key];
    if (value == null) continue;
    if (typeof value !== 'string') throw new RunInputError('options.' + key);
    const text = value.trim();
    if (text && !(key === 'model' && text === 'default')) wire[key] = text;
  }
  const skills = source.skill_ids;
  if (skills != null) {
    if (!Array.isArray(skills) || skills.some(id => typeof id !== 'string' || !id.trim())) {
      throw new RunInputError('options.skill_ids');
    }
    if (skills.length) wire.skill_ids = skills;
  }
  if (capabilities.persistent && source.persistent != null) {
    if (typeof source.persistent !== 'boolean') throw new RunInputError('options.persistent');
    if (source.persistent) wire.persistent = true;
  }
  return wire;
}

/** Explain the effective policy to the user without claiming unsupported behavior. */
export function describeRunPolicy(
  persistentMode: boolean,
  capabilities: CueMeshRunCapabilities,
): 'active' | 'unsupported' | 'standard' {
  if (!persistentMode) return 'standard';
  return capabilities.persistent ? 'active' : 'unsupported';
}

const runFields = new Set([
  'content', 'context', 'source', 'lane', 'parent_run_id', 'dcc_lock', 'note', 'mode', 'options',
  ...[
    ...scalarOptions,
    'skill_ids',
    'orchestration',
    'mobile_emulator',
    'persistent',
  ].map(key => 'options.' + key),
]);

// Only field identifiers from the known schema may reach a turn, telemetry or a toast.
function rejectedField(value: unknown, depth = 0): string | undefined {
  if (depth > 3 || !value) return;
  if (typeof value === 'string') {
    const path = value.match(/(?:^|[\s:.])(options\.[a-z_]+|[a-z_]+)(?::|$)/)?.[1];
    if (path && runFields.has(path)) return path;
    const fields = value.replace(/[\[\]"\\]/g, ' ').match(/options\.[a-z_]+/g);
    if (fields) {
      for (const field of fields) {
        if (runFields.has(field)) return field;
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    const joined = value.filter(part => typeof part === 'string' && part !== 'body').join('.');
    if (runFields.has(joined)) return joined;
    for (const item of value.slice(0, 8)) {
      const found = rejectedField(item, depth + 1);
      if (found) return found;
    }
    return;
  }
  if (typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const found = rejectedField(record[key], depth + 1);
    if (found) return found;
  }
  return;
}

export class RunInputError extends Error {
  constructor(field?: string, serverRejected = false) {
    const reason = serverRejected ? 'CueMesh HTTP 422' : 'Invalid run input';
    super(field && runFields.has(field) ? reason + ' (' + field + ')' : reason);
    this.name = 'RunInputError';
  }

  static async fromResponse(response: Response) {
    const text = (await response.text().catch(() => '')).slice(0, 4096);
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    let detail: unknown = text;
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        detail = JSON.parse(text.slice(firstBrace, lastBrace + 1));
      } catch {
        // Axum JSON extraction errors are plain text.
      }
    }
    return new RunInputError(rejectedField(detail), true);
  }
}
