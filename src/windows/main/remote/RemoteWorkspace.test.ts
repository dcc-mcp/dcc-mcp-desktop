import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { clearTelemetryLogs, exportTelemetryJson } from '../../../lib/telemetryLogger';
import { parseWorkspaceNodes, workspaceRuns, workspaceTask } from '../../../lib/remoteWorkspace';
import { RECEIPT_SCHEMA } from '../../../lib/commandReceipts';
import ObservabilityView from '../ObservabilityView';
import RemoteWorkspace from './RemoteWorkspace';
import {
  bindCommandReview, confirmReviewTarget, loadOutput, loadWorkspace, loadWorkspaceFile,
  validWorkspaceFile, workspaceLink, type WorkspaceLink,
} from './workspaceClient';
import { reviewRequest, workspaceEvidence } from '../../../lib/workspaceReceipts';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const local = {
  tenant_id: 'dev', node_id: 'private-host', instance_id: 'lifetime-1', is_local: true,
  status: 'online', capabilities: ['execution_node:local'], runtimes: ['agent-1'],
};
const sandbox = {
  ...local, node_id: 'guest', instance_id: 'lifetime-2', is_local: false, capabilities: ['os:windows', 'execution_node:sandbox:win'],
};
const roster = { ok: true, tenant_id: 'dev', nodes: [local, sandbox] };
const [host] = parseWorkspaceNodes(roster);
const run = {
  id: 'private-task', agent_id: 'agent-1', session_id: 'private-session', source: 'web', kind: 'prompt',
  attempts: 2, status: 'failed', execution_dir: '/private/directory',
};
const dcc = {
  kind: 'dcc', app: 'editor', attrs: { gateway_session: 'editor-1', dcc_lock: 'editor-1', file: 'scene.dcc', pid: 101 },
};
const runs = { runs: [run, run] };
const [index] = workspaceRuns(runs, host);
const task = workspaceTask(run, host, index);
const grant = {
  run_id: run.id, session_id: run.session_id, id: 'artifact', file: 'tool-output.txt', read_token: 'private-grant',
  bytes: 23, chars: 23, sha256: 'digest', version: 1,
};
const receipt = {
  schema: RECEIPT_SCHEMA, scope: 'command', command_id: 'private-command', execution_node: 'local', runtime: run.agent_id,
  run_id: run.id, attempt: 2, state: 'exited', exit_code: 5, elapsed_ms: 1500, output_summary: 'private-summary',
  log_artifact: grant,
};
const response = {
  run_id: run.id, session_id: run.session_id, task_status: 'failed', attempts: 2, event_cursor: 3,
  capability: { status: 'supported', supports_output_artifact: true, supports_elapsed_ms: true, supports_exit_code: true },
  commands: [receipt, receipt, { ...receipt, command_id: 'previous', attempt: 1, log_artifact: null }],
};
const event = {
  session_id: run.session_id, seq: 1, event_type: 'prompt.tool.completed',
  data: { run_id: run.id, attempt: 2, kind: 'fileChange', tool_transport: 'native', tool_id: 'id', status: 'done', title: 'asset.dcc' },
};
const page = { id: grant.id, file: grant.file, version: grant.version, start_line: 0, truncated: false, lines: ['private-output'] };

function fixture() {
  const stub = {
    roster, run, runs, commands: response as unknown, events: [event], error: '', commandsError: '', outputError: false,
  };
  const read = vi.fn<WorkspaceLink['read']>(async (op) => {
    if (stub.error) throw new Error(stub.error);
    if (op.kind === 'runs') return stub.runs;
    if (op.kind === 'sessions') return { sessions: [{ id: run.session_id, agent_id: run.agent_id, project_dir: run.execution_dir }] };
    if (op.kind === 'dcc_instances') return { instances: [] };
    if (op.kind === 'messages') return {
      session_id: run.session_id, messages: [
        { id: 'msg_' + run.id + '_user', role: 'user', session_id: run.session_id, content: 'scoped input' },
        { id: 'reply', role: 'assistant', session_id: run.session_id, run_id: run.id, content: 'scoped reply' },
        { id: 'msg_' + run.id + '_assistant', role: 'assistant', session_id: run.session_id, run_id: 'other', content: 'wrong run' },
        { id: 'reply-2', role: 'assistant', session_id: 'other', run_id: run.id, content: 'wrong session' },
      ],
    };
    if (op.kind === 'events') return {
      session_id: run.session_id, events: op.after === -1 ? stub.events : [], next_after: stub.events.at(-1)?.seq ?? op.after,
    };
    if (op.op === 'nodes') return stub.roster;
    if (op.op === 'task') return stub.run;
    if (op.op === 'commands') {
      if (stub.commandsError) throw stub.commandsError;
      return stub.commands;
    }
    if (op.op === 'output') {
      if (stub.outputError) throw new Error('denied private-grant');
      return op.start_line === 0 ? { ...page, truncated: true, next_line: 1, next_char_offset: 0 }
        : { ...page, start_line: 1, lines: ['last page'] };
    }
    throw new Error('Unexpected operation');
  });
  const link: WorkspaceLink = { scope: 'scope', name: 'Gateway A', session: run.session_id, read };
  return { link, read, stub };
}

let renderer: ReactTestRenderer;
const content = () => JSON.stringify(renderer.toJSON());
const buttons = (label: string) => renderer.root.findAllByType('button').filter((button) => button.children.join('') === label);
async function click(label: string) {
  const button = buttons(label)[0];
  expect(button, label).toBeDefined();
  await act(async () => { button.props.onClick(); });
}
async function select(label: string, value: string) {
  await act(async () => { renderer.root.findByProps({ 'aria-label': label }).props.onChange({ target: { value } }); });
}
async function mount() {
  const data = fixture();
  const onReview = vi.fn();
  await act(async () => { renderer = create(createElement(RemoteWorkspace, { link: data.link, onReview })); });
  return { ...data, onReview };
}
afterEach(() => {
  if (renderer) act(() => renderer.unmount());
  clearTelemetryLogs();
  vi.resetAllMocks();
});

describe('opt-in task terminal', () => {
  it('loads exactly the roster on opt-in and unmounts the workspace on collapse', async () => {
    const { link, read } = fixture();
    await act(async () => { renderer = create(createElement(ObservabilityView, { events: [], workspace: link })); });
    expect(read).not.toHaveBeenCalled();
    const toggle = () => renderer.root.findAllByType('button')[0].props.onClick();
    await act(async () => { toggle(); await vi.dynamicImportSettled(); });
    expect(content()).toContain('remote-workspace');
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => { toggle(); });
    expect(content()).not.toContain('remote-workspace');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('makes no request in a closed observability view or when disconnected', async () => {
    const { link, read } = fixture();
    await act(async () => { renderer = create(createElement(ObservabilityView, { events: [], workspace: link })); });
    expect(read).not.toHaveBeenCalled();
    expect(content()).not.toContain('remote-workspace');
    await act(async () => renderer.update(createElement(ObservabilityView, { events: [] })));
    await act(async () => { renderer.root.findByType('button').props.onClick(); });
    expect(content()).toContain('尚未连接');
    expect(vi.mocked(invoke)).not.toHaveBeenCalled();
  });

  it('opens only a scoped range, preserves the failed attempt in each explicit draft and exports counts only', async () => {
    const { read, onReview } = await mount();
    expect(read.mock.calls.map(([op]) => op)).toEqual([{ kind: 'workspace', op: 'nodes' }]);
    await select('执行节点', '0');
    await select('会话与任务', run.id);
    expect(content()).toContain('asset.dcc');
    expect(content()).toContain('private-summary');
    expect(content()).toContain('1.5 s');
    expect(content()).not.toContain(grant.read_token);
    expect(content()).not.toContain('private-output');
    expect(buttons('Retry')).toHaveLength(1);
    expect(onReview).not.toHaveBeenCalled();
    expect(content()).not.toContain('scoped reply');
    await click('本轮对话摘要');
    expect(content()).toContain('scoped input');
    expect(content()).toContain('scoped reply');
    expect(content()).not.toMatch(/wrong run|wrong session/);
    await click('收起对话摘要');
    await click('Expand log');
    expect(content()).toContain('private-output');
    expect(read).toHaveBeenLastCalledWith({
      kind: 'workspace', op: 'output', session_id: run.session_id, artifact_id: grant.id,
      read_token: grant.read_token, start_line: 0, char_offset: 0,
    });
    await click('下一页');
    expect(content()).toContain('last page');
    await click('回到开头');
    await click('Hide log');
    expect(onReview).not.toHaveBeenCalled();
    await click('Ask Agent to Diagnose');
    await click('Retry');
    await click('查看原会话');
    const requests = onReview.mock.calls.map(([request]) => request);
    expect(requests).toHaveLength(3);
    expect(requests[0].prompt).toContain('只分析');
    expect(requests[1].prompt).toContain('重试');
    expect(requests[2].prompt).toBeUndefined();
    for (const request of requests.slice(0, 2)) {
      expect(request.task).toEqual(task);
      expect(request.prompt).toContain('"attempt":2');
      expect(request.prompt).toContain(receipt.command_id);
      expect(request.prompt).not.toMatch(/private-(grant|summary|output)/);
    }
    expect(vi.mocked(invoke)).not.toHaveBeenCalled();
    expect(exportTelemetryJson()).toContain('workspace.receipts');
    expect(exportTelemetryJson()).not.toMatch(/private-|asset.dcc|directory/);
  });

  it('discards a late response on host change and never treats an online sandbox as a ready guest', async () => {
    const { read, onReview } = await mount();
    await select('执行节点', '0');
    let finish!: (value: unknown) => void;
    read.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await select('会话与任务', run.id);
    await select('执行节点', '1');
    const count = read.mock.calls.length;
    await act(async () => finish(roster));
    expect(read.mock.calls).toHaveLength(count);
    expect(content()).toContain('来宾就绪　未确认');
    expect(content()).toContain('Windows 沙箱');
    expect(content()).toContain('准备　未报告');
    expect(content()).toContain('清理　未确认');
    expect(content()).not.toMatch(/private-(task|command|session|summary)/);
    expect(onReview).not.toHaveBeenCalled();
  });

  it('shows only a verified SSH run, its files and transcript, and refuses any local replay', async () => {
    const { link, read } = fixture();
    const onReview = vi.fn();
    const ssh = { ...sandbox, node_id: 'builder', capabilities: ['execution_node:ssh:linux'] };
    const bound = { ...run, source: 'mesh', worker_id: 'scheduler-lease', execution_dir: '/remote/render',
      context: { app: 'mesh', attrs: { origin_node_id: 'builder', target_node: 'builder' } } };
    const fallback = read.getMockImplementation()!;
    let reverted = false;
    read.mockImplementation(async (op) => {
      if (op.kind === 'runs') return { runs: [{ ...run, id: 'local-only' }, bound] };
      if (op.kind !== 'workspace') return fallback(op);
      switch (op.op) {
        case 'nodes': return { ...roster, nodes: [local, ssh] };
        case 'task': return bound;
        case 'commands': return { ...response, commands: [{ ...receipt,
          execution_node: reverted ? 'local' : 'ssh:linux', local_fallback: reverted }] };
        default: return fallback(op);
      }
    });
    await act(async () => { renderer = create(createElement(RemoteWorkspace, { link, onReview })); });
    await select('执行节点', '1');
    expect(content()).not.toContain('local-only');
    await select('会话与任务', run.id);
    expect(content()).toContain('/remote/render');
    expect(content()).toContain('asset.dcc');
    expect(content()).toContain('Exit 5');
    expect(content()).not.toContain('/private/directory');
    expect(buttons('Retry')).toHaveLength(0);
    expect(buttons('Ask Agent to Diagnose')).toHaveLength(0);
    await click('本轮对话摘要');
    expect(content()).toContain('scoped input');
    reverted = true;
    await click('刷新');
    expect(content()).toContain('无法核实节点或任务');
    expect(content()).not.toMatch(/private-summary|asset.dcc|scoped input/);
    await click('返回任务列表');
    expect(content()).toContain('会话与任务');
    expect(content()).not.toContain('private-summary');
    expect(onReview).not.toHaveBeenCalled();
  });

  it('restores the same task after reconnect but requires reselection after replacement', async () => {
    const { stub, read } = await mount();
    stub.commandsError = 'CueMesh workspace returned HTTP 404 Not Found';
    stub.events = [{ ...event, data: { ...event.data, kind: 'commandExecution', title: 'Build', status: 'failed' } }];
    await select('执行节点', '0');
    await select('会话与任务', run.id);
    expect(content()).toContain('Build');
    expect(content()).toContain('partial');
    stub.error = 'network private-token';
    await click('刷新');
    expect(content()).toContain('无法核实');
    expect(content()).not.toMatch(/Build|private-token/);
    stub.error = '';
    await click('刷新');
    expect(renderer.root.findAllByProps({ 'data-testid': 'command-receipt-block' })).toHaveLength(1);
    expect(content()).toContain('Build');
    stub.roster = { ...roster, nodes: [{ ...local, instance_id: 'other-lifetime' }] };
    await click('刷新');
    expect(read).toHaveBeenLastCalledWith({ kind: 'workspace', op: 'nodes' });
    expect(content()).toContain('节点已断开或重启');
    expect(content()).not.toContain('Build');
    await select('执行节点', '0');
    expect(content()).not.toContain('Build');
  });

  it('reports offline nodes and denied grants without exposing raw errors', async () => {
    const { stub } = await mount();
    stub.outputError = true;
    await select('执行节点', '0');
    await select('会话与任务', run.id);
    await click('Expand log');
    expect(content()).toContain('无法读取此输出');
    expect(content()).not.toContain('private-grant');
    stub.roster = { ...roster, nodes: [{ ...local, status: 'offline' }] };
    await click('刷新');
    expect(content()).toContain('不会改用本机');
    expect(content()).not.toContain('private-summary');
    stub.runs = { runs: [] };
    stub.roster = roster;
    await click('刷新');
    expect(content()).toContain('原任务暂不可用');
  });

  it('leaves a missing mesh roster explicit without asking for local runs', async () => {
    const { link, read } = fixture();
    read.mockRejectedValueOnce('CueMesh workspace returned HTTP 501 Not Implemented');
    await act(async () => { renderer = create(createElement(RemoteWorkspace, { link })); });
    expect(content()).toContain('未提供工作区接口');
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('task-owned execution workers', () => {
  const protocol = 'cuemesh.node.v1';
  const id = 'node_0123456789abcdef0123456789abcdef';
  const session_id = 'session_' + id;
  const worker = { node_id: 'sandbox:win', instance_id: 'win-01', runtime_version: '0.17.0', repository: 'C:\\Repo' };
  const descriptor = { ...sandbox, ...worker, status: 'degraded', os: 'windows', runtimes: [protocol],
    capabilities: ['execution_node:sandbox:win', 'execution_instance:win-01', 'runtime_version:0.17.0', protocol, 'desktop:headless'] };
  const workspace = { cwd: 'C:\\Tasks\\checkout', base_commit: 'acbacb' };
  const guest = '00000000-0000-4000-8000-000000000007';
  const base = { id, session_id, agent_id: 'node_execution', attempts: 1, source: 'mesh', kind: 'node_execution',
    worker_id: worker.node_id, status: 'waiting', context: { node_binding: worker, sandbox_guest_id: guest, workspace } };
  const ready = {
    run_id: id, attempt: 1, execution_node: worker.node_id, instance_id: worker.instance_id, runtime_version: worker.runtime_version,
    local_fallback: false, workspace, desktop_capability: 'headless', pending: null,
  };
  const record = (type: string, data: Record<string, unknown>) => ({ session_id, event_type: 'task.node.' + type, data });
  const workerRoster = { ...roster, nodes: [local, descriptor] };
  const [, node] = parseWorkspaceNodes(workerRoster);
  const [current] = workspaceRuns({ runs: [base] }, node);
  const bound = workspaceTask(base, node, current);

  function controller() {
    const data = {
      events: [] as ReturnType<typeof record>[], status: 'waiting', text: 'build report\napi_key=hidden-value',
      changed: false, error: false,
    };
    const read = vi.fn<WorkspaceLink['read']>(async (op) => {
      const row = { ...base, status: data.status };
      if (op.kind === 'runs') return { runs: [run, row, row] };
      if (op.kind === 'events') {
        const events = data.events.map((item, seq) => ({ ...item, seq })).filter(item => item.seq > op.after);
        return { session_id, events, next_after: events.at(-1)?.seq ?? op.after };
      }
      if (op.kind !== 'workspace') throw new Error('Unexpected operation');
      if (op.op === 'nodes') return workerRoster;
      if (op.op === 'task') return data.changed ? { ...row, context: { ...row.context, sandbox_guest_id: 'other' } } : row;
      if (op.op === 'commands') return { run_id: id, session_id, attempts: 1, task_status: data.status, event_cursor: -1,
        commands: [], capability: { ...response.capability, supports_output_artifact: false, source: 'execution-node', runtime: protocol } };
      if (op.op === 'node_file') {
        if (data.error) throw new Error('read_token=hidden-value');
        return { text: data.text };
      }
      throw new Error('Unexpected workspace read');
    });
    const link: WorkspaceLink = { scope: 's', name: 'Mesh', session: 'unrelated', read };
    return { data, link, read };
  }

  it('separates guest allocation, readiness, file access, loss of contact, reclamation and confirmed teardown', async () => {
    const { data, link, read } = controller();
    const onReview = vi.fn();
    await act(async () => { renderer = create(createElement(RemoteWorkspace, { link, onReview })); });
    await select('执行节点', '1');
    expect(content()).toContain('已登记，未探测');
    expect(content()).not.toContain('private-task');
    await select('会话与任务', id);
    expect(content()).toContain('已分配来宾，等待工作目录');
    expect(content()).toContain('来宾就绪　未确认');
    expect(buttons('从此节点读取')).toHaveLength(0);
    data.events.push(record('ready', ready));
    await click('刷新');
    expect(content()).toContain('最近一次任务回执已确认');
    expect(content()).toContain('仅命令行');
    expect(buttons('本轮对话摘要')).toHaveLength(0);
    expect(buttons('查看原会话')).toHaveLength(0);
    expect(buttons('从此节点读取')[0].props.disabled).toBe(true);
    await select('文件相对路径', '../result.txt');
    expect(buttons('从此节点读取')[0].props.disabled).toBe(true);
    await select('文件相对路径', 'reports/result.txt');
    expect(read.mock.calls.some(([op]) => op.kind === 'workspace' && op.op === 'node_file')).toBe(false);
    await click('从此节点读取');
    expect(read).toHaveBeenLastCalledWith({
      kind: 'workspace', op: 'node_file', node_id: worker.node_id, instance_id: worker.instance_id,
      runtime_version: worker.runtime_version, run_id: id, attempt: 1, cwd: workspace.cwd,
      base_commit: workspace.base_commit, path: 'reports/result.txt',
    });
    expect(content()).toContain('build report');
    expect(content()).not.toContain('hidden-value');
    expect(exportTelemetryJson()).not.toMatch(/result.txt|checkout|build report|hidden-value|win-01/);
    data.error = true;
    await click('从此节点读取');
    expect(content()).toContain('读取失败');
    expect(content()).not.toMatch(/hidden-value|build report/);
    data.events.push(record('unavailable', { run_id: id, attempt: 1, execution_node: worker.node_id, local_fallback: false }));
    await click('刷新');
    expect(content()).toContain('连接不可用');
    expect(buttons('从此节点读取')).toHaveLength(0);
    data.status = 'completed';
    data.events.push(record('completed', { ...ready, reclamation: { deferred: 'dirty' } }));
    await click('刷新');
    expect(content()).toContain('清理　已推迟');
    data.events.push(record('completed', { ...ready, reclamation: 'removed' }));
    await click('刷新');
    expect(content()).toContain('来宾关闭待确认');
    data.events.push(record('stopped', { run_id: id, attempt: 1, execution_node: worker.node_id, guest_id: guest }));
    await click('刷新');
    expect(content()).toContain('来宾已停止');
    expect(content()).not.toContain('关闭待确认');
    expect(onReview).not.toHaveBeenCalled();
    expect(read.mock.calls.filter(([op]) => op.kind === 'workspace' && op.op === 'node_file')).toHaveLength(2);
    expect(read.mock.calls.every(([op]) => ['runs', 'workspace', 'events'].includes(op.kind))).toBe(true);
  });

  it('rejects stale guests, unchecked directories, non-advancing authority and oversized file bodies', async () => {
    const { data, link, read } = controller();
    const ok = record('ready', ready);
    const evidence = workspaceEvidence(bound, [ok]);
    const readFile = (path: string, signal = new AbortController().signal) =>
      loadWorkspaceFile(link, bound, evidence, path, signal);
    for (const path of ['', '/abs', 'a/b/..', 'a//b', 'C:\\test', 'file:stream', '.git/HEAD', 'a/.GiT/HEAD', 'a.', 'a\nb']) {
      expect(validWorkspaceFile(path)).toBe(false);
      await expect(readFile(path)).rejects.toThrow();
    }
    const cancel = new AbortController();
    cancel.abort();
    await expect(readFile('file', cancel.signal)).rejects.toThrow();
    await expect(loadWorkspaceFile(link, bound, workspaceEvidence(bound, []), 'file', new AbortController().signal)).rejects.toThrow();
    await expect(confirmReviewTarget(link, bound)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
    data.changed = true;
    await expect(readFile('file')).rejects.toThrow();
    expect(read).toHaveBeenLastCalledWith({ kind: 'workspace', op: 'task', run_id: id });
    data.changed = false;
    data.text = 'é'.repeat(16385);
    await expect(readFile('file')).rejects.toThrow();
    const done = record('completed', { ...ready, reclamation: 'removed' });
    const stopped = record('stopped', { ...ready, guest_id: 'other' });
    expect(() => workspaceEvidence({ ...bound, status: 'completed' }, [ok, done, stopped])).toThrow();
  });
});

describe('workspace transport guards', () => {
  it('revalidates the draft on send and binds only the original receipt identity without output or grants', async () => {
    const { link, read } = fixture();
    const command = workspaceEvidence(task, [], response).commands[0];
    const review = reviewRequest(link.scope, task, command, 'retry');
    const context = { kind: 'runtime', app: 'desktop', attrs: { keep: true } };
    await bindCommandReview(review, link, task.session, task.agent, context);
    expect(context.attrs).toMatchObject({
      keep: true, command_review: { action: 'retry', run_id: run.id, attempt: 2, command_id: receipt.command_id },
    });
    expect(JSON.stringify(context)).not.toMatch(/private-(grant|summary|output)/);
    await expect(bindCommandReview(review, { ...link, scope: 'other' }, task.session, task.agent, context)).rejects.toThrow();
    await expect(bindCommandReview(review, link, 'wrong', task.agent, context)).rejects.toThrow();
    await expect(bindCommandReview(review, link, task.session, task.agent, dcc)).rejects.toThrow();
    const bound = workspaceTask({ ...run, context: dcc }, host, index);
    const request = reviewRequest(link.scope, bound, command, 'diagnose');
    await expect(bindCommandReview(request, link, task.session, task.agent, context)).rejects.toThrow();
    await expect(bindCommandReview(request, link, task.session, task.agent, {
      ...dcc, attrs: { ...dcc.attrs, pid: 999 },
    })).rejects.toThrow();
    read.mockResolvedValueOnce(roster).mockResolvedValueOnce({ ...run, context: dcc })
      .mockResolvedValueOnce({ instances: [{ id: 'editor-1', app: 'editor', host_pid: 101 }] });
    const verified = { ...dcc, attrs: { ...dcc.attrs } };
    await bindCommandReview(request, link, task.session, task.agent, verified);
    expect(verified.attrs).toMatchObject({ command_review: { dcc_instance_id: 'editor-1' } });
    read.mockResolvedValueOnce(roster).mockResolvedValueOnce({ ...run, needs_reconciliation: true });
    await expect(bindCommandReview(review, link, task.session, task.agent, context)).rejects.toThrow();
  });
  it('refuses a stale retry if the original command disappears or its terminal result changes', async () => {
    const { link, stub, read } = fixture();
    const command = workspaceEvidence(task, [], response).commands[0];
    const request = reviewRequest(link.scope, task, command, 'retry');
    const context = { kind: 'runtime', app: 'desktop', attrs: { keep: true } };
    for (const change of [{ agent_id: 'other' }, { status: 'closed' }, { worktree_path: '/another' }]) {
      read.mockResolvedValueOnce(roster).mockResolvedValueOnce(run).mockResolvedValueOnce({
        sessions: [{ id: task.session, agent_id: task.agent, ...change }],
      });
      await expect(bindCommandReview(request, link, task.session, task.agent, context)).rejects.toThrow('未发送');
    }
    for (const commands of [[], [{ ...receipt, exit_code: 6 }], [{ ...receipt, exit_code: 0 }],
      [{ ...receipt, attempt: 1 }], [{ ...receipt, local_fallback: true }]]) {
      stub.commands = { ...response, commands };
      await expect(bindCommandReview(request, link, task.session, task.agent, context)).rejects.toThrow();
    }
    expect(context.attrs).toEqual({ keep: true });
    stub.commandsError = 'CueMesh workspace returned HTTP 404 Not Found';
    stub.events = [{ ...event, data: { ...event.data, tool_id: receipt.command_id, kind: 'commandExecution', status: 'failed' } }];
    const native = workspaceEvidence(task, stub.events).commands[0];
    const legacy = reviewRequest(link.scope, task, native, 'retry');
    await bindCommandReview(legacy, link, task.session, task.agent, context);
    expect(context.attrs).toMatchObject({ command_review: { action: 'retry', attempt: 2, command_id: receipt.command_id } });
  });

  it('rejects denied requests, malformed cursors, crossed grants and a changed connection', async () => {
    const { link, read, stub } = fixture();
    const load = () => loadWorkspace(link, new AbortController().signal, host, index);
    stub.commandsError = 'CueMesh workspace returned HTTP 403 Forbidden';
    await expect(load()).rejects.toMatch(/403/);
    expect(read.mock.calls.some(([op]) => op.kind === 'events')).toBe(false);
    stub.commandsError = '';
    stub.events = [{ ...event, seq: -1 }];
    await expect(load()).rejects.toThrow(/cursor/);
    await expect(loadOutput(link, task, { ...grant, session_id: 'different' }, { line: 0, offset: 0 })).rejects.toThrow();
    read.mockResolvedValueOnce({ ...roster, nodes: [{ ...local, instance_id: 'restarted' }] });
    await expect(loadOutput(link, task, grant, { line: 0, offset: 0 })).rejects.toThrow();
    expect(read).toHaveBeenLastCalledWith({ kind: 'workspace', op: 'nodes' });
    const current = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const request = vi.fn().mockResolvedValue(roster);
    const stale = workspaceLink(request, 'scope', 'Gateway A', 's1', current);
    await expect(stale.read({ kind: 'workspace', op: 'nodes' })).rejects.toThrow('Connection changed');
    await expect(stale.read({ kind: 'workspace', op: 'nodes' })).rejects.toThrow('Connection changed');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({ kind: 'workspace', op: 'nodes' });
    const fresh = workspaceLink(request, 'new', 'Gateway B', 's2', () => true);
    await expect(fresh.read({ kind: 'workspace', op: 'nodes' })).resolves.toBe(roster);
  });

  it('rechecks the exact service lifetime, directory and original DCC process before composing', async () => {
    const target = workspaceTask({ ...run, context: dcc }, host, index);
    const { link, read } = fixture();
    const respond = (...values: unknown[]) => {
      for (const data of values) read.mockResolvedValueOnce(data);
    };
    const instance = { id: 'editor-1', app: 'editor', host_pid: 101 };
    respond(roster, { ...run, context: dcc }, { instances: [instance] });
    await expect(confirmReviewTarget(link, target)).resolves.toBeUndefined();
    respond(roster, { ...run, context: dcc }, { instances: [{ ...instance, host_pid: 102 }] });
    await expect(confirmReviewTarget(link, target)).rejects.toThrow('DCC');
    respond(roster, { ...run, execution_dir: 'other' });
    await expect(confirmReviewTarget(link, task)).rejects.toThrow('目录');
    respond({ ...roster, nodes: [] });
    await expect(confirmReviewTarget(link, task)).rejects.toThrow('节点');
  });
});
