import { useId, useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { openExternalUrl } from '../../api/workbenchCommands';
import { ReleaseNotes } from '../../components/updater/ReleaseNotes';
import { InstallButton, UpdateStatus } from '../../components/updater/UpdateStatus';
import { useDesktopUpdaterStore } from '../../services/desktopUpdater';

const RELEASE_HISTORY = 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases';
const CHECK_INTERVALS = [15, 60, 360, 1440];

function PreferenceSwitch({ testId, label, description, checked, onChange }: {
  testId: string; label: string; description: string; checked: boolean; onChange: (value: boolean) => void;
}) {
  const id = useId();
  return <div className="flex min-w-0 items-start justify-between gap-3 py-2.5">
    <div>
      <label htmlFor={id} className="cursor-pointer text-[12px] font-medium text-[var(--dcc-text)]">{label}</label>
      <p id={`${id}-hint`} className="text-[11.5px] leading-relaxed text-[var(--dcc-muted)]">{description}</p>
    </div>
    <input id={id} type="checkbox" role="switch" data-testid={testId} aria-describedby={`${id}-hint`}
      className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-[var(--dcc-text)] focus-visible:outline-offset-2"
      checked={checked} onChange={(event) => onChange(event.target.checked)} />
  </div>;
}

export function DesktopUpdateCard() {
  const { t, i18n } = useTranslation();
  const state = useDesktopUpdaterStore();
  const [historyError, setHistoryError] = useState(false);
  const { phase, channel, autoCheckEnabled, autoUpdateEnabled, currentVersion, availableVersion,
    notes, notesI18n, lastCheckedAt, checkIntervalMinutes, skippedVersion } = state;
  const busy = ['checking', 'downloading', 'installing', 'ready'].includes(phase);
  const showRelease = availableVersion && ['available', 'downloading', 'installing', 'ready'].includes(phase);
  const isSkipped = Boolean(availableVersion && skippedVersion === availableVersion);
  const lastCheck = lastCheckedAt ? new Date(lastCheckedAt) : null;
  // Preserve a previously configured interval even if it isn't one of the presets.
  const intervals = [...new Set([...CHECK_INTERVALS, checkIntervalMinutes])].sort((a, b) => a - b);

  return (
    <section id="desktop-updates" tabIndex={-1} aria-labelledby="desktop-updates-title" data-testid="desktop-update-card"
      className="min-w-0 space-y-3 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="desktop-updates-title" className="text-[13.5px] font-semibold text-[var(--dcc-text)]">{t('desktopUpdate.title')}</h2>
          <p className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">{t('desktopUpdate.installed', { version: currentVersion })}</p>
        </div>
        <button type="button" data-testid="check-now" disabled={busy || phase === 'web-mode'}
          onClick={() => void state.checkForUpdate({ silentAutoInstall: false })}
          className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[11.5px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)] focus-visible:outline-offset-2 disabled:opacity-50">
          <RefreshCw size={13} aria-hidden className={phase === 'checking' ? 'motion-safe:animate-spin' : ''} />
          {t('desktopUpdate.checkNow')}
        </button>
      </header>

      <div className="space-y-2 rounded-lg bg-[var(--dcc-canvas)] px-3 py-2.5">
        <UpdateStatus state={state} />
        {showRelease && <ReleaseNotes key={`${channel}:${availableVersion}`} version={availableVersion}
          notes={notes} notesI18n={notesI18n} defaultExpanded />}
        {isSkipped && availableVersion && (
          <p className="text-[11.5px] text-[var(--dcc-muted)]">
            {t('desktopUpdate.skippedNotice', { version: availableVersion })}
          </p>
        )}
        {phase === 'available' && availableVersion && (
          <div className="flex flex-wrap items-center gap-2">
            <InstallButton onInstall={() => void state.installUpdate({ restartAfterInstall: true })} />
            <button
              type="button"
              data-testid="open-update-modal"
              onClick={state.openUpdateModal}
              className="inline-flex min-h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              {t('desktopUpdate.viewChangelog')}
            </button>
          </div>
        )}
        {lastCheck && Number.isFinite(lastCheck.getTime()) && (
          <p className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
            {t('desktopUpdate.lastChecked', { time: lastCheck.toLocaleString(i18n.resolvedLanguage || undefined) })}
          </p>
        )}
      </div>

      <div className="divide-y divide-[var(--dcc-divider)]">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5">
          <span className="text-[12px] font-medium text-[var(--dcc-text)]">{t('desktopUpdate.channel')}</span>
          <div role="group" aria-label={t('desktopUpdate.channel')}
            className="inline-flex rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-0.5">
            {(['stable', 'nightly'] as const).map((ch) => (
              <button key={ch} type="button" disabled={busy} data-testid={`channel-${ch}`} aria-pressed={channel === ch}
                onClick={() => { if (channel !== ch) void state.setChannel(ch, autoCheckEnabled); }}
                className={`min-h-7 rounded-md px-2.5 text-[11.5px] focus-visible:outline-offset-2 disabled:opacity-50 ${
                  channel === ch ? 'bg-[var(--dcc-active)] font-semibold text-[var(--dcc-text)]' : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                }`}>{t(`desktopUpdate.channels.${ch}`)}</button>
            ))}
          </div>
        </div>
        <PreferenceSwitch testId="auto-check" label={t('desktopUpdate.autoCheck')} description={t('desktopUpdate.autoCheckHint')}
          checked={autoCheckEnabled} onChange={state.setAutoCheckEnabled} />
        <label className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[12px] text-[var(--dcc-text)]">
          <span>{t('desktopUpdate.interval')}</span>
          <select data-testid="check-interval" disabled={!autoCheckEnabled} value={checkIntervalMinutes}
            onChange={(event) => state.setCheckIntervalMinutes(Number(event.target.value))}
            className="min-h-8 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 text-[11.5px] focus-visible:outline-offset-2 disabled:opacity-50">
            {intervals.map((minutes) => <option key={minutes} value={minutes}>{t('desktopUpdate.minutes', { minutes })}</option>)}
          </select>
        </label>
        <PreferenceSwitch testId="auto-install" label={t('desktopUpdate.autoInstall')}
          description={t(!autoCheckEnabled && autoUpdateEnabled ? 'desktopUpdate.autoInstallPaused' : 'desktopUpdate.autoInstallHint')}
          checked={autoUpdateEnabled} onChange={state.setAutoUpdateEnabled} />
      </div>
      <div>
        <a href={RELEASE_HISTORY} target="_blank" rel="noopener noreferrer" onClick={(event) => {
          event.preventDefault();
          setHistoryError(false);
          void openExternalUrl(RELEASE_HISTORY).catch(() => setHistoryError(true));
        }} className="inline-flex min-h-7 items-center gap-1.5 rounded text-[11.5px] text-[var(--dcc-secondary)] underline underline-offset-2 hover:text-[var(--dcc-text)] focus-visible:outline-offset-2">
          {t('desktopUpdate.releaseHistory')}<ExternalLink aria-hidden size={11} />
        </a>
        {historyError && <p role="status" className="text-[11.5px] text-[var(--dcc-secondary)]">{t('desktopUpdate.historyError')}</p>}
      </div>
    </section>
  );
}

export default DesktopUpdateCard;
