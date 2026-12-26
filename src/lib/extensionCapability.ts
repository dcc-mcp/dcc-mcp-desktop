/**
 * Pure projection helpers for CueMesh's five-state `effective_capability`
 * contract and `health_status` fields on `GET /api/v1/connections`.
 *
 * This module performs no I/O and mutates no shared runtime state. It strictly
 * separates `installed`, `loaded`, `effective`, and `provenCallable` so an
 * installed, enabled, or authorized extension is never reported as proven
 * callable without a scoped runtime receipt.
 */

import type {
  EffectiveCapabilityState,
  ExtensionBindingProjectionIndex,
  ExtensionCapabilityGates,
  ExtensionCapabilityLayers,
  ExtensionCapabilityProjection,
  ExtensionCapabilitySource,
  ExtensionHealthStatus,
  ExtensionInvalidReason,
  ExtensionReceiptProof,
  ExtensionRuntimeReceipt,
  ExtensionScope,
  ProjectExtensionCapabilityInput,
  ProjectMcpBindingOptions,
} from '../types/extensions';

const EFFECTIVE_CAPABILITY_STATES: ReadonlySet<string> = new Set<EffectiveCapabilityState>([
  'declared',
  'unsupported',
  'authorized',
  'callable',
  'disabled',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyTrimmed(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isSafeConnectionId(value: unknown): value is string {
  return (
    typeof value === 'string'
    && value.length > 0
    && value === value.trim()
    && value !== '.'
    && value !== '..'
    && !/\p{Cc}/u.test(value)
  );
}

/**
 * Parse a canonical CueMesh effective capability state.
 * Unknown values, mixed case, and non-strings return `undefined`.
 */
export function parseEffectiveCapability(value: unknown): EffectiveCapabilityState | undefined {
  if (typeof value !== 'string') return undefined;
  return EFFECTIVE_CAPABILITY_STATES.has(value)
    ? (value as EffectiveCapabilityState)
    : undefined;
}

/**
 * Normalize a reported `health_status` value without inventing callability
 * from unrelated statuses such as `ready`, `ok`, or `enabled`.
 */
export function normalizeExtensionHealthStatus(value: unknown): ExtensionHealthStatus {
  if (value === 'callable') return 'callable';
  if (value === 'unhealthy') return 'unhealthy';
  return 'unknown';
}

/**
 * Classify a declared binding using the exact CueMesh precedence:
 * `unsupported` > `disabled` > `callable` > `authorized` > `declared`.
 */
export function classifyEffectiveCapability(
  gates: ExtensionCapabilityGates,
): EffectiveCapabilityState {
  if (!gates.transportSupported) return 'unsupported';
  if (!gates.enabled) return 'disabled';
  if (gates.observedCallable) return 'callable';
  if (gates.connectable) return 'authorized';
  return 'declared';
}

function hasValidReceiptEvidence(receipt: ExtensionRuntimeReceipt): boolean {
  if (receipt.callCount !== undefined) {
    return Number.isInteger(receipt.callCount) && receipt.callCount >= 1;
  }
  return nonEmptyTrimmed(receipt.observedAt) !== undefined;
}

function receiptMatchesAgentAndPlugin(
  receipt: ExtensionRuntimeReceipt | null | undefined,
  scope: ExtensionScope,
): receipt is ExtensionRuntimeReceipt {
  if (!receipt || !isRecord(receipt)) return false;
  const agentId = nonEmptyTrimmed(scope.agentId);
  const pluginId = nonEmptyTrimmed(scope.pluginId);
  if (!agentId || !pluginId) return false;
  return receipt.agentId === agentId && receipt.pluginId === pluginId;
}

/**
 * Validate whether a runtime invocation receipt proves callability for the
 * exact `(agentId, pluginId, endpoint)` scope tuple and is not revoked.
 */
export function isValidRuntimeReceiptForScope(
  receipt: ExtensionRuntimeReceipt | null | undefined,
  scope: ExtensionScope,
): boolean {
  if (!receiptMatchesAgentAndPlugin(receipt, scope)) return false;
  if (receipt.revoked === true) return false;
  const expectedEndpoint = nonEmptyTrimmed(scope.endpoint);
  const receiptEndpoint = nonEmptyTrimmed(receipt.endpoint);
  if (!expectedEndpoint || !receiptEndpoint || expectedEndpoint !== receiptEndpoint) {
    return false;
  }
  return hasValidReceiptEvidence(receipt);
}

/**
 * Guard helper: returns `true` only when both the five-state classification is
 * `callable` and a scoped runtime receipt proved invocation.
 */
export function hasProvenCallable(layers: ExtensionCapabilityLayers): boolean {
  return layers.effective === 'callable' && layers.provenCallable === true;
}

function extractReceiptProof(receipt: ExtensionRuntimeReceipt): ExtensionReceiptProof {
  const proof: ExtensionReceiptProof = { endpoint: receipt.endpoint.trim() };
  if (receipt.callCount !== undefined) proof.callCount = receipt.callCount;
  const observedAt = nonEmptyTrimmed(receipt.observedAt);
  if (observedAt) proof.observedAt = observedAt;
  const source = nonEmptyTrimmed(receipt.source);
  if (source) proof.source = source;
  return proof;
}

function resolveHealthStatus(
  rawHealth: unknown,
  effective: EffectiveCapabilityState,
): ExtensionHealthStatus {
  const normalized = normalizeExtensionHealthStatus(rawHealth);
  if (normalized === 'unhealthy') return 'unhealthy';
  if (normalized === 'callable' && effective === 'callable') return 'callable';
  return 'unknown';
}

function validateConnection(
  connection: unknown,
  scope: ExtensionScope,
): {
  connectionId?: string;
  enabled?: boolean;
  effectiveCapability?: EffectiveCapabilityState;
  rawHealth?: unknown;
  invalidReason?: ExtensionInvalidReason;
} {
  if (connection === undefined || connection === null) return {};
  if (!isRecord(connection)) return { invalidReason: 'malformed_record' };
  if (connection.kind !== 'mcp_binding') return { invalidReason: 'malformed_record' };
  if (connection.agent_id !== scope.agentId) return { invalidReason: 'agent_mismatch' };
  if (connection.plugin_id !== scope.pluginId) return { invalidReason: 'plugin_mismatch' };
  if (!isSafeConnectionId(connection.id)) return { invalidReason: 'invalid_connection_id' };
  if (typeof connection.enabled !== 'boolean') return { invalidReason: 'malformed_record' };
  return {
    connectionId: connection.id,
    enabled: connection.enabled,
    effectiveCapability: parseEffectiveCapability(connection.effective_capability),
    rawHealth: connection.health_status,
  };
}

/**
 * Project a single extension into separated `installed`, `loaded`, `effective`,
 * and `provenCallable` layers without conflating catalog/enabled state with
 * observed callability.
 */
export function projectExtensionCapability(
  input: ProjectExtensionCapabilityInput,
): ExtensionCapabilityProjection {
  const { kind, id, scope, gates, receipt } = input;
  const installed = Boolean(input.installed);
  const loaded = Boolean(input.loaded);
  const conn = validateConnection(input.connection, scope);

  const scopedReceipt = receiptMatchesAgentAndPlugin(receipt, scope) ? receipt : undefined;
  const endpointMismatch = Boolean(
    scopedReceipt
    && nonEmptyTrimmed(scope.endpoint) !== nonEmptyTrimmed(scopedReceipt.endpoint),
  );
  const receiptValid = isValidRuntimeReceiptForScope(receipt, scope);
  const hadHistoricalObservation = Boolean(
    gates?.observedCallable
    || conn.effectiveCapability === 'callable'
    || (scopedReceipt && !endpointMismatch && hasValidReceiptEvidence(scopedReceipt)),
  );
  const revoked = Boolean(
    conn.enabled === false
    || conn.effectiveCapability === 'disabled'
    || gates?.enabled === false
    || scopedReceipt?.revoked === true,
  );

  let effective: EffectiveCapabilityState;
  let capabilitySource: ExtensionCapabilitySource;

  if (gates && !gates.transportSupported) {
    effective = 'unsupported';
    capabilitySource = 'gates';
  } else if (conn.effectiveCapability === 'unsupported') {
    effective = 'unsupported';
    capabilitySource = 'server_effective_capability';
  } else if (revoked) {
    effective = 'disabled';
    capabilitySource = conn.effectiveCapability === 'disabled'
      ? 'server_effective_capability'
      : gates?.enabled === false
        ? 'gates'
        : 'unconfirmed';
  } else if (conn.effectiveCapability !== undefined) {
    effective = conn.effectiveCapability;
    capabilitySource = 'server_effective_capability';
  } else if (gates && !conn.invalidReason) {
    effective = classifyEffectiveCapability(gates);
    capabilitySource = 'gates';
  } else {
    effective = 'declared';
    capabilitySource = 'unconfirmed';
  }

  const provenCallable = !conn.invalidReason && effective === 'callable' && receiptValid;

  let invalidReason: ExtensionInvalidReason | undefined = conn.invalidReason;
  if (!invalidReason) {
    if (effective === 'disabled' && hadHistoricalObservation) {
      invalidReason = 'revoked_after_observation';
    } else if (effective === 'callable' && !provenCallable) {
      invalidReason = endpointMismatch ? 'endpoint_mismatch' : 'missing_runtime_receipt';
    } else if (endpointMismatch && scopedReceipt) {
      invalidReason = 'endpoint_mismatch';
    }
  }

  const projection: ExtensionCapabilityProjection = {
    kind,
    id,
    scope,
    healthStatus: resolveHealthStatus(conn.rawHealth, effective),
    layers: {
      installed,
      loaded,
      effective,
      provenCallable,
    },
    revoked: effective === 'disabled' || revoked,
    capabilitySource,
  };

  if (conn.connectionId) projection.connectionId = conn.connectionId;
  if (provenCallable && scopedReceipt) projection.receiptProof = extractReceiptProof(scopedReceipt);
  if (invalidReason) projection.invalidReason = invalidReason;
  return projection;
}

function findMatchingReceipt(
  receipts: readonly ExtensionRuntimeReceipt[] | undefined,
  agentId: string,
  pluginId: string,
  endpoint: string | undefined,
): ExtensionRuntimeReceipt | undefined {
  if (!receipts || receipts.length === 0) return undefined;
  const scoped = receipts.filter((entry) => entry.agentId === agentId && entry.pluginId === pluginId);
  if (scoped.length === 0) return undefined;
  const revoked = scoped.find((entry) => (
    entry.revoked === true
    && (endpoint === undefined || nonEmptyTrimmed(entry.endpoint) === nonEmptyTrimmed(endpoint))
  ));
  if (revoked) return revoked;
  if (endpoint !== undefined) {
    const exact = scoped.find((entry) => nonEmptyTrimmed(entry.endpoint) === nonEmptyTrimmed(endpoint));
    if (exact) return exact;
  }
  return scoped[0];
}

/**
 * Consume a raw `GET /api/v1/connections` payload while preserving
 * `effective_capability` and `health_status` for the requested plugins.
 *
 * Fail-closed rules:
 * - Malformed payload returns an `error` and empty projections.
 * - Invalid IDs or non-boolean `enabled` mark the plugin `invalid`.
 * - Multiple enabled records or mixed enabled/disabled records for the same
 *   `(agentId, pluginId)` mark the plugin `ambiguous` with `provenCallable: false`.
 * - Disabled records remain visible as `effective: 'disabled'` and `revoked: true`.
 */
export function projectMcpBindingCapabilities(
  payload: unknown,
  agentId: string,
  pluginIds: readonly string[],
  options: ProjectMcpBindingOptions = {},
): ExtensionBindingProjectionIndex {
  const result: ExtensionBindingProjectionIndex = {
    ids: {},
    projections: {},
    ambiguous: [],
    invalid: [],
  };
  if (!isRecord(payload) || !Array.isArray(payload.connections)) {
    result.error = 'CueMesh returned an invalid connection list';
    return result;
  }

  const kind = options.kind ?? 'mcp';
  const requested = new Set(pluginIds);
  const grouped = new Map<string, Record<string, unknown>[]>();
  const invalid = new Set<string>();

  for (const value of payload.connections) {
    if (!isRecord(value)) continue;
    if (value.kind !== 'mcp_binding' || value.agent_id !== agentId) continue;
    if (typeof value.plugin_id !== 'string' || !requested.has(value.plugin_id)) continue;
    const pluginId = value.plugin_id;
    if (typeof value.enabled !== 'boolean' || !isSafeConnectionId(value.id)) {
      invalid.add(pluginId);
      continue;
    }
    const list = grouped.get(pluginId) ?? [];
    list.push(value);
    grouped.set(pluginId, list);
  }

  for (const pluginId of requested) {
    const endpoint = options.endpointsByPlugin?.[pluginId];
    const scope: ExtensionScope = endpoint ? { agentId, pluginId, endpoint } : { agentId, pluginId };
    const installed = options.installedIds?.has(pluginId) ?? false;
    const loaded = options.loadedIds?.has(pluginId) ?? false;
    const receipt = findMatchingReceipt(options.receipts, agentId, pluginId, endpoint);

    if (invalid.has(pluginId)) {
      result.invalid.push(pluginId);
      result.projections[pluginId] = {
        kind,
        id: pluginId,
        scope,
        healthStatus: 'unknown',
        layers: { installed, loaded, effective: 'declared', provenCallable: false },
        revoked: false,
        capabilitySource: 'unconfirmed',
        invalidReason: 'invalid_connection_id',
      };
      continue;
    }

    const records = grouped.get(pluginId) ?? [];
    const enabledRecords = records.filter((record) => record.enabled === true);
    const disabledRecords = records.filter((record) => record.enabled === false);

    if (enabledRecords.length > 1 || (enabledRecords.length >= 1 && disabledRecords.length >= 1)) {
      result.ambiguous.push(pluginId);
      result.projections[pluginId] = {
        kind,
        id: pluginId,
        scope,
        healthStatus: 'unknown',
        layers: { installed, loaded, effective: 'declared', provenCallable: false },
        revoked: false,
        capabilitySource: 'unconfirmed',
        invalidReason: 'ambiguous_connections',
        ambiguousConnectionIds: records.map((record) => String(record.id)),
      };
      continue;
    }

    if (enabledRecords.length === 1) {
      const record = enabledRecords[0];
      result.ids[pluginId] = String(record.id);
      result.projections[pluginId] = projectExtensionCapability({
        kind,
        id: pluginId,
        scope,
        installed,
        loaded,
        connection: record,
        receipt,
      });
      continue;
    }

    if (disabledRecords.length >= 1) {
      result.projections[pluginId] = projectExtensionCapability({
        kind,
        id: pluginId,
        scope,
        installed,
        loaded,
        connection: disabledRecords[0],
        receipt,
      });
      continue;
    }

    result.projections[pluginId] = projectExtensionCapability({
      kind,
      id: pluginId,
      scope,
      installed,
      loaded,
      receipt,
    });
  }

  return result;
}
