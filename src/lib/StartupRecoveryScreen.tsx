import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { openExternalUrl } from '../api/workbenchCommands';
import { quitApp } from '../api/tauriCommands';
import { version as CURRENT_APP_VERSION } from '../../package.json';
import {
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
  if (userAgent.includes('linux')) return 'linux-x86_64';
  return null;
}

export interface StartupRecoveryScreenProps {
  reason: StartupRecoveryReason;
  requiredVersion?: string | null;
  detail?: string | null;
  platformKey?: string | null;
  probe?: Awaited<ReturnType<typeof probeCompatibleRelease>> | null;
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
  onRetry,
  onExit,
  preWriteFailure = true,
}: StartupRecoveryScreenProps) {
  const { t } = useTranslation();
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

  useEffect(() => {
    primaryRef.current?.focus();
  }, []);

  useEffect(() => {
    if (probe) return;
    let cancelled = false;
    const targetPlatform = platformKey ?? probePlatformKey();
    if (!targetPlatform) {
      setState({ checked: true, loading: false, release: null, manifestReady: false, offline: false });
      return;
    }
    setState((prev) => ({ ...prev, checked: false, loading: true }));
    void probeCompatibleRelease({
      currentVersion: CURRENT_APP_VERSION,
      platformKey: targetPlatform,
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
  }, [probe, requiredVersion, platformKey]);

  const handleAction = async (action: RecoveryAction) => {
    if (action === 'retry') {
      onRetry?.();
      return;
    }
    if (action === 'exit') {
      if (onExit) onExit();
      else await quitApp();
      return;
    }
    await openExternalUrl(recoveryActionUrl(action, state.release));
  };

  const titleKey = reason === 'newerProfile' ? 'newerProfileTitle' : 'storageFailureTitle';
  const detailKey = reason === 'newerProfile' ? 'newerProfileDetail' : 'storageFailureDetail';
  // The known data floor wins over a probe result that may still be too old.
  const minVersion = requiredVersion ?? state.release?.version ?? null;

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
      <img src="/branding/dcc-mcp-desktop-mark.svg" width={48} height={48} alt="" />
      <h1 id="desktop-startup-recovery-title" className="dcc-startup-recovery-title">
        {t(`lifecycle.${titleKey}`)}
      </h1>
      <p id="desktop-startup-recovery-detail" className="dcc-startup-recovery-detail">
        {detail || t(`lifecycle.${detailKey}`, {
          currentVersion: CURRENT_APP_VERSION,
          minVersion: minVersion ?? t('lifecycle.unknownVersion'),
        })}
      </p>
      <p className="dcc-startup-recovery-meta">
        {t('lifecycle.currentVersion', { version: CURRENT_APP_VERSION })}
        {minVersion ? ` · ${t('lifecycle.minCompatibleVersion', { version: minVersion })}` : ''}
      </p>
      {state.checked && !state.release && (
        <p className="dcc-startup-recovery-note" role="status">
          {t(state.offline ? 'lifecycle.recoveryOffline' : 'lifecycle.recoveryUnavailable')}
          {' '}
          <a
            href={recoveryActionUrl(RECOVERY_ACTIONS.releaseNotes, null)}
            onClick={(event) => {
              event.preventDefault();
              void handleAction(RECOVERY_ACTIONS.releaseNotes);
            }}
          >
            {t('lifecycle.releasesPage')}
          </a>
        </p>
      )}
      <div className="dcc-startup-recovery-actions">
        <button
          ref={primaryRef}
          type="button"
          data-testid="startup-recovery-primary"
          disabled={state.loading}
          onClick={() => void handleAction(
            state.release ? RECOVERY_ACTIONS.download : RECOVERY_ACTIONS.releaseNotes,
          )}
          className="dcc-startup-recovery-button dcc-startup-recovery-button-primary"
        >
          {t(state.release ? 'lifecycle.checkAndDownloadCompatible' : 'lifecycle.checkReleaseNotes')}
        </button>
        <button
          type="button"
          data-testid="startup-recovery-notes"
          onClick={() => void handleAction(RECOVERY_ACTIONS.releaseNotes)}
          className="dcc-startup-recovery-button"
        >
          {t('lifecycle.viewReleaseNotes')}
        </button>
        {onRetry && (
          <button
            type="button"
            data-testid="startup-recovery-retry"
            onClick={() => void handleAction(RECOVERY_ACTIONS.retry)}
            className="dcc-startup-recovery-button"
          >
            {t('lifecycle.retryStartup')}
          </button>
        )}
        {onExit && (
          <button
            type="button"
            data-testid="startup-recovery-exit"
            onClick={() => void handleAction(RECOVERY_ACTIONS.exit)}
            className="dcc-startup-recovery-button"
          >
            {t('lifecycle.exitStartup')}
          </button>
        )}
      </div>
      <p className="dcc-startup-recovery-preserve">
        {t(preWriteFailure ? 'lifecycle.preserveData' : 'lifecycle.preserveDataMigration')}
      </p>
    </div>
  );
}
