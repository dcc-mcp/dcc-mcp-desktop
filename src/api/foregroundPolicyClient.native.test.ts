import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasPrivateRegistration, nativePolicyClient } from './foregroundPolicyClient';
import { CueMeshClient } from './cuemeshClient';
import * as platform from '../platform/platformAdapter';
import type { SessionPolicy } from './sessionPolicy';

const origin = 'http://127.0.0.1:7474';
const selection = { sessionId: 'local-chat', agentId: 'agent', connectionRevision: 0 };
const scope = { session_id: selection.sessionId, agent_id: selection.agentId, account_id: 'default',
  provider: 'codex-app-server', expected_revision: 1 };
const base: SessionPolicy = {
  session_id: selection.sessionId, account_id: 'default', provider: 'codex-app-server', revision: 1,
  sync_state: 'configured', revoked: false, proven_callable: false, desired: { permission_mode: 'approval' },
  configured: { sandbox: 'workspace-write', permission_mode: 'workspace-write', approval_policy: 'on-request' },
  effective: null, capabilities: {
    provider: 'codex-app-server', can_readback_native: true, can_apply_permission_mode: true,
    can_apply_sandbox: true, can_apply_approval_policy: true, supported_permission_aliases: ['plan', 'approval'],
    supported_sandboxes: ['read-only', 'workspace-write', 'danger-full-access'],
    supported_permission_modes: ['read-only', 'workspace-write', 'danger-full-access'],
    supported_approval_policies: ['never', 'on-request'],
  },
};
let row: SessionPolicy;
const client = new CueMeshClient(origin, origin);
const read = () => client.getSessionPolicy(selection);
const owner = { origin, current: () => true, read };
const context = { kind: 'other', app: 'desktop', origin_source: 'desktop', attrs: {} };
const turn = { origin, fullAccess: scope, content: 'Synthetic direct input', context, options: { model: 'example' }, stillCurrent: () => true };

beforeEach(() => {
  row = structuredClone(base);
  vi.spyOn(platform, 'usesManagedCueMeshOrigin').mockImplementation(value => value === origin);
  vi.stubGlobal('fetch', vi.fn(async (url: string, request: RequestInit) => {
    expect(request.method).toBe('GET');
    if (url.endsWith('/accounts/me')) return Response.json({
      account_id: 'default', roles: ['owner'], subject_id: 'local-owner', auth_method: 'loopback', scopes: ['*'],
    });
    if (url.endsWith('/sessions')) return Response.json({ sessions: [
      { id: selection.sessionId, agent_id: selection.agentId, status: 'open' },
    ] });
    return Response.json(row);
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('private foreground permission transport', () => {
  it('checks native scope before both configuration and dispatch and reads back the same principal', async () => {
    const native = vi.fn(async ({ action }) => {
      if (action.kind === 'configure') {
        row = { ...row, revision: 2, execution_class: 'elevated_bypass', desired: { permission_mode: 'danger-full-access' },
          configured: { permission_mode: 'danger-full-access', sandbox: 'danger-full-access', approval_policy: 'never' } };
      }
      return { scope, revision: row.revision, verified: true };
    });
    const api = nativePolicyClient(native);
    const current = await read();
    const proof = await api.prepare(selection, current, owner);
    expect(hasPrivateRegistration(current)).toBe(true);
    expect(hasPrivateRegistration(structuredClone(current))).toBe(false);
    expect(proof.current(selection)).toBe(true);
    expect(proof.current({ ...selection, sessionId: 'foreign' })).toBe(false);
    await proof.verify(() => true);
    const saved = await proof.confirm(() => true);
    expect(saved.revision).toBe(2);
    expect(native.mock.calls.map(([args]) => args.action.kind)).toEqual(['inspect','inspect','configure']);
    await expect(proof.confirm(() => true)).rejects.toMatchObject({ code: 'stale' });
    await expect(proof.verify(() => false)).rejects.toMatchObject({ code: 'stale' });
    current.revision++;
    expect(proof.current(selection)).toBe(false);
  });

  it('keeps a missing or foreign native inspection disabled even when a public capability is present', async () => {
    for (const reply of [null, {}, { scope, revision: 2, verified: true },
      { scope: { ...scope, provider: 'claude-cli' }, revision: 1, verified: true },
      { scope, revision: 1, verified: false }]) {
      const policy = await read();
      const api = nativePolicyClient(async () => reply);
      expect(await api.prepare(selection, policy, owner)).toBeNull();
      expect(hasPrivateRegistration(policy)).toBe(false);
    }
    const native = vi.fn();
    const api = nativePolicyClient(native);
    expect(await api.prepare(selection, await read(), { ...owner, current: () => false })).toBeNull();
    expect(await api.prepare(selection, await read(), { ...owner, origin: 'https://invalid.example' })).toBeNull();
    expect(native).not.toHaveBeenCalled();
  });

  it('handles a changed grant, cancellation and rejected requests without retry or provider details', async () => {
    const first = { scope, revision: 1, verified: true };
    for (const [cause, code] of [['policy_cancelled','cancelled'],['policy_conflict','conflict'],['internal detail','unverified']]) {
      const native = vi.fn().mockResolvedValueOnce(first).mockRejectedValueOnce(cause);
      const proof = await nativePolicyClient(native).prepare(selection, await read(), owner);
      await expect(proof.confirm(() => true)).rejects.toMatchObject({ code });
      expect(native).toHaveBeenCalledTimes(2);
    }
    const native = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce({ ...first, revision: 2 });
    const proof = await nativePolicyClient(native).prepare(selection, await read(), owner);
    await expect(proof.confirm(() => true)).rejects.toMatchObject({ code: 'unverified' });
  });

  it('keeps an accepted run receipt if the operator changes focus after dispatch', async () => {
    let focused = true;
    const native = vi.fn(async () => {
      focused = false;
      return { id: 'accepted', status: 'running', full_access: scope, session_id: scope.session_id, agent_id: scope.agent_id };
    });
    const request = { ...turn, stillCurrent: () => focused };
    const api = nativePolicyClient(native);
    await expect(api.submit(request)).resolves.toMatchObject({ id: 'accepted' });
    await expect(api.submit(request)).rejects.toMatchObject({ code: 'unsafe' });
    expect(native).toHaveBeenCalledOnce();
  });

  it('binds the explicit turn to the same account, session and revision and never accepts background options', async () => {
    const run = { id: 'run', status: 'running', full_access: scope, session_id: scope.session_id, agent_id: scope.agent_id };
    const native = vi.fn().mockResolvedValueOnce(run).mockResolvedValueOnce({ ...run, session_id: 'peer' });
    const api = nativePolicyClient(native);
    expect(await api.submit(turn)).toMatchObject({ id: 'run' });
    expect(native).toHaveBeenCalledWith({ origin, scope, action: { kind: 'submit', content: turn.content, options: turn.options } });
    await expect(api.submit(turn)).rejects.toMatchObject({ code: 'unverified' });
    for (const change of [{ options: { persistent: true } }, { stillCurrent: () => false }, { options: { permission_mode: 'auto' } },
      { context: { ...context, kind: 'voice' } }, { context: { ...context, attrs: { desktop_file_refs: ['item'] } } },
      { context: { ...context, target: 'other' } }]) {
      await expect(api.submit({ ...turn, ...change })).rejects.toMatchObject({ code: 'unsafe' });
    }
    expect(native).toHaveBeenCalledTimes(2);
  });
});
