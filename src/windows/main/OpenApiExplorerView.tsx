import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, FileJson, RefreshCw, Search } from 'lucide-react';
import { GatewayClient } from '../../api/gatewayClient';
import type { OpenApiDocument, OpenApiOperation } from '../../types/gateway';

interface OpenApiExplorerViewProps {
  baseUrl: string;
}

interface OpenApiRoute {
  method: string;
  path: string;
  operation: OpenApiOperation;
}

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head']);

function isOperation(value: unknown): value is OpenApiOperation {
  return Boolean(value && typeof value === 'object');
}

function flattenRoutes(document: OpenApiDocument | null): OpenApiRoute[] {
  if (!document) return [];
  return Object.entries(document.paths).flatMap(([path, methods]) =>
    Object.entries(methods)
      .filter(([method, operation]) => HTTP_METHODS.has(method) && isOperation(operation))
      .map(([method, operation]) => ({ method: method.toUpperCase(), path, operation })),
  );
}

export default function OpenApiExplorerView({ baseUrl }: OpenApiExplorerViewProps) {
  const client = useMemo(() => new GatewayClient({ baseUrl }), [baseUrl]);
  const [document, setDocument] = useState<OpenApiDocument | null>(null);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<OpenApiRoute | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    setLoading(true);
    setError(null);
    try {
      setDocument(await client.getOpenApi());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, [client]);

  const routes = useMemo(() => {
    const query = search.trim().toLowerCase();
    return flattenRoutes(document).filter((route) => {
      if (!query) return true;
      return `${route.method} ${route.path} ${route.operation.summary ?? ''} ${(route.operation.tags ?? []).join(' ')}`
        .toLowerCase()
        .includes(query);
    });
  }, [document, search]);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#5d7b82]">GATEWAY CONTRACT</div>
          <h2 className="mt-2 text-[22px] font-semibold text-[#f4f4f5]">OpenAPI 接口演示</h2>
          <p className="mt-1 max-w-[720px] text-[11px] leading-relaxed text-[#85858d]">
            读取本地 DCC-MCP Server 的真实 REST 合约。这里保留网关原有的 OpenAPI 检视能力，便于调试外部端、Agent 和 DCC 连接器。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <a href={`${baseUrl.replace(/\/$/, '')}/docs`} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 rounded-[7px] border border-[#303036] px-2.5 py-1.5 text-[10px] text-[#b7e5ef] hover:bg-[#202024]">
            <ExternalLink size={12} /> Swagger Docs
          </a>
          <button type="button" onClick={() => void refresh()} disabled={loading} className="flex items-center gap-1.5 rounded-[7px] border border-[#303036] px-2.5 py-1.5 text-[10px] text-[#b7e5ef] disabled:opacity-50">
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> 刷新
          </button>
        </div>
      </div>

      {error && <div className="rounded-[8px] border border-[#6a3b34] bg-[#2a1d1c] px-3 py-2 text-[11px] text-[#fca5a5]">{error}</div>}

      <div className="grid grid-cols-3 gap-3">
        <div className="rounded-[9px] border border-[#2a3d43] bg-[#182326] p-3"><div className="text-[10px] text-[#8aaeb5]">Server</div><div className="mt-2 truncate font-mono text-[12px] text-[#d9f7fb]">{baseUrl}</div></div>
        <div className="rounded-[9px] border border-[#2a2a30] bg-[#18181b] p-3"><div className="text-[10px] text-[#85858d]">OpenAPI</div><div className="mt-2 text-[18px] font-semibold text-[#f4f4f5]">{document?.openapi ?? '—'}</div></div>
        <div className="rounded-[9px] border border-[#2a2a30] bg-[#18181b] p-3"><div className="text-[10px] text-[#85858d]">Routes</div><div className="mt-2 text-[18px] font-semibold text-[#f4f4f5]">{flattenRoutes(document).length}</div></div>
      </div>

      <div className="grid min-h-[420px] grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] gap-3">
        <div className="overflow-hidden rounded-[10px] border border-[#2a2a30] bg-[#18181b]">
          <div className="flex items-center gap-2 border-b border-[#2a2a30] px-3 py-2"><Search size={13} className="text-[#66666f]" /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索路径、方法或标签" className="min-w-0 flex-1 bg-transparent text-[11px] text-[#ececef] outline-none placeholder:text-[#5c5c62]" /></div>
          <div className="max-h-[500px] overflow-y-auto p-2">
            {routes.map((route) => <button key={`${route.method}-${route.path}`} type="button" onClick={() => setSelected(route)} className={`mb-1 flex w-full items-center gap-2 rounded-[7px] px-2.5 py-2 text-left ${selected?.path === route.path && selected.method === route.method ? 'bg-[#28353a]' : 'hover:bg-[#202024]'}`}><span className={`w-11 rounded-[4px] px-1 py-1 text-center font-mono text-[9px] ${route.method === 'GET' ? 'bg-[#1e3a2a] text-[#9be65d]' : 'bg-[#3a2e20] text-[#fcd34d]'}`}>{route.method}</span><span className="min-w-0 flex-1"><span className="block truncate font-mono text-[10px] text-[#d4d4d8]">{route.path}</span><span className="block truncate text-[10px] text-[#77777f]">{route.operation.summary ?? route.operation.operationId ?? 'Gateway operation'}</span></span></button>)}
            {!routes.length && <div className="px-2 py-5 text-[11px] text-[#71717a]">没有匹配的 OpenAPI route。</div>}
          </div>
        </div>

        <div className="rounded-[10px] border border-[#2a2a30] bg-[#18181b] p-4">
          {selected ? <div className="space-y-4"><div className="flex items-start justify-between gap-3"><div><div className="flex items-center gap-2"><span className="rounded-[4px] bg-[#1e3a2a] px-1.5 py-1 font-mono text-[10px] text-[#9be65d]">{selected.method}</span><code className="text-[12px] text-[#f4f4f5]">{selected.path}</code></div><h3 className="mt-3 text-[14px] font-medium text-[#f4f4f5]">{selected.operation.summary ?? selected.operation.operationId ?? 'Gateway operation'}</h3></div><FileJson size={18} className="text-[#8aaeb5]" /></div><div className="flex flex-wrap gap-1.5">{(selected.operation.tags ?? []).map((tag) => <span key={tag} className="rounded-full border border-[#35545a] bg-[#1b3034] px-2 py-1 font-mono text-[9px] text-[#b7e5ef]">{tag}</span>)}</div><pre className="max-h-[350px] overflow-auto rounded-[8px] border border-[#2a2a30] bg-[#111113] p-3 text-[10px] leading-relaxed text-[#b9c5c8]">{JSON.stringify(selected.operation, null, 2)}</pre></div> : <div className="flex h-full min-h-[360px] flex-col items-center justify-center text-center text-[#71717a]"><FileJson size={28} className="mb-3 text-[#4c6268]" /><p className="text-[12px]">选择一个接口查看真实合约</p><p className="mt-1 text-[10px]">OpenAPI 由本地 Server 提供</p></div>}
        </div>
      </div>
    </section>
  );
}
