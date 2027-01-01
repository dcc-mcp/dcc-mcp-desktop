import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assertRunAdmissionResponse,
  classifyScenarioOutcome,
  classifySidebarSessionLookupFailure,
  evaluateScenarioStreamingEvidence,
  executeScenario,
  extractDispatchedActionId,
  filterSessionRunIds,
  finalizeScenarioReportOnError,
  ISOLATED_ACP_FIXTURE_MODEL_LABEL,
  isRunAdmissionStatus,
  isTransientNavigationError,
  matchPendingApprovalEvent,
  observeTurnStartAndRun,
  redactDiagnosticText,
  reloadAndWaitForReady,
  REQUIRED_E2E_SCENARIO_NAMES,
  resolveHistoryDrawerOpener,
  resolveIsolatedSessionRowMatch,
  resolveUniqueApprovalOption,
  submitComposerPrompt,
  submitPromptWithRunReviewSupport,
  summarizeScenarioReport,
  unwrapSurfaceActionReceipt,
  verifySelectedSessionInSidebar,
  verifyStableSessionHistory,
  waitForComposerModelReady,
} from '../scripts/tests/desktop-e2e-scenarios.mjs';
import {
  buildRealWindowSummary,
  writeIsolatedAcpFixtureManifest,
} from '../scripts/tests/desktop-real-window-e2e.mjs';
import {
  createAcpFixtureHandler,
  extractBoundedTurnMarker,
  extractPromptText,
} from '../scripts/tests/fixtures/desktop-e2e-acp-fixture.mjs';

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

  const optionalOnlySkippedSummary = summarizeScenarioReport([
    { name: '1. Optional diagnostic', required: false, status: 'skipped' },
  ]);
  assert.equal(optionalOnlySkippedSummary.passed, 0);
  assert.equal(optionalOnlySkippedSummary.skipped, 1);
  assert.equal(optionalOnlySkippedSummary.requiredSkipped, 0);
  assert.equal(optionalOnlySkippedSummary.qualificationStatus, 'incomplete');
  assert.equal(optionalOnlySkippedSummary.releaseQualified, false);
  assert.equal(optionalOnlySkippedSummary.executedPassed, false);
});

test('summarizeScenarioReport records per-scenario capability evidence without relaxing qualification', () => {
  const summary = summarizeScenarioReport([
    { name: '1. Send', required: true, status: 'pass' },
    {
      name: '7. Artifact catalog',
      required: true,
      status: 'pass',
      detail: {
        evidenceTier: 'headless-fixture',
        capability: 'artifact_catalog_and_open_artifact',
        observableReadback: { activeRightTabKind: 'artifact' },
      },
    },
    {
      name: '8. Skipped',
      required: true,
      status: 'skipped',
      skippedReason: 'native host',
      detail: { evidenceTier: 'headless-fixture', capability: 'should_not_be_exported' },
    },
  ], { mode: 'headless-fixture' });
  assert.deepEqual(summary.capabilityEvidence, [{
    scenario: '7. Artifact catalog',
    status: 'pass',
    evidenceTier: 'headless-fixture',
    observableReadback: { activeRightTabKind: 'artifact' },
    capability: 'artifact_catalog_and_open_artifact',
  }]);
  assert.equal(summary.qualificationStatus, 'incomplete');
  assert.equal(summary.releaseQualified, false);
  assert.equal(summary.requiredSkipped, 1);
});

test('finalizeScenarioReportOnError blocks releaseQualified on suite-level errors while preserving incomplete status', () => {
  const tripwireReport = {
    passed: true,
    scenarios: [{ name: '1. Send', required: true, status: 'pass' }],
  };
  const tripwireSummary = finalizeScenarioReportOnError(
    tripwireReport,
    new Error('Runtime tripwire detected 1 console error in E2E suite'),
    { requireExecuted: true },
  );
  assert.equal(tripwireSummary.qualificationStatus, 'fail');
  assert.equal(tripwireSummary.releaseQualified, false);
  assert.equal(tripwireSummary.executedPassed, false);
  assert.equal(tripwireReport.passed, false);
  assert.equal(tripwireReport.releaseQualified, false);
  assert.equal(tripwireReport.qualificationStatus, 'fail');
  assert.match(tripwireReport.error, /Runtime tripwire/);

  const incompleteReport = {
    passed: false,
    scenarios: [
      { name: '1. Send', required: true, status: 'skipped' },
      { name: '4. Modes', required: true, status: 'pass' },
    ],
  };
  const incompleteSummary = finalizeScenarioReportOnError(
    incompleteReport,
    new Error('Incomplete E2E qualification: 1 required scenario(s) skipped (1. Send)'),
    { requireExecuted: true },
  );
  assert.equal(incompleteSummary.qualificationStatus, 'incomplete');
  assert.equal(incompleteSummary.releaseQualified, false);
  assert.equal(incompleteSummary.executedPassed, true);
  assert.equal(incompleteReport.passed, false);
  assert.equal(incompleteReport.releaseQualified, false);
  assert.equal(incompleteReport.qualificationStatus, 'incomplete');
});

test('buildRealWindowSummary refuses false pass when required scenarios are skipped, errored, or missing', () => {
  const incomplete = buildRealWindowSummary({
    desktopBin: 'dcc-mcp-desktop.exe',
    cuemeshOrigin: 'http://127.0.0.1:12345',
    runtimeStatus: { version: '0.1.7' },
    cdpEndpoint: 'http://127.0.0.1:9333',
    bootChecksPassed: true,
    runError: new Error('Incomplete E2E qualification: 1 required scenario(s) skipped (1. Send)'),
    finishedAt: '2026-12-31T09:00:00.000Z',
    scenariosReport: {
      passed: false,
      error: 'Incomplete E2E qualification: 1 required scenario(s) skipped (1. Send)',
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
  assert.match(incomplete.error, /Incomplete E2E qualification/);
  assert.deepEqual(incomplete.skippedScenarios, [
    { name: '1. Send', required: true, skippedReason: 'No synthetic provider' },
  ]);

  // Wrapped child process exit code 1 from runNodeScript stays incomplete when report is incomplete-only.
  const wrappedIncomplete = buildRealWindowSummary({
    desktopBin: 'dcc-mcp-desktop.exe',
    cuemeshOrigin: 'http://127.0.0.1:12345',
    runtimeStatus: { version: '0.1.7' },
    cdpEndpoint: 'http://127.0.0.1:9333',
    bootChecksPassed: true,
    runError: new Error('desktop-e2e-scenarios.mjs exited with code 1'),
    scenariosReport: {
      passed: false,
      error: 'Incomplete E2E qualification: 1 required scenario(s) skipped (1. Send)',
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
  assert.equal(wrappedIncomplete.passed, false);
  assert.equal(wrappedIncomplete.releaseQualified, false);
  assert.equal(wrappedIncomplete.qualificationStatus, 'incomplete');
  assert.match(wrappedIncomplete.error, /Incomplete E2E qualification/);

  // Wrapped child exit with missing report, non-1 exit code, or fatal report error must remain fail.
  for (const [label, runError, scenariosReport] of [
    ['missing-report', new Error('desktop-e2e-scenarios.mjs exited with code 1'), null],
    [
      'exit-code-2',
      new Error('desktop-e2e-scenarios.mjs exited with code 2'),
      {
        passed: false,
        error: 'Incomplete E2E qualification: 1 required scenario(s) skipped (1. Send)',
        summary: summarizeScenarioReport([{ name: '1. Send', required: true, status: 'skipped' }]),
        scenarios: [{ name: '1. Send', required: true, status: 'skipped' }],
      },
    ],
    [
      'fatal-report-with-skip',
      new Error('desktop-e2e-scenarios.mjs exited with code 1'),
      {
        passed: false,
        error: 'Incomplete E2E qualification: 1 required scenario(s) skipped (1. Send)',
        summary: summarizeScenarioReport([
          { name: '1. Send', required: true, status: 'skipped' },
          { name: '2. Stop', required: true, status: 'fail' },
        ]),
        scenarios: [
          { name: '1. Send', required: true, status: 'skipped' },
          { name: '2. Stop', required: true, status: 'fail' },
        ],
      },
    ],
  ]) {
    const res = buildRealWindowSummary({
      desktopBin: 'dcc-mcp-desktop.exe',
      cuemeshOrigin: 'http://127.0.0.1:12345',
      runtimeStatus: { version: '0.1.7' },
      cdpEndpoint: 'http://127.0.0.1:9333',
      bootChecksPassed: true,
      runError,
      scenariosReport,
    });
    assert.equal(res.qualificationStatus, 'fail', `Case ${label} must stay fail`);
    assert.equal(res.releaseQualified, false, `Case ${label} must not qualify`);
  }

  const missingReport = buildRealWindowSummary({
    desktopBin: 'dcc-mcp-desktop.exe',
    cuemeshOrigin: null,
    cdpEndpoint: 'http://127.0.0.1:9333',
    bootChecksPassed: false,
    scenariosReport: null,
  });
  assert.equal(missingReport.passed, false);
  assert.equal(missingReport.bootChecksPassed, false);
  assert.equal(missingReport.releaseQualified, false);
  assert.equal(missingReport.qualificationStatus, 'incomplete');
  assert.equal(missingReport.runtimeVersion, null);

  const suiteErrorWithPassingScenarios = buildRealWindowSummary({
    desktopBin: 'dcc-mcp-desktop.exe',
    cuemeshOrigin: 'http://127.0.0.1:12345',
    runtimeStatus: { version: '0.1.7' },
    cdpEndpoint: 'http://127.0.0.1:9333',
    bootChecksPassed: true,
    scenariosReport: {
      passed: false,
      error: 'Runtime tripwire detected 1 console error in E2E suite',
      summary: summarizeScenarioReport([{ name: '1. Send', required: true, status: 'pass' }]),
      scenarios: [{ name: '1. Send', required: true, status: 'pass' }],
    },
  });
  assert.equal(suiteErrorWithPassingScenarios.passed, false);
  assert.equal(suiteErrorWithPassingScenarios.releaseQualified, false);
  assert.equal(suiteErrorWithPassingScenarios.qualificationStatus, 'fail');
  assert.match(suiteErrorWithPassingScenarios.error, /Runtime tripwire/);

  const bootFailed = buildRealWindowSummary({
    desktopBin: 'dcc-mcp-desktop.exe',
    cuemeshOrigin: 'http://127.0.0.1:12345',
    runtimeStatus: { version: '0.1.7' },
    cdpEndpoint: 'http://127.0.0.1:9333',
    bootChecksPassed: false,
    scenariosReport: {
      summary: summarizeScenarioReport([{ name: '1. Send', required: true, status: 'pass' }]),
      scenarios: [{ name: '1. Send', required: true, status: 'pass' }],
    },
  });
  assert.equal(bootFailed.passed, false);
  assert.equal(bootFailed.bootChecksPassed, false);
  assert.equal(bootFailed.releaseQualified, false);
  assert.equal(bootFailed.qualificationStatus, 'incomplete');

  const fatalErrorWithSkipped = buildRealWindowSummary({
    desktopBin: 'dcc-mcp-desktop.exe',
    cuemeshOrigin: 'http://127.0.0.1:12345',
    runtimeStatus: { version: '0.1.7' },
    cdpEndpoint: 'http://127.0.0.1:9333',
    bootChecksPassed: true,
    runError: new Error('Runtime tripwire detected fatal error'),
    scenariosReport: {
      passed: false,
      error: 'Runtime tripwire detected fatal error',
      summary: summarizeScenarioReport([
        { name: '1. Send', required: true, status: 'skipped' },
        { name: '4. Modes', required: true, status: 'pass' },
      ]),
      scenarios: [
        { name: '1. Send', required: true, status: 'skipped', skippedReason: 'Blocked' },
        { name: '4. Modes', required: true, status: 'pass' },
      ],
    },
  });
  assert.equal(fatalErrorWithSkipped.passed, false);
  assert.equal(fatalErrorWithSkipped.releaseQualified, false);
  assert.equal(fatalErrorWithSkipped.qualificationStatus, 'fail');

  const explicitSummaryFailWithSkipped = buildRealWindowSummary({
    desktopBin: 'dcc-mcp-desktop.exe',
    cuemeshOrigin: 'http://127.0.0.1:12345',
    runtimeStatus: { version: '0.1.7' },
    cdpEndpoint: 'http://127.0.0.1:9333',
    bootChecksPassed: true,
    scenariosReport: {
      summary: {
        ...summarizeScenarioReport([
          { name: '1. Send', required: true, status: 'skipped' },
          { name: '4. Modes', required: true, status: 'pass' },
        ]),
        qualificationStatus: 'fail',
      },
      scenarios: [
        { name: '1. Send', required: true, status: 'skipped', skippedReason: 'Blocked' },
        { name: '4. Modes', required: true, status: 'pass' },
      ],
    },
  });
  assert.equal(explicitSummaryFailWithSkipped.passed, false);
  assert.equal(explicitSummaryFailWithSkipped.releaseQualified, false);
  assert.equal(explicitSummaryFailWithSkipped.qualificationStatus, 'fail');

  const allSixScenarios = REQUIRED_E2E_SCENARIO_NAMES.map((name, index) => ({
    name,
    required: true,
    status: 'pass',
    detail:
      index === 0
        ? { transport: 'isolated-local-acp-real-window', streamingObserved: [true, true] }
        : undefined,
  }));

  const qualified = buildRealWindowSummary({
    desktopBin: 'dcc-mcp-desktop.exe',
    cuemeshOrigin: 'http://127.0.0.1:12345',
    runtimeStatus: { version: '0.1.7' },
    cdpEndpoint: 'http://127.0.0.1:9333',
    bootChecksPassed: true,
    scenariosReport: {
      passed: true,
      summary: summarizeScenarioReport(allSixScenarios, { requireExecuted: true }),
      scenarios: allSixScenarios,
    },
  });
  assert.equal(qualified.passed, true);
  assert.equal(qualified.bootChecksPassed, true);
  assert.equal(qualified.releaseQualified, true);
  assert.equal(qualified.qualificationStatus, 'qualified');
  assert.equal(qualified.error, null);
  assert.deepEqual(qualified.skippedScenarios, []);

  // Only 1 scenario passing must NOT be qualified.
  const oneOnly = [{ name: REQUIRED_E2E_SCENARIO_NAMES[0], required: true, status: 'pass' }];
  const oneOnlySummary = summarizeScenarioReport(oneOnly, { requireExecuted: true });
  assert.equal(oneOnlySummary.qualificationStatus, 'incomplete');
  assert.equal(oneOnlySummary.releaseQualified, false);
  assert.equal(oneOnlySummary.missingRequiredScenarios.length, 5);
  const oneOnlyParent = buildRealWindowSummary({
    desktopBin: 'dcc-mcp-desktop.exe',
    cuemeshOrigin: 'http://127.0.0.1:12345',
    runtimeStatus: { version: '0.1.7' },
    cdpEndpoint: 'http://127.0.0.1:9333',
    bootChecksPassed: true,
    scenariosReport: {
      passed: true,
      summary: summarizeScenarioReport(oneOnly),
      scenarios: oneOnly,
    },
  });
  assert.equal(oneOnlyParent.releaseQualified, false);
  assert.equal(oneOnlyParent.qualificationStatus, 'incomplete');

  // All 6 passing but Scenario 1 lacking streaming evidence must fail qualification.
  const terminalOnlyScenarios = allSixScenarios.map((entry, index) =>
    index === 0
      ? {
          ...entry,
          detail: { transport: 'isolated-local-acp-real-window', streamingObserved: [false, false] },
        }
      : entry,
  );
  const terminalOnlySummary = summarizeScenarioReport(terminalOnlyScenarios, { requireExecuted: true });
  assert.equal(terminalOnlySummary.qualificationStatus, 'fail');
  assert.equal(terminalOnlySummary.releaseQualified, false);
  assert.equal(terminalOnlySummary.streamingEvidenceValid, false);
  const terminalOnlyParent = buildRealWindowSummary({
    desktopBin: 'dcc-mcp-desktop.exe',
    cuemeshOrigin: 'http://127.0.0.1:12345',
    runtimeStatus: { version: '0.1.7' },
    cdpEndpoint: 'http://127.0.0.1:9333',
    bootChecksPassed: true,
    scenariosReport: {
      passed: true,
      summary: summarizeScenarioReport(terminalOnlyScenarios),
      scenarios: terminalOnlyScenarios,
    },
  });
  assert.equal(terminalOnlyParent.releaseQualified, false);
  assert.equal(terminalOnlyParent.qualificationStatus, 'fail');
  assert.match(terminalOnlyParent.error, /streaming evidence/i);

  // Real-window mode with all 6 passing but Scenario 1 missing detail or transport must fail qualification.
  for (const [label, detail] of [
    ['null', null],
    ['empty', {}],
    ['undefined', undefined],
    ['single-turn', { transport: 'isolated-local-acp-real-window', streamingObserved: [true] }],
  ]) {
    const scenarios = allSixScenarios.map((entry, index) =>
      index === 0 ? { ...entry, detail } : entry,
    );
    const parent = buildRealWindowSummary({
      desktopBin: 'dcc-mcp-desktop.exe',
      cuemeshOrigin: 'http://127.0.0.1:12345',
      runtimeStatus: { version: '0.1.7' },
      cdpEndpoint: 'http://127.0.0.1:9333',
      bootChecksPassed: true,
      scenariosReport: {
        mode: 'real-window-cdp',
        passed: true,
        summary: summarizeScenarioReport(scenarios, { requireExecuted: true }),
        scenarios,
      },
    });
    assert.equal(parent.releaseQualified, false, `Case ${label} must not qualify`);
    assert.equal(parent.qualificationStatus, 'fail', `Case ${label} must fail`);
    assert.equal(parent.scenariosSummary.streamingEvidenceValid, false, `Case ${label} must mark streaming invalid`);
  }

  // Standalone non-window summarizeScenarioReport keeps independent semantics when detail and mode are omitted.
  const nonWindowScenarios = allSixScenarios.map((entry, index) =>
    index === 0 ? { ...entry, detail: undefined } : entry,
  );
  const nonWindowSummary = summarizeScenarioReport(nonWindowScenarios, { requireExecuted: true });
  assert.equal(nonWindowSummary.releaseQualified, true);
  assert.equal(nonWindowSummary.qualificationStatus, 'qualified');

  // Headless fixture mode must never claim installed release qualification even when all 6 pass.
  const fixtureSummary = summarizeScenarioReport(nonWindowScenarios, {
    requireExecuted: true,
    requireRealWindowTransport: false,
    mode: 'headless-fixture',
  });
  assert.equal(fixtureSummary.releaseQualified, false);
  assert.equal(fixtureSummary.qualificationStatus, 'incomplete');
  assert.equal(fixtureSummary.executedPassed, true);
  assert.equal(fixtureSummary.failed, 0);
  assert.equal(fixtureSummary.requiredSkipped, 0);

  const fixtureFailedSummary = summarizeScenarioReport(
    nonWindowScenarios.map((entry, index) => (index === 0 ? { ...entry, status: 'fail' } : entry)),
    {
      requireExecuted: true,
      requireRealWindowTransport: false,
      mode: 'headless-fixture',
    },
  );
  assert.equal(fixtureFailedSummary.releaseQualified, false);
  assert.equal(fixtureFailedSummary.qualificationStatus, 'fail');
  assert.equal(fixtureFailedSummary.executedPassed, false);
});

test('createAcpFixtureHandler covers streaming, continuation, cancel, and allow/deny permissions', () => {
  const frames = [];
  let intervalCb = null;
  let cleared = 0;
  const handle = createAcpFixtureHandler({
    send: (msg) => frames.push(msg),
    setIntervalFn: (cb) => {
      intervalCb = cb;
      return 1;
    },
    clearIntervalFn: () => {
      cleared += 1;
      intervalCb = null;
    },
  });

  // Malformed / non-object input is safely ignored.
  handle(null);
  assert.equal(frames.length, 0);
  assert.equal(extractPromptText([{ type: 'text', text: 'hello' }, 'world']), 'hello world');

  handle({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(frames.at(-1).result.protocolVersion, 1);

  handle({ jsonrpc: '2.0', id: 2, method: 'session/new' });
  const newSessionResult = frames.at(-1).result;
  const sessionId = newSessionResult.sessionId;
  assert.ok(sessionId);
  assert.equal(newSessionResult.configOptions.length, 1);
  assert.equal(newSessionResult.configOptions[0].category, 'model');
  assert.equal(newSessionResult.configOptions[0].currentValue, 'e2e-fixture-model');
  assert.deepEqual(newSessionResult.configOptions[0].options, [
    { value: 'e2e-fixture-model', name: 'E2E Local Fixture Model' },
  ]);

  // Turn 1 normal reply
  handle({
    jsonrpc: '2.0',
    id: 3,
    method: 'session/prompt',
    params: { sessionId, prompt: [{ type: 'text', text: 'Inspect UV mirrors' }] },
  });
  const turn1Chunks = frames
    .filter((f) => f.method === 'session/update')
    .map((f) => f.params.update.content.text)
    .join('');
  assert.match(turn1Chunks, /Deterministic fixture reply/);
  assert.match(turn1Chunks, /turn=1/);
  assert.equal(frames.at(-1).result.stopReason, 'end_turn');

  // Turn 2 continuation remembers turn 1 prompt
  const beforeTurn2 = frames.length;
  handle({
    jsonrpc: '2.0',
    id: 4,
    method: 'session/prompt',
    params: { sessionId, prompt: [{ type: 'text', text: 'Follow up' }] },
  });
  const turn2Chunks = frames
    .slice(beforeTurn2)
    .filter((f) => f.method === 'session/update')
    .map((f) => f.params.update.content.text)
    .join('');
  assert.match(turn2Chunks, /turn=2/);
  assert.match(turn2Chunks, /Inspect UV mirrors/);

  // LONG_STREAM + session/cancel
  handle({
    jsonrpc: '2.0',
    id: 5,
    method: 'session/prompt',
    params: { sessionId, prompt: [{ type: 'text', text: 'LONG_STREAM weights' }] },
  });
  assert.ok(intervalCb, 'LONG_STREAM must start streaming timer');
  intervalCb();
  handle({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
  assert.equal(cleared, 1);
  assert.equal(frames.at(-1).id, 5);
  assert.equal(frames.at(-1).result.stopReason, 'cancelled');

  // TRIGGER_APPROVAL allow_once and reject_once
  for (const [promptId, optionId, expected] of [
    [6, 'allow_once', /Tool call approved and completed in Maya 2025\./],
    [7, 'reject_once', /Tool call denied by user\./],
  ]) {
    const start = frames.length;
    handle({
      jsonrpc: '2.0',
      id: promptId,
      method: 'session/prompt',
      params: { sessionId, prompt: [{ type: 'text', text: 'TRIGGER_APPROVAL check' }] },
    });
    const permReq = frames.at(-1);
    assert.equal(permReq.method, 'session/request_permission');
    handle({
      jsonrpc: '2.0',
      id: permReq.id,
      result: { outcome: { outcome: 'selected', optionId } },
    });
    const text = frames
      .slice(start)
      .filter((f) => f.method === 'session/update')
      .map((f) => f.params.update.content.text)
      .join('');
    assert.match(text, expected);
    assert.equal(frames.at(-1).id, promptId);
    assert.equal(frames.at(-1).result.stopReason, 'end_turn');
  }
});

test('writeIsolatedAcpFixtureManifest emits a valid CueMesh Team manifest', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-acp-manifest-test-'));
  try {
    const manifestPath = writeIsolatedAcpFixtureManifest(dir, 'C:\\synthetic\\fixture.mjs', {
      agentId: 'e2e-acp-fixture',
      nodeExec: 'C:\\synthetic\\node.exe',
    });
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(parsed.apiVersion, 'cuemesh.dev/v1');
    assert.equal(parsed.kind, 'Team');
    assert.equal(parsed.agents.length, 1);
    assert.equal(parsed.agents[0].id, 'e2e-acp-fixture');
    assert.equal(parsed.agents[0].type, 'generic');
    assert.deepEqual(parsed.agents[0].capabilities, { sessions: 'supported', acp: 'supported' });
    assert.deepEqual(parsed.agents[0].entrypoints.acp.command, [
      'C:\\synthetic\\node.exe',
      'C:\\synthetic\\fixture.mjs',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('run admission helpers accept native CueMesh 202 and fail closed on invalid identity', () => {
  for (const okStatus of [200, 201, 202]) {
    assert.equal(isRunAdmissionStatus(okStatus), true);
    const id = assertRunAdmissionResponse(
      { status: okStatus, body: { id: `run-${okStatus}`, session_id: 'sess-1' } },
      'sess-1',
      'test-run',
    );
    assert.equal(id, `run-${okStatus}`);
  }
  for (const badStatus of [400, 404, 409, 500, undefined]) {
    assert.equal(isRunAdmissionStatus(badStatus), false);
    assert.throws(
      () => assertRunAdmissionResponse({ status: badStatus, body: { id: 'run-x' } }, 'sess-1', 'bad-status'),
      /admission failed/,
    );
  }
  assert.throws(
    () => assertRunAdmissionResponse({ status: 202, body: { session_id: 'sess-1' } }, 'sess-1', 'missing-id'),
    /non-empty run id/,
  );
  assert.throws(
    () => assertRunAdmissionResponse({ status: 202, body: { id: 'run-1', session_id: 'sess-other' } }, 'sess-1', 'wrong-sess'),
    /session_id mismatch/,
  );
});

test('extractBoundedTurnMarker avoids runtime preamble and filesystem paths across continuation turns', () => {
  const preamble = '<runtime_context>\ncwd: C:\\synthetic\\workspace\n</runtime_context>\n';
  assert.equal(
    extractBoundedTurnMarker([
      { type: 'text', text: `${preamble}Inspect UV mirrors (E2E_TURN_MARKER:turn1_uv_mirrors)` },
    ]),
    'E2E_TURN_MARKER:turn1_uv_mirrors',
  );

  const withoutMarker = extractBoundedTurnMarker([
    { type: 'text', text: `${preamble}Check /Users/demo/hero.ma seam` },
  ]);
  assert.equal(withoutMarker.includes('runtime_context'), false);
  assert.equal(withoutMarker.includes('/Users/demo'), false);
  assert.equal(withoutMarker, 'Check [path] seam');

  const overlong = extractBoundedTurnMarker(`x`.repeat(150));
  assert.equal(overlong.length, 80);

  const frames = [];
  const handle = createAcpFixtureHandler({ send: (msg) => frames.push(msg) });
  handle({ jsonrpc: '2.0', id: 1, method: 'session/new' });
  const sessionId = frames.at(-1).result.sessionId;
  handle({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/prompt',
    params: {
      sessionId,
      prompt: [{ type: 'text', text: `${preamble}Inspect UV (E2E_TURN_MARKER:turn1_check)` }],
    },
  });
  const beforeTurn2 = frames.length;
  handle({
    jsonrpc: '2.0',
    id: 3,
    method: 'session/prompt',
    params: { sessionId, prompt: [{ type: 'text', text: 'Follow up' }] },
  });
  const turn2Text = frames
    .slice(beforeTurn2)
    .filter((f) => f.method === 'session/update')
    .map((f) => f.params.update.content.text)
    .join('');
  assert.match(turn2Text, /turn=2/);
  assert.match(turn2Text, /E2E_TURN_MARKER:turn1_check/);
  assert.equal(turn2Text.includes('runtime_context'), false);
  assert.equal(turn2Text.includes('C:\\synthetic\\workspace'), false);
});

test('createAcpFixtureHandler routes directives from the current turn only, ignoring replayed history', () => {
  let startedTimers = 0;
  const frames = [];
  const handle = createAcpFixtureHandler({
    send: (msg) => frames.push(msg),
    setIntervalFn: () => {
      startedTimers += 1;
      return startedTimers;
    },
    clearIntervalFn: () => {},
  });
  handle({ jsonrpc: '2.0', id: 1, method: 'session/new' });
  const sessionId = frames.at(-1).result.sessionId;

  // Multi-part replayed prompt: earlier part has LONG_STREAM, latest part has TRIGGER_APPROVAL.
  handle({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/prompt',
    params: {
      sessionId,
      prompt: [
        { type: 'text', text: 'History:\nUser: LONG_STREAM inspect every bone weight\nAssistant: [cancelled]' },
        { type: 'text', text: 'TRIGGER_APPROVAL run Maya export check' },
      ],
    },
  });
  assert.equal(startedTimers, 0, 'Replayed LONG_STREAM in history must not start a stream timer');
  const perm1 = frames.at(-1);
  assert.equal(perm1.method, 'session/request_permission');
  handle({ jsonrpc: '2.0', id: perm1.id, result: { outcome: { outcome: 'selected', optionId: 'allow_once' } } });

  // Single-string replayed transcript: earlier lines have LONG_STREAM, final line has TRIGGER_APPROVAL.
  handle({
    jsonrpc: '2.0',
    id: 3,
    method: 'session/prompt',
    params: {
      sessionId,
      prompt: [
        {
          type: 'text',
          text: [
            '<conversation_history>',
            'User: LONG_STREAM inspect every bone weight',
            'Assistant: chunk-1 chunk-2',
            '</conversation_history>',
            'User: TRIGGER_APPROVAL second destructive action',
          ].join('\n'),
        },
      ],
    },
  });
  assert.equal(startedTimers, 0, 'Single-string history with LONG_STREAM must not hijack TRIGGER_APPROVAL');
  const perm2 = frames.at(-1);
  assert.equal(perm2.method, 'session/request_permission');
  handle({ jsonrpc: '2.0', id: perm2.id, result: { outcome: { outcome: 'selected', optionId: 'reject_once' } } });

  // Normal follow-up after replayed history containing both directives must return a normal reply.
  const beforeFollowUp = frames.length;
  handle({
    jsonrpc: '2.0',
    id: 4,
    method: 'session/prompt',
    params: {
      sessionId,
      prompt: [
        {
          type: 'text',
          text: 'User: LONG_STREAM old\nUser: TRIGGER_APPROVAL old\nFollow up on export check',
        },
      ],
    },
  });
  assert.equal(startedTimers, 0);
  const followUpFrames = frames.slice(beforeFollowUp);
  assert.equal(followUpFrames.some((f) => f.method === 'session/request_permission'), false);
  const followUpText = followUpFrames
    .filter((f) => f.method === 'session/update')
    .map((f) => f.params.update.content.text)
    .join('');
  assert.match(followUpText, /Deterministic fixture reply/);
  assert.equal(followUpFrames.at(-1).result.stopReason, 'end_turn');
});

test('Surface Bridge helpers read native event.id and unwrap inner body.result receipts strictly', () => {
  assert.equal(extractDispatchedActionId({ event: { id: 'evt_123', seq: 7 } }), 'evt_123');
  assert.equal(extractDispatchedActionId({ action: { id: 'act_456' } }), 'act_456');
  assert.equal(extractDispatchedActionId({ id: 'legacy_789' }), 'legacy_789');
  assert.equal(extractDispatchedActionId({ ok: true }), null);
  assert.equal(extractDispatchedActionId(null), null);

  // Outer lookup ok=true must not mask inner action ok=false.
  const failedInner = unwrapSurfaceActionReceipt(
    {
      ok: true,
      result: { actionId: 'evt_1', action: 'set_appearance', seq: 3, ok: false, error: 'invalid_theme_preference' },
    },
    { actionId: 'evt_1', action: 'set_appearance', seq: 3 },
  );
  assert.equal(failedInner.ok, false);
  assert.equal(failedInner.error, 'invalid_theme_preference');

  // Pending / not-yet-ready result returns null.
  assert.equal(unwrapSurfaceActionReceipt({ ok: true, result: null }, { actionId: 'evt_1' }), null);

  // Mismatched identity or missing boolean ok fails closed.
  assert.throws(
    () =>
      unwrapSurfaceActionReceipt(
        { ok: true, result: { actionId: 'evt_other', action: 'get_appearance', seq: 1, ok: true } },
        { actionId: 'evt_1', action: 'get_appearance', seq: 1 },
      ),
    /actionId mismatch/,
  );
  assert.throws(
    () =>
      unwrapSurfaceActionReceipt(
        { ok: true, result: { actionId: 'evt_1', action: 'other_action', seq: 1, ok: true } },
        { actionId: 'evt_1', action: 'get_appearance', seq: 1 },
      ),
    /action mismatch/,
  );
  assert.throws(
    () =>
      unwrapSurfaceActionReceipt(
        { ok: true, result: { actionId: 'evt_1', action: 'get_appearance', seq: 9, ok: true } },
        { actionId: 'evt_1', action: 'get_appearance', seq: 1 },
      ),
    /seq mismatch/,
  );
  assert.throws(
    () =>
      unwrapSurfaceActionReceipt(
        { ok: true, result: { actionId: 'evt_1', action: 'get_appearance', seq: 1 } },
        { actionId: 'evt_1' },
      ),
    /missing boolean ok flag/,
  );
});

test('matchPendingApprovalEvent enforces strict approval_requested identity and pending options', () => {
  const validEvent = {
    type: 'approval_requested',
    data: {
      approval_id: 'appr-1',
      run_id: 'run-1',
      session_id: 'sess-1',
      options: [
        { optionId: 'allow_once', name: 'Allow once' },
        { optionId: 'reject_once', name: 'Decline' },
      ],
    },
  };
  const matched = matchPendingApprovalEvent(validEvent, { sessionId: 'sess-1', runId: 'run-1' });
  assert.ok(matched);
  assert.equal(matched.approvalId, 'appr-1');
  assert.equal(matched.sessionId, 'sess-1');
  assert.deepEqual(matched.optionIds, ['allow_once', 'reject_once']);

  // Native CueMesh prompt.approval.requested event with options[].id and kind.
  const nativeEvent = {
    event_type: 'prompt.approval.requested',
    data: {
      approval_id: 'appr-native-1',
      run_id: 'run-native-1',
      session_id: 'sess-native-1',
      status: 'pending',
      options: [
        { id: 'opt-allow', kind: 'allow_once', label: 'Allow' },
        { id: 'opt-reject', kind: 'reject_once', label: 'Reject' },
      ],
    },
  };
  const matchedNative = matchPendingApprovalEvent(nativeEvent, {
    sessionId: 'sess-native-1',
    runId: 'run-native-1',
  });
  assert.ok(matchedNative);
  assert.equal(matchedNative.approvalId, 'appr-native-1');
  assert.deepEqual(matchedNative.optionIds, ['opt-allow', 'opt-reject']);
  assert.equal(resolveUniqueApprovalOption(matchedNative, { kind: 'reject_once' })?.id, 'opt-reject');
  assert.equal(resolveUniqueApprovalOption(matchedNative, { kind: 'allow_once' })?.id, 'opt-allow');
  assert.equal(resolveUniqueApprovalOption(matchedNative, { kind: 'allow_always' }), null);

  // Ambiguous duplicate kind must fail closed.
  const ambiguous = {
    ...matchedNative,
    options: [
      { id: 'opt-r1', kind: 'reject_once' },
      { id: 'opt-r2', kind: 'reject_once' },
    ],
  };
  assert.equal(resolveUniqueApprovalOption(ambiguous, { kind: 'reject_once' }), null);

  // Already seen approval rejected.
  assert.equal(
    matchPendingApprovalEvent(validEvent, { sessionId: 'sess-1', runId: 'run-1', seenApprovalIds: new Set(['appr-1']) }),
    null,
  );
  // Missing run_id or missing session_id (when expected) rejected.
  assert.equal(
    matchPendingApprovalEvent(
      { type: 'approval_requested', data: { approval_id: 'appr-2', session_id: 'sess-1', options: [{ optionId: 'allow_once' }] } },
      { sessionId: 'sess-1', runId: 'run-1' },
    ),
    null,
  );
  assert.equal(
    matchPendingApprovalEvent(
      { event_type: 'prompt.approval.requested', data: { approval_id: 'appr-no-sess', run_id: 'run-1', options: [{ id: 'opt-reject', kind: 'reject_once' }] } },
      { sessionId: 'sess-1', runId: 'run-1' },
    ),
    null,
  );
  // Non-pending status rejected.
  assert.equal(
    matchPendingApprovalEvent(
      { ...nativeEvent, data: { ...nativeEvent.data, status: 'resolved' } },
      { sessionId: 'sess-native-1', runId: 'run-native-1' },
    ),
    null,
  );
  // Generic event with options rejected.
  assert.equal(
    matchPendingApprovalEvent(
      { type: 'approval', data: { approval_id: 'appr-3', run_id: 'run-1', session_id: 'sess-1', options: [{ optionId: 'allow_once' }] } },
      { sessionId: 'sess-1', runId: 'run-1' },
    ),
    null,
  );
  // Duplicate option IDs or missing option IDs fail closed.
  assert.equal(
    matchPendingApprovalEvent(
      {
        event_type: 'prompt.approval.requested',
        data: {
          approval_id: 'appr-dup-opt',
          run_id: 'run-1',
          session_id: 'sess-1',
          options: [
            { id: 'same', kind: 'allow_once' },
            { id: 'same', kind: 'reject_once' },
          ],
        },
      },
      { sessionId: 'sess-1', runId: 'run-1' },
    ),
    null,
  );
  // Mismatched run_id / session_id / empty options rejected.
  assert.equal(matchPendingApprovalEvent(validEvent, { sessionId: 'sess-1', runId: 'run-other' }), null);
  assert.equal(matchPendingApprovalEvent(validEvent, { sessionId: 'sess-other', runId: 'run-1' }), null);
  assert.equal(
    matchPendingApprovalEvent(
      { type: 'approval_requested', data: { approval_id: 'appr-4', run_id: 'run-1', session_id: 'sess-1', options: [] } },
      { sessionId: 'sess-1', runId: 'run-1' },
    ),
    null,
  );
});

test('filterSessionRunIds strictly filters GET /api/v1/runs payloads by session_id', () => {
  const payload = {
    runs: [
      { id: 'run-a1', session_id: 'sess-a' },
      { id: 'run-b1', session_id: 'sess-b' },
      { id: 'run-no-sess' },
      { id: 'run-a2', session_id: 'sess-a' },
      { id: 'run-a1', session_id: 'sess-a' },
      { id: '   ', session_id: 'sess-a' },
    ],
  };
  assert.deepEqual(filterSessionRunIds(payload, 'sess-a'), ['run-a1', 'run-a2']);
  assert.deepEqual(filterSessionRunIds(payload.runs, 'sess-b'), ['run-b1']);
  assert.deepEqual(filterSessionRunIds(payload, 'sess-missing'), []);
  assert.throws(() => filterSessionRunIds(payload, '  '), /non-empty sessionId/);
});

test('verifyStableSessionHistory requires identical ordered message IDs and unchanged run count', () => {
  const first = [{ id: 'm1', role: 'user' }, { id: 'm2', role: 'assistant' }];
  const second = [{ id: 'm1', role: 'user' }, { id: 'm2', role: 'assistant' }];
  const verified = verifyStableSessionHistory(first, second, 1, 1);
  assert.deepEqual(verified, { messageIds: ['m1', 'm2'], runCount: 1 });

  assert.throws(
    () => verifyStableSessionHistory(first, [{ id: 'm2' }, { id: 'm1' }], 1, 1),
    /exact ordered message IDs/,
  );
  assert.throws(
    () => verifyStableSessionHistory([{ role: 'user' }], [{ role: 'user' }], 1, 1),
    /stable string id/,
  );
  assert.throws(
    () => verifyStableSessionHistory(first, second, 1, 2),
    /must not trigger a new run/,
  );
  assert.throws(
    () => verifyStableSessionHistory([], [], 0, 0),
    /must be non-empty/,
  );
});

test('resolveIsolatedSessionRowMatch requires exactly one visible sidebar row', () => {
  const muse = { kind: 'muse-history-thread', index: 0, visible: true, active: false };
  const hiddenMuse = { kind: 'muse-history-thread', index: 1, visible: false, active: false };
  const studio = { kind: 'thread-row', index: 0, visible: true, active: true };

  // Valid unique visible Muse or Studio rows (ignoring hidden duplicates).
  assert.deepEqual(resolveIsolatedSessionRowMatch([muse, hiddenMuse], 'sess-1'), {
    ok: true,
    reason: null,
    count: 1,
    match: muse,
  });
  assert.deepEqual(resolveIsolatedSessionRowMatch([hiddenMuse, studio], 'sess-1'), {
    ok: true,
    reason: null,
    count: 1,
    match: studio,
  });

  // Zero visible rows fails closed.
  assert.deepEqual(resolveIsolatedSessionRowMatch([], 'sess-1'), {
    ok: false,
    reason: 'none',
    count: 0,
    match: null,
  });
  assert.deepEqual(resolveIsolatedSessionRowMatch([hiddenMuse], 'sess-1'), {
    ok: false,
    reason: 'none',
    count: 0,
    match: null,
  });

  // Ambiguous visible rows fail closed.
  const ambiguous = resolveIsolatedSessionRowMatch([muse, studio], 'sess-1');
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.count, 2);
  assert.equal(ambiguous.match, null);
  assert.match(ambiguous.reason, /Ambiguous visible sidebar rows/);
});

test('isTransientNavigationError matches CDP reload errors and rejects unrelated failures', () => {
  assert.equal(isTransientNavigationError(new Error('Execution context was destroyed.')), true);
  assert.equal(
    isTransientNavigationError(new Error('Cannot find context with specified id')),
    true,
  );
  assert.equal(
    isTransientNavigationError(
      new Error('Execution context was destroyed, most likely because of a navigation.'),
    ),
    true,
  );
  assert.equal(
    isTransientNavigationError(new Error('Inspected target navigated or closed')),
    true,
  );
  assert.equal(
    isTransientNavigationError(new Error('Frame with the given id was not found.')),
    true,
  );
  assert.equal(
    isTransientNavigationError(new Error('Live WebView2 CDP socket closed unexpectedly')),
    false,
  );
  assert.equal(isTransientNavigationError(new Error('Assertion failed')), false);
});

test('reloadAndWaitForReady fences old document, retries transient navigation errors, and fails closed', async () => {
  const commands = [];
  const evalSteps = [
    // Step 0: stamp token before Page.reload
    true,
    // Step 1: old document still alive (must NOT falsely pass!)
    { sameDocument: true, readyState: 'complete', workbenchRootAlive: true, activeThreadId: true },
    // Step 2: transient error during document unload
    new Error('Execution context was destroyed, most likely because of a navigation.'),
    // Step 3: new document still loading
    { sameDocument: false, readyState: 'loading', workbenchRootAlive: false, activeThreadId: false },
    // Step 4: new document hydrated and ready
    { sameDocument: false, readyState: 'complete', workbenchRootAlive: true, activeThreadId: true },
  ];
  let idx = 0;
  let clock = 0;

  const result = await reloadAndWaitForReady({
    token: 'tok-test-1',
    timeoutMs: 5000,
    pollIntervalMs: 100,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    sendCdp: async (method, params) => {
      commands.push({ method, params });
    },
    evalJs: async () => {
      const next = evalSteps[idx++];
      if (next instanceof Error) throw next;
      return next;
    },
  });

  assert.deepEqual(result, { reloaded: true, token: 'tok-test-1', readyState: 'complete' });
  assert.deepEqual(commands, [{ method: 'Page.reload', params: { ignoreCache: true } }]);
  assert.equal(idx, evalSteps.length);

  // Non-transient error must fail fast without retrying until timeout.
  let nonTransientCalls = 0;
  await assert.rejects(
    () =>
      reloadAndWaitForReady({
        token: 'tok-test-2',
        timeoutMs: 5000,
        pollIntervalMs: 100,
        now: () => 0,
        sleep: async () => {
          throw new Error('should not sleep on non-transient error');
        },
        sendCdp: async () => {},
        evalJs: async () => {
          nonTransientCalls += 1;
          if (nonTransientCalls === 1) return true;
          throw new Error('Live WebView2 CDP socket closed unexpectedly');
        },
      }),
    /CDP socket closed unexpectedly/,
  );
  assert.equal(nonTransientCalls, 2);

  // Timeout when old document never reloads must throw with diagnostic details.
  let staleClock = 0;
  await assert.rejects(
    () =>
      reloadAndWaitForReady({
        token: 'tok-test-3',
        timeoutMs: 300,
        pollIntervalMs: 100,
        now: () => staleClock,
        sleep: async (ms) => {
          staleClock += ms;
        },
        sendCdp: async () => {},
        evalJs: async (expr) =>
          expr.includes('__DCC_E2E_RELOAD_TOKEN__ =')
            ? true
            : { sameDocument: true, readyState: 'complete', workbenchRootAlive: true, activeThreadId: true },
      }),
    /Timed out after 300ms waiting for new document ready after Page\.reload/,
  );
});

test('resolveHistoryDrawerOpener enforces priority, uniqueness, and menu fallback', () => {
  const pane = { kind: 'chat-pane-toggle', index: 0, visible: true };
  const restore = { kind: 'sidebar-restore', index: 0, visible: true };
  const rail = { kind: 'chat-rail-toggle', index: 0, visible: true };
  const hiddenRail = { kind: 'chat-rail-toggle', index: 1, visible: false };
  const more = { kind: 'layout-more', index: 0, visible: true };

  // Direct chat-pane toggle wins over lower-priority rail/menu openers.
  assert.deepEqual(resolveHistoryDrawerOpener([rail, pane, more]), {
    ok: true,
    mode: 'direct',
    count: 1,
    match: pane,
    reason: null,
  });

  // Fallback to sidebar-restore, then chat-rail-toggle (ignoring hidden duplicates), then layout-more menu.
  assert.deepEqual(resolveHistoryDrawerOpener([rail, restore, more]), {
    ok: true,
    mode: 'direct',
    count: 1,
    match: restore,
    reason: null,
  });
  assert.deepEqual(resolveHistoryDrawerOpener([hiddenRail, rail, more]), {
    ok: true,
    mode: 'direct',
    count: 1,
    match: rail,
    reason: null,
  });
  assert.deepEqual(resolveHistoryDrawerOpener([hiddenRail, more]), {
    ok: true,
    mode: 'menu',
    count: 1,
    match: more,
    reason: null,
  });

  // No visible opener fails closed.
  const none = resolveHistoryDrawerOpener([hiddenRail]);
  assert.equal(none.ok, false);
  assert.equal(none.count, 0);
  assert.equal(none.match, null);
  assert.match(none.reason, /No visible history drawer opener/);

  // Ambiguous visible openers of the same priority kind fail closed.
  const dup = resolveHistoryDrawerOpener([pane, { kind: 'chat-pane-toggle', index: 1, visible: true }]);
  assert.equal(dup.ok, false);
  assert.equal(dup.count, 2);
  assert.equal(dup.match, null);
  assert.match(dup.reason, /Ambiguous visible history drawer opener "chat-pane-toggle"/);
});

test('classifySidebarSessionLookupFailure categorizes drawer, filter, group, and row states without leaking text', () => {
  const base = {
    navPresent: true,
    navExpanded: true,
    navStacked: false,
    drawerMounted: true,
    drawerInert: false,
    drawerAriaHidden: 'false',
    drawerVisible: true,
    openerAttempted: 'chat-pane-toggle',
    museHistorySectionPresent: true,
    museHistoryRowCount: 0,
    studioThreadRowCount: 0,
    projectGroupCount: 0,
    collapsedProjectGroupCount: 0,
    searchQueryActive: false,
    targetCandidateCount: 0,
    targetVisibleCount: 0,
    targetHiddenCount: 0,
    secretTitle: 'MUST_NOT_LEAK_SESSION_TITLE',
    localPath: '/example/private/secret.ma',
  };

  const cases = [
    [{ ...base, navExpanded: false, drawerMounted: false, drawerVisible: false }, 'drawer_not_mounted'],
    [{ ...base, drawerInert: true }, 'drawer_not_interactive'],
    [{ ...base, drawerAriaHidden: 'true' }, 'drawer_not_interactive'],
    [{ ...base, targetCandidateCount: 2, targetVisibleCount: 2 }, 'ambiguous_visible_rows'],
    [{ ...base, targetCandidateCount: 1, targetVisibleCount: 0, targetHiddenCount: 1 }, 'target_present_but_hidden'],
    [{ ...base, searchQueryActive: true }, 'search_filter_active'],
    [{ ...base, projectGroupCount: 2, collapsedProjectGroupCount: 1 }, 'project_group_collapsed'],
    [{ ...base }, 'row_missing_with_empty_list'],
    [{ ...base, museHistoryRowCount: 3 }, 'row_missing_with_populated_list'],
  ];

  for (const [input, expectedCategory] of cases) {
    const out = classifySidebarSessionLookupFailure(input);
    assert.equal(out.category, expectedCategory);
    assert.equal(out.summary.includes('MUST_NOT_LEAK_SESSION_TITLE'), false);
    assert.equal(out.summary.includes('secret.ma'), false);
    assert.deepEqual(JSON.parse(out.summary).category, expectedCategory);
  }

  const postSelect = classifySidebarSessionLookupFailure({
    ...base,
    viewportWidth: 960,
    activeThreadMatchesTarget: true,
    navStacked: true,
    navExpanded: false,
    drawerInert: true,
    drawerAriaHidden: 'true',
    targetCandidateCount: 1,
    targetVisibleCount: 0,
    targetHiddenCount: 1,
    targetActiveCount: 0,
  });
  const parsedPostSelect = JSON.parse(postSelect.summary);
  assert.equal(postSelect.category, 'drawer_not_interactive');
  assert.equal(parsedPostSelect.viewportWidth, 960);
  assert.equal(parsedPostSelect.activeThreadMatchesTarget, true);
  assert.equal(parsedPostSelect.navStacked, true);
  assert.equal(parsedPostSelect.drawerInert, true);
  assert.equal(parsedPostSelect.targetActiveCount, 0);
});

test('verifySelectedSessionInSidebar reopens collapsed drawer after selection without relaxing identity checks', async () => {
  const baseState = {
    viewportWidth: 1080,
    activeThreadMatchesTarget: true,
    navPresent: true,
    navExpanded: true,
    navStacked: false,
    drawerMounted: true,
    drawerInert: false,
    drawerAriaHidden: 'false',
    drawerVisible: true,
    drawerInteractive: true,
    museHistorySectionPresent: true,
    museHistoryRowCount: 1,
    studioThreadRowCount: 0,
    projectGroupCount: 0,
    collapsedProjectGroupCount: 0,
    searchQueryActive: false,
    targetCandidateCount: 1,
    targetVisibleCount: 1,
    targetHiddenCount: 0,
    targetActiveCount: 1,
  };

  // Wide viewport: drawer stays interactive, no reopen needed.
  let wideReopens = 0;
  const wideResult = await verifySelectedSessionInSidebar({
    sessionId: 'sess-wide',
    evalJs: async () => baseState,
    reopenDrawer: async () => {
      wideReopens += 1;
      return { opened: true, opener: 'chat-rail-toggle' };
    },
    waitUntilFn: async () => true,
  });
  assert.deepEqual(wideResult, { reopened: false, opener: null });
  assert.equal(wideReopens, 0);

  // Narrow viewport: auto-collapsed drawer is reopened once after activeThreadId matches.
  let narrowReopens = 0;
  const narrowResult = await verifySelectedSessionInSidebar({
    sessionId: 'sess-narrow',
    evalJs: async () => ({
      ...baseState,
      viewportWidth: 960,
      navStacked: true,
      navExpanded: false,
      drawerInert: true,
      drawerAriaHidden: 'true',
      drawerInteractive: false,
      targetVisibleCount: 0,
      targetActiveCount: 0,
    }),
    reopenDrawer: async () => {
      narrowReopens += 1;
      return { opened: true, opener: 'chat-rail-toggle' };
    },
    waitUntilFn: async () => true,
  });
  assert.deepEqual(narrowResult, { reopened: true, opener: 'chat-rail-toggle' });
  assert.equal(narrowReopens, 1);

  // Race: drawer closes after initial check; row wait fails once, reopens once, then passes.
  let raceStateReads = 0;
  let raceRowWaits = 0;
  let raceReopens = 0;
  const raceResult = await verifySelectedSessionInSidebar({
    sessionId: 'sess-race',
    evalJs: async () => {
      raceStateReads += 1;
      if (raceStateReads === 1) return { ...baseState, viewportWidth: 1079, navStacked: true };
      return {
        ...baseState,
        viewportWidth: 1079,
        navStacked: true,
        navExpanded: false,
        drawerMounted: false,
        drawerVisible: false,
        drawerInteractive: false,
        targetCandidateCount: 0,
        targetVisibleCount: 0,
        targetActiveCount: 0,
      };
    },
    reopenDrawer: async () => {
      raceReopens += 1;
      return { opened: true, opener: 'layout-more' };
    },
    waitUntilFn: async (_eval, _expr, _ms, label) => {
      if (label.includes('activeThreadId')) return true;
      raceRowWaits += 1;
      if (raceRowWaits === 1) throw new Error('Timed out waiting for active row');
      return true;
    },
  });
  assert.deepEqual(raceResult, { reopened: true, opener: 'layout-more' });
  assert.equal(raceReopens, 1);
  assert.equal(raceRowWaits, 2);

  // Wrong activeThreadId fails closed without attempting to reopen the drawer.
  let wrongReopens = 0;
  await assert.rejects(
    () =>
      verifySelectedSessionInSidebar({
        sessionId: 'sess-expected',
        initialOpener: 'chat-rail-toggle',
        evalJs: async () => ({
          ...baseState,
          viewportWidth: 640,
          activeThreadMatchesTarget: false,
          navStacked: true,
          navExpanded: false,
          drawerInteractive: false,
          targetActiveCount: 0,
        }),
        reopenDrawer: async () => {
          wrongReopens += 1;
          return { opened: true, opener: 'chat-rail-toggle' };
        },
        waitUntilFn: async (_eval, _expr, _ms, label) => {
          if (label.includes('activeThreadId')) throw new Error('Timed out waiting for activeThreadId');
          return true;
        },
      }),
    (err) => {
      assert.match(err.message, /Timed out waiting for activeThreadId/);
      assert.match(err.message, /"viewportWidth":640/);
      assert.match(err.message, /"activeThreadMatchesTarget":false/);
      return true;
    },
  );
  assert.equal(wrongReopens, 0);

  // Ambiguous visible rows still fail closed with post-selection diagnostics and no reopen loop.
  let dupReopens = 0;
  await assert.rejects(
    () =>
      verifySelectedSessionInSidebar({
        sessionId: 'sess-dup',
        evalJs: async () => ({
          ...baseState,
          viewportWidth: 1080,
          targetCandidateCount: 2,
          targetVisibleCount: 2,
          targetActiveCount: 1,
        }),
        reopenDrawer: async () => {
          dupReopens += 1;
          return { opened: true, opener: 'chat-rail-toggle' };
        },
        waitUntilFn: async (_eval, _expr, _ms, label) => {
          if (label.includes('activeThreadId')) return true;
          throw new Error('Timed out waiting for unique active row');
        },
      }),
    (err) => {
      assert.match(err.message, /\[ambiguous_visible_rows\]/);
      assert.match(err.message, /"viewportWidth":1080/);
      assert.match(err.message, /"activeThreadMatchesTarget":true/);
      assert.match(err.message, /"targetVisibleCount":2/);
      return true;
    },
  );
  assert.equal(dupReopens, 0);
});

test('redactDiagnosticText strips local paths and tokens and caps length', () => {
  assert.equal(redactDiagnosticText(null), null);
  assert.equal(redactDiagnosticText('   '), null);
  const sanitized = redactDiagnosticText(
    'Failed with mat_1234567890abcdef at C:\\Users\\alice\\secret.txt and /home/alice/repo/file.ts',
  );
  assert.equal(sanitized, 'Failed with [redacted-token] at [path] and [path]');
  const capped = redactDiagnosticText('x'.repeat(300), 20);
  assert.equal(capped, `${'x'.repeat(20)}...`);
});

test('submitComposerPrompt locks exact session composer and fails closed without resending', async () => {
  const calls = [];
  const okResult = await submitComposerPrompt(
    async (expr) => {
      calls.push(expr);
      if (calls.length === 1) {
        return {
          ok: true,
          testId: 'composer-input',
          sessionId: 'ses-1',
          draft: 'false',
          promptLength: 5,
          diag: { expectedSessionId: 'ses-1', activeThreadId: 'ses-1' },
        };
      }
      return {
        ready: true,
        method: 'button',
        slot: 'send',
        disabled: false,
        count: 1,
        ariaLabel: 'Send',
      };
    },
    'hello',
    { expectedSessionId: 'ses-1', readyTimeoutMs: 50, pollIntervalMs: 5 },
  );
  assert.deepEqual(okResult, {
    method: 'button',
    slot: 'send',
    testId: 'composer-input',
    sessionId: 'ses-1',
    promptLength: 5,
    ariaLabel: 'Send',
  });
  assert.equal(calls.length, 2);

  await assert.rejects(
    () =>
      submitComposerPrompt(
        async () => ({
          ok: false,
          reason: 'composer-session-mismatch-or-hidden',
          diag: { expectedSessionId: 'ses-expected', availableSessionIds: ['ses-other'] },
        }),
        'hello',
        { expectedSessionId: 'ses-expected', readyTimeoutMs: 20, pollIntervalMs: 5 },
      ),
    (err) => {
      assert.match(err.message, /composer-session-mismatch-or-hidden/);
      assert.equal(err.diagnostics?.phase, 'fill');
      return true;
    },
  );

  await assert.rejects(
    () =>
      submitComposerPrompt(
        async (expr) =>
          expr.includes('promptVal')
            ? { ok: true, testId: 'composer-input', sessionId: 'ses-1', promptLength: 5 }
            : { ready: false, found: true, disabled: true, slot: 'send', count: 1 },
        'hello',
        { expectedSessionId: 'ses-1', readyTimeoutMs: 20, pollIntervalMs: 5 },
      ),
    (err) => {
      assert.match(err.message, /Composer send control unavailable for session ses-1/);
      assert.equal(err.diagnostics?.sendProbe?.disabled, true);
      return true;
    },
  );

  // When expectedSessionId composer disappears before click, probeSendExpr must fail closed
  // with composer_missing and never fall back to document or click another session's send button.
  let otherSessionClicked = false;
  const fakeSendBtn = {
    disabled: false,
    isConnected: true,
    getBoundingClientRect: () => ({ width: 24, height: 24 }),
    getAttribute: (name) => (name === 'data-dcc-slot' ? 'send' : null),
    click: () => {
      otherSessionClicked = true;
    },
  };
  const fakeOtherBox = {
    isConnected: true,
    getBoundingClientRect: () => ({ width: 200, height: 40 }),
    getAttribute: (name) => (name === 'data-session-id' ? 'ses-other' : null),
    closest: () => null,
    parentElement: null,
  };
  const fakeDocument = {
    querySelectorAll: (selector) => {
      if (selector === 'textarea[data-testid="composer-input"]') return [fakeOtherBox];
      if (selector === 'button[data-dcc-slot="send"]') return [fakeSendBtn];
      return [];
    },
    querySelector: () => null,
  };
  const fakeWindow = {
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
  };
  await assert.rejects(
    () =>
      submitComposerPrompt(
        async (expr) => {
          if (expr.includes('promptVal')) {
            return { ok: true, testId: 'composer-input', sessionId: 'ses-target', promptLength: 5 };
          }
          return new Function('document', 'window', `return ${expr}`)(fakeDocument, fakeWindow);
        },
        'hello',
        { expectedSessionId: 'ses-target', readyTimeoutMs: 20, pollIntervalMs: 5 },
      ),
    (err) => {
      assert.equal(otherSessionClicked, false);
      assert.equal(err.diagnostics?.sendProbe?.ready, false);
      assert.equal(err.diagnostics?.sendProbe?.found, false);
      assert.equal(err.diagnostics?.sendProbe?.reason, 'composer_missing');
      return true;
    },
  );
});

test('observeTurnStartAndRun handles fast completion, duplicate runs, and redacted timeout diagnostics', async () => {
  // Fast deterministic completion observed via CueMesh run + event stream even when DOM missed typing indicator.
  const fastResult = await observeTurnStartAndRun({
    origin: 'http://127.0.0.1:12345',
    sessionId: 'ses-1',
    knownRunIds: new Set(['run-0']),
    eventCursorAfter: 4,
    label: 'acp-send-turn1',
    timeoutMs: 100,
    pollIntervalMs: 5,
    submitInfo: { method: 'button', slot: 'send', sessionId: 'ses-1' },
    evalJs: async () => ({
      typing: false,
      running: false,
      activeThreadId: 'ses-1',
      queuedPromptsCount: 0,
      composerValueLength: 0,
      alertText: null,
    }),
    requestFn: async (_origin, route) => {
      if (route === '/api/v1/runs') {
        return {
          ok: true,
          body: { runs: [{ id: 'run-0', session_id: 'ses-1' }, { id: 'run-1', session_id: 'ses-1' }] },
        };
      }
      if (route === '/api/v1/runs/run-1') {
        return { ok: true, body: { id: 'run-1', status: 'completed' } };
      }
      return {
        ok: true,
        body: {
          next_after: 6,
          events: [{ seq: 5, type: 'agent_message_chunk', session_id: 'ses-1', run_id: 'run-1' }],
        },
      };
    },
  });
  assert.equal(fastResult.runId, 'run-1');
  assert.equal(fastResult.newRunCount, 1);
  assert.equal(fastResult.runStatus, 'completed');
  assert.equal(fastResult.streamingObserved, true);
  assert.deepEqual(fastResult.firstStreamEvent, { type: 'agent_message_chunk', seq: 5 });

  // Multiple new runs on the same session fail immediately with sanitized lastDomState.
  const dupPathMarker = 'C:\\Users\\synthetic\\duplicate-leak.log';
  const dupTokenMarker = 'mat_syntheticdup12345';
  await assert.rejects(
    () =>
      observeTurnStartAndRun({
        origin: 'http://127.0.0.1:12345',
        sessionId: 'ses-1',
        knownRunIds: new Set(),
        label: 'acp-send-dup',
        timeoutMs: 50,
        pollIntervalMs: 5,
        evalJs: async () => ({
          typing: false,
          running: false,
          activeThreadId: 'ses-1',
          queuedPromptsCount: 0,
          composerValueLength: 7,
          alertText: `Dup error ${dupTokenMarker} at ${dupPathMarker}`,
          unexpectedExtra: dupPathMarker,
        }),
        requestFn: async (_origin, route) =>
          route === '/api/v1/runs'
            ? {
                ok: true,
                body: {
                  runs: [
                    { id: 'run-a', session_id: 'ses-1' },
                    { id: 'run-b', session_id: 'ses-1' },
                  ],
                },
              }
            : { ok: true, body: { events: [], next_after: -1 } },
      }),
    (err) => {
      assert.match(err.message, /Expected exactly 1 new run/);
      assert.equal(err.diagnostics?.newRunCount, 2);
      assert.equal(err.diagnostics?.rejectionNotice, 'Dup error [redacted-token] at [path]');
      assert.equal(err.diagnostics?.lastDomState?.alertText, 'Dup error [redacted-token] at [path]');
      assert.equal('unexpectedExtra' in (err.diagnostics?.lastDomState ?? {}), false);
      const serialized = JSON.stringify({ message: err.message, diagnostics: err.diagnostics });
      assert.equal(serialized.includes(dupPathMarker), false);
      assert.equal(serialized.includes(dupTokenMarker), false);
      return true;
    },
  );

  // Zero new runs times out with redacted DOM rejection diagnostics and sanitized lastDomState.
  const timeoutPathMarker = 'C:\\Users\\bob\\foo.log';
  const timeoutTokenMarker = 'mat_secretvalue123';
  await assert.rejects(
    () =>
      observeTurnStartAndRun({
        origin: 'http://127.0.0.1:12345',
        sessionId: 'ses-1',
        knownRunIds: new Set(),
        label: 'acp-send-timeout',
        timeoutMs: 30,
        pollIntervalMs: 10,
        evalJs: async () => ({
          typing: false,
          running: false,
          activeThreadId: 'ses-1',
          queuedPromptsCount: 0,
          composerValueLength: 42,
          alertText: `Rejected token ${timeoutTokenMarker} at ${timeoutPathMarker}`,
          unexpectedExtra: timeoutPathMarker,
        }),
        requestFn: async () => ({ ok: true, body: { runs: [], events: [], next_after: -1 } }),
      }),
    (err) => {
      assert.match(err.message, /Timed out after 30ms/);
      assert.equal(err.diagnostics?.newRunCount, 0);
      assert.equal(err.diagnostics?.rejectionNotice, 'Rejected token [redacted-token] at [path]');
      assert.equal(err.diagnostics?.lastDomState?.alertText, 'Rejected token [redacted-token] at [path]');
      assert.equal('unexpectedExtra' in (err.diagnostics?.lastDomState ?? {}), false);
      const subReport = { passed: false, scenarios: [] };
      finalizeScenarioReportOnError(subReport, err, { requireExecuted: true });
      const parentReport = buildRealWindowSummary({
        desktopBin: 'dcc-mcp-desktop.exe',
        cuemeshOrigin: 'http://127.0.0.1:12345',
        cdpEndpoint: 'http://127.0.0.1:9333',
        bootChecksPassed: true,
        scenariosReport: subReport,
        runError: err,
      });
      const serialized = JSON.stringify({
        message: err.message,
        diagnostics: err.diagnostics,
        subReport,
        parentReport,
      });
      assert.equal(serialized.includes(timeoutPathMarker), false);
      assert.equal(serialized.includes(timeoutTokenMarker), false);
      return true;
    },
  );
});

test('observeTurnStartAndRun rejects unbound streaming evidence from wrong run, session, cursor, or thread DOM', async () => {
  const cases = [
    {
      name: 'terminal-only',
      events: [],
      dom: { typing: false, running: false, activeThreadId: 'ses-1', alertText: null },
    },
    {
      name: 'wrong-run-known',
      events: [{ seq: 5, type: 'prompt.delta', session_id: 'ses-1', run_id: 'run-0' }],
      dom: { typing: false, running: false, activeThreadId: 'ses-1', alertText: null },
    },
    {
      name: 'wrong-run-other',
      events: [{ seq: 5, type: 'prompt.delta', session_id: 'ses-1', run_id: 'run-other' }],
      dom: { typing: false, running: false, activeThreadId: 'ses-1', alertText: null },
    },
    {
      name: 'wrong-session',
      events: [{ seq: 5, type: 'prompt.delta', session_id: 'ses-other', run_id: 'run-1' }],
      dom: { typing: false, running: false, activeThreadId: 'ses-1', alertText: null },
    },
    {
      name: 'prior-cursor',
      events: [{ seq: 4, type: 'prompt.delta', session_id: 'ses-1', run_id: 'run-1' }],
      dom: { typing: false, running: false, activeThreadId: 'ses-1', alertText: null },
    },
    {
      name: 'other-thread-dom',
      events: [],
      dom: { typing: true, running: true, activeThreadId: 'ses-other', alertText: null },
    },
  ];

  for (const tc of cases) {
    const result = await observeTurnStartAndRun({
      origin: 'http://127.0.0.1:12345',
      sessionId: 'ses-1',
      knownRunIds: new Set(['run-0']),
      eventCursorAfter: 4,
      label: `negative-${tc.name}`,
      timeoutMs: 100,
      pollIntervalMs: 5,
      evalJs: async () => tc.dom,
      requestFn: async (_origin, route) => {
        if (route === '/api/v1/runs') {
          return {
            ok: true,
            body: {
              runs: [
                { id: 'run-0', session_id: 'ses-1' },
                { id: 'run-1', session_id: 'ses-1' },
              ],
            },
          };
        }
        if (route === '/api/v1/runs/run-1') {
          return { ok: true, body: { id: 'run-1', status: 'completed' } };
        }
        return { ok: true, body: { next_after: 5, events: tc.events } };
      },
    });
    assert.equal(result.streamingObserved, false, `Case ${tc.name} must not report streamingObserved=true`);
    assert.equal(result.firstStreamEvent, null, `Case ${tc.name} must not record firstStreamEvent`);
    assert.equal(result.domTypingObserved, false, `Case ${tc.name} must not record domTypingObserved`);
    assert.equal(result.domRunningObserved, false, `Case ${tc.name} must not record domRunningObserved`);
  }
});

test('observeTurnStartAndRun does not treat optimistic same-thread DOM running/typing without stream events as streaming', async () => {
  const result = await observeTurnStartAndRun({
    origin: 'http://127.0.0.1:12345',
    sessionId: 'ses-1',
    knownRunIds: new Set(['run-0']),
    eventCursorAfter: 4,
    label: 'optimistic-dom-only',
    timeoutMs: 100,
    pollIntervalMs: 5,
    evalJs: async () => ({
      typing: true,
      running: true,
      activeThreadId: 'ses-1',
      queuedPromptsCount: 0,
      composerValueLength: 0,
      alertText: null,
    }),
    requestFn: async (_origin, route) => {
      if (route === '/api/v1/runs') {
        return {
          ok: true,
          body: {
            runs: [
              { id: 'run-0', session_id: 'ses-1' },
              { id: 'run-1', session_id: 'ses-1' },
            ],
          },
        };
      }
      if (route === '/api/v1/runs/run-1') {
        return { ok: true, body: { id: 'run-1', status: 'completed' } };
      }
      return { ok: true, body: { next_after: 4, events: [] } };
    },
  });
  assert.equal(result.runStatus, 'completed');
  assert.equal(result.domRunningObserved, true);
  assert.equal(result.domTypingObserved, true);
  assert.equal(result.firstStreamEvent, null);
  assert.equal(result.streamingObserved, false);

  const check = evaluateScenarioStreamingEvidence(
    [
      {
        name: REQUIRED_E2E_SCENARIO_NAMES[0],
        required: true,
        status: 'pass',
        detail: {
          transport: 'isolated-local-acp-real-window',
          streamingObserved: [result.streamingObserved, true],
        },
      },
    ],
    { requireRealWindowTransport: true },
  );
  assert.equal(check.ok, false);
});

test('observeTurnStartAndRun performs one catch-up event read when run completes before first event poll', async () => {
  for (const catchUpHasEvent of [true, false]) {
    let eventsCalls = 0;
    const result = await observeTurnStartAndRun({
      origin: 'http://127.0.0.1:12345',
      sessionId: 'ses-1',
      knownRunIds: new Set(['run-0']),
      eventCursorAfter: 4,
      label: `catchup-${catchUpHasEvent}`,
      timeoutMs: 100,
      pollIntervalMs: 5,
      evalJs: async () => ({
        typing: false,
        running: false,
        activeThreadId: 'ses-1',
        queuedPromptsCount: 0,
        composerValueLength: 0,
        alertText: null,
      }),
      requestFn: async (_origin, route) => {
        if (route === '/api/v1/runs') {
          return {
            ok: true,
            body: {
              runs: [
                { id: 'run-0', session_id: 'ses-1' },
                { id: 'run-1', session_id: 'ses-1' },
              ],
            },
          };
        }
        if (route === '/api/v1/runs/run-1') {
          return { ok: true, body: { id: 'run-1', status: 'completed' } };
        }
        eventsCalls += 1;
        if (eventsCalls === 1) {
          return { ok: true, body: { next_after: 4, events: [] } };
        }
        return {
          ok: true,
          body: {
            next_after: catchUpHasEvent ? 5 : 4,
            events: catchUpHasEvent
              ? [{ seq: 5, type: 'agent_message_chunk', session_id: 'ses-1', run_id: 'run-1' }]
              : [],
          },
        };
      },
    });
    assert.equal(eventsCalls, 2);
    assert.equal(result.runStatus, 'completed');
    assert.equal(result.streamingObserved, catchUpHasEvent);
    assert.deepEqual(
      result.firstStreamEvent,
      catchUpHasEvent ? { type: 'agent_message_chunk', seq: 5 } : null,
    );
  }
});

test('executeScenario attaches error diagnostics and failure screenshot path', async () => {
  const logger = createSilentLogger();
  const recorded = [];
  await assert.rejects(
    () =>
      executeScenario({
        name: '1. Send message',
        fn: async () => {
          const err = new Error('run admission timeout');
          err.diagnostics = { newRunCount: 0, submit: { method: 'button' } };
          throw err;
        },
        runtimeTripwire: createMockTripwire(),
        onCaptureFailure: async () => 'failure-1-send-message.png',
        logger,
        onResult: (entry) => recorded.push(entry),
      }),
    /run admission timeout/,
  );
  assert.equal(recorded.length, 1);
  assert.deepEqual(recorded[0].diagnostics, { newRunCount: 0, submit: { method: 'button' } });
  assert.equal(recorded[0].failureScreenshot, 'failure-1-send-message.png');
});

test('waitForComposerModelReady waits until session model is confirmed and fails closed on unready states', async () => {
  // Positive path: syncing -> pending/unverified -> confirmed expected model label.
  const states = [
    {
      ready: false,
      reason: 'model_syncing',
      expectedSessionId: 'ses-1',
      activeThreadId: 'ses-1',
      composerFound: true,
      buttonFound: true,
      ariaBusy: true,
      syncingIcon: true,
      pendingDot: false,
      modelStatus: null,
      modelLabel: 'Default model',
      expectedModelLabel: ISOLATED_ACP_FIXTURE_MODEL_LABEL,
      modelTriggerLabel: 'Model syncing',
    },
    {
      ready: false,
      reason: 'model_pending_or_unverified',
      expectedSessionId: 'ses-1',
      activeThreadId: 'ses-1',
      composerFound: true,
      buttonFound: true,
      ariaBusy: false,
      syncingIcon: false,
      pendingDot: true,
      modelStatus: 'unverified',
      modelLabel: 'Needs verification',
      expectedModelLabel: ISOLATED_ACP_FIXTURE_MODEL_LABEL,
      modelTriggerLabel: 'Model unverified',
    },
    {
      ready: true,
      reason: null,
      expectedSessionId: 'ses-1',
      activeThreadId: 'ses-1',
      composerFound: true,
      buttonFound: true,
      ariaBusy: false,
      syncingIcon: false,
      pendingDot: false,
      modelStatus: null,
      modelLabel: ISOLATED_ACP_FIXTURE_MODEL_LABEL,
      expectedModelLabel: ISOLATED_ACP_FIXTURE_MODEL_LABEL,
      modelTriggerLabel: `Open model picker: ${ISOLATED_ACP_FIXTURE_MODEL_LABEL}`,
    },
  ];
  let idx = 0;
  const readyResult = await waitForComposerModelReady({
    evalJs: async () => states[Math.min(idx++, states.length - 1)],
    expectedSessionId: 'ses-1',
    timeoutMs: 200,
    pollIntervalMs: 5,
  });
  assert.equal(readyResult.ready, true);
  assert.equal(readyResult.modelLabel, ISOLATED_ACP_FIXTURE_MODEL_LABEL);
  assert.equal(readyResult.attempts, 3);

  // Negative/boundary cases fail closed with enum/boolean/count diagnostics only (no raw strings).
  const syntheticPathMarker = 'C:\\Users\\bob\\model.json';
  const syntheticTokenMarker = 'mat_secret123';
  const syntheticModelMarker = `Model ${syntheticTokenMarker} at ${syntheticPathMarker}`;
  for (const [reason, extra] of [
    ['session_mismatch', { activeThreadId: 'ses-other', composerFound: false, buttonFound: false }],
    ['model_pending_or_unverified', { modelStatus: 'admitted', pendingDot: false }],
    ['model_label_mismatch', { modelLabel: syntheticModelMarker }],
    ['model_trigger_missing', { buttonFound: false }],
    ['unexpected_reason_raw', { modelLabel: syntheticModelMarker }],
  ]) {
    const expectedReason = reason === 'unexpected_reason_raw' ? 'unknown' : reason;
    await assert.rejects(
      () =>
        waitForComposerModelReady({
          evalJs: async () => ({
            ready: false,
            reason,
            expectedSessionId: 'ses-1',
            activeThreadId: 'ses-1',
            composerFound: true,
            buttonFound: true,
            ariaBusy: false,
            syncingIcon: false,
            pendingDot: false,
            modelStatus: null,
            modelLabel: syntheticModelMarker,
            expectedModelLabel: ISOLATED_ACP_FIXTURE_MODEL_LABEL,
            modelTriggerLabel: `Token ${syntheticTokenMarker} at ${syntheticPathMarker}`,
            unexpectedExtra: syntheticPathMarker,
            ...extra,
          }),
          expectedSessionId: 'ses-1',
          timeoutMs: 30,
          pollIntervalMs: 10,
        }),
      (err) => {
        assert.match(err.message, new RegExp(expectedReason));
        assert.equal(err.diagnostics?.reason, expectedReason);
        assert.equal(err.diagnostics?.modelLabelPresent, true);
        assert.equal(err.diagnostics?.modelTriggerLabelPresent, true);
        assert.equal('modelLabel' in (err.diagnostics ?? {}), false);
        assert.equal('modelTriggerLabel' in (err.diagnostics ?? {}), false);
        assert.equal('expectedModelLabel' in (err.diagnostics ?? {}), false);
        assert.equal('activeThreadId' in (err.diagnostics ?? {}), false);
        assert.equal('expectedSessionId' in (err.diagnostics ?? {}), false);
        assert.equal('modelStatus' in (err.diagnostics ?? {}), false);
        assert.equal('unexpectedExtra' in (err.diagnostics ?? {}), false);
        const subReport = { mode: 'real-window-cdp', passed: false, scenarios: [] };
        finalizeScenarioReportOnError(subReport, err, { requireExecuted: true });
        const parentReport = buildRealWindowSummary({
          desktopBin: 'dcc-mcp-desktop.exe',
          cuemeshOrigin: 'http://127.0.0.1:12345',
          cdpEndpoint: 'http://127.0.0.1:9333',
          bootChecksPassed: true,
          scenariosReport: subReport,
          runError: err,
        });
        const serialized = JSON.stringify({
          message: err.message,
          diagnostics: err.diagnostics,
          subReport,
          parentReport,
        });
        assert.equal(serialized.includes(syntheticPathMarker), false);
        assert.equal(serialized.includes(syntheticTokenMarker), false);
        assert.equal(serialized.includes(syntheticModelMarker), false);
        return true;
      },
    );
  }
});

test('submitPromptWithRunReviewSupport handles direct admission, expected run review recovery, and fail-closed errors', async () => {
  const createMockEval = (getBanner, onBannerClick) => {
    const mockDocument = {
      querySelector(selector) {
        if (selector !== '[data-testid="run-review"]') return null;
        const banner = getBanner();
        if (!banner) return null;
        return {
          isConnected: banner.isConnected ?? true,
          textContent: banner.text ?? '',
          getAttribute: (name) => (name === 'aria-busy' ? String(Boolean(banner.busy)) : null),
          querySelector: (childSelector) => {
            if (childSelector !== 'button' || banner.buttonPresent === false) return null;
            return {
              textContent: banner.buttonText ?? '',
              disabled: Boolean(banner.buttonDisabled),
              click: () => onBannerClick?.(banner),
            };
          },
        };
      },
    };
    return async (expr) => new Function('document', `return (${expr});`)(mockDocument);
  };

  // 1. Direct admission without run-review banner.
  const directSubmits = [];
  const direct = await submitPromptWithRunReviewSupport({
    origin: 'http://127.0.0.1:1234',
    sessionId: 'ses-1',
    promptText: 'TRIGGER_APPROVAL check',
    knownRunIds: new Set(['run-old']),
    evalJs: createMockEval(() => null),
    label: 'direct',
    timeoutMs: 100,
    pollIntervalMs: 5,
    listRuns: async () => ['run-old', 'run-new'],
    submitPrompt: async (_evalFn, text, opts) => {
      directSubmits.push({ text, opts });
    },
  });
  assert.deepEqual(direct, { runId: 'run-new', reconciledRunReview: false });
  assert.equal(directSubmits.length, 1);
  assert.equal(directSubmits[0].opts.expectedSessionId, 'ses-1');

  // 2. Banner appears for expected cancelled run suffix, confirms once, clears, rechecks runs, resubmits once.
  let stage = 'review';
  const recoverySubmits = [];
  const recoveryListReads = [];
  let clicks = 0;
  const recovered = await submitPromptWithRunReviewSupport({
    origin: 'http://127.0.0.1:1234',
    sessionId: 'ses-1',
    promptText: 'TRIGGER_APPROVAL approve',
    knownRunIds: new Set(['run_3b2444f9066b40a3b4fbb0bea0c92eac']),
    expectedCancelledRunId: 'run_3b2444f9066b40a3b4fbb0bea0c92eac',
    label: 'recover',
    timeoutMs: 200,
    pollIntervalMs: 5,
    reviewGraceMs: 20,
    listRuns: async () => {
      recoveryListReads.push(stage);
      return stage === 'admitted'
        ? ['run_3b2444f9066b40a3b4fbb0bea0c92eac', 'run-approved']
        : ['run_3b2444f9066b40a3b4fbb0bea0c92eac'];
    },
    submitPrompt: async (_evalFn, text, opts) => {
      recoverySubmits.push({ text, opts });
      if (recoverySubmits.length === 2) stage = 'admitted';
    },
    evalJs: createMockEval(
      () =>
        stage === 'review'
          ? {
              text: 'Run a0c92eac was interrupted. Check for changes before sending a new message.',
              buttonText: 'I checked, allow sending',
            }
          : null,
      () => {
        clicks += 1;
        stage = 'cleared';
      },
    ),
  });
  assert.deepEqual(recovered, { runId: 'run-approved', reconciledRunReview: true });
  assert.equal(clicks, 1);
  assert.equal(recoverySubmits.length, 2);
  assert.ok(recoveryListReads.includes('cleared'));

  // 2b. Translated catalog confirmation labels (zh-CN and ja-JP) are accepted.
  for (const labelText of ['已核对，允许继续', '確認して続行を許可']) {
    let localeStage = 'review';
    let localeClicks = 0;
    const localeSubmits = [];
    const localeRecovered = await submitPromptWithRunReviewSupport({
      origin: 'http://127.0.0.1:1234',
      sessionId: 'ses-1',
      promptText: 'TRIGGER_APPROVAL approve',
      knownRunIds: new Set(['run_3b2444f9066b40a3b4fbb0bea0c92eac']),
      expectedCancelledRunId: 'run_3b2444f9066b40a3b4fbb0bea0c92eac',
      label: `recover-${labelText}`,
      timeoutMs: 200,
      pollIntervalMs: 5,
      reviewGraceMs: 20,
      listRuns: async () =>
        localeStage === 'admitted'
          ? ['run_3b2444f9066b40a3b4fbb0bea0c92eac', 'run-approved-locale']
          : ['run_3b2444f9066b40a3b4fbb0bea0c92eac'],
      submitPrompt: async (_evalFn, text, opts) => {
        localeSubmits.push({ text, opts });
        if (localeSubmits.length === 2) localeStage = 'admitted';
      },
      evalJs: createMockEval(
        () =>
          localeStage === 'review'
            ? {
                text: 'run a0c92eac interrupted',
                buttonText: labelText,
              }
            : null,
        () => {
          localeClicks += 1;
          localeStage = 'cleared';
        },
      ),
    });
    assert.deepEqual(localeRecovered, { runId: 'run-approved-locale', reconciledRunReview: true });
    assert.equal(localeClicks, 1);
    assert.equal(localeSubmits.length, 2);
  }

  // 3. Fail-closed on unexpected run suffix without leaking raw banner text.
  const secretMarker = 'SYNTHETIC_NOTICE_MARKER_DEAD_BEEF';
  let mismatchClicks = 0;
  await assert.rejects(
    () =>
      submitPromptWithRunReviewSupport({
        origin: 'http://127.0.0.1:1234',
        sessionId: 'ses-1',
        promptText: 'TRIGGER_APPROVAL mismatch',
        knownRunIds: new Set(),
        expectedCancelledRunId: 'run_expected_a0c92eac',
        label: 'mismatch',
        timeoutMs: 200,
        pollIntervalMs: 5,
        reviewGraceMs: 10,
        listRuns: async () => [],
        submitPrompt: async () => {},
        evalJs: createMockEval(
          () => ({
            text: `Run ${secretMarker} was interrupted.`,
            buttonText: 'I checked, allow sending',
          }),
          () => {
            mismatchClicks += 1;
          },
        ),
      }),
    (err) => {
      assert.match(err.message, /did not match expected cancelled run/);
      assert.match(err.message, /"hasExpectedSuffix":false/);
      assert.ok(!err.message.includes(secretMarker));
      assert.ok(!err.message.includes('I checked, allow sending'));
      return true;
    },
  );
  assert.equal(mismatchClicks, 0);

  // 4. Fail-closed when no expectedCancelledRunId is supplied (e.g. deny branch).
  let noExpectedClicks = 0;
  await assert.rejects(
    () =>
      submitPromptWithRunReviewSupport({
        origin: 'http://127.0.0.1:1234',
        sessionId: 'ses-1',
        promptText: 'TRIGGER_APPROVAL deny',
        knownRunIds: new Set(),
        expectedCancelledRunId: null,
        label: 'deny-no-expected',
        timeoutMs: 200,
        pollIntervalMs: 5,
        reviewGraceMs: 10,
        listRuns: async () => [],
        submitPrompt: async () => {},
        evalJs: createMockEval(
          () => ({
            text: `Run ${secretMarker} was interrupted.`,
            buttonText: 'I checked, allow sending',
          }),
          () => {
            noExpectedClicks += 1;
          },
        ),
      }),
    (err) => {
      assert.match(err.message, /did not match expected cancelled run/);
      assert.match(err.message, /"hasExpectedCancelledRun":false/);
      assert.ok(!err.message.includes(secretMarker));
      return true;
    },
  );
  assert.equal(noExpectedClicks, 0);

  // 5. TOCTOU: banner replaced between probe and click must not click the unrelated notice.
  let probeCalls = 0;
  let otherClicks = 0;
  const toctouEval = createMockEval(
    () =>
      probeCalls === 1
        ? {
            text: 'Run a0c92eac was interrupted.',
            buttonText: 'I checked, allow sending',
          }
        : {
            text: `Run ${secretMarker} was interrupted.`,
            buttonText: 'I checked, allow sending',
          },
    (banner) => {
      if (banner.text.includes(secretMarker)) otherClicks += 1;
    },
  );
  await assert.rejects(
    () =>
      submitPromptWithRunReviewSupport({
        origin: 'http://127.0.0.1:1234',
        sessionId: 'ses-1',
        promptText: 'TRIGGER_APPROVAL replaced',
        knownRunIds: new Set(['run_expected_a0c92eac']),
        expectedCancelledRunId: 'run_expected_a0c92eac',
        label: 'replaced',
        timeoutMs: 200,
        pollIntervalMs: 5,
        reviewGraceMs: 10,
        listRuns: async () => ['run_expected_a0c92eac'],
        submitPrompt: async () => {},
        evalJs: async (expr) => {
          probeCalls += 1;
          return toctouEval(expr);
        },
      }),
    /suffix_mismatch/,
  );
  assert.equal(otherClicks, 0);

  // 6. Late admission after banner clears avoids duplicate resubmission.
  let lateStage = 'review';
  const lateSubmits = [];
  let lateClicks = 0;
  const late = await submitPromptWithRunReviewSupport({
    origin: 'http://127.0.0.1:1234',
    sessionId: 'ses-1',
    promptText: 'TRIGGER_APPROVAL late',
    knownRunIds: new Set(['run_expected_a0c92eac']),
    expectedCancelledRunId: 'run_expected_a0c92eac',
    label: 'late',
    timeoutMs: 200,
    pollIntervalMs: 5,
    reviewGraceMs: 10,
    listRuns: async () =>
      lateStage === 'cleared' ? ['run_expected_a0c92eac', 'run-late'] : ['run_expected_a0c92eac'],
    submitPrompt: async (_evalFn, text, opts) => {
      lateSubmits.push({ text, opts });
    },
    evalJs: createMockEval(
      () =>
        lateStage === 'review'
          ? {
              text: 'Run a0c92eac was interrupted.',
              buttonText: 'I checked, allow sending',
            }
          : null,
      () => {
        lateClicks += 1;
        lateStage = 'cleared';
      },
    ),
  });
  assert.deepEqual(late, { runId: 'run-late', reconciledRunReview: true });
  assert.equal(lateClicks, 1);
  assert.equal(lateSubmits.length, 1);

  // 7. Reappeared banner after confirmation fails closed without leaking raw text.
  let repeatStage = 'review';
  const repeatSubmits = [];
  await assert.rejects(
    () =>
      submitPromptWithRunReviewSupport({
        origin: 'http://127.0.0.1:1234',
        sessionId: 'ses-1',
        promptText: 'TRIGGER_APPROVAL repeat',
        knownRunIds: new Set(['run_expected_a0c92eac']),
        expectedCancelledRunId: 'run_expected_a0c92eac',
        label: 'repeat',
        timeoutMs: 200,
        pollIntervalMs: 5,
        reviewGraceMs: 10,
        listRuns: async () => ['run_expected_a0c92eac'],
        submitPrompt: async (_evalFn, text) => {
          repeatSubmits.push(text);
          if (repeatSubmits.length === 2) repeatStage = 'reappeared';
        },
        evalJs: createMockEval(
          () => {
            if (repeatStage === 'review') {
              return {
                text: 'Run a0c92eac was interrupted.',
                buttonText: 'I checked, allow sending',
              };
            }
            if (repeatStage === 'reappeared') {
              return {
                text: `Run ${secretMarker} reappeared.`,
                buttonText: 'I checked, allow sending',
              };
            }
            return null;
          },
          () => {
            repeatStage = 'cleared';
          },
        ),
      }),
    (err) => {
      assert.match(err.message, /reappeared after confirmation/);
      assert.ok(!err.message.includes(secretMarker));
      return true;
    },
  );

  // 8. Non-confirmable banner fails closed without leaking raw button or banner text.
  await assert.rejects(
    () =>
      submitPromptWithRunReviewSupport({
        origin: 'http://127.0.0.1:1234',
        sessionId: 'ses-1',
        promptText: 'TRIGGER_APPROVAL unavailable',
        knownRunIds: new Set(),
        expectedCancelledRunId: 'run_expected_a0c92eac',
        label: 'unavailable',
        timeoutMs: 200,
        pollIntervalMs: 5,
        reviewGraceMs: 15,
        listRuns: async () => [],
        submitPrompt: async () => {},
        evalJs: createMockEval(() => ({
          text: `Could not verify ${secretMarker}.`,
          buttonText: 'Check again',
        })),
      }),
    (err) => {
      assert.match(err.message, /Non-confirmable run-review banner/);
      assert.ok(!err.message.includes(secretMarker));
      assert.ok(!err.message.includes('Check again'));
      return true;
    },
  );
});
