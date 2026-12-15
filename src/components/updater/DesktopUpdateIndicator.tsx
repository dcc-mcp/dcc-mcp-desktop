import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  isDesktopUpdateIndicatorVisible,
  useDesktopUpdaterStore,
} from '../../services/desktopUpdater';

/**
 * Compact, zero-vertical-footprint titlebar pill that replaces the intrusive
 * top-of-window changelog banner. Clicking opens the centered UpdateReleaseModal.
 */
export function DesktopUpdateIndicator() {
  const { t } = useTranslation();
  const state = useDesktopUpdaterStore();
  const { phase, availableVersion, percent, openUpdateModal } = state;

  if (!isDesktopUpdateIndicatorVisible(state) || !availableVersion) {
    return null;
  }

  const clampedPercent = Number.isFinite(percent)
    ? Math.max(0, Math.min(100, Math.round(percent)))
    : 0;
  const busy = phase === 'downloading' || phase === 'installing' || phase === 'ready';

  const label =
    phase === 'downloading'
      ? t('desktopUpdate.pillDownloading', { percent: clampedPercent })
      : phase === 'installing'
        ? t('desktopUpdate.pillInstalling')
        : phase === 'ready'
          ? t('desktopUpdate.pillReady')
          : t('desktopUpdate.pillAvailable', { version: availableVersion });

  return (
    <button
      type="button"
      data-testid="desktop-update-indicator"
      onClick={openUpdateModal}
      title={t('desktopUpdate.pillTooltip', { version: availableVersion })}
      className="mr-1 inline-flex h-[22px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] transition-colors hover:border-[var(--dcc-link)] hover:bg-[var(--dcc-active)] active:scale-[0.98] focus-visible:outline-offset-2"
    >
      {busy ? (
        <Loader2
          size={11}
          aria-hidden
          className="shrink-0 motion-safe:animate-spin text-[var(--dcc-link)]"
        />
      ) : (
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--dcc-link)]"
        />
      )}
      <span className="font-mono-tabular">{label}</span>
    </button>
  );
}
