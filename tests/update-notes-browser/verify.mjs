import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { bundleFixture, installRoutes, origin, root } from './sandbox.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE_DIR || 'playwright');
const evidence = process.env.UPDATE_NOTES_EVIDENCE_DIR;
if (evidence) await mkdir(evidence, { recursive: true });
process.chdir(root); // Tailwind resolves its content paths relative to the Desktop repository.
const files = await bundleFixture();
const browser = await chromium.launch({ headless: true, chromiumSandbox: true, channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
const report = { scope: 'Real DesktopUpdateCard, DesktopUpdateBanner, i18n and Zustand store. Read-only synthetic invoke transport. Not a native updater, release, download, install or restart test.', engine: browser.version(), scenarios: [] };
const fixtureText = {
  'en-US': 'Review queued changes before updating.', 'zh-CN': '更新前可先查看已排队的更改。', 'ja-JP': '更新前にキュー内の変更を確認できます。',
};
const shape = p => ({ card: p.getByTestId('desktop-update-card'), banner: p.getByTestId('desktop-update-banner'),
  open: p.getByRole('button', { name: 'Open fixture settings', exact: true }), hide: p.getByRole('button', { name: 'Hide fixture settings', exact: true }),
  language: p.getByRole('combobox', { name: 'Fixture language' }),
  commands: () => p.evaluate(() => window.__updateFixtureAudit),
});
const buttonClick = async loc => { await loc.waitFor({ state: 'visible' }); assert.equal(await loc.isEnabled(), true); await loc.click(); };
const expanded = (box, value) => box.getByTestId('release-notes-toggle').evaluate((el, v) => el.getAttribute('aria-expanded') === String(v), value);
async function toggle(box, desired, key = 'Enter') {
  const button = box.getByTestId('release-notes-toggle'); await button.waitFor({ state: 'visible' });
  assert.equal(await expanded(box, !desired), true); await button.focus(); await button.press(key);
  const body = box.getByTestId('release-notes-body'); await body.waitFor({ state: desired ? 'visible' : 'hidden' });
  assert.equal(await expanded(box, desired), true); assert.equal(await button.evaluate(el => el === document.activeElement), true);
  if (desired) assert.equal(await button.getAttribute('aria-controls'), await body.getAttribute('id'));
}
async function language(p, controls, code) {
  await controls.language.selectOption(code); await p.waitForFunction(v => document.documentElement.lang === v, code);
}
async function checkedSwitch(loc) {
  const state = await loc.getAttribute('aria-checked');
  if (state === 'true' || state === 'false') return state === 'true';
  return loc.isChecked();
}
async function notesMatch(surface, text, lang) {
  const body = surface.getByTestId('release-notes-body'); await body.waitFor();
  assert.ok((await body.innerText()).includes(text), `Missing note: ${text}`);
  assert.equal(await body.getAttribute('lang'), lang);
  // Synthetic metadata may contain Markdown and angle brackets, never active HTML/links/media.
  assert.equal(await body.locator('img,a,script,iframe,object,embed,video,form,input,button').count(), 0);
  return body;
}
async function checkResult(ui, version='0.1.4') {
  const before = await ui.commands(); await buttonClick(ui.card.getByTestId('check-now'));
  await ui.banner.waitFor({ state: 'visible' });
  const after = await ui.commands(); assert.equal(after.length, before.length + 1);
  assert.deepEqual(after.at(-1), { command: 'check_desktop_app_update', channel: 'stable' });
  for (const surface of [ui.banner, ui.card]) {
    assert.ok((await surface.innerText()).includes(version)); assert.equal(await surface.getByTestId('install-update').count(), 1);
  }
}
async function scenario(edition, fn) {
  const cx = await browser.newContext({ locale: 'en-US', viewport: { width: 1100, height: 1000 }, deviceScaleFactor: 1,
    reducedMotion: 'reduce', serviceWorkers: 'block', acceptDownloads: false });
  const blocked = await installRoutes(cx, files); const p = await cx.newPage(); p.setDefaultTimeout(5000);
  const errors = [], attempts = [], checks = []; p.on('pageerror', e => errors.push(e.message));
  p.on('request', req => { if (req.url().includes('notes-example.invalid')) attempts.push(req.url()); });
  // The app stylesheet optionally references a web font; CSP denies it. Watch specifically for note-supplied URLs as well as routing denials.
  await cx.addInitScript(() => { window.__notePolicyViolations = []; addEventListener('securitypolicyviolation', e => {
    if (e.blockedURI.includes('notes-example.invalid')) window.__notePolicyViolations.push(e.blockedURI);
  }); });
  const ui = shape(p); const item = { edition, checks, pageErrors: errors, deniedRequests: blocked, noteRequests: attempts };
  report.scenarios.push(item);
  try {
    await p.goto(`${origin}/?edition=${edition}`); await ui.open.waitFor();
    // No native shell identity exists, and none is synthesized to activate the test transport.
    assert.equal(await p.evaluate(() => '__TAURI_INTERNALS__' in window), false);
    await fn(p, ui, item);
    item.commands = await ui.commands(); assert.ok(item.commands.every(x => x.command === 'check_desktop_app_update'));
    assert.deepEqual(errors, []); assert.deepEqual(blocked, []); assert.deepEqual(attempts, []);
    assert.deepEqual(await p.evaluate(() => window.__notePolicyViolations), []);
    item.result = 'pass';
  } catch (e) {
    item.result = 'fail'; item.error = e.message; item.commands = await ui.commands().catch(() => []);
    if (evidence) await p.screenshot({ path: resolve(evidence, `failed-${edition}.png`) });
    throw e;
  } finally { await cx.close(); }
}
try {
  await scenario('translated', async (p, ui, item) => {
    await buttonClick(ui.open);
    const auto = ui.card.getByTestId('auto-check'), install = ui.card.getByTestId('auto-install'), interval = ui.card.getByTestId('check-interval');
    await auto.waitFor(); assert.equal(await checkedSwitch(auto), true); assert.equal(await checkedSwitch(install), false);
    assert.equal(await interval.inputValue(), '60');
    await interval.selectOption('15'); assert.equal(await interval.inputValue(), '15');
    await auto.focus(); await auto.press('Space'); assert.equal(await checkedSwitch(auto), false);
    assert.equal(await checkedSwitch(install), false); assert.deepEqual(await ui.commands(), []);
    await buttonClick(ui.hide); await buttonClick(ui.open); assert.deepEqual(await ui.commands(), []);
    await p.reload(); await buttonClick(ui.open); await auto.waitFor();
    assert.equal(await checkedSwitch(auto), false); assert.equal(await interval.inputValue(), '15'); assert.equal(await checkedSwitch(install), false);
    assert.deepEqual(await ui.commands(), []); item.checks.push('Manual-only and 15-minute preference survive unmount and reload; mounting card made zero checks.');
    await checkResult(ui); item.checks.push('Explicit Check now while off: exactly one fixture check; banner and settings show v0.1.4.');
    assert.equal(await expanded(ui.card, true), true); assert.equal(await expanded(ui.banner, false), true);
    await toggle(ui.banner, true); const ids = await Promise.all([ui.card, ui.banner].map(s => s.getByTestId('release-notes-body').getAttribute('id'))); assert.notEqual(...ids);
    item.locales = []; const checkLabels = new Set();
    for (const code of ['en-US', 'zh-CN', 'ja-JP']) {
      await language(p, ui, code);
      for (const surface of [ui.card,ui.banner]) {
        const body = await notesMatch(surface, fixtureText[code], code);
        assert.equal(await body.locator('strong').filter({hasText:'Fixture'}).count(), 1, 'Only the literal fixture label is bold');
        assert.ok(await body.locator('li').count() > 0, 'Simple list markup is rendered semantically');
        const display=await body.innerText(); assert.match(display,/Sample link/); assert.match(display,/Sample media/);
        assert.match(display,/<img src=/, 'HTML-looking release copy remains inert text');
        assert.match(await surface.innerText(), /0\.1\.4/); assert.equal(await surface.getByTestId('release-notes-fallback').count(),0);
      }
      assert.equal((await ui.commands()).length,1);
      const checkLabel=(await ui.card.getByTestId('check-now').innerText()).trim(); assert.ok(checkLabel); checkLabels.add(checkLabel);
      item.locales.push({ code, text: fixtureText[code], checkLabel, checkCount:1, card:await ui.card.ariaSnapshot(), banner:await ui.banner.ariaSnapshot() });
      if(evidence) await p.screenshot({path:resolve(evidence,`updater-${code}.png`),animations:'disabled',fullPage:true});
    }
    assert.equal(checkLabels.size,3,'Check-now label must follow all three app locales');
    await toggle(ui.banner,false,'Space'); await toggle(ui.card,false,'Space'); await toggle(ui.card,true);
    item.checks.push('English, Chinese and Japanese switch live on both surfaces; no new check; scoped IDs, keyboard disclosure and focus verified.');
    await buttonClick(auto); assert.equal(await checkedSwitch(auto),true); assert.equal(await checkedSwitch(install),false);
    await interval.selectOption('360'); item.commandsBeforeReload=await ui.commands(); await p.reload(); await buttonClick(ui.open);
    assert.equal(await checkedSwitch(auto),true); assert.equal(await checkedSwitch(install),false); assert.equal(await interval.inputValue(),'360');
    assert.deepEqual(await ui.commands(),[]); item.finalPreferences={autoCheck:await checkedSwitch(auto),autoInstall:await checkedSwitch(install),intervalMinutes:Number(await interval.inputValue())}; item.checks.push('Automatic checks and 360-minute interval persisted on reload without enabling automatic install.');
    item.manualCountBeforeReload=1;
  });
  for(const edition of ['english','legacy','empty']) await scenario(edition, async(p,ui,item)=>{
    await language(p,ui,'ja-JP'); await buttonClick(ui.open); await checkResult(ui);
    const toggleButton=ui.banner.getByTestId('release-notes-toggle');
    if (await toggleButton.count() && await expanded(ui.banner,false)) await toggle(ui.banner,true);
    for (const surface of [ui.card,ui.banner]) {
      if(edition==='english'){
        await notesMatch(surface,fixtureText['en-US'],'en-US');await surface.getByTestId('release-notes-fallback').waitFor();
      }else if(edition==='legacy'){
        await notesMatch(surface,'Legacy release summary.',null);
      }else{
        const body=surface.getByTestId('release-notes-body');await body.waitFor();assert.equal(await body.getAttribute('lang'),null);
        const text=(await body.innerText()).trim();assert.match(text,/[ぁ-ヿ]/,'Japanese localized empty-state message');
        assert.doesNotMatch(text,/Legacy|Fixture|queued changes/); item.emptyMessage=text;
      }
    }
    assert.equal((await ui.commands()).length,1); item.checks.push(`Japanese UI: ${edition} manifest behavior checked in both surfaces, no automatic install.`);
  });
  await scenario('maintained',async(p,ui,item)=>{
    await buttonClick(ui.open);await checkResult(ui,'0.1.3');await toggle(ui.banner,true);item.sources=[];
    for(const code of ['en-US','zh-CN','ja-JP']) {
      const path=`release-notes/0.1.3/${code}.md`; const raw=await readFile(resolve(root,path),'utf8');
      const list=raw.trim().split(/\r?\n/).filter(Boolean).map(line=>line.replace(/^\s*-\s*/,'').replace(/`/g,''));
      await language(p,ui,code);
      for(const box of [ui.card,ui.banner]) {
        const body=await notesMatch(box,list[0],code);assert.deepEqual(await body.locator('li').allInnerTexts(),list);
        assert.equal(await box.getByTestId('release-notes-fallback').count(),0);
      }
      item.sources.push({path,sha256:createHash('sha256').update(raw).digest('hex'),displayed:list});
      if(evidence)await p.screenshot({path:resolve(evidence,`candidate-0.1.3-${code}.png`),animations:'disabled',fullPage:true});
    }
    assert.equal((await ui.commands()).length,1);item.checks.push('Candidate-maintained release 0.1.3 notes shown in full for en-US/zh-CN/ja-JP on both surfaces with synthetic installed 0.1.2; not live release metadata.');
  });
  console.log(JSON.stringify(report.scenarios.map(({edition,checks,result})=>({edition,checks,result})),null,2));
} finally {
  if(evidence) await writeFile(resolve(evidence,'verification.json'),JSON.stringify(report,null,2)+'\n');
  await browser.close();
}
