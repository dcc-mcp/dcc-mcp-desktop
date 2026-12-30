import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentSession, checkScheduler, replyForRun } from './agentSession';
import { CueMeshClient } from './cuemeshClient';
import { AgentControl, agentDirectory } from './agentControl';
import { clearTelemetryLogs, getTelemetryLogs } from '../lib/telemetryLogger';

// Offline rejection and receipt-shape tests. The live contract exercises the
// linked server and provider adapters separately and never uses these rows.
const origin = 'http://127.0.0.1:7474';
const scope = { agentId: 'codex', sessionId: 'ses_A', connectionRevision: 0 };
const session = { id: scope.sessionId, agent_id: scope.agentId, status: 'open' };
const requestId = 'request_0123456789';
const run = { id: 'run_A', agent_id: scope.agentId, session_id: scope.sessionId, status: 'running' };
const reply = { id: 'msg_run_A_assistant', session_id: scope.sessionId, role: 'assistant', content: 'echo' };
const configured = {
  session_id: scope.sessionId, account_id: 'owner', provider: 'codex-app-server', revision: 3,
  sync_state: 'configured', revoked: false, proven_callable: false, desired: { permission_mode: 'plan' },
  configured: { sandbox: 'read-only', permission_mode: 'read-only', approval_policy: 'on-request' },
  effective: null, capabilities: {
    provider: 'codex-app-server', can_readback_native: true, can_apply_permission_mode: true,
    can_apply_sandbox: true, can_apply_approval_policy: true, supported_permission_modes: ['read-only'],
    supported_permission_aliases: ['plan'], supported_sandboxes: ['read-only'], supported_approval_policies: ['on-request'],
  },
};

function transport(localCommand = false) {
  const client = new CueMeshClient(origin, origin);
  const binding = localCommand ? { ...scope, agentId: 'workbuddy' } : scope;
  const actor = { id: binding.agentId, type: 'workbuddy', available: true, can_chat: true };
  const runtime = { agent_id: actor.id, type: actor.type, provider: 'codebuddy', entrypoints: {
    acp: { transport: 'command', protocol: 'acp', available: true, configured: true },
  } };
  const state = {
    actor, commands: [] as string[], ticks: 0, heartbeat: true, instance: 'local', stage: 'running',
    session: { ...session, agent_id: actor.id },
    policy: (localCommand ? {
      ...configured, provider: 'generic-acp', desired: null, configured: null, sync_state: 'unsupported',
      capabilities: { provider: 'generic-acp' },
    } : { ...configured }) as Record<string, unknown>,
    modes: ['default', 'acceptEdits', 'plan'], currentMode: 'default', modeReads: 0,
    beforeModeRead: (_index: number) => {}, persistMode: true, subject: 'local-owner',
    registry: [runtime], active: false, truncated: false, unresolved: false,
    model: 'test', effort: 'high', allowChange: false, ignoreChange: false,
    reply: { ...reply }, approvals: [] as Record<string, unknown>[], submitCode: 0,
    run: { ...run, error: '', output: 'echo' }, role: 'owner', lastKey: '',
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = url.toString().slice(origin.length + '/api/v1/'.length);
    const mutation = init.method !== 'GET';
    if (mutation) state.commands.push(path);
    switch (path) {
      case 'scheduler': return Response.json({ product: 'CueMesh', instance_id: state.instance,
        status: state.stage, last_tick: new Date(1000000 + (state.heartbeat ? state.ticks++ : 0)).toISOString() });
      case 'accounts/me': return Response.json({ account_id: 'owner', subject_id: state.subject, roles: [state.role] });
      case 'agents':
      case 'agents?agent_id=' + encodeURIComponent(binding.agentId):
        return Response.json({ agents: [actor] });
      case 'runtimes': return Response.json({ runtimes: state.registry });
      case 'sessions/ses_A/resume': return Response.json({
        session: state.session, needs_reconciliation: state.unresolved,
        unresolved_run_ids: state.unresolved ? [run.id] : [],
        active_tasks: state.active ? [{ ...state.run, kind: 'prompt' }] : [],
        pending_approval_ids: state.approvals.map(row => row.approval_id),
        truncated: { unresolved_run_ids: false, active_tasks: state.truncated, pending_approval_ids: false },
      });
      case 'sessions': return Response.json({ sessions: [state.session] });
      case 'sessions/ses_A': return Response.json(state.session);
      case 'sessions/ses_A/approvals': return Response.json({ approvals: state.approvals });
      case 'sessions/ses_A/policy':
        if (mutation) {
          expect(JSON.parse(String(init.body))).toMatchObject({ permission_mode: 'plan', expected_revision: 3 });
          state.policy = { ...state.policy, revision: 4 };
        }
        return Response.json(state.policy);
      case 'sessions/ses_A/acp-options': {
        const selector = (currentValue: string) => ({
          type: 'select', id: 'mode', category: 'mode', currentValue, options: state.modes.map(value => ({ value })),
        });
        const options = (model: string, effort: string) => ({ configOptions: [
          { id: 'model', category: 'model', currentValue: model,
            options: [{ value: 'test' }, { value: 'old', disabled: true }, ...(state.allowChange ? [{ value: 'selected' }] : [])] },
          { id: 'level', category: 'thought_level', currentValue: effort,
            options: [{ value: 'high' }, ...(state.allowChange ? [{ value: 'low' }] : [])] },
          ...(localCommand ? [selector(state.currentMode)] : []),
        ] });
        if (mutation) {
          const update = JSON.parse(String(init.body));
          if (update.configId !== 'mode') {
            const model = update.configId === 'model' ? update.value : state.model;
            const effort = update.configId === 'level' ? update.value : state.effort;
            if (!state.ignoreChange) Object.assign(state, { model, effort });
            return Response.json(options(model, effort));
          }
          expect(update).toEqual({ configId: 'mode', value: 'plan' });
          if (state.persistMode) state.currentMode = 'plan';
          return Response.json({ configOptions: [selector('plan')] });
        }
        state.beforeModeRead(++state.modeReads);
        return Response.json(options(state.model, state.effort));
      }
      case 'sessions/ses_A/runs':
        state.lastKey = new Headers(init.headers).get('Idempotency-Key') ?? '';
        if (state.submitCode) return Response.json({ error: 'secret detail' }, { status: state.submitCode });
        return Response.json(state.run);
      case 'runs/run_A': return Response.json(state.run);
      case 'sessions/ses_A/messages': return Response.json({ messages: [state.reply] });
      default: throw new Error('Unexpected route: ' + path);
    }
  });
  return { state, client, api: agentSession(client, binding) };
}

beforeEach(() => { vi.useFakeTimers(); clearTelemetryLogs(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('agent session contract', () => {
  it('requires a matching session and a canonical assistant message, never a text match', () => {
    expect(replyForRun(reply, scope.sessionId, run.id)).toBe(true);
    expect(replyForRun({ ...reply, run_id: run.id }, scope.sessionId, run.id)).toBe(true);
    for (const patch of [{ id: 'other' }, { run_id: 'other' }, { session_id: 'other' }, { role: 'user' }]) {
      expect(replyForRun({ ...reply, ...patch }, scope.sessionId, run.id)).toBe(false);
    }
  });

  const switchInput = { kind: 'model' as const, value: 'selected', expectedModel: 'test', expectedEffort: 'high',
    expectedRevision: 3 };

  it('selects an advertised model and effort through the verified session only', async () => {
    const { client, state } = transport();
    state.allowChange = true;
    const api = new AgentControl(client, scope.agentId, scope.sessionId, 'local');
    expect(await agentDirectory(client)).toEqual([expect.objectContaining({ agentId: 'codex', sessionIds: ['ses_A'] })]);
    await expect(api.switchTo('other', 'ses_A')).rejects.toMatchObject({ code: 'forbidden' });
    expect(api.owns('codex', 'ses_A')).toBe(true);
    expect((await api.switchTo('codex', 'ses_A')).model).toBe('test');
    expect(await api.select(switchInput)).toMatchObject({ changed: true, model: 'selected', status: 'confirmed' });
    await expect(api.select(switchInput)).rejects.toMatchObject({ code: 'conflict' });
    const selected = { ...switchInput, expectedModel: 'selected' };
    expect(await api.select(selected)).toMatchObject({ changed: false });
    await expect(api.select({ ...selected, value: 'old' })).rejects.toMatchObject({ code: 'unsupported' });
    expect(await api.select({ ...selected, kind: 'effort', value: 'low' })).toMatchObject({ effort: 'low' });
    expect(state.commands).toEqual(['sessions/ses_A/acp-options', 'sessions/ses_A/acp-options']);
    client.setEndpoint('http://127.0.0.1:7475');
    await expect(api.select(selected)).rejects.toMatchObject({ code: 'stale' });
  });

  it('rejects mismatched, revoked and ineffective writes', async () => {
    const { api, state } = transport();
    state.allowChange = true;
    state.ignoreChange = true;
    await expect(api.select({ ...switchInput, expectedRevision: 2 })).rejects.toMatchObject({ code: 'conflict' });
    await expect(api.select(switchInput, () => false)).rejects.toMatchObject({ code: 'stale' });
    await expect(api.select(switchInput)).rejects.toMatchObject({ code: 'unverified' });
    state.role = 'viewer';
    await expect(api.select(switchInput)).rejects.toMatchObject({ code: 'forbidden' });
    state.role = 'owner';
    state.policy.revoked = true;
    await expect(api.select(switchInput)).rejects.toMatchObject({ code: 'revoked' });
    expect(state.commands).toEqual(['sessions/ses_A/acp-options']);
  });

  it.each(['completed', 'failed', 'cancel', 'owner', 'permission'] as const)(
    'reconciles a deferred change once against the original run (%s)', async scenario => {
      const { client, state } = transport();
      const api = new AgentControl(client, scope.agentId, scope.sessionId, 'local');
      state.active = state.allowChange = true;
      await expect(api.select(switchInput, 'another')).rejects.toMatchObject({ code: 'busy' });
      const queued = await api.select(switchInput, run.id);
      if (queued.status !== 'waiting_for_run') throw new Error('No pending choice');
      const { id } = queued.pending;
      expect(api.hasPending()).toBe(true);
      expect((await api.inspect()).pending?.value).toBe(switchInput.value);
      expect(() => api.cancel('wrong')).toThrow();
      await expect(api.switchTo(scope.agentId, scope.sessionId)).rejects.toMatchObject({ code: 'busy' });
      await expect(api.select(switchInput)).rejects.toMatchObject({ code: 'busy' });
      expect(await api.reconcile(id)).toMatchObject({ status: 'waiting_for_run' });
      expect(state.commands).toEqual([]);
      state.active = false;
      state.run.status = scenario === 'failed' ? 'failed' : 'completed';
      if (scenario === 'cancel') {
        expect(api.cancel(id)).toMatchObject({ status: 'cancelled' });
        await expect(api.reconcile(id)).rejects.toMatchObject({ code: 'stale' });
      } else if (scenario === 'owner' || scenario === 'permission') {
        if (scenario === 'owner') state.subject = 'other';
        else state.policy.revision = 5;
        await expect(api.reconcile(id)).rejects.toMatchObject({ code: 'conflict' });
      } else {
        expect(await api.reconcile(id)).toMatchObject({ status: scenario === 'completed' ? 'confirmed' : 'cancelled' });
      }
      expect(state.commands).toHaveLength(scenario === 'completed' ? 1 : 0);
      expect(api.hasPending()).toBe(false);
    },
  );

  it('distinguishes configuration from an effective permission receipt', async () => {
    const { api, state } = transport();
    expect(await api.inspect()).toMatchObject({
      model: 'test', models: ['test'], effort: 'high', levels: ['high'], approvals: [],
      policy: { verified: false, configured: 'read-only', effective: null, canRestrict: true },
    });
    await expect(api.restrict(2)).rejects.toMatchObject({ code: 'conflict' });
    expect(state.commands).toEqual([]);
    expect(await api.restrict(3)).toMatchObject({ revision: 4, state: 'configured', verified: false });
    state.policy = { ...state.policy, effective: configured.configured, sync_state: 'effective',
      proven_callable: true, last_source: 'native_readback' };
    expect((await api.inspect()).policy.verified).toBe(true);
    state.role = 'viewer';
    await expect(api.restrict(4)).rejects.toMatchObject({ code: 'forbidden' });
    expect(state.commands).toEqual(['sessions/ses_A/policy']);
  });

  it('binds WorkBuddy Code to the session policy and waits for the provider before claiming verification', async () => {
    const { api, state } = transport(true);
    const plan = { permission_mode: 'plan' };
    state.policy = { ...configured, provider: 'workbuddy-code', configured: plan, desired: plan,
      execution_class: 'interactive_bounded', capabilities: {
        ...configured.capabilities, provider: 'workbuddy-code', can_apply_sandbox: false, can_apply_approval_policy: false,
        supported_permission_modes: ['plan', 'default', 'acceptEdits'], supported_sandboxes: [], supported_approval_policies: [],
      } };
    expect(await api.inspect()).toMatchObject({ nativeMode: null, policy: { configured: 'plan', verified: false } });
    const checked = api.preflight(expected);
    await vi.advanceTimersByTimeAsync(600);
    await expect(checked).resolves.toMatchObject({
      submitted: false, nativeMode: null, policy: { configured: 'plan', verified: false },
    });
    expect(state.commands).toEqual([]);
    await expect(api.restrict(3, 'default')).rejects.toMatchObject({ code: 'conflict' });
    await expect(api.restrict(3)).resolves.toMatchObject({ nativeMode: null, configured: 'plan', verified: false });
    state.policy = { ...state.policy, effective: plan, proven_callable: true,
      sync_state: 'effective', last_source: 'native_readback' };
    expect((await api.inspect()).policy).toMatchObject({ effective: 'plan', verified: true });
    expect(state.commands).toEqual(['sessions/ses_A/policy']);
  });

  it.each(['auto', 'dontAsk', 'acceptEdits', 'fullAccess'])(
    'keeps the automated client from bypassing the approval flow in managed ACP mode %s', async mode => {
      const { api, state } = transport(true);
      const value = { permission_mode: mode };
      state.policy = { ...configured, provider: 'workbuddy-code', configured: value, desired: value,
        execution_class: mode === 'fullAccess' ? 'elevated_bypass' : 'interactive_bounded', capabilities: {
          ...configured.capabilities, provider: 'workbuddy-code', can_apply_sandbox: false, can_apply_approval_policy: false,
          supported_permission_modes: ['plan', 'default', mode], supported_sandboxes: [], supported_approval_policies: [],
        } };
      const preflight = api.preflight(expected).catch(error => error);
      await vi.advanceTimersByTimeAsync(600);
      expect(await preflight).toMatchObject({ code: 'unsafe' });
      const outcome = api.submit('test', requestId, 'test', 3).catch(error => error);
      await vi.advanceTimersByTimeAsync(600);
      expect(await outcome).toMatchObject({ code: 'unsafe' });
      expect(state.commands).toEqual([]);
    },
  );

  it('checks the selected ACP mode after writing without claiming sandbox enforcement', async () => {
    const { api, state } = transport(true);
    await expect(api.restrict(3)).rejects.toMatchObject({ code: 'conflict' });
    await expect(api.restrict(3, 'plan')).rejects.toMatchObject({ code: 'conflict' });
    expect(state.commands).toEqual([]);
    await expect(api.restrict(3, 'default')).resolves.toMatchObject({
      state: 'unsupported', verified: false, effective: null,
      nativeMode: { current: 'plan', source: 'acp-options', canRestrict: true },
    });
    await expect(api.restrict(3, 'plan')).resolves.toMatchObject({ nativeMode: { current: 'plan' } });
    expect(state.commands).toEqual(['sessions/ses_A/acp-options']);
  });

  it.each(['auto', 'bypassPermissions', 'fullAccess', 'dontAsk'])(
    'can narrow an inherited %s setting but will not select or submit under it', async mode => {
      const { api, state } = transport(true);
      state.currentMode = mode;
      state.modes.push(mode);
      const snapshot = await api.inspect();
      expect(snapshot.nativeMode).toMatchObject({
        current: mode, canRestrict: true, restriction: 'plan', allowsApprovalFlow: false,
      });
      expect(snapshot.nativeMode?.choices).not.toContain(mode);
      const outcome = api.submit('test', requestId, 'test', 3, mode).catch(error => error);
      await vi.advanceTimersByTimeAsync(600);
      expect(await outcome).toMatchObject({ code: 'unsafe' });
      expect(state.commands).toEqual([]);
      await expect(api.restrict(3, mode)).resolves.toMatchObject({
        nativeMode: { current: 'plan', allowsApprovalFlow: true },
      });
      expect(state.commands).toEqual(['sessions/ses_A/acp-options']);
    },
  );

  it('rejects an acknowledged but ineffective native mode write without replay', async () => {
    const { api, state } = transport(true);
    state.persistMode = false;
    await expect(api.restrict(3, 'default')).rejects.toMatchObject({ code: 'unverified' });
    expect(state.commands).toEqual(['sessions/ses_A/acp-options']);
  });

  it('rejects ambiguous runtimes, unbounded choices and a changed mode or principal', async () => {
    const { api, state } = transport(true);
    state.registry.push(state.registry[0]);
    await expect(api.restrict(3, 'default')).rejects.toMatchObject({ code: 'unsupported' });
    state.registry.pop();
    state.modes = ['default', 'acceptEdits', 'auto', 'bypassPermissions'];
    await expect(api.restrict(3, 'default')).rejects.toMatchObject({ code: 'unsupported' });
    state.modes.push('plan');
    state.beforeModeRead = i => { if (i === 3) state.currentMode = 'acceptEdits'; };
    await expect(api.restrict(3, 'default')).rejects.toMatchObject({ code: 'conflict' });
    state.beforeModeRead = () => { state.subject = 'other'; };
    await expect(api.restrict(3, 'acceptEdits')).rejects.toMatchObject({ code: 'stale' });
    state.role = 'viewer';
    await expect(api.restrict(3, 'acceptEdits')).rejects.toMatchObject({ code: 'forbidden' });
    expect(state.commands).toEqual([]);
  });

  it.each([
    ['active', 'busy'], ['truncated', 'unverified'], ['unresolved', 'needs_reconciliation'],
  ] as const)('blocks permission changes and submissions for %s sessions', async (flag, code) => {
    const { state, api } = transport();
    state[flag] = true;
    await expect(api.restrict(3)).rejects.toMatchObject({ code });
    const outcome = api.submit('test', requestId, 'test', 3).catch(error => error);
    await vi.advanceTimersByTimeAsync(600);
    expect(await outcome).toMatchObject({ code });
    expect(state.commands).toEqual([]);
  });

  it('refuses stale connections, foreign owners, foreign runs and path-like identifiers', async () => {
    const { state, client, api } = transport();
    await expect(api.observe('../run')).rejects.toMatchObject({ code: 'invalid' });
    state.run.session_id = 'other';
    await expect(api.observe(run.id)).rejects.toMatchObject({ code: 'stale' });
    state.session.agent_id = 'other';
    await expect(api.inspect()).rejects.toMatchObject({ code: 'stale' });
    client.setEndpoint(origin, 'other');
    await expect(api.restrict(3)).rejects.toMatchObject({ code: 'stale' });
    expect(state.commands).toEqual([]);
  });

  it('identifies the unique pending approval and verifies the persisted reply on completion', async () => {
    const { state, api } = transport();
    state.approvals = [
      { session_id: scope.sessionId, run_id: run.id, approval_id: 'ours', options: [] },
      { session_id: scope.sessionId, run_id: 'foreign', approval_id: 'theirs', options: [] },
    ];
    expect(await api.observe(run.id)).toMatchObject({ awaitingApproval: true, approvals: ['ours'], terminal: false });
    state.run.status = 'completed';
    expect(await api.observe(run.id)).toMatchObject({
      awaitingApproval: false, approvals: [], terminal: true, confirmedInHistory: true, reply: 'echo',
    });
    state.reply.content = 'wrong';
    expect((await api.observe(run.id)).confirmedInHistory).toBe(false);
  });

  it.each([['login required', 'login_required'], ['approval denied', 'permission_denied'],
    ['quota', 'rate_limited'], ['timeout', 'outcome_unconfirmed'], ['model not found', 'model_unavailable'],
    ['other', 'provider_failed']])('classifies %s without exporting the original error', async (input, code) => {
    const { api, state } = transport();
    state.run.status = 'failed';
    state.run.error = input + ' private-marker';
    const result = await api.observe(run.id);
    expect(result).toMatchObject({ failure: code, reply: null, terminal: true });
    expect(JSON.stringify(result)).not.toContain('private-marker');
  });

  const expected = { expectedModel: 'test', expectedEffort: 'high', expectedRevision: 3 };

  it.each([true, false])('checks the live selection without sending or granting access (native %s)', async local => {
    const { api, state } = transport(local);
    const outcome = api.preflight({ ...expected, ...(local ? { expectedMode: 'default' } : {}) });
    await vi.advanceTimersByTimeAsync(600);
    await expect(outcome).resolves.toMatchObject({
      submitted: false, scheduler: 'advancing', model: expected.expectedModel, effort: expected.expectedEffort,
      nativeMode: local ? 'default' : null, policy: { verified: false, revision: 3 },
    });
    expect(state.commands).toEqual([]);
    expect(state.lastKey).toBe('');
  });

  it.each([
    ['model', 'selection_changed'], ['effort', 'selection_changed'], ['active', 'busy'],
    ['approval', 'awaiting_approval'], ['revoked', 'revoked'], ['revision', 'conflict'],
    ['incomplete', 'unverified'], ['unresolved', 'needs_reconciliation'], ['stopped', 'scheduler_unavailable'],
    ['blocked', 'forbidden'], ['unavailable', 'unavailable'], ['mode', 'conflict'], ['elevated', 'unsafe'],
  ] as const)('returns an actionable failure for %s before dispatch', async (scenario, code) => {
    const native = scenario === 'mode' || scenario === 'elevated';
    const { api, state } = transport(native);
    const input = { ...expected, expectedMode: native ? 'default' : undefined };
    switch (scenario) {
      case 'model': input.expectedModel = 'previous'; break;
      case 'effort': input.expectedEffort = 'low'; break;
      case 'active': state.active = true; break;
      case 'approval': state.approvals.push({
        session_id: scope.sessionId, run_id: run.id, approval_id: 'ours', options: [],
      }); break;
      case 'revoked': state.policy.revoked = true; break;
      case 'revision': state.policy.revision = 4; break;
      case 'incomplete': state.truncated = true; break;
      case 'unresolved': state.unresolved = true; break;
      case 'stopped': state.heartbeat = false; break;
      case 'blocked': state.actor.can_chat = false; break;
      case 'unavailable': state.actor.available = false; break;
      case 'mode': state.currentMode = 'plan'; break;
      case 'elevated': input.expectedMode = state.currentMode = 'acceptEdits'; break;
    }
    const outcome = api.preflight(input).catch(error => error);
    await vi.advanceTimersByTimeAsync(6100);
    expect(await outcome).toMatchObject({ operation: 'preflight', code });
    expect(state.commands).toEqual([]);
  });

  it('checks the actual effort and approvals again after an earlier success', async () => {
    const { api, state } = transport();
    const outcome = api.preflight(expected);
    await vi.advanceTimersByTimeAsync(600);
    await expect(outcome).resolves.toMatchObject({ submitted: false });
    state.allowChange = true;
    state.effort = 'low';
    const submit = () => api.submit('private-prompt', requestId, 'test', 3, undefined, 'high').catch(err => err);
    const stale = submit();
    await vi.advanceTimersByTimeAsync(600);
    expect(await stale).toMatchObject({ code: 'selection_changed' });
    state.effort = 'high';
    state.approvals.push({ session_id: scope.sessionId, run_id: run.id, approval_id: 'ours', options: [] });
    const blocked = submit();
    await vi.advanceTimersByTimeAsync(600);
    expect(await blocked).toMatchObject({ code: 'awaiting_approval' });
    expect(state.commands).toEqual([]);
  });

  it.each([0, 403, 409, 503])('preserves one submission key without automatic replay for %i', async code => {
    const { api, state } = transport();
    state.submitCode = code;
    const outcome = api.submit('private-prompt', requestId, 'test', 3).catch(err => err);
    await vi.advanceTimersByTimeAsync(600);
    expect(await outcome).toMatchObject(code ? {
      code: code === 403 ? 'forbidden' : code === 409 ? 'conflict' : 'unknown_delivery',
    } : { runId: run.id, requestId, status: 'running' });
    expect(state.commands).toEqual(['sessions/ses_A/runs']);
    expect(state.lastKey).toBe(requestId);
    expect(JSON.stringify(getTelemetryLogs())).not.toContain('private-prompt');
  });

  it('rejects a frozen or changed scheduler even when the daemon is running', async () => {
    const { api, client, state } = transport();
    state.heartbeat = false;
    const pending = api.submit('test', requestId, 'test', 3).catch(err => err);
    await vi.advanceTimersByTimeAsync(6100);
    expect(await pending).toMatchObject({ code: 'scheduler_unavailable' });
    await expect(checkScheduler(client, 'elsewhere')).rejects.toMatchObject({ code: 'stale' });
    state.stage = 'degraded';
    await expect(checkScheduler(client)).rejects.toMatchObject({ code: 'scheduler_unavailable' });
    expect(state.commands).toEqual([]);
  });
});
