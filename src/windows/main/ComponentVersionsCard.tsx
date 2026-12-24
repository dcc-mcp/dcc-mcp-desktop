import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { getComponentVersions, type ComponentVersionStatus } from '../../api/tauriCommands';

export default function ComponentVersionsCard() {
  const [items, setItems] = useState<ComponentVersionStatus[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    setBusy(true);
    setError(null);
    try {
      setItems(await getComponentVersions());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  return <section className="rounded-[8px] border border-[#2b2b31] bg-[#18181b] p-3"><div className="flex items-start justify-between gap-4"><div><div className="text-[12px] font-medium text-[#f4f4f5]">组件版本矩阵</div><p className="mt-1 text-[11px] leading-relaxed text-[#71717a]">DCC Buddy、Server、CLI、DCC Buddy Daemon、DCC-CUA 和 core release 的实际版本来源。</p></div><button type="button" onClick={() => void refresh()} className="rounded p-1.5 text-[#8e8e93] hover:bg-[#28282f] hover:text-[#f4f4f5]" title="刷新组件版本"><RefreshCw size={14} className={busy ? 'animate-spin' : ''} /></button></div>{error && <div className="mt-2 text-[10px] text-[#fca5a5]">{error}</div>}<div className="mt-3 divide-y divide-[#2a2a30] rounded border border-[#2a2a30] bg-[#131315]">{items.map((item) => <div key={item.id} className="flex items-center justify-between gap-3 px-3 py-2.5"><div className="min-w-0"><div className="flex items-center gap-2"><span className={`h-1.5 w-1.5 rounded-full ${item.status === 'installed' || item.status === 'pinned' || item.status === 'ready' ? 'bg-[#22c55e]' : 'bg-[#f59e0b]'}`} /><span className="text-[11px] text-[#e4e4e7]">{item.label}</span><span className="font-mono text-[10px] text-[#b7e5ef]">{item.version ?? 'unknown'}</span></div><div className="mt-0.5 truncate font-mono text-[9px] text-[#66666f]">{item.managed_by} · {item.status}</div></div><span className="shrink-0 text-[9px] text-[#71717a]">{item.update_supported ? '可更新' : 'release 管理'}</span></div>)}{!items.length && <div className="px-3 py-4 text-[10px] text-[#71717a]">正在读取组件版本…</div>}</div></section>;
}
