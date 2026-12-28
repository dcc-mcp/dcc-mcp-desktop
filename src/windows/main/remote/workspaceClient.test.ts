import { describe, expect, it } from 'vitest';
import { RECEIPT_SCHEMA } from '../../../lib/commandReceipts';
import { parseWorkspaceNodes, workspaceRuns } from '../../../lib/remoteWorkspace';
import { reviewRequest } from '../../../lib/workspaceReceipts';
import { bindCommandReview, loadWorkspace, type WorkspaceLink } from './workspaceClient';

function fixture() {
  const roster = { ok: true, tenant_id: 'qa', nodes: [{
    tenant_id: 'qa', node_id: 'controller', instance_id: 'boot', is_local: true,
    status: 'online', capabilities: ['execution_node:local'],
  }] };
  const [node] = parseWorkspaceNodes(roster);
  const task = {
    id: 'r', session_id: 's', agent_id: 'agent', source: 'web', kind: 'prompt',
    status: 'completed', attempts: 1, execution_dir: '/checkout',
  };
  const contract = { execution_node: 'local', deployment_mode: 'local', host_kind: 'shared_service' };
  const admission = { runtime: task.agent_id, attempt: 1, deployment_contract: { ...contract } };
  const row = { ...task, deployment_contract: contract, deployment_attempts: [admission] };
  const [owner] = workspaceRuns({ runs: [row] }, node);
  const policy = {
    run_id: task.id, attempt: 1, provider: 'codex-app-server', sync_state: 'effective',
    sandbox: 'read-only', cwd: task.execution_dir, policy_revision: 1,
  };
  const receipt = {
    schema: RECEIPT_SCHEMA, scope: 'command', run_id: task.id, attempt: 1, command_id: 'cmd',
    runtime: policy.provider, execution_node: { kind: 'sandbox', id: policy.sandbox },
    state: 'exited', exit_code: 17, termination_reason: 'exit',
  };
  const capability = {
    status: 'supported', runtime: policy.provider, source: 'native-command-events',
    supports_elapsed_ms: true, supports_exit_code: true, supports_output_artifact: true,
  };
  const events = [
    { seq: 0, session_id: 's', event_type: 'prompt.options.accepted', data: policy },
    { seq: 1, session_id: 's', event_type: 'prompt.tool.completed', data: {
      run_id: 'r', attempt: 1, tool_id: 'cmd', command_receipt: receipt,
    } },
  ];
  const link: WorkspaceLink = {
    scope: 'qa', name: 'qa', session: 's',
    async read(op) {
      if (op.kind === 'runs') return { runs: [row] };
      if (op.kind === 'sessions') return { sessions: [{ id: 's', agent_id: 'agent', project_dir: '/checkout' }] };
      if (op.kind === 'events') return { session_id: 's', events: op.after < 0 ? events : [], next_after: events.at(-1).seq };
      if (op.kind === 'workspace' && op.op === 'nodes') return roster;
      if (op.kind === 'workspace' && op.op === 'task') return task;
      if (op.kind === 'workspace' && op.op === 'commands') return {
        run_id: 'r', session_id: 's', task_status: 'completed', attempts: 1, event_cursor: 1, capability, commands: [receipt],
      };
      throw new Error('Unexpected operation');
    },
  };
  const load = () => loadWorkspace(link, new AbortController().signal, node, owner);
  return { load, link, policy, admission, capability, receipt, contract, events, row };
}

describe('workspace transport guards for local runtime sandbox policies', () => {
  it('keeps the effective sandbox on the command and rechecks the original deployment at handoff', async () => {
    for (const mode of ['read-only', 'workspace-write']) {
      const f = fixture();
      f.policy.sandbox = f.receipt.execution_node.id = mode;
      const { evidence, task } = await f.load();
      expect(evidence.commands).toHaveLength(1);
      expect(evidence.commands[0]).toMatchObject({ execution_node: { kind: 'sandbox', id: mode }, exit_code: 17 });
      expect(evidence.progress).toBeUndefined();
      const review = reviewRequest('qa', task, evidence.commands[0], 'retry');
      const context = { kind: 'runtime', app: 'desktop', attrs: {} };
      await bindCommandReview(review, f.link, 's', 'agent', context);
      expect(context.attrs).toMatchObject({ command_review: {
        attempt: 1, run_id: 'r', command_id: 'cmd', node_id: 'controller', sandbox: mode, policy_revision: 1,
      } });
      f.policy.policy_revision++;
      await expect(bindCommandReview(review, f.link, 's', 'agent', context)).rejects.toThrow();
      f.policy.policy_revision--;
      f.admission.deployment_contract.execution_node = 'ssh:other';
      await expect(bindCommandReview(review, f.link, 's', 'agent', context)).rejects.toThrow();
    }
  });

  it.each([
    { exit_code: 0 },
    { exit_code: 9 },
    { state: 'cancelled', termination_reason: 'cancelled' },
  ])('rejects contradictory terminal events before binding a retry (%j)', async (change) => {
    const f = fixture();
    f.receipt.exit_code = 7;
    const { task, evidence } = await f.load();
    const review = reviewRequest(f.link.scope, task, evidence.commands[0], 'retry');
    Object.assign(f.events[1].data, { command_receipt: { ...f.receipt, ...change } });
    const context = { kind: 'runtime', app: 'desktop', attrs: { keep: true } };
    await expect(bindCommandReview(review, f.link, 's', 'agent', context)).rejects.toThrow(/conflicting/i);
    expect(context.attrs).toEqual({ keep: true });
  });

  it('checks terminal duplicates before the commands parser folds the response', async () => {
    const f = fixture();
    const read = f.link.read;
    f.link.read = async op => {
      const result = await read(op);
      if (op.kind !== 'workspace' || op.op !== 'commands') return result;
      return { ...result as object, commands: [{ ...f.receipt, exit_code: 0 }, f.receipt] };
    };
    await expect(f.load()).rejects.toThrow(/conflicting/i);
  });

  it('does not choose a review target by array order when two execution bindings match', async () => {
    const f = fixture();
    const { task, evidence } = await f.load();
    const review = reviewRequest(f.link.scope, task, evidence.commands[0], 'retry');
    f.receipt.execution_node = { kind: 'local', id: task.node.id };
    Object.assign(f.events[1].data, { command_receipt: {
      ...f.receipt, execution_node: { kind: 'sandbox', id: f.policy.sandbox },
    } });
    const context = { kind: 'runtime', app: 'desktop', attrs: {} };
    await expect(bindCommandReview(review, f.link, 's', 'agent', context)).rejects.toThrow();
    expect(context.attrs).toEqual({});
  });

  it('accepts matching replays and ignores a stale nonterminal observation', async () => {
    const f = fixture();
    const { task, evidence } = await f.load();
    const review = reviewRequest(f.link.scope, task, evidence.commands[0], 'retry');
    const terminal = f.events[1];
    f.events.push({ ...terminal, seq: 2 }, { ...terminal, seq: 3, data: {
      run_id: f.receipt.run_id, attempt: f.receipt.attempt, tool_id: f.receipt.command_id,
      command_receipt: { ...f.receipt, state: 'running', exit_code: undefined, termination_reason: undefined },
    } });
    const context = { kind: 'runtime', app: 'desktop', attrs: {} };
    await bindCommandReview(review, f.link, 's', 'agent', context);
    expect(context.attrs).toEqual({ command_review: review.origin });
  });

  it('rejects conflicting effective policies even after a terminal command', async () => {
    const f = fixture();
    f.events.push({ ...f.events[0], seq: 2, data: { ...f.policy, policy_revision: 2 } });
    await expect(f.load()).rejects.toThrow('Conflicting command policy');
  });

  it('does not infer a guest or an exit code from legacy native events', async () => {
    const f = fixture();
    const read = f.link.read;
    f.row.deployment_attempts = [];
    f.link.read = async (op) => {
      if (op.kind === 'workspace' && op.op === 'commands') throw new Error('CueMesh workspace returned HTTP 404 Not Found');
      if (op.kind !== 'events') return read(op);
      const native = { ...f.events[1], data: {
        run_id: 'r', attempt: 1, tool_id: 'cmd', kind: 'commandExecution', tool_transport: 'native', status: 'failed',
      } };
      return { session_id: 's', events: op.after < 0 ? [f.events[0], native] : [], next_after: 1 };
    };
    const { evidence } = await f.load();
    expect(evidence.capability.status).toBe('partial');
    expect(evidence.commands[0]).toMatchObject({ schema: 'prompt.tool', execution_node: { kind: 'local' }, explicit_failure: true });
    expect(evidence.commands[0].exit_code).toBeUndefined();
    expect(evidence.commands[0].localPolicy).toBeUndefined();
  });

  it('rejects missing, remote or crossed policy evidence', async () => {
    for (const change of [
      { attempt: 2 }, { provider: 'another' }, { cwd: '/wrong' }, { sync_state: 'unverified' },
      { sandbox: 'workspace-write' }, { policy_revision: 0 }, { run_id: 'another' }, { local_fallback: true },
    ]) {
      const f = fixture();
      Object.assign(f.policy, change);
      await expect(f.load()).rejects.toThrow();
    }
    for (const mutate of [
      (f: ReturnType<typeof fixture>) => { f.events[0].session_id = 'other'; },
      (f: ReturnType<typeof fixture>) => { f.contract.deployment_mode = 'remote'; },
      (f: ReturnType<typeof fixture>) => { f.admission.runtime = 'other'; },
      (f: ReturnType<typeof fixture>) => { f.row.deployment_attempts.push(f.admission); },
      (f: ReturnType<typeof fixture>) => { Object.assign(f.contract, { local_fallback: true }); },
      (f: ReturnType<typeof fixture>) => { f.events.shift(); },
      (f: ReturnType<typeof fixture>) => { f.row.deployment_attempts = []; },
      (f: ReturnType<typeof fixture>) => { f.capability.source = 'execution-node'; },
      (f: ReturnType<typeof fixture>) => { f.receipt.runtime = 'acp'; },
      (f: ReturnType<typeof fixture>) => { f.receipt.execution_node.id = f.policy.sandbox = 'sandbox:guest'; },
    ]) {
      const f = fixture();
      mutate(f);
      await expect(f.load()).rejects.toThrow();
    }
  });
});
