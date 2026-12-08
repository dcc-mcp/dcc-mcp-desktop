import assert from 'node:assert/strict';
import {fixtureOrigin} from './fixture-bundle.mjs';

// Pointer clicks must survive actual browser clipping, stacking and hit testing.
// Do not force clicks, dispatch synthetic events or inspect hidden state instead.
export async function verifyComposerControls(page, verified) {
  const button = name => page.getByRole('button', {name, exact:typeof name==='string'});
  const plusName = 'Select workspace or DCC artifact file…';
  await button(plusName).click();
  await button(/指定 DCC 软件环境/).click();
  const search = page.getByPlaceholder(/搜索.*款 DCC 软件/);
  await search.fill('Blender');
  await button(/^Blender/).waitFor();
  assert.equal(await button(/^Maya/).count(),0);
  await page.keyboard.press('Escape'); await search.waitFor({state:'hidden'});
  verified.set(plusName,'clicked: visible DCC submenu, searched Blender and dismissed');

  const appearance = page.getByTitle(/自定义对话框皮肤与字体/);
  const appearanceTitle = await appearance.getAttribute('title');
  await appearance.click();
  const minimal = button(/^Codex 极简无框/);
  await minimal.click();
  assert.equal(await page.locator('html').getAttribute('data-chat-skin'),'codex-minimal');
  const original = button(/^Antigravity 工坊/);
  if (!await original.isVisible()) await appearance.click();
  await original.click();
  assert.equal(await page.locator('html').getAttribute('data-chat-skin'),'antigravity-studio');
  await page.keyboard.press('Escape'); await original.waitFor({state:'hidden'});
  verified.set(appearanceTitle,'clicked: Codex Minimal applied and original skin restored');

  const model = page.getByTitle(/切换智能体后端/);
  const effort = page.getByTitle(/推理思考强度/);
  const modelBox = await model.boundingBox(), effortBox = await effort.boundingBox();
  assert.ok(modelBox && effortBox && modelBox.width>0 && effortBox.width>0);
  const xOverlap = Math.min(modelBox.x+modelBox.width,effortBox.x+effortBox.width)-Math.max(modelBox.x,effortBox.x);
  const yOverlap = Math.min(modelBox.y+modelBox.height,effortBox.y+effortBox.height)-Math.max(modelBox.y,effortBox.y);
  assert.ok(xOverlap<=0 || yOverlap<=0,`Model and effort controls overlap: ${JSON.stringify({modelBox,effortBox})}`);
  for (const control of [model,effort]) {
    assert.equal(await control.evaluate(el=>!el.disabled && el.tabIndex>=0),true);
    await control.focus(); assert.equal(await control.evaluate(el=>el===document.activeElement),true);
  }
  await model.click();
  const backendOption=button('Claude Code');
  await backendOption.waitFor(); await page.keyboard.press('Escape'); await backendOption.waitFor({state:'hidden'});
  await effort.click();
  const effortTitle=page.getByText('Reasoning Effort',{exact:true});
  await effortTitle.waitFor(); await page.keyboard.press('Escape'); await effortTitle.waitFor({state:'hidden'});
  for (const [loc,detail] of [[model,'provider/model picker opened without selecting a backend'],[effort,'effort picker opened without selecting an effort']]) {
    for (const label of [await loc.getAttribute('aria-label'),(await loc.innerText()).trim(),await loc.getAttribute('title')]) {
      if (label) verified.set(label,`clicked: ${detail}`);
    }
  }

  const zoom=button('放大');
  const dialog=page.getByRole('dialog',{name:'sample.svg',exact:true});
  const close=dialog.getByRole('button',{name:'Close',exact:true});
  for (const via of ['close','Escape']) {
    await zoom.click(); await dialog.waitFor();
    assert.equal(await dialog.locator('img').getAttribute('src'),`${fixtureOrigin}/fixtures/sample.svg`);
    assert.equal(await close.evaluate(el=>document.activeElement===el),true);
    if (via==='close') await close.click(); else await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.activeElement?.textContent?.trim()==='放大');
  }
  verified.set('放大','clicked twice: visible image dialog, native close and Escape restored focus');
  return {dccSubmenu:'searched Blender without selecting a DCC',skin:['antigravity-studio','codex-minimal','antigravity-studio'],
    modelAndEffort:{modelBox,effortBox,nonOverlapping:true,focusedAndOpenedBoth:true,changedBackend:false},
    imageZoom:{openedByPointer:true,filename:'sample.svg',dismissals:['close button','Escape'],focusReturned:true}};
}
