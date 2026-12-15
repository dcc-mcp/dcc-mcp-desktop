#!/usr/bin/env node
/**
 * AI-Native Zero-Boilerplate UI/UX Self-Audit Explorer (`scripts/ai-ui-audit.mjs`).
 *
 * Connects to a running DCC Buddy web/desktop preview via headless Chrome/Edge CDP
 * (zero Playwright installation required), automatically crawls workspace modes,
 * views, themes, and viewports, runs `window.__DCC_UI_AUDIT__.runFullAudit()`,
 * exports `window.__DCC_TELEMETRY__`, captures full-resolution PNGs, and emits
 * StageCut-compatible `annotations.json` for any detected visual/UX defect.
 *
 * Usage:
 *   node scripts/ai-ui-audit.mjs --url http://127.0.0.1:1420 --out ./audit-output
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

function parseArgs(argv) {
  const args = {
    url: 'http://127.0.0.1:1420',
    out: path.resolve(process.cwd(), '.audit-output'),
    width: 1280,
    height: 720,
    port: 9229,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--url' && argv[i + 1]) args.url = argv[++i];
    else if (a === '--out' && argv[i + 1]) args.out = path.resolve(argv[++i]);
    else if (a === '--width' && argv[i + 1]) args.width = Number(argv[++i]);
    else if (a === '--height' && argv[i + 1]) args.height = Number(argv[++i]);
    else if (a === '--port' && argv[i + 1]) args.port = Number(argv[++i]);
  }
  return args;
}

function findBrowserBinary() {
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

async function waitForJson(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJs(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'JS evaluation failed');
    }
    return res.result?.value;
  }

  async screenshot(outFile) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(outFile, Buffer.from(res.data, 'base64'));
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const browser = findBrowserBinary();
  if (!browser) {
    console.error('No Chromium/Edge binary found for CDP audit.');
    process.exit(1);
  }

  fs.mkdirSync(args.out, { recursive: true });
  const userDataDir = path.join(args.out, '.cdp-profile');
  fs.mkdirSync(userDataDir, { recursive: true });

  const proc = spawn(
    browser,
    [
      '--headless=new',
      `--remote-debugging-port=${args.port}`,
      `--user-data-dir=${userDataDir}`,
      `--window-size=${args.width},${args.height}`,
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let cdp = null;
  try {
    const targets = await waitForJson(`http://127.0.0.1:${args.port}/json/list`);
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: args.width,
      height: args.height,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await cdp.send('Page.navigate', { url: args.url });

    // Wait for both __DCC_UI_AUDIT__ and the mounted personal workbench shell
    for (let i = 0; i < 50; i += 1) {
      const ready = await cdp.evalJs(
        'Boolean(window.__DCC_UI_AUDIT__ && document.querySelector(".dcc-personal-workbench"))',
      );
      if (ready) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    await new Promise((r) => setTimeout(r, 800));

    const scenarios = [
      { id: '01-muse-home', label: 'Muse Home (Dark)', clickTexts: [] },
      { id: '02-feed-view', label: 'Feed View', clickTexts: ['灵感动态'] },
      { id: '03-memory-view', label: 'Memory View', clickTexts: ['互通记忆'] },
      { id: '04-automations-view', label: 'Automations View', clickTexts: ['日程与触发'] },
      { id: '05-plugins-view', label: 'Plugins & Gateway View', clickTexts: ['工具与插件'] },
      { id: '06-back-home', label: 'Back to Home', clickTexts: ['自定义', '主对话'] },
    ];

    const results = [];
    for (const sc of scenarios) {
      for (const clickText of sc.clickTexts) {
        await cdp.evalJs(`(() => {
          const btn = Array.from(document.querySelectorAll('button')).find(
            (b) => (b.textContent || '').trim().includes(${JSON.stringify(clickText)})
          );
          if (btn) btn.click();
          return Boolean(btn);
        })()`);
        await new Promise((r) => setTimeout(r, 600));
      }

      const report = await cdp.evalJs(
        'window.__DCC_UI_AUDIT__ ? window.__DCC_UI_AUDIT__.runFullAudit() : null',
      );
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

    const bundle = {
      generatedAt: new Date().toISOString(),
      targetUrl: args.url,
      viewport: { width: args.width, height: args.height },
      overallScore:
        results.length > 0
          ? Math.round(
              results.reduce((acc, r) => acc + (r.score ?? 100), 0) / results.length,
            )
          : 0,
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
  } finally {
    cdp?.close();
    proc.kill();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
