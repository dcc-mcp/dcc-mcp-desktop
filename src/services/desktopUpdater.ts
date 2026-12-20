/**
 * Single-responsibility Tauri v2 Desktop Client Auto-Updater service & store.
 *
 * - Decoupled from static `@tauri-apps/api` imports so Mobile HTTP / Web / Node
 *   environments never fail at module load.
 * - Supports runtime switching between `stable` (`latest.json`) and `nightly`
 *   (`latest-nightly.json`) signed GitHub Releases channels.
 * - Supports background periodic checks and user-toggleable silent auto-upgrade.
 */

import { create } from 'zustand';
import { version as bundledVersion } from '../../package.json';
import { isTauriShell } from '../platform/platformAdapter';

export type DesktopReleaseChannel = 'stable' | 'nightly';

export type DesktopUpdaterPhase =
  | 'idle'
  | 'checking'
  | 'current'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'ready'
  | 'no-release'
  | 'web-mode'
  | 'error';

export type DesktopUpdateNotesI18n = Partial<Record<'en-US' | 'zh-CN' | 'ja-JP', string>>;

export interface DesktopUpdateCheckResult {
  channel: DesktopReleaseChannel;
  endpoint: string;
  currentVersion: string;
  available: boolean;
  availableVersion?: string | null;
  notes?: string | null;
  notesI18n?: DesktopUpdateNotesI18n | null;
  pubDate?: string | null;
  downloadUrl?: string | null;
  target?: string | null;
  noReleasePublished: boolean;
  error?: string | null;
  isMultiVersionJump?: boolean;
  directUpgradeSupported?: boolean;
  bridgeRequiredVersion?: string | null;
  bridgeDownloadUrl?: string | null;
  compareChangelogUrl?: string | null;
}

export interface DesktopUpdateProgressPayload {
  phase: string;
  version: string;
  downloadedBytes: number;
  totalBytes?: number | null;
  percent: number;
}

export interface DesktopUpdaterState {
  phase: DesktopUpdaterPhase;
  channel: DesktopReleaseChannel;
  autoCheckEnabled: boolean;
  autoUpdateEnabled: boolean;
  checkIntervalMinutes: number;
  currentVersion: string;
  availableVersion: string | null;
  notes: string | null;
  notesI18n: DesktopUpdateNotesI18n | null;
  pubDate: string | null;
  isMultiVersionJump: boolean;
  directUpgradeSupported: boolean;
  bridgeRequiredVersion: string | null;
  bridgeDownloadUrl: string | null;
  compareChangelogUrl: string | null;
  endpoint: string;
  percent: number;
  downloadedBytes: number;
  totalBytes: number | null;
  lastCheckedAt: string | null;
  errorMessage: string | null;
  unconfirmedVersion?: string | null;
  bannerDismissedVersion: string | null;
  skippedVersion: string | null;
  updateModalOpen: boolean;

  setChannel: (channel: DesktopReleaseChannel, recheck?: boolean) => Promise<void>;
  setAutoCheckEnabled: (enabled: boolean) => void;
  setAutoUpdateEnabled: (enabled: boolean) => void;
  setCheckIntervalMinutes: (minutes: number) => void;
  dismissBanner: () => void;
  skipVersion: (version?: string) => void;
  clearSkippedVersion: () => void;
  openUpdateModal: () => void;
  closeUpdateModal: () => void;
  checkForUpdate: (options?: { silentAutoInstall?: boolean }) => Promise<void>;
  installUpdate: (options?: { restartAfterInstall?: boolean }) => Promise<void>;
}

const STORAGE_CHANNEL_KEY = 'dcc_desktop_update_channel';
const STORAGE_CHECK_KEY = 'dcc_desktop_auto_check';
const STORAGE_AUTO_KEY = 'dcc_desktop_auto_update';
const STORAGE_INTERVAL_KEY = 'dcc_desktop_update_interval_min';
const STORAGE_SKIPPED_KEY = 'dcc_desktop_skipped_version';

const STABLE_ENDPOINT =
  'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/latest/download/latest.json';
const NIGHTLY_ENDPOINT =
  'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/nightly/latest-nightly.json';

function readStoredChannel(): DesktopReleaseChannel {
  try {
    if (typeof window !== 'undefined') {
      const raw = window.localStorage.getItem(STORAGE_CHANNEL_KEY);
      if (raw === 'nightly') return 'nightly';
    }
  } catch {
    // Ignore storage restriction
  }
  return 'stable';
}

function readStoredFlag(key: string, fallback: boolean): boolean {
  try {
    if (typeof window !== 'undefined') {
      const raw = window.localStorage.getItem(key);
      if (raw === 'false') return false;
      if (raw === 'true') return true;
    }
  } catch {
    // Ignore storage restriction
  }
  return fallback;
}

function readStoredInterval(): number {
  try {
    if (typeof window !== 'undefined') {
      const raw = Number(window.localStorage.getItem(STORAGE_INTERVAL_KEY));
      if (Number.isFinite(raw) && raw >= 5 && raw <= 1440) {
        return Math.round(raw);
      }
    }
  } catch {
    // Ignore storage restriction
  }
  return 60;
}

function readStoredSkippedVersion(): string | null {
  try {
    if (typeof window !== 'undefined') {
      const raw = window.localStorage.getItem(STORAGE_SKIPPED_KEY)?.trim();
      if (raw) return raw;
    }
  } catch {
    // Ignore storage restriction
  }
  return null;
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage restriction
  }
}

function removeStorage(key: string): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage restriction
  }
}

/**
 * Whether the subtle titlebar/rail update indicator should be shown.
 * Background errors never interrupt the main workspace chrome.
 */
export function isDesktopUpdateIndicatorVisible(
  state: Pick<
    DesktopUpdaterState,
    'phase' | 'availableVersion' | 'bannerDismissedVersion' | 'skippedVersion'
  >,
): boolean {
  if (!state.availableVersion) return false;
  if (state.phase === 'downloading' || state.phase === 'installing' || state.phase === 'ready') {
    return true;
  }
  if (state.phase !== 'available') return false;
  if (state.bannerDismissedVersion === state.availableVersion) return false;
  if (state.skippedVersion === state.availableVersion) return false;
  return true;
}

export function endpointForChannel(channel: DesktopReleaseChannel): string {
  return channel === 'nightly' ? NIGHTLY_ENDPOINT : STABLE_ENDPOINT;
}

export function formatByteSize(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type TauriInvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
let testInvokeOverride: TauriInvokeFn | null = null;

/**
 * Test hook allowing deterministic unit verification without a live WebView2 shell.
 */
export function __setUpdaterInvokeForTests(fn: TauriInvokeFn | null): void {
  testInvokeOverride = fn;
}

async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (testInvokeOverride) {
    return testInvokeOverride<T>(cmd, args);
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

let progressListenerAttached = false;
let restartUnconfirmed = false;

async function ensureProgressListener(): Promise<void> {
  if (progressListenerAttached || testInvokeOverride || !isTauriShell()) {
    return;
  }
  progressListenerAttached = true;
  try {
    const { listen } = await import('@tauri-apps/api/event');
    await listen<DesktopUpdateProgressPayload>('desktop://updater-progress', (event) => {
      const payload = event.payload;
      const state = useDesktopUpdaterStore.getState();
      if (!payload || payload.version !== state.availableVersion ||
          (state.phase !== 'downloading' && state.phase !== 'installing')) return;
      // The command's return is authoritative. Its advisory 'ready' event
      // must not unlock a second check/install while the command is in flight.
      if (payload.phase === 'ready') return;
      useDesktopUpdaterStore.setState({
        phase: payload.phase === 'installing' ? 'installing' : 'downloading',
        percent: payload.percent,
        downloadedBytes: payload.downloadedBytes,
        totalBytes: payload.totalBytes ?? null,
      });
    });
  } catch {
    progressListenerAttached = false;
  }
}

const emptyRelease = {
  availableVersion: null,
  notes: null,
  notesI18n: null,
  pubDate: null,
  isMultiVersionJump: false,
  directUpgradeSupported: true,
  bridgeRequiredVersion: null,
  bridgeDownloadUrl: null,
  compareChangelogUrl: null,
};
const initialChannel = readStoredChannel();
// Checking a different channel waits for the old transport call, but must never
// publish its result (even if the user switches away and then switches back).
let channelRevision = 0;
let policyRevision = 0;
let pendingCheck: { revision: number; backgroundOnly: boolean; promise: Promise<void> } | null = null;

function installAllowed(revision: number): boolean {
  const state = useDesktopUpdaterStore.getState();
  return !restartUnconfirmed && revision === policyRevision && state.autoCheckEnabled && state.autoUpdateEnabled;
}

export const useDesktopUpdaterStore = create<DesktopUpdaterState>((set, get) => ({
  phase: 'idle',
  channel: initialChannel,
  autoCheckEnabled: readStoredFlag(STORAGE_CHECK_KEY, true),
  autoUpdateEnabled: readStoredFlag(STORAGE_AUTO_KEY, false),
  checkIntervalMinutes: readStoredInterval(),
  currentVersion: bundledVersion,
  ...emptyRelease,
  endpoint: endpointForChannel(initialChannel),
  percent: 0,
  downloadedBytes: 0,
  totalBytes: null,
  lastCheckedAt: null,
  errorMessage: null,
  bannerDismissedVersion: null,
  skippedVersion: readStoredSkippedVersion(),
  updateModalOpen: false,

  setChannel: async (channel, recheck = get().autoCheckEnabled) => {
    const { phase } = get();
    if (phase === 'downloading' || phase === 'installing') return;
    if (get().channel !== channel) {
      channelRevision++;
      writeStorage(STORAGE_CHANNEL_KEY, channel);
      set({
        channel, phase: 'idle', endpoint: endpointForChannel(channel), ...emptyRelease,
        percent: 0, downloadedBytes: 0, totalBytes: null, lastCheckedAt: null,
        bannerDismissedVersion: null, errorMessage: null, updateModalOpen: false,
      });
    }
    if (recheck) {
      await get().checkForUpdate({ silentAutoInstall: false });
    }
  },

  setAutoCheckEnabled: (enabled) => {
    if (enabled !== get().autoCheckEnabled) policyRevision++;
    writeStorage(STORAGE_CHECK_KEY, String(enabled));
    set({ autoCheckEnabled: enabled });
  },

  setAutoUpdateEnabled: (enabled) => {
    if (enabled !== get().autoUpdateEnabled) policyRevision++;
    writeStorage(STORAGE_AUTO_KEY, String(enabled));
    set({ autoUpdateEnabled: enabled });
  },

  setCheckIntervalMinutes: (minutes) => {
    if (!Number.isFinite(minutes)) return;
    const clamped = Math.max(5, Math.min(1440, Math.round(minutes)));
    writeStorage(STORAGE_INTERVAL_KEY, String(clamped));
    set({ checkIntervalMinutes: clamped });
  },

  dismissBanner: () => {
    set((s) => ({ bannerDismissedVersion: s.availableVersion, updateModalOpen: false }));
  },

  skipVersion: (version) => {
    const target = (version ?? get().availableVersion)?.trim() || null;
    if (!target) {
      set({ updateModalOpen: false });
      return;
    }
    writeStorage(STORAGE_SKIPPED_KEY, target);
    set({
      skippedVersion: target,
      bannerDismissedVersion: target,
      updateModalOpen: false,
    });
  },

  clearSkippedVersion: () => {
    removeStorage(STORAGE_SKIPPED_KEY);
    set({ skippedVersion: null });
  },

  openUpdateModal: () => {
    if (!get().availableVersion) return;
    set({ updateModalOpen: true });
  },

  closeUpdateModal: () => {
    set({ updateModalOpen: false });
  },

  checkForUpdate: async (options) => {
    const background = options?.silentAutoInstall === true;
    if (background && !testInvokeOverride && isTauriShell()) await consumePostUpdateHandoff();
    if (background && restartUnconfirmed) return;
    const { channel, phase, autoCheckEnabled } = get();
    if ((background && !autoCheckEnabled) || phase === 'downloading' || phase === 'installing') return;
    if (!testInvokeOverride && !isTauriShell()) {
      set({ ...emptyRelease, phase: 'web-mode', lastCheckedAt: new Date().toISOString(), errorMessage: null });
      return;
    }

    const revision = channelRevision;
    const policy = policyRevision;
    while (pendingCheck) {
      if (pendingCheck.revision === revision) {
        // Coalescing a Check now click must never upgrade it to an install.
        if (!background) pendingCheck.backgroundOnly = false;
        return pendingCheck.promise;
      }
      await pendingCheck.promise;
      if (revision !== channelRevision || (background && policy !== policyRevision)) return;
    }

    // Publish the shared promise before any synchronous store subscribers run.
    const job = { revision, backgroundOnly: background, promise: null as Promise<void> };
    pendingCheck = job;
    job.promise = Promise.resolve().then(async () => {
      if (revision !== channelRevision) return;
      if (job.backgroundOnly && !get().autoCheckEnabled) {
        set({ phase: 'idle' });
        return;
      }
      try {
        const result = await invokeTauri<DesktopUpdateCheckResult>('check_desktop_app_update', { channel });
        if (revision !== channelRevision) return;
        if (result.channel !== channel) throw new Error('Unexpected desktop update channel');
        const summary = {
          currentVersion: result.currentVersion || get().currentVersion,
          endpoint: result.endpoint || endpointForChannel(channel),
          lastCheckedAt: new Date().toISOString(),
        };
        if (result.error || result.noReleasePublished || !result.available || !result.availableVersion) {
          set({
            ...summary, ...emptyRelease, errorMessage: result.error || null,
            phase: result.error ? 'error' : result.noReleasePublished ? 'no-release' : 'current',
          });
          return;
        }
        const directSupported = result.directUpgradeSupported !== false;
        set({
          ...summary,
          phase: 'available',
          errorMessage: null,
          availableVersion: result.availableVersion,
          notes: result.notes ?? null,
          notesI18n: result.notesI18n ?? null,
          pubDate: result.pubDate ?? null,
          isMultiVersionJump: Boolean(result.isMultiVersionJump),
          directUpgradeSupported: directSupported,
          bridgeRequiredVersion: result.bridgeRequiredVersion ?? null,
          bridgeDownloadUrl: result.bridgeDownloadUrl ?? null,
          compareChangelogUrl: result.compareChangelogUrl ?? null,
        });
        if (
          directSupported &&
          job.backgroundOnly &&
          revision === channelRevision &&
          installAllowed(policy)
        ) {
          await installCheckedUpdate(true, () => job.backgroundOnly && installAllowed(policy));
        }
      } catch (cause) {
        if (revision === channelRevision) {
          set({ ...emptyRelease, phase: 'error', lastCheckedAt: new Date().toISOString(),
            errorMessage: cause instanceof Error ? cause.message : String(cause) });
        }
      }
    }).finally(() => { pendingCheck = null; });
    set({ ...emptyRelease, phase: 'checking', errorMessage: null, unconfirmedVersion: null, percent: 0 });
    return job.promise;
  },

  installUpdate: (options) => installCheckedUpdate(options?.restartAfterInstall ?? true),
}));

async function installCheckedUpdate(restartAfterInstall: boolean, stillAllowed = () => true): Promise<void> {
  const { getState, setState } = useDesktopUpdaterStore;
  const { phase, channel, availableVersion, directUpgradeSupported, bridgeRequiredVersion } =
    getState();
  if (phase !== 'available' || !availableVersion || (!testInvokeOverride && !isTauriShell())) return;
  if (!directUpgradeSupported) {
    setState({
      phase: 'error',
      errorMessage: `Direct upgrade to v${availableVersion} requires installing bridge release v${bridgeRequiredVersion || 'intermediate'} first.`,
    });
    return;
  }
  // Claim the target before awaiting listener setup so two buttons cannot start two installs.
  setState({ phase: 'downloading', percent: 1, downloadedBytes: 0, totalBytes: null, errorMessage: null });
  try {
    await ensureProgressListener();
    if (!stillAllowed()) {
      setState({ phase: 'available', percent: 0 });
      return;
    }
    const receipt = await invokeTauri<{ installed: boolean; version: string }>(
      'install_desktop_app_update', { channel, expectedVersion: availableVersion, restartAfterInstall },
    );
    if (!receipt?.installed || receipt.version !== availableVersion) {
      throw new Error('The installer did not confirm the selected version. Check for updates again.');
    }
    restartUnconfirmed = false;
    setState({ phase: 'ready', percent: 100 });
  } catch (cause) {
    restartUnconfirmed = true;
    setState({ phase: 'error', errorMessage: cause instanceof Error ? cause.message : String(cause) });
  }
}

type UpdateClock = Pick<Window, 'setTimeout' | 'clearTimeout'>;
let schedule: { owners: number; dispose: () => void } | null = null;

/** Attach one owner to the native updater's shared, testable timer loop. */
export function attachDesktopUpdateSchedule(clock: UpdateClock): () => void {
  if (!schedule) {
    let timer: number | undefined;
    let active = true;
    const stopTimer = () => {
      if (timer !== undefined) clock.clearTimeout(timer);
      timer = undefined;
    };
    const arm = (delay: number) => {
      stopTimer();
      if (!active || !useDesktopUpdaterStore.getState().autoCheckEnabled) return;
      timer = clock.setTimeout(() => {
        const state = useDesktopUpdaterStore.getState();
        if (!active || !state.autoCheckEnabled) return;
        // Only the daemon requests silent installation; the store verifies the
        // current policy as well as the captured policy before native dispatch.
        arm(state.checkIntervalMinutes * 60_000);
        void state.checkForUpdate({ silentAutoInstall: true });
      }, delay);
    };
    const unsubscribe = useDesktopUpdaterStore.subscribe((state, previous) => {
      if (state.autoCheckEnabled !== previous.autoCheckEnabled) arm(1500);
      else if (state.checkIntervalMinutes !== previous.checkIntervalMinutes) arm(state.checkIntervalMinutes * 60_000);
    });
    arm(1500);
    schedule = { owners: 0, dispose() {
      active = false;
      stopTimer();
      unsubscribe();
      policyRevision++; // an outstanding background check cannot install after final unmount
    } };
  }
  const attached = schedule;
  attached.owners++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--attached.owners === 0) {
      attached.dispose();
      schedule = null;
    }
  };
}

/** DesktopApp and MainWorkbench may be mounted independently or together. */
export function startDesktopAutoUpdateDaemon(): () => void {
  return typeof window !== 'undefined' && isTauriShell() ? attachDesktopUpdateSchedule(window) : () => {};
}

export interface PostUpdateHandoff {
  fromVersion: string;
  toVersion: string;
  updatedAtMs: number;
}

/**
 * Consume the one-shot post-update handoff marker written before an OS update
 * restart so the newly launched desktop client can trigger an immediate Gateway,
 * CueMesh, and live DCC instance reconnect burst.
 */
let startupHandoff: Promise<PostUpdateHandoff | null> | undefined;
export function consumePostUpdateHandoff(): Promise<PostUpdateHandoff | null> {
  if (testInvokeOverride) return readStartupHandoff();
  return startupHandoff ??= readStartupHandoff();
}

async function readStartupHandoff(): Promise<PostUpdateHandoff | null> {
  if (!testInvokeOverride && !isTauriShell()) return null;
  try {
    const result = await invokeTauri<PostUpdateHandoff | null>('consume_post_update_handoff');
    if (result?.toVersion && result.toVersion !== bundledVersion) {
      restartUnconfirmed = true;
      channelRevision++;
      policyRevision++;
      useDesktopUpdaterStore.setState({
        ...emptyRelease, phase: 'error', unconfirmedVersion: result.toVersion,
        errorMessage: `DCC Buddy is still running v${bundledVersion}. The update to v${result.toVersion} was not confirmed. Check for updates again.`,
      });
      return null;
    }
    return result && result.toVersion ? result : null;
  } catch {
    restartUnconfirmed = true;
    useDesktopUpdaterStore.setState({
      phase: 'error', errorMessage: 'Could not verify the last update. Check for updates manually.',
    });
    return null;
  }
}

export interface AppliedDiskMigrationRecord {
  id: number;
  name: string;
  introducedIn: string;
  fromAppVersion: string;
  toAppVersion: string;
  appliedAtMs: number;
  summary: string;
}

export interface DesktopMigrationStatus {
  currentAppVersion: string;
  previousAppVersion: string | null;
  previousSchemaVersion: number;
  currentSchemaVersion: number;
  isFirstInstall: boolean;
  upgradedAcrossVersions: boolean;
  downgradeDetected: boolean;
  backupDir: string | null;
  stepsApplied: AppliedDiskMigrationRecord[];
  warnings: string[];
  error: string | null;
}

/** Read the startup disk migration report from the Tauri backend. */
export async function fetchDesktopMigrationStatus(): Promise<DesktopMigrationStatus | null> {
  if (!testInvokeOverride && !isTauriShell()) return null;
  try {
    return await invokeTauri<DesktopMigrationStatus>('get_migration_status');
  } catch {
    return null;
  }
}
