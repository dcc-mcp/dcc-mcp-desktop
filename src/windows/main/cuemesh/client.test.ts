import { invoke } from '@tauri-apps/api/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  dccAssignmentConfirmationKey, dccSourceMatchesInventory, errorMessage, forkSession,
  isWorkbuddyHttpRuntimeInitialized, mapDccInventory, mergeSubagentChildren,
  parseWorkbuddyHttpRuntimeFailure, read, readDccAssignmentSource, readMcpBindingConnections,
  request, sessionForkOperation, subagentAssignmentErrorMessage, subagentAssignmentKey,
  supportsDccReadAssignment, unsupportedSessionFork, unsupportedSubagentAssignment, validateRunOptions,
  type Request, type RunOptions, type RuntimeProvider, type SessionForkResponse,
  type SubagentChild, type WorkbuddyHttpRuntimeStatus,
} from './client';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const bridge = vi.mocked(invoke);
const connection = { baseUrl: 'https://gateway.invalid', token: 'fixture' };
const recipient = {
  agent_id: 'reviewer', label: 'Review', task: 'Check the mesh', instructions: 'Read only', skill_ids: ['inspect'],
};

describe('CueMesh request boundary', () => {
  beforeEach(() => { bridge.mockReset(); });

  it('preserves the run revision and snapshots the selected skills before dispatch', async () => {
    const skill_ids = Array.from({ length: 16 }, (_, index) => 'skill-' + index);
    const run: Request = {
      kind: 'create_run', session_id: 'chat', content: 'Inspect', key: 'attempt',
      options: { model: 'local', effort: 'low', skill_ids },
    };
    const reply = { revision: 4, data: { id: 'run' } };
    bridge.mockResolvedValueOnce(reply);
    const submitted = structuredClone(run);
    const pending = request(connection, run);
    skill_ids.pop();
    await expect(pending).resolves.toEqual(reply);
    expect(bridge.mock.calls).toEqual([['cuemesh_request', { ...connection, request: submitted }]]);
  });

  it('distinguishes inherited skills from an explicit empty selection', () => {
    expect(validateRunOptions({ model: 'local' })).toStrictEqual({ model: 'local' });
    expect(validateRunOptions({ skill_ids: [] })).toStrictEqual({ skill_ids: [] });
  });

  it.each([
    [null, /object/], [[], /object/], [{ skill_ids: 'inspect' }, /array/],
    [{ skill_ids: Array(17).fill('inspect') }, /at most 16/],
    [{ skill_ids: ['inspect', 'inspect'] }, /unique/],
    [{ skill_ids: [''] }, /non-empty/], [{ skill_ids: [' inspect'] }, /untrimmed/],
    [{ skill_ids: ['in\nspect'] }, /strings/], [{ skill_ids: [42] }, /strings/],
  ])('rejects malformed run options before IPC %#', async (options, reason) => {
    await expect(request(connection, {
      kind: 'create_run', session_id: 'chat', content: 'Inspect', key: 'attempt', options: options as RunOptions,
    })).rejects.toThrow(reason);
    expect(bridge).not.toHaveBeenCalled();
  });

  it('passes an explicit denial for the chosen approval without changing the session mode', async () => {
    const decision: Request = {
      kind: 'decide_run_approval', run_id: 'turn', approval_id: 'permission', option_id: 'deny',
    };
    bridge.mockResolvedValueOnce({ data: { status: 'denied' }, revision: 3 });
    await expect(read(connection, { ...decision })).resolves.toEqual({ status: 'denied' });
    expect(bridge.mock.calls).toEqual([['cuemesh_request', { ...connection, request: decision }]]);
  });

  it('preserves the same fork key and message boundary on explicit retry after a timeout', async () => {
    const input = { source_session_id: 'original', target_agent_id: 'reviewer', key: 'fork-key' };
    const operation = { kind: 'fork_session', session_id: 'original', agent_id: 'reviewer', key: 'fork-key' };
    expect(sessionForkOperation(input)).toStrictEqual(operation);
    const bounded = { ...input, through_seq: 0 };
    const result: SessionForkResponse = {
      created: false, source_session_id: 'original', copied_messages: 0,
      session: { id: 'existing', agent_id: 'reviewer', updated_at: '2026-01-01T00:00:00Z' },
    };
    bridge.mockRejectedValueOnce(new Error('timed out')).mockResolvedValueOnce({ data: result, revision: null });
    await expect(forkSession(connection, bounded)).rejects.toThrow('timed out');
    expect(bridge).toHaveBeenCalledOnce();
    await expect(forkSession(connection, bounded)).resolves.toEqual(result);
    const args = { ...connection, request: { ...operation, through_seq: 0 } };
    expect(bridge.mock.calls).toEqual([['cuemesh_request', args], ['cuemesh_request', args]]);
  });
});

describe('DCC read delegation', () => {
  const source = {
    run_id: 'turn', app: 'blender', instance_id: '00000000-0000-4000-8000-000000000001', gateway_id: 'gateway-a',
  };
  const instance = { id: source.instance_id, app: source.app, label: 'Studio', gateway_id: 'unverified' };

  it('requires the current provider to grant access even when legacy flags allow it', () => {
    const subagents = { dcc_read_target: true };
    const provider: RuntimeProvider = {
      id: 'target', kind: 'agent', registered: true, capabilities: { prompt: true, subagent_dcc_read_target: true },
    };
    expect(supportsDccReadAssignment(undefined)).toBe(false);
    expect(supportsDccReadAssignment({ subagents })).toBe(true);
    expect(supportsDccReadAssignment({ runtime_provider: provider })).toBe(true);
    expect(supportsDccReadAssignment({
      subagents, runtime_provider: provider, runtime_contract: { ...provider, capabilities: { prompt: true } },
    })).toBe(false);
  });

  it('accepts only the full source identity from the same message run', () => {
    expect(readDccAssignmentSource({ run_id: 'turn', dcc_assignment_source: source })).toEqual(source);
    expect(readDccAssignmentSource({ dcc_assignment_source: source })).toEqual(source);
    expect(readDccAssignmentSource(null)).toBeUndefined();
    expect(readDccAssignmentSource({ run_id: 'another', dcc_assignment_source: source })).toBeUndefined();
    for (const change of [{ app: ' ' }, { run_id: '' }, { instance_id: '00000000' }, { gateway_id: '' }]) {
      expect(readDccAssignmentSource({ dcc_assignment_source: { ...source, ...change } })).toBeUndefined();
    }
  });

  it('binds inventory to the reporting gateway and requires the same app and instance', () => {
    const inventory = mapDccInventory({
      gateway: { gateway_id: 'gateway-a' }, instances: [null, [], 'bad', instance],
    });
    expect(inventory).toEqual([{ ...instance, gateway_id: 'gateway-a' }]);
    expect(dccSourceMatchesInventory(source, inventory)).toBe(true);
    expect(dccSourceMatchesInventory(null, inventory)).toBe(false);
    for (const change of [{ app: 'houdini' }, { instance_id: 'other' }, { gateway_id: 'gateway-b' }]) {
      expect(dccSourceMatchesInventory({ ...source, ...change }, inventory)).toBe(false);
    }
    for (const gateway of [undefined, [], { gateway_id: ' gateway-a' }, { gateway_id: ' ' }]) {
      const unverified = mapDccInventory({ gateway, instances: [instance] });
      expect(dccSourceMatchesInventory(source, unverified)).toBe(false);
      expect(unverified[0].gateway_id).toBeUndefined();
    }
    expect(mapDccInventory(null)).toEqual([]);
    expect(mapDccInventory({ instances: {} })).toEqual([]);
  });

  it('invalidates confirmation when the originating connection, task or gateway changes', () => {
    const key = dccAssignmentConfirmationKey(connection, 'chat', 'message', recipient, source);
    expect(dccAssignmentConfirmationKey({ ...connection, token: 'renewed' }, 'chat', 'message', recipient, source))
      .not.toBe(key);
    expect(dccAssignmentConfirmationKey(connection, 'chat', 'message', { ...recipient, task: 'Other' }, source))
      .not.toBe(key);
    expect(dccAssignmentConfirmationKey(connection, 'chat', 'message', recipient, { ...source, gateway_id: 'other' }))
      .not.toBe(key);
    for (const patch of [{ run_id: 'next' }, { app: 'other' }, { instance_id: '00000000-0000-4000-8000-000000000002' }]) {
      expect(dccAssignmentConfirmationKey(connection, 'chat', 'message', recipient, { ...source, ...patch })).not.toBe(key);
    }
    expect(dccAssignmentConfirmationKey(connection, 'other', 'message', recipient, source)).not.toBe(key);
    expect(dccAssignmentConfirmationKey({ ...connection, baseUrl: 'https://other.invalid' }, 'chat', 'message', recipient, source))
      .not.toBe(key);
  });
});

describe('MCP binding discovery', () => {
  const binding = { kind: 'mcp_binding', agent_id: 'a', plugin_id: 'plugin', id: 'binding', enabled: true };

  it('distinguishes invalid discovery from an empty list', () => {
    expect(readMcpBindingConnections({ connections: {} }, 'a', []).error).toMatch(/invalid/);
    expect(readMcpBindingConnections({ connections: [] }, 'a', [])).toEqual({ ids: {}, ambiguous: [], invalid: [] });
  });

  it('selects only unique enabled bindings for the requested plugins and agent', () => {
    const connections = [
      null, [], { ...binding, kind: 'channel' }, { ...binding, agent_id: 'b' },
      { ...binding, plugin_id: 'unrequested' },
      binding, { ...binding, enabled: false }, { ...binding, id: 'one', plugin_id: 'multiple' },
      { ...binding, id: 'two', plugin_id: 'multiple' }, { ...binding, plugin_id: 'off', enabled: false },
    ];
    expect(readMcpBindingConnections({ connections }, 'a', ['plugin', 'multiple', 'off', 'missing']))
      .toEqual({ ids: { plugin: 'binding' }, ambiguous: ['multiple'], invalid: [] });
  });

  it.each([{ id: '' }, { id: ' padded' }, { id: '.' }, { id: '..' }, { id: 'a\tb' }, { enabled: 1 }])(
    'quarantines malformed records with %j even alongside a valid binding', change => {
      const connections = [binding, { ...binding, ...change }];
      expect(readMcpBindingConnections({ connections }, 'a', ['plugin']))
        .toEqual({ ids: {}, ambiguous: [], invalid: ['plugin'] });
    },
  );
});

describe('assignment retries', () => {
  it('normalizes optional inputs while keeping the source, model, effort and task distinct', async () => {
    const key = (source?: string, model?: string, effort?: string) =>
      subagentAssignmentKey('chat', 'message', recipient, source, { model, effort });
    const original = await subagentAssignmentKey('chat', 'message', recipient);
    expect(original).toMatch(/^desktop-handoff-[0-9a-f]{64}$/);
    expect(await key(' ', '', ' ')).toBe(original);
    const scoped = await key('turn', 'studio', 'high');
    expect(await key(' turn ', ' studio ', ' high ')).toBe(scoped);
    expect(await key('next', 'studio', 'high')).not.toBe(scoped);
    expect(await key('turn', 'studio', 'low')).not.toBe(scoped);
    expect(await key('turn', 'preview', 'high')).not.toBe(scoped);
    expect(await key('turn', 'studio')).not.toBe(await key('turn', undefined, 'studio'));
    expect(await subagentAssignmentKey('chat', 'message', { ...recipient, task: 'Check UVs' })).not.toBe(original);
  });

  it('deduplicates assignments by session and run, preferring the fresh receipt', () => {
    const previous: SubagentChild = {
      proposal_id: 'proposal', agent_id: 'a', session_id: 'child', run_id: 'turn', label: 'Review', status: 'queued',
    };
    const current = { ...previous, status: 'running' };
    const prior = { ...previous, run_id: 'prior' };
    expect(mergeSubagentChildren([previous, prior], [current])).toEqual([current, prior]);
  });

  it.each([
    ['CueMesh returned HTTP 404 Not Found', true],
    [new Error(' CueMesh returned HTTP 405 Method Not Allowed '), true],
    ['CueMesh returned HTTP 404 Not Found: missing session', false],
    [new Error('CueMesh returned HTTP 403 Forbidden'), false],
  ])('recognizes only an unsupported route for %s', (cause, unsupported) => {
    expect(unsupportedSessionFork(cause)).toBe(unsupported);
    expect(unsupportedSubagentAssignment(cause)).toBe(unsupported);
  });

  it.each([
    ['CueMesh returned HTTP 405 Method Not Allowed', /不支持/],
    ['409 Assignment key already used', /幂等冲突/],
    ['409 newer message', /最新回复/],
    ['not enabled for delegation', /父 Agent/],
    ['selected Agent is unavailable for delegation', /接收方/],
    ['timed out', /复用本次幂等键/],
    ['409 other conflict', /刷新父会话/],
  ])('explains the recovery action for %s', (cause, expected) => {
    expect(subagentAssignmentErrorMessage(new Error(cause))).toMatch(expected);
  });
});

describe('runtime readiness and actionable failures', () => {
  it('accepts only a recognized WorkBuddy failure code and the exact initialized status', () => {
    expect(parseWorkbuddyHttpRuntimeFailure(new Error('workbuddy_runtime:listener_timeout'))).toBe('listener_timeout');
    expect(parseWorkbuddyHttpRuntimeFailure('workbuddy_runtime:listener_timeout extra')).toBeNull();
    expect(parseWorkbuddyHttpRuntimeFailure('listener_timeout')).toBeNull();
    const initialized = { stage: 'initialized', version: '1.0', login: 'unknown' } as const;
    expect(isWorkbuddyHttpRuntimeInitialized(initialized)).toBe(true);
    expect(isWorkbuddyHttpRuntimeInitialized({ stage: 'starting', login: 'unknown' })).toBe(false);
    expect(isWorkbuddyHttpRuntimeInitialized(null)).toBe(false);
    const unexpected = { ...initialized, login: 'unverified' };
    expect(isWorkbuddyHttpRuntimeInitialized(unexpected as WorkbuddyHttpRuntimeStatus)).toBe(false);
  });

  it.each([
    ['CueMesh returned an invalid event cursor', /停止更新/],
    ['CueMesh event cursor did not advance', /停止更新/],
    ['ACP runtime did not confirm the requested option', /未确认/],
    ['UserPromptSubmit hook blocked the prompt', /hook 阻断/],
    ['Quota exceeded', /额度/],
    ['Codex app-server: authentication required', /登录/],
    ['Provider authentication failed · private-input', /登录/],
    ['Stale policy revision · private-input', /核对当前引擎和权限/],
    ['The selected DCC process changed. Please choose it again.', /重新选择目标实例/],
    ['Provider rate limit exceeded · private-input', /请求受限/],
    ['model_not_found · private-input', /模型设置/],
    ['needs_reconciliation · private-input', /核对/],
    ['Failed to fetch · private-input', /连接中断/],
    ['HTTP 400 invalid_request_error · private-input', /HTTP 400 \(invalid_request_error\)/],
    ['HTTP 412', /刷新/],
  ])('provides specific guidance for %s', (cause, expected) => {
    expect(errorMessage(cause)).toMatch(expected);
    expect(errorMessage(cause)).not.toContain('private-input');
  });

  it('keeps provider payloads out of run history, reports and handoff notices', () => {
    for (const detail of ['Codex app-server: sample.scene', 'HTTP 400 invalid_request_error sample.scene', 'sample.scene']) {
      expect(errorMessage(new Error(detail))).not.toContain('sample.scene');
      expect(subagentAssignmentErrorMessage(detail)).not.toContain('sample.scene');
    }
    expect(errorMessage('HTTP 404 sample.scene')).toContain('HTTP 404');
    expect(subagentAssignmentErrorMessage('gateway offline')).toContain('网关离线');
  });
});
