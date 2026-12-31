import type { PolicyProvider, SessionPolicy, SessionPolicyChoice } from './sessionPolicy';

export interface NativeAsk {
  readonly sandbox: 'read-only' | 'workspace-write';
  readonly approval_policy: 'untrusted' | 'on-failure';
}

export type NativePermission = Exclude<SessionPolicyChoice, 'inherit'> | NativeAsk | 'full' | 'unset' | 'unavailable';

export function supportsNativeAsk(policy: SessionPolicy, value: NativeAsk): boolean {
  const caps = policy.capabilities;
  return policy.provider === 'codex-app-server' && caps.can_apply_sandbox && caps.can_apply_approval_policy &&
    caps.supported_sandboxes.includes(value.sandbox) && caps.supported_permission_modes.includes(value.sandbox) &&
    caps.supported_approval_policies.includes(value.approval_policy);
}

function object(raw: unknown): raw is Record<string, unknown> {
  return !!raw && typeof raw === 'object' && !Array.isArray(raw);
}

/** Only the settings projection from the owning runtime can select a default.
 * A preference never serves as the confirmation for an unrestricted turn. */
export function nativePermission(provider: PolicyProvider, raw: unknown): NativePermission | undefined {
  if (raw == null) return;
  if (!object(raw)) return 'unavailable';
  if (raw.state === 'unset' && raw.values == null) return 'unset';
  if (raw.state !== 'configured' || !object(raw.values)) return 'unavailable';
  const config = raw.values;
  if (provider === 'codex-app-server' && config.permission_mode == null) {
    const approval = config.approval_policy;
    if (config.sandbox === 'danger-full-access' && (approval === 'never' || approval === undefined)) return 'full';
    if ((config.sandbox === 'read-only' || config.sandbox === 'workspace-write') &&
        (approval === 'untrusted' || approval === 'on-failure')) {
      return { sandbox: config.sandbox, approval_policy: approval };
    }
    if (config.sandbox === 'read-only') {
      if (approval === 'never') return 'scoped-read';
      if (approval === 'on-request') return 'plan';
    }
    if (config.sandbox === 'workspace-write') {
      if (approval === 'never') return 'scoped';
      if (approval === 'on-request') return 'approval';
    }
  }
  if (provider === 'claude-cli' && config.sandbox == null && config.approval_policy == null) {
    switch (config.permission_mode) {
      case 'plan': return 'plan';
      case 'default': return 'approval';
      case 'acceptEdits': return 'workspace-write';
      case 'bypassPermissions': return 'full';
    }
  }
  if ((provider === 'antigravity-acp' || provider === 'workbuddy-code') &&
      config.sandbox == null && config.approval_policy == null) {
    const mode = config.permission_mode;
    if (mode === 'default') return 'approval';
    if (mode === 'plan') return 'plan';
    if (mode === 'auto') return 'native-auto';
    if (mode === (provider === 'antigravity-acp' ? 'accept-edits' : 'acceptEdits')) return 'workspace-write';
    if (provider === 'workbuddy-code' && mode === 'dontAsk') return 'preapproved';
    // WorkBuddy advertises two distinct unrestricted modes. The desktop
    // confirmation contract supports only an explicit fullAccess request.
    if (provider === 'workbuddy-code' && mode === 'fullAccess') return 'full';
  }
  return 'unavailable';
}

export function inheritedChoice(policy: SessionPolicy): Exclude<NativePermission, 'unset'> {
  if (policy.native_default && policy.native_default !== 'unset') return policy.native_default;
  if (policy.capabilities.can_apply_scoped_non_interactive === true &&
      policy.capabilities.supported_scoped_non_interactive_sandboxes?.includes('workspace-write')) return 'scoped';
  if (['claude-cli', 'antigravity-acp', 'workbuddy-code'].includes(policy.provider) &&
      policy.capabilities.supported_permission_modes.includes(policy.provider === 'antigravity-acp' ? 'accept-edits' : 'acceptEdits')) {
    return 'workspace-write';
  }
  return 'unavailable';
}
