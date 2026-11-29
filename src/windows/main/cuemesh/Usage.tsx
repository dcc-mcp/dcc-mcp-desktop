import { useEffect, useMemo, useState } from 'react';
import { agentUsageSql } from '../../../api/gatewayDashboard';
import SqlPreview from '../../../components/SqlPreview';
import { errorMessage, read, type Agent, type Connection } from './client';

interface Totals {
  requests: number;
  input_tokens: number;
  output_tokens: number;
  cost_micros: number;
}

interface Usage {
  summary: Totals;
  groups: Record<string, Totals>;
}

const number = new Intl.NumberFormat('zh-CN');
const usd = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });
const cost = (micros: number) => micros > 0 ? usd.format(micros / 1_000_000) : '—';

export default function UsageView({ connection, agents }: { connection: Connection; agents: Agent[] }) {
  const [days, setDays] = useState(7);
  const [revision, setRevision] = useState(0);
  const [usage, setUsage] = useState<Usage>();
  const [error, setError] = useState('');
  const from = useMemo(() => new Date(Date.now() - days * 86400_000).toISOString(), [days, revision]);

  useEffect(() => {
    let active = true;
    setUsage(undefined);
    setError('');
    void read<Usage>(connection, { kind: 'usage', from })
      .then((result) => { if (active) setUsage(result); })
      .catch((cause) => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, [connection, from]);

  const rows = Object.entries(usage?.groups ?? {}).sort(([, a], [, b]) =>
    b.cost_micros - a.cost_micros || b.requests - a.requests);
  const summary = usage?.summary;

  return <section className="cm-data-page" aria-label="用量与费用">
    <div className="cm-data-toolbar">
      <select className="cm-field" aria-label="统计范围" value={days} onChange={(event) => setDays(Number(event.target.value))}>
        <option value={7}>最近 7 天</option>
        <option value={30}>最近 30 天</option>
      </select>
      <button type="button" className="cm-secondary" onClick={() => setRevision((value) => value + 1)}>刷新</button>
    </div>
    {error && <p className="cm-error" role="alert">{error}</p>}
    {!usage && !error && <p role="status">正在读取用量…</p>}
    {summary && <>
      <dl className="cm-metrics">
        <div><dt>已记录费用</dt><dd>{cost(summary.cost_micros)}</dd></div>
        <div><dt>请求数</dt><dd>{number.format(summary.requests)}</dd></div>
        <div><dt>输入 Token</dt><dd>{number.format(summary.input_tokens)}</dd></div>
        <div><dt>输出 Token</dt><dd>{number.format(summary.output_tokens)}</dd></div>
      </dl>
      <p className="cm-data-hint">费用仅汇总运行时已记录的金额。— 表示没有已记录的正金额。Token 可能包含运行时估算。</p>
      <SqlPreview sql={agentUsageSql(from)} />
      {rows.length ? <div className="cm-table-scroll"><table className="cm-data-table">
        <caption>按 Agent 汇总</caption>
        <thead><tr><th scope="col">Agent</th><th scope="col">请求</th><th scope="col">输入 Token</th><th scope="col">输出 Token</th><th scope="col">已记录费用</th></tr></thead>
        <tbody>{rows.map(([id, total]) => <tr key={id}>
          <th scope="row">{agents.find((agent) => agent.id === id)?.name || id}</th>
          <td>{number.format(total.requests)}</td><td>{number.format(total.input_tokens)}</td><td>{number.format(total.output_tokens)}</td>
          <td>{cost(total.cost_micros)}</td>
        </tr>)}</tbody>
      </table></div> : <p>所选时间范围暂无用量记录。</p>}
    </>}
  </section>;
}
