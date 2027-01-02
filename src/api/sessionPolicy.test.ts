import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  policyMatchesRootDenialRun,
  policyRequiresElevation,
  resolveBoundSessionPolicy,
  rootDenialReceiptCode,
  rootDenialReceiptRunId,
  type SessionPolicy,
} from './sessionPolicy';
import { CueMeshClient } from './cuemeshClient';
import { nativePolicyIssue } from './sessionPolicy';

const origin = 'https://cue.invalid';
const scope = { sessionId: 'ses_1', agentId: 'qa', connectionRevision: 0 };
const policy = {
  session_id: 'ses_1', account_id: 'fixture', provider: 'codex-app-server', revision: 3,
  sync_state: 'configured', revoked: false, proven_callable: false,
  desired: { permission_mode: 'plan' },
  configured: { sandbox: 'read-only', permission_mode: 'read-only', approval_policy: 'on-request' },
  effective: null,
  capabilities: {
    provider: 'codex-app-server', can_readback_native: true, can_apply_permission_mode: true,
    can_apply_sandbox: true, can_apply_approval_policy: true,
    supported_permission_modes: ['read-only', 'workspace-write', 'danger-full-access'],
    supported_permission_aliases: ['plan', 'approval', 'workspace-write', 'auto'],
    supported_sandboxes: ['read-only', 'workspace-write', 'danger-full-access'],
    supported_approval_policies: ['on-request', 'never'],
  },
};

function fixture(reply: (init: RequestInit) => Response | Promise<Response>, account = 'fixture', agent = 'qa',
  principal = { roles: ['owner'], subject_id: 'qa-owner', auth_method: 'local' }) {
  const client = new CueMeshClient(origin, origin, 'qa-marker');
  const transport = vi.fn(async (url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer qa-marker');
    expect(init.redirect).toBe('error');
    switch (url) {
      case origin + '/api/v1/accounts/me': return Response.json({ account_id: account, ...principal });
      case origin + '/api/v1/sessions': return Response.json({ sessions: [{ id: 'ses_1', agent_id: agent, status: 'open' }] });
      case origin + '/api/v1/sessions/ses_1/policy': return reply(init);
      default: throw new Error('Unexpected endpoint');
    }
  });
  vi.stubGlobal('fetch', transport);
  return { client, transport };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('session policy transport', () => {
  it('accepts a matching read-only fallback receipt without replacing the session provider', async () => {
    const effective = { permission_mode: 'plan' };
    const receipt = { revision: 3, provider: 'workbuddy-code', run_id: 'retry', source: 'native_readback',
      effective, sync_state: 'effective' };
    const raw = { ...policy, last_receipt: receipt, effective, last_source: 'native_readback',
      execution_class: 'interactive_bounded', sync_state: 'effective', proven_callable: true };
    const { client } = fixture(() => Response.json(raw));
    const read = await client.getSessionPolicy(scope);
    expect(read.provider).toBe('codex-app-server');
    expect(read.effective).toEqual(effective);
    expect(read.readbackProvider).toBe('workbuddy-code');
    expect(nativePolicyIssue(read)).toBeNull();
    for (const change of [{ revision: 2 }, { run_id: '' }, { source: 'http' }, { effective: { permission_mode: 'auto' } }]) {
      raw.last_receipt = { ...receipt, ...change };
      expect(nativePolicyIssue(await client.getSessionPolicy(scope))).toBe('unverified');
    }
    expect(nativePolicyIssue({ ...read, effective: { permission_mode: 'acceptEdits' } })).toBe('unverified');
    expect(nativePolicyIssue({ ...read, effective: { permission_mode: 'fullAccess' } })).toBe('unsafe');
  });

  it('keeps non-approvers read-only and refuses a changed principal even within the same account', async () => {
    const principal = { subject_id: 'qa-reader', roles: ['viewer'], auth_method: 'local' };
    const { client, transport } = fixture(() => Response.json(policy), 'fixture', 'qa', principal);
    const read = await client.getSessionPolicy(scope);
    expect(read).not.toHaveProperty('subject_id');
    await expect(client.updateSessionPolicy(scope, 'plan', read, () => true)).rejects.toMatchObject({ code: 'forbidden' });
    principal.roles = ['owner'];
    const owner = await client.getSessionPolicy(scope);
    principal.subject_id = 'other-owner';
    await expect(client.updateSessionPolicy(scope, 'plan', owner, () => true)).rejects.toMatchObject({ code: 'stale' });
    expect(transport.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
  });

  it('distinguishes a missing legacy route from a missing or reassigned conversation', async () => {
    const missing = () => new Response(null, { status: 404 });
    await expect(fixture(missing).client.getSessionPolicy(scope)).rejects.toMatchObject({ code: 'legacy' });
    await expect(fixture(missing, 'fixture', 'other').client.getSessionPolicy(scope)).rejects.toMatchObject({ code: 'stale' });
  });

  it.each([[401, 'forbidden'], [403, 'forbidden'], [409, 'conflict'], [503, 'unavailable']])(
    'does not expose private error details or silently downgrade HTTP %s', async (status, code) => {
      const { client, transport } = fixture(() => new Response('private upstream detail', { status: Number(status) }));
      await expect(client.getSessionPolicy(scope)).rejects.toMatchObject({ code, message: 'Session policy: ' + code });
      expect(transport).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps model and effort readback without turning native-only evidence into a saved pin', async () => {
    const effective = { permission_mode: 'default', model: 'fixture/claude', effort: 'high' };
    const { client } = fixture(() => Response.json({
      ...policy, provider: 'claude-cli', revision: 12, desired: null, configured: null,
      effective, sync_state: 'effective', proven_callable: true, last_source: 'native_readback',
      capabilities: { ...policy.capabilities, provider: 'claude-cli', supported_permission_modes: ['default', 'plan', 'acceptEdits'] },
    }));
    expect(await client.getSessionPolicy(scope)).toMatchObject({
      configured: null, desired: null, effective, proven_callable: true, last_source: 'native_readback',
    });
  });

  it('reads the exact account and open session and projects saved state without private fields', async () => {
    const { client, transport } = fixture(() => Response.json({ ...policy, last_error: 'private upstream message' }));
    const read = await client.getSessionPolicy(scope);
    expect(read).toMatchObject(policy);
    expect(read).not.toHaveProperty('last_error');
    expect(transport.mock.calls.map(([url]) => url).sort()).toEqual([
      origin + '/api/v1/accounts/me', origin + '/api/v1/sessions', origin + '/api/v1/sessions/ses_1/policy',
    ]);
    expect(transport.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
  });

  it('never follows redirects or carries authorization to an untrusted endpoint or path', async () => {
    const { client, transport } = fixture(() => Response.json(policy));
    for (const sessionId of ['..', 'a/b', 'a%2fb', 'a?x', 'draft:1', 'a\\b', ' x']) {
      await expect(client.getSessionPolicy({ ...scope, sessionId })).rejects.toMatchObject({ code: 'stale' });
    }
    for (const url of ['http://cue.invalid', 'https://cue.invalid/base', 'https://cue.invalid?extra', 'https://a@cue.invalid']) {
      await expect(new CueMeshClient(url, url).getSessionPolicy(scope)).rejects.toMatchObject({ code: 'invalid' });
    }
    expect(transport).not.toHaveBeenCalled();
  });

  it('rejects cross-account, agent, session and provider evidence', async () => {
    for (const [account, agent] of [['other', 'qa'], ['fixture', 'other']]) {
      await expect(fixture(() => Response.json(policy), account, agent).client.getSessionPolicy(scope))
        .rejects.toMatchObject({ code: 'stale' });
    }
    for (const patch of [{ session_id: 'other' }, { provider: 'claude-cli' }, { revision: -1 }, { revoked: null }]) {
      await expect(fixture(() => Response.json({ ...policy, ...patch })).client.getSessionPolicy(scope))
        .rejects.toThrow('Session policy');
    }
  });

  it('requires the same credentials across the read and drops stale data before any more requests', async () => {
    const { client, transport } = fixture(() => {
      client.setEndpoint(origin, 'qa-replacement');
      return Response.json(policy);
    });
    await expect(client.getSessionPolicy(scope)).rejects.toMatchObject({ code: 'stale' });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('rechecks revocation and native capability before any PUT and rejects elevated wire choices', async () => {
    for (const patch of [{ revoked: true }, { revision: 4 }, { capabilities: { ...policy.capabilities, can_apply_sandbox: false } }]) {
      let getCount = 0;
      const { client, transport } = fixture(() => Response.json(getCount++ ? { ...policy, ...patch } : policy));
      const current = await client.getSessionPolicy(scope);
      await expect(client.updateSessionPolicy(scope, 'auto' as never, current, () => true)).rejects.toThrow();
      await expect(client.updateSessionPolicy(scope, 'plan', current, () => true)).rejects.toThrow();
      expect(transport.mock.calls.every(([, options]) => options.method === 'GET')).toBe(true);
    }
  });

  it('accepts an unchanged native readback on follow-up and rejects real revision conflicts', async () => {
    const readback = { ...policy, revision: 4, sync_state: 'effective', last_source: 'native_readback',
      effective: { ...policy.configured, model: 'fixture' } };
    for (const patch of [{}, { revision: 5 }, { last_source: 'http' }, { desired: { permission_mode: 'approval' } },
      { effective: { ...readback.effective, sandbox: 'workspace-write' } }]) {
      let reads = 0;
      const { client } = fixture(() => Response.json(reads++ ? { ...readback, ...patch } : policy));
      const observed = await client.getSessionPolicy(scope);
      const result = resolveBoundSessionPolicy({ ...scope, client, permissionMode: 'approval', observed,
        isCurrent: () => true });
      if (Object.keys(patch).length) await expect(result).rejects.toMatchObject({ code: 'conflict' });
      else await expect(result).resolves.toMatchObject({ source: 'session', policy: { revision: 4 } });
    }
  });

  it('rejects an acknowledgement that broadens the submitted choice', async () => {
    const { client } = fixture(init => Response.json(init.method === 'GET' ? policy : {
      ...policy, revision: 4, configured: { ...policy.configured, approval_policy: 'never' },
    }));
    const current = await client.getSessionPolicy(scope);
    await expect(client.updateSessionPolicy(scope, 'plan', current, () => true)).rejects.toMatchObject({ code: 'unverified' });
  });

  it.each([
    'Codex broadened workspace-write sandbox with an extra writable root outside the session workspace',
    'Codex broadened read-only sandbox with an extra writable root',
    'Codex returned an extra writable root without a verified session workspace',
    'Codex returned an unverifiable writable root on sandbox workspace-write',
  ])('projects a rejected readback root denial to a closed reason code without raw text', async reason => {
    const raw = {
      ...policy, revision: 4, sync_state: 'rejected', last_source: 'native_readback',
      desired: { sandbox: 'workspace-write', approval_policy: 'never' },
      configured: { sandbox: 'danger-full-access', approval_policy: 'never' },
      last_receipt: { revision: 4, sync_state: 'rejected', source: 'native_readback', run_id: 'run_denied_4', reason },
    };
    expect(rootDenialReceiptCode(raw)).toBe('workspace_root_denied');
    expect(rootDenialReceiptRunId(raw)).toBe('run_denied_4');
    const { client, transport } = fixture(() => Response.json(raw));
    const read = await client.getSessionPolicy(scope);
    expect(read.rejection_reason).toBe('workspace_root_denied');
    expect(read.rejection_run_id).toBe('run_denied_4');
    expect(policyMatchesRootDenialRun(read, scope.sessionId, 'run_denied_4')).toBe(true);
    expect(policyMatchesRootDenialRun(read, scope.sessionId, 'run_other')).toBe(false);
    expect(policyMatchesRootDenialRun(read, 'ses_other', 'run_denied_4')).toBe(false);
    expect(policyMatchesRootDenialRun(read, scope.sessionId, undefined)).toBe(false);
    expect(JSON.stringify(read)).not.toContain('Codex');
    expect(policyRequiresElevation(read)).toBe(false);
    await expect(resolveBoundSessionPolicy({ ...scope, client, permissionMode: 'approval',
      observed: null, isCurrent: () => true })).rejects.toMatchObject({ code: 'unverified', reason: 'workspace_root_denied' });
    expect(transport.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
  });

  it('omits rejection_run_id when receipt run_id is absent, invalid, stale, or non-native while keeping session denial', async () => {
    const reason = 'Codex broadened workspace-write sandbox with an extra writable root outside workspace';
    const cases = [
      { ...policy, revision: 4, sync_state: 'rejected', last_receipt: { revision: 4, sync_state: 'rejected', reason } },
      { ...policy, revision: 4, sync_state: 'rejected', last_receipt: { revision: 4, sync_state: 'rejected', run_id: '../bad', reason } },
      { ...policy, revision: 4, sync_state: 'rejected', last_receipt: { revision: 3, sync_state: 'rejected', run_id: 'run_old', reason } },
      { ...policy, revision: 4, sync_state: 'rejected', last_receipt: { revision: 4, sync_state: 'rejected', source: 'http', run_id: 'run_http', reason } },
      { ...policy, revision: 4, sync_state: 'rejected', last_source: 'http', last_receipt: { revision: 4, sync_state: 'rejected', run_id: 'run_http_top', reason } },
    ];
    for (const raw of cases) {
      expect(rootDenialReceiptCode(raw)).toBe('workspace_root_denied');
      expect(rootDenialReceiptRunId(raw)).toBeUndefined();
      const { client } = fixture(() => Response.json(raw));
      const read = await client.getSessionPolicy(scope);
      expect(read.rejection_reason).toBe('workspace_root_denied');
      expect(read.rejection_run_id).toBeUndefined();
      expect(policyMatchesRootDenialRun(read, scope.sessionId, 'run_old')).toBe(false);
    }
    expect(rootDenialReceiptRunId(null)).toBeUndefined();
  });

  it('does not classify unrelated rejected or elevated policies as root denials', async () => {
    const rejected = { ...policy, sync_state: 'rejected', last_receipt: { sync_state: 'rejected', reason: 'HTTP 403 forbidden' } };
    expect(rootDenialReceiptCode(rejected)).toBeNull();
    expect(rootDenialReceiptCode({ ...rejected, last_receipt: { sync_state: 'effective', reason: 'extra writable root' } })).toBeNull();
    const { client: rejectedClient } = fixture(() => Response.json(rejected));
    expect((await rejectedClient.getSessionPolicy(scope)).rejection_reason).toBeUndefined();
    await expect(resolveBoundSessionPolicy({ ...scope, client: rejectedClient, permissionMode: 'approval',
      observed: null, isCurrent: () => true })).rejects.toMatchObject({ code: 'unverified', reason: undefined });
    expect(policyRequiresElevation({ ...policy, execution_class: 'elevated_bypass' } as SessionPolicy)).toBe(true);
    expect(policyRequiresElevation({ ...policy, configured: { sandbox: 'danger-full-access', approval_policy: 'never' } } as SessionPolicy)).toBe(true);
    expect(policyRequiresElevation({ ...policy, sync_state: 'rejected',
      configured: { sandbox: 'danger-full-access', approval_policy: 'never' } } as SessionPolicy)).toBe(false);
  });
});
