import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchHeadlessCdp } from '../lib/cdp-preview-harness.mjs';
import { startDeterministicE2eFixture } from '../lib/e2e-fixture-server.mjs';

// Render the populated settings entry point against synthetic, read-only session data.
const fixture = await startDeterministicE2eFixture(process.env.SESSION_TREE_DIST || undefined);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-session-tree-preview-'));
const rows = ['codex', 'claude-code'].map((source, i) => ({
  id: `fixture-${i}`, external_id: `fixture-${i}`, source, icon_id: source,
  title: i ? 'Lighting follow-up fixture' : 'Scene polish fixture', preview: '',
  project_dir: '/fixture/workspace', space_name: 'Synthetic project', git_branch: 'feature/long-scene-polish-branch',
  updated_at: '2027-01-01T09:00:00Z', updated_epoch: 1798794000 + i, message_count: 2,
  file_path: '', can_native_resume: false, native_resume_mode: 'fork_only', resume_command: null,
}));
let browser;
try {
  browser = await launchHeadlessCdp({ width: 1440, height: 900,
    port: Number(process.env.SESSION_TREE_PREVIEW_PORT ?? 9641), userDataDir: temp });
  const { cdp } = browser;
  const waitFor = async expression => {
    for (let i = 0; i < 75; i++) {
      if (await cdp.evalJs(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 160));
    }
    throw new Error('Timed out: ' + expression);
  };
  const click = async selector => {
    const element = `document.querySelector(${JSON.stringify(selector)})`;
    await waitFor(`Boolean(${element})`);
    await cdp.evalJs(`${element}.click()`);
  };
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('dcc_buddy_guidance_state_v1', JSON.stringify({ schemaVersion:1,onboardingStatus:'skipped',microTourCompleted:true,tutorialsEnabled:false,lastSeenShowcaseVersion:'0.1.99' }));
    localStorage.setItem('dcc_buddy_workbench_prefs_v2', JSON.stringify({locale:'en-US',themePreference:'light'}));
    const originalFetch = window.fetch.bind(window);
    const rows = ${JSON.stringify(rows)};
    window.fetch = (input, init) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
      const base = '/api/v1/external-sessions';
      if (url.origin !== location.origin || !url.pathname.startsWith(base)) return originalFetch(input, init);
      if ((init?.method ?? 'GET') !== 'GET') throw new Error('Unexpected external write in read-only fixture');
      if (url.pathname === base) return Promise.resolve(Response.json({ generated_at:'2027-01-01T09:00:00Z', sessions:rows, counts:{codex:1,'claude-code':1}, truncated:false }));
      if (url.pathname === base + '/providers') return Promise.resolve(Response.json({providers:[]}));
      const row = rows.find(r => url.pathname === base+'/'+r.source+'/'+r.external_id);
      if (row) return Promise.resolve(Response.json({ mode:'full',session:row,messages:[] }));
      return Promise.resolve(Response.json({error:'unknown fixture route'}, {status:404}));
    };
  ` });
  await cdp.send('Page.navigate', { url: fixture.url });
  await waitFor(`Boolean(document.querySelector('[data-testid="composer-input"]'))`);
  await cdp.send('Input.dispatchKeyEvent', {type:'keyDown',key:',',code:'Comma',modifiers:2});
  await cdp.send('Input.dispatchKeyEvent', {type:'keyUp',key:',',code:'Comma',modifiers:2});
  await click('[data-testid="settings-tab-external-sessions"]');
  const tree = '[data-testid="settings-external-sessions-page"] .av-tree-root';
  await waitFor(`Boolean(document.querySelector('${tree} .av-tree-row-title'))`);
  // The tree animates background and border color. A committed is-active class is
  // not yet a painted selected state; sample after actual CSS transitions finish.
  // Never wait for a passing contrast value: missing/low-contrast styles must still fail.
  const settleRow = async selector => {
    await cdp.evalJs(`(async () => {
      const row = document.querySelector(${JSON.stringify(selector)});
      // Flush pending style, then allow the browser to create transition objects.
      getComputedStyle(row).borderColor;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const transitions = row.getAnimations().filter(animation => animation instanceof CSSTransition);
      await Promise.allSettled(transitions.map(animation => animation.finished));
      await new Promise(resolve => requestAnimationFrame(resolve));
    })()`);
  };
  const readings = async (mode, selectedId) => {
    const result = await cdp.evalJs(`(() => {
      const root = document.querySelector(${JSON.stringify(tree)});
      const rgba = color => { const c = document.createElement('canvas').getContext('2d'); c.fillStyle = color; c.fillRect(0,0,1,1); const v = [...c.getImageData(0,0,1,1).data]; return [v[0],v[1],v[2],v[3]/255]; };
      const over = (fg,bg) => [0,1,2].map(i => fg[i]*fg[3] + bg[i]*(1-fg[3])).concat(1);
      const background = el => { const layers=[]; for(let e=el;e;e=e.parentElement) layers.push(rgba(getComputedStyle(e).backgroundColor));return layers.reverse().reduce((bg,c)=>over(c,bg),[255,255,255,1]); };
      const luminance = c => c.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
      const ratio = (a,b) => (Math.max(luminance(a),luminance(b))+.05)/(Math.min(luminance(a),luminance(b))+.05);
      const pairs = ['.av-tree-project-name','.av-tree-monogram','.av-tree-project-count','.av-tree-row-title','.av-tree-row-time','.av-tree-branch-tag'];
      const text = pairs.flatMap(sel=>[...root.querySelectorAll(sel)].map(el=>{ const bg=background(el);const fg=rgba(getComputedStyle(el).color);return {selector:sel,fg:getComputedStyle(el).color,bg:bg.slice(0,3),ratio:ratio(over(fg,bg),bg)}; }));
      const active=root.querySelector('.av-tree-row.is-active');
      const activeId=active?.closest('[data-testid^="agent-tree-node-"]')?.dataset.testid;
      const activeBorder=active?ratio(over(rgba(getComputedStyle(active).borderColor),background(active)),background(active.parentElement)):null;
      const focus=active?.querySelector('.av-tree-row-main');
      return { mode:document.documentElement.dataset.theme, text, activeBorder, activeId,
        focusOutline:getComputedStyle(focus).outlineColor, focusRatio:ratio(over(rgba(getComputedStyle(focus).outlineColor),background(focus)),background(focus)),
        focusWidth:getComputedStyle(focus).outlineWidth,
        providers:root.querySelectorAll('[data-external-icon]').length,overflow:root.scrollWidth-root.clientWidth };
    })()`);
    console.log(JSON.stringify(result));
    assert.equal(result.mode, mode);
    assert.equal(result.activeId, 'agent-tree-node-' + selectedId);
    assert.ok(result.text.length >= 9 && result.providers >= 4, 'Missing populated fixture content/provider marks');
    for (const row of result.text) assert.ok(row.ratio >= 4.5, `${mode} ${row.selector} contrast ${row.ratio}`);
    assert.ok(result.activeBorder >= 3, `${mode} selection border contrast ${result.activeBorder}`);
    assert.ok(result.focusRatio >= 3 && result.focusWidth === '2px', `${mode} visible focus contrast ${result.focusRatio}`);
    assert.ok(result.overflow <= 1, `${mode} tree overflows`);
  };
  for (const [mode, selectedId] of [['light','fixture-0'],['dark','fixture-1'],['light','fixture-0']]) {
    await click('[data-testid="settings-tab-appearance"]');
    await click(`[data-testid="settings-theme-${mode}"]`);
    await waitFor(`document.documentElement.dataset.theme === '${mode}'`);
    await click('[data-testid="settings-tab-external-sessions"]');
    await waitFor(`Boolean(document.querySelector('${tree} .av-tree-row-main'))`);
    const selectedRow = `${tree} [data-testid="agent-tree-node-${selectedId}"] > .av-tree-row`;
    const selectedButton = `${selectedRow} .av-tree-row-main`;
    await click(selectedButton);
    await waitFor(`Boolean(document.querySelector(${JSON.stringify(selectedRow + '.is-active')}))`);
    await cdp.evalJs(`document.querySelector(${JSON.stringify(selectedButton)}).focus()`);
    await waitFor(`Boolean(document.querySelector(${JSON.stringify(selectedButton + ':focus')}))`);
    await settleRow(selectedRow);
    await readings(mode, selectedId);
    const hoverRow = `${tree} .av-tree-row:not(.is-active)`;
    const point = await cdp.evalJs(`(() => {const r=document.querySelector(${JSON.stringify(hoverRow)}).getBoundingClientRect();return {x:(r.left+r.right)/2,y:(r.top+r.bottom)/2};})()`);
    await cdp.send('Input.dispatchMouseEvent', { type:'mouseMoved', ...point });
    await waitFor(`Boolean(document.querySelector(${JSON.stringify(hoverRow + ':hover')}))`);
    await settleRow(hoverRow);
    await readings(mode, selectedId);
    await cdp.send('Emulation.setDeviceMetricsOverride', {width:1080,height:720,deviceScaleFactor:1,mobile:false});
    await waitFor(`window.innerWidth === 1080`);
    await readings(mode, selectedId);
    await cdp.send('Emulation.setDeviceMetricsOverride', {width:1440,height:900,deviceScaleFactor:1,mobile:false});
    await waitFor(`window.innerWidth === 1440`);
  }
  assert.equal(fixture.state.runs.size, 0, 'Theme changes must not dispatch a run');
  console.log('PASS: populated cross-device settings tree contrast, selection, focus, provider marks and light/dark/light switch.');
} finally {
  browser?.close();
  await fixture.close();
}
