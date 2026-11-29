import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ArrowUpRight, X } from 'lucide-react';
import { openMainWindow } from '../../api/tauriCommands';
import DccMcpBrand from '../../components/DccMcpBrand';
import { useGatewayStore } from '../../stores/useGatewayStore';

export default function TrayApp() {
  const runtime = useGatewayStore((state) => state.runtime);
  const instances = useGatewayStore((state) => state.instances);
  const refreshGateway = useGatewayStore((state) => state.refreshGateway);
  const [checked, setChecked] = useState(false);
  const reachable = runtime.health.reachable;
  const online = instances.filter(({ status }) => status !== 'error').length;

  useEffect(() => {
    const window = getCurrentWindow();
    let active = true;
    const refresh = async () => {
      await refreshGateway();
      if (active) setChecked(true);
    };
    const refreshVisible = () => {
      void window.isVisible().then((visible) => { if (active && visible) return refresh(); }).catch(() => {});
    };
    const unlisten = listen('compact://opened', () => { if (active) void refresh(); });
    const timer = setInterval(refreshVisible, 8000);
    refreshVisible();
    return () => {
      active = false;
      clearInterval(timer);
      void unlisten.then((stop) => stop());
    };
  }, [refreshGateway]);

  return <main className="magpie-panel flex h-full flex-col text-[#ececef]">
    <header data-tauri-drag-region className="flex h-12 shrink-0 items-center gap-2 border-b border-[#29292e] px-3">
      <DccMcpBrand size={24} showLabel={false} />
      <h1 className="flex-1 text-[13px] font-medium">服务状态</h1>
      <button type="button" title="隐藏状态窗" aria-label="隐藏状态窗"
        className="rounded p-2 text-[#a1a1aa] hover:bg-[#29292e] hover:text-white"
        onClick={() => void getCurrentWindow().hide()}><X size={14} /></button>
    </header>
    <dl className="flex flex-1 flex-col justify-center gap-2 px-4 text-[12px]">
      <div className="flex items-center justify-between">
        <dt className="text-[#a1a1aa]">Gateway</dt>
        <dd className="flex items-center gap-2" aria-live="polite">
          <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${!checked ? 'bg-[#777780]' : reachable ? 'bg-[#9ac49b]' : 'bg-[#e49a8d]'}`} />
          {!checked ? '检查中' : reachable ? '在线' : '离线'}
        </dd>
      </div>
      <div className="flex items-center justify-between">
        <dt className="text-[#a1a1aa]">在线 DCC</dt>
        <dd className="tabular-nums">{checked && reachable ? online : '—'}</dd>
      </div>
    </dl>
    <footer className="border-t border-[#29292e] px-3 py-2">
      <button type="button" onClick={() => void openMainWindow()}
        className="flex w-full items-center justify-between rounded-md bg-[#e4e4e7] px-3 py-2 text-[12px] font-medium text-[#171719] hover:bg-white">
        展开工作区<ArrowUpRight size={14} />
      </button>
    </footer>
  </main>;
}
