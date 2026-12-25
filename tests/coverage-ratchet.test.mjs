import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { compareCoverage, createBaseline } from '../scripts/ci/check-coverage-ratchet.mjs';

const root = path.resolve('C:/work/dcc');
const metric = (covered, total) => ({ covered, total });
const summaryFile = ({ lines = [70, 100], statements = [70, 100], functions = [7, 10], branches = [6, 10] }) => ({
  lines: metric(...lines),
  statements: metric(...statements),
  functions: metric(...functions),
  branches: metric(...branches),
  pct: 0,
});
const summary = (files) => ({ total: summaryFile({}), ...files });
const abs = (relative) => path.join(root, relative);

test('normalizes absolute file keys and sorts baseline entries', () => {
  const baseline = createBaseline(summary({
    [abs('src/b.ts')]: summaryFile({}),
    [abs('src/a.ts')]: summaryFile({}),
  }), root);

  assert.deepEqual(Object.keys(baseline.files), ['src/a.ts', 'src/b.ts']);
  assert.deepEqual(baseline.files['src/a.ts'].lines, { covered: 70, total: 100 });
  assert.equal(baseline.schemaVersion, 1);
});

test('passes unchanged and improved files', () => {
  const before = createBaseline(summary({ [abs('src/a.ts')]: summaryFile({}) }), root);
  const after = summary({
    [abs('src/a.ts')]: summaryFile({
      lines: [80, 100],
      statements: [80, 100],
      functions: [8, 10],
      branches: [7, 10],
    }),
  });

  const result = compareCoverage({ summary: after, baseline: before, root, fileExists: () => true });
  assert.equal(result.ok, true);
  assert.equal(result.checkedFiles, 1);
});

test('allows only the bounded per-file noise tolerance for existing files', () => {
  const before = createBaseline(summary({ [abs('src/a.ts')]: summaryFile({}) }), root);
  const atTolerance = summary({ [abs('src/a.ts')]: summaryFile({ lines: [69.6, 100] }) });
  const beyondTolerance = summary({ [abs('src/a.ts')]: summaryFile({ lines: [69.4, 100] }) });

  assert.equal(
    compareCoverage({ summary: atTolerance, baseline: before, root, fileExists: () => true }).ok,
    true,
  );
  const result = compareCoverage({ summary: beyondTolerance, baseline: before, root, fileExists: () => true });
  assert.equal(result.ok, false);
  assert.equal(result.failures[0].metric, 'lines');
});

test('allows functions and branches to become empty while line coverage remains nonempty', () => {
  const before = createBaseline(summary({ [abs('src/a.ts')]: summaryFile({}) }), root);
  const after = summary({
    [abs('src/a.ts')]: summaryFile({
      lines: [70, 100],
      statements: [70, 100],
      functions: [0, 0],
      branches: [0, 0],
    }),
  });

  const result = compareCoverage({ summary: after, baseline: before, root, fileExists: () => true });
  assert.equal(result.ok, true);
});

test('does not allow line or statement metrics to become empty unexpectedly', () => {
  const before = createBaseline(summary({ [abs('src/a.ts')]: summaryFile({}) }), root);
  const after = summary({
    [abs('src/a.ts')]: summaryFile({
      lines: [0, 0],
      statements: [0, 0],
      functions: [0, 0],
      branches: [0, 0],
    }),
  });

  const result = compareCoverage({ summary: after, baseline: before, root, fileExists: () => true });
  assert.equal(result.ok, false);
  assert.deepEqual(result.failures.map((failure) => failure.metric), ['lines', 'statements']);
});

test('fails when any metric of an existing file decreases', () => {
  const before = createBaseline(summary({ [abs('src/a.ts')]: summaryFile({}) }), root);
  const after = summary({
    [abs('src/a.ts')]: summaryFile({
      lines: [69, 100],
      statements: [70, 100],
      functions: [7, 10],
      branches: [5, 10],
    }),
  });

  const result = compareCoverage({ summary: after, baseline: before, root, fileExists: () => true });
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.failures.map((failure) => `${failure.file}:${failure.metric}`),
    ['src/a.ts:lines', 'src/a.ts:branches'],
  );
});

test('requires new files to meet each new-file floor', () => {
  const before = createBaseline(summary({}), root);
  const after = summary({
    [abs('src/pass.ts')]: summaryFile({ lines: [70, 100], statements: [70, 100], functions: [7, 10], branches: [6, 10] }),
    [abs('src/fail.ts')]: summaryFile({ lines: [69, 100], statements: [70, 100], functions: [7, 10], branches: [5, 10] }),
  });

  const result = compareCoverage({ summary: after, baseline: before, root, fileExists: () => true });
  assert.equal(result.ok, false);
  assert.deepEqual(result.newFiles, ['src/fail.ts', 'src/pass.ts']);
  assert.deepEqual(
    result.failures.map((failure) => `${failure.kind}:${failure.file}:${failure.metric}`),
    ['new-file-below-minimum:src/fail.ts:lines', 'new-file-below-minimum:src/fail.ts:branches'],
  );
});

test('fails when an existing source disappears from the report and allows a deleted source', () => {
  const before = createBaseline(summary({
    [abs('src/still-here.ts')]: summaryFile({}),
    [abs('src/deleted.ts')]: summaryFile({}),
  }), root);
  const result = compareCoverage({
    summary: summary({}),
    baseline: before,
    root,
    fileExists: (file) => file === 'src/still-here.ts',
  });

  assert.equal(result.ok, false);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].kind, 'missing-from-report');
  assert.equal(result.failures[0].file, 'src/still-here.ts');
});
