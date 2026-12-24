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

// Older readers discard unknown fields when they rewrite a supported ledger.
// Reserve this wire value for unfinished migrations so their schema guard
// leaves the checkpoint intact. Completed ledgers keep their normal version.
const CHECKPOINT_SCHEMA = Number.MAX_SAFE_INTEGER;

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
  pendingAppVersion?: string;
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
  const left = pa.pre.split('.');
  const right = pb.pre.split('.');
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const x = left[i]!;
    const y = right[i]!;
    if (x === y) continue;
    const numericX = /^\d+$/.test(x);
    const numericY = /^\d+$/.test(y);
    if (numericX !== numericY) return numericX ? -1 : 1;
    // Numeric identifiers have no leading zeros and can exceed Number.MAX_SAFE_INTEGER.
    if (numericX && x.length !== y.length) return x.length - y.length;
    return x < y ? -1 : 1;
  }
  return left.length - right.length;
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
  'dcc_buddy_bootstrap_cache_v1',
];

function isManagedUserKey(key: string): boolean {
  // The workbench relies on this local history to reopen completed runs.
  // Migrations neither change it nor duplicate it into preference snapshots.
  if (key === 'dcc_buddy_run_traces_v1') return false;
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

const MIGRATED_KEYS = new Set([
  'dcc_desktop_workbench_mode', 'cuemesh_base_url', 'dcc_desktop_workbench_prefs',
  'dcc_desktop_update_channel', 'dcc_desktop_update_interval_min', 'dcc_desktop_skipped_version',
]);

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
    // Never drop the only copy of a preference a migration may replace or remove.
    if (val !== null && (val.length <= 64 * 1024 || MIGRATED_KEYS.has(key))) {
      snapshot[key] = val;
    }
  }
  if (Object.keys(snapshot).length === 0) return null;

  const safeFrom = fromVersion.replace(/[^a-zA-Z0-9._-]/g, '_');
  const safeTo = toVersion.replace(/[^a-zA-Z0-9._-]/g, '_');
  const backupKey = `${STORAGE_BACKUP_PREFIX}${safeFrom}_to_${safeTo}_${nowMs}`;
  storage.setItem(backupKey, JSON.stringify({ capturedAtMs: nowMs, snapshot }));

  return backupKey;
}

function pruneStorageBackups(storage: StorageLike, current: string): void {
  const allBackups = listStorageKeys(storage)
    .filter((k) => k !== current && k.startsWith(STORAGE_BACKUP_PREFIX) && /_to_.+_\d+$/.test(k))
    .sort((a, b) => {
      const ta = Number(a.split('_').pop() || '0');
      const tb = Number(b.split('_').pop() || '0');
      return ta - tb || a.localeCompare(b);
    });
  const excess = allBackups.length + 1 - MAX_STORAGE_BACKUPS;
  for (let i = 0; i < excess; i += 1) {
    storage.removeItem(allBackups[i]!);
  }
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

function writeCheckpoint(storage: StorageLike, ledger: FrontendStorageLedger): void {
  storage.setItem(STORAGE_LEDGER_KEY, JSON.stringify({
    ...ledger, schemaVersion: CHECKPOINT_SCHEMA, completedSchemaVersion: ledger.schemaVersion,
  }));
}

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
  const raw = storage.getItem(STORAGE_LEDGER_KEY);
  if (raw !== null) {
    const parsed = JSON.parse(raw) as FrontendStorageLedger & { completedSchemaVersion?: number };
    if (parsed?.schemaVersion === CHECKPOINT_SCHEMA && parsed.pendingAppVersion &&
        parsed.completedSchemaVersion !== undefined) {
      parsed.schemaVersion = parsed.completedSchemaVersion;
      delete parsed.completedSchemaVersion;
    }
    if (!parsed || !Number.isSafeInteger(parsed.schemaVersion) || parsed.schemaVersion < 0 ||
        typeof parsed.lastAppVersion !== 'string' || !parseSimpleSemver(parsed.lastAppVersion) ||
        (parsed.pendingAppVersion !== undefined && (typeof parsed.pendingAppVersion !== 'string' ||
          !parseSimpleSemver(parsed.pendingAppVersion)))) {
      throw new Error('Invalid DCC Buddy storage ledger');
    }
    existingLedger = {
      ...parsed,
      firstInstalledVersion: parsed.firstInstalledVersion || parsed.lastAppVersion,
      appliedMigrations: Array.isArray(parsed.appliedMigrations) ? parsed.appliedMigrations : [],
    };
  }

  const warnings: string[] = [];
  if (existingLedger && (
    existingLedger.schemaVersion > CURRENT_FRONTEND_SCHEMA_VERSION ||
    compareSimpleSemver(runningVersion, existingLedger.lastAppVersion) < 0 ||
    (existingLedger.pendingAppVersion && compareSimpleSemver(runningVersion, existingLedger.pendingAppVersion) < 0)
  )) {
    warnings.push('Newer DCC Buddy storage detected. Startup stopped.');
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

  const hasLegacyKeys = !existingLedger && listStorageKeys(storage).some(isManagedUserKey);
  const isFirstInstall = !existingLedger && !hasLegacyKeys;
  const previousSchemaVersion = existingLedger?.schemaVersion ?? 0;
  const previousAppVersion =
    existingLedger?.lastAppVersion ?? (hasLegacyKeys ? '0.1.0-legacy' : null);

  const upgradedAcrossVersions =
    previousAppVersion !== null &&
    (previousAppVersion === '0.1.0-legacy' ||
      compareSimpleSemver(runningVersion, previousAppVersion) > 0);
  const needsSchemaUpgrade = previousSchemaVersion < CURRENT_FRONTEND_SCHEMA_VERSION;

  const ledger: FrontendStorageLedger = existingLedger ?? {
    schemaVersion: 0,
    lastAppVersion: previousAppVersion ?? runningVersion,
    firstInstalledVersion: previousAppVersion ?? runningVersion,
    lastMigratedAtIso: iso,
    appliedMigrations: [],
  };
  const pending = ledger.pendingAppVersion;
  const needsMigration = needsSchemaUpgrade || upgradedAcrossVersions || Boolean(pending);
  if (pending && ledger.lastBackupKey && storage.getItem(ledger.lastBackupKey) === null) {
    throw new Error('Missing pending storage backup');
  }
  if (needsMigration && pending !== runningVersion) {
    const backup = !pending && !isFirstInstall
      ? createStorageBackup(storage, previousAppVersion ?? 'legacy', runningVersion, nowMs)
      : null;
    if (!pending) ledger.lastBackupKey = backup ?? undefined;
    ledger.pendingAppVersion = runningVersion;
    try {
      writeCheckpoint(storage, ledger);
    } catch (error) {
      if (backup) storage.removeItem(backup);
      throw error;
    }
  }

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
    writeCheckpoint(storage, ledger);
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

  if (needsMigration) {
    // If rotation is interrupted, the checkpoint still points to the original backup.
    if (ledger.lastBackupKey) pruneStorageBackups(storage, ledger.lastBackupKey);
    ledger.lastAppVersion = runningVersion;
    ledger.lastMigratedAtIso = iso;
    delete ledger.pendingAppVersion;
    storage.setItem(STORAGE_LEDGER_KEY, JSON.stringify(ledger));
  }

  const report: FrontendMigrationReport = {
    currentAppVersion: runningVersion,
    previousAppVersion,
    previousSchemaVersion,
    currentSchemaVersion: ledger.schemaVersion,
    isFirstInstall,
    upgradedAcrossVersions,
    downgradeDetected: false,
    backupKey: ledger.lastBackupKey ?? null,
    stepsApplied,
    warnings,
  };
  lastFrontendReport = report;
  return report;
}
