import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildControlKey,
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
