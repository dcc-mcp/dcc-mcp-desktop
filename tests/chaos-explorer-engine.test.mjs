import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildControlKey,
  buildReproducerCommand,
  computeCoverageSchedule,
  createPrng,
  evaluateChaosCoverage,
  isDangerousControl,
  isFatalConsoleError,
  selectNextChaosTarget,
} from '../scripts/lib/chaos-explorer.mjs';

test('createPrng produces identical deterministic sequences for the same seed', () => {
  const a = createPrng(20261217);
  const b = createPrng(20261217);
  const seqA = Array.from({ length: 12 }, () => a());
  const seqB = Array.from({ length: 12 }, () => b());
  assert.deepEqual(seqA, seqB);
  assert.ok(seqA.every((n) => n >= 0 && n < 1));
});

test('isDangerousControl filters out external links, quit/delete controls, and error-boundary issue actions', () => {
  assert.equal(isDangerousControl({ href: 'https://github.com/dcc-mcp', label: 'Docs' }), true);
  assert.equal(isDangerousControl({ testId: 'desktop-exit-quit', label: 'Quit' }), true);
  assert.equal(isDangerousControl({ label: 'Delete Workspace' }), true);
  assert.equal(isDangerousControl({ label: '彻底删除会话' }), true);
  assert.equal(isDangerousControl({ testId: 'sidebar-footer-settings-btn', label: '设置' }), false);
});

test('selectNextChaosTarget strongly prefers unvisited controls and active modal controls', () => {
  const candidates = [
    { kind: 'click', testId: 'btn-visited', label: 'Old', inModal: false },
    { kind: 'tab', testId: 'tab-fresh', label: 'Fresh', inModal: false },
  ];
  const visits = new Map([[buildControlKey(candidates[0], 's'), 25]]);
  const rng = createPrng(42);
  let pickedFresh = 0;
  for (let i = 0; i < 40; i += 1) {
    const choice = selectNextChaosTarget(candidates, visits, rng, 's');
    if (choice?.item.testId === 'tab-fresh') pickedFresh += 1;
  }
  assert.ok(pickedFresh >= 34, `expected novelty weighting to pick fresh tab >=34/40, got ${pickedFresh}`);

  const modalCandidates = [
    { kind: 'click', testId: 'bg-btn', label: 'Background', inModal: false },
    { kind: 'click', testId: 'modal-btn', label: 'Modal Action', inModal: true },
  ];
  const rng2 = createPrng(99);
  let pickedModal = 0;
  for (let i = 0; i < 30; i += 1) {
    const choice = selectNextChaosTarget(modalCandidates, new Map(), rng2, 'm');
    if (choice?.item.testId === 'modal-btn') pickedModal += 1;
  }
  assert.ok(pickedModal >= 20, `expected modal focus preference >=20/30, got ${pickedModal}`);
});

test('isFatalConsoleError catches React hooks/ErrorBoundary crashes while ignoring benign offline fetch logs', () => {
  assert.equal(isFatalConsoleError('Minified React error #300; visit https://react.dev/errors/300'), true);
  assert.equal(isFatalConsoleError('[RootErrorBoundary] Unhandled render exception'), true);
  assert.equal(isFatalConsoleError('TypeError: Cannot read properties of undefined (reading "mode")'), true);
  assert.equal(isFatalConsoleError('Failed to load resource: net::ERR_CONNECTION_REFUSED'), false);
});

test('chaos coverage evidence rejects a shallow run and accepts the measured exploration baseline', () => {
  const shallow = evaluateChaosCoverage({
    railViews: ['home'], workspaceModes: ['muse'], viewports: ['desktop-1440'],
    uniqueControlsClicked: 2, uniqueInputsFuzzed: 0, rangesDragged: 0,
    shortcutsDispatched: 0, modalsEncountered: 0,
  }, { steps: 30, resize: true, checkedStates: 31 });
  assert.equal(shallow.adequate, false);
  assert.ok(shallow.gaps.some((gap) => gap.startsWith('uniqueControlsClicked')));
  assert.ok(shallow.gaps.includes('uniqueInputsFuzzed 0/1'));
  assert.ok(shallow.gaps.includes('viewports 1/2'));

  const baseline = evaluateChaosCoverage({
    railViews: ['home', 'plugins', 'settings'], workspaceModes: ['muse'],
    viewports: ['desktop-1440', 'laptop-1280', 'compact-1080'],
    uniqueControlsClicked: 20, uniqueInputsFuzzed: 1, rangesDragged: 0,
    shortcutsDispatched: 8, modalsEncountered: 6,
  }, { steps: 30, resize: true, checkedStates: 31 });
  assert.equal(baseline.adequate, true);
  assert.deepEqual(baseline.gaps, []);
  assert.ok(baseline.advisories.includes('no range control was dragged'));
  assert.ok(baseline.advisories.includes('only one workspace mode was visited'));
});

function parseReproducerFlags(cmd) {
  const tokens = cmd.match(/"[^"]*"|\S+/g) || [];
  const parsed = { steps: 0, seed: 0, ci: false, coverageGuided: false, resize: false, failFast: false, faultRate: 0 };
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === '--steps') parsed.steps = Number(tokens[++i]);
    else if (t === '--seed') parsed.seed = Number(tokens[++i]);
    else if (t === '--fault-rate') parsed.faultRate = Number(tokens[++i]);
    else if (t === '--ci') parsed.ci = true;
    else if (t === '--coverage-guided') parsed.coverageGuided = true;
    else if (t === '--resize') parsed.resize = true;
    else if (t === '--no-resize') parsed.resize = false;
    else if (t === '--fail-fast') parsed.failFast = true;
  }
  return parsed;
}

function runSchedulePrefix({ steps, seed, coverageGuided, prefixLength, inputsFuzzedAt = () => 0, shortcutsAt = () => 0 }) {
  const rng = createPrng(seed);
  const actions = [];
  for (let step = 1; step <= prefixLength; step += 1) {
    const roll = rng();
    const sched = computeCoverageSchedule({
      steps,
      step,
      coverageGuided,
      inputsFuzzed: inputsFuzzedAt(step),
      shortcutsDispatched: shortcutsAt(step),
    });
    let action = 'control';
    if (sched.needsInput && step >= 6 && !sched.forceShortcut) action = 'guided-input';
    else if (sched.forceShortcut || roll < 0.24) action = sched.forceShortcut ? 'forced-shortcut' : 'shortcut';
    actions.push({ step, action, ...sched });
  }
  return actions;
}

test('buildReproducerCommand preserves original step budget and replays identical prefix for failing step < 20', () => {
  const opts = {
    serveDist: true,
    url: 'http://127.0.0.1:4173',
    seed: 20261229,
    steps: 30,
    ci: true,
    coverageGuided: true,
    resize: true,
    faultRate: 0.08,
  };
  const failingStep = 12;
  const cmd = buildReproducerCommand(opts);
  const replayOpts = parseReproducerFlags(cmd);

  assert.equal(replayOpts.steps, 30, `expected reproducer to keep --steps 30, got: ${cmd}`);
  assert.equal(replayOpts.seed, opts.seed);
  assert.equal(replayOpts.ci, true);
  assert.equal(replayOpts.coverageGuided, true);
  assert.equal(replayOpts.resize, true);
  assert.equal(replayOpts.faultRate, 0.08);
  assert.equal(replayOpts.failFast, true);

  const original = runSchedulePrefix({
    steps: opts.steps,
    seed: opts.seed,
    coverageGuided: opts.coverageGuided,
    prefixLength: failingStep,
  });
  const truncated = runSchedulePrefix({
    steps: failingStep,
    seed: opts.seed,
    coverageGuided: opts.coverageGuided,
    prefixLength: failingStep,
  });
  const replayed = runSchedulePrefix({
    steps: replayOpts.steps,
    seed: replayOpts.seed,
    coverageGuided: replayOpts.coverageGuided,
    prefixLength: failingStep,
  });

  // Red check: truncating --steps below 20 disables coverage-guided scheduling and diverges.
  assert.equal(truncated[failingStep - 1].minimumShortcuts, 0);
  assert.equal(truncated[failingStep - 1].needsInput, false);
  assert.notDeepEqual(
    truncated.map((e) => e.action),
    original.map((e) => e.action),
  );

  // Green check: generated reproducer command preserves identical schedule prefix.
  assert.deepEqual(replayed, original);
});

test('buildReproducerCommand prevents early forceShortcut drift from remainingSteps truncation', () => {
  const opts = {
    serveDist: true,
    url: 'http://127.0.0.1:4173',
    seed: 987654321,
    steps: 30,
    ci: true,
    coverageGuided: true,
    resize: true,
    faultRate: 0,
  };
  const failingStep = 22;
  const cmd = buildReproducerCommand(opts);
  const replayOpts = parseReproducerFlags(cmd);

  assert.equal(replayOpts.steps, 30);

  // Simulate a run that still has 0 inputs fuzzed and 0 shortcuts dispatched by step 22.
  const original = runSchedulePrefix({
    steps: opts.steps,
    seed: opts.seed,
    coverageGuided: opts.coverageGuided,
    prefixLength: failingStep,
  });
  const truncated = runSchedulePrefix({
    steps: failingStep,
    seed: opts.seed,
    coverageGuided: opts.coverageGuided,
    prefixLength: failingStep,
  });
  const replayed = runSchedulePrefix({
    steps: replayOpts.steps,
    seed: replayOpts.seed,
    coverageGuided: replayOpts.coverageGuided,
    prefixLength: failingStep,
  });

  // Red check: at step 22, remainingSteps drops from 9 to 1 under truncation, forcing shortcut early.
  assert.equal(original[failingStep - 1].remainingSteps, 9);
  assert.equal(original[failingStep - 1].forceShortcut, false);
  assert.equal(truncated[failingStep - 1].remainingSteps, 1);
  assert.equal(truncated[failingStep - 1].forceShortcut, true);
  assert.notEqual(truncated[failingStep - 1].action, original[failingStep - 1].action);

  // Green check: generated reproducer command matches original schedule prefix exactly.
  assert.deepEqual(replayed, original);
});

test('computeCoverageSchedule preserves minimumShortcuts across larger budgets', () => {
  const fullBudget = computeCoverageSchedule({
    steps: 50,
    step: 30,
    coverageGuided: true,
    inputsFuzzed: 1,
    shortcutsDispatched: 2,
  });
  const truncatedBudget = computeCoverageSchedule({
    steps: 30,
    step: 30,
    coverageGuided: true,
    inputsFuzzed: 1,
    shortcutsDispatched: 2,
  });
  assert.equal(fullBudget.minimumShortcuts, 5);
  assert.equal(fullBudget.forceShortcut, false);
  assert.equal(truncatedBudget.minimumShortcuts, 3);
  assert.equal(truncatedBudget.forceShortcut, true);
});

test('buildReproducerCommand preserves custom distDir when supplied and omits it when undefined', () => {
  const customDist = 'custom build/dist';
  const withDist = buildReproducerCommand({
    serveDist: true,
    distDir: customDist,
    url: 'http://127.0.0.1:4173',
    seed: 42,
    steps: 30,
    ci: false,
    coverageGuided: false,
    resize: true,
    faultRate: 0,
  });
  assert.match(withDist, /--serve-dist\b/);
  assert.ok(withDist.includes(`--dist ${JSON.stringify(customDist)}`), `expected --dist in: ${withDist}`);

  const withoutDist = buildReproducerCommand({
    serveDist: true,
    url: 'http://127.0.0.1:4173',
    seed: 42,
    steps: 30,
    ci: false,
    coverageGuided: false,
    resize: true,
    faultRate: 0,
  });
  assert.match(withoutDist, /--serve-dist\b/);
  assert.doesNotMatch(withoutDist, /--dist\b/);
});

test('guided exploration attempts a dialog on the initial rail and still requires observed coverage', () => {
  const first = { steps: 30, step: 1, coverageGuided: true, modalsEncountered: 0 };
  assert.equal(computeCoverageSchedule(first).forceModal, true);
  assert.equal(computeCoverageSchedule({ ...first, modalsEncountered: 1 }).forceModal, false);
  assert.equal(computeCoverageSchedule({ ...first, coverageGuided: false }).forceModal, false);
  assert.equal(computeCoverageSchedule({ ...first, steps: 7 }).forceModal, false);
  const summary = {
    uniqueControlsClicked: 20, uniqueInputsFuzzed: 2, shortcutsDispatched: 3,
    modalsEncountered: 0, railViews: ['home', 'settings'], viewports: ['compact', 'desktop'],
    workspaceModes: ['muse'], rangesDragged: 0,
  };
  const result = evaluateChaosCoverage(summary, { steps: 30, checkedStates: 31 });
  assert.equal(result.adequate, false);
  assert.deepEqual(result.gaps, ['modalsEncountered 0/1']);
});

test('computeCoverageSchedule reserves a deterministic modal slot before forceShortcut starves it', () => {
  const beforeModal = computeCoverageSchedule({
    steps: 30,
    step: 26,
    coverageGuided: true,
    inputsFuzzed: 1,
    shortcutsDispatched: 0,
    modalsEncountered: 0,
  });
  assert.equal(beforeModal.needsModal, true);
  assert.equal(beforeModal.forceModal, true);
  assert.equal(beforeModal.forceShortcut, false);

  const afterModal = computeCoverageSchedule({
    steps: 30,
    step: 27,
    coverageGuided: true,
    inputsFuzzed: 1,
    shortcutsDispatched: 0,
    modalsEncountered: 1,
  });
  assert.equal(afterModal.needsModal, false);
  assert.equal(afterModal.forceModal, false);

  const atTailWithRoom = computeCoverageSchedule({
    steps: 30,
    step: 27,
    coverageGuided: true,
    inputsFuzzed: 1,
    shortcutsDispatched: 0,
    modalsEncountered: 0,
  });
  assert.equal(atTailWithRoom.needsModal, true);
  assert.equal(atTailWithRoom.forceModal, true);
  assert.equal(atTailWithRoom.forceShortcut, false);

  const atTailShortcutsOnly = computeCoverageSchedule({
    steps: 30,
    step: 28,
    coverageGuided: true,
    inputsFuzzed: 1,
    shortcutsDispatched: 0,
    modalsEncountered: 0,
  });
  assert.equal(atTailShortcutsOnly.needsModal, true);
  assert.equal(atTailShortcutsOnly.forceModal, false);
  assert.equal(atTailShortcutsOnly.forceShortcut, true);

  const withInputPending = computeCoverageSchedule({
    steps: 30,
    step: 25,
    coverageGuided: true,
    inputsFuzzed: 0,
    shortcutsDispatched: 0,
    modalsEncountered: 0,
  });
  assert.equal(withInputPending.needsModal, true);
  assert.equal(withInputPending.forceModal, true);
  assert.equal(withInputPending.forceShortcut, false);

  const withInputAtTail = computeCoverageSchedule({
    steps: 30,
    step: 27,
    coverageGuided: true,
    inputsFuzzed: 0,
    shortcutsDispatched: 0,
    modalsEncountered: 1,
  });
  assert.equal(withInputAtTail.needsInput, true);
  assert.equal(withInputAtTail.forceShortcut, false);

  const unguided = computeCoverageSchedule({
    steps: 30,
    step: 26,
    coverageGuided: false,
    inputsFuzzed: 1,
    shortcutsDispatched: 0,
    modalsEncountered: 0,
  });
  assert.equal(unguided.needsModal, false);
  assert.equal(unguided.forceModal, false);

  const shortRun = computeCoverageSchedule({
    steps: 15,
    step: 12,
    coverageGuided: true,
    inputsFuzzed: 0,
    shortcutsDispatched: 0,
    modalsEncountered: 0,
  });
  assert.equal(shortRun.needsModal, false);
  assert.equal(shortRun.forceModal, false);
});

test('selectNextChaosTarget selects safe aria-haspopup dialog trigger when scheduled', () => {
  const candidates = [
    { kind: 'click', testId: 'bg-btn', label: 'Background', inModal: false, hasPopup: false },
    { kind: 'click', testId: 'dialog-trigger', label: 'More options', inModal: false, hasPopup: true },
    { kind: 'click', testId: 'danger-dialog', label: 'Delete Workspace', inModal: false, hasPopup: true },
  ];
  const choice = selectNextChaosTarget(
    candidates.filter((c) => c.hasPopup),
    new Map(),
    createPrng(7),
    'home:page',
  );
  assert.equal(choice?.item.testId, 'dialog-trigger');
});

test('computeCoverageSchedule reserves control clicks when random actions risk under-coverage', () => {
  const withHeadroom = computeCoverageSchedule({
    steps: 30,
    step: 20,
    coverageGuided: true,
    inputsFuzzed: 1,
    shortcutsDispatched: 5,
    modalsEncountered: 2,
    uniqueControlsClicked: 10,
  });
  assert.equal(withHeadroom.minimumControls, 15);
  assert.equal(withHeadroom.controlDeficit, 5);
  assert.equal(withHeadroom.forceControl, false);

  const tightBudget = computeCoverageSchedule({
    steps: 30,
    step: 26,
    coverageGuided: true,
    inputsFuzzed: 1,
    shortcutsDispatched: 5,
    modalsEncountered: 2,
    uniqueControlsClicked: 10,
  });
  assert.equal(tightBudget.remainingSteps, 5);
  assert.equal(tightBudget.controlDeficit, 5);
  assert.equal(tightBudget.forceControl, true);

  const alreadyMet = computeCoverageSchedule({
    steps: 30,
    step: 26,
    coverageGuided: true,
    inputsFuzzed: 1,
    shortcutsDispatched: 5,
    modalsEncountered: 2,
    uniqueControlsClicked: 15,
  });
  assert.equal(alreadyMet.controlDeficit, 0);
  assert.equal(alreadyMet.forceControl, false);

  const unguided = computeCoverageSchedule({
    steps: 30,
    step: 26,
    coverageGuided: false,
    inputsFuzzed: 1,
    shortcutsDispatched: 5,
    modalsEncountered: 2,
    uniqueControlsClicked: 10,
  });
  assert.equal(unguided.controlDeficit, 0);
  assert.equal(unguided.forceControl, false);
});
