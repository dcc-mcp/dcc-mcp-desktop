import { describe, expect, it } from 'vitest';
import {
  CURRENT_FRONTEND_SCHEMA_VERSION,
  MAX_STORAGE_BACKUPS,
  compareSimpleSemver,
  runFrontendStorageMigrations,
  STORAGE_BACKUP_PREFIX,
  STORAGE_LEDGER_KEY,
  type StorageLike,
} from './storageMigration';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike & {
  dump(): Record<string, string>;
} {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
    removeItem(key: string) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

describe('frontend cross-version storage migration engine', () => {
  it('migrates an unversioned 0.1.0 localStorage snapshot directly to 0.2.0 in one pass', () => {
    const storage = createMemoryStorage({
      dcc_desktop_workbench_mode: 'gateway',
      cuemesh_base_url: 'http://127.0.0.1:7474///',
      dcc_desktop_workbench_prefs: '{corrupt-json',
      dcc_desktop_bootstrap_cache: '{"stale":true}',
      dcc_desktop_run_trace_cache: '{"oldTrace":1}',
      dcc_desktop_update_channel: 'unknown-legacy',
      dcc_desktop_update_interval_min: '99999',
      dcc_desktop_skipped_version: '0.1.5',
      dcc_custom_user_pref: 'preserve-me',
    });

    const report = runFrontendStorageMigrations(storage, '0.2.0', 1797490000000);
    expect(report.isFirstInstall).toBe(false);
    expect(report.upgradedAcrossVersions).toBe(true);
    expect(report.downgradeDetected).toBe(false);
    expect(report.previousSchemaVersion).toBe(0);
    expect(report.currentSchemaVersion).toBe(CURRENT_FRONTEND_SCHEMA_VERSION);
    expect(report.stepsApplied).toHaveLength(CURRENT_FRONTEND_SCHEMA_VERSION);
    expect(report.backupKey).toBeTruthy();

    expect(storage.getItem('dcc_desktop_workbench_mode')).toBe('personal');
    expect(storage.getItem('cuemesh_base_url')).toBe('http://127.0.0.1:7474');
    expect(storage.getItem('dcc_desktop_workbench_prefs')).toBeNull();
    expect(storage.getItem('dcc_desktop_bootstrap_cache')).toBeNull();
    expect(storage.getItem('dcc_desktop_run_trace_cache')).toBeNull();
    expect(storage.getItem('dcc_desktop_update_channel')).toBe('stable');
    expect(storage.getItem('dcc_desktop_update_interval_min')).toBe('60');
    expect(storage.getItem('dcc_desktop_skipped_version')).toBeNull();
    // User-authored settings survive untouched.
    expect(storage.getItem('dcc_custom_user_pref')).toBe('preserve-me');

    // Second startup at 0.2.0 must be 100% idempotent.
    const second = runFrontendStorageMigrations(storage, '0.2.0', 1797490005000);
    expect(second.stepsApplied).toHaveLength(0);
    expect(second.upgradedAcrossVersions).toBe(false);
    expect(second.currentSchemaVersion).toBe(CURRENT_FRONTEND_SCHEMA_VERSION);
  });

  it('converges to identical final state whether upgrading directly (0.1.0 -> 0.2.0) or incrementally', () => {
    const initial = {
      dcc_desktop_workbench_mode: 'gateway',
      cuemesh_base_url: 'http://127.0.0.1:7474/',
      dcc_desktop_skipped_version: '0.1.4',
      dcc_desktop_update_channel: 'nightly',
    };
    const directStorage = createMemoryStorage(initial);
    runFrontendStorageMigrations(directStorage, '0.2.0', 1000);

    const stepStorage = createMemoryStorage(initial);
    runFrontendStorageMigrations(stepStorage, '0.1.5', 1000);
    runFrontendStorageMigrations(stepStorage, '0.2.0', 2000);

    for (const key of [
      'dcc_desktop_workbench_mode',
      'cuemesh_base_url',
      'dcc_desktop_skipped_version',
      'dcc_desktop_update_channel',
    ]) {
      expect(directStorage.getItem(key)).toBe(stepStorage.getItem(key));
    }
  });

  it('protects newer storage schemas from accidental downgrades', () => {
    const storage = createMemoryStorage({
      [STORAGE_LEDGER_KEY]: JSON.stringify({
        schemaVersion: CURRENT_FRONTEND_SCHEMA_VERSION + 5,
        lastAppVersion: '0.9.0',
        firstInstalledVersion: '0.1.0',
        lastMigratedAtIso: '2026-12-17T00:00:00.000Z',
        appliedMigrations: [],
      }),
      dcc_desktop_workbench_mode: 'gateway',
    });

    const report = runFrontendStorageMigrations(storage, '0.2.0', 5000);
    expect(report.downgradeDetected).toBe(true);
    expect(report.stepsApplied).toHaveLength(0);
    // Must not overwrite future schema state or ledger.
    expect(storage.getItem('dcc_desktop_workbench_mode')).toBe('gateway');
    const ledger = JSON.parse(storage.getItem(STORAGE_LEDGER_KEY)!);
    expect(ledger.schemaVersion).toBe(CURRENT_FRONTEND_SCHEMA_VERSION + 5);
  });

  it('rotates pre-upgrade storage backups to at most MAX_STORAGE_BACKUPS entries', () => {
    const storage = createMemoryStorage({ dcc_custom_pref: 'v' });
    for (let i = 1; i <= 6; i += 1) {
      runFrontendStorageMigrations(storage, `0.${i}.0`, 1000 + i);
    }
    const backups = Object.keys(storage.dump()).filter((k) =>
      k.startsWith(STORAGE_BACKUP_PREFIX),
    );
    expect(backups.length).toBeLessThanOrEqual(MAX_STORAGE_BACKUPS);
  });

  it('does not rewrite current data on restart or an older app with the same schema', () => {
    const storage = createMemoryStorage({ dcc_buddy_workbench_prefs_v2: '{"value":"old"}' });
    runFrontendStorageMigrations(storage, '0.1.14', 1000);
    storage.setItem('dcc_buddy_workbench_prefs_v2', '{"value":"new"}');
    const before = storage.dump();
    runFrontendStorageMigrations(storage, '0.1.14', 2000);
    expect(storage.dump()).toEqual(before);
    expect(runFrontendStorageMigrations(storage, '0.1.10', 3000).downgradeDetected).toBe(true);
    expect(storage.dump()).toEqual(before);
    const reopened = runFrontendStorageMigrations(storage, '0.1.14', 4000);
    expect(storage.dump()).toEqual(before);
    expect(storage.getItem('dcc_buddy_workbench_prefs_v2')).toBe('{"value":"new"}');
    expect(JSON.parse(storage.getItem(reopened.backupKey!)!).snapshot.dcc_buddy_workbench_prefs_v2)
      .toBe('{"value":"old"}');
  });

  it('never treats an unreadable ledger or a failed backup as permission to migrate', () => {
    const initial = { dcc_desktop_workbench_mode: 'gateway' };
    for (const value of ['{broken', '{}', '{"schemaVersion":-1,"lastAppVersion":"0.1.0"}']) {
      const storage = createMemoryStorage({ ...initial, [STORAGE_LEDGER_KEY]: value });
      const before = storage.dump();
      expect(() => runFrontendStorageMigrations(storage, '0.2.0')).toThrow();
      expect(storage.dump()).toEqual(before);
    }
    const full = createMemoryStorage(initial);
    full.setItem = () => { throw new Error('quota'); };
    expect(() => runFrontendStorageMigrations(full, '0.2.0')).toThrow('quota');
    expect(full.dump()).toEqual(initial);
  });

  it('keeps the original backup across repeated interruptions and resumes from a checkpoint', () => {
    const storage = createMemoryStorage({
      dcc_desktop_workbench_mode: 'gateway',
      dcc_desktop_update_channel: 'old',
    });
    const write = storage.setItem;
    storage.setItem = (key, value) => {
      if (key === 'dcc_desktop_update_channel') throw new Error('interrupted');
      write(key, value);
    };
    for (let i = 1; i <= MAX_STORAGE_BACKUPS + 1; i++) {
      expect(() => runFrontendStorageMigrations(storage, '0.2.0', i)).toThrow('interrupted');
    }
    const backups = Object.keys(storage.dump()).filter((key) => key.startsWith(STORAGE_BACKUP_PREFIX));
    expect(backups).toHaveLength(1);
    expect(JSON.parse(storage.getItem(backups[0]!)!).snapshot.dcc_desktop_workbench_mode).toBe('gateway');
    expect(runFrontendStorageMigrations(storage, '0.1.9').downgradeDetected).toBe(true);
    storage.setItem = write;
    const report = runFrontendStorageMigrations(storage, '0.2.0');
    expect(report.stepsApplied.map((step) => step.id)).toEqual([3]);
    expect(report.backupKey).toBe(backups[0]);
    expect(storage.getItem('dcc_desktop_update_channel')).toBe('stable');
  });

  it('propagates a failed final ledger write and safely retries it', () => {
    const storage = createMemoryStorage({ dcc_desktop_workbench_mode: 'gateway' });
    const write = storage.setItem;
    storage.setItem = (key, value) => {
      if (key === STORAGE_LEDGER_KEY && JSON.parse(value).lastAppVersion === '0.2.0') {
        throw new Error('ledger full');
      }
      write(key, value);
    };
    expect(() => runFrontendStorageMigrations(storage, '0.2.0')).toThrow('ledger full');
    storage.setItem = write;
    expect(runFrontendStorageMigrations(storage, '0.2.0').stepsApplied).toHaveLength(0);
    expect(JSON.parse(storage.getItem(STORAGE_LEDGER_KEY)!).lastAppVersion).toBe('0.2.0');
  });

  it('orders prerelease identifiers before comparing saved and pending versions', () => {
    const ordered = ['alpha', 'alpha.1', 'alpha.10', 'alpha.100000000000000000000',
      'alpha.beta', 'beta', 'rc.9', 'rc.10'].map((pre) => `0.2.0-${pre}`);
    ordered.push('0.2.0');
    for (let i = 1; i < ordered.length; i++) {
      expect(compareSimpleSemver(ordered[i - 1]!, ordered[i]!)).toBeLessThan(0);
    }
    const storage = createMemoryStorage({ dcc_desktop_update_channel: 'stable' });
    runFrontendStorageMigrations(storage, '0.2.0-rc.9', 1);
    expect(runFrontendStorageMigrations(storage, '0.2.0-rc.10', 2).upgradedAcrossVersions).toBe(true);
    const before = storage.dump();
    expect(runFrontendStorageMigrations(storage, '0.2.0-rc.9', 3).downgradeDetected).toBe(true);
    expect(runFrontendStorageMigrations(storage, '0.2.0-rc.10+build', 4).downgradeDetected).toBe(false);
    expect(storage.dump()).toEqual(before);
    const pending = createMemoryStorage({
      [STORAGE_LEDGER_KEY]: JSON.stringify({
        schemaVersion: 2, lastAppVersion: '0.2.0-rc.8', pendingAppVersion: '0.2.0-rc.10',
      }),
    });
    expect(runFrontendStorageMigrations(pending, '0.2.0-rc.9').downgradeDetected).toBe(true);
    expect(runFrontendStorageMigrations(pending, '0.2.0-rc.11').downgradeDetected).toBe(false);
  });

  it('protects an interrupted checkpoint from schema-only readers and resumes pruning on retry', () => {
    const storage = createMemoryStorage({ dcc_desktop_workbench_mode: 'gateway' });
    for (let i = 1; i <= MAX_STORAGE_BACKUPS; i++) {
      runFrontendStorageMigrations(storage, `0.1.${i}`, i);
    }
    const remove = storage.removeItem;
    storage.removeItem = (key) => {
      if (key.startsWith(STORAGE_BACKUP_PREFIX)) throw new Error('interrupted rotation');
      remove(key);
    };
    expect(() => runFrontendStorageMigrations(storage, '0.2.0', 4)).toThrow('interrupted rotation');
    const checkpoint = JSON.parse(storage.getItem(STORAGE_LEDGER_KEY)!);
    // The pre-checkpoint reader skips writes only for a newer schema with a version string.
    expect(checkpoint.schemaVersion).toBeGreaterThan(3);
    expect(typeof checkpoint.lastAppVersion).toBe('string');
    expect(checkpoint.pendingAppVersion).toBe('0.2.0');
    storage.removeItem = remove;
    const retry = runFrontendStorageMigrations(storage, '0.2.0', 5);
    expect(retry.backupKey).toBe(checkpoint.lastBackupKey);
    expect(Object.keys(storage.dump()).filter(k => k.startsWith(STORAGE_BACKUP_PREFIX)))
      .toHaveLength(MAX_STORAGE_BACKUPS);
    expect(JSON.parse(storage.getItem(STORAGE_LEDGER_KEY)!).schemaVersion).toBe(CURRENT_FRONTEND_SCHEMA_VERSION);
  });

  it('clears rebuildable caches while keeping local run history across patch upgrades', () => {
    const storage = createMemoryStorage({ dcc_buddy_workbench_prefs_v2: '{"theme":"dark"}' });
    runFrontendStorageMigrations(storage, '0.1.10');
    storage.setItem('dcc_buddy_bootstrap_cache_v1', 'stale');
    const trace = JSON.stringify({ run: { steps: ['render'], modelUsed: 'local', thoughtDurationSec: '12' } });
    storage.setItem('dcc_buddy_run_traces_v1', trace);
    const report = runFrontendStorageMigrations(storage, '0.1.14');
    expect(storage.getItem('dcc_buddy_bootstrap_cache_v1')).toBeNull();
    expect(storage.getItem('dcc_buddy_run_traces_v1')).toBe(trace);
    expect(JSON.parse(storage.getItem(report.backupKey!)!).snapshot).toEqual({
      dcc_buddy_workbench_prefs_v2: '{"theme":"dark"}',
    });
  });
});
