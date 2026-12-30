#!/usr/bin/env node
/**
 * Autonomous Curiosity-Guided Chaos & Property Invariant Explorer for DCC Buddy Desktop.
 *
 * Unlike brittle hardcoded click scripts, this runner dynamically discovers live
 * interactive DOM controls on every step, prioritizes least-visited views/tabs/modals
 * via a deterministic seeded PRNG, fuzzes inputs/slash-commands/range-sliders/shortcuts,
 * injects optional responsive viewport jumps & API fault responses, and continuously
 * asserts `window.__DCC_CONTRACT__.checkInvariants()`, zero uncaught exceptions,
 * zero React ErrorBoundary activations, and zero fatal console errors.
 *
 * Local Agent / Developer Usage:
 *   npm run test:chaos
 *   npm run test:chaos:deep
 *   node scripts/bombadil-chaos-verify.mjs --serve-dist --steps 60 --seed 42 --resize
 *   node scripts/bombadil-chaos-verify.mjs --serve-dist --steps 100 --fault-rate 0.08 --resize
 *   node scripts/bombadil-chaos-verify.mjs --serve-dist --engine bombadil
 */

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchHeadlessCdp, startDistPreviewServer } from './lib/cdp-preview-harness.mjs';
import {
  CHAOS_VIEWPORTS,
  FUZZ_TEXT_CORPUS,
  buildReproducerCommand,
  computeCoverageSchedule,
  createPrng,
  evaluateChaosCoverage,
  isFatalConsoleError,
  selectNextChaosTarget,
} from './lib/chaos-explorer.mjs';

function parseArgs(argv) {
  const isCiFlag = argv.includes('--ci') || process.env.CI === 'true';
  const opts = {
    url: 'http://127.0.0.1:4173/?cuemesh=http://127.0.0.1:17488',
    serveDist: false,
    distDir: path.resolve(process.cwd(), 'dist'),
    customDist: false,
    steps: isCiFlag ? 30 : 45,
    seed: isCiFlag ? 20261217 : (Date.now() & 0x7fffffff) || 1337,
    resize: !argv.includes('--no-resize'),
    coverageGuided: argv.includes('--coverage-guided'),
    faultRate: 0,
    engine: 'cdp',
    failFast: false,
    ci: isCiFlag,
    out: '',
    port: 9231,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (a === '--serve-dist') opts.serveDist = true;
    else if (a === '--dist' && argv[i + 1]) {
      opts.serveDist = true;
      opts.distDir = path.resolve(argv[++i]);
      opts.customDist = true;
    } else if (a === '--steps' && argv[i + 1]) opts.steps = Math.max(1, Number(argv[++i]) || 30);
    else if (a === '--seed' && argv[i + 1]) opts.seed = Number(argv[++i]) >>> 0;
    else if (a === '--resize') opts.resize = true;
    else if (a === '--no-resize') opts.resize = false;
    else if (a === '--fault-rate' && argv[i + 1]) {
      opts.faultRate = Math.max(0, Math.min(0.5, Number(argv[++i]) || 0));
    } else if (a === '--engine' && argv[i + 1]) opts.engine = String(argv[++i]).toLowerCase();
    else if (a === '--fail-fast') opts.failFast = true;
    else if (a === '--ci') opts.ci = true;
    else if (a === '--out' && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (a === '--port' && argv[i + 1]) opts.port = Number(argv[++i]);
  }
  if (argv.includes('--seed-commit')) {
    if (argv.includes('--seed')) throw new Error('Use either --seed or --seed-commit.');
    const commit = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' }).trim();
    if (!/^[0-9a-f]{40,64}$/.test(commit)) throw new Error('Cannot derive seed from the checked-out commit.');
    opts.seedCommit = commit;
    opts.coverageGuided = true;
    opts.seed = Number.parseInt(commit.slice(0, 8), 16);
  }
  return opts;
}

async function waitMs(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

function runNativeBombadilEngine(targetUrl) {
  const specPath = path.resolve(process.cwd(), 'tests/bombadil/workbench.spec.ts');
  const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  return new Promise((resolve, reject) => {
    const child = spawn(
      cmd,
      ['--no-install', '@antithesishq/bombadil', 'browser', 'test', targetUrl, specPath],
      { stdio: 'inherit' },
    );
    child.once('error', (err) => {
      reject(
        new Error(
          `Failed to invoke @antithesishq/bombadil (${err.message}). Install it locally or run with default --engine cdp.`,
        ),
      );
    });
    child.once('close', (code) => {
      resolve(code ?? 1);
    });
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const previewServer = opts.serveDist
    ? await startDistPreviewServer(opts.distDir, {
        faultRate: opts.faultRate,
        seed: opts.seed,
      })
    : null;
  const targetUrl = previewServer ? previewServer.url : opts.url;

  if (opts.engine === 'bombadil') {
    try {
      const code = await runNativeBombadilEngine(targetUrl);
      process.exitCode = code;
    } finally {
      if (previewServer) await previewServer.close();
    }
    return;
  }

  const rng = createPrng(opts.seed);
  const userDataDir = path.join(os.tmpdir(), `dcc-bombadil-cdp-${process.pid}-${Date.now()}`);

  const pageErrors = [];
  const fatalConsoleErrors = [];
  const violations = [];
  const trace = [];
  const visitCounts = new Map();

  const coverage = {
    railViews: new Set(),
    workspaceModes: new Set(),
    viewports: new Set(['desktop-1440']),
    uniqueControlsClicked: new Set(),
    uniqueInputsFuzzed: new Set(),
    rangesDragged: 0,
    shortcutsDispatched: 0,
    modalsEncountered: 0,
  };

  let activeViewport = { id: 'desktop-1440', width: 1440, height: 900 };
  let session = null;

  try {
    session = await launchHeadlessCdp({
      width: activeViewport.width,
      height: activeViewport.height,
      port: opts.port,
      userDataDir,
      onException: (details) => {
        pageErrors.push(
          details?.exception?.description || details?.text || 'Uncaught runtime exception',
        );
      },
      onConsoleError: (text) => {
        if (isFatalConsoleError(text)) {
          fatalConsoleErrors.push(text.slice(0, 600));
        }
      },
    });
    const { cdp } = session;

    const dispatchKey = async (key, code, modifiers = 0) => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers });
    };

    const discoverInteractiveControls = () =>
      cdp.evalJs(`(() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const modalRoot = document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"]');
        const nodes = Array.from(
          document.querySelectorAll(
            'button, [role="button"], [role="tab"], [role="switch"], [role="menuitem"], input, textarea, select, a[href]'
          )
        );
        const out = [];
        for (let i = 0; i < nodes.length; i += 1) {
          const el = nodes[i];
          if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 6 || r.height < 6) continue;
          if (r.right <= 2 || r.bottom <= 2 || r.left >= vw - 2 || r.top >= vh - 2) continue;

          const tag = el.tagName.toLowerCase();
          const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : '';
          if (tag === 'input' && ['hidden', 'file'].includes(type)) continue;

          let kind = 'click';
          const role = (el.getAttribute('role') || '').toLowerCase();
          if (tag === 'input' && type === 'range') kind = 'range';
          else if (tag === 'textarea' || (tag === 'input' && !['checkbox', 'radio', 'button', 'submit'].includes(type))) kind = 'input';
          else if (tag === 'select') kind = 'select';
          else if (role === 'tab') kind = 'tab';
          else if (role === 'switch' || (tag === 'input' && type === 'checkbox')) kind = 'switch';

          const cx = Math.max(4, Math.min(vw - 4, r.left + r.width / 2));
          const cy = Math.max(4, Math.min(vh - 4, r.top + r.height / 2));

          // Check hit-test so occluded background controls under a modal/overlay are skipped.
          const topEl = document.elementFromPoint(cx, cy);
          const hitSelf = topEl && (topEl === el || el.contains(topEl) || topEl.contains(el));
          if (!hitSelf) continue;

          out.push({
            index: i,
            tag,
            type,
            role,
            kind,
            inModal: Boolean(modalRoot && modalRoot.contains(el)),
            hasPopup: el.getAttribute('aria-haspopup') === 'dialog',
            testId: el.getAttribute('data-testid') || '',
            ariaLabel: el.getAttribute('aria-label') || '',
            title: el.getAttribute('title') || '',
            label: (el.textContent || el.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').trim().slice(0, 60),
            href: tag === 'a' ? (el.getAttribute('href') || '') : '',
            x: cx,
            y: cy,
            left: r.left,
            width: r.width,
            height: r.height,
          });
        }
        return {
          hasModal: Boolean(modalRoot && modalRoot.getBoundingClientRect().width > 0),
          controls: out,
        };
      })()`);

    const executeControlAction = async (target, stepIndex) => {
      if (target.kind === 'range') {
        const ratio = 0.15 + rng() * 0.7;
        const startX = target.left + target.width * 0.5;
        const endX = target.left + target.width * ratio;
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: startX,
          y: target.y,
          buttons: 0,
        });
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: startX,
          y: target.y,
          button: 'left',
          buttons: 1,
          clickCount: 1,
        });
        for (let s = 1; s <= 5; s += 1) {
          const mx = startX + ((endX - startX) * s) / 5;
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: mx,
            y: target.y,
            button: 'left',
            buttons: 1,
          });
          await waitMs(22);
        }
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: endX,
          y: target.y,
          button: 'left',
          buttons: 0,
          clickCount: 1,
        });
        coverage.rangesDragged += 1;
        return `drag-range(${Math.round(ratio * 100)}%)`;
      }

      if (target.kind === 'input') {
        const sample = FUZZ_TEXT_CORPUS[Math.floor(rng() * FUZZ_TEXT_CORPUS.length)];
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: target.x,
          y: target.y,
          button: 'left',
          buttons: 1,
          clickCount: 1,
        });
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: target.x,
          y: target.y,
          button: 'left',
          buttons: 0,
          clickCount: 1,
        });
        await cdp.evalJs(`(() => {
          const el = document.activeElement;
          if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA')) return false;
          const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(el, ${JSON.stringify(sample)});
          else el.value = ${JSON.stringify(sample)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`);
        await waitMs(160);
        // Exercise slash command selection or clean escape without leaving stale text.
        if (sample === '/status' || sample === '/fast') {
          await dispatchKey('Enter', 'Enter', 0);
        } else if (sample.startsWith('/')) {
          await dispatchKey('ArrowDown', 'ArrowDown', 0);
          await waitMs(80);
          await dispatchKey('Escape', 'Escape', 0);
        }
        coverage.uniqueInputsFuzzed.add(target.testId || target.ariaLabel || target.label || `input-${stepIndex}`);
        return `fuzz-input(${JSON.stringify(sample.slice(0, 24))})`;
      }

      if (target.kind === 'select') {
        await cdp.evalJs(`(() => {
          const el = document.elementFromPoint(${target.x}, ${target.y});
          const sel = el?.closest?.('select');
          if (!sel || sel.options.length < 2) return false;
          sel.selectedIndex = (sel.selectedIndex + 1) % sel.options.length;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`);
        return `cycle-select(${target.testId || target.ariaLabel || 'select'})`;
      }

      // Click / tab / switch via real CDP pointer coordinates
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: target.x,
        y: target.y,
        buttons: 0,
      });
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: target.x,
        y: target.y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      });
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: target.x,
        y: target.y,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
      return `click(${target.testId || target.ariaLabel || target.label || target.tag})`;
    };

    const checkState = async (stepIndex, actionDesc) => {
      const prevPageErrCount = pageErrors.length;
      const prevConsoleErrCount = fatalConsoleErrors.length;
      const result = await cdp.evalJs(`(() => {
        const api = window.__DCC_CONTRACT__;
        if (!api) return { missing: true };
        const res = api.checkInvariants();
        let auditErrorDetails = [];
        if (res?.snapshot?.uiAuditErrors > 0 && window.__DCC_UI_AUDIT__?.runFullAudit) {
          try {
            const full = window.__DCC_UI_AUDIT__.runFullAudit();
            auditErrorDetails = (full?.issues || [])
              .filter((iss) => iss.severity === 'error')
              .slice(0, 8)
              .map((iss) => ({ rule: iss.rule, selector: iss.selector, message: iss.message }));
          } catch {}
        }
        return { ...res, auditErrorDetails };
      })()`);

      const snap = result?.snapshot;
      if (snap?.railView) coverage.railViews.add(snap.railView);
      if (snap?.workspaceMode) coverage.workspaceModes.add(snap.workspaceMode);

      const ok =
        Boolean(result && !result.missing && result.ok) &&
        pageErrors.length === 0 &&
        fatalConsoleErrors.length === 0;

      const entry = {
        step: stepIndex,
        action: actionDesc,
        viewport: activeViewport.id,
        ok,
        workspaceMode: snap?.workspaceMode,
        railView: snap?.railView,
        activeRightTabKind: snap?.activeRightTabKind,
        errorBoundaryVisible: snap?.errorBoundaryVisible,
        uiAuditErrors: snap?.uiAuditErrors,
        newPageErrors: pageErrors.length - prevPageErrCount,
        newFatalConsoleErrors: fatalConsoleErrors.length - prevConsoleErrCount,
      };
      trace.push(entry);

      if (!ok) {
        let screenshotPath = null;
        try {
          const outDir = opts.out ? path.dirname(opts.out) : os.tmpdir();
          fs.mkdirSync(outDir, { recursive: true });
          screenshotPath = path.join(outDir, `chaos-failure-seed-${opts.seed}-step-${stepIndex}.png`);
          await cdp.screenshot(screenshotPath);
        } catch {
          screenshotPath = null;
        }
        violations.push({
          step: stepIndex,
          action: actionDesc,
          viewport: activeViewport.id,
          screenshotPath,
          reproducer: buildReproducerCommand(opts.customDist ? opts : { ...opts, distDir: undefined }),
          failedChecks: (result?.checks || []).filter((c) => !c.ok),
          auditErrorDetails: result?.auditErrorDetails || [],
          result: result?.missing ? { missing: true } : undefined,
        });
      }
      return ok;
    };

    // Navigate and wait for workbench + contract bridge
    await cdp.send('Page.navigate', { url: targetUrl });
    const mountedRoot = 'document.querySelector(".dcc-personal-workbench, [data-dcc-mobile]")';
    let ready = false;
    for (let i = 0; i < 60 && !ready; i += 1) {
      ready = await cdp.evalJs(`Boolean(window.__DCC_CONTRACT__ && ${mountedRoot})`);
      if (!ready) await waitMs(250);
    }
    if (!ready) throw new Error('Workbench/contract bridge did not become ready within 15s');
    await waitMs(450);

    // Step 0 baseline check
    const baselineOk = await checkState(0, 'initial-mount');
    if (!baselineOk) {
      console.error(`[chaos] 0/${opts.steps} FAIL ${activeViewport.id} initial-mount`);
    }

    let consecutiveModalSteps = 0;
    let lastObservedHasModal = false;

    for (let step = 1; step <= opts.steps && (baselineOk || !opts.failFast); step += 1) {
      const discovered = await discoverInteractiveControls();
      lastObservedHasModal = Boolean(discovered.hasModal);
      if (discovered.hasModal) {
        coverage.modalsEncountered += 1;
        consecutiveModalSteps += 1;
      } else {
        consecutiveModalSteps = 0;
      }

      const snapNow = await cdp.evalJs('window.__DCC_CONTRACT__?.snapshot?.() ?? null');
      const contextTag = `${snapNow?.workspaceMode || 'w'}:${snapNow?.railView || 'v'}:${discovered.hasModal ? 'modal' : 'page'}`;

      let actionDesc = '';
      const roll = rng();
      const { needsInput, needsModal, forceShortcut, forceModal, forceControl } = computeCoverageSchedule({
        steps: opts.steps,
        step,
        coverageGuided: opts.coverageGuided,
        inputsFuzzed: coverage.uniqueInputsFuzzed.size,
        shortcutsDispatched: coverage.shortcutsDispatched,
        modalsEncountered: coverage.modalsEncountered,
        uniqueControlsClicked: coverage.uniqueControlsClicked.size,
      });
      const inputChoice = needsInput && step >= 6 && !forceShortcut
        ? selectNextChaosTarget(
            discovered.controls.filter((c) => c.kind === 'input'),
            visitCounts,
            rng,
            contextTag,
          )
        : null;
      const modalChoice = needsModal && !discovered.hasModal && (forceModal || step >= 10) && !forceShortcut
        ? selectNextChaosTarget(
            discovered.controls.filter((c) => c.hasPopup),
            visitCounts,
            rng,
            contextTag,
          )
        : null;
      // In the commit-derived lane, reserve bounded slots for unvisited
      // viewports so responsive exploration cannot be starved by chance.
      const unvisitedViewports = opts.coverageGuided && opts.resize && !forceShortcut && !forceModal && step % 6 === 0
        ? CHAOS_VIEWPORTS.filter((vp) => !coverage.viewports.has(vp.id))
        : [];
      const uncoveredVp = unvisitedViewports[Math.floor(roll * unvisitedViewports.length)];

      // 1. Periodic Escape when inside a modal for several steps so exploration never traps itself.
      if (!uncoveredVp && discovered.hasModal && consecutiveModalSteps >= 4) {
        await dispatchKey('Escape', 'Escape', 0);
        coverage.shortcutsDispatched += 1;
        actionDesc = 'key(Escape:exit-modal)';
      }
      // 2. Responsive viewport resize chaos across AuroraView Dock / Compact / Laptop / Desktop.
      else if (uncoveredVp || (!forceShortcut && !forceControl && opts.resize && step >= 4 && roll < 0.12)) {
        const nextVp = uncoveredVp ?? CHAOS_VIEWPORTS[Math.floor(rng() * CHAOS_VIEWPORTS.length)];
        activeViewport = nextVp;
        coverage.viewports.add(nextVp.id);
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: nextVp.width,
          height: nextVp.height,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await waitMs(220);
        actionDesc = `resize(${nextVp.id}:${nextVp.width}x${nextVp.height})`;
      }
      // If random actions have not left the initial rail, schedule a supported
      // navigation shortcut instead of accepting an under-covered run.
      else if (opts.coverageGuided && !discovered.hasModal && !(forceModal && modalChoice) && step >= 8 && step % 5 === 0 && coverage.railViews.size < 2) {
        await dispatchKey(',', 'Comma', 2);
        coverage.shortcutsDispatched += 1;
        actionDesc = 'key(Ctrl+,:explore-rail)';
      }
      // Reserve a guided slot for opening a safe dialog trigger before shortcut
      // forcing consumes the remaining budget.
      else if (modalChoice) {
        visitCounts.set(modalChoice.key, (visitCounts.get(modalChoice.key) ?? 0) + 1);
        coverage.uniqueControlsClicked.add(modalChoice.key);
        actionDesc = await executeControlAction(modalChoice.item, step);
      }
      // Reserve a single guided slot for fuzzing an input when none has been visited yet.
      else if (inputChoice) {
        visitCounts.set(inputChoice.key, (visitCounts.get(inputChoice.key) ?? 0) + 1);
        coverage.uniqueControlsClicked.add(inputChoice.key);
        actionDesc = await executeControlAction(inputChoice.item, step);
      }
      // 3. Keyboard shortcut chaos (Settings, Profile Drawer, Back, Escape, Tab).
      else if (forceShortcut || (!forceControl && roll < 0.24) || discovered.controls.length === 0) {
        const shortcuts = [
          { name: 'Escape', run: () => dispatchKey('Escape', 'Escape', 0) },
          { name: 'Ctrl+,', run: () => dispatchKey(',', 'Comma', 2) },
          { name: 'Ctrl+Shift+I', run: () => dispatchKey('I', 'KeyI', 2 | 8) },
          { name: 'Alt+ArrowLeft', run: () => dispatchKey('ArrowLeft', 'ArrowLeft', 1) },
          { name: 'Tab', run: () => dispatchKey('Tab', 'Tab', 0) },
        ];
        const pickedKey = shortcuts[Math.floor(rng() * shortcuts.length)];
        await pickedKey.run();
        coverage.shortcutsDispatched += 1;
        actionDesc = `key(${pickedKey.name})`;
      }
      // 4. Curiosity-guided autonomous DOM interaction.
      else {
        const chosen = selectNextChaosTarget(discovered.controls, visitCounts, rng, contextTag);
        if (chosen) {
          visitCounts.set(chosen.key, (visitCounts.get(chosen.key) ?? 0) + 1);
          coverage.uniqueControlsClicked.add(chosen.key);
          actionDesc = await executeControlAction(chosen.item, step);
        } else {
          await dispatchKey('Escape', 'Escape', 0);
          actionDesc = 'key(Escape:no-safe-target)';
        }
      }

      await waitMs(opts.ci ? 150 : 190);
      const stepOk = await checkState(step, actionDesc);
      console.error(`[chaos] ${step}/${opts.steps} ${stepOk ? 'ok' : 'FAIL'} ${activeViewport.id} ${actionDesc}`);
      if (!stepOk && opts.failFast) break;
    }

    if (!lastObservedHasModal && (baselineOk || !opts.failFast)) {
      const finalDiscovered = await discoverInteractiveControls();
      if (finalDiscovered.hasModal) {
        coverage.modalsEncountered += 1;
      }
    }

    const coverageSummary = {
      railViews: [...coverage.railViews],
      workspaceModes: [...coverage.workspaceModes],
      viewports: [...coverage.viewports],
      uniqueControlsClicked: coverage.uniqueControlsClicked.size,
      uniqueInputsFuzzed: coverage.uniqueInputsFuzzed.size,
      rangesDragged: coverage.rangesDragged,
      shortcutsDispatched: coverage.shortcutsDispatched,
      modalsEncountered: coverage.modalsEncountered,
    };
    const coverageEvaluation = evaluateChaosCoverage(coverageSummary, {
      steps: opts.steps,
      resize: opts.resize,
      checkedStates: trace.length,
    });
    const traceDigest = createHash('sha256')
      .update(JSON.stringify(trace.map(({ step, action, viewport, ok }) => ({ step, action, viewport, ok }))))
      .digest('hex');
    const report = {
      ok: pageErrors.length === 0 &&
        fatalConsoleErrors.length === 0 &&
        violations.length === 0 &&
        coverageEvaluation.adequate,
      engine: 'autonomous-cdp-chaos',
      seed: opts.seed,
      ...(opts.seedCommit ? { seedCommit: opts.seedCommit } : {}),
      stepsRequested: opts.steps,
      checkedStates: trace.length,
      ...(violations[0] ? { failingStep: violations[0].step } : {}),
      faultRate: opts.faultRate,
      injectedFaults: previewServer?.getInjectedFaultCount?.() ?? 0,
      faultedRoutes: previewServer?.getInjectedFaultRoutes?.() ?? {},
      targetUrl,
      reproducer: buildReproducerCommand(opts.customDist ? opts : { ...opts, distDir: undefined }),
      traceDigest,
      coverage: coverageSummary,
      coverageAdequate: coverageEvaluation.adequate,
      coverageGaps: coverageEvaluation.gaps,
      coverageAdvisories: coverageEvaluation.advisories,
      pageErrors,
      fatalConsoleErrors,
      violations,
      trace,
    };

    if (opts.out) {
      fs.mkdirSync(path.dirname(opts.out), { recursive: true });
      fs.writeFileSync(opts.out, JSON.stringify(report, null, 2));
    }

    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) {
      process.exitCode = 1;
    }
  } finally {
    session?.close();
    if (previewServer) await previewServer.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
