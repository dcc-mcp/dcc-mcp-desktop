import { useEffect, useState } from 'react';
import {
  ArrowUpCircle,
  CheckCircle2,
  Loader2,
  PackageCheck,
  RefreshCw,
} from 'lucide-react';
import {
  checkEcosystemUpdatesNow,
  fetchEcosystemComponents,
  updateEcosystemPolicy,
  upgradeEcosystemComponent,
} from '../../../api/ecosystemClient';
import { useDesktopUpdaterStore } from '../../../services/desktopUpdater';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type {
  EcosystemComponentCard,
  EcosystemUpdatePolicy,
} from '../../../types/ecosystem';

/**
 * Desktop Settings Unified Ecosystem Version & Auto-Updater Panel:
 * Displays real installed versions, binary provenance, update method, and
 * background auto-upgrade toggles (global + per-component) for:
 * - `dcc-mcp` (Core CLI & Gateway)
 * - `dcc-cua` (Exact-Window UI & Computer-Use Engine)
 * - `agent-buddy` (Cross-Host Companion Overlay Daemon)
 * - `cuemesh` (Personal Agent Multi-Lane Scheduler & Memory Kernel)
 * - `dcc-mcp-desktop` (Tauri v2 Desktop Control Plane)
 */
export function EcosystemVersionsCard() {
  const { showToast } = useWorkbenchStore();
  const [policy, setPolicy] = useState<EcosystemUpdatePolicy>({
    auto_upgrade_enabled: true,
    channel: 'stable',
    check_interval_minutes: 60,
    component_auto_upgrade: {},
  });
  const [components, setComponents] = useState<EcosystemComponentCard[]>([]);
  const [checking, setChecking] = useState(false);
  const [upgradingId, setUpgradingId] = useState<string | null>(null);

  useEffect(() => {
    void fetchEcosystemComponents()
      .then((snap) => {
        setPolicy(snap.policy);
        setComponents(snap.components);
      })
      .catch(() => undefined);
  }, []);

  const handleToggleGlobalAuto = async (enabled: boolean) => {
    try {
      useDesktopUpdaterStore.getState().setAutoUpdateEnabled(enabled);
      const snap = await updateEcosystemPolicy({ auto_upgrade_enabled: enabled });
      setPolicy(snap.policy);
      setComponents(snap.components);
      showToast(enabled ? '已开启全生态组件后台自动静默升级' : '已关闭后台自动升级（仅手动触发）');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新自动升级策略失败');
    }
  };

  const handleChannelChange = async (channel: 'stable' | 'nightly') => {
    try {
      void useDesktopUpdaterStore.getState().setChannel(channel);
      const snap = await updateEcosystemPolicy({ channel });
      setPolicy(snap.policy);
      setComponents(snap.components);
      showToast(`已切换更新通道至 ${channel === 'stable' ? 'Stable 正式版' : 'Nightly 预览版'}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '切换通道失败');
    }
  };

  const handleToggleComponentAuto = async (componentId: string, enabled: boolean) => {
    try {
      if (componentId === 'dcc-mcp-desktop' || componentId === 'desktop') {
        useDesktopUpdaterStore.getState().setAutoUpdateEnabled(enabled);
      }
      const snap = await updateEcosystemPolicy({
        component_id: componentId,
        component_auto_upgrade: enabled,
      });
      setPolicy(snap.policy);
      setComponents(snap.components);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新组件策略失败');
    }
  };

  const handleCheckNow = async () => {
    setChecking(true);
    try {
      void useDesktopUpdaterStore.getState().checkForUpdate({ silentAutoInstall: false });
      const snap = await checkEcosystemUpdatesNow();
      setPolicy(snap.policy);
      setComponents(snap.components);
      const count = snap.components.filter((c) => c.update_available).length;
      showToast(count > 0 ? `检测到 ${count} 个组件有新版本可升级` : '所有核心生态组件均已是最新版本');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '检查版本更新失败');
    } finally {
      setChecking(false);
    }
  };

  const handleUpgradeComponent = async (comp: EcosystemComponentCard) => {
    setUpgradingId(comp.id);
    try {
      if (comp.id === 'dcc-mcp-desktop' || comp.id === 'desktop') {
        const updater = useDesktopUpdaterStore.getState();
        await updater.checkForUpdate({ silentAutoInstall: false });
        if (useDesktopUpdaterStore.getState().phase === 'available') {
          await useDesktopUpdaterStore.getState().installUpdate({ restartAfterInstall: true });
          return;
        }
      }
      const res = await upgradeEcosystemComponent(comp.id);
      setPolicy(res.policy);
      setComponents(res.components);
      showToast(res.message || `${comp.name} 升级校验已完成`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : `${comp.name} 升级失败`);
    } finally {
      setUpgradingId(null);
    }
  };

  return (
    <section className="space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--dcc-text)]">
            <PackageCheck size={15} className="text-[var(--dcc-secondary)]" />
            <span>生态核心组件版本与后台自动升级</span>
          </h2>
          <p className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">
            统一管理 `dcc-mcp`、`dcc-cua`、`agent-buddy`、`cuemesh` 与桌面客户端版本；支持开启后台静默升级或随时关闭锁定当前版本。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-0.5 text-[11px]">
            {(['stable', 'nightly'] as const).map((ch) => (
              <button
                key={ch}
                type="button"
                onClick={() => void handleChannelChange(ch)}
                className={`rounded-[6px] px-2.5 py-1 transition-colors ${
                  policy.channel === ch
                    ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]'
                }`}
              >
                {ch === 'stable' ? 'Stable' : 'Nightly'}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={checking}
            onClick={() => void handleCheckNow()}
            className="inline-flex h-[30px] items-center gap-1.5 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[11.5px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)] disabled:opacity-50"
          >
            <RefreshCw size={12} className={checking ? 'animate-spin' : ''} />
            <span>{checking ? '正在检查…' : '检查更新'}</span>
          </button>
        </div>
      </div>

      {/* Global Background Auto-Upgrade Master Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3.5 py-2.5">
        <div className="space-y-0.5">
          <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">
            自动后台静默升级 (Auto Background Upgrade)
          </div>
          <div className="text-[11px] text-[var(--dcc-muted)]">
            {policy.auto_upgrade_enabled
              ? `已开启 · 每 ${policy.check_interval_minutes} 分钟在空闲后台静默检查并热更新已授权组件`
              : '已关闭 · 所有组件版本已锁定，仅在您手动点击「立即升级」时更新'}
            {policy.last_checked_at
              ? ` · 上次检查 ${new Date(policy.last_checked_at).toLocaleTimeString()}`
              : ''}
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={policy.auto_upgrade_enabled}
          onClick={() => void handleToggleGlobalAuto(!policy.auto_upgrade_enabled)}
          className={`relative inline-flex h-[24px] w-[44px] shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
            policy.auto_upgrade_enabled
              ? 'border-[#22c55e]/50 bg-[#22c55e]/25'
              : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)]'
          }`}
        >
          <span
            className={`inline-block h-[18px] w-[18px] transform rounded-full transition-transform ${
              policy.auto_upgrade_enabled
                ? 'translate-x-[21px] bg-[#22c55e]'
                : 'translate-x-[3px] bg-[var(--dcc-muted)]'
            }`}
          />
        </button>
      </div>

      {/* 5 Core Ecosystem Component Rows */}
      <div className="divide-y divide-[var(--dcc-divider)] overflow-hidden rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)]">
        {components.map((comp) => {
          const isBusy = upgradingId === comp.id;
          return (
            <div
              key={comp.id}
              className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 text-[12px]"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="text-[13px] text-[var(--dcc-text)]">{comp.name}</strong>
                  <code className="rounded bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[11px] text-[var(--dcc-text)]">
                    {comp.installed_version ? `v${comp.installed_version}` : '未安装'}
                  </code>
                  {comp.update_available && comp.latest_version ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#38bdf8]/15 px-2 py-0.5 font-mono-tabular text-[10.5px] font-medium text-[#38bdf8]">
                      <ArrowUpCircle size={11} />
                      <span>可升级至 v{comp.latest_version}</span>
                    </span>
                  ) : comp.installed_version ? (
                    <span className="inline-flex items-center gap-1 font-mono-tabular text-[10.5px] text-[#22c55e]">
                      <CheckCircle2 size={11} />
                      <span>最新</span>
                    </span>
                  ) : null}
                  <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                    · {comp.managed_by}
                  </span>
                </div>

                <div className="text-[11.5px] text-[var(--dcc-muted)]">{comp.role_desc}</div>

                <div className="flex flex-wrap items-center gap-3 font-mono-tabular text-[10.5px] text-[var(--dcc-subtle)]">
                  <span>升级方式: {comp.upgrade_method}</span>
                  {comp.installed_path && (
                    <span className="max-w-[340px] truncate" title={comp.installed_path}>
                      路径: {comp.installed_path}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2.5">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--dcc-secondary)]">
                  <input
                    type="checkbox"
                    disabled={!policy.auto_upgrade_enabled}
                    checked={policy.auto_upgrade_enabled && comp.auto_upgrade}
                    onChange={(e) => void handleToggleComponentAuto(comp.id, e.target.checked)}
                    className="accent-[var(--dcc-text)] disabled:opacity-40"
                  />
                  <span>自动升级</span>
                </label>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleUpgradeComponent(comp)}
                  className="inline-flex h-[28px] items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)] disabled:opacity-50"
                >
                  {isBusy ? (
                    <Loader2 size={11.5} className="animate-spin" />
                  ) : (
                    <ArrowUpCircle size={12} />
                  )}
                  <span>{comp.installed_version ? '检查/升级' : '安装组件'}</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
