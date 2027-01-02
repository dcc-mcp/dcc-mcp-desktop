import { loopbackAwareFetch } from './tauriLoopbackFetch';
import type { CueMeshClient } from './cuemeshClient';
import { localPermissionMode, type PermissionMode } from '../lib/runOptions';
import { isDraftThreadId } from '../lib/threadLifecycle';
import { foregroundPolicyClient } from './foregroundPolicyClient';
import { rememberReviewBlock, reviewBlock, type AccessReviewBlock } from './accessReview';
import { inheritedChoice, nativePermission, supportsNativeAsk, type NativeAsk, type NativePermission } from './nativePermission';
import { isWorkspaceRootDenial, WORKSPACE_ROOT_DENIED_CODE } from '../lib/turnDiagnostic';

export interface SessionPolicyScope {
  readonly sessionId: string;
  readonly agentId: string;
  readonly connectionRevision: number;
}

type InteractiveChoice = 'plan' | 'approval' | 'workspace-write' | 'native-auto' | 'preapproved';
export type SessionPolicyChoice = InteractiveChoice | 'scoped' | 'scoped-read' | 'inherit';
/** Display-only status for an unconfigured session with a verified
 * read-only / on-request native readback; never an actionable policy choice. */
export type ObservedReadOnly = 'effectiveReadOnly' | null;
type BoundedSandbox = 'read-only' | 'workspace-write';
type ExecutionClass = 'scoped_non_interactive' | 'interactive_bounded' | 'elevated_bypass' | 'unsupported';
export type PolicyProvider = 'codex-app-server' | 'claude-cli' | 'antigravity-acp' | 'workbuddy-code' | 'generic-acp' | 'model-api';
export type PolicySyncState = 'declared' | 'configured' | 'effective' | 'pending' |
  'drift' | 'rejected' | 'revoked' | 'unsupported';

export interface PolicyValues {
  permission_mode?: string;
  sandbox?: string;
  approval_policy?: string;
  model?: string;
  effort?: string;
}

export interface SessionPolicy {
  session_id: string;
  account_id: string;
  provider: PolicyProvider;
  revision: number;
  sync_state: PolicySyncState;
  execution_class?: ExecutionClass;
  native_default?: NativePermission;
  desired: PolicyValues | null;
  configured: PolicyValues | null;
  effective: PolicyValues | null;
  /** Only present for a different provider with a matching native receipt. */
  readbackProvider?: PolicyProvider;
  revoked: boolean;
  proven_callable: boolean;
  /** Closed reason code when a native readback was rejected for an extra writable root. */
  rejection_reason?: 'workspace_root_denied';
  /** Authenticated run ID from the rejected native readback receipt, when bound to the current policy revision. */
  rejection_run_id?: string;
  /** Derived from the current principal, never accepted from a policy payload. */
  can_write?: boolean;
  last_source?: 'native_readback' | 'http' | 'session_reset';
  capabilities: {
    provider: PolicyProvider;
    /** Reserved for a private review. Never copy this bit from a public or hosted policy response. */
    full_access_per_run?: true;
    can_readback_native: boolean;
    can_apply_permission_mode: boolean;
    can_apply_sandbox: boolean;
    can_apply_approval_policy: boolean;
    can_apply_scoped_non_interactive?: boolean;
    supported_scoped_non_interactive_sandboxes?: BoundedSandbox[];
    supported_permission_modes: string[];
    supported_permission_aliases: string[];
    supported_sandboxes: string[];
    supported_approval_policies: string[];
  };
}

export type SessionPolicyErrorCode = 'stale' | 'conflict' | 'forbidden' | 'unavailable' |
  'invalid' | 'unsupported' | 'legacy' | 'revoked' | 'unverified' | 'unsafe' | 'cancelled';

export class SessionPolicyError extends Error {
  constructor(
    readonly code: SessionPolicyErrorCode,
    readonly reason?: SessionPolicy['rejection_reason'],
  ) {
    super('Session policy: ' + code);
  }
}

export function isManagedPolicy(policy: SessionPolicy): boolean {
  return (policy.provider === 'codex-app-server' || policy.provider === 'claude-cli' || managedAcp(policy.provider)) &&
    policy.sync_state !== 'unsupported' && policy.capabilities.can_readback_native &&
    policy.capabilities.can_apply_permission_mode;
}

export function managedAcp(provider: PolicyProvider): boolean {
  return provider === 'antigravity-acp' || provider === 'workbuddy-code';
}

function nativeMode(provider: PolicyProvider, choice: InteractiveChoice): string {
  if (choice === 'native-auto') return 'auto';
  if (choice === 'preapproved') return 'dontAsk';
  if (provider === 'codex-app-server') return choice === 'plan' ? 'read-only' : 'workspace-write';
  if (provider === 'antigravity-acp' && choice === 'workspace-write') return 'accept-edits';
  return choice === 'approval' ? 'default' : choice === 'workspace-write' ? 'acceptEdits' : 'plan';
}

/** A provider must advertise both the pair and its independent controls. */
export function supportsScopedExecution(policy: SessionPolicy, sandbox: BoundedSandbox): boolean {
  const caps = policy.capabilities;
  return isManagedPolicy(policy) && caps.provider === policy.provider &&
    caps.can_apply_scoped_non_interactive === true &&
    caps.supported_scoped_non_interactive_sandboxes?.includes(sandbox) === true &&
    caps.can_apply_sandbox && caps.supported_sandboxes.includes(sandbox) &&
    caps.supported_permission_modes.includes(sandbox) &&
    caps.can_apply_approval_policy && caps.supported_approval_policies.includes('never');
}

/** "never" alone is still elevated. Only a complete, matching session contract is bounded. */
export function scopedExecutionSandbox(policy: SessionPolicy): BoundedSandbox | null {
  const { desired, configured, effective, sync_state: state } = policy;
  const sandbox = desired?.sandbox;
  if (policy.execution_class !== 'scoped_non_interactive' || policy.revoked || policy.revision <= 0 ||
      (sandbox !== 'workspace-write' && sandbox !== 'read-only') || !supportsScopedExecution(policy, sandbox) ||
      desired.approval_policy !== 'never' || (desired.permission_mode !== undefined && desired.permission_mode !== sandbox)) {
    return null;
  }
  const matches = (value: PolicyValues | null) => value?.sandbox === sandbox &&
    value.permission_mode === sandbox && value.approval_policy === 'never';
  if (!matches(configured)) return null;
  if (state === 'configured' && !effective && !policy.proven_callable) return sandbox;
  return state === 'effective' && policy.last_source === 'native_readback' && matches(effective) ? sandbox : null;
}

export function policyChoices(policy: SessionPolicy): SessionPolicyChoice[] {
  if (!isManagedPolicy(policy) || policy.revoked || policy.sync_state === 'revoked' || policy.sync_state === 'pending') return [];
  const caps = policy.capabilities;
  const choices: InteractiveChoice[] = ['plan', 'approval', 'workspace-write'];
  if (managedAcp(policy.provider)) choices.push('native-auto');
  if (policy.provider === 'workbuddy-code') choices.push('preapproved');
  const available: SessionPolicyChoice[] = choices.filter(choice => {
    const native = nativeMode(policy.provider, choice);
    return caps.supported_permission_modes.includes(native) &&
      (native === choice || choice === 'native-auto' || choice === 'preapproved' || caps.supported_permission_aliases.includes(choice)) &&
      (policy.provider === 'claude-cli' || managedAcp(policy.provider) || (caps.can_apply_sandbox && caps.can_apply_approval_policy &&
        caps.supported_sandboxes.includes(native) && caps.supported_approval_policies.includes('on-request')));
  });
  if (supportsScopedExecution(policy, 'workspace-write')) available.push('scoped');
  if (supportsScopedExecution(policy, 'read-only')) available.push('scoped-read');
  const inherited = inheritedChoice(policy);
  if (policy.native_default && inherited !== 'full' && inherited !== 'unavailable' &&
      (typeof inherited === 'object' ? supportsNativeAsk(policy, inherited) : available.includes(inherited))) {
    available.push('inherit');
  }
  return available;
}

const providers: PolicyProvider[] = ['codex-app-server', 'claude-cli', 'antigravity-acp', 'workbuddy-code', 'generic-acp', 'model-api'];
const states: PolicySyncState[] = ['declared', 'configured', 'effective', 'pending', 'drift', 'rejected', 'revoked', 'unsupported'];
const fieldValues = ['plan', 'read-only', 'approval', 'default', 'acceptEdits', 'workspace-write',
  'auto', 'accept-edits', 'dontAsk', 'fullAccess', 'danger-full-access', 'bypassPermissions'];
const sandboxes = ['read-only', 'workspace-write', 'danger-full-access'];
const approvals = ['untrusted', 'on-failure', 'on-request', 'never'];
const executionClasses: ExecutionClass[] = ['scoped_non_interactive', 'interactive_bounded', 'elevated_bypass', 'unsupported'];

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && value === value.trim() &&
    value !== '.' && value !== '..' && !/[\x00-\x1f\x7f/\\?#%]/.test(value);
}

function values(raw: unknown): PolicyValues | null {
  if (raw === null) return null;
  if (!record(raw)) throw new SessionPolicyError('invalid');
  const result: PolicyValues = {};
  for (const [key, allowed] of [
    ['permission_mode', fieldValues], ['sandbox', sandboxes], ['approval_policy', approvals],
  ] as const) {
    const value = raw[key];
    if (value == null) continue;
    if (typeof value !== 'string' || !allowed.includes(value)) throw new SessionPolicyError('invalid');
    result[key] = value;
  }
  for (const key of ['model', 'effort'] as const) {
    const value = raw[key];
    if (typeof value === 'string' && value.length <= 256 && value.trim() && !/[\x00-\x1f\x7f]/.test(value)) {
      result[key] = value;
    }
  }
  return result;
}

function supported(value: unknown, allowed: string[]): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && allowed.includes(v)) : [];
}

/** A rejected native readback may carry a redacted root-denial reason. Project only
 * the closed code: never store upstream prose or paths in the policy store. */
export function rootDenialReceiptCode(raw: unknown): string | null {
  if (!record(raw) || raw.sync_state !== 'rejected') return null;
  const receipt = raw.last_receipt;
  if (!record(receipt) || receipt.sync_state !== 'rejected' || typeof receipt.reason !== 'string') return null;
  return isWorkspaceRootDenial(receipt.reason) ? WORKSPACE_ROOT_DENIED_CODE : null;
}

/** Authenticated run ID from a rejected root-denial receipt, when valid and
 * bound to the current policy revision. Missing or mismatched IDs remain
 * unattributed at the turn level while preserving the session-level denial. */
export function rootDenialReceiptRunId(raw: unknown): string | undefined {
  if (!rootDenialReceiptCode(raw) || !record(raw)) return undefined;
  const receipt = raw.last_receipt;
  if (!record(receipt) || !identifier(receipt.run_id)) return undefined;
  if (receipt.revision !== undefined && receipt.revision !== raw.revision) return undefined;
  if (receipt.source !== undefined && receipt.source !== 'native_readback') return undefined;
  if (raw.last_source !== undefined && raw.last_source !== 'native_readback') return undefined;
  return receipt.run_id;
}

/** Attribute a rejected session policy's root-denial receipt to a specific failed
 * turn only when session scope and authenticated receipt run ID both match. */
export function policyMatchesRootDenialRun(
  policy: SessionPolicy | null | undefined,
  sessionId: string | undefined,
  runId: string | undefined,
): boolean {
  return Boolean(
    sessionId &&
    identifier(runId) &&
    policy &&
    policy.session_id === sessionId &&
    policy.sync_state === 'rejected' &&
    policy.rejection_reason === WORKSPACE_ROOT_DENIED_CODE &&
    policy.rejection_run_id === runId,
  );
}

/** Project only policy fields. Diagnostics, actor metadata and raw grants never enter the store. */
function parsePolicy(raw: unknown, scope: SessionPolicyScope, account: string): SessionPolicy {
  if (!record(raw) || raw.session_id !== scope.sessionId || raw.account_id !== account) {
    throw new SessionPolicyError('stale');
  }
  const caps = raw.capabilities;
  const provider = providers.find(p => p === raw.provider);
  const sync = states.find(s => s === raw.sync_state);
  const executionClass = executionClasses.find(value => value === raw.execution_class);
  if (!provider || !sync || !record(caps) || caps.provider !== provider ||
      (raw.execution_class != null && !executionClass) ||
      typeof raw.revision !== 'number' || !Number.isSafeInteger(raw.revision) || raw.revision < 0 ||
      typeof raw.revoked !== 'boolean' || typeof raw.proven_callable !== 'boolean') throw new SessionPolicyError('invalid');
  const preference = nativePermission(provider, raw.native_default);
  const effective = values(raw.effective);
  const receipt = raw.last_receipt;
  const readbackProvider = record(receipt) && effective && raw.last_source === 'native_readback' &&
    raw.proven_callable && sync === 'effective' && receipt.revision === raw.revision &&
    receipt.sync_state === sync && receipt.source === 'native_readback' && identifier(receipt.run_id) &&
    record(receipt.effective) && JSON.stringify(values(receipt.effective)) === JSON.stringify(effective)
    ? providers.find(p => p !== provider && p === receipt.provider) : undefined;
  const rejectionReason = rootDenialReceiptCode(raw);
  const rejectionRunId = rejectionReason ? rootDenialReceiptRunId(raw) : undefined;
  return {
    provider, session_id: scope.sessionId, account_id: account, revision: raw.revision,
    ...(preference && { native_default: preference }),
    ...(rejectionReason && { rejection_reason: WORKSPACE_ROOT_DENIED_CODE }),
    ...(rejectionRunId && { rejection_run_id: rejectionRunId }),
    sync_state: sync, revoked: raw.revoked, proven_callable: raw.proven_callable,
    ...(executionClass && { execution_class: executionClass }),
    ...(raw.last_source === 'native_readback' || raw.last_source === 'http' || raw.last_source === 'session_reset'
      ? { last_source: raw.last_source } : {}),
    desired: values(raw.desired), configured: values(raw.configured), effective,
    ...(readbackProvider && { readbackProvider }),
    capabilities: {
      provider, can_readback_native: caps.can_readback_native === true,
      can_apply_permission_mode: caps.can_apply_permission_mode === true,
      can_apply_sandbox: caps.can_apply_sandbox === true,
      can_apply_approval_policy: caps.can_apply_approval_policy === true,
      ...(caps.can_apply_scoped_non_interactive === true && {
        can_apply_scoped_non_interactive: true,
        supported_scoped_non_interactive_sandboxes: supported(caps.supported_scoped_non_interactive_sandboxes,
          ['read-only', 'workspace-write']) as BoundedSandbox[],
      }),
      supported_permission_modes: supported(caps.supported_permission_modes, fieldValues),
      supported_permission_aliases: supported(caps.supported_permission_aliases, fieldValues),
      supported_sandboxes: supported(caps.supported_sandboxes, sandboxes),
      supported_approval_policies: supported(caps.supported_approval_policies, approvals),
    },
  };
}

export type SessionPolicyReader = Pick<CueMeshClient, 'getSessionPolicy' | 'getConnectionRevision'>;
type PolicySource = Pick<SessionPolicyReader, 'getConnectionRevision'>;
type Connection = PolicySource & Pick<CueMeshClient, 'getBaseUrl' | 'getAuthHeaders'>;
const missingRoute = Symbol('missing policy route');
// Keep principal identity out of serializable state and reject copied or cross-client write grants.
const issued = new WeakMap<SessionPolicy, {
  client: PolicySource; revision: number; agent: string; subject: string; localChat: boolean;
}>();
// Bind the local owner's read to the original projection. A copied or edited policy cannot grant consent.
const localOwnerReads = new WeakMap<SessionPolicy, string>();

export function samePolicyPrincipal(previous: SessionPolicy, current: SessionPolicy): boolean {
  const a = issued.get(previous);
  const b = issued.get(current);
  return previous.account_id === current.account_id && a?.client === b?.client && a?.revision === b?.revision &&
    a?.agent === b?.agent && a?.subject === b?.subject;
}

function checkScope(client: PolicySource, scope: SessionPolicyScope): void {
  if (!identifier(scope.sessionId) || scope.sessionId.startsWith('draft:') || !identifier(scope.agentId) ||
      client.getConnectionRevision() !== scope.connectionRevision) throw new SessionPolicyError('stale');
}

function origin(client: Connection): string {
  let url: URL;
  try { url = new URL(client.getBaseUrl()); } catch { throw new SessionPolicyError('invalid'); }
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((!local && url.protocol !== 'https:') || url.username || url.password || url.pathname !== '/' ||
      url.search || url.hash) throw new SessionPolicyError('invalid');
  return url.origin;
}

type BoundedUpdate = {
  session_id: string;
  account_id: string;
  expected_revision: number;
} & ({ permission_mode: InteractiveChoice | 'auto' | 'dontAsk' } | { sandbox: BoundedSandbox; approval_policy: 'never' } | NativeAsk);

async function request(client: Connection, scope: SessionPolicyScope, path: string, body?: BoundedUpdate): Promise<unknown> {
  checkScope(client, scope);
  const url = origin(client) + '/api/v1/' + path;
  try {
    const res = await loopbackAwareFetch(url, {
      method: body ? 'PUT' : 'GET', credentials: 'include', redirect: 'error', cache: 'no-store',
      headers: { Accept: 'application/json', ...client.getAuthHeaders(), ...(body && { 'Content-Type': 'application/json' }) },
      signal: AbortSignal.timeout(8000), ...(body && { body: JSON.stringify(body) }),
    });
    checkScope(client, scope);
    if (res.redirected || (res.url && res.url !== url)) throw new SessionPolicyError('invalid');
    if (res.status === 409) throw new SessionPolicyError('conflict');
    if (res.status === 401 || res.status === 403) throw new SessionPolicyError('forbidden');
    if (!body && path.endsWith('/policy') && [404, 405, 501].includes(res.status)) return missingRoute;
    if (!res.ok) throw new SessionPolicyError('unavailable');
    const data: unknown = await res.json();
    checkScope(client, scope);
    return data;
  } catch (error) {
    checkScope(client, scope);
    throw error instanceof SessionPolicyError ? error : new SessionPolicyError('unavailable');
  }
}

function policyPath(scope: SessionPolicyScope): string {
  return 'sessions/' + encodeURIComponent(scope.sessionId) + '/policy';
}

export async function readSessionPolicy(client: Connection, scope: SessionPolicyScope): Promise<SessionPolicy> {
  const raw = await request(client, scope, policyPath(scope));
  // The policy response has no agent ID. Bind it to the authenticated account and open session.
  const [me, index] = await Promise.all([request(client, scope, 'accounts/me'), request(client, scope, 'sessions')]);
  if (!record(index) || !Array.isArray(index.sessions)) throw new SessionPolicyError('invalid');
  const owned = index.sessions.filter(s => s?.id === scope.sessionId);
  if (owned.length !== 1) throw new SessionPolicyError('stale');
  return projectPolicy(client, scope, me, owned[0], raw, true, !!client.getAuthHeaders().Authorization);
}

/** Only the selected bridge can resolve its hosted credential. A bridge error is never a legacy grant. */
export async function readPolicyProof(
  client: PolicySource, scope: SessionPolicyScope, read: () => Promise<unknown>,
): Promise<SessionPolicy> {
  checkScope(client, scope);
  let proof: unknown;
  try {
    proof = await read();
  } catch (error) {
    checkScope(client, scope);
    const code = String(error instanceof Error ? error.message : error);
    if (code === 'policy_forbidden') throw new SessionPolicyError('forbidden');
    if (code === 'policy_conflict') throw new SessionPolicyError('conflict');
    if (code === 'policy_stale') throw new SessionPolicyError('stale');
    throw new SessionPolicyError('unavailable');
  }
  if (!record(proof) || !record(proof.account) || typeof proof.account.subject_id !== 'string' ||
      !proof.account.subject_id.trim()) throw new SessionPolicyError('invalid');
  const legacy = proof.policy_status === 404 || proof.policy_status === 405 || proof.policy_status === 501;
  if (legacy ? proof.policy !== null : proof.policy_status !== 200) throw new SessionPolicyError('invalid');
  return projectPolicy(client, scope, proof.account, proof.session, legacy ? missingRoute : proof.policy, false);
}

function projectPolicy(
  client: PolicySource, scope: SessionPolicyScope, me: unknown, session: unknown, raw: unknown, writable: boolean,
  authenticatedTransport = false,
): SessionPolicy {
  checkScope(client, scope);
  if (!record(me) || !identifier(me.account_id) || !record(session) ||
      session.id !== scope.sessionId || session.agent_id !== scope.agentId || session.status !== 'open' ||
      (session.account_id != null && session.account_id !== me.account_id)) {
    throw new SessionPolicyError('stale');
  }
  // A 404 can also mean the selected session disappeared. Check ownership before any legacy fallback.
  if (raw === missingRoute) throw new SessionPolicyError('legacy');
  const policy = parsePolicy(raw, scope, me.account_id);
  const subject = typeof me.subject_id === 'string' ? me.subject_id : '';
  const member = subject.startsWith('member:') && (me.auth_method === 'static_token' || me.auth_method === 'static-token');
  policy.can_write = writable && !!subject.trim() && Array.isArray(me.roles) &&
    (me.roles.includes('owner') || (member && me.roles.includes('approver')));
  const localChat = policy.can_write && me.account_id === 'default' && subject === 'local-owner' &&
    (me.auth_method === 'loopback' || me.auth_method === 'static_token') &&
    Array.isArray(me.scopes) && (me.scopes.includes('*') || me.scopes.includes('account:write')) &&
    (session.archived === undefined || session.archived === false) && session.closed_at == null &&
    session.external_id == null && session.forked_from == null &&
    (session.thread_kind == null || session.thread_kind === 'chat') && !session.has_voice && !session.is_default_inbox;
  issued.set(policy, { client, revision: scope.connectionRevision, agent: scope.agentId, subject, localChat });
  // Bind an explanation to the same verified read as the private eligibility check.
  const block = !policy.can_write ? 'readOnly' :
    authenticatedTransport || me.auth_method !== 'loopback' ? 'localConnection' :
    me.account_id !== 'default' || subject !== 'local-owner' || !Array.isArray(me.roles) || !me.roles.includes('owner') ||
      !Array.isArray(me.scopes) || (!me.scopes.includes('*') && !me.scopes.includes('account:write')) ? 'localOwner' :
    (session.archived !== undefined && session.archived !== false) || session.closed_at != null ||
      session.external_id != null || session.forked_from != null ||
      (session.thread_kind != null && session.thread_kind !== 'chat') ? 'localChat' : null;
  if (block) rememberReviewBlock(policy, block);
  // A public-only host must not retain a private owner snapshot.
  if (!block && foregroundPolicyClient) localOwnerReads.set(policy, JSON.stringify(policy));
  return policy;
}

function canInitialize(policy: SessionPolicy): boolean {
  return issued.get(policy)?.localChat === true && policy.revision === 0 && policy.sync_state === 'declared' &&
    !policy.last_source && !policy.execution_class && !policy.revoked && !policy.proven_callable &&
    !policy.configured && !policy.desired && !policy.effective && isManagedPolicy(policy) &&
    (policy.native_default !== undefined || supportsScopedExecution(policy, 'workspace-write'));
}

/** Called only by the owner of a successful local chat creation, never by history load or retry. */
export async function initializeNewChatPolicy(
  client: Connection, scope: SessionPolicyScope, provider: PolicyProvider,
  choice: 'inherit' | 'workspace-write' | 'approval' | 'scoped', current: () => boolean,
): Promise<SessionPolicy> {
  if (!current()) throw new SessionPolicyError('stale');
  const policy = await readSessionPolicy(client, scope);
  if (!current() || policy.provider !== provider) throw new SessionPolicyError('stale');
  if (!canInitialize(policy)) return policy;
  const preferred = choice === 'inherit' ? inheritedChoice(policy) :
    choice === 'workspace-write' && supportsScopedExecution(policy, 'workspace-write') ? 'scoped' : choice;
  if (preferred === 'full' || preferred === 'unavailable') return policy;
  return writeSessionPolicy(client, scope, typeof preferred === 'object' ? 'inherit' : preferred, policy, current, true);
}

/** A policy PUT can restore a revoked grant. Re-read ownership and never retry a stale write. */
export async function writeSessionPolicy(
  client: Connection, scope: SessionPolicyScope, choice: SessionPolicyChoice,
  previous: SessionPolicy, current: () => boolean, initializing = false,
): Promise<SessionPolicy> {
  if (!current() || scope.sessionId !== previous.session_id) throw new SessionPolicyError('stale');
  const grant = issued.get(previous);
  if (!grant || grant.client !== client || grant.revision !== scope.connectionRevision ||
      grant.agent !== scope.agentId) throw new SessionPolicyError('stale');
  if (!previous.can_write) throw new SessionPolicyError('forbidden');
  if (!policyChoices(previous).includes(choice)) throw new SessionPolicyError('unsupported');
  const fresh = await readSessionPolicy(client, scope);
  if (!current() || !samePolicyPrincipal(previous, fresh) || fresh.provider !== previous.provider) {
    throw new SessionPolicyError('stale');
  }
  if (!fresh.can_write) throw new SessionPolicyError('forbidden');
  if (fresh.revoked || fresh.sync_state === 'revoked') throw new SessionPolicyError('revoked');
  if (fresh.revision !== previous.revision) throw new SessionPolicyError('conflict');
  if (initializing && !canInitialize(fresh)) throw new SessionPolicyError('stale');
  if ((initializing || choice === 'inherit') && JSON.stringify(previous.native_default) !== JSON.stringify(fresh.native_default)) {
    throw new SessionPolicyError('conflict');
  }
  if (!policyChoices(fresh).includes(choice)) throw new SessionPolicyError('unsupported');
  const selected = choice === 'inherit' ? inheritedChoice(fresh) : choice;
  if (selected === 'full' || selected === 'unavailable') throw new SessionPolicyError('unsupported');
  const binding = { session_id: scope.sessionId, account_id: fresh.account_id, expected_revision: fresh.revision };
  const raw = await request(client, scope, policyPath(scope), typeof selected === 'object'
    ? { ...binding, sandbox: selected.sandbox, approval_policy: selected.approval_policy }
    : selected === 'scoped' || selected === 'scoped-read'
    ? { ...binding, sandbox: selected === 'scoped-read' ? 'read-only' : 'workspace-write', approval_policy: 'never' }
    : { ...binding, permission_mode: selected === 'native-auto' ? 'auto' : selected === 'preapproved' ? 'dontAsk' : selected });
  if (!current()) throw new SessionPolicyError('stale');
  const saved = parsePolicy(raw, scope, fresh.account_id);
  if (saved.provider !== fresh.provider || saved.revision !== fresh.revision + 1 ||
      saved.sync_state !== 'configured' || saved.revoked || saved.effective || saved.proven_callable ||
      !matchesSavedChoice(saved, selected)) {
    throw new SessionPolicyError('unverified');
  }
  const persisted = await readSessionPolicy(client, scope);
  if (!current() || !samePolicyPrincipal(fresh, persisted) || persisted.provider !== fresh.provider) {
    throw new SessionPolicyError('stale');
  }
  if (persisted.revision !== saved.revision) throw new SessionPolicyError('conflict');
  if (!persisted.can_write || persisted.revoked || persisted.sync_state !== 'configured' ||
      persisted.proven_callable || persisted.effective ||
      !matchesSavedChoice(persisted, selected)) throw new SessionPolicyError('unverified');
  return persisted;
}

function matchesSavedChoice(saved: SessionPolicy, choice: Exclude<SessionPolicyChoice, 'inherit'> | NativeAsk): boolean {
  if (typeof choice === 'object') {
    return isManagedPolicy(saved) && supportsNativeAsk(saved, choice) && saved.execution_class === 'interactive_bounded' &&
      saved.desired?.permission_mode === undefined && saved.configured?.permission_mode === choice.sandbox &&
      [saved.desired, saved.configured].every(value => value?.sandbox === choice.sandbox &&
        value.approval_policy === choice.approval_policy);
  }
  if (!policyChoices(saved).includes(choice)) return false;
  if (choice === 'scoped' || choice === 'scoped-read') return scopedExecutionSandbox(saved) ===
    (choice === 'scoped' ? 'workspace-write' : 'read-only') && saved.desired?.permission_mode === undefined;
  const config = saved.configured;
  const native = nativeMode(saved.provider, choice);
  return (!saved.execution_class || saved.execution_class === 'interactive_bounded') &&
    saved.desired?.permission_mode === (choice === 'native-auto' || choice === 'preapproved' ? native : choice) &&
    !saved.desired.sandbox && !saved.desired.approval_policy &&
    config?.permission_mode === native &&
    (saved.provider === 'codex-app-server' ? config.sandbox === native && config.approval_policy === 'on-request'
      : config.sandbox === undefined && config.approval_policy === undefined);
}

export interface SessionPolicyDispatch {
  client: SessionPolicyReader;
  sessionId: string | null;
  agentId: string;
  permissionMode: PermissionMode;
  provider?: PolicyProvider;
  observed?: SessionPolicy | null;
  isCurrent: () => boolean;
}

export interface ResolvedSessionPolicy {
  source: 'session' | 'legacy' | 'unsupported' | 'local';
  permission_mode?: ReturnType<typeof localPermissionMode>;
  policy: SessionPolicy | null;
}

function readOnlyPlan(provider: PolicyProvider, policy: PolicyValues | null) {
  if (!policy) return false;
  if (provider === 'codex-app-server') return policy.sandbox === 'read-only' &&
    policy.permission_mode === 'read-only' && policy.approval_policy === 'on-request';
  return (provider === 'claude-cli' || managedAcp(provider)) && policy.permission_mode === 'plan' &&
    !policy.sandbox && !policy.approval_policy;
}

export function nativePolicyIssue(policy: SessionPolicy): 'unverified' | 'unsafe' | null {
  const { desired, configured, readbackProvider } = policy;
  let effective = policy.effective;
  if (scopedExecutionSandbox(policy)) return null;
  if (policyRequiresElevation(policy)) return 'unsafe';
  if (policy.execution_class === 'scoped_non_interactive' || policy.execution_class === 'unsupported') return 'unverified';
  if (!isManagedPolicy(policy) || !['declared', 'configured', 'effective'].includes(policy.sync_state) ||
      (desired && !configured) || (policy.sync_state === 'configured' && !configured) ||
      (policy.sync_state === 'effective' && !effective)) return 'unverified';
  if (readbackProvider && (managedAcp(readbackProvider) || managedAcp(policy.provider))) {
    // The fallback receipt describes the completed turn. Evaluate the next
    // turn using the original owner's equivalent, bounded configuration.
    if (policy.execution_class !== 'interactive_bounded' || !readOnlyPlan(policy.provider, configured) ||
        !readOnlyPlan(readbackProvider, effective)) return 'unverified';
    effective = configured;
  }
  for (const value of [configured, effective]) {
    if (!value) continue;
    const caps = policy.capabilities;
    if ((!value.permission_mode && !value.sandbox && !value.approval_policy) ||
        (value.permission_mode && !caps.supported_permission_modes.includes(value.permission_mode)) ||
        (value.sandbox && (!caps.can_apply_sandbox || !caps.supported_sandboxes.includes(value.sandbox))) ||
        (value.approval_policy && (!caps.can_apply_approval_policy ||
          !caps.supported_approval_policies.includes(value.approval_policy)))) {
      return 'unverified';
    }
  }
  if (configured && effective) {
    const expected = configured.sandbox ?? configured.permission_mode;
    const actual = effective.sandbox ?? effective.permission_mode;
    if ((expected && actual !== expected) ||
        (configured.approval_policy && effective.approval_policy !== configured.approval_policy)) {
      return 'unverified';
    }
  }
  return null;
}

function requestsElevatedAccess(value: PolicyValues | null) {
  return value?.sandbox === 'danger-full-access' || value?.approval_policy === 'never' ||
    ['auto', 'danger-full-access', 'bypassPermissions', 'fullAccess'].includes(value?.permission_mode ?? '');
}

export function policyRequiresElevation(policy: SessionPolicy): boolean {
  if (policy.sync_state === 'rejected' || policy.revoked) return false;
  return policy.execution_class === 'elevated_bypass' ||
    ([policy.desired, policy.configured, policy.effective].some(value =>
      requestsElevatedAccess(value) && !(managedAcp(policy.provider) && value?.permission_mode === 'auto' &&
        !value.sandbox && !value.approval_policy && policy.execution_class === 'interactive_bounded')) && !scopedExecutionSandbox(policy));
}

function exactCodexFull(value: PolicyValues | null) {
  return value?.permission_mode === 'danger-full-access' &&
    value.sandbox === 'danger-full-access' && value.approval_policy === 'never';
}

/** Public clients may explain the prerequisites, never infer a local confirmation. */
export function reviewPrerequisite(policy: SessionPolicy): AccessReviewBlock | null {
  if (policy.revoked || policy.sync_state === 'revoked') return 'revoked';
  if (!isManagedPolicy(policy)) return 'provider';
  if (!policy.can_write) return 'readOnly';
  if (isDraftThreadId(policy.session_id)) return 'draft';
  if (policy.session_id.startsWith('personal_')) return 'localChat';
  const reason = reviewBlock(policy);
  if (reason) return reason;
  if (!foregroundPolicyClient) return 'hostRequired';
  if (!policyChoices(policy).length) return 'pending';
  return null;
}

/** Classify a private review candidate. Neither UI state nor a public capability can authorize a run. */
export function fullAccessTransition(policy: SessionPolicy): 'select' | 'reconfirm' | null {
  if (!foregroundPolicyClient) return null;
  const { capabilities: caps, provider, sync_state: status, desired, configured, effective } = policy;
  const supported = provider === 'claude-cli' || managedAcp(provider)
    ? !caps.can_apply_sandbox && !caps.can_apply_approval_policy &&
      caps.supported_permission_modes.includes(provider === 'claude-cli' ? 'bypassPermissions' : 'fullAccess')
    : provider === 'codex-app-server' && caps.supported_permission_modes.includes('danger-full-access') &&
      caps.can_apply_sandbox && caps.can_apply_approval_policy &&
      caps.supported_sandboxes.includes('danger-full-access') && caps.supported_approval_policies.includes('never');
  if (!supported || caps.full_access_per_run !== true ||
      !isManagedPolicy(policy) || policy.revoked || caps.provider !== provider ||
      !Number.isSafeInteger(policy.revision) || policy.revision >= Number.MAX_SAFE_INTEGER ||
      !['declared', 'configured', 'effective'].includes(status)) return null;
  if (status === 'declared') {
    const empty = policy.revision === 0 ? !policy.last_source :
      policy.revision > 0 && policy.last_source === 'session_reset';
    return empty && !desired && !configured && !effective && !policy.proven_callable ? 'select' : null;
  }
  if (policy.revision <= 0 || policy.last_source === 'session_reset' ||
      (status === 'configured' && (!configured || effective || policy.proven_callable)) ||
      (status === 'effective' && !effective)) return null;
  if (!policyRequiresElevation(policy)) return nativePolicyIssue(policy) ? null : 'select';
  if (provider === 'claude-cli' || managedAcp(provider)) {
    const exact = (value: PolicyValues | null) => value?.permission_mode === (provider === 'claude-cli' ? 'bypassPermissions' : 'fullAccess') &&
      !value.sandbox && !value.approval_policy;
    return exact(desired) && exact(configured) && (!effective || exact(effective)) ? 'reconfirm' : null;
  }
  if (!exactCodexFull(configured) || (effective && !exactCodexFull(effective))) return null;
  if (!desired) return status === 'effective' ? 'reconfirm' : null;
  if (desired.model || desired.effort ||
      (desired.permission_mode !== undefined && desired.permission_mode !== 'danger-full-access')) return null;
  if (desired.sandbox !== undefined || desired.approval_policy !== undefined) {
    return desired.sandbox === 'danger-full-access' && desired.approval_policy === 'never' ? 'reconfirm' : null;
  }
  return desired.permission_mode === 'danger-full-access' ? 'reconfirm' : null;
}

export interface SessionFullAccess {
  readonly policy: SessionPolicy;
  current(scope: SessionPolicyScope): boolean;
  confirm(stillCurrent: () => boolean): Promise<SessionPolicy>;
  verify(stillCurrent: () => boolean): Promise<void>;
}

function ownerRead(client: Connection, selection: SessionPolicyScope, policy: SessionPolicy) {
  const grant = issued.get(policy);
  if (!grant || grant.client !== client || grant.revision !== selection.connectionRevision ||
      client.getConnectionRevision() !== selection.connectionRevision || grant.agent !== selection.agentId ||
      policy.session_id !== selection.sessionId || isDraftThreadId(selection.sessionId) ||
      selection.sessionId.startsWith('personal_') || localOwnerReads.get(policy) !== JSON.stringify(policy) ||
      !policy.can_write || !policyChoices(policy).length) return null;
  const origin = client.getBaseUrl();
  return {
    origin,
    current: () => client.getConnectionRevision() === selection.connectionRevision && client.getBaseUrl() === origin,
    read: () => readSessionPolicy(client, selection),
  };
}

/** No selection, elevation or native confirmation is created by this diagnostic read. */
export async function inspectSessionReview(
  client: Connection, scope: SessionPolicyScope, policy: SessionPolicy, current: () => boolean,
): Promise<AccessReviewBlock | null> {
  const block = reviewPrerequisite(policy);
  if (block) return block;
  const owner = ownerRead(client, scope, policy);
  if (!owner || !current()) return 'stale';
  if (!foregroundPolicyClient) return 'hostRequired';
  return foregroundPolicyClient.inspect(scope, policy, {
    origin: owner.origin, current: () => current() && owner.current(),
  });
}

/** A normal owner read is necessary for the picker but cannot supply the private review itself. */
export async function prepareSessionFullAccess(
  client: Connection, selection: SessionPolicyScope, policy: SessionPolicy,
): Promise<SessionFullAccess | null> {
  if (!foregroundPolicyClient) return null;
  const owner = ownerRead(client, selection, policy);
  if (!owner) return null;
  const result = await foregroundPolicyClient.prepare(Object.freeze({ ...selection }), policy, owner);
  return result && fullAccessTransition(policy) ? result : null;
}

// The first native readback advances the revision even when the operator's
// selection is unchanged. This exception is for dispatch only, never a write.
function confirmsObservedPolicy(before: SessionPolicy, after: SessionPolicy): boolean {
  if (before.provider !== 'codex-app-server' || before.sync_state !== 'configured' || before.revoked ||
      before.effective || !before.desired || !before.configured || before.revision < 1 ||
      after.revision !== before.revision + 1 || after.sync_state !== 'effective' ||
      after.last_source !== 'native_readback' || !after.effective ||
      nativePolicyIssue(before) || nativePolicyIssue(after)) return false;
  const fields = ['permission_mode', 'sandbox', 'approval_policy', 'model', 'effort'] as const;
  return fields.every(key =>
    before.desired?.[key] === after.desired?.[key] && before.configured?.[key] === after.configured?.[key] &&
    (before.configured?.[key] === undefined || before.configured[key] === after.effective?.[key]));
}

/** Read-only admission. A single-turn native readback is evidence, never a saved selection. */
export async function resolveBoundSessionPolicy({
  client, sessionId, agentId, permissionMode, provider, observed, isCurrent,
}: SessionPolicyDispatch): Promise<ResolvedSessionPolicy> {
  if (!isCurrent() || !agentId) throw new SessionPolicyError('stale');
  const local = localPermissionMode(permissionMode);
  if (sessionId === null || isDraftThreadId(sessionId)) {
    return { source: 'local', permission_mode: local, policy: null };
  }
  const scope = { sessionId, agentId, connectionRevision: client.getConnectionRevision() };
  const expected = observed;
  const current = () => isCurrent() && scope.connectionRevision === client.getConnectionRevision();
  let policy: SessionPolicy;
  try {
    policy = await client.getSessionPolicy(scope);
  } catch (error) {
    if (!current()) throw new SessionPolicyError('stale');
    if (error instanceof SessionPolicyError && error.code === 'legacy' && !expected) {
      return { source: 'legacy', permission_mode: local, policy: null };
    }
    throw error instanceof SessionPolicyError && error.code !== 'legacy'
      ? error : new SessionPolicyError('unavailable');
  }
  if (!current() || policy.session_id !== sessionId || (provider && provider !== policy.provider) ||
      (expected && (expected.session_id !== sessionId || !samePolicyPrincipal(expected, policy) || expected.provider !== policy.provider))) {
    throw new SessionPolicyError('stale');
  }
  if (policy.revoked || policy.sync_state === 'revoked') throw new SessionPolicyError('revoked');
  if (expected && expected.revision !== policy.revision && !confirmsObservedPolicy(expected, policy)) {
    throw new SessionPolicyError('conflict');
  }
  if (policy.provider === 'model-api' || policy.provider === 'generic-acp') {
    if (policy.sync_state !== 'unsupported' || policy.configured || policy.desired || policy.effective) {
      throw new SessionPolicyError('unverified');
    }
    return { source: 'unsupported', policy };
  }
  if (canInitialize(policy) && (policy.native_default === 'full' || policy.native_default === 'unavailable')) {
    throw new SessionPolicyError(policy.native_default === 'full' ? 'unsafe' : 'unverified');
  }
  const issue = nativePolicyIssue(policy);
  if (issue) throw new SessionPolicyError(issue, policy.rejection_reason);
  return { source: 'session', policy };
}
