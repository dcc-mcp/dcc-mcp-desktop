import { useId, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowUpCircle, Loader2, RefreshCw, Settings2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { checkEcosystemUpdatesNow } from '../../api/ecosystemClient';
import { ecosystemComponentName, type EcosystemRefreshDiagnostic } from '../../lib/ecosystemDiagnostics';
import type { EcosystemComponentCard } from '../../types/ecosystem';
import { evaluateUpdateNotice } from '../../lib/proactiveNudges';
import { isDesktopUpdateIndicatorVisible, useDesktopUpdaterStore } from '../../services/desktopUpdater';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { useProactiveAgentStore } from '../../stores/useProactiveAgentStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { CardMarkdown } from '../CardMarkdown';
import { AnchoredPopover } from '../ui/AnchoredPopover';
import { AgentSurfaceActionPill } from '@auroraview/agent-ui/surface-controls';
import { checkReceipt, EcosystemCheckNotice } from './EcosystemCheckNotice';
import { desktopInstallBlockerKey } from './UpdateStatus';

const actionClass = 'inline-flex min-h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[12px] font-medium hover:bg-[var(--dcc-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-link)] disabled:opacity-60 [@media(pointer:coarse)]:min-h-11';

export function QuietUpdateCorner({ expanded = false }: { expanded?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryResult, setRetryResult] = useState<{
    components: EcosystemComponentCard[];
    failure: EcosystemRefreshDiagnostic | null;
  }>();
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const desktop = useDesktopUpdaterStore();
  const { phase, currentVersion, skippedVersion, bannerDismissedVersion, availableVersion } = desktop;
  const preferences = useProactiveAgentStore((s) => s.preferences);
  const ecosystemComponents = useProactiveAgentStore((s) => s.ecosystemComponents);
  const agentPushedUpdate = useProactiveAgentStore((s) => s.agentPushedUpdate);
  const highlighted = useProactiveAgentStore((s) => s.updateCornerHighlighted);
  const hotRunning = useProactiveAgentStore((s) => s.hotUpdateRunning);
  const hotLabel = useProactiveAgentStore((s) => s.hotUpdateProgressLabel);
  const dismissed = useProactiveAgentStore((s) => s.updateCornerDismissedSignature);
  const desktopVisible = isDesktopUpdateIndicatorVisible(desktop);
  const notice = useMemo(() => evaluateUpdateNotice({
    preferences, ecosystemComponents, agentPushedUpdate,
    desktopUpdater: {
      phase, currentVersion, availableVersion: desktopVisible ? availableVersion : null,
      skippedVersion: bannerDismissedVersion === availableVersion ? bannerDismissedVersion : skippedVersion,
    },
  }), [preferences, ecosystemComponents, agentPushedUpdate, phase, currentVersion,
    desktopVisible, availableVersion, skippedVersion, bannerDismissedVersion]);

  const desktopBusy = phase === 'downloading' || phase === 'installing' || phase === 'ready';
  const busy = hotRunning || desktopBusy || retrying;
  const observed = useMemo(() => checkReceipt(t, { components: ecosystemComponents }), [t, ecosystemComponents]);
  // A rejected native check can publish an intermediate clean snapshot before rejection.
  // Pin the receipt to that exact snapshot and retire it when another refresh replaces it.
  const retry = retryResult?.components === ecosystemComponents ? retryResult : undefined;
  const diagnostic = retry?.failure ?? (observed.failedComponents.length ? observed : null);
  const failed = phase === 'error' || Boolean(diagnostic);
  const pending = ecosystemComponents.filter(component => component.restart_required);
  const count = (notice?.items.length ?? (desktopVisible ? 1 : 0)) + pending.length;
  const showDesktop = desktopVisible && (!preferences.enableEcosystemUpdatePrompt || desktopBusy);
  if (!open && !busy && !failed && !showDesktop && !pending.length && (!notice || dismissed === notice.signature)) return null;

  const percent = Number.isFinite(desktop.percent) ? Math.max(0, Math.min(100, Math.round(desktop.percent))) : 0;
  const status = phase === 'downloading' ? t('desktopUpdate.pillDownloading', { percent })
    : phase === 'installing' ? t('desktopUpdate.pillInstalling')
    : phase === 'ready' ? t('desktopUpdate.pillReady')
    : hotRunning ? hotLabel || t('proactive.updateCorner.updating')
    : retrying ? t('desktopUpdate.componentCheck.checking')
    : phase === 'error' ? t(desktopInstallBlockerKey(desktop.errorMessage) ?? 'desktopUpdate.status.error')
    : diagnostic ? diagnostic.summary
    : pending.length ? t('desktopUpdate.ecosystemRestartHint')
    : count ? t('proactive.updateCorner.available', { count }) : t('proactive.updateCorner.settings');
  const retryCheck = async () => {
    if (retrying) return;
    setRetrying(true);
    setRetryResult(undefined);
    try {
      const snapshot = await checkEcosystemUpdatesNow();
      const receipt = checkReceipt(t, { components: snapshot.components, checkErrors: snapshot.check_errors });
      setRetryResult({
        components: snapshot.components,
        failure: receipt.failedComponents.length || !snapshot.components.length ? receipt : null,
      });
      useProactiveAgentStore.setState({
        ecosystemComponents: snapshot.components,
        ecosystemPolicy: snapshot.policy,
      });
    } catch (cause) {
      const components = useProactiveAgentStore.getState().ecosystemComponents;
      setRetryResult({ components, failure: checkReceipt(t, { components, cause }) });
    } finally {
      setRetrying(false);
    }
  };
  const desktopOnly = desktopVisible && count === 1 && !busy && !failed && (notice?.hasDesktopClientUpdate || showDesktop);
  const label = busy || failed || pending.length || !count ? status : desktopOnly ? t('cards.newVersion') : t('cards.updates');
  const close = () => {
    setOpen(false);
    anchor.current?.focus({ preventScroll: true });
  };
  const settings = () => {
    close();
    useGuidanceStore.getState().requestSettingsTab('updates');
    useWorkbenchStore.getState().setRailView('settings');
  };
  const reviewDesktop = () => {
    if (!desktopVisible) return settings();
    close();
    desktop.openUpdateModal();
  };
  const hotItems = notice?.items.filter((item) => item.tier !== 'desktop_client') ?? [];

  return (
    <div data-testid="quiet-update-corner" className={expanded ? "min-w-0 shrink-0 px-2" : "shrink-0"}
      data-error-route={diagnostic?.route || undefined}
      data-error-recovery={diagnostic?.recoveryKey || undefined}
      data-update-state={hotRunning ? 'hot-updating' : desktopBusy ? phase : failed ? 'check-failed' : 'awaiting-confirmation'}>
      <button
        ref={anchor}
        type="button"
        data-testid="quiet-update-corner-action"
        aria-label={label === status ? status : [label, status].join(' · ')}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => desktopOnly && !open ? reviewDesktop() : setOpen(!open)}
        className={`relative inline-flex min-h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg text-xs [@media(pointer:coarse)]:min-h-11 ${expanded ? 'w-full px-2' : 'w-8 justify-center [@media(pointer:coarse)]:w-11'} hover:bg-[var(--dcc-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-link)] ${
          phase === 'error' ? 'text-[var(--dcc-failed)]' : highlighted || open ? 'text-[var(--dcc-link)]' : 'text-[var(--dcc-secondary)]'
        }`}
      >
        {busy ? <Loader2 size={16} aria-hidden className="shrink-0 motion-safe:animate-spin" />
          : failed ? <AlertCircle size={16} aria-hidden className={phase === 'error' ? 'shrink-0' : 'shrink-0 text-[var(--dcc-deferred)]'} /> : <ArrowUpCircle size={16} aria-hidden className="shrink-0" />}
        <span className="sr-only" role="status">{status}</span>
        {expanded && <span className="min-w-0 flex-1 truncate text-left">{label}</span>}
        {(!expanded && phase === 'downloading' || !busy && !failed && count > (expanded ? 1 : 0)) && (
          <span aria-hidden className={`${expanded ? 'px-1.5 text-[11px]' : 'absolute -right-0.5 top-0 px-0.5 text-[10px] leading-3'} min-w-3 rounded-full bg-[var(--dcc-active)] text-center font-mono-tabular text-[var(--dcc-text)]`}>
            {phase === 'downloading' ? `${percent}%` : count > 9 ? '9+' : count}
          </span>
        )}
      </button>
      <AnchoredPopover fitAvailable open={open} anchorRef={anchor} side="top" align="start" margin={16}
        onClose={close} estimatedWidth={336} className="dcc-scroll-thin w-[336px] overflow-x-hidden overflow-y-auto rounded-xl border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] text-[var(--dcc-text)]">
        <section id={id} role="dialog" aria-label={t('proactive.updateCorner.title')}
          className="min-w-0 space-y-3 p-3 text-[13px] leading-5 [overflow-wrap:anywhere]">
          <div className="flex items-center justify-between gap-2">
            <strong className="min-w-0 truncate text-sm">{t('proactive.updateCorner.title')}</strong>
            <button type="button" autoFocus aria-label={t('proactive.common.dismiss')} onClick={close} className={actionClass + ' min-w-8 [@media(pointer:coarse)]:min-w-11'}>
              <X size={16} aria-hidden />
            </button>
          </div>
          {diagnostic && !retrying && <EcosystemCheckNotice diagnostic={diagnostic} />}
          {(busy || phase === 'error') && <p role="status">{status}</p>}
          {retry && !failed && !busy && !count && <p role="status">{t('desktopUpdate.componentCheck.completed')}</p>}
          {pending.length > 0 && <p role="status" className="text-[var(--dcc-warning)]">
            {pending.filter(item => !diagnostic?.failedComponents.some(failure => failure.id === item.id))
              .map(ecosystemComponentName).join(', ')} {t('desktopUpdate.ecosystemRestartHint')}
          </p>}
          <CardMarkdown text={notice?.agentSummary} />
          {notice && <ul className="space-y-2">
            {notice.items.map((item) => (
              <li key={item.id}>
                <div className="flex flex-wrap justify-between gap-x-2">
                  <span className="font-medium">{item.name}</span>
                  <span className="font-mono-tabular">
                    {item.currentVersion || t('cards.unknown')} → {item.latestVersion}
                  </span>
                </div>
                <span className="text-[var(--dcc-secondary)]">
                  {item.tier === 'desktop_client' ? t('proactive.updateCorner.desktopRestartHint')
                    : item.tier === 'zero_restart_skill' ? t('proactive.updates.tierZeroRestart') : t('proactive.updates.tierAtomicSidecar')}
                </span>
              </li>
            ))}
          </ul>}
          <div className="flex flex-wrap items-center gap-2">
            {(diagnostic || retrying) && (
              <button type="button" data-testid="ecosystem-retry-check-btn" disabled={retrying}
                onClick={() => void retryCheck()} className={actionClass + ' bg-[var(--dcc-ink-btn)] px-3 text-[var(--dcc-ink-btn-fg)] hover:!bg-[var(--dcc-ink-btn)]'}>
                <RefreshCw size={14} aria-hidden className={retrying ? 'motion-safe:animate-spin' : ''} />
                {t('desktopUpdate.ecosystemRetry')}
              </button>
            )}
            <AgentSurfaceActionPill onClick={settings} title={t('proactive.updateCorner.settings')}
              label={t('proactive.updateCorner.settings')} icon={<Settings2 size={14} aria-hidden />}
              className="min-h-8 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-link)] [@media(pointer:coarse)]:min-h-11" />
            {hotItems.length > 0 && (
              <button type="button" data-testid="proactive-update-authorize-btn" disabled={busy}
                className={`${actionClass} bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)] hover:!bg-[var(--dcc-ink-btn)] disabled:opacity-50`}
                onClick={async () => {
                  const result = await useProactiveAgentStore.getState().authorizeEcosystemHotUpdate(hotItems);
                  const feedback = [
                    result.upgradedIds?.length && t('desktopUpdate.componentCheck.installedCount', { count: result.upgradedIds.length }),
                    result.failedIds?.length && t('desktopUpdate.componentCheck.failedCount', { count: result.failedIds.length }),
                    useProactiveAgentStore.getState().ecosystemComponents.some(item =>
                      item.restart_required && result.upgradedIds?.includes(item.id)) && t('desktopUpdate.ecosystemRestartHint'),
                  ].filter(Boolean).join(' · ');
                  if (feedback) useWorkbenchStore.getState().showToast(feedback);
                }}>
                {t('proactive.updates.authorizeHotUpdate')}
              </button>
            )}
            {(notice?.hasDesktopClientUpdate || showDesktop) && (
              <button type="button" onClick={reviewDesktop} className={actionClass}>{t('desktopUpdate.manageDesktop')}</button>
            )}
            {notice && !busy && (
              <button type="button" className={actionClass} onClick={() => {
                close();
                useProactiveAgentStore.getState().skipUpdateSignature(notice.signature);
              }}>{t('proactive.updateCorner.skip')}</button>
            )}
          </div>
        </section>
      </AnchoredPopover>
    </div>
  );
}
