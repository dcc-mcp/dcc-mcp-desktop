import { engineRunOptions, type EngineRunOptions } from './engineOptions';

// CueMesh deserializes RunOptions with deny_unknown_fields. Server capabilities are
// discovered from /api/v1/runtime; desktop-only preferences such as orchestration
// and emulator settings must stay out of this object.
export interface CueMeshRunCapabilities {
  persistent: boolean;
}

export type CueMeshRuntimeCapabilitiesSource = {
  run_options?: Record<string, unknown> | null;
  capabilities?: Record<string, unknown> | null;
  features?: Record<string, unknown> | null;
};

const scalarOptions = ['model', 'effort', 'tier', 'permission_mode'] as const;
type StandardOptions = Partial<Record<typeof scalarOptions[number], string>> & {
  skill_ids?: string[];
  persistent?: boolean;
};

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
  owner?: { agentId?: string; sessionId?: string },
): EngineRunOptions | StandardOptions {
  const wire: StandardOptions = {};
  if (!source) return wire;
  if ('execution' in source) return engineRunOptions(source, owner);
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
  ...[...scalarOptions, 'skill_ids', 'orchestration', 'mobile_emulator', 'persistent'].map(key => 'options.' + key),
]);

// Only field identifiers from the known schema may reach a turn, telemetry or a toast.
// Both framework rejection text and JSON detail objects can echo private input.
function rejectedField(value: unknown, depth = 0): string | undefined {
  if (depth > 3 || !value) return;
  if (typeof value === 'string') {
    const path = value.match(/(?:^|:\s+)(options\.[a-z_]+|[a-z_]+)(?::|$)/)?.[1];
    if (path && runFields.has(path)) return path;
    return;
  }
  if (Array.isArray(value)) return rejectedField(value[0], depth + 1);
  if (typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.loc)) {
    const path = record.loc.filter(part => typeof part === 'string' && part !== 'body').join('.');
    if (runFields.has(path)) return path;
  }
  return rejectedField(record.field, depth + 1) ?? rejectedField(record.detail, depth + 1)
    ?? rejectedField(record.error, depth + 1) ?? rejectedField(record.message, depth + 1);
}

/** An explicit refusal to admit a new turn, distinct from a lost execution receipt. */
export class RunAdmissionDenied extends Error {
  constructor(readonly status: 401 | 403) {
    super('CueMesh HTTP ' + status);
    this.name = 'RunAdmissionDenied';
  }
}

export class RunInputError extends Error {
  constructor(field?: string, serverRejected = false) {
    const reason = serverRejected ? 'CueMesh HTTP 422' : 'Invalid run input';
    super(field && runFields.has(field) ? reason + ' (' + field + ')' : reason);
    this.name = 'RunInputError';
  }

  static async fromResponse(response: Response) {
    const text = (await response.text().catch(() => '')).slice(0, 4096);
    let detail: unknown = text;
    try {
      detail = JSON.parse(text);
    } catch {
      // Axum JSON extraction errors are plain text.
    }
    return new RunInputError(rejectedField(detail), true);
  }
}
