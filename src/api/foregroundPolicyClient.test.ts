import { afterEach, describe, expect, it, vi } from 'vitest';
import { foregroundPolicyClient, hasPrivateRegistration, nativePolicyClient } from './foregroundPolicyClient';
import {
  fullAccessTransition, nativePolicyIssue, policyChoices, prepareSessionFullAccess, reviewPrerequisite,
  readPolicyProof, readSessionPolicy, resolveBoundSessionPolicy, writeSessionPolicy,
  type SessionPolicy, type SessionPolicyChoice,
} from './sessionPolicy';

const transport = vi.hoisted(() => vi.fn());
const invoke = vi.hoisted(() => vi.fn());
vi.mock('./tauriLoopbackFetch', () => ({ loopbackAwareFetch: transport }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('./cuemeshClient', () => ({ cuemeshClient: client }));
const scope = { sessionId: 'ses_local', agentId: 'artist', connectionRevision: 42 };
const account = { account_id: 'default', auth_method: 'loopback', subject_id: 'local-owner', roles: ['owner'], scopes: ['*'] };
const session = { id: scope.sessionId, agent_id: scope.agentId, status: 'open', archived: false };
const origin = 'http://127.0.0.1:37610';
const client = {
  getBaseUrl: () => origin,
  getConnectionRevision: () => scope.connectionRevision,
  getAuthHeaders: () => ({}),
  getSessionPolicy: (selected: typeof scope) => readSessionPolicy(client, selected),
};
const elevated = { permission_mode: 'danger-full-access', sandbox: 'danger-full-access', approval_policy: 'never' };
const limited = { permission_mode: 'read-only', sandbox: 'read-only', approval_policy: 'on-request' };

function snapshot(): SessionPolicy {
  return {
    session_id: session.id, account_id: account.account_id, provider: 'codex-app-server', revision: 2,
    sync_state: 'configured', revoked: false, proven_callable: false, last_source: 'http',
    desired: { permission_mode: 'danger-full-access' }, configured: elevated, effective: null,
    capabilities: {
      provider: 'codex-app-server', can_readback_native: true, can_apply_permission_mode: true,
      can_apply_sandbox: true, can_apply_approval_policy: true, full_access_per_run: true,
      supported_permission_modes: ['read-only', 'workspace-write', 'danger-full-access'],
      supported_permission_aliases: ['plan', 'approval', 'workspace-write', 'auto'],
      supported_sandboxes: ['read-only', 'workspace-write', 'danger-full-access'],
      supported_approval_policies: ['on-request', 'never'],
    },
  };
}

function publicRoutes(policy: SessionPolicy, receipt?: SessionPolicy) {
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('No network'); }));
  transport.mockImplementation(async (url: string, init: RequestInit) => {
    const root = origin + '/api/v1/';
    if (url === root + 'accounts/me' && init.method === 'GET') return Response.json(account);
    if (url === root + 'sessions' && init.method === 'GET') return Response.json({ sessions: [session] });
    if (url === root + 'sessions/ses_local/policy') {
      if (init.method === 'GET') return Response.json(policy);
      if (init.method === 'PUT' && receipt) {
        policy = receipt;
        return Response.json(receipt);
      }
    }
    throw new Error('Unexpected public operation');
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('DCC Buddy protection-only host', () => {
  it.each([
    ['policy_focus_required', 'background'], ['policy_host_profile', 'hostProfile'],
    ['policy_no_launcher', 'registration'], ['policy_unmanaged', 'localConnection'],
    ['policy_busy', 'busy'], ['policy_stale', 'stale'], ['policy_conflict', 'stale'],
    ['sensitive arbitrary diagnostic', 'unverified'],
  ])('projects only a closed readiness code from %s', async (failure, reason) => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {}, location: { search: '' }, localStorage: { getItem: () => null } });
    const service = 'http://127.0.0.1:7474';
    publicRoutes(snapshot());
    const record = await readSessionPolicy(client, scope);
    const call = vi.fn().mockRejectedValue(failure);
    const native = nativePolicyClient(call);
    const operator = { origin: service, current: () => true, read: vi.fn() };
    expect(await native.inspect(scope, record, operator)).toBe(reason);
    expect(await native.prepare(scope, record, operator)).toBeNull();
    expect(reviewPrerequisite(record)).toBe(reason);
    expect(hasPrivateRegistration(record)).toBe(false);
    expect(operator.read).not.toHaveBeenCalled();
    expect(call.mock.calls.map(([args]) => args.action)).toEqual([{ kind: 'inspect' }, { kind: 'inspect' }]);
    expect(JSON.stringify(record)).not.toContain(failure);
    expect(reviewPrerequisite(structuredClone(record))).toBe('hostRequired');
  });

  it('can inspect a valid native response without creating a selection or activating a grant', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {}, location: { search: '' }, localStorage: { getItem: () => null } });
    publicRoutes(snapshot());
    const record = await readSessionPolicy(client, scope);
    const call = vi.fn(async ({ scope: native }) => ({ scope: native, verified: true, revision: record.revision }));
    const native = nativePolicyClient(call);
    const operator = { origin: 'http://127.0.0.1:7474', current: () => true };
    expect(await native.inspect(scope, record, operator)).toBeNull();
    expect(record.capabilities.full_access_per_run).toBeUndefined();
    expect(hasPrivateRegistration(record)).toBe(false);
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0][0].action).toEqual({ kind: 'inspect' });
    expect(await native.inspect(scope, record, { ...operator, current: () => false })).toBe('stale');
    expect(call).toHaveBeenCalledOnce();
  });

  it('does not treat bearer authentication as the local owner connection', async () => {
    publicRoutes(snapshot());
    const tokenClient = { ...client, getAuthHeaders: () => ({ Authorization: 'Bearer placeholder' }) };
    const record = await readSessionPolicy(tokenClient, scope);
    expect(record.can_write).toBe(true);
    expect(reviewPrerequisite(record)).toBe('localConnection');
    expect(await prepareSessionFullAccess(tokenClient, scope, record)).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each(['new', 'saved', 'native readback'] as const)(
    'keeps the store disabled for a %s full-access hint with no private bridge', async source => {
      const row = snapshot();
      if (source === 'new') Object.assign(row, {
        sync_state: 'declared', revision: 0, last_source: null, desired: null, configured: null,
      });
      if (source === 'native readback') Object.assign(row, {
        sync_state: 'effective', last_source: 'native_readback', proven_callable: true, effective: elevated,
      });
      publicRoutes(row);
      const {
        useSessionPolicyStore, supportsFullAccess, confirmFullAccess, fullAccessConfirmed, verifyFullAccessForDispatch,
      } = await import('../stores/sessionPolicy');
      const store = useSessionPolicyStore.getState();
      try {
        const loaded = await store.load(scope);
        expect(loaded.canSave).toBe(true);
        expect(loaded.error).toBe(source === 'new' ? null : 'unsafe');
        expect(supportsFullAccess(loaded.policy)).toBe(false);
        const requests = transport.mock.calls.length;
        for (const candidate of [loaded.policy, structuredClone(loaded.policy)]) {
          const denied = await confirmFullAccess(scope, candidate, () => true);
          expect(denied.error).toBeTruthy();
          expect(fullAccessConfirmed(scope, candidate)).toBe(false);
          await expect(verifyFullAccessForDispatch(scope, candidate, () => true)).rejects.toMatchObject({ code: 'unsafe' });
        }
        expect(transport).toHaveBeenCalledTimes(requests);
        expect(invoke).not.toHaveBeenCalled();
      } finally {
        store.clear();
      }
    },
  );

  it('provides no private operation even for an apparently focused main window and owner', async () => {
    const shell = {
      __TAURI_INTERNALS__: { invoke }, location: { search: '' },
      localStorage: { getItem: vi.fn(() => null) },
      document: { hasFocus: () => true, visibilityState: 'visible' },
      navigator: { userActivation: { isActive: true } },
    };
    vi.stubGlobal('window', Object.assign(shell, { top: shell, self: shell }));
    publicRoutes(snapshot());
    const record = await readSessionPolicy(client, scope);
    expect(foregroundPolicyClient).toBeNull();
    expect(record.can_write).toBe(true);
    expect(record.capabilities.full_access_per_run).toBeUndefined();
    expect(nativePolicyIssue(record)).toBe('unsafe');
    expect(policyChoices(record)).toEqual(['plan', 'approval', 'workspace-write']);
    const publicReads = transport.mock.calls.length;
    expect(publicReads).toBe(3);
    for (const candidate of [record, structuredClone(record), snapshot()]) {
      candidate.capabilities.full_access_per_run = true;
      candidate.can_write = true;
      expect(fullAccessTransition(candidate)).toBeNull();
      await expect(prepareSessionFullAccess(client, scope, candidate)).resolves.toBeNull();
    }
    expect(transport).toHaveBeenCalledTimes(publicReads);
    expect(invoke).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('keeps a hosted bridge proof read-only even if it echoes a private capability', async () => {
    const proof = await readPolicyProof(client, scope, async () => ({
      policy: snapshot(), policy_status: 200, account, session,
    }));
    expect(proof.can_write).toBe(false);
    expect(proof.capabilities.full_access_per_run).toBeUndefined();
    expect(await prepareSessionFullAccess(client, scope, proof)).toBeNull();
    await expect(writeSessionPolicy(client, scope, 'plan', proof, () => true)).rejects.toMatchObject({ code: 'forbidden' });
    expect(transport).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each(['auto', 'danger-full-access', 'bypassPermissions', 'full_access', 'never'])(
    'refuses the public write alias %s without a second request', async choice => {
      publicRoutes(snapshot());
      const previous = await readSessionPolicy(client, scope);
      await expect(writeSessionPolicy(client, scope, choice as SessionPolicyChoice, previous, () => true))
        .rejects.toMatchObject({ code: 'unsupported' });
      expect(transport).toHaveBeenCalledTimes(3);
      expect(transport.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
    },
  );

  it('allows a verified owner to reduce stored full access without preserving the advertised bit', async () => {
    const saved = { ...snapshot(), revision: 3, desired: { permission_mode: 'plan' }, configured: limited };
    publicRoutes(snapshot(), saved);
    const previous = await readSessionPolicy(client, scope);
    const result = await writeSessionPolicy(client, scope, 'plan', previous, () => true);
    expect(result.configured).toEqual(limited);
    expect(result.capabilities.full_access_per_run).toBeUndefined();
    expect(nativePolicyIssue(result)).toBeNull();
    expect(await prepareSessionFullAccess(client, scope, result)).toBeNull();
    const writes = transport.mock.calls.filter(([, init]) => init.method !== 'GET');
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe(origin + '/api/v1/sessions/ses_local/policy');
    expect(JSON.parse(writes[0][1].body)).toStrictEqual({
      session_id: session.id, account_id: 'default', expected_revision: 2, permission_mode: 'plan',
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('refuses a reduction receipt that claims a bounded mode and an approval bypass together', async () => {
    publicRoutes(snapshot(), {
      ...snapshot(), revision: 3, desired: { permission_mode: 'plan', approval_policy: 'never' }, configured: limited,
    });
    const before = await readSessionPolicy(client, scope);
    await expect(writeSessionPolicy(client, scope, 'plan', before, () => true))
      .rejects.toMatchObject({ code: 'unverified' });
    expect(transport.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(1);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('will not restore a revoked grant by sending a bounded reduction after a fresh revocation', async () => {
    const row = snapshot();
    publicRoutes(row);
    const before = await readSessionPolicy(client, scope);
    row.revoked = true;
    row.sync_state = 'revoked';
    await expect(writeSessionPolicy(client, scope, 'plan', before, () => true))
      .rejects.toMatchObject({ code: 'revoked' });
    expect(transport.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each(['configured', 'desired', 'effective', 'revoked'] as const)(
    'does not dispatch a saved or conflicting %s setting after restart', async source => {
      const row = snapshot();
      row.desired = { permission_mode: 'plan' };
      row.configured = limited;
      if (source === 'revoked') row.revoked = true;
      else row[source] = elevated;
      publicRoutes(row);
      await expect(resolveBoundSessionPolicy({
        client, sessionId: session.id, agentId: session.agent_id, permissionMode: 'auto', isCurrent: () => true,
      })).rejects.toMatchObject({ code: source === 'revoked' ? 'revoked' : 'unsafe' });
      expect(transport.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
      expect(invoke).not.toHaveBeenCalled();
    },
  );
});
