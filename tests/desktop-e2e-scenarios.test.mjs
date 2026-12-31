import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyScenarioOutcome,
  executeScenario,
  summarizeScenarioReport,
} from '../scripts/tests/desktop-e2e-scenarios.mjs';
import { buildRealWindowSummary } from '../scripts/tests/desktop-real-window-e2e.mjs';

function createSilentLogger() {
  const logs = [];
  const errors = [];
  return {
    logs,
    errors,
    log: (msg) => logs.push(msg),
    error: (msg) => errors.push(msg),
  };
}

function createMockTripwire() {
  return {
    mark: () => 0,
    assertClean: () => {},
    issuesSince: () => [],
  };
}

test('classifyScenarioOutcome distinguishes executed pass from skippedReason', () => {
  assert.deepEqual(classifyScenarioOutcome({ activeThreadId: 't-1' }), {
    status: 'pass',
    skippedReason: null,
  });
  assert.deepEqual(classifyScenarioOutcome(null), {
    status: 'pass',
    skippedReason: null,
  });
  assert.deepEqual(classifyScenarioOutcome({ skippedReason: '   ' }), {
    status: 'pass',
    skippedReason: null,
  });
  assert.deepEqual(
    classifyScenarioOutcome({ skippedReason: '  Requires deterministic LONG_STREAM fixture run.  ' }),
    {
      status: 'skipped',
      skippedReason: 'Requires deterministic LONG_STREAM fixture run.',
    },
  );
});

test('executeScenario records pass, skipped, and failure outcomes truthfully', async () => {
  const logger = createSilentLogger();
  const tripwire = createMockTripwire();
  const recorded = [];

  const passEntry = await executeScenario({
    name: '4. Workspace mode switching',
    fn: async () => ({ observedModes: ['muse', 'studio'] }),
    runtimeTripwire: tripwire,
    logger,
    onResult: (entry) => recorded.push(entry),
  });
  assert.equal(passEntry.status, 'pass');
  assert.equal(passEntry.required, true);
  assert.match(logger.logs[0], /^\s+PASS\s+4\. Workspace mode switching/);

  const skipEntry = await executeScenario({
    name: '2. Stop or cancel a running streamed turn',
    fn: async () => ({ skippedReason: 'Requires deterministic LONG_STREAM fixture run.' }),
    runtimeTripwire: tripwire,
    logger,
    onResult: (entry) => recorded.push(entry),
  });
  assert.equal(skipEntry.status, 'skipped');
  assert.equal(skipEntry.required, true);
  assert.equal(skipEntry.skippedReason, 'Requires deterministic LONG_STREAM fixture run.');
  assert.match(logger.logs[1], /^\s+SKIP\s+2\. Stop or cancel a running streamed turn/);

  await assert.rejects(
    () =>
      executeScenario({
        name: '3. Inline tool approval card',
        fn: async () => {
          throw new Error('approval card missing');
        },
        runtimeTripwire: tripwire,
        getSnapshot: async () => ({ activeThreadId: 't-fail' }),
        logger,
        onResult: (entry) => recorded.push(entry),
      }),
    /approval card missing/,
  );

  assert.equal(recorded.length, 3);
  assert.equal(recorded[2].status, 'fail');
  assert.equal(recorded[2].error, 'approval card missing');
  assert.deepEqual(recorded[2].snapshot, { activeThreadId: 't-fail' });
  assert.match(logger.errors[0], /^\s+FAIL\s+3\. Inline tool approval card/);
});

test('summarizeScenarioReport enforces required vs optional qualification semantics', () => {
  const incompleteSummary = summarizeScenarioReport(
    [
      { name: '1. Send', required: true, status: 'skipped' },
      { name: '2. Stop', required: true, status: 'skipped' },
      { name: '3. Approval', required: true, status: 'skipped' },
      { name: '4. Modes', required: true, status: 'pass' },
      { name: '5. Viewport', required: true, status: 'pass' },
    ],
    { requireExecuted: true },
  );
  assert.equal(incompleteSummary.total, 5);
  assert.equal(incompleteSummary.passed, 2);
  assert.equal(incompleteSummary.skipped, 3);
  assert.equal(incompleteSummary.failed, 0);
  assert.equal(incompleteSummary.requiredPassed, 2);
  assert.equal(incompleteSummary.requiredSkipped, 3);
  assert.equal(incompleteSummary.qualificationStatus, 'incomplete');
  assert.equal(incompleteSummary.releaseQualified, false);
  assert.equal(incompleteSummary.executedPassed, true);

  const optionalSkipSummary = summarizeScenarioReport([
    { name: '1. Send', required: true, status: 'pass' },
    { name: '2. Optional diagnostic', required: false, status: 'skipped' },
  ]);
  assert.equal(optionalSkipSummary.total, 2);
  assert.equal(optionalSkipSummary.skipped, 1);
  assert.equal(optionalSkipSummary.requiredSkipped, 0);
  assert.equal(optionalSkipSummary.optionalSkipped, 1);
  assert.equal(optionalSkipSummary.qualificationStatus, 'qualified');
  assert.equal(optionalSkipSummary.releaseQualified, true);

  const failedSummary = summarizeScenarioReport([
    { name: '1. Send', required: true, status: 'pass' },
    { name: '2. Stop', required: true, status: 'fail' },
  ]);
  assert.equal(failedSummary.qualificationStatus, 'fail');
  assert.equal(failedSummary.releaseQualified, false);
  assert.equal(failedSummary.executedPassed, false);
  assert.equal(failedSummary.failed, 1);

  const emptySummary = summarizeScenarioReport([]);
  assert.equal(emptySummary.qualificationStatus, 'incomplete');
  assert.equal(emptySummary.releaseQualified, false);
});

test('buildRealWindowSummary refuses false pass when required scenarios are skipped or missing', () => {
  const incomplete = buildRealWindowSummary({
    desktopBin: 'dcc-mcp-desktop.exe',
    cuemeshOrigin: 'http://127.0.0.1:12345',
    runtimeStatus: { version: '0.1.7' },
    cdpEndpoint: 'http://127.0.0.1:9333',
    finishedAt: '2026-12-31T09:00:00.000Z',
    scenariosReport: {
      summary: summarizeScenarioReport([
        { name: '1. Send', required: true, status: 'skipped' },
        { name: '4. Modes', required: true, status: 'pass' },
      ]),
      scenarios: [
        { name: '1. Send', required: true, status: 'skipped', skippedReason: 'No synthetic provider' },
        { name: '4. Modes', required: true, status: 'pass' },
      ],
    },
  });
  assert.equal(incomplete.passed, false);
  assert.equal(incomplete.bootChecksPassed, true);
  assert.equal(incomplete.releaseQualified, false);
  assert.equal(incomplete.qualificationStatus, 'incomplete');
  assert.equal(incomplete.runtimeVersion, '0.1.7');
  assert.deepEqual(incomplete.skippedScenarios, [
    { name: '1. Send', required: true, skippedReason: 'No synthetic provider' },
  ]);

  const missingReport = buildRealWindowSummary({
    desktopBin: 'dcc-mcp-desktop.exe',
    cuemeshOrigin: null,
    cdpEndpoint: 'http://127.0.0.1:9333',
    scenariosReport: null,
  });
  assert.equal(missingReport.passed, false);
  assert.equal(missingReport.releaseQualified, false);
  assert.equal(missingReport.qualificationStatus, 'incomplete');
  assert.equal(missingReport.runtimeVersion, null);

  const qualified = buildRealWindowSummary({
    desktopBin: 'dcc-mcp-desktop.exe',
    cuemeshOrigin: 'http://127.0.0.1:12345',
    runtimeStatus: { version: '0.1.7' },
    cdpEndpoint: 'http://127.0.0.1:9333',
    scenariosReport: {
      summary: summarizeScenarioReport([
        { name: '1. Send', required: true, status: 'pass' },
        { name: '4. Modes', required: true, status: 'pass' },
      ]),
      scenarios: [
        { name: '1. Send', required: true, status: 'pass' },
        { name: '4. Modes', required: true, status: 'pass' },
      ],
    },
  });
  assert.equal(qualified.passed, true);
  assert.equal(qualified.releaseQualified, true);
  assert.equal(qualified.qualificationStatus, 'qualified');
  assert.deepEqual(qualified.skippedScenarios, []);
});
