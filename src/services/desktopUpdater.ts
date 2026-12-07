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

export interface DesktopUpdateCheckResult {
  channel: DesktopReleaseChannel;
  endpoint: string;
  currentVersion: string;
  available: boolean;
  availableVersion?: string | null;
  notes?: string | null;
  pubDate?: string | null;
  downloadUrl?: string | null;
  target?: string | null;
  noReleasePublished: boolean;
  error?: string | null;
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
  autoUpdateEnabled: boolean;
  checkIntervalMinutes: number;
  currentVersion: string;
  availableVersion: string | null;
  notes: string | null;
  pubDate: string | null;
  endpoint: string;
  percent: number;
  downloadedBytes: number;
  totalBytes: number | null;
  lastCheckedAt: string | null;
  errorMessage: string | null;
  bannerDismissedVersion: string | null;

  setChannel: (channel: DesktopReleaseChannel, recheck?: boolean) => Promise<void>;
  setAutoUpdateEnabled: (enabled: boolean) => void;
  setCheckIntervalMinutes: (minutes: number) => void;
  dismissBanner: () => void;
  checkForUpdate: (options?: { silentAutoInstall?: boolean }) => Promise<void>;
  installUpdate: (options?: { restartAfterInstall?: boolean }) => Promise<void>;
}

const STORAGE_CHANNEL_KEY = 'dcc_desktop_update_channel';
const STORAGE_AUTO_KEY = 'dcc_desktop_auto_update';
const STORAGE_INTERVAL_KEY = 'dcc_desktop_update_interval_min';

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

function readStoredAutoUpdate(): boolean {
  try {
    if (typeof window !== 'undefined') {
      const raw = window.localStorage.getItem(STORAGE_AUTO_KEY);
      if (raw === 'false') return false;
      if (raw === 'true') return true;
    }
  } catch {
    // Ignore storage restriction
  }
  return true;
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

function writeStorage(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage restriction
  }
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

async function ensureProgressListener(): Promise<void> {
  if (progressListenerAttached || testInvokeOverride || !isTauriShell()) {
    return;
  }
  progressListenerAttached = true;
  try {
    const { listen } = await import('@tauri-apps/api/event');
    await listen<DesktopUpdateProgressPayload>('desktop://updater-progress', (event) => {
      const payload = event.payload;
      if (!payload) return;
      useDesktopUpdaterStore.setState({
        phase:
          payload.phase === 'installing'
            ? 'installing'
            : payload.phase === 'ready'
              ? 'ready'
              : 'downloading',
        percent: payload.percent,
        downloadedBytes: payload.downloadedBytes,
        totalBytes: payload.totalBytes ?? null,
      });
    });
  } catch {
    progressListenerAttached = false;
  }
}

const initialChannel = readStoredChannel();

export const useDesktopUpdaterStore = create<DesktopUpdaterState>((set, get) => ({
  phase: 'idle',
  channel: initialChannel,
  autoUpdateEnabled: readStoredAutoUpdate(),
  checkIntervalMinutes: readStoredInterval(),
  currentVersion: '0.1.1',
  availableVersion: null,
  notes: null,
  pubDate: null,
  endpoint: endpointForChannel(initialChannel),
  percent: 0,
  downloadedBytes: 0,
  totalBytes: null,
  lastCheckedAt: null,
  errorMessage: null,
  bannerDismissedVersion: null,

  setChannel: async (channel, recheck = true) => {
    writeStorage(STORAGE_CHANNEL_KEY, channel);
    set({
      channel,
      endpoint: endpointForChannel(channel),
      errorMessage: null,
    });
    if (recheck) {
      await get().checkForUpdate({ silentAutoInstall: false });
    }
  },

  setAutoUpdateEnabled: (enabled) => {
    writeStorage(STORAGE_AUTO_KEY, String(enabled));
    set({ autoUpdateEnabled: enabled });
  },

  setCheckIntervalMinutes: (minutes) => {
    const clamped = Math.max(5, Math.min(1440, Math.round(minutes)));
    writeStorage(STORAGE_INTERVAL_KEY, String(clamped));
    set({ checkIntervalMinutes: clamped });
  },

  dismissBanner: () => {
    set((s) => ({ bannerDismissedVersion: s.availableVersion }));
  },

  checkForUpdate: async (options) => {
    const current = get();
    if (current.phase === 'downloading' || current.phase === 'installing') {
      return;
    }

    if (!testInvokeOverride && !isTauriShell()) {
      set({
        phase: 'web-mode',
        lastCheckedAt: new Date().toISOString(),
        errorMessage: null,
      });
      return;
    }

    set({ phase: 'checking', errorMessage: null, percent: 0 });

    try {
      const res = await invokeTauri<DesktopUpdateCheckResult>('check_desktop_app_update', {
        channel: current.channel,
      });
      const nowIso = new Date().toISOString();

      if (res.error) {
        set({
          phase: 'error',
          currentVersion: res.currentVersion || current.currentVersion,
          endpoint: res.endpoint || current.endpoint,
          lastCheckedAt: nowIso,
          errorMessage: res.error,
        });
        return;
      }

      if (res.noReleasePublished) {
        set({
          phase: 'no-release',
          currentVersion: res.currentVersion || current.currentVersion,
          endpoint: res.endpoint || current.endpoint,
          availableVersion: null,
          notes: null,
          pubDate: null,
          lastCheckedAt: nowIso,
          errorMessage: null,
        });
        return;
      }

      if (res.available && res.availableVersion) {
        set({
          phase: 'available',
          currentVersion: res.currentVersion || current.currentVersion,
          endpoint: res.endpoint || current.endpoint,
          availableVersion: res.availableVersion,
          notes: res.notes ?? null,
          pubDate: res.pubDate ?? null,
          lastCheckedAt: nowIso,
          errorMessage: null,
        });

        if (options?.silentAutoInstall && get().autoUpdateEnabled) {
          await get().installUpdate({ restartAfterInstall: true });
        }
      } else {
        set({
          phase: 'current',
          currentVersion: res.currentVersion || current.currentVersion,
          endpoint: res.endpoint || current.endpoint,
          availableVersion: null,
          notes: null,
          pubDate: null,
          lastCheckedAt: nowIso,
          errorMessage: null,
        });
      }
    } catch (cause) {
      set({
        phase: 'error',
        lastCheckedAt: new Date().toISOString(),
        errorMessage: cause instanceof Error ? cause.message : String(cause),
      });
    }
  },

  installUpdate: async (options) => {
    const current = get();
    if (current.phase === 'downloading' || current.phase === 'installing') {
      return;
    }
    if (!testInvokeOverride && !isTauriShell()) {
      return;
    }

    await ensureProgressListener();
    set({
      phase: 'downloading',
      percent: 1,
      downloadedBytes: 0,
      totalBytes: null,
      errorMessage: null,
    });

    try {
      await invokeTauri<{ installed: boolean; version: string; restarting: boolean }>(
        'install_desktop_app_update',
        {
          channel: current.channel,
          restartAfterInstall: options?.restartAfterInstall ?? true,
        },
      );
      set({ phase: 'ready', percent: 100 });
    } catch (cause) {
      set({
        phase: 'error',
        errorMessage: cause instanceof Error ? cause.message : String(cause),
      });
    }
  },
}));

let daemonCleanup: (() => void) | null = null;

/**
 * Start the idempotent background update checker inside Tauri desktop windows.
 * Safe to invoke from `useEffect` in either `DesktopApp` or `MainWorkbench`.
 */
export function startDesktopAutoUpdateDaemon(): () => void {
  if (typeof window === 'undefined' || !isTauriShell()) {
    return () => {};
  }
  if (daemonCleanup) {
    return daemonCleanup;
  }

  const initialTimer = window.setTimeout(() => {
    const store = useDesktopUpdaterStore.getState();
    void store.checkForUpdate({ silentAutoInstall: store.autoUpdateEnabled });
  }, 6000);

  const periodicTimer = window.setInterval(() => {
    const store = useDesktopUpdaterStore.getState();
    void store.checkForUpdate({ silentAutoInstall: store.autoUpdateEnabled });
  }, Math.max(5, useDesktopUpdaterStore.getState().checkIntervalMinutes) * 60_000);

  daemonCleanup = () => {
    window.clearTimeout(initialTimer);
    window.clearInterval(periodicTimer);
    daemonCleanup = null;
  };
  return daemonCleanup;
}
