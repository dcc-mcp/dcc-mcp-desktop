/**
 * Ordered, idempotent frontend storage migration engine for DCC Buddy.
 *
 * Executes synchronously before React or Zustand stores hydrate so jumping
 * across arbitrary skipped releases (e.g. `0.1.0` -> `0.2.0`) upgrades
 * persisted browser/WebView2 preferences in a single pass with automatic
 * pre-upgrade snapshots and downgrade protection.
 */

export const CURRENT_FRONTEND_SCHEMA_VERSION = 3;
export const STORAGE_LEDGER_KEY = 'dcc_desktop_storage_ledger';
export const STORAGE_BACKUP_PREFIX = 'dcc_desktop_storage_backup_';
export const MAX_STORAGE_BACKUPS = 3;

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface AppliedFrontendMigration {
  id: number;
  name: string;
  introducedIn: string;
  fromAppVersion: string;
  toAppVersion: string;
  appliedAtIso: string;
  summary: string;
}

export interface FrontendStorageLedger {
  schemaVersion: number;
  lastAppVersion: string;
  firstInstalledVersion: string;
  lastMigratedAtIso: string;
  lastBackupKey?: string;
  appliedMigrations: AppliedFrontendMigration[];
}

export interface FrontendMigrationReport {
  currentAppVersion: string;
  previousAppVersion: string | null;
  previousSchemaVersion: number;
  currentSchemaVersion: number;
  isFirstInstall: boolean;
  upgradedAcrossVersions: boolean;
  downgradeDetected: boolean;
  backupKey: string | null;
  stepsApplied: AppliedFrontendMigration[];
  warnings: string[];
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  pre: string | null;
}

export function parseSimpleSemver(raw: string | null | undefined): ParsedSemver | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^[vV]/, '').split('+')[0]?.trim() || '';
  if (!cleaned) return null;
  const dashIdx = cleaned.indexOf('-');
  const core = dashIdx >= 0 ? cleaned.slice(0, dashIdx) : cleaned;
  const pre = dashIdx >= 0 ? cleaned.slice(dashIdx + 1).trim() || null : null;
  const parts = core.split('.');
  if (parts.length !== 3) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0)) return null;
  return { major: nums[0]!, minor: nums[1]!, patch: nums[2]!, pre };
}

export function compareSimpleSemver(a: string, b: string): number {
  const pa = parseSimpleSemver(a);
  const pb = parseSimpleSemver(b);
  if (!pa || !pb) return a.localeCompare(b);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === null) return 1;
  if (pb.pre === null) return -1;
  return pa.pre.localeCompare(pb.pre);
}

interface FrontendMigrationStep {
  id: number;
  name: string;
  introducedIn: string;
  apply: (storage: StorageLike, runningVersion: string) => string;
}

const EPHEMERAL_CACHE_KEYS = [
  'dcc_desktop_bootstrap_cache',
  'dcc_desktop_run_trace_cache',
];

function isManagedUserKey(key: string): boolean {
  if (key === STORAGE_LEDGER_KEY || key.startsWith(STORAGE_BACKUP_PREFIX)) {
    return false;
  }
  return (
    key.startsWith('dcc_') ||
    key.startsWith('dcc.') ||
    key.startsWith('cuemesh_')
  );
}

function listStorageKeys(storage: StorageLike): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const k = storage.key(i);
    if (k !== null) keys.push(k);
  }
  return keys;
}

function createStorageBackup(
  storage: StorageLike,
  fromVersion: string,
  toVersion: string,
  nowMs: number,
): string | null {
  const managedKeys = listStorageKeys(storage).filter(
    (k) => isManagedUserKey(k) && !EPHEMERAL_CACHE_KEYS.includes(k),
  );
  if (managedKeys.length === 0) return null;

  const snapshot: Record<string, string> = {};
  for (const key of managedKeys) {
    const val = storage.getItem(key);
    if (val !== null && val.length <= 64 * 1024) {
      snapshot[key] = val;
    }
  }
  if (Object.keys(snapshot).length === 0) return null;

  const safeFrom = fromVersion.replace(/[^a-zA-Z0-9._-]/g, '_');
  const safeTo = toVersion.replace(/[^a-zA-Z0-9._-]/g, '_');
  const backupKey = `${STORAGE_BACKUP_PREFIX}${safeFrom}_to_${safeTo}_${nowMs}`;
  storage.setItem(backupKey, JSON.stringify({ capturedAtMs: nowMs, snapshot }));

  // Retain only the newest MAX_STORAGE_BACKUPS snapshots.
  const allBackups = listStorageKeys(storage)
    .filter((k) => k.startsWith(STORAGE_BACKUP_PREFIX))
    .sort((a, b) => {
      const ta = Number(a.split('_').pop() || '0');
      const tb = Number(b.split('_').pop() || '0');
      return ta - tb || a.localeCompare(b);
    });
  const excess = allBackups.length - MAX_STORAGE_BACKUPS;
  for (let i = 0; i < excess; i += 1) {
    storage.removeItem(allBackups[i]!);
  }
  return backupKey;
}

const FRONTEND_MIGRATIONS: readonly FrontendMigrationStep[] = [
  {
    id: 1,
    name: 'normalize_legacy_workbench_mode_and_endpoints',
    introducedIn: '0.1.0',
    apply(storage) {
      const changes: string[] = [];
      const mode = storage.getItem('dcc_desktop_workbench_mode');
      if (mode === 'gateway') {
        storage.setItem('dcc_desktop_workbench_mode', 'personal');
        changes.push('mode:gateway->personal');
      }
      const baseUrl = storage.getItem('cuemesh_base_url');
      if (baseUrl !== null) {
        const trimmed = baseUrl.trim().replace(/\/+$/, '');
        if (!trimmed) {
          storage.removeItem('cuemesh_base_url');
          changes.push('cleared_empty_cuemesh_base_url');
        } else if (trimmed !== baseUrl) {
          storage.setItem('cuemesh_base_url', trimmed);
          changes.push('normalized_cuemesh_base_url');
        }
      }
      const rawPrefs = storage.getItem('dcc_desktop_workbench_prefs');
      if (rawPrefs !== null) {
        try {
          const parsed = JSON.parse(rawPrefs);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            storage.removeItem('dcc_desktop_workbench_prefs');
            changes.push('reset_invalid_workbench_prefs');
          }
        } catch {
          storage.removeItem('dcc_desktop_workbench_prefs');
          changes.push('reset_corrupt_workbench_prefs');
        }
      }
      return changes.length > 0 ? changes.join(', ') : 'legacy prefs already clean';
    },
  },
  {
    id: 2,
    name: 'invalidate_ephemeral_caches_across_version_jump',
    introducedIn: '0.1.8',
    apply(storage) {
      const cleared: string[] = [];
      for (const key of EPHEMERAL_CACHE_KEYS) {
        if (storage.getItem(key) !== null) {
          storage.removeItem(key);
          cleared.push(key);
        }
      }
      return cleared.length > 0 ? `cleared ${cleared.join(', ')}` : 'no stale caches present';
    },
  },
  {
    id: 3,
    name: 'sanitize_updater_and_layout_preferences',
    introducedIn: '0.2.0',
    apply(storage, runningVersion) {
      const notes: string[] = [];
      const chan = storage.getItem('dcc_desktop_update_channel');
      if (chan !== null && chan !== 'stable' && chan !== 'nightly') {
        storage.setItem('dcc_desktop_update_channel', 'stable');
        notes.push('reset_invalid_channel');
      }
      const intervalRaw = storage.getItem('dcc_desktop_update_interval_min');
      if (intervalRaw !== null) {
        const n = Number(intervalRaw);
        if (!Number.isFinite(n) || n < 5 || n > 1440) {
          storage.setItem('dcc_desktop_update_interval_min', '60');
          notes.push('clamped_update_interval');
        }
      }
      const skipped = storage.getItem('dcc_desktop_skipped_version')?.trim();
      if (skipped && compareSimpleSemver(skipped, runningVersion) <= 0) {
        storage.removeItem('dcc_desktop_skipped_version');
        notes.push(`cleared_obsolete_skipped_version:${skipped}`);
      }
      return notes.length > 0 ? notes.join(', ') : 'updater preferences valid';
    },
  },
];

let lastFrontendReport: FrontendMigrationReport | null = null;

export function getLastFrontendMigrationReport(): FrontendMigrationReport | null {
  return lastFrontendReport;
}

/**
 * Run all pending frontend storage migrations sequentially in one pass.
 * Safe to invoke unconditionally on app boot.
 */
export function runFrontendStorageMigrations(
  storage: StorageLike | null | undefined,
  runningVersion: string,
  nowMs: number = Date.now(),
): FrontendMigrationReport {
  const iso = new Date(nowMs).toISOString();
  if (!storage) {
    const empty: FrontendMigrationReport = {
      currentAppVersion: runningVersion,
      previousAppVersion: null,
      previousSchemaVersion: CURRENT_FRONTEND_SCHEMA_VERSION,
      currentSchemaVersion: CURRENT_FRONTEND_SCHEMA_VERSION,
      isFirstInstall: true,
      upgradedAcrossVersions: false,
      downgradeDetected: false,
      backupKey: null,
      stepsApplied: [],
      warnings: ['storage unavailable'],
    };
    lastFrontendReport = empty;
    return empty;
  }

  let existingLedger: FrontendStorageLedger | null = null;
  try {
    const raw = storage.getItem(STORAGE_LEDGER_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<FrontendStorageLedger>;
      if (
        parsed &&
        typeof parsed.schemaVersion === 'number' &&
        typeof parsed.lastAppVersion === 'string'
      ) {
        existingLedger = {
          schemaVersion: parsed.schemaVersion,
          lastAppVersion: parsed.lastAppVersion,
          firstInstalledVersion: parsed.firstInstalledVersion || parsed.lastAppVersion,
          lastMigratedAtIso: parsed.lastMigratedAtIso || iso,
          lastBackupKey: parsed.lastBackupKey,
          appliedMigrations: Array.isArray(parsed.appliedMigrations)
            ? parsed.appliedMigrations
            : [],
        };
      }
    }
  } catch {
    existingLedger = null;
  }

  const warnings: string[] = [];

  // Downgrade guard: never overwrite state produced by a newer schema version.
  if (existingLedger && existingLedger.schemaVersion > CURRENT_FRONTEND_SCHEMA_VERSION) {
    warnings.push(
      `Frontend storage schema v${existingLedger.schemaVersion} is newer than supported v${CURRENT_FRONTEND_SCHEMA_VERSION}; preserving existing state.`,
    );
    const downgradeReport: FrontendMigrationReport = {
      currentAppVersion: runningVersion,
      previousAppVersion: existingLedger.lastAppVersion,
      previousSchemaVersion: existingLedger.schemaVersion,
      currentSchemaVersion: CURRENT_FRONTEND_SCHEMA_VERSION,
      isFirstInstall: false,
      upgradedAcrossVersions: false,
      downgradeDetected: true,
      backupKey: existingLedger.lastBackupKey ?? null,
      stepsApplied: [],
      warnings,
    };
    lastFrontendReport = downgradeReport;
    return downgradeReport;
  }

  const hasLegacyKeys = listStorageKeys(storage).some(isManagedUserKey);
  const isFirstInstall = !existingLedger && !hasLegacyKeys;
  const previousSchemaVersion = existingLedger?.schemaVersion ?? 0;
  const previousAppVersion =
    existingLedger?.lastAppVersion ?? (hasLegacyKeys ? '0.1.0-legacy' : null);

  const upgradedAcrossVersions =
    previousAppVersion !== null &&
    (previousAppVersion === '0.1.0-legacy' ||
      compareSimpleSemver(runningVersion, previousAppVersion) > 0);
  const needsSchemaUpgrade = previousSchemaVersion < CURRENT_FRONTEND_SCHEMA_VERSION;

  let backupKey: string | null = null;
  if (!isFirstInstall && (needsSchemaUpgrade || upgradedAcrossVersions)) {
    try {
      backupKey = createStorageBackup(
        storage,
        previousAppVersion ?? 'legacy',
        runningVersion,
        nowMs,
      );
    } catch (err) {
      warnings.push(`Pre-upgrade storage backup skipped: ${String(err)}`);
    }
  }

  const ledger: FrontendStorageLedger = existingLedger ?? {
    schemaVersion: 0,
    lastAppVersion: previousAppVersion ?? runningVersion,
    firstInstalledVersion: previousAppVersion ?? runningVersion,
    lastMigratedAtIso: iso,
    appliedMigrations: [],
  };
  if (backupKey) ledger.lastBackupKey = backupKey;

  const stepsApplied: AppliedFrontendMigration[] = [];
  for (const step of FRONTEND_MIGRATIONS) {
    if (step.id <= ledger.schemaVersion) continue;
    const summary = step.apply(storage, runningVersion);
    const record: AppliedFrontendMigration = {
      id: step.id,
      name: step.name,
      introducedIn: step.introducedIn,
      fromAppVersion: previousAppVersion ?? runningVersion,
      toAppVersion: runningVersion,
      appliedAtIso: iso,
      summary,
    };
    ledger.schemaVersion = step.id;
    ledger.lastMigratedAtIso = iso;
    ledger.appliedMigrations.push(record);
    stepsApplied.push(record);
  }

  // Even when schemaVersion is already current, invalidate ephemeral caches & obsolete skippedVersion
  // whenever the user upgrades to a newer app version.
  if (upgradedAcrossVersions && !stepsApplied.some((s) => s.id === 2)) {
    FRONTEND_MIGRATIONS[1]?.apply(storage, runningVersion);
  }
  if (upgradedAcrossVersions && !stepsApplied.some((s) => s.id === 3)) {
    FRONTEND_MIGRATIONS[2]?.apply(storage, runningVersion);
  }

  ledger.lastAppVersion = runningVersion;
  ledger.lastMigratedAtIso = iso;
  try {
    storage.setItem(STORAGE_LEDGER_KEY, JSON.stringify(ledger));
  } catch (err) {
    warnings.push(`Failed to persist storage ledger: ${String(err)}`);
  }

  const report: FrontendMigrationReport = {
    currentAppVersion: runningVersion,
    previousAppVersion,
    previousSchemaVersion,
    currentSchemaVersion: ledger.schemaVersion,
    isFirstInstall,
    upgradedAcrossVersions,
    downgradeDetected: false,
    backupKey: backupKey ?? ledger.lastBackupKey ?? null,
    stepsApplied,
    warnings,
  };
  lastFrontendReport = report;
  return report;
}
