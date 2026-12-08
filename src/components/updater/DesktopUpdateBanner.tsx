import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useDesktopUpdaterStore } from '../../services/desktopUpdater';
import { ReleaseNotes } from './ReleaseNotes';
import { InstallButton, UpdateStatus } from './UpdateStatus';

export function DesktopUpdateBanner() {
  const { t } = useTranslation();
  const state = useDesktopUpdaterStore();
  const { phase, channel, availableVersion, notes, notesI18n, bannerDismissedVersion } = state;
  if (!availableVersion || !['available', 'downloading', 'installing', 'ready', 'error'].includes(phase)) return null;
  const dismissible = phase === 'available' || phase === 'error';
  if (dismissible && bannerDismissedVersion === availableVersion) return null;

  return (
    <section aria-label={t('desktopUpdate.banner')} data-testid="desktop-update-banner"
      className="flex max-h-[42vh] shrink-0 flex-wrap items-start justify-between gap-x-4 gap-y-2 overflow-y-auto border-b border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-4 py-2.5 text-[var(--dcc-text)]">
      <div className="min-w-0 flex-[1_1_18rem]">
        <div className="flex flex-wrap items-center gap-x-2">
          <UpdateStatus state={state} />
          <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">{t(`desktopUpdate.channels.${channel}`)}</span>
        </div>
        <ReleaseNotes key={`${channel}:${availableVersion}`} version={availableVersion} notes={notes} notesI18n={notesI18n} />
      </div>
      {dismissible && (
        <div className="flex shrink-0 items-center gap-1.5">
          {phase === 'available' && <InstallButton onInstall={() => void state.installUpdate({ restartAfterInstall: true })} />}
          <button type="button" aria-label={t('desktopUpdate.dismiss')} title={t('desktopUpdate.dismiss')}
            onClick={state.dismissBanner} className="grid h-8 w-8 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] focus-visible:outline-offset-2">
            <X size={14} aria-hidden />
          </button>
        </div>
      )}
    </section>
  );
}
