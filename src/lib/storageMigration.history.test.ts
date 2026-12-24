import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CURRENT_FRONTEND_SCHEMA_VERSION,
  STORAGE_BACKUP_PREFIX,
  STORAGE_LEDGER_KEY,
  runFrontendStorageMigrations,
  type StorageLike,
} from './storageMigration';

interface UpgradeFixture {
  name: string;
  runningVersion: string;
  nowMs: number;
  expectedStepsThrough?: number;
  expectedStepsApplied?: number[];
  storage: Record<string, string>;
  expect: {
    finalValues?: Record<string, string | null>;
    backupIncluded?: string[];
    backupOmitted?: string[];
    downgradeDetected?: boolean;
  };
}

class MemoryStorage implements StorageLike {
  private readonly values: Map<string, string>;

  constructor(initial: Record<string, string>) {
    this.values = new Map(Object.entries(initial));
  }

  get length() {
    return this.values.size;
  }

  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }

  removeItem(key: string) {
    this.values.delete(key);
  }

  snapshot() {
    return Object.fromEntries([...this.values.entries()].sort(([a], [b]) => a.localeCompare(b)));
  }
}

const fixturesDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../tests/fixtures/upgrade-history/frontend',
);
const fixtures = fs.readdirSync(fixturesDir)
  .filter((name) => name.endsWith('.json'))
  .sort()
  .map((name) => ({
    name,
    fixture: JSON.parse(fs.readFileSync(path.join(fixturesDir, name), 'utf8')) as UpgradeFixture,
  }));

describe('released frontend storage fixture history', () => {
  it('contains historical, current, and future-schema generations', () => {
    expect(fixtures.map(({ name }) => name)).toEqual([
      'current-0.2.0-schema-3.json',
      'legacy-0.1.0-unversioned.json',
      'newer-schema-downgrade.json',
    ]);
  });

  it.each(fixtures.filter(({ fixture }) => !fixture.expect.downgradeDetected))(
    '$name upgrades, preserves user data, and is idempotent on restart',
    ({ fixture }) => {
      const storage = new MemoryStorage(fixture.storage);
      const report = runFrontendStorageMigrations(storage, fixture.runningVersion, fixture.nowMs);
      expect(report.downgradeDetected).toBe(false);
      expect(report.warnings).toEqual([]);
      expect(report.currentSchemaVersion).toBe(CURRENT_FRONTEND_SCHEMA_VERSION);
      const through = fixture.expectedStepsThrough ?? CURRENT_FRONTEND_SCHEMA_VERSION;
      expect(report.stepsApplied.map((step) => step.id).filter((id) => id <= through)).toEqual(
        fixture.expectedStepsApplied ?? [],
      );

      for (const [key, value] of Object.entries(fixture.expect.finalValues ?? {})) {
        expect(storage.getItem(key), key).toBe(value);
      }

      const ledger = JSON.parse(storage.getItem(STORAGE_LEDGER_KEY) ?? '{}');
      expect(ledger.schemaVersion).toBe(CURRENT_FRONTEND_SCHEMA_VERSION);
      expect(ledger.lastAppVersion).toBe(fixture.runningVersion);
      expect(ledger.pendingAppVersion).toBeUndefined();

      if ((fixture.expect.backupIncluded ?? []).length > 0) {
        expect(report.backupKey).toBeTruthy();
        expect(report.backupKey).toMatch(new RegExp(`_${fixture.nowMs}$`));
        const backup = JSON.parse(storage.getItem(report.backupKey!) ?? '{}');
        expect(backup.capturedAtMs).toBe(fixture.nowMs);
        for (const key of fixture.expect.backupIncluded ?? []) {
          expect(backup.snapshot[key], `backup includes ${key}`).toBe(fixture.storage[key]);
        }
        for (const key of fixture.expect.backupOmitted ?? []) {
          expect(Object.hasOwn(backup.snapshot, key), `backup omits ${key}`).toBe(false);
        }
      }

      const afterFirstRun = storage.snapshot();
      const secondReport = runFrontendStorageMigrations(
        storage,
        fixture.runningVersion,
        fixture.nowMs + 1000,
      );
      expect(secondReport.stepsApplied).toEqual([]);
      expect(secondReport.backupKey).toBe(report.backupKey ?? null);
      expect(storage.snapshot()).toEqual(afterFirstRun);
    },
  );

  it.each(fixtures.filter(({ fixture }) => fixture.expect.downgradeDetected))(
    '$name blocks startup without rewriting storage',
    ({ fixture }) => {
      const storage = new MemoryStorage(fixture.storage);
      const before = storage.snapshot();
      const report = runFrontendStorageMigrations(storage, fixture.runningVersion, fixture.nowMs);
      expect(report.downgradeDetected).toBe(true);
      expect(report.warnings.length).toBeGreaterThan(0);
      expect(report.stepsApplied).toEqual([]);
      expect(storage.snapshot()).toEqual(before);
    },
  );
});
