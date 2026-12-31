import { DownloadsIcon } from '@auroraview/icons/ui';
import { useTranslation } from 'react-i18next';
import { formatByteSize, type DesktopUpdaterState } from '../../services/desktopUpdater';

// Only expose recognized native errors. Other failures can contain private paths or URLs.
export function desktopInstallBlockerKey(message: string | null) {
  if (message === 'DCC_BUDDY_CUA_BUSY') return 'desktopUpdate.cuaBusy';
  if (message === 'DCC_BUDDY_CUA_ACCESS') return 'desktopUpdate.cuaAccess';
  if (message === 'DCC_BUDDY_CUA_STALE') return 'desktopUpdate.cuaStale';
  return null;
}

export function UpdateStatus({ state }: { state: DesktopUpdaterState }) {
  const { t } = useTranslation();
  const { phase, availableVersion, channel, percent, totalBytes, downloadedBytes } = state;
  const blocker = phase === 'error' ? desktopInstallBlockerKey(state.errorMessage) : null;
  const progress = Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) : 0;
  return (
    <div className="min-w-0 space-y-1.5 text-[12px] text-[var(--dcc-secondary)]">
      <p role="status" className="break-words">
        {phase === 'error' && state.unconfirmedVersion
          ? t('desktopUpdate.unconfirmed', { current: state.currentVersion, target: state.unconfirmedVersion })
          : t(blocker ?? `desktopUpdate.status.${phase}`, {
              channel: t(`desktopUpdate.channels.${channel}`), version: availableVersion,
            })}
      </p>
      {phase === 'downloading' && (
        <div className="flex items-center gap-2 font-mono-tabular text-[11px]">
          <progress aria-label={t('desktopUpdate.downloadProgress')} max={100}
            value={totalBytes ? progress : undefined} className="h-1.5 w-24 accent-[var(--dcc-text)]" />
          {totalBytes
            ? `${progress}% · ${formatByteSize(downloadedBytes)} / ${formatByteSize(totalBytes)}`
            : formatByteSize(downloadedBytes)}
        </div>
      )}
    </div>
  );
}

export function InstallButton({ onInstall }: { onInstall: () => void }) {
  const { t } = useTranslation();
  return <button type="button" data-testid="install-update" onClick={onInstall}
    className="inline-flex min-h-8 shrink-0 items-center justify-center gap-1.5 rounded-md bg-[var(--dcc-ink-btn)] px-3 py-1.5 text-[11.5px] font-semibold text-[var(--dcc-ink-btn-fg)] hover:opacity-90 focus-visible:outline-offset-2">
    <DownloadsIcon decorative size={13} />{t('desktopUpdate.install')}
  </button>;
}
