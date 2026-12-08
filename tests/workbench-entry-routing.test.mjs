import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { resolveWorkbenchEntrySurface } from '../src/platform/platformAdapter.ts';

const root = process.cwd();

test('defaults Tauri desktop shell directly to DCC Buddy Personal Studio (MainWorkbench) unless Gateway Center is explicitly selected', () => {
  assert.equal(
    resolveWorkbenchEntrySurface({ search: '', pathname: '/', isTauri: true, savedMode: null }),
    'personal',
  );
  assert.equal(
    resolveWorkbenchEntrySurface({ search: '', pathname: '/', isTauri: true, savedMode: 'personal' }),
    'personal',
  );
  assert.equal(
    resolveWorkbenchEntrySurface({ search: '', pathname: '/', isTauri: true, savedMode: 'gateway' }),
    'gateway',
  );
  assert.equal(
    resolveWorkbenchEntrySurface({
      search: '?workbench=gateway',
      pathname: '/',
      isTauri: true,
      savedMode: 'personal',
    }),
    'gateway',
  );
});

test('routes Mobile QR, 4G/5G Cloud Relay, Web HTTP, and DCC AuroraView dock directly to Personal Studio', () => {
  assert.equal(
    resolveWorkbenchEntrySurface({ search: '?mobile=1', pathname: '/', isTauri: false, savedMode: null }),
    'personal',
  );
  assert.equal(
    resolveWorkbenchEntrySurface({
      search: '?mobile=1',
      pathname: '/r/workstation-node-01/',
      isTauri: false,
      savedMode: 'gateway',
    }),
    'personal',
  );
  assert.equal(
    resolveWorkbenchEntrySurface({ search: '', pathname: '/', isTauri: false, savedMode: null }),
    'personal',
  );
  assert.equal(
    resolveWorkbenchEntrySurface({
      search: '?dccHost=maya&surface=auroraview',
      pathname: '/',
      isTauri: true,
      savedMode: 'gateway',
    }),
    'personal',
  );
  assert.equal(
    resolveWorkbenchEntrySurface({
      search: '?window=pet',
      pathname: '/',
      isTauri: true,
      savedMode: 'personal',
    }),
    'pet',
  );
});


test('packaged Tauri config and invoke handler wire frameless DCC Buddy workbench and pet window', async () => {
  const tauriConf = JSON.parse(
    await readFile(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'),
  );
  const mainWin = tauriConf.app.windows.find((w) => w.label === 'main');
  const petWin = tauriConf.app.windows.find((w) => w.label === 'pet');

  assert.ok(mainWin, 'main window must be declared');
  assert.equal(mainWin.title, 'DCC Buddy');
  assert.equal(mainWin.decorations, false);
  assert.equal(mainWin.backgroundColor, '#18181b');

  assert.ok(petWin, 'pet companion window must be declared');
  assert.equal(petWin.url, 'index.html?window=pet');
  assert.equal(petWin.transparent, true);
  assert.equal(petWin.alwaysOnTop, true);

  const rustMain = await readFile(path.join(root, 'src-tauri/src/main.rs'), 'utf8');
  for (const cmd of [
    'get_ecosystem_status',
    'start_ecosystem_service',
    'list_progressive_skills',
    'hydrate_skill',
    'emit_buddy_event',
    'trigger_p0_capture_gate',
    'toggle_pet_window',
    'get_browser_auth_status',
    'launch_shared_cdp_browser',
    'discover_live_dccs',
    'open_external_url',
  ]) {
    assert.ok(rustMain.includes(cmd), `src-tauri/src/main.rs must register ${cmd}`);
  }
});
