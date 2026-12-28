import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { setImmediate as flush } from 'node:timers/promises';
import esbuild from 'esbuild';

// A fresh store and private in-memory browser storage for every simulated restart.
// No native shell, network, installer, or ambient browser globals in this context.
const { outputFiles } = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/services/desktopUpdater.ts', import.meta.url))],
  bundle: true, write: false, format: 'cjs', platform: 'browser',
  define: { 'process.env.NODE_ENV': '"production"' },
  external: ['@tauri-apps/api/core', '@tauri-apps/api/event'],
});

const bundledVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const CHECK = 'check_desktop_app_update';
const INSTALL = 'install_desktop_app_update';
function release(channel, version = '2.0.0') {
  return { channel, available: true, availableVersion: version, currentVersion: '1.0.0',
    noReleasePublished: false, notes: `Notes ${version}`, notesI18n: { 'ja-JP': `更新 ${version}` } };
}
function session(storage = new Map(), check = (channel) => release(channel), clock) {
  const module = { exports: {} };
  runInNewContext(outputFiles[0].text, {
    module, exports: module.exports, window: { ...clock, localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    } },
  });
  const api = module.exports;
  const calls = [];
  api.__setUpdaterInvokeForTests(async (cmd, args) => {
    calls.push({ cmd, ...args });
    if (cmd === CHECK) return check(args.channel);
    if (cmd === INSTALL) return { installed: true, version: args.expectedVersion, restarting: false };
    throw new Error(`Unexpected command: ${cmd}`);
  });
  return { api, get: api.useDesktopUpdaterStore.getState, calls,
    start: () => api.attachDesktopUpdateSchedule(clock) };
}

test('fresh installs check by default; silent install requires an explicitly stored true', () => {
  for (const [raw, expected] of [[null, false], ['invalid', false], ['false', false], ['true', true]]) {
    const storage = new Map(raw == null ? [] : [['dcc_desktop_auto_update', raw]]);
    const { get } = session(storage);
    assert.equal(get().autoUpdateEnabled, expected);
    assert.equal(get().autoCheckEnabled, true);
    assert.equal(get().currentVersion, bundledVersion);
    // Loading a legacy/default policy must not write an opt-in back to storage.
    assert.equal(storage.get('dcc_desktop_auto_update'), raw ?? undefined);
    get().setAutoCheckEnabled(false);
    get().setAutoUpdateEnabled(!expected);
    get().setCheckIntervalMinutes(15);
    const reopened = session(storage).get();
    assert.equal(reopened.autoCheckEnabled, false);
    assert.equal(reopened.autoUpdateEnabled, !expected);
    assert.equal(reopened.checkIntervalMinutes, 15);
  }
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { resolve, reject, promise };
}

test('manual mode requires Check now, then an explicit install of the checked channel and version', async () => {
  const { get, calls } = session();
  get().setAutoCheckEnabled(false);
  get().setAutoUpdateEnabled(true);
  await get().installUpdate(); // no target yet
  await get().setChannel('nightly');
  assert.deepEqual(calls, []);
  await get().checkForUpdate();
  assert.deepEqual(calls.map(c => c.cmd), [CHECK]);
  assert.equal(get().notesI18n['ja-JP'], '更新 2.0.0');
  await Promise.all([get().installUpdate({ restartAfterInstall: false }), get().installUpdate()]);
  assert.deepEqual(calls.slice(1), [{ cmd: INSTALL, channel: 'nightly', expectedVersion: '2.0.0', restartAfterInstall: false }]);
  assert.equal(get().phase, 'ready');
});

test('concurrent checks share a transport request; a manual check never inherits permission to install', async () => {
  for (const manualFirst of [false, true]) {
    const result = deferred();
    const { get, calls } = session(new Map([['dcc_desktop_auto_update', 'true']]), () => result.promise);
    const manual = () => get().checkForUpdate();
    const automatic = () => get().checkForUpdate({ silentAutoInstall: true });
    const checks = manualFirst ? [manual(), automatic()] : [automatic(), manual()];
    await flush();
    assert.deepEqual(calls.map(c => c.cmd), [CHECK]);
    result.resolve(release('stable'));
    await Promise.all(checks);
    assert.deepEqual(calls.map(c => c.cmd), [CHECK]);
    assert.equal(get().phase, 'available');
  }
});

test('a channel switch clears details immediately, serializes requests and ignores stale success or failure', async () => {
  for (const rejected of [false, true]) {
    const old = deferred(), latest = deferred();
    let n = 0;
    const { get, calls } = session(new Map(), () => n++ === 0 ? release('stable') : n === 2 ? old.promise : latest.promise);
    await get().checkForUpdate();
    assert.equal(get().notesI18n['ja-JP'], '更新 2.0.0');
    const stale = get().checkForUpdate();
    await flush();
    const switched = get().setChannel('nightly', true);
    const duplicate = get().checkForUpdate();
    for (const key of ['notes', 'notesI18n', 'pubDate', 'availableVersion']) assert.equal(get()[key], null);
    await flush();
    assert.deepEqual(calls.map(c => c.channel), ['stable', 'stable']);
    rejected ? old.reject(new Error('stale')) : old.resolve(release('stable', '3.0.0'));
    await stale;
    await flush();
    assert.equal(get().availableVersion, null);
    assert.equal(get().errorMessage, null);
    assert.deepEqual(calls.map(c => c.channel), ['stable', 'stable', 'nightly']);
    latest.resolve({ ...release('nightly', '4.0.0-beta'), notesI18n: undefined });
    await Promise.all([switched, duplicate]);
    assert.equal(get().availableVersion, '4.0.0-beta');
    assert.equal(get().notes, 'Notes 4.0.0-beta');
    assert.equal(get().notesI18n, null);
  }
});

// Node's private fake clock drives only the injected scheduler. Native detection
// remains untouched; the browser entrypoint still refuses this non-Tauri environment.
function clockFor(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return { setTimeout, clearTimeout,
    async advance(ms) { t.mock.timers.tick(ms); await flush(); } };
}
const MIN = 60_000;

test('a rejected or wrong installer receipt cannot show ready and a retry must be rechecked', async () => {
  for (const receipt of [{ installed: false, version: '2.0.0' }, { installed: true, version: '1.9.0' }]) {
    const { get, api } = session();
    let installs = 0;
    api.__setUpdaterInvokeForTests(async (cmd) => {
      if (cmd === CHECK) return release('stable');
      if (cmd === INSTALL) return ++installs === 1 ? receipt : { installed: true, version: '2.0.0' };
      throw new Error('unexpected operation');
    });
    await get().checkForUpdate();
    await get().installUpdate();
    assert.equal(get().phase, 'error');
    await get().installUpdate();
    assert.equal(installs, 1);
    await get().checkForUpdate();
    await get().installUpdate();
    assert.equal(get().phase, 'ready');
  }
});

test('Windows checks the bundled image before download and holds the reservation until on_before_exit', () => {
  const native = readFileSync(new URL('../src-tauri/src/app_updater.rs', import.meta.url), 'utf8');
  const builder = native.slice(native.indexOf('fn build_channel_updater('),
    native.indexOf('async fn check_channel('));
  assert.ok(
    builder.indexOf('cleanup_before_exit()') < builder.indexOf('cua_reservation_slot.release()'),
    'Reservation must be released in on_before_exit after cleanup_before_exit',
  );
  const install = native.slice(native.indexOf('pub async fn install_desktop_app_update('),
    native.indexOf('pub fn prepare_for_desktop_update('));
  const steps = [
    'require_previewed_version(',
    'drop(resident::reserve_bundled_cua()?);',
    '.download(',
    'cua_reservation_slot.store(resident::reserve_bundled_cua()?);',
    'write_update_handoff_marker(',
    'phase: "installing"',
    'spawn_windows_post_update_relaunch_helper(',
    'shutdown_managed_subsystems(&app)',
    'update.install(verified_bytes)',
  ];
  let previous = -1;
  for (const step of steps) {
    const index = install.indexOf(step);
    assert.ok(index > previous, 'Out of order or missing step: ' + step);
    previous = index;
  }
  assert.equal(
    install.includes('drop(cua_reservation'),
    false,
    'Reservation must not be dropped before update.install runs verify and extract',
  );
});

test('blocked native preflight keeps the release and requires a manual recheck before retry', async () => {
  const { api, get } = session(new Map([['dcc_desktop_auto_update', 'true']]));
  const events = [];
  api.__setUpdaterInvokeForTests(async (cmd, args) => {
    events.push(cmd);
    if (cmd === CHECK) return release('stable');
    if (cmd === INSTALL && events.length === 2) return Promise.reject('DCC_BUDDY_CUA_BUSY');
    if (cmd === INSTALL) return { installed: true, version: args.expectedVersion };
    throw new Error('unexpected operation');
  });
  await get().checkForUpdate({ silentAutoInstall: true });
  assert.equal(get().phase, 'error');
  assert.equal(get().errorMessage, 'DCC_BUDDY_CUA_BUSY');
  assert.equal(get().availableVersion, '2.0.0');
  await get().checkForUpdate({ silentAutoInstall: true });
  await get().installUpdate();
  assert.deepEqual(events, [CHECK, INSTALL]);
  await get().checkForUpdate({ silentAutoInstall: false });
  assert.equal(get().phase, 'available');
  assert.equal(get().errorMessage, null);
  await get().installUpdate();
  assert.equal(get().phase, 'ready');
  assert.deepEqual(events, [CHECK, INSTALL, CHECK, INSTALL]);
});

test('an unreadable restart record blocks automatic installation but permits manual recovery', async () => {
  const { get, api } = session(new Map([['dcc_desktop_auto_update', 'true']]));
  const calls = [];
  api.__setUpdaterInvokeForTests(async (cmd) => {
    calls.push(cmd);
    if (cmd === 'consume_post_update_handoff') throw new Error('invalid record');
    return cmd === CHECK ? release('stable') : { installed: true, version: '2.0.0' };
  });
  await api.consumePostUpdateHandoff();
  await get().checkForUpdate({ silentAutoInstall: true });
  assert.equal(get().phase, 'error');
  assert.deepEqual(calls, ['consume_post_update_handoff']);
  await get().checkForUpdate();
  await get().installUpdate();
  assert.deepEqual(calls, ['consume_post_update_handoff', CHECK, INSTALL]);
});

test('returning to the old desktop build stops silent retries even after a manual check', async () => {
  const { get, api } = session();
  const calls = [];
  api.__setUpdaterInvokeForTests(async (cmd) => {
    calls.push(cmd);
    if (cmd === 'consume_post_update_handoff') return { fromVersion: bundledVersion, toVersion: '99.0.0' };
    return release('stable');
  });
  assert.equal(await api.consumePostUpdateHandoff(), null);
  assert.equal(get().phase, 'error');
  await get().checkForUpdate({ silentAutoInstall: true });
  assert.deepEqual(calls, ['consume_post_update_handoff']);
  api.__setUpdaterInvokeForTests(async () => { throw new Error('offline'); });
  await get().checkForUpdate();
  assert.equal(get().phase, 'error');
  api.__setUpdaterInvokeForTests(async (cmd) => { calls.push(cmd); return release('stable'); });
  await get().checkForUpdate({ silentAutoInstall: true });
  assert.deepEqual(calls, ['consume_post_update_handoff']);
  await get().checkForUpdate();
  assert.equal(get().phase, 'available');
  await get().checkForUpdate({ silentAutoInstall: true });
  assert.deepEqual(calls, ['consume_post_update_handoff', CHECK]);
});

test('daemons share a timer; changes take effect live and unmounts release only their own lease', async (t) => {
  const clock = clockFor(t);
  const { get, start, calls, api } = session(new Map(), undefined, clock);
  const noNativeDaemon = api.startDesktopAutoUpdateDaemon();
  await clock.advance(2 * 60 * MIN);
  noNativeDaemon();
  assert.equal(calls.length, 0);

  const stopFirst = start(), stopSecond = start();
  stopFirst(); stopFirst();
  await clock.advance(1499);
  assert.equal(calls.length, 0);
  await clock.advance(1);
  assert.deepEqual(calls.map(c => c.cmd), [CHECK]);
  get().setCheckIntervalMinutes(15);
  await clock.advance(15 * MIN - 1);
  assert.equal(calls.length, 1);
  await clock.advance(1);
  assert.deepEqual(calls.map(c => c.cmd), [CHECK, CHECK]);
  get().setCheckIntervalMinutes(30);
  await clock.advance(15 * MIN);
  assert.equal(calls.length, 2);
  await clock.advance(15 * MIN);
  assert.equal(calls.length, 3);
  stopSecond();
  await clock.advance(2 * 60 * MIN);
  assert.equal(calls.length, 3);
});

test('manual-only survives restart and disabling checks cancels a pending startup check', async (t) => {
  const clock = clockFor(t), storage = new Map();
  const before = session(storage, undefined, clock);
  const stop = before.start();
  await clock.advance(1499);
  before.get().setAutoCheckEnabled(false);
  await clock.advance(2 * 60 * MIN);
  assert.equal(before.calls.length, 0);
  stop();
  const { get, start, calls } = session(storage, undefined, clock);
  const stopAgain = start();
  get().setCheckIntervalMinutes(5);
  await clock.advance(2 * 60 * MIN);
  assert.equal(calls.length, 0);
  await get().checkForUpdate();
  assert.deepEqual(calls.map(c => c.cmd), [CHECK]);
  get().setAutoCheckEnabled(true);
  await clock.advance(6000);
  assert.deepEqual(calls.map(c => c.cmd), [CHECK, CHECK]);
  await clock.advance(5 * MIN);
  assert.deepEqual(calls.map(c => c.cmd), [CHECK, CHECK, CHECK]);
  stopAgain();
});

test('scheduled checks install the exact release only after opt-in; later manual checks still do not', async (t) => {
  const clock = clockFor(t);
  const { get, start, calls } = session(new Map(), undefined, clock);
  get().setCheckIntervalMinutes(5);
  const stop = start();
  await clock.advance(6000);
  assert.deepEqual(calls.map(c => c.cmd), [CHECK]);
  get().setAutoUpdateEnabled(true);
  await clock.advance(5 * MIN);
  assert.deepEqual(calls.map(c => c.cmd), [CHECK, CHECK, INSTALL]);
  assert.deepEqual(calls.at(-1), { cmd: INSTALL, channel: 'stable', expectedVersion: '2.0.0', restartAfterInstall: true });
  assert.equal(get().phase, 'ready');
  await get().checkForUpdate();
  assert.deepEqual(calls.map(c => c.cmd), [CHECK, CHECK, INSTALL, CHECK]);
  stop();
});

test('a bridge requirement blocks both silent and manual installation of the selected release', async () => {
  const { get, calls } = session(new Map(), (channel) => ({
    ...release(channel), directUpgradeSupported: false, bridgeRequiredVersion: '1.5.0',
  }));
  get().setAutoUpdateEnabled(true);
  await get().checkForUpdate({ silentAutoInstall: true });
  assert.equal(get().phase, 'available');
  assert.equal(get().bridgeRequiredVersion, '1.5.0');
  await get().installUpdate();
  assert.equal(get().phase, 'error');
  assert.deepEqual(calls.map(c => c.cmd), [CHECK]);
});

test('changes during a slow background check cannot grant or revive install consent', async (t) => {
  const clock = clockFor(t);
  for (const policy of ['disable checks', 'disable installs', 'late opt-in', 'last unmount']) {
    const result = deferred();
    const { start, calls, get } = session(new Map(), () => result.promise, clock);
    if (policy !== 'late opt-in') get().setAutoUpdateEnabled(true);
    get().setCheckIntervalMinutes(5);
    const stop = start();
    await clock.advance(6000);
    await clock.advance(5 * MIN); // scheduling a second tick cannot duplicate the request
    assert.deepEqual(calls.map(c => c.cmd), [CHECK]);
    if (policy === 'disable checks') {
      get().setAutoCheckEnabled(false);
      get().setAutoCheckEnabled(true);
    } else if (policy === 'last unmount') stop();
    else {
      if (policy === 'disable installs') get().setAutoUpdateEnabled(false);
      get().setAutoUpdateEnabled(true);
    }
    result.resolve(release('stable'));
    await flush();
    assert.deepEqual(calls.map(c => c.cmd), [CHECK], policy);
    assert.equal(get().phase, 'available', policy);
    stop();
  }
});

test('revoking consent after a result, but before native dispatch, cancels the install', async () => {
  const { api, calls, get } = session(new Map([['dcc_desktop_auto_update', 'true']]));
  const unsubscribe = api.useDesktopUpdaterStore.subscribe(state => {
    if (state.phase === 'downloading' && state.autoCheckEnabled) state.setAutoCheckEnabled(false);
  });
  await get().checkForUpdate({ silentAutoInstall: true });
  unsubscribe();
  assert.deepEqual(calls.map(c => c.cmd), [CHECK]);
  assert.equal(get().phase, 'available');
  assert.equal(get().availableVersion, '2.0.0');
});

test('non-actionable results and errors never reuse a previous release or its translations', async () => {
  for (const [phase, next] of [
    ['current', { ...release('stable'), available: false }],
    ['no-release', { ...release('stable'), noReleasePublished: true }],
    ['error', { ...release('stable'), error: 'offline' }],
    ['error', release('nightly')],
  ]) {
    let result = release('stable');
    const { get, calls } = session(new Map(), () => result);
    await get().checkForUpdate();
    assert.equal(get().notesI18n['ja-JP'], '更新 2.0.0');
    result = next;
    await get().checkForUpdate();
    assert.equal(get().phase, phase);
    for (const key of ['availableVersion', 'notes', 'notesI18n', 'pubDate']) assert.equal(get()[key], null);
    await get().installUpdate();
    assert.deepEqual(calls.map(c => c.cmd), [CHECK, CHECK]);
  }
});

test('switching away and back does not revive an earlier same-channel response', async () => {
  const old = deferred();
  const { get, calls } = session(new Map([['dcc_desktop_auto_update', 'true']]), () => old.promise);
  const stale = get().checkForUpdate({ silentAutoInstall: true });
  await flush();
  await get().setChannel('nightly', false);
  await get().setChannel('stable', false);
  old.resolve(release('stable'));
  await stale;
  assert.equal(get().phase, 'idle');
  assert.equal(get().notesI18n, null);
  assert.deepEqual(calls.map(c => c.cmd), [CHECK]);
});

test('disabling background checks before a queued request dispatches makes no transport call', async () => {
  const { api, calls, get } = session(new Map([['dcc_desktop_auto_update', 'true']]));
  const unsubscribe = api.useDesktopUpdaterStore.subscribe(state => {
    if (state.phase === 'checking' && state.autoCheckEnabled) state.setAutoCheckEnabled(false);
  });
  await get().checkForUpdate({ silentAutoInstall: true });
  unsubscribe();
  assert.equal(get().autoCheckEnabled, false);
  assert.deepEqual(calls, []);
  assert.equal(get().phase, 'idle');
});

test('skipVersion persists across restarts and suppresses only the skipped version indicator', async () => {
  const storage = new Map();
  const first = session(storage, (ch) => release(ch, '2.1.0'));
  await first.get().checkForUpdate();
  assert.equal(first.api.isDesktopUpdateIndicatorVisible(first.get()), true);

  first.get().openUpdateModal();
  assert.equal(first.get().updateModalOpen, true);
  first.get().skipVersion();
  assert.equal(first.get().skippedVersion, '2.1.0');
  assert.equal(first.get().updateModalOpen, false);
  assert.equal(first.api.isDesktopUpdateIndicatorVisible(first.get()), false);
  assert.equal(storage.get('dcc_desktop_skipped_version'), '2.1.0');

  // Simulated restart: same version stays suppressed, newer version re-prompts.
  const second = session(storage, (ch) => release(ch, '2.1.0'));
  await second.get().checkForUpdate();
  assert.equal(second.get().skippedVersion, '2.1.0');
  assert.equal(second.api.isDesktopUpdateIndicatorVisible(second.get()), false);

  const third = session(storage, (ch) => release(ch, '2.2.0'));
  await third.get().checkForUpdate();
  assert.equal(third.api.isDesktopUpdateIndicatorVisible(third.get()), true);

  // Error phase never surfaces the top indicator.
  assert.equal(
    third.api.isDesktopUpdateIndicatorVisible({
      phase: 'error',
      availableVersion: '2.2.0',
      bannerDismissedVersion: null,
      skippedVersion: null,
    }),
    false,
  );
});
