import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { version as appVersion } from '../package.json';
import {
  compareSimpleSemver,
  runFrontendStorageMigrations,
  STORAGE_LEDGER_KEY,
  type StorageLike,
} from './lib/storageMigration';
import { nativeRecoveryHints, type StartupRecoveryReason } from './lib/startupRecovery';
import { resolveWorkbenchEntrySurface, setDesktopCueMeshOrigin } from './platform/platformAdapter';
import { installTelemetryBridge } from './lib/telemetryLogger';
import { reportClientIncidents } from './lib/clientHealth';
import { installUiAuditBridge } from './lib/uiAuditRuntime';
import { installAppContractBridge } from './lib/appContract';

const navigationMs = () => Math.round(performance.now());
const entryMs = navigationMs();
let originMs: number;
let renderMs: number;

document.documentElement.dataset.theme = 'dark';
const isTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const prepareLocalOrigin = async () => {
  if (isTauri()) {
    await invoke<string>('get_local_cuemesh_origin').then(setDesktopCueMeshOrigin).catch(() => {});
  }
  originMs = navigationMs();
};

// Start the lookup before fetching styles and translations. Only the workspace
// modules capture the configured service address at import time.
function loadWorkspace<T>(load: () => Promise<T>) {
  const origin = prepareLocalOrigin();
  document.addEventListener('visibilitychange', syncStartupMotion);
  syncStartupMotion();
  const labels = import('./i18n').then(async ({ default: i18n }) => {
    const label = document.getElementById('desktop-startup-label');
    if (!label) return;
    if (originMs === undefined) {
      label.textContent = i18n.t('lifecycle.waitingForService');
      await origin;
    }
    label.textContent = i18n.t('lifecycle.openingWorkspace');
  });

  return Promise.all([origin.then(load), import('./styles/tokens.css'), labels])
    .then(([workspace]) => workspace);
}

const syncStartupMotion = () => {
  const dots = document.getElementById('desktop-startup-dots');
  if (dots) dots.hidden = document.hidden;
};

const emitStartupProgress = (stage: string, label: string, progress: number) => {
  if (!isTauri()) return;
  void emit('startup-progress', { stage, label, progress }).catch(() => {});
};

let revealRequested = false;
const revealMainWindow = (failed = false) => {
  document.removeEventListener('visibilitychange', syncStartupMotion);
  if (!isTauri() || revealRequested) return;
  revealRequested = true;
  const payload = failed
    ? { failed: true }
    : { timing: { entryMs, originMs, renderMs, commitMs: navigationMs() } };
  void invoke('complete_startup', payload)
    .then(() => {
      if (!failed) emitStartupProgress('ready', 'Workspace opened', 100);
    })
    .catch(() => {
      revealRequested = false;
      console.error('Main window reveal request failed');
    });
};

const renderStartupRecovery = (
  reason: StartupRecoveryReason,
  options: { requiredVersion?: string | null; detail?: string | null; preWriteFailure?: boolean } = {},
) => {
  const container = document.getElementById('root');
  if (!container) return;
  void Promise.all([
    import('react'),
    import('react-dom/client'),
    import('./i18n'),
    import('./styles/tokens.css'),
    import('./lib/StartupRecoveryScreen'),
  ])
    .then(([React, ReactDOM, , , { StartupRecoveryScreen }]) => {
      if (typeof ReactDOM.createRoot !== 'function') {
        throw new Error('Recovery renderer unavailable');
      }
      ReactDOM.createRoot(container).render(
        React.createElement(StartupRecoveryScreen, {
          reason,
          requiredVersion: options.requiredVersion ?? null,
          detail: options.detail ?? null,
          preWriteFailure: options.preWriteFailure ?? true,
          onRetry: () => window.location.reload(),
          onExit: () => {
            void import('./api/tauriCommands')
              .then(({ quitApp }) => quitApp())
              .catch(() => window.close());
          },
        }),
      );
    })
    .catch(() => {
      const message = document.getElementById('desktop-startup');
      if (message) {
        message.textContent = reason === 'newerProfile'
          ? 'Open this profile with a newer version of DCC Buddy.'
          : 'Keep this profile. Check storage access and free space, then retry.';
      }
    });
};

const reportStartupFailure = (
  error: unknown,
  reason: StartupRecoveryReason = 'storageFailure',
  options: { requiredVersion?: string | null; detail?: string | null; preWriteFailure?: boolean } = {},
) => {
  console.error('Desktop startup failed', error);
  renderStartupRecovery(reason, options);
  revealMainWindow(true);
};

/** Read-only look at the ledger floor written by a newer installation. */
function requiredVersionFromLedger(storage: StorageLike): string | null {
  const raw = storage.getItem(STORAGE_LEDGER_KEY);
  if (raw === null) return null;
  try {
    const ledger = JSON.parse(raw) as { lastAppVersion?: unknown; pendingAppVersion?: unknown };
    const candidates = [ledger?.lastAppVersion, ledger?.pendingAppVersion]
      .filter((value): value is string => typeof value === 'string')
      .filter((value) => compareSimpleSemver(value, appVersion) > 0);
    return candidates.length > 0
      ? candidates.reduce((newest, value) => compareSimpleSemver(value, newest) > 0 ? value : newest)
      : null;
  } catch {
    return null;
  }
}

function prepareStorage(): boolean {
  let reason: StartupRecoveryReason = 'storageFailure';
  let recoveryOptions: {
    requiredVersion?: string | null;
    detail?: string | null;
    preWriteFailure?: boolean;
  } = { preWriteFailure: false };
  try {
    const storage = window.localStorage;
    const report = runFrontendStorageMigrations(storage, appVersion);
    if (!storage || report.downgradeDetected) {
      if (report.downgradeDetected) {
        reason = 'newerProfile';
        recoveryOptions = {
          preWriteFailure: true,
          requiredVersion: requiredVersionFromLedger(storage)
            ?? nativeRecoveryHints(report.warnings.join(' ')).requiredVersion,
        };
      }
      throw new Error(report.warnings.join(' '));
    }
    recoveryOptions = { preWriteFailure: false };
    return true;
  } catch (error) {
    if (new URLSearchParams(window.location.search).get('window') === 'pet') {
      console.error('Pet storage initialization failed', error);
    } else {
      // Localization reads the saved language but does not hydrate workspace stores.
      reportStartupFailure(error, reason, recoveryOptions);
    }
    return false;
  }
}

const container = document.getElementById('root');
const storageRecoveryOptions = { preWriteFailure: false };
const monitorEntry = container && resolveWorkbenchEntrySurface() === 'monitor';
const storageReady = container && !monitorEntry ? prepareStorage() : false;
if (container && monitorEntry) {
  void Promise.all([
    import('./styles/tokens.css'),
    import('./i18n'),
    import('react'),
    import('react-dom/client'),
    import('./components/RootErrorBoundary'),
    import('./api/privateDisplay'),
    import('./components/viewport/PrivateDisplayMonitor'),
  ]).then(([, , React, ReactDOM, { RootErrorBoundary }, { resolveIsolatedMonitorScope }, { PrivateDisplayMonitor }]) => {
    const scope = resolveIsolatedMonitorScope(window.location.search);
    ReactDOM.createRoot(container).render(
      React.createElement(
        RootErrorBoundary,
        { surface: 'monitor' },
        React.createElement(
          'main',
          { className: 'flex h-screen w-screen flex-col overflow-hidden bg-[var(--dcc-canvas)]' },
          React.createElement(PrivateDisplayMonitor, { scope }),
        ),
      ),
    );
  });
} else if (container && storageReady) {
  if (isTauri()) {
    reportClientIncidents(issue => invoke<boolean>('report_client_issue', { issue }));
  }
  installTelemetryBridge();
  installUiAuditBridge();
  installAppContractBridge();

  const entrySurface = resolveWorkbenchEntrySurface();

  if (entrySurface === 'pet') {
    void Promise.all([
      import('./styles/tokens.css'),
      import('react'),
      import('react-dom/client'),
      import('./components/RootErrorBoundary'),
      import('./windows/pet/PetApp'),
    ]).then(([, React, ReactDOM, { RootErrorBoundary }, { default: PetApp }]) => {
      ReactDOM.createRoot(container).render(
        React.createElement(RootErrorBoundary, { surface: 'pet' }, React.createElement(PetApp)),
      );
    });
  } else if (entrySurface === 'personal') {
    emitStartupProgress('modules', 'Loading core modules and workspace state...', 38);
    void Promise.all([
      loadWorkspace(() => import('./windows/main/MainWorkbench')),
      import('react'),
      import('react-dom/client'),
      import('./components/RootErrorBoundary'),
      import('./windows/main/StartupCommit'),
    ])
      .then(([{ default: MainWorkbench }, React, ReactDOM, { RootErrorBoundary }, { StartupCommit }]) => {
        emitStartupProgress('workspace', 'Opening workspace...', 85);
        // MainWorkbench loads runtime data after mounting the cached shell.
        renderMs = navigationMs();
        ReactDOM.createRoot(container).render(
          React.createElement(
            StartupCommit,
            { onCommit: revealMainWindow },
            React.createElement(RootErrorBoundary, { surface: 'personal' }, React.createElement(MainWorkbench)),
          ),
        );
      })
      .catch((error) => reportStartupFailure(error, 'storageFailure', storageRecoveryOptions));
  } else {
    void loadWorkspace(() => import('./windows/main/DesktopApp'))
      .then(({ mountDesktop }) => {
        renderMs = navigationMs();
        mountDesktop(container, revealMainWindow);
      })
      .catch((error) => reportStartupFailure(error, 'storageFailure', storageRecoveryOptions));
  }
}
