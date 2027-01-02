import { afterEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import { SessionPolicyError, type SessionPolicy } from '../api/sessionPolicy';
import { resolveSessionPolicyForDispatch, sessionPolicyScope, useSessionPolicyStore } from './sessionPolicy';

const store = useSessionPolicyStore.getState;
const configured = { permission_mode: 'default' };
const policy: SessionPolicy = {
  provider: 'claude-cli', account_id: 'qa', session_id: 'work', sync_state: 'configured',
  revision: 2, revoked: false, proven_callable: false, can_write: true,
  desired: { permission_mode: 'approval' }, configured, effective: null,
  capabilities: {
    provider: 'claude-cli', can_readback_native: true, can_apply_permission_mode: true,
    can_apply_approval_policy: false, can_apply_sandbox: false,
    supported_permission_modes: ['default', 'plan', 'acceptEdits', 'bypassPermissions'],
    supported_permission_aliases: ['approval', 'plan', 'workspace-write', 'auto'],
    supported_approval_policies: [], supported_sandboxes: [],
  },
};

afterEach(() => {
  store().clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('session policy controls', () => {
  it('marks elevated settings unsafe while only offering bounded replacements to an owner', async () => {
    const elevated = { permission_mode: 'bypassPermissions' };
    vi.spyOn(cuemeshClient, 'getSessionPolicy').mockResolvedValue({ ...policy, desired: elevated, configured: elevated });
    const result = await store().load(sessionPolicyScope('work', 'agent'));
    expect(result).toMatchObject({ error: 'unsafe', canSave: true, choices: ['plan', 'approval', 'workspace-write'] });
  });

  it('only sends a single compare-and-set and never retries a conflicting PUT', async () => {
    let count = 0;
    const network = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/accounts/me')) return Response.json({ account_id: 'qa', subject_id: 'person', roles: ['owner'] });
      if (url.endsWith('/sessions')) return Response.json({ sessions: [{ id: 'work', agent_id: 'agent', status: 'open' }] });
      if (init.method === 'GET') return Response.json(policy);
      count++;
      return new Response('private diagnostic', { status: 409 });
    });
    vi.stubGlobal('fetch', network);
    const scope = sessionPolicyScope('work', 'agent');
    await store().load(scope);
    const first = store().save(scope, 'plan', 2);
    expect((await store().save(scope, 'approval', 2)).status).toBe('saving');
    expect(await first).toMatchObject({ status: 'conflict', error: 'conflict', canSave: false });
    expect(count).toBe(1);
    expect(JSON.stringify(store().state)).not.toContain('private');
  });

  it('clears a pending choice before the last authorization check can write', async () => {
    const requests: string[] = [];
    let reads = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      requests.push(init.method);
      if (url.endsWith('/accounts/me')) return Response.json({ account_id: 'qa', subject_id: 'person', roles: ['owner'] });
      if (url.endsWith('/sessions')) {
        if (++reads === 2) store().clear();
        return Response.json({ sessions: [{ id: 'work', agent_id: 'agent', status: 'open' }] });
      }
      return Response.json(policy);
    }));
    const scope = sessionPolicyScope('work', 'agent');
    await store().load(scope);
    const stale = await store().save(scope, 'plan', 2);
    expect(stale.status).toBe('stale');
    expect(store().state.status).toBe('idle');
    expect(requests).not.toContain('PUT');
  });

  it('refuses a provider change, unsafe readback or a broader effective mode than the saved plan', async () => {
    const get = vi.spyOn(cuemeshClient, 'getSessionPolicy');
    const args = { client: cuemeshClient, sessionId: 'work', agentId: 'agent', permissionMode: 'approval' as const,
      provider: 'claude-cli' as const, isCurrent: () => true };
    for (const value of ['acceptEdits', 'bypassPermissions']) {
      get.mockResolvedValueOnce({ ...policy, sync_state: 'effective', desired: { permission_mode: 'plan' },
        configured: { permission_mode: 'plan' }, effective: { permission_mode: value } });
      await expect(resolveSessionPolicyForDispatch(args)).rejects.toBeInstanceOf(SessionPolicyError);
    }
    get.mockResolvedValueOnce({ ...policy, provider: 'generic-acp' });
    await expect(resolveSessionPolicyForDispatch(args)).rejects.toMatchObject({ code: 'stale' });
  });

  it('keeps unsupported native sync distinct from a missing legacy endpoint', async () => {
    const generic: SessionPolicy = { ...policy, provider: 'generic-acp', sync_state: 'unsupported',
      desired: null, configured: null, capabilities: { ...policy.capabilities, provider: 'generic-acp', can_readback_native: false } };
    const get = vi.spyOn(cuemeshClient, 'getSessionPolicy').mockResolvedValue(generic);
    const scope = sessionPolicyScope('work', 'agent');
    expect(await store().load(scope)).toMatchObject({ status: 'unsupported', canSave: false, choices: [], policy: generic });
    const args = { client: cuemeshClient, sessionId: 'work', agentId: 'agent', permissionMode: 'auto' as const, isCurrent: () => true };
    expect(await resolveSessionPolicyForDispatch(args)).toEqual({ source: 'unsupported', policy: generic });
    store().clear();
    get.mockRejectedValueOnce(new SessionPolicyError('legacy'));
    expect(await resolveSessionPolicyForDispatch(args)).toEqual({ source: 'legacy', permission_mode: 'workspace-write', policy: null });
  });

  it('reveals a newly revoked grant and stops dispatch without a PUT', async () => {
    const get = vi.spyOn(cuemeshClient, 'getSessionPolicy').mockResolvedValue(policy);
    const put = vi.spyOn(cuemeshClient, 'updateSessionPolicy');
    const scope = sessionPolicyScope('work', 'agent');
    await store().load(scope);
    get.mockResolvedValue({ ...policy, revision: 3, revoked: true, sync_state: 'revoked', configured: null });
    await expect(resolveSessionPolicyForDispatch({
      client: cuemeshClient, sessionId: 'work', agentId: 'agent', permissionMode: 'auto', isCurrent: () => true,
    })).rejects.toMatchObject({ code: 'revoked' });
    expect(store().state).toMatchObject({ scope, status: 'revoked', canSave: false });
    await store().save(scope, 'approval', 3);
    expect(put).not.toHaveBeenCalled();
  });

  it('exposes a 409 without retrying and rejects saves from the old scope', async () => {
    const get = vi.spyOn(cuemeshClient, 'getSessionPolicy').mockResolvedValue(policy);
    const put = vi.spyOn(cuemeshClient, 'updateSessionPolicy').mockRejectedValue(new SessionPolicyError('conflict'));
    const scope = sessionPolicyScope('work', 'agent');
    await store().load(scope);
    await store().save({ ...scope, agentId: 'other' }, 'plan', 2);
    await store().save(scope, 'plan', 1);
    expect(put).not.toHaveBeenCalled();
    expect(await store().save(scope, 'plan', 2)).toMatchObject({ status: 'conflict', canSave: false, policy: null });
    await store().save(scope, 'plan', 2);
    expect(put).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('never publishes a late read over another agent and session', async () => {
    let finish!: (result: SessionPolicy) => void;
    const delayed = new Promise<SessionPolicy>(resolve => { finish = resolve; });
    vi.spyOn(cuemeshClient, 'getSessionPolicy').mockReturnValueOnce(delayed)
      .mockResolvedValueOnce({ ...policy, session_id: 'new' });
    const pending = store().load(sessionPolicyScope('work', 'agent'));
    const next = await store().load(sessionPolicyScope('new', 'other'));
    finish(policy);
    expect((await pending).status).toBe('stale');
    expect(store().state).toBe(next);
  });

  it('omits the local override for a managed session and never equates a native readback with a pin', async () => {
    const get = vi.spyOn(cuemeshClient, 'getSessionPolicy').mockResolvedValue(policy);
    const args = { client: cuemeshClient, sessionId: 'work', agentId: 'agent', permissionMode: 'auto' as const,
      provider: 'claude-cli' as const, isCurrent: () => true };
    expect(await resolveSessionPolicyForDispatch(args)).toEqual({ source: 'session', policy });
    const native: SessionPolicy = { ...policy, revision: 12, sync_state: 'effective', last_source: 'native_readback',
      configured: null, desired: null, effective: { permission_mode: 'default', model: 'qa' }, proven_callable: true };
    get.mockResolvedValue(native);
    const result = await resolveSessionPolicyForDispatch(args);
    expect(result).toEqual({ source: 'session', policy: native });
    expect(result.policy.configured).toBeNull();
    expect(await resolveSessionPolicyForDispatch({ ...args, sessionId: 'draft:agent' })).toEqual({
      source: 'local', permission_mode: 'workspace-write', policy: null,
    });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('writes only on explicit user choice, with exact identity and revision, and keeps configured distinct from effective', async () => {
    const writes: unknown[] = [];
    const transport = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/accounts/me')) return Response.json({ account_id: 'qa', subject_id: 'qa-owner', roles: ['owner'] });
      if (url.endsWith('/sessions')) return Response.json({ sessions: [{ id: 'work', agent_id: 'agent', status: 'open' }] });
      if (!url.endsWith('/sessions/work/policy')) throw new Error('Unexpected route');
      const updated = { ...policy, revision: 3, desired: { permission_mode: 'workspace-write' },
        configured: { permission_mode: 'acceptEdits' } };
      if (init.method === 'GET') return Response.json(writes.length ? updated : policy);
      if (init.method !== 'PUT') throw new Error('Unexpected operation');
      writes.push(JSON.parse(String(init.body)));
      return Response.json(updated);
    });
    vi.stubGlobal('fetch', transport);
    const scope = sessionPolicyScope('work', 'agent');
    const saved = await store().load(scope);
    expect(saved.choices).toEqual(['plan', 'approval', 'workspace-write']);
    expect(writes).toEqual([]);
    const result = await store().save(scope, 'workspace-write', saved.policy.revision);
    expect(writes).toEqual([{ session_id: 'work', account_id: 'qa', expected_revision: 2, permission_mode: 'workspace-write' }]);
    expect(result).toMatchObject({ status: 'ready', policy: {
      revision: 3, sync_state: 'configured', configured: { permission_mode: 'acceptEdits' }, effective: null,
    } });
  });

  it('keeps drafts local and distinguishes saved policy from actual native readback', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Network disabled'); }));
    const get = vi.spyOn(cuemeshClient, 'getSessionPolicy').mockResolvedValue(policy);
    expect(sessionPolicyScope('draft:agent:1', 'agent')).toBeNull();
    expect(await store().load(null)).toMatchObject({ status: 'idle', policy: null, canSave: false });
    expect(get).not.toHaveBeenCalled();
    const scope = sessionPolicyScope('work', 'agent');
    const saved = await store().load(scope);
    expect(saved).toMatchObject({ scope, status: 'ready', canSave: true, error: null,
      policy: { configured, effective: null, proven_callable: false } });
    const effective: SessionPolicy = { ...policy, revision: 3, sync_state: 'effective', effective: configured, proven_callable: true };
    get.mockResolvedValue(effective);
    expect((await store().load(scope)).policy).toEqual(effective);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('keeps a rejected root-denial policy ready but non-callable without raw prose', async () => {
    const scope = sessionPolicyScope('work', 'agent');
    vi.spyOn(cuemeshClient, 'getSessionPolicy').mockResolvedValue({
      ...policy, revision: 4, sync_state: 'rejected', rejection_reason: 'workspace_root_denied',
      desired: { sandbox: 'workspace-write', approval_policy: 'never' },
    });
    const loaded = await store().load(scope);
    expect(loaded).toMatchObject({ status: 'ready', choices: [], canSave: false, error: 'unverified',
      policy: { sync_state: 'rejected', rejection_reason: 'workspace_root_denied' } });
    expect(JSON.stringify(loaded)).not.toContain('Codex');
    await expect(resolveSessionPolicyForDispatch({
      client: cuemeshClient, sessionId: 'work', agentId: 'agent', permissionMode: 'approval',
      observed: loaded.policy, isCurrent: () => true,
    })).rejects.toMatchObject({ code: 'unverified' });
  });
});
