import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchHeadlessCdp, startDistPreviewServer } from '../lib/cdp-preview-harness.mjs';

const outDir = path.resolve('.audit-output/chat-text-size');
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const server = await startDistPreviewServer();
const errors = [];
let session;

try {
  fs.mkdirSync(outDir, { recursive: true });
  session = await launchHeadlessCdp({
    width: 1360,
    height: 840,
    port: Number(process.env.CHAT_TEXT_SIZE_CDP_PORT ?? 9351),
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-chat-text-size-')),
    onException: details => errors.push(details?.exception?.description ?? details?.text),
  });
  const { cdp } = session;
  async function waitFor(expression) {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (await cdp.evalJs(expression)) return;
      await sleep(300);
    }
    throw new Error(`Timed out in fixture: ${expression}`);
  }
  async function click(selector) {
    await waitFor(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
    await cdp.evalJs(`document.querySelector(${JSON.stringify(selector)}).click()`);
  }
  const settingsButton = '[data-testid="sidebar-footer-settings-btn"], [data-testid="compact-rail-settings"]';
  async function showSettingsButton() {
    if (!await cdp.evalJs(`Boolean(document.querySelector(${JSON.stringify(settingsButton)}))`)) {
      await click('[data-sidebar-toggle]');
    }
    await waitFor(`Boolean(document.querySelector(${JSON.stringify(settingsButton)}))`);
  }
  async function openAppearance() {
    await showSettingsButton();
    await click(settingsButton);
    await click('[data-testid="settings-tab-appearance"]');
    await waitFor('Boolean(document.querySelector(\'[data-testid="chat-text-size-preview"]\'))');
  }
  async function returnToChat() {
    await click('button[title="返回对话"]');
    await waitFor('Boolean(document.querySelector(\'[data-testid="composer-input"]\'))');
    await sleep(400);
  }
  const composerMetrics = () => cdp.evalJs(`(() => {
    const body = document.body;
    const composer = document.querySelector('[data-testid="composer-input"]');
    const button = document.querySelector('.dcc-composer-toolbar button');
    return {
      root: getComputedStyle(body).fontSize,
      composer: getComputedStyle(composer).fontSize,
      font: getComputedStyle(composer).fontFamily,
      mode: composer.closest('[data-chat-text-size]')?.dataset.chatTextSize,
      paneWidth: composer.closest(".dcc-chat-pane").getBoundingClientRect().width,
      controlHeight: button.getBoundingClientRect().height,
      controlWidth: button.getBoundingClientRect().width,
    };
  })()`);
  const previewMetrics = () => cdp.evalJs(`(() => {
    const preview = document.querySelector('[data-testid="chat-text-size-preview"]');
    return {
      mode: preview.dataset.chatTextSize,
      heading: getComputedStyle(preview.querySelector('h3')).fontSize,
      body: getComputedStyle(preview.querySelector('p')).fontSize,
      root: getComputedStyle(document.body).fontSize,
      selected: document.querySelector('[data-testid^="chat-text-size-"][aria-pressed="true"]')?.dataset.testid,
      resetDisabled: document.querySelector('[data-testid="chat-text-size-reset"]').disabled,
    };
  })()`);

  await cdp.send('Page.navigate', { url: server.url });
  await waitFor('Boolean(document.querySelector(\'[data-testid="composer-input"]\'))');
  await showSettingsButton();
  await sleep(350);
  const baseline = await composerMetrics();
  assert.equal(baseline.mode, 'standard');
  assert.equal(baseline.composer, '14px');
  const report = { fixture: 'Built Desktop web preview with local mock CueMesh (not the native product)', baseline, modes: {} };

  for (const [mode, size, heading] of [['standard', '14px', '15px'], ['compact', '12px', '13px'], ['comfortable', '16px', '17px']]) {
    await openAppearance();
    await click(`[data-testid="chat-text-size-${mode}"]`);
    await waitFor(`document.querySelector('[data-testid="chat-text-size-preview"]').dataset.chatTextSize === '${mode}'`);
    const preview = await previewMetrics();
    assert.equal(preview.body, size);
    assert.equal(preview.heading, heading);
    assert.equal(preview.selected, `chat-text-size-${mode}`);
    assert.equal(preview.resetDisabled, mode === 'standard');
    assert.equal(preview.root, baseline.root);
    await cdp.evalJs(`document.querySelector('[data-testid="chat-text-size-preview"]').parentElement.scrollIntoView({block:'center'})`);
    await sleep(300);
    await cdp.screenshot(path.join(outDir, `fixture-settings-${mode}.png`));
    await returnToChat();
    const composer = await composerMetrics();
    assert.equal(composer.mode, mode);
    assert.equal(composer.composer, size);
    assert.equal(composer.root, baseline.root);
    assert.equal(composer.font, baseline.font);
    const standardControl = report.modes.standard?.composer;
    if (standardControl) {
      assert.equal(composer.paneWidth, standardControl.paneWidth);
      assert.equal(composer.controlHeight, standardControl.controlHeight);
      assert.equal(composer.controlWidth, standardControl.controlWidth);
    }
    await cdp.screenshot(path.join(outDir, `fixture-chat-${mode}.png`));
    report.modes[mode] = { preview, composer };
  }

  await cdp.send('Page.reload', {});
  await waitFor('Boolean(document.querySelector(\'[data-testid="composer-input"]\'))');
  const reloaded = await composerMetrics();
  assert.equal(reloaded.mode, 'comfortable');
  assert.equal(reloaded.composer, '16px');
  await openAppearance();
  await click('[data-testid="chat-text-size-reset"]');
  await waitFor('document.querySelector(\'[data-testid="chat-text-size-preview"]\').dataset.chatTextSize === "standard"');
  assert.equal((await previewMetrics()).body, '14px');
  await returnToChat();
  assert.equal((await composerMetrics()).composer, '14px');
  await cdp.send('Page.reload', {});
  await waitFor('Boolean(document.querySelector(\'[data-testid="composer-input"]\'))');
  assert.equal((await composerMetrics()).mode, 'standard');
  report.persistenceAndReset = true;
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  session?.close();
  await server.close();
}
