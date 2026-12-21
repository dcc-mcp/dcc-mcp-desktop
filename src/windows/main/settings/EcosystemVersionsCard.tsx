import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  Loader2,
  PackageCheck,
  RefreshCw,
} from 'lucide-react';
import {
  checkEcosystemUpdatesNow,
  EcosystemRefreshError,
  refreshEcosystemIfDue,
  subscribeEcosystemUpdates,
  updateEcosystemPolicy,
  upgradeEcosystemComponent,
} from '../../../api/ecosystemClient';
import { isTauriRuntime } from '../../../api/workbenchCommands';
import {
  buildEcosystemRefreshDiagnostic,
  formatEcosystemDiagnosticToast,
  type EcosystemDiagnosticOperation,
} from '../../../lib/ecosystemDiagnostics';
import { useDesktopUpdaterStore } from '../../../services/desktopUpdater';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type {
  EcosystemComponentCard,
  EcosystemUpdatePolicy,
} from '../../../types/ecosystem';

/**
 * Desktop Settings Unified Ecosystem Version & Auto-Updater Panel:
 * Displays real installed versions, latest official releases, binary provenance,
 * and verified per-component or batch upgrades for:
 * - `dcc-mcp` (Core CLI & Gateway)
 * - `dcc-cua` (Exact-Window UI & Computer-Use Engine)
 * - `agent-buddy` (Cross-Host Companion Overlay Daemon)
 * - `cuemesh` (Personal Agent Multi-Lane Scheduler & Memory Kernel)
 * - `dcc-mcp-desktop` (Tauri v2 Desktop Control Plane)
 */
function componentName({ id, name }: EcosystemComponentCard) {
  if (id === 'dcc-mcp-desktop' || id === 'desktop') return 'DCC Buddy';
  if (id === 'agent-buddy' || id === 'dcc-buddy') return 'Agent Buddy';
  if (id === 'stagecut-skills') return 'StageCut & Skills';
  return name;
}

function hotUpdateTierBadgeKey(comp: EcosystemComponentCard): string {
  if (comp.hot_update_tier === 'zero_restart_skill' || comp.id === 'stagecut-skills') {
    return 'proactive.updates.tierZeroRestart';
  }
  if (comp.hot_update_tier === 'desktop_client' || comp.id === 'dcc-mcp-desktop' || comp.id === 'desktop') {
    return 'proactive.updates.tierDesktopClient';
  }
  return 'proactive.updates.tierAtomicSidecar';
}


export function EcosystemVersionsCard() {
  const { t } = useTranslation();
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
  const [upgradingAll, setUpgradingAll] = useState(false);
  const [componentNotes, setComponentNotes] = useState<
    Record<string, { kind: 'ok' | 'error'; text: string }>
  >({});
  const autoCheck = useDesktopUpdaterStore((state) => state.autoCheckEnabled);

  const updatableComponents = useMemo(
    () =>
      components.filter(
        (c) => c.id !== 'dcc-mcp-desktop' && c.id !== 'desktop' && c.update_available,
      ),
    [components],
  );

  const reportDiagnostic = (operation: EcosystemDiagnosticOperation, cause?: unknown) => {
    const diagnostic = buildEcosystemRefreshDiagnostic({
      operation,
      isTauri: isTauriRuntime(),
      components,
      cause,
      fallbackSummary: t('desktopUpdate.ecosystemError'),
      recoveryAction: t('desktopUpdate.ecosystemCheckRecovery'),
    });
    showToast(formatEcosystemDiagnosticToast(diagnostic));
  };

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = subscribeEcosystemUpdates((snapshot) => {
      setPolicy(snapshot.policy);
      setComponents(snapshot.components);
    });
    setChecking(true);
    // `refreshEcosystemIfDue` reports the operation it actually executed on
    // failure; do not guess from default policy before the bridge is read.
    void refreshEcosystemIfDue(autoCheck)
      .catch((cause: unknown) => {
        if (!cancelled) {
          const operation = cause instanceof EcosystemRefreshError
            ? cause.operation
            : 'fetch_components';
          showToast(formatEcosystemDiagnosticToast(buildEcosystemRefreshDiagnostic({
            operation,
            isTauri: isTauriRuntime(),
            cause: cause instanceof EcosystemRefreshError ? cause.cause : cause,
            fallbackSummary: t('desktopUpdate.ecosystemError'),
            recoveryAction: t('desktopUpdate.ecosystemCheckRecovery'),
          })));
        }
      })
      .finally(() => { if (!cancelled) setChecking(false); });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [autoCheck, showToast, t]);

  const handleToggleGlobalAuto = async (enabled: boolean) => {
    try {
      const snap = await updateEcosystemPolicy({ auto_upgrade_enabled: enabled });
      setPolicy(snap.policy);
      setComponents(snap.components);
      showToast(enabled ? '已开启全生态组件后台自动静默升级' : '已关闭后台自动升级（仅手动触发）');
    } catch (cause) {
      reportDiagnostic('update_policy', cause);
    }
  };

  const handleChannelChange = async (channel: 'stable' | 'nightly') => {
    let policyUpdated = false;
    try {
      const snap = await updateEcosystemPolicy({ channel });
      policyUpdated = true;
      setPolicy(snap.policy);
      setComponents(snap.components);
      setComponentNotes({});
      if (autoCheck) await checkEcosystemUpdatesNow(channel);
      showToast(`已切换更新通道至 ${channel === 'stable' ? 'Stable 正式版' : 'Nightly 预览版'}`);
    } catch (cause) {
      // A policy PUT that succeeded followed by a failed update check is a
      // check_updates failure, not a policy failure.
      reportDiagnostic(policyUpdated && autoCheck ? 'check_updates' : 'update_policy', cause);
    }
  };

  const handleToggleComponentAuto = async (componentId: string, enabled: boolean) => {
    try {
      const snap = await updateEcosystemPolicy({
        component_id: componentId,
        component_auto_upgrade: enabled,
      });
      setPolicy(snap.policy);
      setComponents(snap.components);
    } catch (cause) {
      reportDiagnostic('update_policy', cause);
    }
  };

  const handleCheckNow = async () => {
    setChecking(true);
    setComponentNotes({});
    try {
      void useDesktopUpdaterStore.getState().checkForUpdate({ silentAutoInstall: false });
      const snap = await checkEcosystemUpdatesNow(policy.channel);
      setPolicy(snap.policy);
      setComponents(snap.components);
      const count = snap.components.filter((c) => c.update_available).length;
      const errCount = Object.keys(snap.check_errors ?? {}).length;
      if (count > 0) {
        showToast(`检测到 ${count} 个组件有新版本可升级`);
      } else if (errCount > 0) {
        const diagnostic = buildEcosystemRefreshDiagnostic({
          operation: 'check_updates',
          isTauri: isTauriRuntime(),
          components: snap.components,
          fallbackSummary: t('desktopUpdate.ecosystemError'),
          recoveryAction: t('desktopUpdate.ecosystemCheckRecovery'),
        });
        showToast(formatEcosystemDiagnosticToast(diagnostic));
      } else {
        showToast('已检查的组件没有可用更新');
      }
    } catch (cause) {
      reportDiagnostic('check_updates', cause);
    } finally {
      setChecking(false);
    }
  };

  const handleUpgradeComponent = async (comp: EcosystemComponentCard) => {
    setUpgradingId(comp.id);
    setComponentNotes((prev) => {
      const next = { ...prev };
      delete next[comp.id];
      return next;
    });
    try {
      const res = await upgradeEcosystemComponent(comp.id, policy.channel, comp.latest_version);
      setPolicy(res.policy);
      setComponents(res.components);
      const label = componentName(comp);
      const noteText =
        res.message ||
        (res.upgraded && res.installed_version
          ? t('desktopUpdate.ecosystemUpgradedToast', {
              name: label,
              version: res.installed_version,
            })
          : t('desktopUpdate.ecosystemAlreadyLatestToast', { name: label }));
      setComponentNotes((prev) => ({
        ...prev,
        [comp.id]: {
          kind: 'ok',
          text: noteText,
        },
      }));
      showToast(res.restart_required && !res.restarted
        ? `${label} · ${t('desktopUpdate.ecosystemRestartHint')}` : noteText);
    } catch (cause) {
      const errMsg = cause instanceof Error ? cause.message : t('desktopUpdate.ecosystemError');
      setComponentNotes((prev) => ({
        ...prev,
        [comp.id]: { kind: 'error', text: errMsg },
      }));
      showToast(`${componentName(comp)}: ${errMsg}`);
    } finally {
      setUpgradingId(null);
    }
  };

  const handleUpgradeAll = async () => {
    if (upgradingAll || updatableComponents.length === 0) return;
    setUpgradingAll(true);
    let upgradedCount = 0;
    let failedCount = 0;
    const pending: string[] = [];
    try {
      for (const comp of updatableComponents) {
        setUpgradingId(comp.id);
        try {
          const res = await upgradeEcosystemComponent(comp.id, policy.channel, comp.latest_version);
          setPolicy(res.policy);
          setComponents(res.components);
          if (res.restart_required && !res.restarted) pending.push(componentName(comp));
          else if (res.upgraded) upgradedCount += 1;
          setComponentNotes((prev) => ({
            ...prev,
            [comp.id]: {
              kind: 'ok',
              text:
                res.message ||
                t('desktopUpdate.ecosystemUpgradedToast', {
                  name: componentName(comp),
                  version: res.installed_version ?? comp.latest_version ?? '',
                }),
            },
          }));
        } catch (cause) {
          failedCount += 1;
          const errMsg = cause instanceof Error ? cause.message : t('desktopUpdate.ecosystemError');
          setComponentNotes((prev) => ({
            ...prev,
            [comp.id]: { kind: 'error', text: errMsg },
          }));
        }
      }
      showToast([
        `已完成 ${upgradedCount} 项更新`,
        failedCount && `${failedCount} 项失败`,
        pending.length && `${pending.join('、')} · ${t('desktopUpdate.ecosystemRestartHint')}`,
      ].filter(Boolean).join('。'));
    } finally {
      setUpgradingId(null);
      setUpgradingAll(false);
    }
  };

  return (
    <section className="space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--dcc-text)]">
            <PackageCheck size={15} className="shrink-0 text-[var(--dcc-secondary)]" />
            <span>生态核心组件版本与后台自动升级</span>
          </h2>
          <p className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">
            {t('desktopUpdate.ecosystemScope')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-0.5 text-[11px]">
            {(['stable', 'nightly'] as const).map((ch) => (
              <button
                key={ch}
                type="button"
                disabled={checking || upgradingAll || upgradingId !== null}
                onClick={() => void handleChannelChange(ch)}
                className={`whitespace-nowrap shrink-0 rounded-[6px] px-2.5 py-1 transition-colors ${
                  policy.channel === ch
                    ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]'
                }`}
              >
                {ch === 'stable' ? 'Stable' : 'Nightly'}
              </button>
            ))}
          </div>

          {updatableComponents.length > 0 && (
            <button
              type="button"
              disabled={checking || upgradingAll || upgradingId !== null}
              onClick={() => void handleUpgradeAll()}
              className="inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[color-mix(in_srgb,var(--dcc-running)_45%,transparent)] bg-[color-mix(in_srgb,var(--dcc-running)_14%,transparent)] px-3 text-[11.5px] font-medium text-[var(--dcc-running)] hover:bg-[color-mix(in_srgb,var(--dcc-running)_22%,transparent)] disabled:opacity-50"
            >
              {upgradingAll ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <ArrowUpCircle size={12} />
              )}
              <span>
                {upgradingAll
                  ? t('desktopUpdate.ecosystemUpgradingAll')
                  : t('desktopUpdate.ecosystemUpdateAll', { count: updatableComponents.length })}
              </span>
            </button>
          )}

          <button
            type="button"
            disabled={checking || upgradingAll || upgradingId !== null}
            onClick={() => void handleCheckNow()}
            className="inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[11.5px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)] disabled:opacity-50"
          >
            <RefreshCw size={12} className={checking ? 'animate-spin' : ''} />
            <span>{checking ? '正在检查…' : t('desktopUpdate.ecosystemRetry')}</span>
          </button>
        </div>
      </div>

      {/* Global Background Auto-Upgrade Master Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3.5 py-2.5">
        <div className="min-w-0 space-y-0.5">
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
              ? 'border-[color-mix(in_srgb,var(--dcc-connected)_50%,transparent)] bg-[color-mix(in_srgb,var(--dcc-connected)_25%,transparent)]'
              : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)]'
          }`}
        >
          <span
            className={`inline-block h-[18px] w-[18px] transform rounded-full transition-transform ${
              policy.auto_upgrade_enabled
                ? 'translate-x-[21px] bg-[var(--dcc-connected)]'
                : 'translate-x-[3px] bg-[var(--dcc-muted)]'
            }`}
          />
        </button>
      </div>

      {/* 3-Tier Hot-Update Strategy Strip */}
      <div
        data-testid="ecosystem-hot-update-tiers"
        className="grid gap-2 sm:grid-cols-3"
      >
        {(
          [
            {
              title: t('proactive.updates.tierZeroRestart'),
              desc: t('proactive.updates.tierZeroRestartDesc'),
            },
            {
              title: t('proactive.updates.tierAtomicSidecar'),
              desc: t('proactive.updates.tierAtomicSidecarDesc'),
            },
            {
              title: t('proactive.updates.tierDesktopClient'),
              desc: t('proactive.updates.tierDesktopClientDesc'),
            },
          ] as const
        ).map((tier) => (
          <div
            key={tier.title}
            className="rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2"
          >
            <div className="text-[11.5px] font-semibold text-[var(--dcc-text)]">{tier.title}</div>
            <div className="mt-0.5 text-[10.5px] leading-[1.45] text-[var(--dcc-muted)]">
              {tier.desc}
            </div>
          </div>
        ))}
      </div>

      {/* Core Ecosystem Component Rows */}
      <div className="divide-y divide-[var(--dcc-divider)] overflow-hidden rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)]">
        {components.map((comp) => {
          const isBusy = upgradingId === comp.id;
          const isDesktop = comp.id === 'dcc-mcp-desktop' || comp.id === 'desktop';
          const note = componentNotes[comp.id];
          return (
            <div
              key={comp.id}
              className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 text-[12px]"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="text-[13px] text-[var(--dcc-text)]">{componentName(comp)}</strong>
                  <span className="rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-1.5 py-[1px] font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
                    {t(hotUpdateTierBadgeKey(comp))}
                  </span>
                  <code className="rounded bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[11px] text-[var(--dcc-text)]">
                    {comp.installed_version ? `v${comp.installed_version}` : comp.check_error || checking ? '—' : '未安装'}
                  </code>
                  {isDesktop ? null : comp.update_available && comp.latest_version ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--dcc-running)_16%,transparent)] px-2 py-0.5 font-mono-tabular text-[10.5px] font-medium text-[var(--dcc-running)]">
                      <ArrowUpCircle size={11} />
                      <span>可升级至 v{comp.latest_version}</span>
                    </span>
                  ) : comp.restart_required ? null : comp.installed_version && comp.latest_version && !comp.check_error ? (
                    <span className="inline-flex items-center gap-1 font-mono-tabular text-[10.5px] text-[var(--dcc-connected)]">
                      <CheckCircle2 size={11} />
                      <span>{t('desktopUpdate.ecosystemUpToDate')}</span>
                    </span>
                  ) : comp.status === 'verified' ? (
                    <span className="text-[10.5px] text-[var(--dcc-connected)]">{t('desktopUpdate.ecosystemVerified')}</span>
                  ) : comp.installed_version ? (
                    <span className="inline-flex items-center gap-1 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                      <span>{t('desktopUpdate.ecosystemUnchecked')}</span>
                    </span>
                  ) : null}
                  <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                    · {comp.managed_by}
                  </span>
                </div>

                <div className="text-[11.5px] text-[var(--dcc-muted)]">{comp.role_desc}</div>
                {comp.restart_required && (
                  <div className="text-[11px] text-[var(--dcc-warning)]">{t('desktopUpdate.ecosystemRestartHint')}</div>
                )}

                <div className="flex flex-wrap items-center gap-3 font-mono-tabular text-[10.5px] text-[var(--dcc-subtle)]">
                  <span>升级方式: {comp.upgrade_method}</span>
                  {comp.installed_path && (
                    <span className="min-w-0 max-w-[340px] truncate" title={comp.installed_path}>
                      路径: {comp.installed_path}
                    </span>
                  )}
                </div>

                {(comp.check_error || comp.publication_note) && !note && (
                  <div className="flex items-center gap-1 text-[11px] text-[var(--dcc-warning)]">
                    <AlertTriangle size={11} className="shrink-0" />
                    <span className="min-w-0 break-words" title={comp.check_error || comp.publication_note || undefined}>
                      {comp.check_error || comp.publication_note}
                    </span>
                  </div>
                )}

                {note && (!comp.restart_required || note.kind === 'error') && (
                  <div
                    className={`flex items-center gap-1 text-[11px] ${
                      note.kind === 'error'
                        ? 'text-[var(--dcc-failed)]'
                        : 'text-[var(--dcc-connected)]'
                    }`}
                  >
                    {note.kind === 'error' ? (
                      <AlertTriangle size={11} className="shrink-0" />
                    ) : (
                      <CheckCircle2 size={11} className="shrink-0" />
                    )}
                    <span className="min-w-0 break-all">{note.text}</span>
                  </div>
                )}
              </div>

              {isDesktop ? (
                <a
                  href="#desktop-updates"
                  className="inline-flex min-h-8 shrink-0 items-center whitespace-nowrap rounded px-2 text-[11.5px] font-medium text-[var(--dcc-secondary)] underline underline-offset-2 hover:text-[var(--dcc-text)]"
                >
                  {t('desktopUpdate.manageDesktop')}
                </a>
              ) : (
                <div className="flex shrink-0 items-center gap-2.5">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-[11px] text-[var(--dcc-secondary)]">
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
                    disabled={checking || upgradingId !== null || upgradingAll}
                    onClick={() => void handleUpgradeComponent(comp)}
                    className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)] disabled:opacity-50"
                  >
                    {isBusy ? (
                      <Loader2 size={11.5} className="animate-spin" />
                    ) : (
                      <ArrowUpCircle size={12} />
                    )}
                    <span>
                      {isBusy
                        ? '升级中…'
                        : comp.update_available
                          ? '立即升级'
                          : comp.installed_version
                            ? '检查/升级'
                            : '安装组件'}
                    </span>
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
