import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchHeadlessCdp } from '../lib/cdp-preview-harness.mjs';
import { startDeterministicE2eFixture } from '../lib/e2e-fixture-server.mjs';
import { isFatalConsoleError } from '../lib/chaos-explorer.mjs';

// Built UI + synthetic local service; no user profile, external Agent or credentials.
const fixture = await startDeterministicE2eFixture();
const other = 'ses_fixture_second';
fixture.state.sessions.push({ id: other, agent_id: 'voxy-lead', status: 'open', title: 'Second fixture chat', updated_at: new Date().toISOString() });
fixture.state.messagesBySession.set(other, []);
fixture.state.eventsBySession.set(other, []);
fixture.state.approvalsBySession.set(other, []);
const failures = [];
let browser;
try {
  browser = await launchHeadlessCdp({ width: 1440, height: 900,
    port: Number(process.env.COMPOSER_PREVIEW_PORT ?? 9433),
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-composer-preview-')),
    onException: exception => failures.push(exception?.text || String(exception)),
    onConsoleError: message => { if (isFatalConsoleError(message)) failures.push(message); },
  });
  const { cdp } = browser;
  const waitFor = async expression => {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (await cdp.evalJs(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error('Timed out: ' + expression);
  };
  const selector = '[data-testid="composer-input"]';
  const visible = selector => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.getBoundingClientRect().width > 0 && !el.closest('[inert], [aria-hidden="true"]'))`;
  const click = async selector => {
    const element = visible(selector);
    await waitFor(`Boolean(${element})`);
    await cdp.evalJs(`(() => { const el = ${element}; el.focus(); el.click(); })()`);
  };
  const composer = () => cdp.evalJs(`(${visible(selector)})?.value`);
  const active = 'window.__DCC_CONTRACT__?.snapshot?.()?.activeThreadId';
  const expectText = async text => {
    await waitFor(`(${visible(selector)})?.value === ${JSON.stringify(text)}`);
    assert.equal(await composer(), text);
  };
  const type = async text => {
    await click(selector);
    await cdp.send('Input.dispatchKeyEvent', { type:'keyDown', key:'a', code:'KeyA', modifiers:2, windowsVirtualKeyCode:65 });
    await cdp.send('Input.dispatchKeyEvent', { type:'keyUp', key:'a', code:'KeyA', modifiers:2, windowsVirtualKeyCode:65 });
    await cdp.send('Input.insertText', { text });
    await expectText(text);
  };
  const openSidebar = async () => {
    if (await cdp.evalJs(`Boolean(${visible('[data-testid="sidebar-new-chat"]')})`)) return;
    await click('[data-sidebar-toggle]');
    await waitFor(`Boolean(${visible('[data-testid="sidebar-new-chat"]')})`);
  };
  const selectThread = async id => {
    await openSidebar();
    await click(`button[data-testid="muse-history-thread"][data-session-id="${id}"], [data-testid="thread-row-${id}"] > button`);
    await waitFor(`${active} === ${JSON.stringify(id)}`);
  };
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('dcc_buddy_guidance_state_v1', JSON.stringify({ schemaVersion:1, onboardingStatus:'skipped', microTourCompleted:true,tutorialsEnabled:false,lastSeenShowcaseVersion:'0.1.99' }));
    localStorage.setItem('dcc_buddy_workbench_prefs_v2', JSON.stringify({ locale:'en-US' }));
  ` });
  await cdp.send('Page.navigate', { url: fixture.url });
  await waitFor(`Boolean(${active}) && Boolean(${visible(selector)})`);
  const personal = 'personal_voxy-lead';
  await openSidebar();
  await click('[data-testid="sidebar-main-chat"]');
  await waitFor(`${active} === ${JSON.stringify(personal)}`);
  await type('  old preset text  ');
  await click('[data-home-shortcut="inspect"]');
  const first = await composer();
  assert.ok(first?.length && !first.includes('old preset text'));
  await click('[data-home-shortcut="plan"]');
  const second = await composer();
  assert.ok(second?.length && second !== first && !second.includes(first));
  await click('[data-home-shortcut="plan"]');
  await expectText(second);
  assert.equal(await cdp.evalJs(`document.activeElement.matches(${JSON.stringify(selector)})`), true);
  assert.equal(fixture.state.runs.size, 0, 'Presets must not submit a turn');
  await type('  first draft\n');
  await selectThread(other);
  await expectText('');
  await type('second draft  ');
  await openSidebar();
  await click('[data-testid="sidebar-main-chat"]');
  await waitFor(`${active} === ${JSON.stringify(personal)}`);
  await expectText('  first draft\n');
  await selectThread(other);
  await expectText('second draft  ');
  await openSidebar();
  await click('[data-testid="sidebar-main-chat"]');
  await expectText('  first draft\n');
  await selectThread(other);
  await expectText('second draft  ');
  assert.equal(fixture.state.runs.size, 0);
  assert.deepEqual(failures, []);
  console.log('PASS: built UI preset replacement, editable focus, no send, exact per-chat draft recovery after repeated navigation.');
} finally {
  browser?.close();
  await fixture.close();
}
