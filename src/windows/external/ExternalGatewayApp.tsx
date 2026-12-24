import { useEffect, useMemo, useState } from 'react';
import { Activity, BookOpen, ExternalLink, LayoutDashboard, RefreshCw, Server, Waypoints } from 'lucide-react';
import { GatewayClient } from '../../api/gatewayClient';
import type { DccInstance, GatewayCallRecord, OpenApiDocument } from '../../types/gateway';
import DccMcpBrand from '../../components/DccMcpBrand';

type ExternalTab = 'overview' | 'instances' | 'calls' | 'openapi';

function getGatewayUrl() {
  const query = new URLSearchParams(window.location.search).get('gateway');
  return (query || import.meta.env.VITE_DCC_MCP_GATEWAY_URL || '/gateway').replace(/\/$/, '');
}

export default function ExternalGatewayApp() {
  const baseUrl = getGatewayUrl();
  const client = useMemo(() => new GatewayClient({ baseUrl }), [baseUrl]);
  const [tab, setTab] = useState<ExternalTab>('overview');
  const [health, setHealth] = useState<Record<string, unknown> | null>(null);
  const [instances, setInstances] = useState<DccInstance[]>([]);
  const [calls, setCalls] = useState<GatewayCallRecord[]>([]);
  const [openapi, setOpenapi] = useState<OpenApiDocument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = async () => {
    setLoading(true);
    setError(null);
    try {
      const [nextHealth, nextInstances, nextCalls, nextOpenApi] = await Promise.all([
        client.getHealth(),
        client.getInstances(),
        client.getCalls(100),
        client.getOpenApi(),
      ]);
      setHealth(nextHealth);
      setInstances(nextInstances);
      setCalls(nextCalls);
      setOpenapi(nextOpenApi);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [client]);

  const nav = [
    { id: 'overview' as const, label: 'Overview', icon: LayoutDashboard },
    { id: 'instances' as const, label: 'DCC Instances', icon: Server },
    { id: 'calls' as const, label: 'Calls & Traces', icon: Activity },
    { id: 'openapi' as const, label: 'OpenAPI', icon: BookOpen },
  ];

  return <div className="min-h-screen bg-[#171719] text-[#f4f4f5]" style={{ fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif' }}>
    <header className="flex items-center justify-between border-b border-[#29292e] bg-[#111112] px-6 py-4"><DccMcpBrand size={24} /><div className="flex items-center gap-3"><span className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] ${health ? 'border-[#2b5a38] bg-[#17251a] text-[#9be65d]' : 'border-[#5b3d23] bg-[#2a2118] text-[#fdba74]'}`}><span className="h-1.5 w-1.5 rounded-full bg-current" />{health ? 'Server connected' : 'Server offline'}</span><button type="button" onClick={() => void refresh()} className="rounded-[7px] border border-[#303036] p-2 text-[#9fa5a8] hover:bg-[#202024]"><RefreshCw size={14} className={loading ? 'animate-spin' : ''} /></button></div></header>
    <div className="flex min-h-[calc(100vh-65px)]"><aside className="w-[230px] shrink-0 border-r border-[#29292e] bg-[#151517] p-4"><div className="mb-5 px-2 font-mono text-[9px] uppercase tracking-[0.18em] text-[#5d7b82]">EXTERNAL CONSOLE</div><nav className="space-y-1">{nav.map((item) => { const Icon = item.icon; return <button key={item.id} type="button" onClick={() => setTab(item.id)} className={`flex w-full items-center gap-2 rounded-[7px] px-3 py-2.5 text-left text-[12px] ${tab === item.id ? 'bg-[#28282f] text-[#f4f4f5]' : 'text-[#9fa5a8] hover:bg-[#202024]'}`}><Icon size={14} />{item.label}</button>; })}</nav><div className="mt-8 rounded-[9px] border border-[#2a3d43] bg-[#182326] p-3 text-[10px] leading-relaxed text-[#9fc1c5]">External Console 只访问本地 Server。Desktop 负责本机 Agent、密钥和 DCC-CUA。</div></aside><main className="min-w-0 flex-1 p-6"><div className="mx-auto max-w-[1180px]">{error && <div className="mb-4 rounded-[8px] border border-[#6a3b34] bg-[#2a1d1c] px-3 py-2 text-[11px] text-[#fca5a5]">{error}</div>}{tab === 'overview' && <Overview health={health} instances={instances} calls={calls} baseUrl={baseUrl} onOpenOpenApi={() => setTab('openapi')} />}{tab === 'instances' && <Instances instances={instances} />}{tab === 'calls' && <Calls calls={calls} />}{tab === 'openapi' && <OpenApiSummary document={openapi} baseUrl={baseUrl} />}</div></main></div>
  </div>;
}

function Overview({ health, instances, calls, baseUrl, onOpenOpenApi }: { health: Record<string, unknown> | null; instances: DccInstance[]; calls: GatewayCallRecord[]; baseUrl: string; onOpenOpenApi: () => void }) {
  return <section className="space-y-5"><div><div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#5d7b82]">SERVER CONTROL PLANE</div><h1 className="mt-2 text-[28px] font-semibold">DCC-MCP External Console</h1><p className="mt-2 max-w-[700px] text-[12px] text-[#85858d]">连接到本地 DCC-MCP Server，查看 DCC 实例、路由调用和 OpenAPI 合约。无需把本地 Agent runtime 暴露给浏览器。</p></div><div className="grid grid-cols-3 gap-3"><Metric label="Gateway" value={health ? 'Ready' : 'Offline'} detail={baseUrl} /><Metric label="DCC instances" value={String(instances.length)} detail="registered on server" /><Metric label="Recent calls" value={String(calls.length)} detail="last 100 records" /></div><div className="grid gap-3 md:grid-cols-2"><div className="rounded-[10px] border border-[#2a2a30] bg-[#18181b] p-4"><div className="flex items-center gap-2 text-[13px] font-medium"><Waypoints size={15} className="text-[#8aaeb5]" />本地 Server 路由</div><p className="mt-3 text-[11px] leading-relaxed text-[#85858d]">外部端读取同一个 gateway health、instances、calls 和 events 数据源。调用仍由本地 Server 负责审计和转发。</p><a href={`${baseUrl}/admin`} target="_blank" rel="noreferrer" className="mt-4 inline-flex items-center gap-1.5 rounded-[7px] border border-[#303036] px-2.5 py-1.5 text-[10px] text-[#b7e5ef]"><ExternalLink size={12} />打开 Admin</a></div><div className="rounded-[10px] border border-[#2a2a30] bg-[#18181b] p-4"><div className="flex items-center gap-2 text-[13px] font-medium"><BookOpen size={15} className="text-[#8aaeb5]" />OpenAPI 演示</div><p className="mt-3 text-[11px] leading-relaxed text-[#85858d]">保留网关原有的 OpenAPI 入口，External Console 可以直接浏览 `/v1/openapi.json` 并跳转 `/docs`。</p><button type="button" onClick={onOpenOpenApi} className="mt-4 inline-flex items-center gap-1.5 rounded-[7px] border border-[#303036] px-2.5 py-1.5 text-[10px] text-[#b7e5ef]">查看接口</button></div></div></section>;
}

function Metric({ label, value, detail }: { label: string; value: string; detail: string }) { return <div className="rounded-[9px] border border-[#2a2a30] bg-[#18181b] p-4"><div className="text-[10px] text-[#85858d]">{label}</div><div className="mt-2 text-[22px] font-semibold text-[#f4f4f5]">{value}</div><div className="mt-1 truncate font-mono text-[10px] text-[#6e7c83]">{detail}</div></div>; }

function Instances({ instances }: { instances: DccInstance[] }) { return <section><h1 className="text-[24px] font-semibold">DCC Instances</h1><p className="mt-1 text-[11px] text-[#85858d]">来自本地 Server registry 的真实实例状态。</p><div className="mt-5 space-y-2">{instances.map((instance) => <div key={instance.instance_id} className="flex items-center justify-between rounded-[9px] border border-[#2a2a30] bg-[#18181b] p-4"><div><div className="text-[13px] font-medium">{instance.dcc_app} <span className="font-mono text-[10px] text-[#71717a]">{instance.version}</span></div><div className="mt-1 font-mono text-[10px] text-[#77777f]">{instance.instance_id} · PID {instance.pid} · {instance.protocol}</div><div className="mt-1 text-[10px] text-[#85858d]">{instance.scene_basename ?? 'No scene'} · {instance.status}</div></div><span className={`rounded-full px-2 py-1 text-[10px] ${instance.status === 'connected' ? 'bg-[#20351f] text-[#9be65d]' : instance.status === 'busy' ? 'bg-[#3a2e20] text-[#fcd34d]' : 'bg-[#3a2222] text-[#fca5a5]'}`}>{instance.status}</span></div>)}{!instances.length && <Empty text="Server 当前没有注册的 DCC 实例。" />}</div></section>; }

function Calls({ calls }: { calls: GatewayCallRecord[] }) { return <section><h1 className="text-[24px] font-semibold">Calls & Traces</h1><p className="mt-1 text-[11px] text-[#85858d]">来自 Server audit feed 的最近调用。</p><div className="mt-5 overflow-hidden rounded-[9px] border border-[#2a2a30] bg-[#18181b]">{calls.map((call) => <div key={call.trace_id} className="flex items-center gap-3 border-b border-[#25252a] px-4 py-3 last:border-b-0"><span className={`h-1.5 w-1.5 rounded-full ${call.status === 'failed' ? 'bg-[#ef4444]' : call.status === 'running' ? 'bg-[#3b82f6]' : 'bg-[#22c55e]'}`} /><span className="min-w-0 flex-1"><span className="block truncate text-[11px] text-[#d4d4d8]">{call.skill_action}</span><span className="block truncate font-mono text-[10px] text-[#71717a]">{call.trace_id} · {call.target.dcc_app}</span></span><span className="font-mono text-[10px] text-[#77777f]">{call.status}</span></div>)}{!calls.length && <Empty text="Server 当前没有调用记录。" />}</div></section>; }

function OpenApiSummary({ document, baseUrl }: { document: OpenApiDocument | null; baseUrl: string }) { const routes = document ? Object.entries(document.paths).flatMap(([path, methods]) => Object.keys(methods).filter((method) => ['get', 'post', 'put', 'patch', 'delete'].includes(method)).map((method) => `${method.toUpperCase()} ${path}`)) : []; return <section><div className="flex items-start justify-between gap-3"><div><h1 className="text-[24px] font-semibold">OpenAPI</h1><p className="mt-1 text-[11px] text-[#85858d]">{document?.info?.title ?? 'DCC-MCP Gateway'} · {document?.info?.version ?? document?.openapi ?? 'unavailable'}</p></div><a href={`${baseUrl}/docs`} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 rounded-[7px] border border-[#303036] px-2.5 py-1.5 text-[10px] text-[#b7e5ef]"><ExternalLink size={12} />Swagger Docs</a></div><div className="mt-5 grid gap-2 md:grid-cols-2">{routes.map((route) => <div key={route} className="rounded-[8px] border border-[#2a2a30] bg-[#18181b] px-3 py-2 font-mono text-[10px] text-[#c4d8dc]">{route}</div>)}{!routes.length && <Empty text="OpenAPI contract 尚未加载。" />}</div></section>; }

function Empty({ text }: { text: string }) { return <div className="px-4 py-8 text-center text-[11px] text-[#71717a]">{text}</div>; }
