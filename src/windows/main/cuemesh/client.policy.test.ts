import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { resolveSessionPolicyForDispatch } from '../../../stores/sessionPolicy';
import {
  boundedWorkBuddyMode, confirmWorkBuddyMode, connectionPolicyReader, isLocalWorkBuddy, policyProviderForRuntime,
  request as submit, type Agent, type AgentRuntime, type Connection, type RuntimeProvider,
} from './client';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const connection: Connection = { baseUrl: 'https://other.invalid/mesh', token: 'fixture-only' };
const request = { sessionId: 's1', agentId: 'qa', permissionMode: 'auto' as const, isCurrent: () => true };
const config = { sandbox: 'read-only', permission_mode: 'read-only', approval_policy: 'on-request' };
const policy = {
  session_id: 's1', account_id: 'selected', provider: 'codex-app-server', revision: 3,
  sync_state: 'configured', revoked: false, desired: { permission_mode: 'plan' },
  configured: config, effective: null, proven_callable: false,
  capabilities: {
    provider: 'codex-app-server', can_apply_permission_mode: true, can_readback_native: true,
    can_apply_sandbox: true, can_apply_approval_policy: true,
    supported_permission_modes: ['read-only', 'workspace-write'], supported_sandboxes: ['read-only', 'workspace-write'],
    supported_approval_policies: ['on-request'], supported_permission_aliases: ['plan', 'approval'],
  },
};
const proof = {
  account: { account_id: 'selected', subject_id: 'selected-user' },
  session: { id: 's1', agent_id: 'qa', status: 'open' }, policy_status: 200, policy,
};

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Network disabled'); }));
  vi.spyOn(cuemeshClient, 'getSessionPolicy').mockRejectedValue(new Error('Wrong connection'));
});
afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  expect(cuemeshClient.getSessionPolicy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(invoke).mockReset();
});

describe('alternate connection policy', () => {
  it('requires local submission readiness even when the older provider reports a usable runtime', () => {
    const agent: Agent = {
      id: 'qa', type: 'workbuddy', name: 'QA', provider: null, avatar: null, description: null,
      instructions: null, model: null, capabilities: { acp: 'supported' },
    };
    const provider: RuntimeProvider = {
      id: 'codebuddy', kind: 'agent', registered: true, execution: 'native', capabilities: { prompt: true },
      availability: { configured: true, can_submit: true, login: 'unknown' },
    };
    const acp = { available: true, configured: true, transport: 'acp', protocol: 'codebuddy-acp' };
    const runtime: AgentRuntime = { agent_id: agent.id, entrypoints: { acp }, runtime_provider: provider };
    expect(policyProviderForRuntime(agent, runtime)).toBe('generic-acp');
    expect(policyProviderForRuntime(agent, { ...runtime, runtime_contract: provider })).toBe('generic-acp');
    expect(policyProviderForRuntime(agent, { ...runtime, runtime_contract: null,
      runtime_provider: { ...provider, availability: null } })).toBe('generic-acp');
    expect(policyProviderForRuntime()).toBeUndefined();
    expect(policyProviderForRuntime(agent)).toBeUndefined();
    expect(policyProviderForRuntime(agent, { agent_id: agent.id } as AgentRuntime)).toBeUndefined();
    expect(policyProviderForRuntime(agent, { ...runtime, entrypoints: {} })).toBeUndefined();
    expect(policyProviderForRuntime(agent, { ...runtime, entrypoints: { acp: { ...acp, configured: false } } }))
      .toBeUndefined();

    // An older server can return a login state outside the current discovery type.
    const loginRequired = { login: 'required' } as unknown as RuntimeProvider['availability'];
    const refusals: Partial<RuntimeProvider>[] = [
      { registered: false }, { execution: 'remote' }, { availability: { can_submit: false } },
      { availability: { configured: false } }, { availability: loginRequired },
    ];
    for (const override of refusals) {
      const blocked = { ...runtime, runtime_contract: { ...provider, ...override } };
      expect(isLocalWorkBuddy(agent, blocked)).toBe(false);
      expect(policyProviderForRuntime(agent, blocked)).toBeUndefined();
    }
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each(['codex-app-server', 'claude-cli'])('uses the declared %s protocol rather than an old agent label', protocol => {
    const runtime = { agent_id: 'qa', entrypoints: { acp: { available: true, protocol } } };
    expect(policyProviderForRuntime(undefined, runtime)).toBe(protocol);
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    ['command', 'acp', 'workbuddy-code', 'workbuddy-code'],
    ['stdio', 'codebuddy-acp', 'workbuddy-code', 'workbuddy-code'],
    ['command', 'acp', 'antigravity-acp', 'antigravity-acp'],
    ['endpoint', 'acp', 'workbuddy-code', undefined],
    ['command', 'http', 'workbuddy-code', undefined],
    ['command', 'acp', 'unknown', undefined],
  ])('restricts %s %s permission dialect %s to local adapters', (transport, protocol, permission_provider, expected) => {
    const runtime = { agent_id: 'local', entrypoints: { acp: { available: true, configured: true,
      protocol, transport, permission_provider } } };
    expect(policyProviderForRuntime(undefined, runtime)).toBe(expected);
  });

  it('negotiates grouped edit alternatives without mutating the catalog or selecting raw Auto', () => {
    const model = { id: 'model', category: 'model', type: 'select', options: [{ value: 'default' }] };
    const mode = { id: 'mode', category: 'mode', type: 'select', currentValue: 'plan', options: [
      { group: 'edits', options: [{ value: 'auto' }, { value: 'acceptEdits' }, { value: 'bypassPermissions' }] },
      { group: 'review', options: [{ value: 'read-only' }, { value: 'plan' }] },
    ] };
    expect(boundedWorkBuddyMode([model], 'auto')).toBeNull();
    expect(boundedWorkBuddyMode([model, mode], 'auto')?.options).toEqual([{ value: 'acceptEdits' }]);
    expect(boundedWorkBuddyMode([mode], 'approval')?.options).toEqual([{ value: 'plan' }, { value: 'read-only' }]);
    expect(mode.options[0].options).toHaveLength(3);
    expect(() => boundedWorkBuddyMode([{ ...mode, type: 'text' }], 'approval')).toThrow('Invalid WorkBuddy');
    expect(() => boundedWorkBuddyMode([{ ...mode, options: [{ value: 'acceptEdits' }] }], 'approval'))
      .toThrow('Unsupported WorkBuddy');
    expect(() => confirmWorkBuddyMode({ configOptions: [model, mode] }, 'plan')).not.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('refuses absent, malformed or self-asserted permission evidence', async () => {
    const mode = { id: 'mode', category: 'mode', type: 'select', currentValue: 'plan', options: [{ value: 'plan' }] };
    const operation = { kind: 'set_session_acp_option' as const, session_id: 's1', config_id: 'mode', value: 'plan' };
    for (const data of [null, {}, { configOptions: mode }, { configOptions: [null, { id: 'model' }] },
      { configOptions: [{ ...mode, type: 'text' }] }, { configOptions: [{ ...mode, options: null }] }]) {
      vi.mocked(invoke).mockResolvedValueOnce({ data });
      await expect(submit(connection, operation)).rejects.toThrow('Unconfirmed WorkBuddy permission');
    }
    const elevated = { ...mode, currentValue: 'auto', options: [{ value: 'auto' }] };
    expect(() => confirmWorkBuddyMode({ configOptions: [elevated] }, 'auto')).toThrow('Unconfirmed WorkBuddy permission');
    expect(invoke).toHaveBeenCalledTimes(6);
  });

  it.each(['approval', 'workspace-write'] as const)('snapshots bounded %s run options before the bridge resolves', async permission_mode => {
    const options = { permission_mode, skill_ids: ['review'] };
    const run = { kind: 'create_run' as const, session_id: 's1', key: 'qa-run', content: 'synthetic', options };
    vi.mocked(invoke).mockResolvedValueOnce({ data: { id: 'accepted' }, revision: null });
    const pending = submit(connection, run);
    options.skill_ids.push('late');
    await expect(pending).resolves.toMatchObject({ data: { id: 'accepted' } });
    expect(invoke).toHaveBeenCalledExactlyOnceWith('cuemesh_request', {
      ...connection, request: { ...run, options: { permission_mode, skill_ids: ['review'] } },
    });
  });

  it('does not treat a model-only ACP change as a native permission receipt', async () => {
    const operation = { kind: 'set_session_acp_option' as const, session_id: 's1', config_id: 'model', value: 'qa-model' };
    const reply = { data: { configOptions: [{ id: 'model', currentValue: 'qa-model' }] }, revision: 2 };
    vi.mocked(invoke).mockResolvedValueOnce(reply);
    await expect(submit(connection, operation)).resolves.toEqual(reply);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('cuemesh_request', { ...connection, request: operation });
  });

  it('rejects a retired reader or moved endpoint before IPC, and drops late evidence after navigation', async () => {
    const selected = { ...connection };
    let active = true;
    const reader = connectionPolicyReader(selected, () => active);
    const scope = { sessionId: 's1', agentId: 'qa', connectionRevision: reader.getConnectionRevision() };
    const moved = connectionPolicyReader({ ...connection }, () => false);
    await expect(moved.getSessionPolicy(scope)).rejects.toMatchObject({ code: 'stale' });
    selected.baseUrl = 'https://replacement.invalid/mesh';
    expect(reader.getConnectionRevision()).toBe(-1);
    await expect(reader.getSessionPolicy(scope)).rejects.toMatchObject({ code: 'stale' });
    expect(invoke).not.toHaveBeenCalled();

    const liveReader = connectionPolicyReader(connection, () => active);
    vi.mocked(invoke).mockImplementationOnce(async () => {
      active = false;
      return { data: proof };
    });
    await expect(liveReader.getSessionPolicy(scope)).rejects.toMatchObject({ code: 'stale' });
    expect(liveReader.getConnectionRevision()).toBe(-1);
    expect(invoke).toHaveBeenCalledOnce();
  });

  it.each([
    ['policy_forbidden', 'forbidden'], ['policy_conflict', 'conflict'], ['policy_stale', 'stale'],
    ['policy_forbidden: unexpected bridge detail', 'unavailable'],
  ])('keeps a bridge refusal (%s) distinct from an authenticated missing route', async (message, code) => {
    const client = connectionPolicyReader(connection, () => true);
    vi.mocked(invoke).mockRejectedValueOnce(new Error(message));
    await expect(resolveSessionPolicyForDispatch({ ...request, client })).rejects.toMatchObject({
      code, message: 'Session policy: ' + code,
    });
    expect(invoke).toHaveBeenCalledExactlyOnceWith('cuemesh_request', {
      ...connection, request: { kind: 'session_policy', session_id: 's1', agent_id: 'qa' },
    });
  });

  it('rejects a missing, ambiguous or different WorkBuddy readback after a bounded choice', async () => {
    const mode = { id: 'mode', category: 'mode', type: 'select', currentValue: 'workspace-write',
      options: [{ value: 'workspace-write', name: 'Edit' }] };
    const op = { kind: 'set_session_acp_option' as const, session_id: 's1', config_id: 'mode', value: 'workspace-write' };
    for (const configOptions of [[], [mode, mode], [{ ...mode, id: 'other' }], [{ ...mode, category: 'model' }],
      [{ ...mode, currentValue: 'auto' }], [{ ...mode, options: [{ value: 'auto' }] }]]) {
      vi.mocked(invoke).mockResolvedValueOnce({ data: { configOptions } });
      await expect(submit(connection, op)).rejects.toThrow();
    }
    vi.mocked(invoke).mockResolvedValueOnce({ data: { configOptions: [mode] } });
    await expect(submit(connection, op)).resolves.toMatchObject({ data: { configOptions: [mode] } });
  });

  it('negotiates only an exact local WorkBuddy agent and available runtime', () => {
    const agent = { id: 'codebuddy', type: 'workbuddy' } as Agent;
    const runtime: AgentRuntime = { agent_id: 'codebuddy', entrypoints: { acp: { available: true, transport: 'stdio' } } };
    expect(isLocalWorkBuddy(agent, runtime)).toBe(true);
    expect(isLocalWorkBuddy(agent, { ...runtime, agent_id: 'other' })).toBe(false);
    expect(isLocalWorkBuddy({ ...agent, type: 'generic' }, runtime)).toBe(false);
    for (const entry of [{ available: false }, {}, { available: true, protocol: 'claude-cli' },
      ...['workbuddy-cloud-task-acp', 'workbuddy-enterprise-acp', 'workbuddy-http-acp', 'workbuddy-local-assistant']
        .map(transport => ({ available: true, transport }))]) {
      expect(isLocalWorkBuddy(agent, { ...runtime, entrypoints: { acp: entry } })).toBe(false);
    }
    expect(isLocalWorkBuddy(agent, { ...runtime, runtime_contract: {
      id: 'remote', kind: 'agent', registered: true, execution: 'remote', capabilities: { prompt: true },
    } })).toBe(false);
  });

  it('admits the local command registration without granting its identity to lookalikes', () => {
    const agent = { id: 'workbuddy', type: 'workbuddy', available: true, can_chat: true };
    const acp = { transport: 'command', protocol: 'acp', available: true, configured: true };
    const runtime = { agent_id: agent.id, type: 'workbuddy', provider: 'codebuddy', entrypoints: { acp } };
    expect(isLocalWorkBuddy(agent, runtime)).toBe(true);
    const coding = { ...agent, id: 'codebuddy' };
    expect(isLocalWorkBuddy(coding, { ...runtime, agent_id: coding.id, provider: 'workbuddy' })).toBe(true);
    expect(isLocalWorkBuddy(coding, { ...runtime, agent_id: coding.id })).toBe(false);
    expect(isLocalWorkBuddy({ ...agent, id: 'other' }, { ...runtime, agent_id: 'other' })).toBe(false);
    for (const diff of [{ enabled: false }, { available: false }, { can_chat: false }, { available_pending: true }]) {
      expect(isLocalWorkBuddy({ ...agent, ...diff }, runtime)).toBe(false);
    }
    for (const diff of [{ type: 'generic' }, { provider: 'other' }, { access_mode: 'disabled' }, { available: false }]) {
      expect(isLocalWorkBuddy(agent, { ...runtime, ...diff })).toBe(false);
    }
    for (const diff of [{ protocol: 'other' }, { available: false }, { configured: false }, { transport: 'http' }]) {
      expect(isLocalWorkBuddy(agent, { ...runtime, entrypoints: { acp: { ...acp, ...diff } } })).toBe(false);
    }
    expect(isLocalWorkBuddy(agent, { ...runtime, availability: 'needs_login' })).toBe(false);
  });

  it('never downgrades a previously observed connection or borrows another reader for the same session', async () => {
    const client = connectionPolicyReader(connection, () => true);
    vi.mocked(invoke).mockResolvedValue({ data: proof });
    const observed = (await resolveSessionPolicyForDispatch({ ...request, client })).policy;
    const another = connectionPolicyReader({ ...connection }, () => true);
    await expect(resolveSessionPolicyForDispatch({ ...request, client: another, observed })).rejects.toMatchObject({ code: 'stale' });
    vi.mocked(invoke).mockResolvedValueOnce({ data: { ...proof, policy: { ...policy, revision: 4 } } });
    await expect(resolveSessionPolicyForDispatch({ ...request, client, observed })).rejects.toMatchObject({ code: 'conflict' });
    vi.mocked(invoke).mockResolvedValueOnce({ data: { ...proof, policy_status: 404, policy: null } });
    await expect(resolveSessionPolicyForDispatch({ ...request, client, observed })).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('requires the exact WorkBuddy mode selector and only offers bounded native values', () => {
    const option = {
      id: 'mode', category: 'mode', type: 'select', currentValue: 'default',
      options: ['auto', 'bypassPermissions', 'acceptEdits', 'workspace-write', 'default'].map(value => ({ value })),
    };
    expect(boundedWorkBuddyMode([option], 'auto')?.options).toEqual([{ value: 'workspace-write' }]);
    expect(boundedWorkBuddyMode([option], 'approval')?.options).toEqual([{ value: 'default' }]);
    for (const rows of [[option, option], [{ ...option, id: 'other' }], [{ ...option, category: 'model' }],
      [{ ...option, options: [{ value: 'auto' }] }]]) {
      expect(() => boundedWorkBuddyMode(rows, 'auto')).toThrow();
    }
  });

  it('accepts a legacy route only with current account and exact open owner proof', async () => {
    const client = connectionPolicyReader(connection, () => true);
    const legacy = { ...proof, policy_status: 404, policy: null };
    vi.mocked(invoke).mockResolvedValueOnce({ data: legacy });
    expect(await resolveSessionPolicyForDispatch({ ...request, client })).toEqual({
      source: 'legacy', permission_mode: 'workspace-write', policy: null,
    });
    for (const change of [{ account: {} }, { session: { ...proof.session, agent_id: 'other' } },
      { session: { ...proof.session, status: 'closed' } }, { session: { ...proof.session, id: 'another' } },
      { policy_status: 403 }]) {
      vi.mocked(invoke).mockResolvedValueOnce({ data: { ...legacy, ...change } });
      await expect(resolveSessionPolicyForDispatch({ ...request, client })).rejects.toThrow();
    }
    vi.mocked(invoke).mockRejectedValueOnce('CueMesh returned HTTP 404: private detail');
    await expect(resolveSessionPolicyForDispatch({ ...request, client })).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('rejects changed credentials and revoked or crossed native records', async () => {
    const selected = { ...connection };
    const client = connectionPolicyReader(selected, () => true);
    for (const patch of [{ revoked: true }, { account_id: 'other' }, { session_id: 'different' },
      { configured: { ...config, sandbox: 'danger-full-access' } }]) {
      vi.mocked(invoke).mockResolvedValueOnce({ data: { ...proof, policy: { ...policy, ...patch } } });
      await expect(resolveSessionPolicyForDispatch({ ...request, client })).rejects.toThrow();
    }
    vi.mocked(invoke).mockImplementationOnce(async () => {
      selected.token = 'replacement';
      return { data: proof };
    });
    await expect(resolveSessionPolicyForDispatch({ ...request, client })).rejects.toMatchObject({ code: 'stale' });
  });

  it('rejects unbounded permission values at both IPC entry points', async () => {
    for (const value of ['auto', 'bypassPermissions', 'danger-full-access', 'unknown']) {
      await expect(submit(connection, { kind: 'create_run', session_id: 's1', key: 'k', content: 'test',
        options: { permission_mode: value as never } })).rejects.toThrow();
      await expect(submit(connection, { kind: 'set_session_acp_option', session_id: 's1', config_id: 'mode', value })).rejects.toThrow();
    }
    expect(invoke).not.toHaveBeenCalled();
  });

  it('uses the selected bridge with the exact signed scope and no workbench credential substitution', async () => {
    vi.mocked(invoke).mockResolvedValue({ data: proof, revision: null });
    const client = connectionPolicyReader(connection, () => true);
    const result = await resolveSessionPolicyForDispatch({ ...request, client });
    expect(invoke).toHaveBeenCalledExactlyOnceWith('cuemesh_request', {
      ...connection, request: { kind: 'session_policy', session_id: 's1', agent_id: 'qa' },
    });
    expect(result).toMatchObject({ source: 'session', policy: { ...policy, can_write: false } });
    expect(result).not.toHaveProperty('permission_mode');
    expect(JSON.stringify(result)).not.toContain(connection.token);
  });
});
