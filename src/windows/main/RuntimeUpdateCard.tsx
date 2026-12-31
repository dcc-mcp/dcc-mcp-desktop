import { useEffect, useState } from 'react';
import { DownloadsIcon } from '@auroraview/icons/ui';
import { CheckCircle2, RefreshCw } from 'lucide-react';
import { checkDccCuaUpdate, RuntimeUpdateStatus, updateDccCua } from '../../api/tauriCommands';

export default function RuntimeUpdateCard() {
  const [status, setStatus] = useState<RuntimeUpdateStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    setError(null);
    try {
      setStatus(await checkDccCuaUpdate());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const update = async () => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await updateDccCua());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-[8px] border border-[#2b2b31] bg-[#18181b] p-3">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[12px] font-medium text-[#f4f4f5]"><span className="flex h-6 w-6 items-center justify-center rounded bg-[#1d3034] text-[#72d5ef]"><CheckCircle2 size={13} /></span>DCC-CUA runtime</div>
          <p className="mt-1 text-[11px] leading-relaxed text-[#71717a]">使用 dccmcp 官方 manifest 校验并更新本地 CUA companion。更新后重新启动新的 UI 测试会话。</p>
        </div>
        <button type="button" onClick={() => void refresh()} className="rounded p-1.5 text-[#8e8e93] hover:bg-[#28282f] hover:text-[#f4f4f5]" title="检查版本"><RefreshCw size={14} /></button>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded border border-[#2a2a30] bg-[#131315] px-2.5 py-2 font-mono text-[10px]">
        <span className="text-[#a1a1aa]">
          installed <strong className="text-[#f4f4f5]">{status?.installed_version ?? 'checking…'}</strong>
          {status?.latest_version ? ` · latest v${status.latest_version}` : ''}
          {` · ${status?.status ?? 'unknown'}`}
        </span>
        <button type="button" disabled={busy || !status?.update_supported} onClick={() => void update()} className="flex items-center gap-1 whitespace-nowrap shrink-0 rounded border border-[#35506b] px-2 py-1 text-[#93c5fd] hover:bg-[#172231] disabled:cursor-not-allowed disabled:opacity-40"><DownloadsIcon decorative size={12} />{busy ? '更新中…' : status?.update_available ? '立即升级' : '检查并更新'}</button>
      </div>
      {(error || status?.message) && <div className={`mt-2 text-[10px] ${error ? 'text-[#fca5a5]' : 'text-[#71717a]'}`}>{error ?? status?.message}</div>}
    </section>
  );
}
