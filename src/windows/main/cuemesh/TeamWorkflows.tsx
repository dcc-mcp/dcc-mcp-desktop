import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CueTeamsBoardPanel } from '../../../cuemesh-ui';
import { errorMessage, field, primary, read, secondary, type Agent, type Connection, type DccInstance, type TeamRun, type TeamStep } from './client';

interface Workflow { id: string; name: string; app: string; steps: TeamStep[]; example_input?: Record<string, unknown> }

const statusNames: Record<string, string> = {
  queued: '排队中', retry_wait: '等待恢复', running: '执行中', cancel_requested: '正在取消',
  completed: '已完成', failed: '失败', cancelled: '已取消', pending: '待执行', interrupted: '结果待核对',
};
const terminal = (status: string) => ['completed', 'failed', 'cancelled'].includes(status);

export default function TeamWorkflows({ connection, agents, instances, initialRunId }: {
  connection: Connection; agents: Agent[]; instances: DccInstance[];
  initialRunId?: string;
}) {
  const [viewMode, setViewMode] = useState<'workflows' | 'board'>('workflows');
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [runs, setRuns] = useState<TeamRun[]>([]);
  const [workflowId, setWorkflowId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [input, setInput] = useState('{}');
  const [runId, setRunId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const receiptsPanel = useRef<HTMLDivElement>(null);
  const submission = useRef<{ signature: string; key: string } | undefined>(undefined);
  const workflow = workflows.find(({ id }) => id === workflowId);
  const targets = instances.filter(({ app }) => app === workflow?.app);
  const target = targets.find(({ id }) => id === targetId) ?? (targets.length === 1 ? targets[0] : undefined);
  const run = runs.find(({ id }) => id === runId);
  const polling = !!run && !terminal(run.status);
  const openedReceiptId = run?.id;

  useEffect(() => {
    if (initialRunId && openedReceiptId === initialRunId) {
      receiptsPanel.current?.scrollIntoView({ block: 'start' });
    }
  }, [initialRunId, openedReceiptId]);

  function choose(item?: Workflow) {
    setWorkflowId(item?.id ?? '');
    setInput(JSON.stringify(item?.example_input ?? {}, null, 2));
    setTargetId('');
  }

  useEffect(() => {
    let active = true;
    void Promise.all([
      read<{ workflows: Workflow[] }>(connection, { kind: 'team_workflows' }),
      read<{ runs: TeamRun[] }>(connection, { kind: 'team_runs' }),
      initialRunId ? read<TeamRun>(connection, { kind: 'team_run', id: initialRunId }) : undefined,
    ]).then(([catalog, history, selected]) => {
      if (!active) return;
      setWorkflows(catalog.workflows);
      setRuns(selected && !history.runs.some(({ id }) => id === selected.id)
        ? [selected, ...history.runs] : history.runs);
      setRunId(selected?.id ?? history.runs[0]?.id ?? '');
      choose(catalog.workflows.find(({ id }) => id === selected?.workflow_id) ?? catalog.workflows[0]);
      if (selected) setTargetId(selected.instance_id);
    }).catch((cause: unknown) => {
      if (active && !errorMessage(cause).includes('404')) setError(errorMessage(cause));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [connection, initialRunId]);

  useEffect(() => {
    if (!polling) return;
    let active = true;
    let timer: number;
    async function refresh() {
      try {
        const latest = await read<TeamRun>(connection, { kind: 'team_run', id: runId });
        if (!active) return;
        setRuns((current) => current.map((item) => item.id === runId ? latest : item));
        if (terminal(latest.status)) return;
      } catch {
        // Preserve the last server receipt during a transient disconnect.
      }
      if (active) timer = window.setTimeout(refresh, 1000);
    }
    timer = window.setTimeout(refresh, 300);
    return () => { active = false; window.clearTimeout(timer); };
  }, [connection, polling, runId]);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !workflow || !target) return;
    setError('');
    let data: Record<string, unknown>;
    try {
      const value: unknown = JSON.parse(input);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('需要 JSON 对象');
      data = value as Record<string, unknown>;
    } catch { setError('输入参数必须是 JSON 对象。'); return; }
    const signature = JSON.stringify([workflow.id, target.id, data]);
    if (submission.current?.signature !== signature) submission.current = { signature, key: crypto.randomUUID() };
    setBusy(true);
    try {
      const accepted = await read<TeamRun>(connection, { kind: 'start_team_run', id: workflow.id,
        instance_id: target.id, input: data, key: submission.current.key });
      submission.current = undefined;
      setRuns((current) => [accepted, ...current.filter(({ id }) => id !== accepted.id)]);
      setRunId(accepted.id);
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  async function cancel() {
    if (!run || busy) return;
    setBusy(true);
    setError('');
    try {
      const updated = await read<TeamRun>(connection, { kind: 'cancel_team_run', id: run.id });
      setRuns((current) => current.map((item) => item.id === updated.id ? updated : item));
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  const agentName = (id: string) => agents.find((agent) => agent.id === id)?.name || id;

  return <section className="cm-team" aria-label="团队执行面板">
    <div className="mb-3 flex items-center gap-1.5">
      <button type="button" className={viewMode === 'workflows' ? primary : secondary} onClick={() => setViewMode('workflows')}>工作流编排</button>
      <button type="button" className={viewMode === 'board' ? primary : secondary} onClick={() => setViewMode('board')}>五态看板与产物门禁</button>
    </div>
    {viewMode === 'board' ? <div className="min-h-[560px] overflow-hidden rounded-[8px] border border-[#2a2a30]"><CueTeamsBoardPanel /></div> : <>
    {loading && <p role="status">正在加载团队工作流…</p>}
    {!loading && !workflows.length && !error && <p>当前实例没有已声明的团队工作流。</p>}
    {error && <p className="cm-error" role="alert">{error}</p>}
    {workflow && <form className="cm-team-form" onSubmit={(event) => void start(event)}>
      <label>团队工作流<select className={field} value={workflowId}
        onChange={(event) => choose(workflows.find(({ id }) => id === event.target.value))}>
        {workflows.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <fieldset className="cm-team-targets">
        <legend>团队目标实例</legend>
        {!targets.length && <p>没有在线的匹配实例。</p>}
        {targets.map((item) => <label key={item.id} className="cm-team-target">
          <input type="radio" name="cuemesh-team-target" checked={target?.id === item.id}
            onChange={() => setTargetId(item.id)} aria-label={item.label} />
          <span><strong>{item.label}</strong><small>{[
            item.instance_type === 'gui' ? 'GUI' : item.instance_type === 'standalone' ? 'Standalone' : '',
            ...(item.files ?? []),
          ].filter(Boolean).join(' · ')}</small></span>
        </label>)}
      </fieldset>
      <label>输入参数<textarea className={field} rows={3} value={input} onChange={(event) => setInput(event.target.value)} /></label>
      <p className="cm-team-roles">{[...new Set(workflow.steps.map(({ agent_id }) => agent_id))].map(agentName).join(' → ')}</p>
      <button type="submit" className={primary} disabled={busy || !target}>运行团队</button>
    </form>}
    {run && <div className="cm-team-results" ref={receiptsPanel}>
      <label>运行记录<select className={field} value={run.id} onChange={(event) => setRunId(event.target.value)}>
        {runs.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.id.slice(-8)}</option>)}
      </select></label>
      <div className="cm-team-status"><strong role="status">团队{statusNames[run.status] ?? run.status}</strong>
        {!terminal(run.status) && <button type="button" className={secondary} disabled={busy || run.status === 'cancel_requested'} onClick={() => void cancel()}>取消运行</button>}
      </div>
      {run.error && <p className="cm-error" role="alert">{run.error}</p>}
      <ol className="cm-team-steps">
        {run.steps.map((step) => <li key={step.id}>
          <div><strong>{step.label}</strong><small>{agentName(step.agent_id)}</small></div>
          <span>{statusNames[step.status] ?? step.status}</span>
          {step.result && <details><summary>查看回执</summary>
            <pre>{JSON.stringify(step.result, null, 2)}</pre>
          </details>}
        </li>)}
      </ol>
    </div>}
    </>}
  </section>;
}
