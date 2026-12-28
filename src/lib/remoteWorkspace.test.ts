import { describe, expect, it, vi } from 'vitest';
import { CueMeshClient } from '../api/cuemeshClient';
import {
  canInspectNode, matchesExecution, parseWorkspaceNodes, sameNode, sameRunOwner, workspaceRuns, workspaceTask,
} from './remoteWorkspace';
import {
  classifyCommandReceipt, foldCommandReceipts, parseCommandReceipt, parseExecutionNode, parseRunCommandsResponse, RECEIPT_SCHEMA,
  type CommandReceipt,
} from './commandReceipts';
import { outputPage, reviewRequest, workspaceEvidence } from './workspaceReceipts';

const host = {
  tenant_id: 'team', node_id: 'render-1', alias: 'Render 1', status: 'online', instance_id: 'boot-1',
  is_local: false, runtimes: ['codex'], capabilities: ['os:linux', 'execution_node:ssh:worker'],
};
const local = { ...host, node_id: 'local-1', alias: '', node_label: 'Studio', is_local: true, capabilities: ['execution_node:local'] };
const roster = { ok: true, tenant_id: 'team', nodes: [local, host] };
const [here, ssh] = parseWorkspaceNodes(roster);
const rawRun = {
  id: 'r1', session_id: 's1', agent_id: 'codex', kind: 'prompt', source: 'web',
  status: 'failed', attempts: 2, context: { kind: 'runtime', app: 'desktop' },
};
const remoteRun = {
  ...rawRun, source: 'mesh', worker_id: 'scheduler-lease', execution_dir: '/private/render',
  context: { app: 'mesh', attrs: { origin_node_id: host.node_id, target_node: 'render-1' } },
};
const index = { runs: [rawRun, remoteRun] };
const [localRun] = workspaceRuns(index, here);
const [sshRun] = workspaceRuns(index, ssh);
const task = workspaceTask(rawRun, here, localRun);
const remote = workspaceTask(remoteRun, ssh, sshRun);
const grant = {
  id: 'output', run_id: 'r1', session_id: 's1', file: 'tool-output.txt', read_token: 'private-read-grant',
  version: 1, sha256: 'sha', bytes: 40, chars: 40,
};
const command = {
  schema: RECEIPT_SCHEMA, scope: 'command', command_id: 't1', attempt: 2, run_id: 'r1', execution_node: 'ssh:worker',
  local_fallback: false, runtime: 'codex', state: 'exited', elapsed_ms: 223, exit_code: 7,
  output_summary: 'build failed', log_artifact: grant,
};
const response = {
  run_id: 'r1', session_id: 's1', task_status: 'failed', attempts: 2, event_cursor: 7,
  capability: {
    status: 'supported', runtime: 'codex', source: 'native', supports_exit_code: true,
    supports_elapsed_ms: true, supports_output_artifact: true,
  },
  commands: [command],
};
const event = {
  session_id: 's1', seq: 1, event_type: 'prompt.tool.started', created_at: '2026-01-01T00:00:00Z',
  data: { run_id: 'r1', attempt: 2, tool_id: 't1', title: 'build', kind: 'commandExecution', tool_transport: 'native', status: 'running' },
};
const end = {
  ...event, seq: 2, event_type: 'prompt.tool.completed', created_at: '2026-01-01T00:00:01.120Z',
  data: { ...event.data, status: 'failed', title: '' },
};

describe('workspace service and task identity', () => {
  it('uses the advertised target and service lifetime, never an alias or a reachable desktop', () => {
    expect(ssh.target).toEqual({ kind: 'remote', id: 'worker' });
    expect(here.name).toBe('Studio');
    expect(matchesExecution(ssh, 'ssh:worker')).toBe(true);
    expect(matchesExecution(ssh, 'ssh:Worker')).toBe(false);
    expect(matchesExecution(ssh, 'local')).toBe(false);
    expect(matchesExecution(here, { kind: 'local', id: 'other' })).toBe(false);
    expect(parseExecutionNode('sandbox:guest-a')).toEqual({ kind: 'sandbox', id: 'guest-a' });
    expect(parseExecutionNode('ssh:bad host')).toEqual({ kind: 'unknown' });
    expect(sameNode(ssh, { ...ssh, instance: 'boot-2' })).toBe(false);
    expect(sameNode(ssh, { ...ssh, tenant: 'other' })).toBe(false);
    expect(sameNode(ssh, { ...ssh, target: { kind: 'sandbox', id: 'guest' } })).toBe(false);
    for (const change of [
      { status: 'offline' }, { status: 'degraded' }, { status: null }, { instance_id: null },
      { capabilities: null }, { capabilities: ['execution_node:local'] }, { capabilities: ['execution_node:ssh'] },
      { capabilities: ['execution_node:ssh:a', 'execution_node:ssh:b'] }, { is_local: true },
    ]) {
      const [node] = parseWorkspaceNodes({ ...roster, nodes: [{ ...host, ...change }] });
      expect(canInspectNode(node)).toBe(false);
      expect(() => workspaceRuns(index, node)).toThrow();
    }
    for (const invalid of [
      null, {}, { ...roster, nodes: [host, host] }, { ...roster, nodes: [local, { ...local, node_id: 'second' }] },
      { ...roster, nodes: [{ ...host, tenant_id: 'other' }] }, { ...roster, nodes: [{ ...host, node_id: '..' }] },
    ]) expect(() => parseWorkspaceNodes(invalid)).toThrow();
  });

  it('projects only the matching mesh owner and verifies the selected task against the index', () => {
    expect(workspaceRuns({ runs: [rawRun, { ...rawRun, attempts: 1 }, remoteRun, {}] }, here)).toEqual([localRun]);
    expect(workspaceRuns({ runs: [{ ...rawRun, status: 'running' }, rawRun, { ...rawRun, status: 'running' }] }, here)).toEqual([localRun]);
    expect(workspaceRuns({ runs: [rawRun] }, ssh)).toEqual([]);
    expect(workspaceRuns({ runs: [remoteRun] }, here)).toEqual([]);
    expect(workspaceRuns({ runs: [{ ...rawRun, source: 'unidentified' }] }, here)).toEqual([]);
    expect(workspaceRuns({ runs: [{ ...remoteRun, context: { app: 'mesh', attrs: {
      origin_node_id: host.node_id, target_node: 'local',
    } } }] }, ssh)).toEqual([]);
    expect(remote.directory).toBe('/private/render');
    expect(workspaceTask({ ...rawRun, worker_id: 'scheduler-lease' }, here, localRun)).toEqual(task);
    expect(workspaceTask({ ...remoteRun, worker_id: 'another-lease' }, ssh, sshRun)).toEqual(remote);
    expect(() => workspaceRuns({ runs: [rawRun, { ...rawRun, session_id: 'other' }] }, here)).toThrow();
    for (const change of [
      { id: 'else' }, { session_id: 'else' }, { agent_id: 'else' }, { attempts: 1 }, { status: 'queued' },
      { execution_dir: '' }, { local_fallback: true },
      { execution_node: 'local' }, { resolved_instance_id: 'wrong' }, { resolved_node_id: 'wrong' },
      { source: 'web' }, { context: { app: 'mesh', attrs: { origin_node_id: 'local-1' } } },
    ]) expect(() => workspaceTask({ ...remoteRun, ...change }, ssh, sshRun)).toThrow();
    const dcc = { kind: 'dcc', app: 'example', attrs: { gateway_session: 'instance', dcc_lock: 'instance', pid: 9, file: 'scene.dcc' } };
    expect(workspaceTask({ ...rawRun, context: dcc }, here, localRun).dcc).toEqual({ app: 'example', instance: 'instance', pid: 9, file: 'scene.dcc' });
    expect(() => workspaceTask({ ...rawRun, context: { ...dcc, attrs: { ...dcc.attrs, dcc_lock: 'other' } } }, here, localRun)).toThrow();
  });
});

describe('published and task-owned node contracts', () => {
  const protocol = 'cuemesh.node.v1';
  const id = 'node_0123456789abcdef0123456789abcdef';
  const session_id = 'session_' + id;
  const workspace = { cwd: '/task/checkout', base_commit: '01234567' };
  const binding = {
    node_id: 'ssh:lab', instance_id: 'linux-01', runtime_version: '0.17.0', repository: '/srv/source',
    mcp_endpoint: 'http://127.0.0.1:8700/mcp', dcc_instance_id: 'dcc-a',
  };
  const capabilities = ['execution_node:ssh:lab', 'execution_instance:linux-01', 'runtime_version:0.17.0', protocol, 'desktop:headless'];
  const descriptor = { ...host, node_id: binding.node_id, instance_id: binding.instance_id, status: 'degraded', capabilities };
  const [node] = parseWorkspaceNodes({ ...roster, nodes: [descriptor] });
  const context = { node_binding: binding, workspace };
  const run = { id, session_id, agent_id: 'node_execution', kind: 'node_execution', source: 'mesh', status: 'waiting', attempts: 1, context };
  const [owner] = workspaceRuns({ runs: [run, run] }, node);
  const target = workspaceTask({ ...run, worker_id: node.id, execution_dir: null }, node, owner);
  const ready = { session_id, event_type: 'task.node.ready', data: {
    run_id: id, attempt: 1, execution_node: binding.node_id, instance_id: binding.instance_id,
    runtime_version: binding.runtime_version, desktop_capability: 'headless', workspace, local_fallback: false, pending: null,
  } };
  const cmd = { schema: RECEIPT_SCHEMA, scope: 'command', command_id: 'build-1', attempt: 1, run_id: id,
    execution_node: { kind: 'remote', id: 'ssh:lab' }, runtime: protocol, state: 'exited', elapsed_ms: 23, exit_code: 7 };
  const api = { run_id: id, session_id, task_status: 'waiting', attempts: 1, event_cursor: 3,
    capability: { ...response.capability, runtime: protocol, source: 'execution-node', supports_output_artifact: false },
    commands: [cmd] };

  it('accepts only the published explicit local transport and never infers execution from a peer', () => {
    const old = { ...local, os: 'windows', transports: ['local'], capabilities: ['os:windows'] };
    const [controller] = parseWorkspaceNodes({ ...roster, nodes: [old] });
    expect(canInspectNode(controller)).toBe(true);
    expect(workspaceRuns({ runs: [rawRun, run, remoteRun] }, controller)).toEqual([localRun]);
    expect(workspaceTask({ ...rawRun, execution_dir: '/source', context: { workspace } }, controller, localRun).directory)
      .toBe(workspace.cwd);
    for (const change of [{ is_local: false }, { transports: ['cloud_relay'] }, { transports: ['local', 'cloud_relay'] },
      { capabilities: [] }, { capabilities: ['os:windows', 'execution_node:unknown'] }, { status: 'offline' }]) {
      const [candidate] = parseWorkspaceNodes({ ...roster, nodes: [{ ...old, ...change }] });
      expect(canInspectNode(candidate)).toBe(false);
    }
  });

  it('requires the complete worker advertisement even if the passive roster looks online', () => {
    expect(canInspectNode(node)).toBe(true);
    expect(node.worker).toEqual({ id: 'ssh:lab', instance: 'linux-01', version: '0.17.0' });
    for (const change of [{ status: 'offline' }, { node_id: 'ssh:other' }, { instance_id: 'other' },
      { capabilities: capabilities.slice(0, -1) }, { capabilities: [...capabilities, 'execution_instance:other'] },
      { capabilities: [...capabilities, 'runtime_version:future'] }, { capabilities: capabilities.slice(1) }]) {
      const [candidate] = parseWorkspaceNodes({ ...roster, nodes: [{ ...descriptor, ...change }] });
      expect(canInspectNode(candidate)).toBe(false);
    }
    const [changed] = parseWorkspaceNodes({ ...roster, nodes: [{ ...descriptor,
      capabilities: capabilities.map(c => c.replace('0.17.0', '0.18.0')) }] });
    expect(sameNode(node, changed)).toBe(false);
    expect(workspaceRuns({ runs: [run] }, changed)).toEqual([]);
  });

  it('checks task, session, node, MCP and checkout identity twice without grouping prompts into worker runs', () => {
    expect(target.directory).toBe(workspace.cwd);
    expect(target.execution?.dccInstance).toBe('dcc-a');
    expect(workspaceRuns({ runs: [rawRun, remoteRun, run, run] }, node)).toEqual([owner]);
    expect(workspaceRuns({ runs: [run] }, here)).toEqual([]);
    for (const change of [{ session_id: 'another' }, { kind: 'prompt' }, { agent_id: 'codex' },
      { source: 'web' }, { attempts: 2 }, { worker_id: 'local' }, { execution_dir: '/local' },
      { resolved_instance_id: 'other' }, { execution_node: 'local' }, { local_fallback: true },
      { workspace: { ...workspace, base_commit: 'other' } }, { context: { ...context, sandbox_guest_id: 'other' } },
      ...[{ node_id: 'local' }, { instance_id: 'other' }, { runtime_version: 'other' }, { repository: '' },
        { mcp_endpoint: 'https://outside.invalid/mcp' }, { mcp_endpoint: undefined }, { mcp_endpoint: 'http://127.0.0.1:65536/mcp' }]
        .map(patch => ({ context: { ...context, node_binding: { ...binding, ...patch } } })),
    ]) {
      expect(workspaceRuns({ runs: [{ ...run, ...change }] }, node)).toEqual([]);
      expect(() => workspaceTask({ ...run, ...change }, node, owner)).toThrow();
    }
    const moved = { ...run, context: { ...context, workspace: { ...workspace, cwd: '/moved' } } };
    expect(() => workspaceTask(moved, node, owner)).toThrow();
    expect(() => workspaceRuns({ runs: [run, moved] }, node)).toThrow();
    const [pending] = workspaceRuns({ runs: [{ ...run, context: { node_binding: binding } }] }, node);
    expect(sameRunOwner(pending, owner)).toBe(true);
    expect(sameRunOwner(owner, pending)).toBe(false);
  });

  it('uses the task event as the no-fallback proof for real v1 command rows and deduplicates reconnects', () => {
    const tool = { session_id, event_type: 'prompt.tool.failed',
      data: { run_id: id, attempt: 1, command_receipt: cmd, tool_id: cmd.command_id } };
    const evidence = workspaceEvidence(target, [ready, tool, ready, tool], api);
    expect(evidence.progress).toEqual({ verified: true, state: 'ready' });
    expect(evidence.commands).toHaveLength(1);
    expect(evidence.commands[0]).toMatchObject(cmd);
    expect(() => workspaceEvidence(target, [tool], api)).toThrow();
    expect(() => workspaceEvidence(target, [ready], response)).toThrow();
    expect(() => workspaceEvidence(target, [ready], { ...api, capability: response.capability })).toThrow();
    for (const change of [{ execution_node: { kind: 'local' } }, { execution_node: { kind: 'remote', id: 'lab' } },
      { attempt: 0 }, { runtime: 'codex' }, { local_fallback: true }]) {
      expect(() => workspaceEvidence(target, [ready], { ...api, commands: [{ ...cmd, ...change }] })).toThrow();
    }
    for (const change of [{ execution_node: 'local' }, { instance_id: 'other' }, { local_fallback: true },
      { local_fallback: undefined }, { runtime_version: 'future' }, { desktop_capability: 'interactive_desktop' },
      { attempt: 2 }, { workspace: { ...workspace, cwd: '/other' } }, { workspace: { ...workspace, base_commit: 'other' } }]) {
      expect(() => workspaceEvidence(target, [{ ...ready, data: { ...ready.data, ...change } }], api)).toThrow();
    }
  });

  it('keeps local worker commands out of the ordinary local chat composer', () => {
    const [controller] = parseWorkspaceNodes({ ...roster, nodes: [{ ...local,
      capabilities: ['execution_node:local', ...capabilities.slice(1)] }] });
    const own = { ...run, context: { ...context, node_binding: { ...binding, node_id: 'local' } } };
    const [localOwner] = workspaceRuns({ runs: [own, run] }, controller);
    expect(controller.instance).toBe('boot-1');
    expect(localOwner.execution?.instance).toBe('linux-01');
    const work = workspaceTask(own, controller, localOwner);
    const evidence = workspaceEvidence(work, [{ ...ready, data: { ...ready.data, execution_node: 'local' } }],
      { ...api, commands: [{ ...cmd, execution_node: { kind: 'local' } }] });
    expect(evidence.commands[0].exit_code).toBe(7);
    expect(() => reviewRequest('scope', { ...work, status: 'completed' }, evidence.commands[0], 'retry')).toThrow();
  });

  it('separates preparation, failed contact, pending reconciliation and cleanup from command status', () => {
    const unavailable = { session_id, event_type: 'task.node.unavailable',
      data: { run_id: id, attempt: 1, execution_node: node.id, status: 'instance_changed', local_fallback: false } };
    expect(workspaceEvidence(target, []).progress).toEqual({ state: 'preparing', verified: false });
    expect(workspaceEvidence(target, [unavailable]).progress).toEqual({ state: 'unavailable', verified: false });
    expect(workspaceEvidence(target, [ready, unavailable], api).progress?.state).toBe('unavailable');
    const pending = { ...ready, event_type: 'task.node.unconfirmed', data: { ...ready.data, pending: 'cmd' } };
    expect(workspaceEvidence(target, [ready, pending], api).progress?.state).toBe('unconfirmed');
    const completed = { ...ready, event_type: 'task.node.completed',
      data: { ...ready.data, reclamation: { deferred: 'dirty' } } };
    expect(workspaceEvidence(target, [completed]).progress).toMatchObject({ state: 'completed', cleanup: 'deferred' });
    expect(() => workspaceEvidence(target, [{ ...ready, event_type: 'task.node.stopped' }])).toThrow();
  });
});

describe('command and file evidence', () => {
  it('rejects crossed HTTP command filters and never echoes upstream errors or a capability-bearing URL', async () => {
    const client = new CueMeshClient('https://mesh.invalid');
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      for (const filter of [{ attempt: 1 }, { commandId: 'different' }]) {
        fetch.mockResolvedValueOnce(Response.json(response));
        expect((await client.getRunCommands('r1', filter)).status).toBe('unsupported');
      }
      fetch.mockResolvedValueOnce(Response.json({ error: 'read_token=private' }, { status: 403 }));
      await expect(client.getRunCommands('r1', { commandId: 'private-command' }))
        .rejects.toThrow(/^CueMesh HTTP 403 \(command receipts\)$/);
    } finally {
      fetch.mockRestore();
    }
  });

  it('separates nodes, runs and attempts even when the runtime reuses a tool ID', () => {
    const row = parseCommandReceipt(command)!;
    const other = { ...row, run_id: 'r2' };
    const localRow: CommandReceipt = { ...row, execution_node: { kind: 'local' } };
    const running: CommandReceipt = { ...row, attempt: 1, state: 'running' };
    expect(foldCommandReceipts([row, other, localRow, running, { ...running, state: 'queued' }, row]))
      .toEqual([row, other, localRow, running]);
    expect(parseCommandReceipt({ ...command, scope: 'task' })).toBeNull();
    expect(parseCommandReceipt({ ...command, output_summary: 'read_token ' + grant.read_token })?.output_summary)
      .toBe('read_token [redacted]');
    expect(classifyCommandReceipt({ ...row, termination_reason: 'transport_disconnect' })).toMatchObject({
      outcome: 'unknown', canRetry: false,
    });
    expect(parseCommandReceipt({ ...command, local_fallback: 'false' })).toBeNull();
    expect(parseRunCommandsResponse(response, 'different')).toBeNull();
    expect(parseRunCommandsResponse({ ...response, local_fallback: true })).toBeNull();
    for (const change of [{ run_id: 'different' }, { session_id: 'different' }, { attempt: 3 }]) {
      expect(parseRunCommandsResponse({ ...response, commands: [{ ...command, ...change }] })).toBeNull();
    }
  });

  it('keeps a failed SSH receipt and file result on the selected node and hides conflicting data', () => {
    const file = { ...end, data: { ...end.data, title: 'asset.usd', kind: 'fileChange' } };
    const receipt = { ...end, data: { ...end.data, command_receipt: command } };
    const evidence = workspaceEvidence(remote, [file, file, receipt, receipt, { ...event, data: { ...event.data, run_id: 'other' } }], response);
    expect(evidence.commands).toHaveLength(1);
    expect(evidence.commands[0]).toMatchObject({ command_id: 't1', attempt: 2, exit_code: 7, log_artifact: grant });
    expect(evidence.files).toEqual([{ id: 't1', attempt: 2, title: 'asset.usd', status: 'failed' }]);
    for (const change of [{ local_fallback: true }, { local_fallback: undefined }, { execution_node: 'local' }, { execution_node: 'ssh:other' }]) {
      expect(() => workspaceEvidence(remote, [], { ...response, commands: [{ ...command, ...change }] })).toThrow();
    }
    for (const change of [{ session_id: 'other' }, { attempts: 3 }, { task_status: 'running' }, { capability: { status: 'unsupported' } }]) {
      expect(() => workspaceEvidence(remote, [], { ...response, ...change })).toThrow();
    }
    expect(() => workspaceEvidence(remote, [file])).toThrow();
    const earlierFile = { ...file, data: { ...file.data, attempt: 1 } };
    expect(workspaceEvidence(remote, [earlierFile], response).files).toEqual([]);
    for (const change of [{ execution_node: 'local' }, { resolved_node_id: 'other' }, { resolved_instance_id: 'other' }]) {
      expect(() => workspaceEvidence(remote, [], { ...response, ...change })).toThrow();
      expect(() => workspaceEvidence(remote, [{ ...file, data: { ...file.data, ...change } }], response)).toThrow();
    }
    expect(() => workspaceEvidence(remote, [], { ...response, commands: [{ ...command, local_fallback: true }, command] })).toThrow();
    expect(() => workspaceEvidence(task, [{ ...event, session_id: 'another' }])).toThrow();
    expect(() => workspaceEvidence(task, [{ ...event, data: { ...event.data, execution_node: 'ssh:worker' } }])).toThrow();
    expect(() => workspaceEvidence(remote, [{ ...receipt, data: { ...receipt.data, attempt: 1 } }])).toThrow();
    expect(() => reviewRequest('s', remote, evidence.commands[0], 'retry')).toThrow();
  });

  it('withholds grants on crossed owners, arbitrary paths and unsupported output', () => {
    for (const change of [{ session_id: 'other' }, { run_id: 'other' }, { file: '../../output' }, { version: 0 }, { read_token: '' }]) {
      const commands = [{ ...command, log_artifact: { ...grant, ...change } }];
      const [row] = workspaceEvidence(remote, [], { ...response, commands }).commands;
      expect(row.log_artifact).toBeUndefined();
      expect(row.log_artifact_unavailable).toBe(true);
    }
    const capability = { ...response.capability, supports_output_artifact: false };
    expect(workspaceEvidence(remote, [], { ...response, capability }).commands[0].log_artifact).toBeUndefined();
  });

  it('uses native tool events without inventing exit codes, output, success or a retry for interrupted work', () => {
    const unrelated = { ...event, data: { ...event.data, tool_id: 'foreign', tool_transport: 'mcp', title: 'private' } };
    const evidence = workspaceEvidence(task, [unrelated, event, end, event, end]);
    expect(evidence.capability.status).toBe('partial');
    expect(evidence.commands).toHaveLength(1);
    const [row] = evidence.commands;
    expect(row).toMatchObject({ schema: 'prompt.tool', state: 'exited', explicit_failure: true, title: 'build', elapsed_ms: 1120 });
    expect(row.exit_code).toBeUndefined();
    expect(row.output_summary).toBeUndefined();
    const interrupted = workspaceEvidence(task, [event]).commands[0];
    expect(interrupted.state).toBe('unknown');
    expect(classifyCommandReceipt(interrupted)).toMatchObject({ label: 'Outcome unknown', canRetry: false });
    expect(workspaceEvidence(task, [{ ...event, data: { ...event.data, kind: 'fileChange' } }]).files[0].status).toBe('unknown');
    expect(workspaceEvidence({ ...task, status: 'running' }, [event]).commands[0].state).toBe('running');
    expect(workspaceEvidence(task, [unrelated]).capability.status).toBe('unsupported');
    const retry = reviewRequest('scope', task, { ...row, output_summary: 'secret', log_artifact: grant }, 'retry');
    expect(retry.prompt).toContain('"attempt":2');
    expect(retry.prompt).toContain('"run_id":"r1"');
    expect(retry.prompt).not.toMatch(/secret|private-read-grant/);
    expect(reviewRequest('scope', task, row, 'diagnose').prompt).toContain('只分析');
    expect(() => reviewRequest('scope', task, { ...row, attempt: 1 }, 'retry')).toThrow();
    expect(() => reviewRequest('scope', { ...task, uncertain: true }, row, 'retry')).toThrow();
    expect(() => reviewRequest('scope', task, { ...row, state: 'running' }, 'diagnose')).toThrow();
  });

  it('redacts credentials in bounded summaries, task labels, and expanded output without truncating ordinary logs', () => {
    const text = [
      'Authorization: Bearer fixture1', '{"api_key":"fixture2 here"}', 'token=fixture3&x=1',
      '--password "fixture4"', 'https://user:fixture5@host.invalid/x', '\x1b[31mread_token fixture6\x1b[0m',
      ['BEGIN', 'END'].map(edge => '-----' + edge + ' PRIVATE KEY-----').join('\nfixture7\n'), grant.read_token,
    ].join('\n');
    const result = parseCommandReceipt({ ...command, output_summary: text });
    expect(result?.output_summary).toContain('[redacted]');
    expect(result?.output_summary).not.toMatch(/fixture|private-read-grant|\x1b/);
    const page = { id: grant.id, file: grant.file, version: 1, start_line: 0, lines: ['x'.repeat(600), text, 'last line'], truncated: false };
    const shown = outputPage(page, grant, { line: 0, offset: 0 }).text;
    expect(shown).not.toMatch(/fixture|private-read-grant|\x1b/);
    expect(shown).toContain('last line');
    expect(workspaceEvidence(task, [{ ...event, data: { ...event.data, title: text } }]).commands[0].title)
      .not.toMatch(/fixture|\x1b/);
    for (const patch of [{ run_id: 'other' }, { session_id: 'other' }, { sha256: 'other' }]) {
      expect(() => outputPage({ ...page, ...patch }, grant, { line: 0, offset: 0 })).toThrow();
    }
  });

  it('accepts bounded output pages and rejects wrong artifacts or non-advancing cursors', () => {
    const cursor = { line: 0, offset: 0 };
    const page = { id: grant.id, file: grant.file, version: 1, start_line: 0, lines: ['part'], truncated: true, next_line: 0, next_char_offset: 4 };
    expect(outputPage(page, grant, cursor)).toEqual({ text: 'part', next: { line: 0, offset: 4 } });
    expect(outputPage({ ...page, lines: [grant.read_token] }, grant, cursor).text).toBe('[redacted]');
    for (const change of [
      { id: 'other' }, { file: 'other' }, { version: 2 }, { start_line: 2 }, { lines: [1] },
      { lines: Array(401).fill('') }, { lines: ['a'.repeat(8001)] }, { next_char_offset: 0 }, { next_line: 2 },
    ]) expect(() => outputPage({ ...page, ...change }, grant, cursor)).toThrow();
  });
});
