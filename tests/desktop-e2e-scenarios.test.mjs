import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  classifyScenarioOutcome,
  executeScenario,
  finalizeScenarioReportOnError,
  summarizeScenarioReport,
} from '../scripts/tests/desktop-e2e-scenarios.mjs';
import {
  buildRealWindowSummary,
  writeIsolatedAcpFixtureManifest,
} from '../scripts/tests/desktop-real-window-e2e.mjs';
import {
  createAcpFixtureHandler,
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

  const qualified = buildRealWindowSummary({
    desktopBin: 'dcc-mcp-desktop.exe',
    cuemeshOrigin: 'http://127.0.0.1:12345',
    runtimeStatus: { version: '0.1.7' },
    cdpEndpoint: 'http://127.0.0.1:9333',
    bootChecksPassed: true,
    scenariosReport: {
      passed: true,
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
  assert.equal(qualified.bootChecksPassed, true);
  assert.equal(qualified.releaseQualified, true);
  assert.equal(qualified.qualificationStatus, 'qualified');
  assert.equal(qualified.error, null);
  assert.deepEqual(qualified.skippedScenarios, []);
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
  const sessionId = frames.at(-1).result.sessionId;
  assert.ok(sessionId);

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
