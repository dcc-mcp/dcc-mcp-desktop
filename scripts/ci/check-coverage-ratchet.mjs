#!/usr/bin/env node
/**
 * Per-file coverage ratchet for the Vitest coverage summary.
 *
 * Existing files may improve but never lose coverage on any metric. New files
 * must meet an explicit floor. The baseline is deliberately reviewed data; CI
 * only compares against it and never rewrites it.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const METRICS = ['lines', 'statements', 'functions', 'branches'];
export const NEW_FILE_MINIMUMS = {
  lines: 70,
  statements: 70,
  functions: 70,
  branches: 60,
};
// V8 branch attribution can move a few tenths of a point between worker layouts
// without source changes. The baseline stays fixed, so this is a bounded
// allowance rather than a ratchet that can drift downward every run.
export const EXISTING_REGRESSION_TOLERANCE_PERCENT = 0.5;

function counts(metric) {
  return {
    covered: Number(metric?.covered ?? 0),
    total: Number(metric?.total ?? 0),
  };
}

function normalizeFile(root, key) {
  const absolute = path.isAbsolute(key) ? key : path.resolve(root, key);
  return path.relative(root, absolute).split(path.sep).join('/');
}

/** Convert a Vitest json-summary report to the stable tracked baseline shape. */
export function createBaseline(summary, root = ROOT, platform = process.platform) {
  const files = {};
  for (const key of Object.keys(summary ?? {})) {
    if (key === 'total') continue;
    const relative = normalizeFile(root, key);
    if (relative.startsWith('../') || path.isAbsolute(relative)) continue;
    const entry = {};
    for (const metric of METRICS) entry[metric] = counts(summary[key]?.[metric]);
    files[relative] = entry;
  }
  return {
    schemaVersion: 1,
    platform,
    minimumNewFilePercent: NEW_FILE_MINIMUMS,
    existingRegressionTolerancePercent: EXISTING_REGRESSION_TOLERANCE_PERCENT,
    files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))),
  };
}

/** Keep one source file per line so reviewed baseline changes remain readable. */
export function serializeBaseline(baseline) {
  const entries = Object.entries(baseline.files);
  const lines = [
    '{',
    `  "schemaVersion": ${JSON.stringify(baseline.schemaVersion)},`,
    `  "platform": ${JSON.stringify(baseline.platform)},`,
    `  "minimumNewFilePercent": ${JSON.stringify(baseline.minimumNewFilePercent)},`,
    `  "existingRegressionTolerancePercent": ${JSON.stringify(baseline.existingRegressionTolerancePercent)},`,
    '  "files": {',
  ];
  entries.forEach(([file, metrics], index) => {
    lines.push(`    ${JSON.stringify(file)}: ${JSON.stringify(metrics)}${index + 1 < entries.length ? ',' : ''}`);
  });
  lines.push('  }', '}');
  return `${lines.join('\n')}\n`;
}

function percent(metric) {
  return metric.total === 0 ? 100 : (metric.covered / metric.total) * 100;
}

function sameOrBetter(metric, current, previous, tolerancePercent) {
  if (previous.total === 0) return true;
  if (current.total === 0) {
    // Functions and branches can legitimately disappear when their last
    // construct moves out. Lines and statements must not silently vanish.
    return metric === 'functions' || metric === 'branches' ? true : previous.covered === 0;
  }
  return percent(current) + tolerancePercent >= percent(previous);
}

function meetsMinimum(current, minimum) {
  if (current.total === 0) return true;
  return current.covered * 100 >= minimum * current.total;
}

/**
 * Compare current per-file metrics with a reviewed baseline.
 * Missing source files are treated as intentional deletions; a source file that
 * still exists but disappeared from coverage is a configuration failure.
 */
export function compareCoverage({ summary, baseline, root = ROOT, fileExists }) {
  const current = createBaseline(summary, root).files;
  const previous = baseline?.files ?? {};
  const minimums = { ...NEW_FILE_MINIMUMS, ...(baseline?.minimumNewFilePercent ?? {}) };
  const tolerancePercent = Number.isFinite(baseline?.existingRegressionTolerancePercent)
    ? baseline.existingRegressionTolerancePercent
    : EXISTING_REGRESSION_TOLERANCE_PERCENT;
  const exists = fileExists ?? ((file) => fs.existsSync(path.join(root, file)));
  const failures = [];
  const newFiles = [];

  for (const [file, before] of Object.entries(previous)) {
    const after = current[file];
    if (!after) {
      if (exists(file)) {
        failures.push({
          kind: 'missing-from-report',
          file,
          message: 'source file still exists but is absent from the coverage summary',
        });
      }
      continue;
    }
    for (const metric of METRICS) {
      if (!sameOrBetter(metric, after[metric], before[metric], tolerancePercent)) {
        const beforePct = percent(before[metric]);
        const afterPct = percent(after[metric]);
        failures.push({
          kind: 'decreased',
          file,
          metric,
          message: `${metric} coverage decreased: ${beforePct.toFixed(2)}% -> ${afterPct.toFixed(2)}% (allowed noise ${tolerancePercent}pp)`,
        });
      }
    }
  }

  for (const [file, after] of Object.entries(current)) {
    if (previous[file]) continue;
    newFiles.push(file);
    for (const metric of METRICS) {
      if (!meetsMinimum(after[metric], minimums[metric])) {
        const pct = after[metric].total === 0 ? 100 : (after[metric].covered / after[metric].total) * 100;
        failures.push({
          kind: 'new-file-below-minimum',
          file,
          metric,
          message: `${metric} coverage ${pct.toFixed(2)}% is below the new-file floor ${minimums[metric]}%`,
        });
      }
    }
  }

  return { ok: failures.length === 0, checkedFiles: Object.keys(current).length, newFiles, failures };
}

function parseArgs(argv) {
  const platformBaseline = path.join(ROOT, 'config', `coverage-baseline.${process.platform}.json`);
  const options = {
    summary: path.join(ROOT, 'coverage', 'coverage-summary.json'),
    baseline: platformBaseline,
    writeBaseline: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--summary') options.summary = path.resolve(argv[++index]);
    else if (arg === '--baseline') options.baseline = path.resolve(argv[++index]);
    else if (arg === '--write-baseline') options.writeBaseline = true;
    else throw new Error(`Unknown coverage ratchet argument: ${arg}`);
  }
  return options;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(options.summary)) {
    throw new Error(`Coverage summary not found: ${options.summary}. Run the coverage command first.`);
  }
  const summary = readJson(options.summary);
  if (options.writeBaseline) {
    if (process.env.CI === 'true') {
      throw new Error('Refusing to rewrite the coverage baseline in CI.');
    }
    const baseline = createBaseline(summary);
    fs.mkdirSync(path.dirname(options.baseline), { recursive: true });
    fs.writeFileSync(options.baseline, serializeBaseline(baseline));
    console.log(`Coverage baseline written: ${path.relative(ROOT, options.baseline)} (${Object.keys(baseline.files).length} files)`);
    return;
  }
  if (!fs.existsSync(options.baseline)) {
    throw new Error(
      `Coverage baseline not found for ${process.platform}: ${options.baseline}. ` +
        'Run `npm run coverage:baseline` on this platform and commit the reviewed file.',
    );
  }
  const baseline = readJson(options.baseline);
  if (baseline.platform && baseline.platform !== process.platform) {
    throw new Error(
      `Coverage baseline platform ${baseline.platform} does not match ${process.platform}: ${options.baseline}`,
    );
  }
  const result = compareCoverage({ summary, baseline });
  if (!result.ok) {
    console.error(`Coverage ratchet failed with ${result.failures.length} regression(s):`);
    for (const failure of result.failures.slice(0, 80)) {
      console.error(`- ${failure.file}: ${failure.message}`);
    }
    if (result.failures.length > 80) console.error(`... and ${result.failures.length - 80} more`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `Coverage ratchet passed: ${result.checkedFiles} files, ${result.newFiles.length} new file(s) checked against the new-file floor.`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
