import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { buildFixture, fixtureOrigin, installFixtureRoute } from './fixture-bundle.mjs';

import { verifyComposerControls } from './composer-checks.mjs';
import { compactPair, controlInventory, verifyOwnership, verifyDrawersAndDock } from './surface-checks.mjs';

const require = createRequire(import.meta.url);
const pwPath = process.env.PLAYWRIGHT_PACKAGE_DIR || 'playwright';
const { chromium } = require(pwPath);
const evidence = process.env.WORKBENCH_EVIDENCE_DIR;
if (evidence) await mkdir(evidence, { recursive: true });
const files = await buildFixture();
const browser = await chromium.launch({ headless: true, chromiumSandbox: true,
  channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
const results = [];
const report = { engine: browser.version(), playwright: require(join(pwPath, 'package.json')).version,
  scope: 'Fixture-only Chromium/CDP, real personal workbench, no live backend or native shell',
  unknowns: ['native Tauri/WebView2 chrome', 'operator profile', 'real provider, gateway, permission enforcement, cancel acknowledgement, DCC execution or publication', 'controls not explicitly exercised in the inventory'], results };
try {
  const cdp = await browser.newBrowserCDPSession();
  const { product, protocolVersion, userAgent } = await cdp.send('Browser.getVersion');
  Object.assign(report, { product, protocolVersion, userAgent });
  await cdp.detach();
  for (const [name, viewport] of [['wide', {width: 1440, height: 1000}], ['narrow', {width: 390, height: 844}]]) {
    const context = await browser.newContext({ viewport, locale: 'en-US', serviceWorkers: 'block',
      reducedMotion: 'reduce', deviceScaleFactor: 1, acceptDownloads: false });
    try {
      const {unexpected,fixtureReads} = await installFixtureRoute(context, files);
      const page = await context.newPage();
      page.setDefaultTimeout(7_000);
      const errors = [];
      page.on('pageerror', e => { console.error(e.message); errors.push(e.message); });
      const select = page.getByRole('combobox', { name: 'Conversation view', exact: true });
      const simple = page.getByTestId('simple-progress');
      const coding = page.getByTestId('public-activity');
      const draft = page.locator('textarea:visible');
      const stop = page.getByTitle('Cancel active CueMesh run', { exact: true });
      const permission = page.getByTitle('Ask Approval', { exact: true });
      async function reachable(loc) {
        await loc.waitFor({ state: 'visible' });
        // Do not force; normal hit testing must succeed, not merely CSS visibility.
        await loc.click({ trial: true, timeout: 2500 });
        const box = await loc.boundingBox();
        assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 1 &&
          box.y + box.height <= viewport.height + 1, `control beyond viewport: ${JSON.stringify(box)}`);
      }
      async function mediaAndAnswer() {
        const answer = page.getByText('Fixture answer: the sample deliverables are ready.', {exact: true});
        await answer.waitFor();
        const link = page.getByRole('link', {name: 'Fixture artifact report'});
        assert.equal(await link.getAttribute('href'), `${fixtureOrigin}/fixtures/report.html`);
        await page.waitForFunction(() => {
          const img = document.querySelector('img[alt="Fixture image"]');
          const video = document.querySelector('video');
          return img?.complete && img.naturalWidth === 212 && video?.controls &&
            video.videoWidth === 128 && Number.isFinite(video.duration) && video.duration > 0;
        });
        // Check DOM textContent, not just the visible screenshot: closed/collapsed leaks count.
        assert.doesNotMatch(await page.locator('body').textContent(), /PRIVATE_(?:REASONING|LEGACY_STEP)_FIXTURE_NEVER_RENDER/);
      }
      async function capture(mode) {
        if (evidence) await page.screenshot({ path: resolve(evidence, `${name}-media-${mode}.png`), animations: 'disabled' });
      }
      await page.goto(`${fixtureOrigin}/`, { waitUntil: 'load' });
      await select.waitFor();
      assert.equal(await select.getAttribute('data-testid'), 'conversation-mode');
      assert.equal(await select.inputValue(), 'simple', 'Fresh profile default');
      assert.deepEqual(await select.locator('option').evaluateAll(opts => opts.map(o => o.value)), ['simple', 'coding']);
      await reachable(select);
      await mediaAndAnswer();
      await simple.waitFor(); assert.equal(await coding.count(), 0);
      await draft.fill('Unsaved fixture draft');
      await reachable(stop); await reachable(permission);
      const send = page.getByRole('button',{name:'并行发送',exact:true});
      const steer = page.getByRole('button',{name:'打断纠偏',exact:true});
      await reachable(send); await reachable(steer);
      const mediaIdentity = await page.locator('video').elementHandle();
      await simple.scrollIntoViewIfNeeded(); await capture('simple');
      // Switch via the native keyboard flow, preserving the production focus contract.
      await select.focus(); await select.press('ArrowDown'); await select.press('Enter');
      assert.equal(await select.inputValue(), 'coding');
      assert.equal(await select.evaluate(el => document.activeElement === el), true);
      assert.equal(await simple.count(), 0); await coding.first().waitFor();
      await mediaAndAnswer();
      assert.equal(await draft.inputValue(), 'Unsaved fixture draft');
      await reachable(stop); await reachable(permission);
      await reachable(send); await reachable(steer);
      assert.equal(await mediaIdentity.evaluate(node => node === document.querySelector('video')), true, 'Live video node must not remount during mode switch');
      await coding.first().scrollIntoViewIfNeeded(); await capture('coding');
      const activity = (await coding.allTextContents()).map(text => text.trim());
      assert.equal(activity.length,2);
      for (const token of ['Command','git','Exit 0','File changes','+3 / −1','Provider confirmed','codex','Completed']) assert.ok(activity[0].includes(token), `missing public detail ${token}`);
      assert.ok(activity[1].includes('Running')); assert.equal(await page.getByTestId('coding-progress').count(),1);
      const verified = await verifyOwnership(page, name==='wide');
      const pointerControls=await verifyComposerControls(page,verified);
      assert.equal(await draft.inputValue(),'Unsaved fixture draft');
      assert.equal(await select.inputValue(),'coding');
      for (const label of ['并行发送','打断纠偏','Ask Approval']) verified.set(label,'actionable with draft in both modes; not dispatched');
      verified.set('Conversation view','keyboard changed mode, focus and preference checked');
      await page.evaluate(() => { document.addEventListener('fixture:cancel', event=>{ document.body.dataset.fixtureCancel=event.detail; }, {once:true}); });
      await stop.click(); assert.equal(await page.locator('body').getAttribute('data-fixture-cancel'),'run-fixture-current');
      verified.set('Cancel active CueMesh run','clicked: exact active run ID reached fixture transport; backend not called');
      const controls = await controlInventory(page, verified);
      const coverage = {observedAXControls:controls.length,uiAction:0,fixtureCallback:0,reachabilityOnly:0,unknown:0};
      for (const control of controls) coverage[control.coverage]++;
      assert.equal(coverage.observedAXControls,coverage.uiAction+coverage.fixtureCallback+coverage.reachabilityOnly+coverage.unknown);
      await page.reload({waitUntil:'load'}); await select.waitFor();
      assert.equal(await select.inputValue(), 'coding', 'Remember Coding on reload');
      await select.selectOption('simple');
      await page.goto(`${fixtureOrigin}/?idle=1`); await select.waitFor();
      assert.equal(await select.inputValue(), 'simple', 'Remember Simple on reload');
      assert.equal(await simple.count(), 0, 'No active run means no progress indicator');
      assert.equal(await coding.count(), 0); await mediaAndAnswer();
      await page.goto(`${fixtureOrigin}/?error=1`); await select.waitFor();
      for (const mode of ['simple','coding']) {
        await select.selectOption(mode);
        const alert = page.getByRole('alert'); await alert.waitFor();
        assert.equal((await alert.textContent()).trim(),'Run failed. Try again, or check the run in the provider.');
        assert.doesNotMatch(await page.locator('body').textContent(),/PRIVATE_PROVIDER_ERROR_FIXTURE/);
      }
      assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
      results.push({name, viewport, defaultMode:'simple', persistedModes:['coding','simple'],
        draftPreserved:true, activeStopAndApproval:true, classifiedFailurePreserved:true, activity, coverage, controls, pointerControls,
        navigation: name === 'wide' ? ['chat → profile → chat','chat → workstation split → chat','chat → right split → fixture artifact → chat'] : ['chat → profile → chat','chat → dedicated workstation → dedicated artifacts → chat'],
        inventoryScope:'AX interactive nodes in active chat after closing secondary panels; deduplicated only by Chromium, not by label; untested nested states and native actions excluded.',
        ownership:Object.fromEntries(verified), fixtureReads:[...fixtureReads],
        compactEvidence:await compactPair(browser,files,name,viewport,evidence),
        mediaScreenshots:evidence?[`${name}-media-simple.png`,`${name}-media-coding.png`]:[],
        media:{imageWidth:212, playableVideoWidth:128, artifact:'fixture hyperlink and actual artifact panel iframe', sameVideoNode:true}, unexpectedRequests:unexpected, pageErrors:errors });
    } finally { await context.close(); }
  }
  report.intermediateViewport=await verifyDrawersAndDock(browser,files);
  if (evidence) await writeFile(resolve(evidence, 'verification.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} finally { await browser.close(); }
