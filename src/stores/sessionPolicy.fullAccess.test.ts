import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import { liveSessionPermission } from '../api/liveCallPolicy';
import { installReviewHost } from './foregroundPolicyHost.fixture';
import { nativePolicyIssue, policyChoices, resolveBoundSessionPolicy } from '../api/sessionPolicy';
import {
  confirmFullAccess, fullAccessConfirmed, resolveSessionPolicyForDispatch, sessionPolicyScope,
  supportsFullAccess, useSessionPolicyStore, verifyFullAccessForDispatch,
} from './sessionPolicy';

const local = vi.hoisted(() => ({
  shell: vi.fn(), managed: vi.fn(), host: vi.fn(), request: vi.fn(),
}));
vi.mock('../platform/platformAdapter', async load => ({
  ...await load<typeof import('../platform/platformAdapter')>(),
  isTauriShell: local.shell, usesManagedCueMeshOrigin: local.managed,
}));
vi.mock('../api/workbenchCommands', () => ({ getCueMeshHostStatus: local.host }));
vi.mock('../api/foregroundPolicyClient', () => ({ foregroundPolicyClient: Object.freeze({ prepare: vi.fn() }) }));
vi.mock('../api/tauriLoopbackFetch', () => ({ loopbackAwareFetch: local.request }));

const store = useSessionPolicyStore.getState;
const endpoint = 'http://127.0.0.1:38621';
const host = {
  online: true, mode: 'inproc', port: 38621, bind: '127.0.0.1:38621',
  loopback_url: endpoint, lan_enabled: false, token_required: false,
};
const owner = { subject_id: 'local-owner', auth_method: 'loopback', roles: ['owner'], scopes: ['*'], account_id: 'default' };
const current = () => true;
const scope = { sessionId: 'ses_fixture', agentId: 'agent-fixture', connectionRevision: 5 };
const session = { id: scope.sessionId, agent_id: scope.agentId, status: 'open', archived: false };
const readOnly = { permission_mode: 'read-only', sandbox: 'read-only', approval_policy: 'on-request' };
const codex = { permission_mode: 'danger-full-access', sandbox: 'danger-full-access', approval_policy: 'never' };
const claude = { permission_mode: 'bypassPermissions' };

function policy(provider = 'codex-app-server') {
  const isCodex = provider === 'codex-app-server';
  return {
    account_id: owner.account_id, session_id: session.id, provider, revision: 4, sync_state: 'configured',
    desired: { permission_mode: 'plan' }, configured: isCodex ? readOnly : { permission_mode: 'plan' },
    revoked: false, proven_callable: false, effective: null, last_source: 'http',
    capabilities: {
      provider, full_access_per_run: true, can_apply_permission_mode: true, can_readback_native: true,
      can_apply_sandbox: isCodex, can_apply_approval_policy: isCodex,
      supported_permission_modes: isCodex ? ['read-only', 'workspace-write', 'danger-full-access']
        : ['default', 'plan', 'acceptEdits', 'bypassPermissions'],
      supported_permission_aliases: ['approval', 'plan', 'workspace-write', 'auto'],
      supported_sandboxes: isCodex ? ['read-only', 'workspace-write', 'danger-full-access'] : [],
      supported_approval_policies: isCodex ? ['on-request', 'never'] : [],
    },
  };
}

function fixture(provider = 'codex-app-server', simulateClaudeReview = false) {
  const writes: unknown[] = [];
  const record = policy(provider);
  const full = provider === 'codex-app-server' ? codex : claude;
  const data = {
    account: structuredClone(owner), sessions: [structuredClone(session)], record, writes,
    resume: {
      session: { ...session }, needs_reconciliation: false,
      unresolved_run_ids: [] as string[], active_tasks: [] as unknown[], pending_approval_ids: [] as string[],
      truncated: { unresolved_run_ids: false, active_tasks: false, pending_approval_ids: false },
      messages: [{ content: 'private fixture history' }],
    },
    reply: (receipt: typeof record): Response | Promise<Response> => Response.json(receipt),
    read: (): Response | Promise<Response> => Response.json(data.record),
  };
  function apply(body: { permission_mode: string; expected_revision: number }) {
    if (body.expected_revision !== data.record.revision) return new Response(null, { status: 409 });
    writes.push(body);
    data.record = {
      ...data.record, revision: data.record.revision + 1, desired: { permission_mode: body.permission_mode },
      configured: body.permission_mode === 'plan' ? readOnly : full, effective: null,
      sync_state: 'configured', last_source: 'http', revoked: false, proven_callable: false,
    };
    return data.reply({ ...data.record, last_source: undefined });
  }
  const registration = installReviewHost(cuemeshClient, {
    scope, endpoint, provider, simulateClaudeReview, shell: local.shell, managed: local.managed, host: local.host,
    owner: () => data.account, sessions: () => data.sessions, resume: () => data.resume,
    inspect: () => data.read(),
    configure: body => {
      if (body.session_id !== session.id || body.account_id !== owner.account_id ||
          body.permission_mode !== full.permission_mode) throw new Error('Wrong private scope');
      return apply(body);
    },
  });
  local.request.mockImplementation(async (url: string, init: RequestInit) => {
    const root = endpoint + '/api/v1/';
    if (url === root + 'accounts/me' && init.method === 'GET') return Response.json(data.account);
    if (url === root + 'sessions' && init.method === 'GET') return Response.json({ sessions: data.sessions });
    if (url !== root + 'sessions/ses_fixture/policy') throw new Error('Unexpected fixture route');
    if (init.method === 'GET') {
      const response = await data.read();
      if (!response.ok) return response;
      const display = await response.json();
      return Response.json({ ...display, capabilities: { ...display.capabilities, full_access_per_run: undefined } });
    }
    const body = JSON.parse(String(init.body));
    if (init.method !== 'PUT' || body.permission_mode !== 'plan') throw new Error('No public elevation');
    return apply(body);
  });
  return Object.assign(data, { registration });
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request'); }));
  local.shell.mockReturnValue(true);
  local.managed.mockReturnValue(true);
  local.host.mockResolvedValue(host);
  vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue(endpoint);
  vi.spyOn(cuemeshClient, 'getAuthHeaders').mockReturnValue({});
  vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(scope.connectionRevision);
});

afterEach(() => {
  store().clear();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe('dedicated full access confirmation', () => {
  it('does not promote a public owner or capability when private review is withdrawn', async () => {
    const f = fixture();
    f.registration.active = false;
    const loaded = await store().load(scope);
    expect(loaded.canSave).toBe(true);
    loaded.policy.capabilities.full_access_per_run = true;
    expect(supportsFullAccess(loaded.policy)).toBe(false);
    expect((await confirmFullAccess(scope, loaded.policy, current)).error).toBe('forbidden');
    expect(f.writes).toEqual([]);
  });

  it.each([undefined, null, 'true', 1, false])('requires literal server enforcement, rejecting %j', async value => {
    const f = fixture();
    Object.assign(f.record.capabilities, { full_access_per_run: value });
    const loaded = await store().load(scope);
    expect(loaded.canSave).toBe(true);
    expect(supportsFullAccess(loaded.policy)).toBe(false);
    expect((await confirmFullAccess(scope, loaded.policy, current)).error).toBe('forbidden');
    expect(f.writes).toEqual([]);
  });

  it.each(['dialog', 'receipt', 'dispatch'])('refuses a withdrawn server guard at %s', async stage => {
    const f = fixture();
    const before = await store().load(scope);
    if (stage === 'dialog') f.record.capabilities.full_access_per_run = false;
    if (stage === 'receipt') f.reply = receipt => Response.json({
      ...receipt, capabilities: { ...receipt.capabilities, full_access_per_run: false },
    });
    const result = await confirmFullAccess(scope, before.policy, current);
    if (stage === 'dispatch') {
      expect(fullAccessConfirmed(scope, result.policy)).toBe(true);
      f.record.capabilities.full_access_per_run = false;
      await expect(verifyFullAccessForDispatch(scope, result.policy, current)).rejects.toThrow();
    } else expect(result.error).toBeTruthy();
    expect(fullAccessConfirmed(scope, result.policy)).toBe(false);
    expect(f.writes).toHaveLength(stage === 'dialog' ? 0 : 1);
  });

  it('does not approve Claude on the current Codex-only host', async () => {
    const f = fixture('claude-cli');
    const loaded = await store().load(scope);
    expect(supportsFullAccess(loaded.policy)).toBe(false);
    expect((await confirmFullAccess(scope, loaded.policy, current)).error).toBe('forbidden');
    expect(f.writes).toEqual([]);
  });

  it.each(['codex-app-server', 'claude-cli'])('compares and sets the simulated private %s mode only after consent', async provider => {
    // Exercise the store's provider-neutral contract without enabling Claude on the actual host.
    const f = fixture(provider, provider === 'claude-cli');
    const before = await store().load(scope);
    expect(supportsFullAccess(before.policy)).toBe(true);
    expect(fullAccessConfirmed(scope, before.policy)).toBe(false);
    expect(policyChoices(before.policy)).toEqual(['plan', 'approval', 'workspace-write']);
    expect((await store().save(scope, 'auto' as never, 4)).error).toBe('unsupported');
    expect(f.writes).toEqual([]);
    const saved = await confirmFullAccess(scope, before.policy, current);
    expect(saved).toMatchObject({ status: 'ready', error: null, policy: { revision: 5 } });
    expect(f.writes).toStrictEqual([{
      session_id: session.id, account_id: 'default', expected_revision: 4,
      permission_mode: provider === 'codex-app-server' ? 'danger-full-access' : 'bypassPermissions',
    }]);
    expect(fullAccessConfirmed(scope, saved.policy)).toBe(true);
    expect(fullAccessConfirmed(scope, before.policy)).toBe(false);
    expect(nativePolicyIssue(saved.policy)).toBe('unsafe');
    expect(() => liveSessionPermission(saved.policy)).toThrow(provider === 'codex-app-server' ? 'unsupported' : 'unverified');
    const params = { client: cuemeshClient, ...scope, permissionMode: 'auto' as const, isCurrent: current };
    await expect(resolveSessionPolicyForDispatch(params)).rejects.toMatchObject({ code: 'unsafe' });
    await expect(resolveBoundSessionPolicy(params)).rejects.toMatchObject({ code: 'unsafe' });
    await expect(verifyFullAccessForDispatch(scope, saved.policy, current)).resolves.toBeUndefined();
    expect(f.writes).toHaveLength(1);
    expect(local.request.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
    expect(JSON.stringify(saved)).not.toContain('local-owner');
    expect(JSON.stringify(saved)).not.toContain('private fixture history');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('requires a new dialog for persisted full access and keeps confirmation only for the same exact refresh', async () => {
    const f = fixture();
    Object.assign(f.record, { desired: { permission_mode: codex.permission_mode }, configured: codex });
    const before = await store().load(scope);
    expect(before.error).toBe('unsafe');
    expect(fullAccessConfirmed(scope, before.policy)).toBe(false);
    await expect(verifyFullAccessForDispatch(scope, before.policy, current)).rejects.toThrow();
    const confirmed = await confirmFullAccess(scope, before.policy, current);
    expect(fullAccessConfirmed(scope, confirmed.policy)).toBe(true);
    const refreshed = await store().load({ ...scope });
    expect(fullAccessConfirmed(scope, refreshed.policy)).toBe(true);
    expect(fullAccessConfirmed(scope, confirmed.policy)).toBe(false);
    expect(refreshed.error).toBeNull();
    f.record.revision++;
    const changed = await store().load(scope);
    expect(fullAccessConfirmed(scope, changed.policy)).toBe(false);
    expect(changed.error).toBe('unsafe');
    expect(f.writes).toEqual([]);
  });

  it.each([0, 7])('uses the exact empty policy revision %i after creation or Start Fresh', async revision => {
    const f = fixture();
    Object.assign(f.record, {
      revision, sync_state: 'declared', last_source: revision ? 'session_reset' : null, desired: null, configured: null,
    });
    const before = await store().load(scope);
    expect(supportsFullAccess(before.policy)).toBe(true);
    expect(fullAccessConfirmed(scope, before.policy)).toBe(false);
    expect(f.writes).toEqual([]);
    const saved = await confirmFullAccess(scope, before.policy, current);
    expect(fullAccessConfirmed(scope, saved.policy)).toBe(true);
    expect(f.writes).toStrictEqual([{
      account_id: 'default', session_id: session.id, expected_revision: revision, permission_mode: 'danger-full-access',
    }]);
  });

  it('drops confirmation when the same revision returns a conflicting native policy', async () => {
    const f = fixture();
    const loaded = await store().load(scope);
    const saved = await confirmFullAccess(scope, loaded.policy, current);
    const original = structuredClone(f.record);
    f.record.configured = { ...codex, approval_policy: 'on-request' };
    const changed = await store().load(scope);
    expect(supportsFullAccess(changed.policy)).toBe(false);
    expect(fullAccessConfirmed(scope, saved.policy)).toBe(false);
    f.record = original;
    const restored = await store().load(scope);
    expect(supportsFullAccess(restored.policy)).toBe(true);
    expect(fullAccessConfirmed(scope, restored.policy)).toBe(false);
    expect(f.writes).toHaveLength(1);
  });

  it('does not infer owner proof from a cloned client response or a spoofed can_write', async () => {
    const f = fixture();
    const original = await cuemeshClient.getSessionPolicy(scope);
    vi.spyOn(cuemeshClient, 'getSessionPolicy').mockResolvedValue({ ...original, can_write: true });
    const selected = await store().load(scope);
    expect(supportsFullAccess(selected.policy)).toBe(false);
    expect((await confirmFullAccess(scope, selected.policy, current)).error).toBe('forbidden');
    expect(f.writes).toEqual([]);
  });

  it.each([
    { online: false }, { mode: 'external' }, { port: 38622 }, { bind: '0.0.0.0:38621' },
    { lan_enabled: true }, { token_required: true }, { loopback_url: 'http://localhost:38621' },
  ])('refuses a non-local or mismatched native receipt %j', async patch => {
    const f = fixture();
    local.host.mockResolvedValue({ ...host, ...patch });
    const loaded = await store().load(scope);
    expect(supportsFullAccess(loaded.policy)).toBe(false);
    expect((await confirmFullAccess(scope, loaded.policy, current)).error).toBeTruthy();
    expect(f.writes).toEqual([]);
  });

  it.each([
    { subject_id: 'member:other', roles: ['approver'], auth_method: 'static_token' },
    { subject_id: 'another-owner' }, { scopes: [] }, { scopes: ['account:read'] },
    { roles: ['viewer'] }, { auth_method: 'device_grant' },
  ])('does not infer elevated authority from an ordinary writable claim %j', async patch => {
    const f = fixture();
    Object.assign(f.account, patch);
    const loaded = await store().load(scope);
    expect(supportsFullAccess(loaded.policy)).toBe(false);
    expect((await confirmFullAccess(scope, loaded.policy, current)).error).toBeTruthy();
    expect(f.writes).toEqual([]);
  });

  it.each(['web', 'unmanaged', 'bearer', 'host offline', 'legacy', 'archived', 'capability missing', 'other account'])(
    'does not offer the special action for %s', async scenario => {
      const f = fixture();
      if (scenario === 'web') local.shell.mockReturnValue(false);
      if (scenario === 'unmanaged') local.managed.mockReturnValue(false);
      if (scenario === 'bearer') vi.mocked(cuemeshClient.getAuthHeaders).mockReturnValue({ Authorization: 'synthetic' });
      if (scenario === 'host offline') local.host.mockRejectedValue(new Error('private fixture details'));
      if (scenario === 'legacy') f.read = () => new Response(null, { status: 404 });
      if (scenario === 'archived') f.sessions[0].archived = true;
      if (scenario === 'other account') f.account.account_id = f.record.account_id = 'external';
      if (scenario === 'capability missing') f.record.capabilities.supported_approval_policies = ['on-request'];
      const loaded = await store().load(scope);
      expect(supportsFullAccess(loaded.policy)).toBe(false);
      expect((await confirmFullAccess(scope, loaded.policy, current)).error).toBeTruthy();
      expect(f.writes).toEqual([]);
    },
  );

  it('rejects copies, changed scopes, draft ids, client mutations and false selection callbacks without a request', async () => {
    const f = fixture();
    const { policy } = await store().load(scope);
    local.request.mockClear();
    expect(sessionPolicyScope('draft:agent:1', scope.agentId)).toBeNull();
    for (const mismatch of [{ sessionId: 'draft:1' }, { sessionId: 'other' }, { agentId: 'other' }, { connectionRevision: 6 }]) {
      expect((await confirmFullAccess({ ...scope, ...mismatch }, policy, current)).error).toBe('stale');
    }
    expect((await confirmFullAccess(scope, { ...policy }, current)).error).toBe('stale');
    expect((await confirmFullAccess(scope, policy, () => false)).error).toBe('stale');
    expect((await confirmFullAccess(scope, policy, () => { throw new Error('stale UI'); })).error).toBe('stale');
    policy.revision++;
    expect(supportsFullAccess(policy)).toBe(false);
    expect((await confirmFullAccess(scope, policy, current)).error).toBeTruthy();
    expect(local.request).not.toHaveBeenCalled();
    expect(f.writes).toEqual([]);
  });

  it.each(['revision', 'revoked', 'agent', 'closed', 'duplicate', 'account', 'subject', 'role', 'host', 'origin', 'connection', 'provider', 'evidence'])(
    'rejects a changed %s between dialog and confirmation without a PUT', async change => {
      const f = fixture();
      const { policy } = await store().load(scope);
      if (change === 'revision') f.record.revision++;
      if (change === 'revoked') f.record.revoked = true;
      if (change === 'agent') f.sessions[0].agent_id = 'other';
      if (change === 'closed') f.sessions[0].status = 'closed';
      if (change === 'duplicate') f.sessions.push({ ...session });
      if (change === 'account') f.account.account_id = f.record.account_id = 'other';
      if (change === 'subject') f.account.subject_id = 'other';
      if (change === 'role') f.account.roles = ['approver'];
      if (change === 'host') local.host.mockResolvedValue({ ...host, mode: 'external' });
      if (change === 'origin') vi.mocked(cuemeshClient.getBaseUrl).mockReturnValue('http://127.0.0.1:38622');
      if (change === 'connection') vi.mocked(cuemeshClient.getConnectionRevision).mockReturnValue(6);
      if (change === 'provider') f.record.provider = f.record.capabilities.provider = 'claude-cli';
      if (change === 'evidence') f.record.configured = { ...readOnly, approval_policy: 'never' };
      const denied = await confirmFullAccess(scope, policy, current);
      expect(denied.error).toBeTruthy();
      expect(fullAccessConfirmed(scope, denied.policy)).toBe(false);
      expect(f.writes).toEqual([]);
    },
  );

  it('consumes one affirmative action and refuses repeats or restored copies', async () => {
    const f = fixture();
    const before = await store().load(scope);
    const first = confirmFullAccess(scope, before.policy, current);
    expect((await confirmFullAccess(scope, before.policy, current)).error).toBe('stale');
    const saved = await first;
    expect(fullAccessConfirmed(scope, saved.policy)).toBe(true);
    expect((await confirmFullAccess(scope, before.policy, current)).error).toBe('stale');
    expect((await confirmFullAccess(scope, saved.policy, current)).error).toBe('stale');
    expect(fullAccessConfirmed({ ...scope, agentId: 'other' }, saved.policy)).toBe(false);
    expect(fullAccessConfirmed(scope, { ...saved.policy })).toBe(false);
    store().clear();
    useSessionPolicyStore.setState({ state: saved });
    expect(fullAccessConfirmed(scope, saved.policy)).toBe(false);
    expect(f.writes).toHaveLength(1);
  });

  it.each(['queued', 'running', 'retry_wait', 'cancel_requested', 'approval', 'unresolved', 'truncated', 'missing', 'other session'])(
    'refuses elevation when the server reports %s work or cannot prove the session is idle', async change => {
      const f = fixture();
      const before = await store().load(scope);
      if (change === 'approval') f.resume.pending_approval_ids.push('pending');
      else if (change === 'unresolved') f.resume.unresolved_run_ids.push('unconfirmed');
      else if (change === 'truncated') f.resume.truncated.active_tasks = true;
      else if (change === 'missing') f.resume.active_tasks = undefined;
      else if (change === 'other session') f.resume.session.id = 'other';
      else f.resume.active_tasks.push({ status: change });
      const result = await confirmFullAccess(scope, before.policy, current);
      expect(result.error).toBeTruthy();
      expect(fullAccessConfirmed(scope, result.policy)).toBe(false);
      expect(f.writes).toEqual([]);
    },
  );

  it('rechecks for queued work after consent and before a foreground send', async () => {
    const f = fixture();
    const before = await store().load(scope);
    const result = await confirmFullAccess(scope, before.policy, current);
    f.resume.active_tasks.push({ status: 'queued' });
    await expect(verifyFullAccessForDispatch(scope, result.policy, current)).rejects.toThrow();
    expect(fullAccessConfirmed(scope, result.policy)).toBe(false);
    expect(f.writes).toHaveLength(1);
  });

  it('does not write if the operator leaves during the owner recheck', async () => {
    const f = fixture();
    const before = await store().load(scope);
    let selected = true;
    f.read = () => {
      selected = false;
      return Response.json(f.record);
    };
    expect((await confirmFullAccess(scope, before.policy, () => selected)).error).toBe('stale');
    expect(f.writes).toEqual([]);
    expect(store().state.status).toBe('stale');
  });

  it('rejects a scope object mutated while the native host check is pending', async () => {
    const f = fixture();
    const mutable = { ...scope };
    const before = await store().load(mutable);
    local.host.mockImplementationOnce(async () => {
      mutable.sessionId = 'other';
      return host;
    });
    const result = await confirmFullAccess(mutable, before.policy, current);
    expect(result.error).toBe('stale');
    expect(f.writes).toEqual([]);
  });

  it('ignores a late PUT receipt after clearing the selected conversation', async () => {
    const f = fixture();
    const before = await store().load(scope);
    f.reply = receipt => {
      store().clear();
      return Response.json(receipt);
    };
    expect((await confirmFullAccess(scope, before.policy, current)).error).toBe('stale');
    expect(store().state.status).toBe('idle');
    const reloaded = await store().load(scope);
    expect(fullAccessConfirmed(scope, reloaded.policy)).toBe(false);
    expect(f.writes).toHaveLength(1);
  });

  it.each(['revision', 'unsafe alias', 'mismatched sandbox', 'wrong approval', 'effective', 'denied', 'conflict', 'readback', 'owner loss'])(
    'never retries or accepts a misleading %s receipt', async change => {
      const f = fixture();
      const before = await store().load(scope);
      f.reply = receipt => {
        if (change === 'revision') receipt.revision++;
        if (change === 'unsafe alias') receipt.desired = { permission_mode: 'auto' };
        if (change === 'mismatched sandbox') receipt.configured = { ...codex, sandbox: 'workspace-write' };
        if (change === 'wrong approval') receipt.configured = { ...codex, approval_policy: 'on-request' };
        if (change === 'effective') receipt.effective = codex;
        if (change === 'denied' || change === 'conflict') return new Response('private diagnostics', { status: change === 'denied' ? 403 : 409 });
        if (change === 'readback') f.record.configured = readOnly;
        if (change === 'owner loss') f.account.scopes = [];
        return Response.json(receipt);
      };
      const refused = await confirmFullAccess(scope, before.policy, current);
      expect(refused.error).toBeTruthy();
      expect(JSON.stringify(refused)).not.toContain('private');
      expect(fullAccessConfirmed(scope, refused.policy)).toBe(false);
      expect(f.writes).toHaveLength(1);
    },
  );

  it('invalidates confirmation on explicit reduction even when the old full receipt is replayed', async () => {
    const f = fixture();
    const before = await store().load(scope);
    const elevated = await confirmFullAccess(scope, before.policy, current);
    const old = structuredClone(f.record);
    const saving = store().save(scope, 'plan', elevated.policy.revision);
    expect(fullAccessConfirmed(scope, elevated.policy)).toBe(false);
    expect((await saving).policy.configured).toEqual(readOnly);
    f.record = old;
    expect(fullAccessConfirmed(scope, (await store().load(scope)).policy)).toBe(false);
    expect(f.writes).toHaveLength(2);
  });

  it.each(['revoked', 'conflict', 'permission', 'owner', 'host'])(
    'rechecks %s on the exact foreground scope and drops its confirmation on failure', async change => {
      const f = fixture();
      const before = await store().load(scope);
      const saved = await confirmFullAccess(scope, before.policy, current);
      if (change === 'revoked') f.record.revoked = true;
      if (change === 'conflict') f.record.revision++;
      if (change === 'permission') f.record.configured = readOnly;
      if (change === 'owner') f.account.roles = [];
      if (change === 'host') local.host.mockResolvedValue(null);
      await expect(verifyFullAccessForDispatch(scope, saved.policy, current)).rejects.toThrow();
      expect(fullAccessConfirmed(scope, saved.policy)).toBe(false);
      expect(f.writes).toHaveLength(1);
    },
  );
});
