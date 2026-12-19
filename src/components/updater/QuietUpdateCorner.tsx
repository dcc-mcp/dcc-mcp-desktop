import { useMemo } from 'react';
import { ArrowUpCircle, Loader2, Sparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useDesktopUpdaterStore } from '../../services/desktopUpdater';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { useProactiveAgentStore } from '../../stores/useProactiveAgentStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

/**
 * Orca-style quiet bottom-left Update Corner mounted calmly above the sidebar footer.
 * Unifies Desktop client updates and background zero-restart ecosystem hot-updates,
 * reassuring users that active terminal and conversation sessions are never interrupted.
 */
export function QuietUpdateCorner() {
  const { t } = useTranslation();
  const desktopPhase = useDesktopUpdaterStore((s) => s.phase);
  const desktopVersion = useDesktopUpdaterStore((s) => s.availableVersion);
  const desktopPercent = useDesktopUpdaterStore((s) => s.percent);
  const openUpdateModal = useDesktopUpdaterStore((s) => s.openUpdateModal);

  const ecosystemComponents = useProactiveAgentStore((s) => s.ecosystemComponents);
  const agentPushedUpdate = useProactiveAgentStore((s) => s.agentPushedUpdate);
  const dismissedSignature = useProactiveAgentStore((s) => s.updateCornerDismissedSignature);
  const highlighted = useProactiveAgentStore((s) => s.updateCornerHighlighted);
  const hotUpdateRunning = useProactiveAgentStore((s) => s.hotUpdateRunning);
  const hotUpdateProgressLabel = useProactiveAgentStore((s) => s.hotUpdateProgressLabel);
  const dismissUpdateCorner = useProactiveAgentStore((s) => s.dismissUpdateCorner);

  const setRailView = useWorkbenchStore((s) => s.setRailView);
  const requestSettingsTab = useGuidanceStore((s) => s.requestSettingsTab);

  const summary = useMemo(() => {
    const desktopReady =
      Boolean(desktopVersion) &&
      ['available', 'downloading', 'installing', 'ready'].includes(desktopPhase);
    const hotIds = new Map<string, string>();
    for (const comp of ecosystemComponents) {
      if (comp.id !== 'dcc-mcp-desktop' && comp.id !== 'desktop' && comp.update_available && comp.latest_version) {
        hotIds.set(comp.id, comp.latest_version);
      }
    }
    for (const pushed of agentPushedUpdate?.components ?? []) {
      if (pushed.tier !== 'desktop_client') {
        hotIds.set(pushed.id, pushed.latestVersion);
      }
    }
    const pushedDesktop =
      agentPushedUpdate?.components.find((c) => c.tier === 'desktop_client') ?? null;
    const effectiveDesktopVersion = desktopReady
      ? desktopVersion
      : pushedDesktop?.latestVersion ?? null;

    const totalCount = hotIds.size + (effectiveDesktopVersion ? 1 : 0);
    const sigParts = [...hotIds.entries()].map(([id, ver]) => `${id}@${ver}`);
    if (effectiveDesktopVersion) sigParts.push(`desktop@${effectiveDesktopVersion}`);
    const signature = sigParts.sort().join('|');

    return {
      totalCount,
      hotCount: hotIds.size,
      desktopReady,
      effectiveDesktopVersion,
      signature,
    };
  }, [desktopPhase, desktopVersion, ecosystemComponents, agentPushedUpdate]);

  const busy =
    hotUpdateRunning ||
    desktopPhase === 'downloading' ||
    desktopPhase === 'installing' ||
    desktopPhase === 'ready';

  if (summary.totalCount === 0 && !busy) return null;
  if (!busy && summary.signature && dismissedSignature === summary.signature) return null;

  const clampedPercent = Number.isFinite(desktopPercent)
    ? Math.max(0, Math.min(100, Math.round(desktopPercent)))
    : 0;

  const handleOpenCornerAction = () => {
    if (summary.desktopReady) {
      openUpdateModal();
      return;
    }
    requestSettingsTab('updates');
    setRailView('settings');
  };

  return (
    <div
      data-testid="quiet-update-corner"
      className={`mx-2 mb-2 rounded-[10px] border bg-[var(--dcc-card)] p-2.5 text-[var(--dcc-text)] transition-all ${
        highlighted
          ? 'border-[var(--dcc-link)] ring-2 ring-[var(--dcc-link)]'
          : 'border-[var(--dcc-border-strong)]'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {busy ? (
            <Loader2 size={13} className="shrink-0 motion-safe:animate-spin text-[var(--dcc-link)]" />
          ) : (
            <Sparkles size={13} className="shrink-0 text-[var(--dcc-link)]" />
          )}
          <span className="truncate text-[12px] font-semibold">
            {t('proactive.updateCorner.title')}
          </span>
        </div>

        {!busy && (
          <button
            type="button"
            aria-label={t('proactive.common.dismiss')}
            onClick={() => dismissUpdateCorner(summary.signature)}
            className="grid h-5 w-5 shrink-0 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <X size={11.5} />
          </button>
        )}
      </div>

      <p className="mt-1 text-[11px] leading-[1.45] text-[var(--dcc-muted)]">
        {hotUpdateProgressLabel
          ? hotUpdateProgressLabel
          : desktopPhase === 'downloading'
            ? t('desktopUpdate.pillDownloading', { percent: clampedPercent })
            : summary.effectiveDesktopVersion
              ? t('proactive.updateCorner.desktopRestartHint')
              : t('proactive.updateCorner.nonDisruptiveHint')}
      </p>

      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
          {summary.effectiveDesktopVersion && summary.hotCount > 0
            ? `v${summary.effectiveDesktopVersion} · +${summary.hotCount}`
            : summary.effectiveDesktopVersion
              ? `v${summary.effectiveDesktopVersion}`
              : t('proactive.updateCorner.hotCountBadge', { count: summary.hotCount })}
        </span>

        <button
          type="button"
          data-testid="quiet-update-corner-action"
          disabled={busy}
          onClick={handleOpenCornerAction}
          className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] bg-[var(--dcc-ink-btn)] px-2.5 text-[11px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          <ArrowUpCircle size={11.5} />
          <span>{busy ? t('proactive.updateCorner.updating') : t('proactive.updateCorner.action')}</span>
        </button>
      </div>
    </div>
  );
}
