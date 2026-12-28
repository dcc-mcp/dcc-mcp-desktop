import { useCallback, useEffect, useMemo, useState } from 'react';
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
  normalizeEcosystemComponentId,
  refreshEcosystemIfDue,
  subscribeEcosystemUpdates,
  updateEcosystemPolicy,
  upgradeEcosystemComponent,
} from '../../../api/ecosystemClient';
import { checkReceipt, CheckReasonLabel, EcosystemCheckNotice } from '../../../components/updater/EcosystemCheckNotice';
import {
  ecosystemComponentName as componentName,
  formatEcosystemDiagnosticToast,
  installationDetails,
  isConfirmedCurrent,
  type EcosystemRefreshDiagnostic,
} from '../../../lib/ecosystemDiagnostics';
import { useDesktopUpdaterStore } from '../../../services/desktopUpdater';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type {
  EcosystemComponentCard,
  EcosystemComponentsSnapshot,
  EcosystemUpgradeResult,
  EcosystemUpdatePolicy,
} from '../../../types/ecosystem';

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
  const [diagnostic, setDiagnostic] = useState<EcosystemRefreshDiagnostic | null>(null);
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

  const receive = useCallback((snapshot: EcosystemComponentsSnapshot, explicitCheck = false) => {
    setPolicy(snapshot.policy);
    setComponents(snapshot.components);
    const receipt = checkReceipt(t, { components: snapshot.components, checkErrors: snapshot.check_errors });
    const noResult = explicitCheck && !snapshot.components.some(item => item.latest_version || item.status === 'verified');
    const failure = receipt.failedComponents.length || noResult ? receipt : null;
    setDiagnostic(failure);
    return failure;
  }, [t]);

  const failedRequest = useCallback((cause: unknown, operation: 'check_updates' | 'fetch_components' | 'update_policy') => {
    const failure = checkReceipt(t, { operation, cause });
    // The native checker can publish component receipts before rejecting the overall read.
    setDiagnostic(previous => previous?.failedComponents.length
      ? { ...failure, failedComponents: previous.failedComponents }
      : failure);
    showToast(formatEcosystemDiagnosticToast(failure));
  }, [showToast, t]);

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = subscribeEcosystemUpdates(snapshot => {
      if (!cancelled) receive(snapshot);
    });
    setChecking(true);
    void refreshEcosystemIfDue(autoCheck)
      .catch((cause: unknown) => {
        if (cancelled) return;
        if (cause instanceof EcosystemRefreshError) failedRequest(cause.cause, cause.operation);
        else failedRequest(cause, 'fetch_components');
      })
      .finally(() => { if (!cancelled) setChecking(false); });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [autoCheck, failedRequest, receive]);

  const handleToggleGlobalAuto = async (enabled: boolean) => {
    try {
      const snap = await updateEcosystemPolicy({ auto_upgrade_enabled: enabled });
      receive(snap);
      showToast(t(enabled ? 'desktopUpdate.componentCheck.autoOn' : 'desktopUpdate.componentCheck.autoOff'));
    } catch (cause) {
      failedRequest(cause, 'update_policy');
    }
  };

  const handleChannelChange = async (channel: 'stable' | 'nightly') => {
    let policyUpdated = false;
    try {
      const snap = await updateEcosystemPolicy({ channel });
      policyUpdated = true;
      receive(snap);
      setComponentNotes({});
      if (autoCheck) {
        setChecking(true);
        const failure = receive(await checkEcosystemUpdatesNow(channel), true);
        if (failure) {
          showToast(formatEcosystemDiagnosticToast(failure));
          return;
        }
      }
      showToast(t('desktopUpdate.componentCheck.channelChanged', { channel: t('desktopUpdate.channels.' + channel) }));
    } catch (cause) {
      failedRequest(cause, policyUpdated && autoCheck ? 'check_updates' : 'update_policy');
    } finally {
      if (policyUpdated && autoCheck) setChecking(false);
    }
  };

  const handleToggleComponentAuto = async (componentId: string, enabled: boolean) => {
    try {
      const snap = await updateEcosystemPolicy({
        component_id: componentId,
        component_auto_upgrade: enabled,
      });
      receive(snap);
    } catch (cause) {
      failedRequest(cause, 'update_policy');
    }
  };

  const handleCheckNow = async () => {
    setChecking(true);
    setComponentNotes({});
    try {
      void useDesktopUpdaterStore.getState().checkForUpdate({ silentAutoInstall: false });
      const snap = await checkEcosystemUpdatesNow(policy.channel);
      const failure = receive(snap, true);
      const count = snap.components.filter(item => item.update_available).length;
      const available = count ? t('proactive.updateCorner.available', { count }) : '';
      showToast(failure
        ? [available, formatEcosystemDiagnosticToast(failure)].filter(Boolean).join(' · ')
        : available || t('desktopUpdate.componentCheck.completed'));
    } catch (cause) {
      failedRequest(cause, 'check_updates');
    } finally {
      setChecking(false);
    }
  };

  const upgradeNote = (comp: EcosystemComponentCard, result: EcosystemUpgradeResult) => {
    const installed = result.components.find(item => item.id === comp.id);
    if (result.upgraded && installed?.installed_version) {
      return t('desktopUpdate.ecosystemUpgradedToast', { name: componentName(comp), version: installed.installed_version });
    }
    if (result.upgraded) return t('desktopUpdate.componentCheck.installedCount', { count: 1 });
    return t('desktopUpdate.componentCheck.unchanged');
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
      receive(res);
      const label = componentName(comp);
      const noteText = upgradeNote(comp, res);
      setComponentNotes((prev) => ({
        ...prev,
        [comp.id]: {
          kind: 'ok',
          text: noteText,
        },
      }));
      showToast(res.restart_required && !res.restarted
        ? `${label} · ${t('desktopUpdate.ecosystemRestartHint')}` : noteText);
    } catch {
      const errMsg = t('desktopUpdate.ecosystemError');
      setComponentNotes((prev) => ({
        ...prev,
        [comp.id]: { kind: 'error', text: errMsg },
      }));
      showToast([componentName(comp), errMsg].join(' · '));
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
          receive(res);
          if (res.restart_required && !res.restarted) pending.push(componentName(comp));
          else if (res.upgraded) upgradedCount += 1;
          setComponentNotes((prev) => ({
            ...prev,
            [comp.id]: {
              kind: 'ok',
              text: upgradeNote(comp, res),
            },
          }));
        } catch {
          failedCount += 1;
          const errMsg = t('desktopUpdate.ecosystemError');
          setComponentNotes((prev) => ({
            ...prev,
            [comp.id]: { kind: 'error', text: errMsg },
          }));
        }
      }
      showToast([
        t('desktopUpdate.componentCheck.installedCount', { count: upgradedCount }),
        failedCount && t('desktopUpdate.componentCheck.failedCount', { count: failedCount }),
        pending.length && pending.join(', ') + ' · ' + t('desktopUpdate.ecosystemRestartHint'),
      ].filter(Boolean).join(' · '));
    } finally {
      setUpgradingId(null);
      setUpgradingAll(false);
    }
  };

  const rows = new Map(components.map(item => [normalizeEcosystemComponentId(item.id), item]));
  const failures = new Map(diagnostic?.failedComponents.map(item => [item.id, item]));
  const currentRead = !checking && !diagnostic;

  return (
    <section className="min-w-0 space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--dcc-text)]">
            <PackageCheck size={15} className="shrink-0 text-[var(--dcc-secondary)]" />
            <span>{t('desktopUpdate.componentCheck.title')}</span>
          </h2>
          <p className="mt-1 text-[13px] leading-5 text-[var(--dcc-secondary)]">
            {t('desktopUpdate.ecosystemScope')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-0.5 text-[11px]">
            {(['stable', 'nightly'] as const).map((ch) => (
              <button
                key={ch}
                type="button"
                aria-pressed={policy.channel === ch}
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
              className="inline-flex min-h-8 shrink-0 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[color-mix(in_srgb,var(--dcc-running)_45%,transparent)] bg-[color-mix(in_srgb,var(--dcc-running)_14%,transparent)] px-3 text-[11.5px] font-medium text-[var(--dcc-running)] hover:bg-[color-mix(in_srgb,var(--dcc-running)_22%,transparent)] disabled:opacity-50"
            >
              {upgradingAll ? (
                <Loader2 size={14} aria-hidden className="motion-safe:animate-spin" />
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
            className="inline-flex min-h-8 shrink-0 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[11.5px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)] disabled:opacity-50"
          >
            <RefreshCw size={14} aria-hidden className={checking ? 'motion-safe:animate-spin' : ''} />
            <span>{checking ? t('desktopUpdate.componentCheck.checking') : t('desktopUpdate.ecosystemRetry')}</span>
          </button>
        </div>
      </div>

      {diagnostic && !checking && <EcosystemCheckNotice diagnostic={diagnostic} listedIds={new Set(rows.keys())} />}

      {/* Global Background Auto-Upgrade Master Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3.5 py-2.5">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="text-[13px] font-medium text-[var(--dcc-text)]">
            {t('desktopUpdate.componentCheck.auto')}
          </div>
          <div className="text-[12px] leading-4 text-[var(--dcc-secondary)]">
            {policy.auto_upgrade_enabled
              ? t('desktopUpdate.componentCheck.interval', { minutes: policy.check_interval_minutes })
              : t('desktopUpdate.componentCheck.manual')}
            {policy.last_checked_at && ' · ' + t('desktopUpdate.lastChecked', {
              time: new Date(policy.last_checked_at).toLocaleTimeString(),
            })}
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-label={t('desktopUpdate.componentCheck.auto')}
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
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-2"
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
            <div className="text-[13px] font-semibold leading-5 text-[var(--dcc-text)]">{tier.title}</div>
            <div className="mt-1 text-[12px] leading-4 text-[var(--dcc-secondary)] [overflow-wrap:anywhere]">
              {tier.desc}
            </div>
          </div>
        ))}
      </div>

      {/* Core Ecosystem Component Rows */}
      <div className="divide-y divide-[var(--dcc-divider)] overflow-hidden rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)]">
        {Array.from(rows, ([id, comp]) => {
          const failure = failures.get(id);
          const installation = installationDetails(comp);
          const isBusy = upgradingId === comp.id;
          const isDesktop = id === 'dcc-mcp-desktop';
          const note = componentNotes[comp.id];
          return (
            <div key={id}
              className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-3 text-[12px]">
              <div className="min-w-0 flex-1 basis-[236px] space-y-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <strong className="min-w-0 truncate text-[14px] font-semibold leading-5 text-[var(--dcc-text)]"
                    title={componentName(comp)}>{componentName(comp)}</strong>
                  <code className="min-w-0 truncate font-mono-tabular text-[12px] text-[var(--dcc-secondary)]">
                    {comp.installed_version ? 'v' + comp.installed_version
                      : failure || !currentRead ? '—' : t('desktopUpdate.componentCheck.notInstalled')}
                  </code>
                  {failure ? <CheckReasonLabel failure={failure} />
                    : isDesktop ? null : comp.update_available && comp.latest_version ? (
                      <span className="inline-flex items-center gap-1 font-mono-tabular text-[12px] text-[var(--dcc-link)]">
                        <ArrowUpCircle size={14} aria-hidden />
                        {t('desktopUpdate.pillAvailable', { version: comp.latest_version })}
                      </span>
                    ) : comp.restart_required ? null : currentRead && isConfirmedCurrent(comp) ? (
                      <span className="inline-flex items-center gap-1 text-[12px] text-[var(--dcc-secondary)]">
                        <CheckCircle2 size={14} aria-hidden className="text-[var(--dcc-connected)]" />
                        {t('desktopUpdate.ecosystemUpToDate')}
                      </span>
                    ) : currentRead && comp.status === 'verified' ? (
                      <span className="text-[12px] text-[var(--dcc-secondary)]">{t('desktopUpdate.ecosystemVerified')}</span>
                    ) : comp.installed_version && !comp.latest_version && !comp.publication_note && !checking ? (
                      <span className="text-[12px] text-[var(--dcc-secondary)]">{t('desktopUpdate.ecosystemUnchecked')}</span>
                    ) : null}
                </div>
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-[12px] leading-4 text-[var(--dcc-secondary)]">
                  <span>{t(hotUpdateTierBadgeKey(comp))}</span>
                  {installation && (
                    <details className="min-w-0 [overflow-wrap:anywhere]">
                      <summary className="w-fit cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-link)]">
                        {t('desktopUpdate.componentCheck.installation')}
                      </summary>
                      <code className="block py-1 font-mono-tabular">{installation}</code>
                    </details>
                  )}
                </div>
                {comp.restart_required && (
                  <p className="text-[12px] leading-4 text-[var(--dcc-secondary)]">{t('desktopUpdate.ecosystemRestartHint')}</p>
                )}
                {comp.publication_note && !failure && !note && (
                  <p className="text-[12px] leading-4 text-[var(--dcc-secondary)]">{t('desktopUpdate.componentCheck.publishing')}</p>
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
                <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">
                  <label className="inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap text-[12px] [@media(pointer:coarse)]:min-h-11 text-[var(--dcc-secondary)]">
                    <input
                      type="checkbox"
                      aria-label={componentName(comp) + ' · ' + t('desktopUpdate.componentCheck.autoShort')}
                      disabled={!policy.auto_upgrade_enabled}
                      checked={policy.auto_upgrade_enabled && comp.auto_upgrade}
                      onChange={(e) => void handleToggleComponentAuto(comp.id, e.target.checked)}
                      className="accent-[var(--dcc-text)] disabled:opacity-40"
                    />
                    <span>{t('desktopUpdate.componentCheck.autoShort')}</span>
                  </label>

                  <button
                    type="button"
                    disabled={checking || upgradingId !== null || upgradingAll}
                    onClick={() => void handleUpgradeComponent(comp)}
                    aria-description={componentName(comp)}
                    className="inline-flex min-h-8 shrink-0 [@media(pointer:coarse)]:min-h-11 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)] disabled:opacity-50"
                  >
                    {isBusy ? (
                      <Loader2 size={14} aria-hidden className="motion-safe:animate-spin" />
                    ) : (
                      <ArrowUpCircle size={12} />
                    )}
                    <span>
                      {isBusy
                        ? t('proactive.updateCorner.updating')
                        : comp.update_available
                          ? t('proactive.updateCorner.action')
                          : comp.installed_version
                            ? t('desktopUpdate.componentCheck.checkAndUpdate')
                            : t('desktopUpdate.componentCheck.install')}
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
