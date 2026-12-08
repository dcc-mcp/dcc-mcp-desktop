import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fixtureOrigin, installFixtureRoute } from './fixture-bundle.mjs';

// CDP, not a source-code inventory. The tree includes collapsed/offscreen but
// accessibility-exposed controls; absence does not establish global absence.
export async function controlInventory(page, verified) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Accessibility.enable');
    const {nodes} = await cdp.send('Accessibility.getFullAXTree');
    const roles = new Set(['button','combobox','textbox','link','tab','checkbox','switch']);
    return nodes.filter(n => !n.ignored && roles.has(n.role?.value)).map(n => {
      const name = String(n.name?.value || '');
      const checked = verified.get(name) || (n.role.value==='textbox' && name.includes('Voxy') ? 'typed: draft survived switching' : 'unknown: observed only; action not exercised');
      const coverage = checked.includes('fixture transport') ? 'fixtureCallback' : checked.startsWith('actionable') ? 'reachabilityOnly' : checked.startsWith('unknown') ? 'unknown' : 'uiAction';
      return {role:n.role.value, name, coverage, checked};
    });
  } finally { await cdp.detach(); }
}

export async function verifyOwnership(page, wide) {
  const button = name => page.getByRole('button',{name,exact:true});
  const station = page.locator('#workbench-workstation');
  const right = page.locator('#workbench-right-pane');
  const openStation = button('Open DCC workstation');
  const openRight = button('Open artifact panel');
  const profile = button('Voxy profile');
  assert.equal(await profile.count(),1,'There should be one localized profile owner');
  const mobileNav = page.getByRole('navigation',{name:'移动端主导航'});
  const nav = name => mobileNav.getByRole('button',{name,exact:true});
  const verified = new Map();
  await profile.click();
  assert.equal(await profile.getAttribute('aria-expanded'),'true');
  await page.locator('[aria-label="Personal Agent Right Sidebar"]').waitFor();
  await page.getByTitle('收起智能体侧边栏 (Esc)').click();
  await page.locator('[aria-label="Personal Agent Right Sidebar"]').waitFor({state:'detached'});
  assert.equal(await profile.getAttribute('aria-expanded'),'false');
  verified.set('Voxy profile','clicked: profile opened, own close restored chat');
  if (wide) {
    await openStation.click(); await station.waitFor();
    assert.equal(await openStation.count(),0);
    await button('收起网关侧边栏').click(); await station.waitFor({state:'detached'});
    await openRight.click(); await right.waitFor(); assert.equal(await openRight.count(),0);
    await page.getByTitle('Artifacts',{exact:true}).click();
    verified.set('Open DCC workstation','clicked: opened, own close restored chat opener');
    verified.set('Open artifact panel','clicked: opened, own close restored chat opener');
  } else {
    assert.equal(await openStation.count(),0); assert.equal(await openRight.count(),0);
    await nav('工作站').click(); await station.waitFor();
    assert.equal(await nav('工作站').getAttribute('aria-current'),'page');
    assert.equal(await button('收起网关侧边栏').count(),0);
    verified.set('工作站','clicked: dedicated workstation shown');
    await nav('产物·视口').click(); await right.waitFor();
    assert.equal(await nav('产物·视口').getAttribute('aria-current'),'page');
    assert.equal(await page.getByTitle('Collapse right pane').count(),0);
    verified.set('产物·视口','clicked: dedicated artifact viewer shown');
  }
  // Real product picker and iframe, same-origin static HTML and finite in-memory
  // JSON responses. No artifact has been published and no gateway was contacted.
  await page.frameLocator('iframe[title="Fixture artifact report"]').getByRole('heading',{name:'Fixture artifact report'}).waitFor();
  if (wide) await page.getByTitle('Collapse right pane').click();
  else { await nav('对话').click(); verified.set('对话','clicked: returned to chat'); }
  await right.waitFor({state:'detached'});
  return verified;
}

export async function compactPair(browser, files, name, viewport, evidence) {
  const context = await browser.newContext({viewport,locale:'zh-CN',reducedMotion:'reduce',
    deviceScaleFactor:1, serviceWorkers:'block',acceptDownloads:false});
  try {
    const { unexpected } = await installFixtureRoute(context,files);
    const page=await context.newPage(); page.setDefaultTimeout(7000);
    const errors=[]; page.on('pageerror',e=>errors.push(e.message));
    await page.goto(`${fixtureOrigin}/?compact=1`);
    const chooser=page.getByRole('combobox',{name:'对话视图',exact:true});
    const answer=page.getByText('示例检查已完成。清单与预期一致；接下来可以复查导出结果。',{exact:true});
    await chooser.waitFor(); await answer.waitFor();
    assert.equal(await chooser.locator('option[value="coding"]').textContent(),'编码');
    const draft=page.locator('textarea:visible'); await draft.fill('测试草稿：保留当前设置。');
    await page.getByTestId('simple-progress').waitFor();
    await page.getByRole('button',{name:'停止当前 CueMesh 运行 (Cancel Run)',exact:true}).click({trial:true});
    await chooser.focus();
    if (evidence) await page.screenshot({path:resolve(evidence,`${name}-simple.png`),animations:'disabled'});
    await chooser.press('ArrowDown'); await chooser.press('Escape');
    await page.getByTestId('coding-progress').waitFor(); await answer.waitFor();
    assert.equal(await draft.inputValue(),'测试草稿：保留当前设置。');
    assert.equal(await chooser.inputValue(),'coding');
    await draft.focus();
    if (evidence) await page.screenshot({path:resolve(evidence,`${name}-coding.png`),animations:'disabled'});
    assert.deepEqual(errors,[]); assert.deepEqual(unexpected,[]);
    return {locale:'zh-CN', fixture:'text-only + active followup', samePage:true, screenshots:evidence?[`${name}-simple.png`,`${name}-coding.png`]:[]};
  } finally {await context.close();}
}

export async function verifyDrawersAndDock(browser,files) {
  const viewport={width:900,height:900};
  const context=await browser.newContext({viewport,locale:'en-US',serviceWorkers:'block',reducedMotion:'reduce'});
  try {
    const {unexpected}=await installFixtureRoute(context,files);
    const page=await context.newPage(); page.setDefaultTimeout(7000);
    const errors=[]; page.on('pageerror',e=>errors.push(e.message));
    await page.goto(`${fixtureOrigin}/?idle=1`);
    const drawerFocus=[];
    for(const id of ['workbench-workstation','workbench-right-pane']) {
      const opener=page.locator(`button[aria-controls="${id}"]`);
      await opener.focus(); await opener.press('Enter');
      await page.waitForFunction(id => document.activeElement?.matches(`#${id} [data-panel-close]`),id);
      await page.keyboard.press('Escape');
      await page.locator(`#${id}`).waitFor({state:'detached'});
      await page.waitForFunction(id => document.activeElement?.matches(`button[aria-controls="${id}"]`),id);
      drawerFocus.push({id,open:'Enter',initialFocus:'own close',close:'Escape',finalFocus:'original opener'});
    }
    await page.goto(`${fixtureOrigin}/?surface=dcc-dock&dcc=blender&idle=1`);
    const select=page.getByRole('combobox',{name:'Conversation view',exact:true});
    await select.waitFor();
    assert.equal(await page.getByRole('button',{name:'Open DCC workstation',exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'Open artifact panel',exact:true}).count(),0);
    await select.selectOption('coding'); await page.getByTestId('public-activity').waitFor();
    assert.deepEqual(errors,[]); assert.deepEqual(unexpected,[]);
    return {viewport,drawerFocus,dock:'browser dock layout only; Coding selectable, no duplicate desktop panel openers; native plugin untested'};
  } finally {await context.close();}
}
