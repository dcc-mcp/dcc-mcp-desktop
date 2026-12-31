import { memo, useCallback, useEffect, useState } from 'react';
import { DownloadsIcon } from '@auroraview/icons/ui';
import { CheckCircle2, RefreshCw, Waypoints, Wrench } from 'lucide-react';
import { scanDccInstallations, uninstallDccSoftware } from '../../api/tauriCommands';
import IntegrationIcon from '../../components/IntegrationIcon';
import { useGatewayStore } from '../../stores/useGatewayStore';
import type { DetectedDcc } from '../../types/dcc';
import { dccSetupPrompt } from './cuemesh/chatRequests';

const button = 'inline-flex items-center gap-2 rounded-md border border-[#35353b] px-2.5 py-1.5 text-[11px] text-[#d4d4d8] hover:bg-[#242428] disabled:opacity-40';
const mode = (value?: 'gui' | 'standalone') => value === 'gui' ? 'GUI' : value === 'standalone' ? 'Standalone' : '类型未确认';

export default memo(function DccInventoryView({ visible, onOpenInCueMesh, onAskAgent }: {
  visible: boolean;
  onOpenInCueMesh: (id: string) => void;
  onAskAgent: (prompt: string) => void;
}) {
  const instances = useGatewayStore((state) => state.instances);
  const gatewayUrl = useGatewayStore((state) => state.gatewayUrl);
  const health = useGatewayStore((state) => state.runtime.health);
  const registry = useGatewayStore((state) => state.runtime.sidecar.registry);
  const refreshGateway = useGatewayStore((state) => state.refreshGateway);
  const [items, setItems] = useState<DetectedDcc[]>([]);
  const [selection, setSelection] = useState<{ kind: 'instance' | 'software'; id: string }>();
  const [busyId, setBusyId] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [scanning, setScanning] = useState(false);
  const active = selection ?? (instances[0] && { kind: 'instance' as const, id: instances[0].instance_id })
    ?? (items[0] && { kind: 'software' as const, id: items[0].id });
  const instance = active?.kind === 'instance' ? instances.find(({ instance_id }) => instance_id === active.id) : undefined;
  const item = active?.kind === 'software' ? items.find(({ id }) => id === active.id) : undefined;

  const refresh = useCallback(async () => {
    setScanning(true);
    try { setItems(await scanDccInstallations()); }
    catch (cause) { setMessage(cause instanceof Error ? cause.message : String(cause)); }
    finally { setScanning(false); }
  }, []);

  useEffect(() => { if (visible) void refresh(); }, [refresh, visible]);

  async function uninstall(record: DetectedDcc) {
    setBusyId(record.id);
    setMessage(undefined);
    try {
      await uninstallDccSoftware(record.id);
      setMessage('软件卸载流程已结束。');
      await refresh();
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId(undefined);
    }
  }

  function choose(kind: 'instance' | 'software', id: string) {
    setSelection({ kind, id });
    setMessage(undefined);
  }

  function row(kind: 'instance' | 'software', id: string, app: string, title: string, detail: string, online: boolean) {
    const current = active?.kind === kind && active.id === id;
    return <button type="button" key={id} aria-current={current || undefined}
      onClick={() => choose(kind, id)}
      className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left ${
        current ? 'bg-[#28282f] text-[#f4f4f5]' : 'text-[#a1a1aa] hover:bg-[#202024]'}`}>
      <IntegrationIcon kind="dcc" integrationId={app} size={26} muted={!online} />
      <span className="min-w-0 flex-1"><span className="block truncate text-[12px] font-medium" title={title}>{title}</span>
        <span className="block truncate text-[10px] text-[#85858d]" title={detail}>{detail}</span></span>
      <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${online ? 'bg-[#22c55e]' : 'bg-[#52525b]'}`} />
    </button>;
  }

  return <section aria-label="DCC 软件与实例" className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
    <aside aria-label="DCC 实例侧栏" className="flex w-[246px] shrink-0 flex-col border-r border-[#242429] bg-[#151517]">
      <header className="flex items-center justify-between border-b border-[#242429] px-3 py-3">
        <h2 className="text-[13px] font-medium text-[#f4f4f5]">软件与实例</h2>
        <button type="button" className={button} aria-label="刷新 DCC 实例" title="刷新 DCC 实例" onClick={() => void refreshGateway()}><RefreshCw size={13} /></button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <h3 className="px-2.5 py-2 text-[10px] text-[#85858d]">网关实例 · {instances.length}</h3>
        {instances.map((entry) => row('instance', entry.instance_id, entry.dcc_app,
          entry.display_id ?? [entry.dcc_app, entry.version].filter(Boolean).join(' '),
          [
            entry.gateway_scope === 'external_unverified' ? '外部网关 · 目录未核验' : '共享注册表 · 已核验',
            mode(entry.instance_type),
            ...(entry.files ?? []),
          ].join(' · '), health.reachable && entry.status !== 'error'))}
        {!instances.length && <p className="px-2.5 pb-2 text-[11px] leading-relaxed text-[#85858d]">{health.reachable
          ? '当前网关没有返回 DCC 实例。软件正在运行时，请检查 Bridge 与当前网关的连接。'
          : 'DCC-MCP 网关离线'}</p>}
        <div className="mt-3 flex items-center justify-between border-t border-[#242429] px-2.5 pt-2">
          <h3 className="text-[10px] text-[#85858d]">本机软件</h3>
          <button type="button" className={button} disabled={scanning} aria-label="重新扫描本机软件"
            title="重新扫描本机软件" onClick={() => void refresh()}><RefreshCw size={12} /></button>
        </div>
        {items.map((entry) => row('software', entry.id, entry.id, entry.app_name,
          [entry.version, entry.installed ? '已安装' : '未安装'].filter(Boolean).join(' · '), entry.installed))}
        {scanning && <p role="status" className="px-2.5 py-2 text-[11px] text-[#85858d]">正在扫描本机软件…</p>}
      </div>
    </aside>
    <div className="min-w-0 flex-1 overflow-y-auto p-5">
      <div className={`mb-3 rounded-md border px-3 py-2 text-[11px] ${health.verified ? 'border-[#2b4434] bg-[#17251a] text-[#a6d8b0]' : 'border-[#65452b] bg-[#241e18] text-[#f0c38a]'}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>当前网关 <span className="font-mono">{gatewayUrl}</span></span>
          <span>{health.verified ? '共享注册表已核验' : health.reachable ? '外部实例 · 注册目录未核验或与本地配置不一致' : '当前离线'}</span>
        </div>
        {!health.verified && health.reachable && <p className="mt-1 text-[10px] leading-relaxed text-[#c3a47c]">以下实例来自当前外部端点，不能被解释为本地共享注册表内容。{registry.message}</p>}
      </div>
      {message && <p role="status" className="mb-3 rounded border border-[#2b4d55] bg-[#162a31] p-2 text-[12px] text-[#b7e5ef]">{message}</p>}
      {instance ? <>
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#242429] pb-4">
          <div className="flex min-w-0 items-center gap-3">
            <IntegrationIcon kind="dcc" integrationId={instance.dcc_app} size={38} />
            <div className="min-w-0"><h3 className="truncate text-[15px] font-semibold text-[#f4f4f5]">{instance.display_id ?? instance.dcc_app}</h3>
              <p className="text-[11px] text-[#85858d]">{[instance.version, mode(instance.instance_type), health.reachable ? instance.gateway_scope === 'external_unverified' ? '外部网关 · 目录未核验' : 'DCC-MCP · 共享注册表' : '网关离线'].filter(Boolean).join(' · ')}</p></div>
          </div>
          <button type="button" className={button} disabled={!health.reachable || instance.status === 'error'}
            onClick={() => onOpenInCueMesh(instance.instance_id)}><Waypoints size={14} />在本机 CueMesh 使用</button>
        </header>
        <dl className="mt-4 space-y-3 text-xs">
          <div><dt className="text-[#85858d]">场景文件</dt><dd className="mt-1 break-all text-[#d4d4d8]">
            {instance.files?.length ? instance.files.join(' · ') : instance.scene_basename || '当前未打开已保存文件'}</dd></div>
          <div><dt className="text-[#85858d]">实例 ID</dt><dd className="mt-1 break-all font-mono text-[#d4d4d8]">{instance.instance_id}</dd></div>
        </dl>
      </> : item ? <>
        <header className="flex items-center gap-3 border-b border-[#242429] pb-4">
          <IntegrationIcon kind="dcc" integrationId={item.id} size={38} muted={!item.installed} />
          <div><h3 className="text-[15px] font-semibold text-[#f4f4f5]">{item.app_name}</h3>
            <p className="text-[11px] text-[#85858d]">{[item.version, item.protocol].filter(Boolean).join(' · ')}</p></div>
        </header>
        <p className="mt-4 break-all font-mono text-[11px] text-[#a1a1aa]">{item.executable_path ?? '当前未检测到安装路径'}</p>
        <div className="mt-4 flex flex-wrap gap-2">
          {item.bridge_installed ? <span className="inline-flex items-center gap-1.5 text-xs text-[#86efac]"><CheckCircle2 size={14} />已安装 Bridge</span>
            : item.bridge_supported && item.installed && <button type="button" className={button} disabled={!!busyId}
              onClick={() => onAskAgent(dccSetupPrompt('bridge', item))}><Wrench size={13} />用 Agent 安装 Bridge</button>}
          {!item.installed && <button type="button" className={button} disabled={!!busyId}
            onClick={() => onAskAgent(dccSetupPrompt('software', item))}><DownloadsIcon decorative size={13} />用 Agent 安装软件</button>}
          {item.installed && item.bridge_supported && <button type="button" className={button} disabled={!!busyId}
            onClick={() => onAskAgent(dccSetupPrompt('instance', item))}><Waypoints size={13} />用 Agent 启动实例</button>}
          {item.software_uninstall_supported && item.installed && <button type="button" className={button} disabled={!!busyId}
            onClick={() => void uninstall(item)}>卸载软件</button>}
        </div>
      </> : <p className="text-sm text-[#85858d]">{selection ? '所选实例已离线。' : '从侧栏选择实例或软件。'}</p>}
    </div>
  </section>;
});
