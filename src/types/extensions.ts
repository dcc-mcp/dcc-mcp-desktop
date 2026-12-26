/**
 * Transport-neutral extension capability types for unified Skill, Plugin, and
 * MCP server management.
 *
 * This module defines pure data contracts aligned with CueMesh's five-state
 * `effective_capability` model (`declared`, `unsupported`, `authorized`,
 * `callable`, `disabled`) while keeping four lifecycle layers strictly
 * separated:
 *
 * - `installed`: present in disk/registry metadata
 * - `loaded`: loaded into the current host/session runtime
 * - `effective`: five-state capability classification with revocation precedence
 * - `provenCallable`: backed by a real runtime receipt scoped to
 *   `(agentId, pluginId, endpoint)`
 *
 * Defining these types does not modify any shared runtime contract or claim
 * live callability on Desktop or external hosts.
 */

export type ExtensionKind = 'skill' | 'plugin' | 'mcp';

/** Canonical five-state model emitted by CueMesh `GET /api/v1/connections`. */
export type EffectiveCapabilityState =
  | 'declared'
  | 'unsupported'
  | 'authorized'
  | 'callable'
  | 'disabled';

/** Coarse health status normalized for extension projections. */
export type ExtensionHealthStatus = 'callable' | 'unknown' | 'unhealthy';

/** Exact scope tuple binding an extension capability and revocation state. */
export interface ExtensionScope {
  agentId: string;
  pluginId: string;
  endpoint?: string | null;
  runtime?: string | null;
  host?: string | null;
  workspaceId?: string | null;
}

/**
 * Four independent gates matching CueMesh's capability classifier.
 * Precedence: unsupported > disabled > callable > authorized > declared.
 */
export interface ExtensionCapabilityGates {
  transportSupported: boolean;
  enabled: boolean;
  connectable: boolean;
  observedCallable: boolean;
}

/**
 * Additive shape of an `mcp_binding` entry returned by CueMesh
 * `GET /api/v1/connections`.
 */
export interface ExtensionConnectionRecord {
  id: string;
  kind: 'mcp_binding';
  agent_id: string;
  plugin_id: string;
  name?: string | null;
  enabled: boolean;
  effective_capability?: EffectiveCapabilityState | string | null;
  health_status?: string | null;
}

/**
 * Runtime invocation receipt proving an observed call reached the provider
 * for an exact `(agentId, pluginId, endpoint)` scope.
 */
export interface ExtensionRuntimeReceipt {
  agentId: string;
  pluginId: string;
  endpoint: string;
  callCount?: number;
  observedAt?: string;
  revoked?: boolean;
  source?: string;
}

/** Four strictly separated extension readiness layers. */
export interface ExtensionCapabilityLayers {
  installed: boolean;
  loaded: boolean;
  effective: EffectiveCapabilityState;
  provenCallable: boolean;
}

export type ExtensionCapabilitySource =
  | 'server_effective_capability'
  | 'gates'
  | 'unconfirmed';

export type ExtensionInvalidReason =
  | 'invalid_connection_id'
  | 'ambiguous_connections'
  | 'malformed_record'
  | 'agent_mismatch'
  | 'plugin_mismatch'
  | 'endpoint_mismatch'
  | 'revoked_after_observation'
  | 'missing_runtime_receipt';

export interface ExtensionReceiptProof {
  endpoint: string;
  callCount?: number;
  observedAt?: string;
  source?: string;
}

export interface ExtensionCapabilityProjection {
  kind: ExtensionKind;
  id: string;
  scope: ExtensionScope;
  connectionId?: string;
  healthStatus: ExtensionHealthStatus;
  layers: ExtensionCapabilityLayers;
  revoked: boolean;
  capabilitySource: ExtensionCapabilitySource;
  receiptProof?: ExtensionReceiptProof;
  invalidReason?: ExtensionInvalidReason;
  ambiguousConnectionIds?: string[];
}

export interface ProjectExtensionCapabilityInput {
  kind: ExtensionKind;
  id: string;
  scope: ExtensionScope;
  installed?: boolean;
  loaded?: boolean;
  connection?: unknown;
  gates?: ExtensionCapabilityGates | null;
  receipt?: ExtensionRuntimeReceipt | null;
}

export interface ProjectMcpBindingOptions {
  kind?: ExtensionKind;
  endpointsByPlugin?: Readonly<Record<string, string>>;
  receipts?: readonly ExtensionRuntimeReceipt[];
  installedIds?: ReadonlySet<string>;
  loadedIds?: ReadonlySet<string>;
}

export interface ExtensionBindingProjectionIndex {
  ids: Record<string, string>;
  projections: Record<string, ExtensionCapabilityProjection>;
  ambiguous: string[];
  invalid: string[];
  error?: string;
}
