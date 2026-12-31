import {
  SessionPolicyError, isManagedPolicy, managedAcp, nativePolicyIssue, policyChoices, scopedExecutionSandbox,
  type PolicyValues, type SessionPolicy,
} from './sessionPolicy';

export type LivePermission = 'read-only' | 'workspace-write';

/** The live service treats omitted permissions as writable, and Auto can grant full access. */
export function liveStartPermission(value?: string | null): LivePermission {
  switch (value) {
    case null:
    case undefined:
    case 'plan':
    case 'read-only':
      return 'read-only';
    case 'auto':
    case 'workspace-write':
      return 'workspace-write';
    case 'approval':
    case 'default':
      throw new SessionPolicyError('unsupported');
    default:
      throw new SessionPolicyError('unsafe');
  }
}

/** A model change or a spoken turn cannot grant additional rights or reset the call. */
export function livePermissionChange(value?: string | null): 'read-only' | undefined {
  if (value === undefined) return;
  if (value === 'plan' || value === 'read-only') return 'read-only';
  throw new SessionPolicyError('unsafe');
}

function nativePermission(provider: SessionPolicy['provider'], value: PolicyValues): LivePermission {
  if (provider === 'codex-app-server') {
    // Both supported sandbox values map to on-request. The live endpoint
    // cannot carry an independent, stricter approval policy.
    if (value.approval_policy !== 'on-request') throw new SessionPolicyError('unsupported');
    if (value.permission_mode && value.permission_mode !== value.sandbox) throw new SessionPolicyError('unverified');
    if (value.sandbox === 'workspace-write' || value.sandbox === 'read-only') return value.sandbox;
  }
  if ((provider === 'claude-cli' || managedAcp(provider)) && !value.sandbox && !value.approval_policy) {
    if (value.permission_mode === 'plan') return 'read-only';
    if (value.permission_mode === (provider === 'antigravity-acp' ? 'accept-edits' : 'acceptEdits')) return 'workspace-write';
    // A call must not promote Ask to automatic editing or inherit a bypass.
    if (value.permission_mode === 'default') throw new SessionPolicyError('unsupported');
    if (managedAcp(provider)) throw new SessionPolicyError('unsafe');
  }
  throw new SessionPolicyError('unverified');
}

/** Translate an already scoped policy without using voice approval settings as execution grants. */
export function liveSessionPermission(policy: SessionPolicy | null): LivePermission {
  if (!policy) return 'read-only';
  if (policy.revoked || policy.sync_state === 'revoked') throw new SessionPolicyError('revoked');
  if (managedAcp(policy.provider) && policy.capabilities.provider !== policy.provider) throw new SessionPolicyError('unverified');
  if (!isManagedPolicy(policy)) {
    if (policy.sync_state === 'unsupported' && !policy.configured && !policy.desired && !policy.effective &&
        (policy.provider === 'generic-acp' || policy.provider === 'model-api')) return 'read-only';
    throw new SessionPolicyError('unsupported');
  }
  // A fallback receipt cannot grant permissions on a different provider.
  // The sole portable plan is a verified read-only policy on both sides.
  if (policy.readbackProvider) {
    if (policy.sync_state !== 'effective' || policy.revision < 1 || !policy.proven_callable ||
        policy.last_source !== 'native_readback' || policy.execution_class !== 'interactive_bounded' ||
        !policy.configured || !policy.effective || nativePolicyIssue(policy) ||
        nativePermission(policy.provider, policy.configured) !== 'read-only' ||
        nativePermission(policy.readbackProvider, policy.effective) !== 'read-only' ||
        !policyChoices(policy).includes('plan')) throw new SessionPolicyError('unverified');
    return 'read-only';
  }
  // The service resolves the saved approval rule only for a matching call sandbox.
  const scoped = scopedExecutionSandbox(policy);
  if (scoped) {
    if (scoped === 'workspace-write' && policy.can_write !== true) throw new SessionPolicyError('forbidden');
    return scoped;
  }
  const { provider, configured, desired, effective, sync_state: status } = policy;
  if (!['declared', 'configured', 'effective'].includes(status) ||
      (status === 'configured' && !configured) || (status === 'effective' && !effective) ||
      (desired && !configured)) throw new SessionPolicyError('unverified');
  const saved = configured ? nativePermission(provider, configured) : 'read-only';
  const actual = effective && nativePermission(provider, effective);
  if (desired?.approval_policy && desired.approval_policy !== 'on-request') throw new SessionPolicyError('unsupported');
  if (desired?.sandbox === 'danger-full-access' ||
      ['auto', 'dontAsk', 'fullAccess', 'bypassPermissions', 'danger-full-access'].includes(desired?.permission_mode ?? '')) {
    throw new SessionPolicyError('unsafe');
  }
  const plan = desired?.sandbox === 'read-only' || ['read-only', 'plan'].includes(desired?.permission_mode ?? '');
  const ask = (provider === 'claude-cli' || managedAcp(provider)) && ['approval', 'default'].includes(desired?.permission_mode ?? '');
  if (ask || (plan && saved !== 'read-only') || (configured && actual && actual !== saved)) {
    throw new SessionPolicyError('unverified');
  }
  if (saved === 'workspace-write') {
    if (policy.can_write !== true) throw new SessionPolicyError('forbidden');
    if (status === 'declared' || (!desired && !effective)) throw new SessionPolicyError('unverified');
  }
  // A native readback from a single earlier turn cannot authorize writes on this call.
  if (!policyChoices(policy).includes(saved === 'read-only' ? 'plan' : 'workspace-write')) {
    throw new SessionPolicyError('unsupported');
  }
  return saved;
}
