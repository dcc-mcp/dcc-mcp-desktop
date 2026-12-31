import { QuestionSparkIcon } from '@auroraview/icons/ui';
import { ArrowUpRight, CircleCheck, RefreshCw, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorMessage, read, type Connection, type InboxItem, type InboxPage, type TeamRun } from './client';

type Entry = { id: string; title: string; detail: string; target?: InboxItem['target'] };

export default function CueMeshReports({ connection, onOpen }: {
  connection: Connection;
  onOpen: (target: InboxItem['target']) => Promise<void>;
}) {
  const [runs, setRuns] = useState<TeamRun[]>();
  const [approvals, setApprovals] = useState<InboxItem[]>([]);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (active) setRefreshing(true);
      try {
        const [teams, attention] = await Promise.all([
          read<{ runs: TeamRun[] }>(connection, { kind: 'team_runs' }),
          read<InboxPage>(connection, { kind: 'inbox', view: 'all', item_kind: 'approval' }),
        ]);
        if (!active) return;
        setRuns(teams.runs);
        setApprovals(attention.items.filter((item) => item.pending));
        setPending(attention.counts.pending_approvals);
        setError('');
      } catch (cause) {
        if (active) setError(errorMessage(cause));
      } finally {
        if (active) {
          setRefreshing(false);
          timer = setTimeout(() => void refresh(), 8000);
        }
      }
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [connection, reload]);

  const completed = runs?.filter((run) => run.status === 'completed') ?? [];
  const failed = runs?.filter((run) => run.status === 'failed') ?? [];
  const running = runs?.filter((run) => ['running', 'queued', 'retry_wait', 'cancel_requested'].includes(run.status)) ?? [];
  const needsAttention: Entry[] = [
    ...approvals.slice(0, 3).map((item) => ({
      id: item.id, title: '待确认', detail: item.preview || item.title, target: item.target,
    })),
    ...failed.slice(0, 3).map((run) => ({
      id: run.id, title: run.name, detail: run.error ? errorMessage(run.error) : '团队执行失败，打开运行查看中断步骤。',
      target: { team_run_id: run.id, instance_id: run.instance_id },
    })),
  ];
  const results: Entry[] = completed.slice(0, 3).map((run) => ({
    id: run.id,
    title: run.name,
    detail: `${new Set(run.steps.map((step) => step.agent_id)).size} 个角色协作 · ${run.steps.length} 步已完成`,
    target: { team_run_id: run.id, instance_id: run.instance_id },
  }));
  const summary = [
    completed.length && `${completed.length} 项已完成`,
    running.length && `${running.length} 项进行中`,
    failed.length && `${failed.length} 项执行失败`,
    pending && `${pending} 项待确认`,
  ].filter(Boolean).join('，');

  async function open(target: InboxItem['target']) {
    setBusy(true);
    try { await onOpen(target); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  function entries(items: Entry[], attention: boolean) {
    return <ul className="cm-report-list">{items.map((entry) => <li key={entry.id}>
      {attention ? <TriangleAlert size={16} aria-hidden /> : <CircleCheck size={16} aria-hidden />}
      <div><strong>{entry.title}</strong><p>{entry.detail}</p></div>
      {(entry.target?.team_run_id || entry.target?.session_id) &&
        <button type="button" className="cm-report-link" disabled={busy} onClick={() => void open(entry.target!)}>
          {entry.target.team_run_id ? '查看运行' : '打开会话'}<ArrowUpRight size={14} aria-hidden />
        </button>}
    </li>)}</ul>;
  }

  return <section className="cm-report" aria-label="个人汇报">
    <header className="cm-report-heading">
      <div><h2>最近进展</h2><p>{runs ? summary || '暂无团队执行或待确认事项。' : '正在读取团队进展…'}</p></div>
      <button type="button" className="cm-icon" disabled={refreshing} title="刷新汇报" aria-label="刷新汇报"
        onClick={() => setReload((number) => number + 1)}><RefreshCw size={15} /></button>
    </header>
    {error && <p className="cm-error" role="alert">{error}</p>}
    {!!needsAttention.length && <section className="cm-report-attention">
      <h3><QuestionSparkIcon decorative size={15} />需要你关注</h3>
      {entries(needsAttention, true)}
    </section>}
    {!!results.length && <section><h3>近期交付</h3>{entries(results, false)}</section>}
  </section>;
}
