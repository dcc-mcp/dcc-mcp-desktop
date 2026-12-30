import { afterEach, describe, expect, it, vi } from 'vitest';
import { CueMeshClient } from './cuemeshClient';
import {
  initializeNewChatPolicy, nativePolicyIssue, policyChoices, resolveBoundSessionPolicy, scopedExecutionSandbox,
  type SessionPolicy, type SessionPolicyScope,
} from './sessionPolicy';

const origin = 'http://127.0.0.1:7474';
const scope: SessionPolicyScope = { sessionId: 'new-chat', agentId: 'local-agent', connectionRevision: 0 };
const fresh: SessionPolicy = {
  session_id: scope.sessionId, account_id: 'default', provider: 'codex-app-server',
  revision: 0, sync_state: 'declared', desired: null, configured: null, effective: null,
  revoked: false, proven_callable: false,
  capabilities: {
    provider: 'codex-app-server', can_apply_permission_mode: true, can_apply_sandbox: true,
    can_apply_approval_policy: true, can_readback_native: true, can_apply_scoped_non_interactive: true,
    supported_permission_aliases: ['plan', 'approval', 'workspace-write'],
    supported_permission_modes: ['read-only', 'workspace-write', 'danger-full-access'],
    supported_sandboxes: ['read-only', 'workspace-write', 'danger-full-access'],
    supported_approval_policies: ['never', 'on-request'],
    supported_scoped_non_interactive_sandboxes: ['read-only', 'workspace-write'],
  },
};
const desired = { sandbox: 'workspace-write', approval_policy: 'never' };
const configured = { ...desired, permission_mode: desired.sandbox };
const saved: SessionPolicy = {
  ...fresh, desired, configured, revision: 1, sync_state: 'configured', execution_class: 'scoped_non_interactive',
};
const confirmed: SessionPolicy = {
  ...saved, revision: 3, effective: { ...configured, model: 'sample' }, sync_state: 'effective',
  last_source: 'native_readback', proven_callable: true,
};

function transport(response: SessionPolicy = saved, initial = fresh, session = {}, principal = {}, after = response,
  preference?: unknown) {
  const client = new CueMeshClient(origin, origin, 'fixture');
  let policy = initial;
  const writes: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/accounts/me')) return Response.json({
      account_id: 'default', subject_id: 'local-owner', roles: ['owner'], auth_method: 'loopback', scopes: ['*'], ...principal,
    });
    if (url.endsWith('/sessions')) return Response.json({ sessions: [
      { id: scope.sessionId, agent_id: scope.agentId, status: 'open', ...session },
    ] });
    expect(url).toBe(origin + '/api/v1/sessions/new-chat/policy');
    if (init.method === 'PUT') {
      writes.push(JSON.parse(String(init.body)));
      policy = after;
      return Response.json(response);
    }
    return Response.json({ ...policy, native_default: preference });
  }));
  return { client, writes, setPolicy: (next: SessionPolicy) => { policy = next; } };
}
afterEach(() => { vi.unstubAllGlobals(); });

describe('bounded execution policy contract', () => {
  it.each(['untrusted', 'on-failure'])('preserves %s and the exact native sandbox on readback', async approval_policy => {
    for (const sandbox of ['workspace-write', 'read-only']) {
      const pair = { sandbox, approval_policy };
      const start = { ...fresh, capabilities: { ...fresh.capabilities,
        supported_approval_policies: ['never', 'on-request', 'untrusted', 'on-failure'] } };
      const result: SessionPolicy = {
        ...start, sync_state: 'configured', execution_class: 'interactive_bounded', revision: 1,
        desired: pair, configured: { ...pair, permission_mode: sandbox },
      };
      const { client, writes } = transport(result, start, {}, {}, result, { state: 'configured', values: pair });
      const received = await initializeNewChatPolicy(client, scope, start.provider, 'inherit', () => true);
      expect(received.configured).toEqual(result.configured);
      expect(writes).toEqual([{ session_id: scope.sessionId, account_id: 'default', expected_revision: 0, ...pair }]);
      expect(nativePolicyIssue(received)).toBeNull();
    }
  });

  it.each([['plan', 'plan'], ['default', 'approval'], ['acceptEdits', 'workspace-write'], [null, 'workspace-write']])(
    'negotiates the Claude CLI default %s without Codex fields', async (mode, choice) => {
      const start: SessionPolicy = { ...fresh, provider: 'claude-cli', capabilities: {
        ...fresh.capabilities, provider: 'claude-cli', can_apply_sandbox: false, can_apply_approval_policy: false,
        can_apply_scoped_non_interactive: false, supported_sandboxes: [], supported_approval_policies: [],
        supported_scoped_non_interactive_sandboxes: [], supported_permission_modes: ['plan', 'default', 'acceptEdits', 'bypassPermissions'],
      } };
      const result: SessionPolicy = { ...start, revision: 1, sync_state: 'configured', execution_class: 'interactive_bounded',
        desired: { permission_mode: choice! }, configured: { permission_mode: mode ?? 'acceptEdits' } };
      const { client, writes } = transport(result, start, {}, {}, result, mode
        ? { state: 'configured', values: { permission_mode: mode } } : { state: 'unset' });
      const received = await initializeNewChatPolicy(client, scope, start.provider, 'inherit', () => true);
      expect(received.configured).toEqual(result.configured);
      expect(writes).toEqual([{ session_id: scope.sessionId, account_id: 'default', expected_revision: 0, permission_mode: choice }]);
    });
  it('does not report a successful click if the session still returns its previous choice', async () => {
    const { client, writes } = transport(saved, fresh, {}, {}, fresh);
    const original = await client.getSessionPolicy(scope);
    await expect(client.updateSessionPolicy(scope, 'scoped', original, () => true)).rejects.toMatchObject({ code: 'conflict' });
    expect(writes).toHaveLength(1);
  });
  it('verifies the exact configured mode on readback even if the revision matches', async () => {
    const { client } = transport(saved, fresh, {}, {}, { ...saved, configured: { ...configured, approval_policy: 'on-request' } });
    const original = await client.getSessionPolicy(scope);
    await expect(client.updateSessionPolicy(scope, 'scoped', original, () => true)).rejects.toMatchObject({ code: 'unverified' });
  });
  it('initializes only a new local chat, preserving explicit Ask with a separate wire value', async () => {
    const ask: SessionPolicy = {
      ...saved, execution_class: 'interactive_bounded', desired: { permission_mode: 'approval' },
      configured: { ...configured, approval_policy: 'on-request' },
    };
    for (const choice of ['approval', 'scoped'] as const) {
      const expected = choice === 'approval' ? ask : saved;
      const { client, writes } = transport(expected, fresh, {}, { auth_method: 'static_token' });
      const result = await initializeNewChatPolicy(client, scope, fresh.provider, choice, () => true);
      expect(result).toMatchObject(expected);
      expect(writes).toEqual([{ session_id: scope.sessionId, account_id: 'default', expected_revision: 0,
        ...expected.desired }]);
    }
  });

  it('leaves saved, reset, shared, external, unsupported and non-owner sessions untouched', async () => {
    for (const initial of [confirmed, saved, { ...fresh, revision: 4 }, { ...fresh, revoked: true },
      { ...fresh, capabilities: { ...fresh.capabilities, can_apply_scoped_non_interactive: false } }]) {
      const { client, writes } = transport(saved, initial);
      const result = await initializeNewChatPolicy(client, scope, fresh.provider, 'scoped', () => true);
      expect(result.revision).toBe(initial.revision);
      expect(writes).toHaveLength(0);
    }
    for (const session of [{ archived: true }, { thread_kind: 'voice' }, { forked_from: 'parent' },
      { external_id: 'remote' }, { has_voice: true }, { is_default_inbox: true }]) {
      const { client, writes } = transport(saved, fresh, session);
      await initializeNewChatPolicy(client, scope, fresh.provider, 'scoped', () => true);
      expect(writes).toHaveLength(0);
    }
    for (const principal of [{ roles: ['viewer'] }, { subject_id: 'another' }, { scopes: [] }, { auth_method: 'remote' }]) {
      const { client, writes } = transport(saved, fresh, {}, principal);
      await initializeNewChatPolicy(client, scope, fresh.provider, 'scoped', () => true);
      expect(writes).toHaveLength(0);
    }
  });

  it('refuses stale setup, provider substitution and an owner change during initialization', async () => {
    const session = { archived: false };
    const { client, writes } = transport(saved, fresh, session);
    await expect(initializeNewChatPolicy(client, scope, 'claude-cli', 'scoped', () => true)).rejects.toMatchObject({ code: 'stale' });
    await expect(initializeNewChatPolicy(client, scope, fresh.provider, 'scoped', () => false)).rejects.toMatchObject({ code: 'stale' });
    let count = 0;
    await expect(initializeNewChatPolicy(client, scope, fresh.provider, 'scoped', () => {
      if (++count === 2) session.archived = true;
      return true;
    })).rejects.toMatchObject({ code: 'stale' });
    expect(writes).toHaveLength(0);
  });

  it('writes an explicit scope once and consumes the real native projection without a turn override', async () => {
    const { client, writes, setPolicy } = transport();
    const before = await client.getSessionPolicy(scope);
    expect(policyChoices(before)).toContain('scoped');
    const result = await client.updateSessionPolicy(scope, 'scoped', before, () => true);
    expect(writes).toEqual([{ session_id: scope.sessionId, account_id: 'default', expected_revision: 0, ...desired }]);
    expect(result).toMatchObject(saved);
    expect(scopedExecutionSandbox(result)).toBe('workspace-write');
    setPolicy(confirmed);
    const proof = await resolveBoundSessionPolicy({
      client, sessionId: scope.sessionId, agentId: scope.agentId, provider: fresh.provider,
      permissionMode: 'approval', isCurrent: () => true,
    });
    expect(proof).toMatchObject({ source: 'session', policy: confirmed });
    expect(proof).not.toHaveProperty('permission_mode');
    expect(writes).toHaveLength(1);
  });

  it('rejects incomplete or changed capability before writing', async () => {
    for (const patch of [
      { can_apply_scoped_non_interactive: false }, { supported_scoped_non_interactive_sandboxes: ['read-only'] },
      { supported_approval_policies: ['on-request'] }, { can_readback_native: false }, { can_apply_sandbox: false },
    ] satisfies Partial<SessionPolicy['capabilities']>[]) {
      const { client, writes, setPolicy } = transport();
      const previous = await client.getSessionPolicy(scope);
      const next = { ...fresh, capabilities: { ...fresh.capabilities, ...patch } };
      setPolicy(next);
      expect(policyChoices(next)).not.toContain('scoped');
      await expect(client.updateSessionPolicy(scope, 'scoped', previous, () => true)).rejects.toMatchObject({ code: 'unsupported' });
      expect(writes).toHaveLength(0);
    }
  });

  it('requires exact bounded intent, saved settings and engine evidence even with a matching class label', async () => {
    for (const patch of [
      { execution_class: undefined }, { execution_class: 'elevated_bypass' }, { desired: null },
      { desired: { approval_policy: 'never' } }, { configured: { ...configured, permission_mode: 'auto' } },
      { effective: { ...configured, sandbox: 'danger-full-access' } },
      { effective: { ...configured, approval_policy: 'on-request' } },
      { effective: { ...configured, sandbox: 'read-only', permission_mode: 'read-only' } },
      { last_source: 'http' }, { sync_state: 'drift' }, { revoked: true },
    ] as Partial<SessionPolicy>[]) {
      const policy = { ...confirmed, ...patch };
      expect(scopedExecutionSandbox(policy)).toBeNull();
      expect(nativePolicyIssue(policy)).toBeTruthy();
      const { client, writes } = transport(saved, policy);
      await expect(resolveBoundSessionPolicy({
        client, sessionId: scope.sessionId, agentId: scope.agentId, provider: fresh.provider,
        permissionMode: 'auto', isCurrent: () => true,
      })).rejects.toThrow('Session policy');
      expect(writes).toHaveLength(0);
    }
  });

  it('refuses a mismatched acknowledgement and never resubmits it', async () => {
    for (const change of [
      { ...saved, desired: { permission_mode: 'approval' } },
      { ...saved, configured: { ...configured, approval_policy: 'on-request' } },
      { ...saved, execution_class: undefined }, { ...saved, revision: 2 },
    ]) {
      const { client, writes } = transport(change);
      await expect(client.updateSessionPolicy(scope, 'scoped', await client.getSessionPolicy(scope), () => true))
        .rejects.toMatchObject({ code: 'unverified' });
      expect(writes).toHaveLength(1);
    }
  });
});
