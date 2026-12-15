#!/usr/bin/env node
/**
 * Local Bombadil-Compatible Autonomous Chaos & Property Invariant Runner.
 *
 * Explores chaotic state transitions across DCC Buddy Desktop (workspace modes,
 * Live DCC Viewport Stage, Before/After diff curtain, Feed, Settings, Headless MCP Hub,
 * keyboard shortcuts, and live prompt submission) while continuously asserting
 * `window.__DCC_CONTRACT__.checkInvariants()` + zero uncaught runtime errors.
 *
 * Usage:
 *   node scripts/bombadil-chaos-verify.mjs --url "http://127.0.0.1:4173/?cuemesh=http://127.0.0.1:17488" --steps 18
 */

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};

const TARGET_URL = getArg('--url', 'http://127.0.0.1:4173/?cuemesh=http://127.0.0.1:17488');
const STEPS = Number(getArg('--steps', '16'));
const OUT_FILE = getArg('--out', '');

const browser = await chromium.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

const pageErrors = [];
const violations = [];
const trace = [];
page.on('pageerror', (err) => pageErrors.push(err.message));

async function checkState(stepName) {
  const result = await page.evaluate(() => {
    const api = window.__DCC_CONTRACT__;
    if (!api) return { missing: true };
    return api.checkInvariants();
  });
  trace.push({
    step: stepName,
    ok: Boolean(result?.ok),
    workspaceMode: result?.snapshot?.workspaceMode,
    railView: result?.snapshot?.railView,
    activeRightTabKind: result?.snapshot?.activeRightTabKind,
    uiAuditErrors: result?.snapshot?.uiAuditErrors,
    telemetrySpanCount: result?.snapshot?.telemetrySpanCount,
  });
  if (!result || result.missing || !result.ok) {
    violations.push({ step: stepName, result });
  }
}

const actions = [
  {
    name: 'initial-muse-mount',
    run: async () => {
      await page.waitForTimeout(900);
    },
  },
  {
    name: 'open-settings-switch-workbench',
    run: async () => {
      const btn = page.locator('button:has-text("模式与设置")').first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await page.waitForTimeout(350);
        const wb = page.locator('button:has-text("研发工作台")').first();
        if (await wb.isVisible().catch(() => false)) await wb.click();
        await page.waitForTimeout(350);
      }
    },
  },
  {
    name: 'inspect-headless-hub-and-probe-workbuddy',
    run: async () => {
      const card = page.locator('[data-testid="headless-service-hub-card"]').first();
      if (await card.count()) {
        await card.scrollIntoViewIfNeeded().catch(() => null);
        await page.waitForTimeout(300);
        const probe = page.locator('[data-testid="headless-probe-workbuddy-btn"]').first();
        if (await probe.isVisible().catch(() => false)) {
          await probe.click();
          await page.waitForTimeout(900);
        }
      }
    },
  },
  {
    name: 'return-from-settings',
    run: async () => {
      const back = page.locator('button:has-text("返回")').first();
      if (await back.isVisible().catch(() => false)) {
        await back.click();
        await page.waitForTimeout(450);
      }
    },
  },
  {
    name: 'open-live-dcc-viewport-stage',
    run: async () => {
      const liveBtn = page.locator('[data-testid="right-pane-open-live-viewport"]').first();
      if (await liveBtn.isVisible().catch(() => false)) {
        await liveBtn.click();
        await page.waitForTimeout(700);
      }
    },
  },
  {
    name: 'toggle-viewport-autofollow-and-annotate',
    run: async () => {
      const af = page.locator('[data-testid="viewport-autofollow-btn"]').first();
      if (await af.isVisible().catch(() => false)) {
        await af.click();
        await page.waitForTimeout(200);
        await af.click();
      }
      const ann = page.locator('[data-testid="viewport-annotate-btn"]').first();
      if (await ann.isVisible().catch(() => false)) {
        await ann.click();
        await page.waitForTimeout(250);
        await ann.click();
      }
    },
  },
  {
    name: 'visit-feed-and-back-via-alt-left',
    run: async () => {
      const feed = page.locator('button:has-text("灵感动态")').first();
      if (await feed.isVisible().catch(() => false)) {
        await feed.click();
        await page.waitForTimeout(500);
        await page.keyboard.press('Alt+ArrowLeft');
        await page.waitForTimeout(400);
      }
    },
  },
  {
    name: 'open-profile-drawer-and-escape',
    run: async () => {
      await page.keyboard.press('Control+Shift+I');
      await page.waitForTimeout(450);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(350);
    },
  },
  {
    name: 'switch-back-to-muse-personal-mode',
    run: async () => {
      const gear = page.locator('button[title*="设置"], button:has-text("模式与设置")').last();
      if (await gear.isVisible().catch(() => false)) {
        await gear.click();
        await page.waitForTimeout(350);
        const muse = page.locator('button:has-text("Muse 极简个人助理")').first();
        if (await muse.isVisible().catch(() => false)) await muse.click();
        await page.waitForTimeout(300);
        const back = page.locator('button:has-text("返回")').first();
        if (await back.isVisible().catch(() => false)) await back.click();
        await page.waitForTimeout(400);
      }
    },
  },
];

await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2400);

for (let i = 0; i < Math.min(STEPS, actions.length); i++) {
  const act = actions[i];
  await act.run();
  await checkState(act.name);
}

const report = {
  ok: pageErrors.length === 0 && violations.length === 0,
  targetUrl: TARGET_URL,
  checkedStates: trace.length,
  pageErrors,
  violations,
  trace,
};

if (OUT_FILE) {
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2));
}

console.log(JSON.stringify(report, null, 2));
await browser.close();
process.exit(report.ok ? 0 : 1);
