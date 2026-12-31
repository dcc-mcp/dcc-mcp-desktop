import { useCallback, useEffect, useState } from 'react';
import { LayersIcon, PlayStreamIcon } from '@auroraview/icons/ui';
import {
  Activity,
  Check,
  ChevronDown,
  ChevronUp,
  Cpu,
  ExternalLink,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  ShieldCheck,
  Square,
  Terminal,
  Wrench,
} from 'lucide-react';
import {
  type GatewayProfileItem,
  type GatewayToolSearchHit,
  type WorkbenchGatewayHealth,
  getGatewayStatus,
  getNativeGatewayLogs,
  installDccBridge,
  isTauriRuntime,
  listNativeGatewayProfiles,
  provisionAgent,
  registerNativeGatewayProfile,
  restartNativeGateway,
  scanDccInstallations,
  scanLocalAgents,
  searchNativeGatewayTools,
  startNativeGateway,
  stopNativeGateway,
  switchGatewayProfile,
} from '../../../api/workbenchCommands';
import { DccBrandLogo, normalizeDccKey } from '../../../components/DccBrandLogo';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type { DetectedAgent, IngressMode } from '../../../types/agent';
import type { DetectedDcc } from '../../../types/dcc';
import type { SidecarLog } from '../../../types/gateway';

/**
 * Unified DCC-MCP Gateway Center embedded inside the Plugins view.
 *
 * Consolidates Gateway Runtime lifecycle (start/stop/restart/profiles/logs),
 * parameterized live DCC instances & local bridge installation, backup-first
 * local CLI/MCP agent provisioning, and gateway tool discovery.
 */
export function GatewayCenterPluginPanel({ compact = false }: { compact?: boolean }) {
  const {
    instances,
    runtimeConfig,
    refreshLiveDccsAndFiles,
    openBrowserTab,
    setRailView,
    sendPrompt,
    showToast,
  } = useWorkbenchStore();

  const [health, setHealth] = useState<WorkbenchGatewayHealth | null>(null);
  const [profiles, setProfiles] = useState<GatewayProfileItem[]>([]);
  const [logs, setLogs] = useState<SidecarLog[]>([]);
  const [logsOpen, setLogsOpen] = useState(false);
  const [agents, setAgents] = useState<DetectedAgent[]>([]);
  const [dccInstalls, setDccInstalls] = useState<DetectedDcc[]>([]);
  const [toolQuery, setToolQuery] = useState('');
  const [toolHits, setToolHits] = useState<GatewayToolSearchHit[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [newProfileOpen, setNewProfileOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileUrl, setNewProfileUrl] = useState('http://127.0.0.1:9765');

  const nativeTauri = isTauriRuntime();
  const gatewayOnline = health?.status === 'ok' || health?.status === 'healthy';
  const gatewayEndpoint =
    runtimeConfig?.dccMcpGatewayUrl ||
    (health?.address ? `http://${health.address}` : 'http://127.0.0.1:9765');

  const refreshAll = useCallback(async () => {
    const [nextHealth, nextProfiles, nextAgents, nextDccs, nextTools] = await Promise.all([
      getGatewayStatus(),
      listNativeGatewayProfiles(),
      scanLocalAgents(),
      scanDccInstallations(),
      searchNativeGatewayTools(''),
    ]);
    setHealth(nextHealth);
    setProfiles(nextProfiles);
    setAgents(nextAgents);
    setDccInstalls(nextDccs);
    setToolHits(nextTools);
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const handleLifecycle = async (action: 'start' | 'restart' | 'stop') => {
    setBusyAction(action);
    try {
      if (action === 'start') {
        await startNativeGateway();
        showToast('✓ DCC-MCP 网关已启动');
      } else if (action === 'restart') {
        await restartNativeGateway();
        showToast('✓ DCC-MCP 网关已平滑重启');
      } else {
        await stopNativeGateway();
        showToast('已停止受管 DCC-MCP 网关实例');
      }
      await Promise.all([refreshAll(), refreshLiveDccsAndFiles()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleLogs = async () => {
    const next = !logsOpen;
    setLogsOpen(next);
    if (next) {
      const entries = await getNativeGatewayLogs();
      setLogs(entries);
    }
  };

  const handleSwitchProfile = async (profileId: string) => {
    setBusyAction(`profile:${profileId}`);
    try {
      await switchGatewayProfile(profileId);
      await Promise.all([refreshAll(), refreshLiveDccsAndFiles()]);
      showToast(`✓ 已切换网关配置档案: ${profileId}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRegisterProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newProfileName.trim();
    const cleanUrl = newProfileUrl.trim();
    if (!cleanName || !cleanUrl) return;
    setBusyAction('add-profile');
    try {
      await registerNativeGatewayProfile(cleanName, cleanUrl);
      setNewProfileName('');
      setNewProfileOpen(false);
      await refreshAll();
      showToast(`✓ 已添加远端/工作站网关档案 ${cleanName}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleProvisionAgent = async (
    agent: DetectedAgent,
    nextEnabled: boolean,
    modeOverride?: IngressMode,
  ) => {
    const mode: IngressMode =
      modeOverride ||
      (agent.supported_ingress?.includes('cli')
        ? 'cli'
        : agent.supported_ingress?.[0] || 'mcp');
    setBusyAction(`agent:${agent.id}`);
    try {
      const res = await provisionAgent(agent.id, mode, nextEnabled);
      showToast(res.message || `✓ 已更新 ${agent.display_name} 接入状态`);
      const nextAgents = await scanLocalAgents();
      setAgents(nextAgents);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleInstallBridge = async (dcc: DetectedDcc) => {
    setBusyAction(`dcc:${dcc.id}`);
    try {
      await installDccBridge(dcc.id);
      showToast(`✓ 已为 ${dcc.app_name} 安装 DCC-MCP 桥接插件`);
      const nextDccs = await scanDccInstallations();
      setDccInstalls(nextDccs);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSearchTools = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('tools');
    try {
      const hits = await searchNativeGatewayTools(toolQuery);
      setToolHits(hits);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-5" data-testid="unified-gateway-center-panel">
      {/* 1. Gateway Runtime Status & Lifecycle Control */}
      <section className="space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Server size={15} className="text-[var(--dcc-secondary)]" />
              <h2 className="text-[14.5px] font-semibold text-[var(--dcc-text)]">
                DCC-MCP 网关中心运行时
              </h2>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono-tabular text-[11px] font-medium ${
                  gatewayOnline
                    ? 'border-[var(--dcc-connected)]/35 bg-[var(--dcc-connected)]/10 text-[var(--dcc-text)]'
                    : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)]'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    gatewayOnline ? 'bg-[#22c55e]' : 'bg-[var(--dcc-muted)]'
                  }`}
                />
                <span>{gatewayOnline ? '运行中' : '离线'}</span>
                {health?.listen_mode && <span>· {health.listen_mode}</span>}
              </span>
            </div>
            <p className="text-[12px] text-[var(--dcc-muted)]">
              统一汇聚本机与局域网内全部创作软件的 MCP 工具路由（零硬编码软件假设，与 dcc-mcp-core 协议保持对齐）。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {nativeTauri && (
              <>
                {!gatewayOnline ? (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleLifecycle('start')}
                    className="inline-flex h-[30px] items-center gap-1.5 rounded-full bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-45"
                  >
                    <PlayStreamIcon decorative size={12} />
                    <span>启动网关</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleLifecycle('restart')}
                      className="inline-flex h-[30px] items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] disabled:opacity-45"
                    >
                      <RotateCcw
                        size={12}
                        className={busyAction === 'restart' ? 'animate-spin' : ''}
                      />
                      <span>平滑重启</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleLifecycle('stop')}
                      className="inline-flex h-[30px] items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] text-[var(--dcc-muted)] hover:border-[#ef4444]/40 hover:text-[#ef4444] disabled:opacity-45"
                    >
                      <Square size={11} />
                      <span>停止</span>
                    </button>
                  </>
                )}
              </>
            )}

            <button
              type="button"
              onClick={() => {
                void refreshAll();
                void refreshLiveDccsAndFiles();
              }}
              title="刷新网关与实例健康状态"
              className="grid h-[30px] w-[30px] place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
            >
              <RefreshCw size={12.5} />
            </button>
          </div>
        </div>

        {/* Metrics Strip */}
        <div className="grid gap-2.5 sm:grid-cols-3">
          <div className="rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3.5 py-2.5">
            <div className="text-[11px] text-[var(--dcc-muted)]">监听端点</div>
            <div className="mt-0.5 flex items-center justify-between gap-2">
              <span className="truncate font-mono-tabular text-[12.5px] font-medium text-[var(--dcc-text)]">
                {gatewayEndpoint}
              </span>
              <button
                type="button"
                onClick={() => {
                  setRailView('home');
                  openBrowserTab(
                    `${gatewayEndpoint.replace(/\/$/, '')}/instances`,
                    'Gateway Instances',
                  );
                }}
                title="在右侧内置容器中查看 /instances"
                className="shrink-0 text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
              >
                <ExternalLink size={12} />
              </button>
            </div>
          </div>

          <div className="rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3.5 py-2.5">
            <div className="text-[11px] text-[var(--dcc-muted)]">在线 DCC 实例</div>
            <div className="mt-0.5 font-mono-tabular text-[13px] font-semibold text-[var(--dcc-text)]">
              {instances.length} 个活跃连接
            </div>
          </div>

          <div className="rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3.5 py-2.5">
            <div className="text-[11px] text-[var(--dcc-muted)]">网关内核版本</div>
            <div className="mt-0.5 font-mono-tabular text-[12.5px] font-medium text-[var(--dcc-text)]">
              {health?.version || 'dcc-mcp-core'}
            </div>
          </div>
        </div>

        {/* Gateway Profile Switcher & Logs Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--dcc-divider)] pt-3 text-[12px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11.5px] text-[var(--dcc-muted)]">网关档案:</span>
            {profiles.map((prof) => (
              <button
                key={prof.id}
                type="button"
                onClick={() => void handleSwitchProfile(prof.id)}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono-tabular text-[11px] transition-colors ${
                  prof.active
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                }`}
              >
                {prof.active && <Check size={10.5} className="text-[#22c55e]" />}
                <span>{prof.name}</span>
              </button>
            ))}
            {nativeTauri && (
              <button
                type="button"
                onClick={() => setNewProfileOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-full border border-dashed border-[var(--dcc-card-border)] px-2.5 py-0.5 text-[11px] text-[var(--dcc-muted)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
              >
                <Plus size={11} />
                <span>添加远端网关</span>
              </button>
            )}
          </div>

          {nativeTauri && (
            <button
              type="button"
              onClick={() => void handleToggleLogs()}
              className="inline-flex items-center gap-1 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
            >
              <Terminal size={12} />
              <span>{logsOpen ? '收起网关日志' : '查看网关日志'}</span>
              {logsOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
          )}
        </div>

        {newProfileOpen && (
          <form
            onSubmit={(e) => void handleRegisterProfile(e)}
            className="grid gap-2 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3 sm:grid-cols-[160px_1fr_auto]"
          >
            <input
              value={newProfileName}
              onChange={(e) => setNewProfileName(e.target.value)}
              placeholder="档案名称 (如 RenderNode)"
              className="h-[32px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[12px] text-[var(--dcc-text)]"
            />
            <input
              value={newProfileUrl}
              onChange={(e) => setNewProfileUrl(e.target.value)}
              placeholder="http://192.168.1.50:9765"
              className="h-[32px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
            />
            <button
              type="submit"
              className="h-[32px] rounded-[7px] bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)]"
            >
              注册档案
            </button>
          </form>
        )}

        {logsOpen && (
          <div className="max-h-[180px] overflow-y-auto rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-code-block)] p-3 font-mono-tabular text-[11px] leading-[1.55] text-[var(--dcc-secondary)]">
            {logs.length === 0 ? (
              <div className="text-[var(--dcc-muted)]">暂无网关进程输出日志（inproc 内嵌模式零独立子进程开销）</div>
            ) : (
              logs.slice(-40).map((entry, idx) => (
                <div key={`${entry.timestamp}-${idx}`} className="truncate">
                  <span className="mr-2 text-[var(--dcc-muted)]">[{entry.stream}]</span>
                  <span>{entry.message}</span>
                </div>
              ))
            )}
          </div>
        )}
      </section>

      {/* 2. Live Registered DCC Instances & Local DCC Bridge Provisioning */}
      <section className="space-y-3.5 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4 sm:p-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <LayersIcon decorative size={15} className="text-[var(--dcc-secondary)]" />
            <h3 className="text-[14px] font-semibold text-[var(--dcc-text)]">
              创作软件实例与 DCC 桥接状态
            </h3>
          </div>
          <span className="font-mono-tabular text-[11.5px] text-[var(--dcc-muted)]">
            在线 {instances.length} · 本机已识别 {dccInstalls.filter((d) => d.installed).length}
          </span>
        </div>

        {instances.length > 0 ? (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {instances.map((inst) => (
              <div
                key={inst.id}
                className="flex items-center justify-between gap-2.5 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <DccBrandLogo dccApp={normalizeDccKey(inst.dccApp)} size={18} />
                  <div className="min-w-0">
                    <div className="truncate text-[12.5px] font-semibold text-[var(--dcc-text)]">
                      {inst.name}
                    </div>
                    <div className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                      {inst.protocol} · {inst.scene || 'connected'}
                    </div>
                  </div>
                </div>
                <span className="h-2 w-2 shrink-0 rounded-full bg-[#22c55e]" title="在线" />
              </div>
            ))}
          </div>
        ) : (
          <div className="rounded-[11px] border border-dashed border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-4 py-3 text-[12px] text-[var(--dcc-muted)]">
            当前暂无活跃连接的 DCC 实例。启动已安装 DCC-MCP 插件的创作软件后会自动注册到网关。
          </div>
        )}

        {dccInstalls.filter((d) => d.installed).length > 0 && (
          <div className="space-y-2 border-t border-[var(--dcc-divider)] pt-3">
            <div className="text-[11.5px] font-medium text-[var(--dcc-muted)]">
              本机已安装的 DCC 软件桥接插件管理
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {dccInstalls
                .filter((d) => d.installed)
                .map((dcc) => (
                  <div
                    key={dcc.id}
                    className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <DccBrandLogo dccApp={normalizeDccKey(dcc.id)} size={16} />
                      <div className="min-w-0">
                        <div className="truncate text-[12.5px] font-medium text-[var(--dcc-text)]">
                          {dcc.app_name} {dcc.version}
                        </div>
                        <div className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                          {dcc.protocol}
                        </div>
                      </div>
                    </div>

                    {dcc.bridge_supported && (
                      <button
                        type="button"
                        disabled={busyAction === `dcc:${dcc.id}`}
                        onClick={() => void handleInstallBridge(dcc)}
                        className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          dcc.bridge_installed
                            ? 'border-[var(--dcc-connected)]/35 bg-[var(--dcc-connected)]/10 text-[var(--dcc-text)]'
                            : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]'
                        }`}
                      >
                        {dcc.bridge_installed ? '桥接已就绪' : '安装桥接'}
                      </button>
                    )}
                  </div>
                ))}
            </div>
          </div>
        )}
      </section>

      {/* 3. Backup-First Local AI Agent Provisioning (`AGENTS.md` rule: backup-first `.bak`) */}
      {!compact && agents.length > 0 && (
        <section className="space-y-3 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cpu size={15} className="text-[var(--dcc-secondary)]" />
              <h3 className="text-[14px] font-semibold text-[var(--dcc-text)]">
                本机外部 AI 客户端一键接入 (Backup-First)
              </h3>
            </div>
            <span className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
              <ShieldCheck size={12.5} className="text-[#22c55e]" />
              <span>自动备份 .bak · 关闭仅清理自有条目</span>
            </span>
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            {agents.map((ag) => (
              <div
                key={ag.id}
                className="flex items-center justify-between gap-3 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[13px] font-semibold text-[var(--dcc-text)]">
                      {ag.display_name}
                    </span>
                    {ag.version && (
                      <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                        {ag.version}
                      </span>
                    )}
                  </div>
                  <div className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                    {ag.config_path || (ag.installed ? '本机已安装' : '未检测到可执行文件')}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={!ag.installed || busyAction === `agent:${ag.id}`}
                  onClick={() => void handleProvisionAgent(ag, !ag.connected)}
                  className={`shrink-0 rounded-full border px-3 py-1 text-[11.5px] font-medium transition-colors disabled:opacity-40 ${
                    ag.connected
                      ? 'border-[var(--dcc-connected)]/35 bg-[var(--dcc-connected)]/10 text-[var(--dcc-text)]'
                      : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {ag.connected ? '已接入网关' : '接入网关'}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 4. Live Gateway Tool Discovery */}
      <section className="space-y-3 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wrench size={14.5} className="text-[var(--dcc-secondary)]" />
            <h3 className="text-[14px] font-semibold text-[var(--dcc-text)]">
              网关已注册工具检索
            </h3>
          </div>

          <form onSubmit={(e) => void handleSearchTools(e)} className="flex items-center gap-1.5">
            <div className="flex h-[30px] w-[220px] items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3">
              <Search size={12.5} className="shrink-0 text-[var(--dcc-muted)]" />
              <input
                value={toolQuery}
                onChange={(e) => setToolQuery(e.target.value)}
                placeholder="搜索 DCC 工具或动作…"
                className="w-full bg-transparent text-[12px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)]"
              />
            </div>
            <button
              type="submit"
              className="h-[30px] rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
            >
              检索
            </button>
          </form>
        </div>

        {toolHits.length === 0 ? (
          <div className="flex items-center justify-between rounded-[10px] bg-[var(--dcc-canvas)] px-3.5 py-2.5 text-[12px] text-[var(--dcc-muted)]">
            <span>当创作软件接入网关后，可在此实时检索并测试全部工具契约。</span>
            <button
              type="button"
              onClick={() => {
                setRailView('home');
                void sendPrompt('通过 DCC-MCP 网关检查当前在线创作软件与可用工具清单');
              }}
              className="inline-flex items-center gap-1 text-[var(--dcc-link)] hover:underline"
            >
              <Activity size={12} />
              <span>让智能体巡检</span>
            </button>
          </div>
        ) : (
          <div className="grid max-h-[210px] gap-1.5 overflow-y-auto sm:grid-cols-2">
            {toolHits.slice(0, 12).map((hit) => (
              <div
                key={`${hit.dcc_type}:${hit.slug}`}
                className="flex items-start justify-between gap-2 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="truncate font-mono-tabular text-[12px] font-medium text-[var(--dcc-text)]">
                    {hit.slug}
                  </div>
                  {hit.description && (
                    <div className="line-clamp-1 text-[11px] text-[var(--dcc-muted)]">
                      {hit.description}
                    </div>
                  )}
                </div>
                <span className="shrink-0 rounded bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[10px] uppercase text-[var(--dcc-secondary)]">
                  {hit.dcc_type}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
