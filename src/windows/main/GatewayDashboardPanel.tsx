import { useEffect, useMemo, useState } from 'react';
import { localGatewayClient } from '../../api/gatewayClient';
import { gatewayCallsSql, type DashboardLog, type DashboardRange, type DashboardStats, type DashboardTrace } from '../../api/gatewayDashboard';
import SqlPreview from '../../components/SqlPreview';

const number = new Intl.NumberFormat('zh-CN');
const ranges: Record<DashboardRange, string> = { '1h': '最近 1 小时', '24h': '最近 24 小时', '7d': '最近 7 天' };

export function GatewayTraceDetail({ requestId }: { requestId: string }) {
  const [trace, setTrace] = useState<DashboardTrace>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void localGatewayClient.getDashboardTrace(requestId)
      .then((result) => { if (active) setTrace(result); })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { active = false; };
  }, [requestId]);
  return <section className="space-y-2 rounded-lg border border-[#35353b] p-3 text-[12px]" aria-label="调用链路">
    <h3 className="font-medium text-[#f4f4f5]">{trace?.tool_slug || '调用链路'}</h3>
    <code className="select-all break-all text-[#a1a1aa]">{requestId}</code>
    {error && <p role="alert" className="text-[#edaaa0]">链路读取失败 · {error}</p>}
    {!trace && !error && <p role="status">正在读取 Gateway 链路…</p>}
    {trace && <>
      <p className="text-[#a1a1aa]">{[
        typeof trace.ok === 'boolean' && (trace.ok ? '成功' : '失败'),
        typeof trace.total_ms === 'number' && `${trace.total_ms} ms`,
        typeof trace.input_tokens === 'number' && `请求 ${number.format(trace.input_tokens)} Token`,
        typeof trace.output_tokens === 'number' && `响应 ${number.format(trace.output_tokens)} Token`,
      ].filter(Boolean).join(' · ')}</p>
      {!!trace.spans?.length && <ol className="list-decimal space-y-0.5 pl-5 text-[#e4e4e7]">
        {trace.spans.map(({ name, duration_ms }, index) => <li key={index}>{name}
          {typeof duration_ms === 'number' && ` · ${duration_ms} ms`}</li>)}
      </ol>}
    </>}
  </section>;
}

export default function GatewayDashboardPanel() {
  const [range, setRange] = useState<DashboardRange>('24h');
  const [revision, setRevision] = useState(0);
  const [stats, setStats] = useState<DashboardStats>();
  const [logs, setLogs] = useState<DashboardLog[]>();
  const [statsError, setStatsError] = useState('');
  const [logsError, setLogsError] = useState('');
  const sql = useMemo(() => gatewayCallsSql(range), [range, revision]);

  useEffect(() => {
    let active = true;
    setStats(undefined);
    setStatsError('');
    void localGatewayClient.getDashboardStats(range)
      .then((result) => { if (active) { setStats(result); setStatsError(''); } })
      .catch((error) => { if (active) setStatsError(String(error.message ?? error)); });
    return () => { active = false; };
  }, [range, revision]);

  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const result = await localGatewayClient.getDashboardLogs();
        if (active) { setLogs(result); setLogsError(''); }
      } catch (error) {
        if (active) setLogsError(error instanceof Error ? error.message : String(error));
      }
    }
    void refresh();
    const timer = setInterval(() => void refresh(), 8000);
    return () => { active = false; clearInterval(timer); };
  }, [revision]);

  const metrics = stats ? [
    ['调用', stats.total_calls], ['失败', stats.failed_calls],
    ['请求载荷 Token', stats.total_input_tokens], ['响应载荷 Token', stats.total_output_tokens],
  ] as const : [];

  return <section className="space-y-3 rounded-[10px] border border-[#29292e] bg-[#18181b] p-4" aria-labelledby="gateway-dashboard-heading">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h3 id="gateway-dashboard-heading" className="text-[13px] font-medium text-[#f4f4f5]">Gateway 统计</h3>
      <div className="flex gap-2 text-[11px]">
        <select aria-label="Gateway 统计范围" value={range} onChange={(event) => setRange(event.target.value as DashboardRange)}
          className="rounded border border-[#35353b] bg-[#202025] px-2 py-1 text-[#e4e4e7]">
          {Object.entries(ranges).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <button type="button" onClick={() => setRevision((value) => value + 1)} className="rounded border border-[#35353b] px-2 py-1 hover:bg-[#242429]">刷新</button>
      </div>
    </header>
    {statsError ? <p role="alert" className="text-[12px] text-[#edaaa0]">统计读取失败 · {statsError}</p>
      : !stats ? <p role="status" className="text-[12px] text-[#a1a1aa]">正在读取 Gateway 统计…</p>
      : <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {metrics.map(([label, value]) => <div key={label} className="rounded border border-[#29292e] p-2">
          <dt className="text-[11px] text-[#a1a1aa]">{label}</dt>
          <dd className="text-[16px] tabular-nums text-[#f4f4f5]">{Number.isFinite(value) ? number.format(value) : '—'}</dd>
        </div>)}
      </dl>}
    {stats?.payload_token_usage?.token_estimator && <p className="text-[11px] text-[#a1a1aa]">载荷 Token 估算 · {stats.payload_token_usage.token_estimator}</p>}
    <SqlPreview sql={sql} />
    <details className="rounded-md border border-[#2c2c31] px-3 py-2 text-[12px]">
      <summary className="cursor-pointer text-[#d4d4d8]">Dashboard 网关日志 {logs ? `· ${logs.length}` : ''}</summary>
      {logsError && <p role="alert" className="mt-2 text-[#edaaa0]">{logsError}</p>}
      {!logs && !logsError && <p role="status" className="mt-2 text-[#a1a1aa]">正在读取日志…</p>}
      {logs?.length === 0 && <p className="mt-2 text-[#a1a1aa]">暂无日志</p>}
      {logs && logs.length > 0 && <ol className="mt-2 max-h-60 overflow-y-auto divide-y divide-[#29292e]">
        {logs.map((log, index) => <li key={`${log.timestamp}:${index}`} className="py-2">
          <div className="flex flex-wrap gap-2 font-mono text-[10px] text-[#a1a1aa]">
            <time>{log.timestamp}</time><span>{log.level}</span>{log.source && <span>{log.source}</span>}
          </div>
          <p className="break-words text-[#e4e4e7]">{log.message}</p>
          {log.request_id && <code className="select-all text-[10px] text-[#a1a1aa]">{log.request_id}</code>}
        </li>)}
      </ol>}
    </details>
  </section>;
}
