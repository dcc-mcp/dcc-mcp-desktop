import { DccBuddyAppIcon } from '@auroraview/icons/brand/dcc-buddy-app-icon';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { openExternalUrl } from '../api/workbenchCommands';
import {
  checkDesktopAppUpdate,
  installDesktopAppUpdate,
  quitApp,
} from '../api/tauriCommands';
import { version as CURRENT_APP_VERSION } from '../../package.json';
import { compareSimpleSemver } from './storageMigration';
import {
  compareRecoveryVersions,
  probeCompatibleRelease,
  RECOVERY_ACTIONS,
  recoveryActionUrl,
  type CompatibleRelease,
  type RecoveryAction,
  type StartupRecoveryReason,
} from './startupRecovery';

/** Map the WebView user agent to the signed Stable manifest platform key. */
export function probePlatformKey(): string | null {
  if (typeof navigator === 'undefined') return null;
  const userAgent = navigator.userAgent.toLowerCase();
  const arch = /arm64|aarch64/.test(userAgent) ? 'aarch64' : 'x86_64';
  if (userAgent.includes('windows')) return `windows-${arch}`;
  if (userAgent.includes('macintosh') || userAgent.includes('mac os x')) return `darwin-${arch}`;
  if (userAgent.includes('linux')) return `linux-${arch}`;
  return null;
}

export interface StartupRecoveryScreenProps {
  reason: StartupRecoveryReason;
  requiredVersion?: string | null;
  detail?: string | null;
  platformKey?: string | null;
  probe?: Awaited<ReturnType<typeof probeCompatibleRelease>> | null;
  onRefresh?: () => void;
  onRetry?: () => void;
  onExit?: () => void;
  preWriteFailure?: boolean;
}

export function StartupRecoveryScreen({
  reason,
  requiredVersion,
  detail,
  platformKey,
  probe,
  onRefresh,
  onRetry,
  onExit,
  preWriteFailure = true,
}: StartupRecoveryScreenProps) {
  const { t } = useTranslation();
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [state, setState] = useState<{
    checked: boolean;
    loading: boolean;
    release: CompatibleRelease | null;
    manifestReady: boolean;
    offline: boolean;
  }>({
    checked: Boolean(probe),
    loading: false,
    release: probe?.compatibleRelease ?? null,
    manifestReady: probe?.manifestReady ?? false,
    offline: probe?.offline ?? false,
  });
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const [autoUpdate, setAutoUpdate] = useState<{
    state: 'idle' | 'checking' | 'installing' | 'failed' | 'installed';
    error: string | null;
  }>({ state: 'idle', error: null });
  const autoUpdateAttempted = useRef<string | null>(null);

  useEffect(() => {
    primaryRef.current?.focus();
  }, []);

  useEffect(() => {
    if (probe && refreshNonce === 0) return;
    let cancelled = false;
    setState((prev) => ({ ...prev, checked: false, loading: true }));
    void probeCompatibleRelease({
      currentVersion: CURRENT_APP_VERSION,
      platformKey: platformKey ?? probePlatformKey(),
      requiredVersion,
    })
      .then((result) => {
        if (cancelled) return;
        setState({
          checked: true,
          loading: false,
          release: result.compatibleRelease,
          manifestReady: result.manifestReady,
          offline: result.offline,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setState({ checked: true, loading: false, release: null, manifestReady: false, offline: true });
        }
      });
    return () => { cancelled = true; };
  }, [probe, requiredVersion, platformKey, refreshNonce]);

  // Never guess the minimum required data version from a published release candidate.
  const minVersion = requiredVersion?.trim() || null;
  const release = state.release
    && compareSimpleSemver(state.release.version, CURRENT_APP_VERSION) > 0
    && compareRecoveryVersions(state.release.version, minVersion) >= 0
    ? state.release
    : null;

  useEffect(() => {
    if (reason !== 'newerProfile' || !release || state.loading || !state.checked) return;
    if (autoUpdateAttempted.current === release.version) return;
    autoUpdateAttempted.current = release.version;
    let cancelled = false;
    setAutoUpdate({ state: 'checking', error: null });
    void checkDesktopAppUpdate('stable')
      .then(async (check) => {
        if (cancelled) return;
        if (!check.available || !check.availableVersion || !check.directUpgradeSupported) {
          throw new Error(check.error || 'No directly installable stable update is available.');
        }
        setAutoUpdate({ state: 'installing', error: null });
        await installDesktopAppUpdate(check.availableVersion, 'stable');
        if (!cancelled) setAutoUpdate({ state: 'installed', error: null });
      })
      .catch((error) => {
        if (cancelled) return;
        setAutoUpdate({
          state: 'failed',
          error: error instanceof Error ? error.message : String(error),
        });
      });
    return () => { cancelled = true; };
  }, [reason, release, state.checked, state.loading]);

  const handleAction = async (action: RecoveryAction) => {
    if (action === 'refresh') {
      onRefresh?.();
      setRefreshNonce((prev) => prev + 1);
      return;
    }
    if (action === 'retry') {
      if (onRetry) onRetry();
      else if (typeof window !== 'undefined') window.location.reload();
      return;
    }
    if (action === 'exit') {
      if (onExit) {
        onExit();
      } else {
        try {
          await quitApp();
        } catch {
          if (typeof window !== 'undefined') window.close();
        }
      }
      return;
    }
    await openExternalUrl(recoveryActionUrl(action, release));
  };

  const titleKey = reason === 'newerProfile' ? 'newerProfileTitle' : 'storageFailureTitle';
  const detailKey = reason === 'newerProfile' ? 'newerProfileDetail' : 'storageFailureDetail';
  const autoUpdatePending = autoUpdate.state === 'checking' || autoUpdate.state === 'installing';
  const downloadUrl = recoveryActionUrl(RECOVERY_ACTIONS.download, release);

  return (
    <div
      id="desktop-startup"
      data-testid="startup-recovery"
      data-recovery-reason={reason}
      className="dcc-startup dcc-startup-recovery"
      role="alertdialog"
      aria-labelledby="desktop-startup-recovery-title"
      aria-describedby="desktop-startup-recovery-detail"
    >
      <DccBuddyAppIcon decorative size={48} />
      <h1 id="desktop-startup-recovery-title" className="dcc-startup-recovery-title">
        {t(`lifecycle.${titleKey}`)}
      </h1>
      <p id="desktop-startup-recovery-detail" className="dcc-startup-recovery-detail">
        {detail || t(`lifecycle.${detailKey}`, {
          currentVersion: CURRENT_APP_VERSION,
          minVersion: minVersion ? `v${minVersion.replace(/^[vV]/, '')}` : t('lifecycle.unknownVersion'),
        })}
      </p>
      <p className="dcc-startup-recovery-meta">
        {t('lifecycle.currentVersion', { version: CURRENT_APP_VERSION })}
        {minVersion
          ? ` · ${t('lifecycle.minCompatibleVersion', { version: minVersion.replace(/^[vV]/, '') })}`
          : reason === 'newerProfile'
            ? ` · ${t('lifecycle.minCompatibleVersionUnknown')}`
            : ''}
        {release ? ` · ${t('lifecycle.verifiedCompatibleVersion', { version: release.version })}` : ''}
      </p>
      {autoUpdatePending && (
        <div
          data-testid="startup-recovery-auto-update"
          className="dcc-startup-recovery-auto-update"
          role="status"
          aria-live="polite"
        >
          <div className="dcc-startup-recovery-orbit" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <div>
            <strong>
              {t(autoUpdate.state === 'installing'
                ? 'lifecycle.autoUpdateInstalling'
                : 'lifecycle.autoUpdateChecking')}
            </strong>
            <p>{t('lifecycle.autoUpdateWait')}</p>
          </div>
        </div>
      )}
      {autoUpdate.state === 'failed' && (
        <div className="dcc-startup-recovery-update-failure" role="alert">
          <strong>{t('lifecycle.autoUpdateFailed')}</strong>
          <p>{autoUpdate.error || t('lifecycle.autoUpdateFailedDetail')}</p>
          <a
            data-testid="startup-recovery-download-link"
            className="dcc-startup-recovery-inline-link"
            href={downloadUrl}
            target="_blank"
            rel="noreferrer"
            onClick={(event) => {
              event.preventDefault();
              void openExternalUrl(downloadUrl);
            }}
          >
            {t('lifecycle.autoUpdateDownload')}
          </a>
        </div>
      )}
      {state.checked && !release && (
        <p className="dcc-startup-recovery-note" role="status">
          {t(state.offline ? 'lifecycle.recoveryOffline' : 'lifecycle.recoveryUnavailable')}
          {' '}
          <button
            type="button"
            data-testid="startup-recovery-releases-link"
            className="dcc-startup-recovery-inline-link"
            onClick={() => void handleAction(RECOVERY_ACTIONS.releaseNotes)}
          >
            {t('lifecycle.releasesPage')}
          </button>
        </p>
      )}
      {!autoUpdatePending && <div className="dcc-startup-recovery-actions">
        <button
          ref={primaryRef}
          type="button"
          data-testid="startup-recovery-primary"
          disabled={state.loading}
          onClick={() => void handleAction(
            release ? RECOVERY_ACTIONS.download : RECOVERY_ACTIONS.releaseNotes,
          )}
          className="dcc-startup-recovery-button dcc-startup-recovery-button-primary"
        >
          {t(release ? 'lifecycle.checkAndDownloadCompatible' : 'lifecycle.checkReleaseNotes')}
        </button>
        <button
          type="button"
          data-testid="startup-recovery-notes"
          onClick={() => void handleAction(RECOVERY_ACTIONS.releaseNotes)}
          className="dcc-startup-recovery-button"
        >
          {t('lifecycle.viewReleaseNotes')}
        </button>
        {!release && (
          <button
            type="button"
            data-testid="startup-recovery-refresh"
            disabled={state.loading}
            onClick={() => void handleAction(RECOVERY_ACTIONS.refresh)}
            className="dcc-startup-recovery-button"
          >
            {t('lifecycle.refreshReleaseCheck')}
          </button>
        )}
        <button
          type="button"
          data-testid="startup-recovery-retry"
          onClick={() => void handleAction(RECOVERY_ACTIONS.retry)}
          className="dcc-startup-recovery-button"
        >
          {t('lifecycle.retryStartup')}
        </button>
        <button
          type="button"
          data-testid="startup-recovery-exit"
          onClick={() => void handleAction(RECOVERY_ACTIONS.exit)}
          className="dcc-startup-recovery-button"
        >
          {t('lifecycle.exitStartup')}
        </button>
      </div>}
      <p className="dcc-startup-recovery-preserve">
        {t(preWriteFailure ? 'lifecycle.preserveData' : 'lifecycle.preserveDataMigration')}
      </p>
    </div>
  );
}
