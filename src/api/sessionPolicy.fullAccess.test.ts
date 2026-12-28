import { describe, expect, it, vi } from 'vitest';
import {
  fullAccessTransition, nativePolicyIssue, policyChoices, type PolicyValues, type SessionPolicy,
} from './sessionPolicy';

// Exercise provider classification in isolation. This double cannot grant or submit anything.
vi.mock('./foregroundPolicyClient', () => ({
  foregroundPolicyClient: Object.freeze({ prepare: async () => null }),
}));

const full = { permission_mode: 'danger-full-access', sandbox: 'danger-full-access', approval_policy: 'never' };
const limited = { permission_mode: 'workspace-write', sandbox: 'workspace-write', approval_policy: 'on-request' };
const bypass = { permission_mode: 'bypassPermissions' };

function native(claude = false): SessionPolicy {
  const provider = claude ? 'claude-cli' : 'codex-app-server';
  return {
    session_id: 'ses_fixture', account_id: 'default', provider, revision: 2, sync_state: 'configured',
    revoked: false, proven_callable: false, can_write: true, last_source: 'http',
    desired: { permission_mode: claude ? 'bypassPermissions' : 'danger-full-access' },
    configured: claude ? bypass : full, effective: null,
    capabilities: {
      provider, full_access_per_run: true, can_apply_permission_mode: true, can_readback_native: true,
      can_apply_sandbox: !claude, can_apply_approval_policy: !claude,
      supported_permission_modes: claude ? ['plan', 'default', 'acceptEdits', 'bypassPermissions']
        : ['read-only', 'workspace-write', 'danger-full-access'],
      supported_permission_aliases: ['plan', 'approval', 'workspace-write', 'auto'],
      supported_sandboxes: claude ? [] : ['read-only', 'workspace-write', 'danger-full-access'],
      supported_approval_policies: claude ? [] : ['on-request', 'never'],
    },
  };
}

describe('native full-access dialog eligibility', () => {
  it.each([false, true])('distinguishes a new policy from an exact saved choice without relaxing ordinary admission (Claude %s)', claude => {
    const policy = native(claude);
    expect(fullAccessTransition({ ...policy, sync_state: 'declared', revision: 0,
      last_source: undefined, desired: null, configured: null })).toBe(claude ? null : 'select');
    expect(fullAccessTransition(policy)).toBe(claude ? null : 'reconfirm');
    const effective: SessionPolicy = {
      ...policy, sync_state: 'effective', last_source: 'native_readback', proven_callable: true,
      effective: { ...policy.configured, model: 'fixture-model' },
    };
    expect(fullAccessTransition(effective)).toBe(claude ? null : 'reconfirm');
    expect(fullAccessTransition({ ...effective, configured: null, desired: null })).toBeNull();
    expect(nativePolicyIssue(effective)).toBe('unsafe');
    expect(policyChoices(effective)).toEqual(['plan', 'approval', 'workspace-write']);
  });

  it.each([
    { permission_mode: 'auto' }, { permission_mode: 'bypassPermissions' }, { permission_mode: 'plan' },
    { permission_mode: 'danger-full-access', sandbox: 'read-only' }, { approval_policy: 'never' },
    { sandbox: 'danger-full-access' }, { sandbox: 'danger-full-access', approval_policy: 'on-request' },
  ] as PolicyValues[])('refuses contradictory or incomplete Codex intent %j', desired => {
    expect(fullAccessTransition({ ...native(), desired })).toBeNull();
  });

  it('requires all native Codex fields to agree even when a single setting appears elevated', () => {
    const policy = native();
    expect(fullAccessTransition({ ...policy, desired: { sandbox: 'danger-full-access', approval_policy: 'never' } })).toBe('reconfirm');
    for (const config of [limited, { ...full, permission_mode: 'auto' }, { ...full, sandbox: 'read-only' },
      { ...full, approval_policy: 'on-request' }, { sandbox: 'danger-full-access', approval_policy: 'never' }]) {
      expect(fullAccessTransition({ ...policy, configured: config })).toBeNull();
      expect(fullAccessTransition({ ...policy, sync_state: 'effective', effective: config })).toBeNull();
    }
    expect(fullAccessTransition({ ...policy, desired: { permission_mode: 'auto' }, configured: limited })).toBeNull();
  });

  it('refuses any Claude sandbox, explicit approval rule or contradictory readback', () => {
    const policy = native(true);
    for (const values of [{ ...bypass, sandbox: 'read-only' }, { ...bypass, approval_policy: 'never' },
      { permission_mode: 'danger-full-access' }, { permission_mode: 'auto' }, { permission_mode: 'default' }]) {
      expect(fullAccessTransition({ ...policy, configured: values })).toBeNull();
      expect(fullAccessTransition({ ...policy, desired: values })).toBeNull();
      expect(fullAccessTransition({ ...policy, sync_state: 'effective', effective: values })).toBeNull();
    }
  });

  it('rejects partial capabilities, unsupported providers and unverifiable revisions', () => {
    const policy = native();
    for (const caps of [{ full_access_per_run: undefined }, { can_readback_native: false }, { can_apply_permission_mode: false },
      { can_apply_sandbox: false }, { can_apply_approval_policy: false }, { supported_permission_modes: ['auto'] },
      { supported_sandboxes: ['workspace-write'] }, { supported_approval_policies: ['on-request'] }]) {
      expect(fullAccessTransition({ ...policy, capabilities: { ...policy.capabilities, ...caps } })).toBeNull();
    }
    for (const provider of ['generic-acp', 'model-api'] as const) {
      expect(fullAccessTransition({ ...policy, provider, capabilities: { ...policy.capabilities, provider } })).toBeNull();
    }
    for (const sync_state of ['declared', 'unsupported', 'revoked', 'pending', 'rejected', 'drift', 'effective'] as const) {
      expect(fullAccessTransition({ ...policy, sync_state })).toBeNull();
    }
    expect(fullAccessTransition({ ...policy, revoked: true })).toBeNull();
    expect(fullAccessTransition({ ...policy, revision: Number.MAX_SAFE_INTEGER })).toBeNull();
  });
});
