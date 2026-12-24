// Opt in with DCC_TEST_BLENDER (absolute executable) and DCC_TEST_BLENDER_PYTHON
// (absolute import roots for dcc-mcp-blender 0.2.34 and compatible dcc-mcp-core,
// separated by the OS path delimiter). Run with vx node --test tests/blender-dual-instance.test.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  blenderReference, blenderSceneHost, readBlenderRows, selectBlenderRow,
} from '../scripts/lib/blender-outliner.mjs';

const blender = process.env.DCC_TEST_BLENDER;
const roots = process.env.DCC_TEST_BLENDER_PYTHON;
const worker = fileURLToPath(new URL('./fixtures/blender-outliner-host.py', import.meta.url));
// Only discovery and the transport are fixtures. Each operation runs inside real Blender.
const tools = [
  { name: 'list_objects', inputSchema: { properties: { outliner: {} } } },
  { name: 'set_selection', inputSchema: { properties: { expected_selection_ref: {} } } },
];

async function start(t) {
  const base = realpathSync(tmpdir());
  const dir = mkdtempSync(join(base, 'buddy-blender-'));
  const env = {
    HOME: dir, USERPROFILE: dir, TEMP: dir, TMP: dir, TMPDIR: dir,
    DCC_TEST_BLENDER_PYTHON: roots, DCC_MCP_BLENDER_PYTHONPATH_REPAIR: '0',
    DCC_BUDDY_AUTOSTART: '0', DCC_MCP_DISABLE_UPDATE_CHECK: '1', DCC_MCP_DISABLE_TELEMETRY: '1',
  };
  for (const name of ['SystemRoot', 'WINDIR', 'PATH']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  for (const name of ['APPDATA', 'LOCALAPPDATA', 'BLENDER_USER_RESOURCES', 'BLENDER_USER_CONFIG',
    'BLENDER_USER_SCRIPTS', 'BLENDER_USER_EXTENSIONS', 'DCC_MCP_REGISTRY_DIR', 'CUEMESH_HOME']) {
    env[name] = join(dir, name);
    mkdirSync(env[name]);
  }
  const child = spawn(blender, [
    '--background', '--factory-startup', '--disable-autoexec', '--python-exit-code', '9',
    '--python', worker,
  ], { cwd: dir, env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'], timeout: 90_000 });
  const exited = once(child, 'close').then(([code]) => code, error => error);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
    const code = await exited;
    assert.equal(dirname(realpathSync(dir)), base);
    rmSync(dir, { recursive: true, force: true });
    assert.equal(code, 0);
  }
  t.after(close);
  async function read() {
    while (true) {
      const { done, value } = await lines.next();
      assert.ok(!done, 'Blender exited before readback');
      if (value.startsWith('OUTLINER ')) return JSON.parse(value.slice(9));
      t.diagnostic(value);
    }
  }
  const initial = await read();
  assert.equal(initial.pid, child.pid);
  assert.equal(initial.name, 'Cube');
  assert.deepEqual(initial.selected, []);
  assert.equal(initial.active, null);
  return {
    initial, close,
    host: { dcc_app: 'blender', online: true, id: randomUUID(), endpoint_url: 'pipe:' + child.pid },
    request(method, params) {
      child.stdin.write(JSON.stringify({ method, params }) + '\n');
      return read();
    },
  };
}

test('guard same-named selections across two live Blender processes and scene changes', {
  skip: !blender && !roots && 'requires isolated Blender test inputs',
  timeout: 120_000,
}, async t => {
  assert.ok(blender && isAbsolute(blender) && roots && roots.split(delimiter).every(isAbsolute));
  const a = await start(t);
  const b = await start(t);
  const hosts = [a.host, b.host];
  assert.notEqual(a.initial.marker, b.initial.marker);
  assert.notEqual(a.initial.pid, b.initial.pid);
  const peers = new Map([a, b].map(peer => [peer.host.endpoint_url, peer]));
  const selections = [];
  const rpc = (endpoint, method, params) => {
    const peer = peers.get(endpoint);
    if (params.name === 'set_selection') selections.push(peer.initial.pid);
    return peer.request(method, params);
  };
  const readBoth = () => Promise.all([a.request('state'), b.request('state')]);
  const selected = row => ({ ...row, active: row.marker, selected: [row.marker] });
  const link = async host => {
    const rows = await readBlenderRows(host, tools, rpc);
    return new URL(rows.find(row => row.name === 'Cube').uri);
  };
  const select = async (url, inventory) => {
    const { instanceId, ref } = blenderReference(url.searchParams);
    const host = blenderSceneHost(inventory, instanceId);
    const name = decodeURIComponent(url.pathname.slice('/select/'.length));
    return selectBlenderRow(host, tools, rpc, name, ref);
  };

  const first = await link(a.host);
  const second = await link(b.host);
  t.diagnostic('Blender peers: ' + JSON.stringify([a.initial, b.initial]));
  assert.notEqual(first.searchParams.get('ref'), second.searchParams.get('ref'));
  assert.throws(() => blenderSceneHost(hosts), /unique/);
  assert.equal((await select(first, [...hosts].reverse())).ok, true);
  assert.deepEqual(await readBoth(), [selected(a.initial), b.initial]);

  const misdirected = new URL(first);
  misdirected.searchParams.set('instance', b.host.id);
  assert.equal((await select(misdirected, hosts)).staleScene, true);
  await assert.rejects(select(first, [b.host]), /unique/);
  assert.deepEqual(await readBoth(), [selected(a.initial), b.initial]);
  assert.deepEqual(selections, [a.initial.pid, b.initial.pid]);

  assert.deepEqual(await a.request('clear'), a.initial);
  assert.equal((await select(second, hosts)).ok, true);
  assert.deepEqual(await readBoth(), [a.initial, selected(b.initial)]);
  assert.equal(selections.at(-1), b.initial.pid);
  const changed = await a.request('switchScene');
  assert.notEqual(changed.scene, a.initial.scene);
  assert.deepEqual(changed.selected, []);
  assert.equal(changed.active, null);
  assert.equal((await select(first, hosts)).staleScene, true);
  assert.deepEqual(await readBoth(), [changed, selected(b.initial)]);
  assert.equal((await select(await link(a.host), hosts)).ok, true);
  assert.deepEqual(await readBoth(), [selected(changed), selected(b.initial)]);

  await a.close();
  peers.delete(a.host.endpoint_url);
  assert.deepEqual(await b.request('clear'), b.initial);
  await assert.rejects(select(first, [b.host]), /unique/);
  assert.deepEqual(await b.request('state'), b.initial);
  assert.deepEqual(selections, [a, b, b, a, a].map(peer => peer.initial.pid));
});
