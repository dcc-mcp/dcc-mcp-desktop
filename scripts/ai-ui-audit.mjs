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
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  fs.mkdirSync(args.out, { recursive: true });

  const previewServer = args.serveDist ? await startDistPreviewServer(args.distDir) : null;
  const targetUrl = previewServer ? previewServer.url : args.url;
  const userDataDir = path.join(args.out, '.cdp-audit-profile');
  const pageErrors = [];

  let session = null;
  try {
    session = await launchHeadlessCdp({
      width: args.width,
      height: args.height,
      port: args.port,
      userDataDir,
      onException: (details) => {
        pageErrors.push(details?.exception?.description || details?.text || 'Uncaught exception');
      },
    });
    const { cdp } = session;

    await cdp.send('Page.navigate', { url: targetUrl });

    // Wait for both __DCC_UI_AUDIT__ and the mounted personal workbench shell.
    // Fail the gate if it never mounts; otherwise a clean loading DOM could
    // produce a passing report with zero inspected scenarios.
    // Accept either supported mounted root (desktop or mobile) so a mobile
    // target can proceed; a clean loading DOM still fails the gate.
    const mountedRoot = 'document.querySelector(".dcc-personal-workbench, [data-dcc-mobile]")';
    let ready = false;
    for (let i = 0; i < 60 && !ready; i += 1) {
      ready = await cdp.evalJs(
        `Boolean(window.__DCC_UI_AUDIT__ && ${mountedRoot})`,
      );
      if (!ready) await new Promise((r) => setTimeout(r, 300));
    }
    if (!ready) throw new Error('Workbench/audit bridge did not become ready within 18s');
    await new Promise((r) => setTimeout(r, 800));

    const scenarios = [
      { id: '01-muse-home', label: 'Muse Home (Dark)', clickTexts: [] },
      { id: '02-feed-view', label: 'Feed View', clickTexts: ['灵感动态'] },
      { id: '03-memory-view', label: 'Memory View', clickTexts: ['互通记忆'] },
      { id: '04-automations-view', label: 'Automations View', clickTexts: ['日程与触发'] },
      { id: '05-plugins-view', label: 'Plugins & Gateway View', clickTexts: ['插件与网关', '工具与插件'] },
      { id: '06-back-home', label: 'Back to Home', clickTexts: ['返回主对话', '主对话'] },
    ];

    const results = [];
    for (const sc of scenarios) {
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

      const report = await cdp.evalJs(
        'window.__DCC_UI_AUDIT__ ? window.__DCC_UI_AUDIT__.runFullAudit() : null',
      );
      // A missing report means no audit ran for this scenario; do not count it
      // as a clean pass with zero errors and a full score.
      if (!report) throw new Error(`Audit report missing for scenario ${sc.id}`);
      const pngPath = path.join(args.out, `${sc.id}.png`);
      await cdp.screenshot(pngPath);

      // Emit StageCut annotations.json for any detected defect bounding boxes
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
            path.join(args.out, `${sc.id}.annotations.json`),
            JSON.stringify(
              {
                caption: `${sc.label} — Score ${report.metrics.score}/100 (${report.counts.error} errors, ${report.counts.warn} warns)`,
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
    const bundle = {
      generatedAt: new Date().toISOString(),
      targetUrl,
      viewport: { width: args.width, height: args.height },
      overallScore:
        results.length > 0
          ? Math.round(
              results.reduce((acc, r) => acc + (r.score ?? 100), 0) / results.length,
            )
          : 0,
      totalErrors,
      pageErrors,
      scenarios: results,
      telemetry,
    };

    const bundlePath = path.join(args.out, 'audit-bundle.json');
    fs.writeFileSync(bundlePath, JSON.stringify(bundle, null, 2));
    console.log(
      JSON.stringify(
        {
          bundlePath,
          overallScore: bundle.overallScore,
          totalErrors,
          pageErrorCount: pageErrors.length,
          scenarios: results.map((r) => ({
            scenario: r.scenario,
            score: r.score,
            counts: r.counts,
          })),
        },
        null,
        2,
      ),
    );

    if (pageErrors.length > 0 || (args.failOnError && totalErrors > 0)) {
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
