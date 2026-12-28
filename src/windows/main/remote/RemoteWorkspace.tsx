import { useEffect, useRef, useState } from 'react';
import { CommandReceiptList } from '../../../components/CommandReceiptBlock';
import type { CommandReceipt, ToolOutputRef } from '../../../lib/commandReceipts';
import { canInspectNode, finishedTask, sameNode, type WorkspaceNode, type WorkspaceRun, type WorkspaceTask } from '../../../lib/remoteWorkspace';
import { logTelemetry } from '../../../lib/telemetryLogger';
import { reviewRequest, type NodeProgress, type OutputCursor, type ReviewRequest, type WorkspaceEvidence } from '../../../lib/workspaceReceipts';
import {
  loadOutput, loadWorkspace, loadWorkspaceFile, taskMessages, unsupportedWorkspaceRead, validWorkspaceFile,
  type WorkspaceLink, type WorkspaceSnapshot,
} from './workspaceClient';

const button = 'min-h-11 shrink-0 whitespace-nowrap rounded-lg border border-[var(--dcc-divider)] px-3 hover:bg-[var(--dcc-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60';
const picker = 'block min-h-11 w-full min-w-0 truncate rounded-lg border border-[var(--dcc-divider)] bg-[var(--dcc-inset)] px-2 text-[var(--dcc-text)] focus-visible:outline-2 focus-visible:outline-offset-2';
const targets = { local: '服务本机', remote: 'SSH', sandbox: 'Windows 沙箱', unknown: '未声明执行目标' };
const statuses = { online: '在线', degraded: '连接受限', offline: '离线', unknown: '连接未知' };

function targetLabel(node: WorkspaceNode) {
  if (node.target.kind === 'sandbox' && node.os !== 'windows' && !node.capabilities.includes('os:windows')) return '沙箱';
  return !node.isLocal && node.target.kind === 'local' ? '远程节点，仅支持本机执行' : targets[node.target.kind];
}

function connectionLabel(node: WorkspaceNode) {
  return node.worker && node.status === 'degraded' ? '已登记，未探测' : statuses[node.status];
}

function NodeInfo({ node, task, progress }: { node: WorkspaceNode; task?: WorkspaceTask; progress?: NodeProgress }) {
  const execution = task?.execution;
  return <div className="space-y-2 text-[var(--dcc-secondary)]">
    <p className="text-[var(--dcc-text)]">{node.id} · {targetLabel(node)} {node.worker ? '' : node.target.id} · {connectionLabel(node)}</p>
    <p>运行时　{execution ? 'CueMesh ' + execution.version : task?.agent || node.runtimes.join(' · ') || '未报告'}</p>
    {node.worker && <p>执行实例　{node.worker.instance} · {node.worker.version} · 仅命令行</p>}
    <p>能力　{node.capabilities.join(' · ') || '未声明'}</p>
    <p>工作目录　{task?.directory || (task ? '未报告' : '由任务提供')}</p>
    <p>MCP 实例　{task?.dcc ? [task.dcc.app, task.dcc.instance, task.dcc.pid && 'PID ' + task.dcc.pid].filter(Boolean).join(' · ')
      : execution?.dccInstance || (execution?.mcp ? '已绑定节点服务，未指定 DCC 实例' : '未绑定')}</p>
    {!canInspectNode(node) && <p role="status">请检查节点连接、实例标识和执行能力后刷新。不会改用本机。</p>}
    {(node.target.kind === 'sandbox' || progress) && <ExecutionProgress node={node} task={task} progress={progress} />}
  </div>;
}

function ExecutionProgress({ node, task, progress }: { node: WorkspaceNode; task?: WorkspaceTask; progress?: NodeProgress }) {
  const sandbox = node.target.kind === 'sandbox';
  const readiness = {
    preparing: '未确认，请等待执行实例报告。',
    ready: '最近一次任务回执已确认。刷新可检查后续状态。',
    unavailable: '连接不可用，请检查节点和实例后刷新原任务。',
    unconfirmed: '操作结果待核实，请在原节点检查，勿重复执行。',
    completed: '任务已结束。',
    stopped: '来宾已停止。',
  };
  let preparation = '未报告，请检查节点配置。';
  if (progress?.verified) preparation = '已核实工作目录';
  else if (task?.execution?.guest) preparation = '已分配来宾，等待工作目录';
  let cleanup = '未确认，请在宿主检查资源是否释放。';
  if (progress?.cleanup === 'removed') {
    cleanup = sandbox && progress.state !== 'stopped' ? '工作目录已回收，来宾关闭待确认。' : '工作目录已回收。';
  } else if (progress?.cleanup === 'deferred') {
    cleanup = '已推迟，请核对工作目录中的改动和交付记录。';
  }
  const state = progress ? readiness[progress.state] : '未确认，请等待来宾服务报告。';
  return <div className="space-y-1 rounded-lg bg-[var(--dcc-inset)] p-2">
    <p>{'准备　' + preparation}</p>
    <p>{(sandbox ? '来宾就绪　' : '执行就绪　') + state}</p>
    <p>任务结果　{task?.status || '暂无已核实结果'}</p>
    <p>{'清理　' + cleanup}</p>
  </div>;
}

function TaskFile({ link, task, evidence }: { link: WorkspaceLink; task: WorkspaceTask; evidence: WorkspaceEvidence }) {
  const [path, setPath] = useState('');
  const [result, setResult] = useState<{ text?: string; failed?: boolean }>();
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  const loading = !!result && result.text === undefined && !result.failed;
  async function readFile() {
    if (loading || !validWorkspaceFile(path)) return;
    const controller = new AbortController();
    pending.current = controller;
    setResult({});
    try {
      const text = await loadWorkspaceFile(link, task, evidence, path, controller.signal);
      if (!controller.signal.aborted) setResult({ text });
    } catch {
      if (!controller.signal.aborted) setResult({ failed: true });
    }
  }
  return <div className="min-w-0 space-y-2">
    <label className="block min-w-0">任务目录内的文本文件（最多 32 KiB）
      <input aria-label="文件相对路径" className={picker} value={path} disabled={loading} autoComplete="off"
        placeholder="reports/result.txt" onChange={(event) => { setPath(event.target.value); setResult(undefined); }} />
    </label>
    {path && !validWorkspaceFile(path) && <p role="alert">请输入相对路径，用 / 分隔目录，不能访问上级目录或 Git 配置。</p>}
    <button type="button" className={button} disabled={loading || !validWorkspaceFile(path)} onClick={readFile}>
      {loading ? '正在读取…' : '从此节点读取'}
    </button>
    {result?.failed && <p role="alert">读取失败，请检查路径和授权，刷新后核实节点及任务状态。</p>}
    {result?.text !== undefined && <pre className="max-h-60 overflow-auto whitespace-pre-wrap font-mono text-xs">
      {result.text || '文件为空。'}
    </pre>}
  </div>;
}

// Effect cleanup invalidates every pending read, including failed requests from a previous host.
function observeRead<T>(
  read: (signal: AbortSignal) => Promise<T>, accept: (result: T) => void, fail: (error: unknown) => void,
) {
  const controller = new AbortController();
  const { signal } = controller;
  async function load() {
    try {
      const result = await read(signal);
      if (!signal.aborted) accept(result);
    } catch (error) {
      if (!signal.aborted) fail(error);
    }
  }
  void load();
  return () => controller.abort();
}

function TaskConversation({ link, task }: { link: WorkspaceLink; task: WorkspaceTask }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Awaited<ReturnType<typeof taskMessages>> | null>();
  useEffect(() => {
    if (!open) return;
    setMessages(undefined);
    return observeRead((signal) => taskMessages(link, task, signal), setMessages, () => setMessages(null));
  }, [link, task, open]);
  return <div className="space-y-2">
    <button type="button" className={button} aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? '收起对话摘要' : '本轮对话摘要'}
    </button>
    {open && (messages === null ? <p role="alert">无法核实会话，请刷新任务。</p> :
      !messages ? <p role="status">正在读取对话…</p> :
      !messages.length ? <p>未找到与本轮任务关联的消息。</p> :
      messages.map((message, i) => <p key={i} className="whitespace-pre-wrap">
        <strong>{message.role === 'user' ? '你' : '助手'}</strong>　{message.text}
      </p>))}
  </div>;
}

function AuthorizedOutput({ link, task, grant }: { link: WorkspaceLink; task: WorkspaceTask; grant: ToolOutputRef }) {
  const [cursor, setCursor] = useState<OutputCursor>({ line: 0, offset: 0 });
  const [page, setPage] = useState<Awaited<ReturnType<typeof loadOutput>>>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setPage(undefined);
    setFailed(false);
    return observeRead((signal) => loadOutput(link, task, grant, cursor, signal), setPage, () => setFailed(true));
  }, [link, task, grant, cursor]);
  if (failed) return <p role="alert">无法读取此输出。请检查授权或刷新任务。</p>;
  if (!page) return <p role="status">读取授权输出中…</p>;
  return <div className="mt-2 space-y-2">
    <pre className="max-h-60 overflow-auto whitespace-pre-wrap font-mono text-xs">{page.text}</pre>
    <div className="flex flex-wrap gap-2">
      {(cursor.line > 0 || cursor.offset > 0) &&
        <button type="button" className={button} onClick={() => setCursor({ line: 0, offset: 0 })}>回到开头</button>}
      {page.next && <button type="button" className={button} onClick={() => setCursor(page.next)}>下一页</button>}
    </div>
  </div>;
}

interface Props {
  link: WorkspaceLink;
  onReview?: (request: ReviewRequest) => void;
}

export default function RemoteWorkspace({ link, onReview }: Props) {
  const [selection, setSelection] = useState<WorkspaceNode>();
  const [selectedRun, setRun] = useState<WorkspaceRun>();
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot>();
  const [phase, setPhase] = useState<'loading' | 'loaded' | 'unavailable' | 'unsupported'>('loading');
  useEffect(() => {
    setPhase('loading');
    return observeRead((signal) => loadWorkspace(link, signal, selection, selectedRun), (result) => {
      setSnapshot(result);
      setPhase('loaded');
    }, (error) => {
      setSnapshot((previous) => previous && { nodes: previous.nodes, runs: [] });
      setPhase(unsupportedWorkspaceRead(error) ? 'unsupported' : 'unavailable');
      logTelemetry({ category: 'ui', action: 'workspace.unavailable', level: 'warn', ok: false });
    });
  }, [link, selection, selectedRun, revision]);

  const nodes = snapshot?.nodes ?? [];
  const node = nodes.find((item) => selection && sameNode(selection, item));
  const ready = phase === 'loaded' && !!node && node === snapshot?.node;
  const runs = ready ? snapshot.runs : [];
  const task = ready && snapshot.task?.id === selectedRun?.id ? snapshot.task : undefined;
  const evidence = task && snapshot.evidence;
  const canReview = !!onReview && task?.node.isLocal && !task.execution && !task.uncertain && finishedTask(task) &&
    (!task.dcc || !!task.dcc.pid) && (link.canReview?.(task) ?? true);

  function review(receipt: CommandReceipt, action: 'diagnose' | 'retry') {
    if (!canReview) return;
    const request = reviewRequest(link.scope, task, receipt, action);
    logTelemetry({ category: 'ui', action: 'workspace.' + action, ok: true });
    onReview(request);
  }

  return <div className="min-w-0 space-y-3 leading-5 [overflow-wrap:anywhere]" data-testid="remote-workspace">
    <div className="flex min-w-0 items-center justify-between gap-2">
      <span className="min-w-0 truncate">CueMesh · {link.name}</span>
      <button type="button" className={button} disabled={phase === 'loading'} onClick={() => setRevision((v) => v + 1)}>刷新</button>
    </div>
    <label className="block min-w-0">执行节点
      <select className={picker} aria-label="执行节点" value={node ? nodes.indexOf(node) : ''}
        onChange={(event) => {
          const value = event.target.value;
          setRun(undefined);
          setSelection(value === '' ? undefined : nodes[Number(value)]);
        }}>
        <option value="">{selection && !node ? selection.name + ' · 连接已变化' : '选择节点'}</option>
        {nodes.map((item, i) => <option key={item.id} value={i}>
          {item.name} · {targetLabel(item)} · {phase === 'loaded' ? connectionLabel(item) : statuses.unknown}
        </option>)}
        {!nodes.some((item) => item.target.kind === 'remote') && <option disabled>SSH · 未注册</option>}
        {!nodes.some((item) => item.target.kind === 'sandbox') && <option disabled>Windows 沙箱 · 未注册</option>}
      </select>
    </label>
    {phase === 'loading' && <p role="status">正在核对节点和任务…</p>}
    {phase === 'unsupported' && <p role="alert">当前服务未提供工作区接口，请检查 CueMesh 版本。</p>}
    {phase === 'unavailable' && <p role="alert">无法核实节点或任务。请检查连接和权限后刷新，未切换节点。</p>}
    {(phase === 'unavailable' || phase === 'unsupported') && selectedRun &&
      <button type="button" className={button} onClick={() => setRun(undefined)}>返回任务列表</button>}
    {phase === 'loaded' && selection && !node && <p role="alert">节点已断开或重启，请刷新或重新选择节点。</p>}
    {ready && <NodeInfo node={node} task={task} progress={evidence?.progress} />}
    {ready && canInspectNode(node) && <>
      <label className="block min-w-0">会话与任务
        <select aria-label="会话与任务" className={picker} value={task?.id ?? ''}
          onChange={(event) => setRun(runs.find((item) => item.id === event.target.value))}>
          <option value="">选择任务</option>
          {runs.map((run) => <option key={run.id} value={run.id}>
            {run.session === link.session ? '当前会话 · ' : ''}{run.session} · {run.id} · {run.status}
          </option>)}
        </select>
      </label>
      {selectedRun && !task && <p role="status">原任务暂不可用。刷新会重新查找同一任务。</p>}
      {!runs.length && <p role="status">{node.isLocal ? '此节点暂无会话任务。' : '未找到与此节点绑定的任务。当前服务无法确认远程工作区，未读取本机结果。'}</p>}
    </>}
    {task && evidence && <>
      <p className="font-mono">{task.session} · {task.id} · {task.status} · 尝试 {task.attempts}</p>
      {!task.execution && <TaskConversation key={'conversation:' + task.id} link={link} task={task} />}
      {canReview ? <>
        <button type="button" className={button} onClick={() => onReview({ kind: 'commandReview', scope: link.scope, task })}>查看原会话</button>
        <p className="text-[var(--dcc-secondary)]">诊断和重试将在原会话中生成草稿，确认发送后才会交给助手。</p>
      </> : <p role="status">{task.execution
        ? '此任务由执行节点管理，没有可续接的助手会话。请在原节点处理命令。'
        : task.node.isLocal
        ? '只读。需确认任务已结束、原会话与执行实例均可用后才能请求诊断或重试。'
        : '只读。当前服务无法在此远程节点续接原会话，诊断和重试已停用。'}</p>}
      <div className="space-y-1">
        <h4 className="font-medium">文件</h4>
        {task.dcc?.file && <p className="font-mono">DCC · {task.dcc.file}</p>}
        {evidence.files.map((file) => <p className="font-mono" key={file.attempt + ':' + file.id}>
          {file.title} · {file.status} · 尝试 {file.attempt}
        </p>)}
        {task.execution && evidence.progress?.state === 'ready' && task.status === 'waiting' && !task.uncertain
          ? <TaskFile key={task.id} link={link} task={task} evidence={evidence} />
          : !task.dcc?.file && !evidence.files.length && <p className="text-[var(--dcc-secondary)]">暂无文件记录。</p>}
      </div>
      <CommandReceiptList key={task.id} receipts={evidence.commands} capability={evidence.capability}
        renderOutput={(grant) => <AuthorizedOutput link={link} task={task} grant={grant} />}
        onDiagnose={canReview ? (receipt) => review(receipt, 'diagnose') : undefined}
        onRetry={canReview ? (receipt) => review(receipt, 'retry') : undefined}
        retryAttempt={task.attempts} />
    </>}
  </div>;
}
