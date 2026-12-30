/**
 * Pure autonomous exploration helpers for Bombadil-compatible local & CI chaos testing.
 * Keeps PRNG, novelty-weighted target selection, safety filtering, and console error
 * classification decoupled from CDP transport so they are directly unit-tested.
 */

export const CHAOS_VIEWPORTS = [
  { id: 'auroraview-dock', width: 380, height: 860 },
  { id: 'compact-1080', width: 1080, height: 720 },
  { id: 'laptop-1280', width: 1280, height: 720 },
  { id: 'desktop-1440', width: 1440, height: 900 },
];

export const FUZZ_TEXT_CORPUS = [
  '/st',
  '/status',
  '/fast',
  '/persistent',
  '@maya',
  'Check lighting & topology across Blender 4.4',
  '验证中文输入与长文本边界：DCC-MCP + CueMesh + StageCut Skills 热更新测试 0123456789',
  '   ',
  '',
];

const DESTRUCTIVE_KEYWORDS = [
  /\bquit\b/i,
  /\bexit\b/i,
  /\buninstall\b/i,
  /\bdelete\b/i,
  /\bremove all\b/i,
  /\breset all\b/i,
  /\bclear all\b/i,
  /\bwipe\b/i,
  /\breport on github\b/i,
  /\bgithub issue\b/i,
  /退出应用|卸载|彻底删除|清空全部|恢复出厂|一键提 GitHub/i,
];

const DESTRUCTIVE_TESTIDS = new Set([
  'root-error-boundary-report-issue',
  'root-error-boundary-reload',
  'desktop-exit-quit',
]);

const FATAL_CONSOLE_PATTERNS = [
  /Minified React error #\d+/i,
  /Rendered more hooks than during the previous render/i,
  /Rendered fewer hooks than expected/i,
  /\[RootErrorBoundary\]/i,
  /Maximum update depth exceeded/i,
  /Cannot read properties of (?:undefined|null)/i,
  /Uncaught (?:TypeError|ReferenceError|RangeError|SyntaxError)/i,
  /The above error occurred in the </i,
];

/**
 * Deterministic Mulberry32 PRNG returning floats in [0, 1).
 */
export function createPrng(seed) {
  let state = (Number(seed) >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Rejects controls that would navigate out of the workbench, quit the app, or
 * trigger destructive OS/user data operations during autonomous fuzzing.
 */
export function isDangerousControl(candidate) {
  if (!candidate) return true;
  if (candidate.testId && DESTRUCTIVE_TESTIDS.has(candidate.testId)) return true;
  if (candidate.href && /^https?:\/\//i.test(candidate.href)) return true;
  const hay = `${candidate.label || ''} ${candidate.title || ''} ${candidate.ariaLabel || ''}`;
  return DESTRUCTIVE_KEYWORDS.some((rx) => rx.test(hay));
}

/**
 * Computes a stable exploration key for novelty weighting so the explorer
 * prioritizes least-visited controls across views and modals.
 */
export function buildControlKey(candidate, contextTag = 'root') {
  const core =
    candidate.testId ||
    candidate.ariaLabel ||
    candidate.title ||
    (candidate.label || '').slice(0, 32) ||
    `${candidate.tag}:${candidate.role || ''}`;
  return `${contextTag}::${candidate.kind || 'click'}::${core}`;
}

/**
 * Novelty-weighted selection:
 * - Filters out dangerous controls.
 * - Prefers interactive elements inside an active modal/dialog when one is open.
 * - Strongly weights unvisited and rarely visited controls (`1 / (1 + visits * 3)`).
 */
export function selectNextChaosTarget(candidates, visitCounts, rng, contextTag = 'root') {
  const safe = (candidates || []).filter((c) => !isDangerousControl(c));
  if (safe.length === 0) return null;

  const modalItems = safe.filter((c) => c.inModal);
  const pool = modalItems.length > 0 && rng() < 0.85 ? modalItems : safe;

  let totalWeight = 0;
  const weighted = pool.map((item) => {
    const key = buildControlKey(item, contextTag);
    const visits = visitCounts.get(key) ?? 0;
    const novelty = 1 / (1 + visits * 3);
    const kindBoost =
      item.kind === 'tab' || item.kind === 'switch' || item.kind === 'range'
        ? 1.35
        : item.kind === 'input'
          ? 1.15
          : 1.0;
    const weight = novelty * kindBoost;
    totalWeight += weight;
    return { item, key, weight };
  });

  let roll = rng() * totalWeight;
  for (const entry of weighted) {
    roll -= entry.weight;
    if (roll <= 0) return entry;
  }
  return weighted[weighted.length - 1];
}

/**
 * Classifies console error strings so fatal React / Hook / null-dereference bugs
 * always fail chaos runs while ignoring expected offline-preview network logs.
 */
export function isFatalConsoleError(text) {
  if (!text || typeof text !== 'string') return false;
  return FATAL_CONSOLE_PATTERNS.some((rx) => rx.test(text));
}

/**
 * Minimum exploration breadth for a run to count as useful chaos evidence.
 * Thresholds are intentionally below the long-standing 30-step baseline so
 * timing variance is allowed, while an explorer that only clicks a few controls
 * or never leaves one surface can no longer pass as full coverage.
 */
export function evaluateChaosCoverage(summary, { steps = 30, resize = true, checkedStates = 0 } = {}) {
  const gaps = [];
  const advisories = [];
  if (checkedStates < steps + 1) gaps.push(`checkedStates ${checkedStates}/${steps + 1}`);
  if (steps >= 20) {
    const minimumControls = Math.min(25, Math.floor(steps / 2));
    if (summary.uniqueControlsClicked < minimumControls) {
      gaps.push(`uniqueControlsClicked ${summary.uniqueControlsClicked}/${minimumControls}`);
    }
    if (summary.uniqueInputsFuzzed < 1) gaps.push('uniqueInputsFuzzed 0/1');
    const minimumShortcuts = Math.min(5, Math.max(3, Math.floor(steps / 10)));
    if (summary.shortcutsDispatched < minimumShortcuts) {
      gaps.push(`shortcutsDispatched ${summary.shortcutsDispatched}/${minimumShortcuts}`);
    }
    if (summary.modalsEncountered < 1) gaps.push('modalsEncountered 0/1');
    if (summary.railViews.length < 2) gaps.push(`railViews ${summary.railViews.length}/2`);
    if (resize && summary.viewports.length < 2) gaps.push(`viewports ${summary.viewports.length}/2`);
  }
  if (summary.rangesDragged === 0) advisories.push('no range control was dragged');
  if (summary.workspaceModes.length < 2) advisories.push('only one workspace mode was visited');
  if (summary.uniqueInputsFuzzed < 2) advisories.push('fewer than two unique inputs were fuzzed');
  if (resize && summary.viewports.length < CHAOS_VIEWPORTS.length) {
    advisories.push(`viewports visited ${summary.viewports.length}/${CHAOS_VIEWPORTS.length}`);
  }
  return { adequate: gaps.length === 0, gaps, advisories };
}

/**
 * Computes coverage-guided scheduling flags for a single chaos step.
 * Depends on the original run budget (`steps`), not a truncated failing step,
 * so replaying with the generated reproducer command preserves identical scheduling.
 */
export function computeCoverageSchedule({
  steps,
  step,
  coverageGuided = false,
  inputsFuzzed = 0,
  shortcutsDispatched = 0,
  modalsEncountered = 0,
  uniqueControlsClicked = undefined,
}) {
  const minimumShortcuts = steps >= 20 ? Math.min(5, Math.max(3, Math.floor(steps / 10))) : 0;
  const minimumControls = steps >= 20 ? Math.min(25, Math.floor(steps / 2)) : 0;
  const remainingSteps = steps - step + 1;
  const needsInput = Boolean(coverageGuided && steps >= 20 && inputsFuzzed < 1);
  const needsModal = Boolean(coverageGuided && steps >= 20 && modalsEncountered < 1);
  const shortcutDeficit = coverageGuided && steps >= 20
    ? Math.max(0, minimumShortcuts - shortcutsDispatched)
    : 0;
  const controlDeficit = coverageGuided && steps >= 20 && typeof uniqueControlsClicked === 'number'
    ? Math.max(0, minimumControls - uniqueControlsClicked)
    : 0;
  const reserveForInput = needsInput ? 1 : 0;
  const reserveForModal = needsModal ? 1 : 0;
  const forceShortcut = shortcutDeficit > 0 && remainingSteps <= shortcutDeficit;
  // The home composer exposes safe dialog triggers. Explore one before
  // navigation can leave the rest of the schedule on rails without dialogs.
  const forceModal = needsModal && !forceShortcut &&
    (step === 1 || remainingSteps <= shortcutDeficit + reserveForInput + 2);
  const forceControl = controlDeficit > 0 && !forceShortcut && !forceModal &&
    remainingSteps <= controlDeficit + shortcutDeficit + reserveForInput + reserveForModal;
  return {
    minimumShortcuts,
    minimumControls,
    remainingSteps,
    needsInput,
    needsModal,
    shortcutDeficit,
    controlDeficit,
    forceShortcut,
    forceModal,
    forceControl,
  };
}

/**
 * Builds the deterministic CLI command to replay a chaos run.
 * Preserves the original step budget (`opts.steps`) because coverage-guided
 * scheduling thresholds and `forceShortcut` timing depend on it.
 */
export function buildReproducerCommand(opts) {
  const parts = ['node scripts/bombadil-chaos-verify.mjs'];
  if (opts.serveDist) {
    parts.push('--serve-dist');
    if (opts.distDir) parts.push(`--dist ${JSON.stringify(opts.distDir)}`);
  } else {
    parts.push(`--url ${JSON.stringify(opts.url)}`);
  }
  parts.push(`--seed ${opts.seed}`);
  parts.push(`--steps ${Math.max(1, opts.steps)}`);
  if (opts.ci) parts.push('--ci');
  if (opts.coverageGuided) parts.push('--coverage-guided');
  if (opts.resize) parts.push('--resize');
  else parts.push('--no-resize');
  if (opts.faultRate > 0) parts.push(`--fault-rate ${opts.faultRate}`);
  parts.push('--fail-fast');
  return parts.join(' ');
}
