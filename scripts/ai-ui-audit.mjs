#!/usr/bin/env node
/**
 * AI-Native Zero-Boilerplate UI/UX Self-Audit Explorer (`scripts/ai-ui-audit.mjs`).
 *
 * Connects to a running DCC Buddy web/desktop preview (or serves `dist/` locally via
 * `--serve-dist`) over headless Chrome/Chromium/Edge CDP with zero external dependencies,
 * crawls key workbench views, runs `window.__DCC_UI_AUDIT__.runFullAudit()`, exports
 * `window.__DCC_TELEMETRY__`, captures full-resolution PNGs, and emits StageCut-compatible
 * `annotations.json` for any detected visual/UX defect.
 *
 * Usage:
 *   node scripts/ai-ui-audit.mjs --serve-dist --out ./.audit-output
 *   node scripts/ai-ui-audit.mjs --url http://127.0.0.1:1420 --out ./.audit-output
 */

import fs from 'node:fs';
import path from 'node:path';
import { launchHeadlessCdp, startDistPreviewServer } from './lib/cdp-preview-harness.mjs';

function parseArgs(argv) {
  const args = {
    url: 'http://127.0.0.1:1420',
    serveDist: false,
    distDir: path.resolve(process.cwd(), 'dist'),
    out: path.resolve(process.cwd(), '.audit-output'),
    width: 1280,
    height: 720,
    port: 9229,
    failOnError: false,
    matrix: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--url' && argv[i + 1]) args.url = argv[++i];
    else if (a === '--serve-dist') args.serveDist = true;
    else if (a === '--dist' && argv[i + 1]) {
      args.serveDist = true;
      args.distDir = path.resolve(argv[++i]);
    } else if (a === '--out' && argv[i + 1]) args.out = path.resolve(argv[++i]);
    else if (a === '--width' && argv[i + 1]) args.width = Number(argv[++i]);
    else if (a === '--height' && argv[i + 1]) args.height = Number(argv[++i]);
    else if (a === '--port' && argv[i + 1]) args.port = Number(argv[++i]);
    else if (a === '--fail-on-error') args.failOnError = true;
    else if (a === '--matrix') args.matrix = true;
  }
  return args;
}

async function runAuditProfile({
  profileId,
  targetUrl,
  width,
  height,
  port,
  outDir,
  scenarios,
}) {
  fs.mkdirSync(outDir, { recursive: true });
  const userDataDir = path.join(outDir, '.cdp-audit-profile');
  const pageErrors = [];
  let session = null;

  try {
    session = await launchHeadlessCdp({
      width,
      height,
      port,
      userDataDir,
      onException: (details) => {
        pageErrors.push(details?.exception?.description || details?.text || 'Uncaught exception');
      },
    });
    const { cdp } = session;

    await cdp.send('Page.navigate', { url: targetUrl });

    const mountedRoot = 'document.querySelector(".dcc-personal-workbench, [data-dcc-mobile]")';
    let ready = false;
    for (let i = 0; i < 60 && !ready; i += 1) {
      ready = await cdp.evalJs(`Boolean(window.__DCC_UI_AUDIT__ && ${mountedRoot})`);
      if (!ready) await new Promise((r) => setTimeout(r, 300));
    }
    if (!ready) {
      throw new Error(`[${profileId}] Workbench/audit bridge did not become ready within 18s`);
    }
    await new Promise((r) => setTimeout(r, 800));

    const results = [];
    for (const sc of scenarios) {
      if (Array.isArray(sc.actions)) {
        for (const act of sc.actions) {
          if (act.selector) {
            await cdp.evalJs(`(() => {
              const el = document.querySelector(${JSON.stringify(act.selector)});
              if (el) el.click();
              return Boolean(el);
            })()`);
          } else if (act.clickText) {
            await cdp.evalJs(`(() => {
              const btn = Array.from(document.querySelectorAll('button')).find(
                (b) => (b.textContent || '').trim().includes(${JSON.stringify(act.clickText)}) || (b.title || '').includes(${JSON.stringify(act.clickText)})
              );
              if (btn) btn.click();
              return Boolean(btn);
            })()`);
          } else if (act.key) {
            await cdp.evalJs(`(() => {
              window.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(act.key)}, bubbles: true }));
              return true;
            })()`);
          }
          await new Promise((r) => setTimeout(r, act.waitMs ?? 450));
        }
      } else if (Array.isArray(sc.clickTexts)) {
        for (const clickText of sc.clickTexts) {
          const clicked = await cdp.evalJs(`(() => {
            const btn = Array.from(document.querySelectorAll('button')).find(
              (b) => (b.textContent || '').trim().includes(${JSON.stringify(clickText)}) || (b.title || '').includes(${JSON.stringify(clickText)})
            );
            if (btn) btn.click();
            return Boolean(btn);
          })()`);
          if (clicked) {
            await new Promise((r) => setTimeout(r, 550));
            break;
          }
        }
      }

      const report = await cdp.evalJs(
        'window.__DCC_UI_AUDIT__ ? window.__DCC_UI_AUDIT__.runFullAudit() : null',
      );
      if (!report) throw new Error(`[${profileId}] Audit report missing for scenario ${sc.id}`);
      const boundaryCrash = await cdp.evalJs(
        '(() => { const el = document.querySelector("[data-testid=\\"root-error-boundary\\"]"); return el ? (el.querySelector("pre")?.textContent || "RootErrorBoundary active").trim() : null; })()',
      );
      if (boundaryCrash) {
        pageErrors.push(`[${profileId}/${sc.id}] RootErrorBoundary triggered: ${boundaryCrash.slice(0, 240)}`);
      }
      const pngPath = path.join(outDir, `${sc.id}.png`);
      await cdp.screenshot(pngPath);

      if (report && report.issues?.length > 0) {
        const highlights = report.issues
          .filter((iss) => iss.rect && iss.rect.width > 0 && iss.rect.height > 0)
          .slice(0, 6)
          .map((iss) => ({
            x: iss.rect.x,
            y: iss.rect.y,
            width: iss.rect.width,
            height: iss.rect.height,
          }));
        if (highlights.length > 0) {
          fs.writeFileSync(
            path.join(outDir, `${sc.id}.annotations.json`),
            JSON.stringify(
              {
                caption: `[${profileId}] ${sc.label} — Score ${report.metrics.score}/100 (${report.counts.error} errors, ${report.counts.warn} warns)`,
                highlights,
              },
              null,
              2,
            ),
          );
        }
      }

      results.push({
        scenario: sc.id,
        label: sc.label,
        screenshot: pngPath,
        score: report?.metrics?.score ?? null,
        counts: report?.counts ?? null,
        issues: report?.issues ?? [],
      });
    }

    const telemetry = await cdp.evalJs(
      'window.__DCC_TELEMETRY__ ? JSON.parse(window.__DCC_TELEMETRY__.exportJson()) : null',
    );
    const totalErrors = results.reduce((acc, r) => acc + (r.counts?.error ?? 0), 0);
    const overallScore =
      results.length > 0
        ? Math.round(results.reduce((acc, r) => acc + (r.score ?? 100), 0) / results.length)
        : 0;

    return {
      profileId,
      targetUrl,
      viewport: { width, height },
      overallScore,
      totalErrors,
      pageErrors,
      scenarios: results,
      telemetry,
    };
  } finally {
    session?.close();
  }
}

const DESKTOP_GUIDANCE_SCENARIOS = [
  { id: '01-home', label: 'Workbench Home (Dark)', actions: [] },
  {
    id: '01b-plugins-view',
    label: 'Plugins & Gateway View (React #300 Regression Guard)',
    actions: [
      { clickText: '插件与网关', waitMs: 550 },
      { clickText: '工具与插件', waitMs: 350 },
    ],
  },
  {
    id: '01c-back-home',
    label: 'Return Home from Plugins',
    actions: [{ clickText: '返回主对话', waitMs: 450 }],
  },
  {
    id: '02-onboarding-wizard-step1',
    label: 'Onboarding Wizard Step 1',
    actions: [
      { selector: '[data-testid="sidebar-guidance-help-btn"]', waitMs: 300 },
      { selector: '[data-testid="guidance-menu-wizard"]', waitMs: 650 },
    ],
  },
  {
    id: '03-onboarding-wizard-step2',
    label: 'Onboarding Wizard Step 2 (Theme & Skins)',
    actions: [{ selector: '[data-testid="onboarding-next-btn"]', waitMs: 500 }],
  },
  {
    id: '04-onboarding-wizard-step3',
    label: 'Onboarding Wizard Step 3 (Agent Discovery)',
    actions: [{ selector: '[data-testid="onboarding-next-btn"]', waitMs: 500 }],
  },
  {
    id: '05-onboarding-wizard-step4',
    label: 'Onboarding Wizard Step 4 (Safety & Finish)',
    actions: [{ selector: '[data-testid="onboarding-next-btn"]', waitMs: 500 }],
  },
  {
    id: '06-whats-new-modal',
    label: "What's New Showcase Modal",
    actions: [
      { key: 'Escape', waitMs: 350 },
      { selector: '[data-testid="sidebar-guidance-help-btn"]', waitMs: 300 },
      { selector: '[data-testid="guidance-menu-whats-new"]', waitMs: 650 },
    ],
  },
  {
    id: '07-settings-orchestration',
    label: 'Settings -> Orchestration (5-Group Nav)',
    actions: [
      { key: 'Escape', waitMs: 350 },
      { selector: '[data-testid="sidebar-guidance-help-btn"]', waitMs: 300 },
      { selector: '[data-testid="guidance-menu-checklist"]', waitMs: 600 },
      { selector: '[data-testid="settings-tab-orchestration"]', waitMs: 500 },
    ],
  },
  {
    id: '08-settings-accounts',
    label: 'Settings -> AI Accounts (Windows/WSL)',
    actions: [{ selector: '[data-testid="settings-tab-accounts"]', waitMs: 500 }],
  },
  {
    id: '09-settings-emulator',
    label: 'Settings -> Mobile Emulator & JIT Skill Bar',
    actions: [{ selector: '[data-testid="settings-tab-emulator"]', waitMs: 500 }],
  },
  {
    id: '10-settings-checklist',
    label: 'Settings -> Permanent Checklist Footer Anchor',
    actions: [{ selector: '[data-testid="settings-tab-checklist"]', waitMs: 500 }],
  },
  {
    id: '11-create-bot-engine-picker',
    label: 'Create Bot Modal + 3-Col Engine Picker',
    actions: [
      { clickText: '返回', waitMs: 450 },
      { selector: '[data-testid="sidebar-guidance-help-btn"]', waitMs: 300 },
      { selector: '[data-testid="guidance-menu-checklist"]', waitMs: 450 },
      { clickText: '去创建', waitMs: 650 },
    ],
  },
];

const AURORAVIEW_DOCK_SCENARIOS = [
  { id: '01-dock-chat', label: 'AuroraView Narrow DCC Dock (380x860)', actions: [] },
  { id: '02-dock-memory', label: 'AuroraView Dock Memory Tab', clickTexts: ['记忆', 'Memory'] },
  { id: '03-dock-home', label: 'AuroraView Dock Chat Tab', clickTexts: ['对话', 'Chat'] },
];

async function main() {
  const args = parseArgs(process.argv.slice(2));
  fs.mkdirSync(args.out, { recursive: true });

  const previewServer = args.serveDist ? await startDistPreviewServer(args.distDir) : null;
  const baseUrl = previewServer ? previewServer.url : args.url;

  try {
    if (args.matrix) {
      const profiles = [
        {
          id: 'auroraview-380x860',
          url: `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}surface=auroraview&dcc=maya`,
          width: 380,
          height: 860,
          port: args.port,
          scenarios: AURORAVIEW_DOCK_SCENARIOS,
        },
        {
          id: 'compact-1080x720',
          url: baseUrl,
          width: 1080,
          height: 720,
          port: args.port + 1,
          scenarios: DESKTOP_GUIDANCE_SCENARIOS,
        },
        {
          id: 'desktop-1440x900',
          url: baseUrl,
          width: 1440,
          height: 900,
          port: args.port + 2,
          scenarios: DESKTOP_GUIDANCE_SCENARIOS,
        },
      ];

      const profileResults = [];
      for (const p of profiles) {
        const res = await runAuditProfile({
          profileId: p.id,
          targetUrl: p.url,
          width: p.width,
          height: p.height,
          port: p.port,
          outDir: path.join(args.out, p.id),
          scenarios: p.scenarios,
        });
        profileResults.push(res);
      }

      const totalErrors = profileResults.reduce((acc, r) => acc + r.totalErrors, 0);
      const totalPageErrors = profileResults.reduce((acc, r) => acc + r.pageErrors.length, 0);
      const matrixBundle = {
        generatedAt: new Date().toISOString(),
        mode: 'matrix',
        totalErrors,
        totalPageErrors,
        profiles: profileResults.map((p) => ({
          profileId: p.profileId,
          viewport: p.viewport,
          overallScore: p.overallScore,
          totalErrors: p.totalErrors,
          pageErrors: p.pageErrors,
          scenarios: p.scenarios,
        })),
      };
      const bundlePath = path.join(args.out, 'audit-matrix.json');
      fs.writeFileSync(bundlePath, JSON.stringify(matrixBundle, null, 2));
      console.log(
        JSON.stringify(
          {
            bundlePath,
            totalErrors,
            totalPageErrors,
            profiles: profileResults.map((p) => ({
              profileId: p.profileId,
              overallScore: p.overallScore,
              totalErrors: p.totalErrors,
              pageErrors: p.pageErrors.length,
              scenarios: p.scenarios.map((s) => ({
                scenario: s.scenario,
                score: s.score,
                counts: s.counts,
              })),
            })),
          },
          null,
          2,
        ),
      );
      if (totalPageErrors > 0 || (args.failOnError && totalErrors > 0)) {
        process.exitCode = 1;
      }
      return;
    }

    const defaultScenarios = [
      { id: '01-muse-home', label: 'Muse Home (Dark)', clickTexts: [] },
      { id: '02-feed-view', label: 'Feed View', clickTexts: ['灵感动态'] },
      { id: '03-memory-view', label: 'Memory View', clickTexts: ['互通记忆'] },
      { id: '04-automations-view', label: 'Automations View', clickTexts: ['日程与触发'] },
      { id: '05-plugins-view', label: 'Plugins & Gateway View', clickTexts: ['插件与网关', '工具与插件'] },
      { id: '06-back-home', label: 'Back to Home', clickTexts: ['返回主对话', '主对话'] },
    ];

    const res = await runAuditProfile({
      profileId: 'default',
      targetUrl: baseUrl,
      width: args.width,
      height: args.height,
      port: args.port,
      outDir: args.out,
      scenarios: defaultScenarios,
    });

    const bundle = {
      generatedAt: new Date().toISOString(),
      targetUrl: res.targetUrl,
      viewport: res.viewport,
      overallScore: res.overallScore,
      totalErrors: res.totalErrors,
      pageErrors: res.pageErrors,
      scenarios: res.scenarios,
      telemetry: res.telemetry,
    };

    const bundlePath = path.join(args.out, 'audit-bundle.json');
    fs.writeFileSync(bundlePath, JSON.stringify(bundle, null, 2));
    console.log(
      JSON.stringify(
        {
          bundlePath,
          overallScore: bundle.overallScore,
          totalErrors: bundle.totalErrors,
          pageErrorCount: bundle.pageErrors.length,
          scenarios: bundle.scenarios.map((r) => ({
            scenario: r.scenario,
            score: r.score,
            counts: r.counts,
          })),
        },
        null,
        2,
      ),
    );

    if (bundle.pageErrors.length > 0 || (args.failOnError && bundle.totalErrors > 0)) {
      process.exitCode = 1;
    }
  } finally {
    if (previewServer) await previewServer.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
