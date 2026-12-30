import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { startDeterministicE2eFixture } from '../scripts/lib/e2e-fixture-server.mjs';

async function fixture(t) {
  const dist = await mkdtemp(join(tmpdir(), 'dcc-buddy-fixture-'));
  await writeFile(join(dist, 'index.html'), '<title>DCC Buddy</title>');
  const app = await startDeterministicE2eFixture(dist);
  t.after(async () => {
    await app.close();
    await rm(dist, { recursive: true, force: true });
  });
  return app;
}

test('approval decisions require the owning session and return the same receipt as the service', async t => {
  const app = await fixture(t);
  const post = (route, body) => fetch(new URL('/api/v1/' + route, app.origin), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const session = 'chat-a';
  const run = await (await post('sessions/' + session + '/runs', { content: 'TRIGGER_APPROVAL' })).json();
  const snapshot = await (await fetch(new URL('/api/v1/sessions/' + session + '/approvals', app.origin))).json();
  const [request] = snapshot.approvals;
  const route = 'runs/' + run.id + '/approvals/' + request.approval_id;
  const decision = { session_id: session, option_id: 'allow_once' };
  assert.equal((await post(route, { ...decision, session_id: 'chat-b' })).status, 409);
  assert.equal((await post(route, { ...decision, option_id: 'unavailable' })).status, 409);
  assert.deepEqual(await (await post(route, decision)).json(), {
    ...decision, run_id: run.id, approval_id: request.approval_id, control: { outcome: 'resolved' }, status: 'resolved',
  });
  assert.equal((await post(route, decision)).status, 409);
  assert.equal(app.state.approvalDecisions.length, 1);
});

test('workspace fixture filters metadata, previews known paths and rejects unknown paths', async t => {
  const app = await fixture(t);
  const search = async query => {
    const url = new URL('/api/workspace/files', app.origin);
    url.searchParams.set('q', query);
    const response = await fetch(url);
    assert.equal(response.status, 200);
    return (await response.json()).items;
  };
  const all = await search('');
  assert.ok(all.some(item => item.source === 'dcc_output'));
  const matches = await search('TOOLS/Scene');
  assert.deepEqual(matches.map(item => item.name), ['scene.py', 'scene_export.py']);
  assert.ok(matches.every(item => !('content' in item)));
  const preview = new URL('/api/workspace/file', app.origin);
  preview.searchParams.set('path', matches[0].path);
  const item = await (await fetch(preview)).json();
  assert.equal(item.path, matches[0].path);
  assert.equal(Buffer.byteLength(item.content), matches[0].sizeBytes);
  assert.deepEqual(await search('nothing found'), []);
  assert.deepEqual(await search(''), all);
  preview.searchParams.set('path', '../package.json');
  assert.equal((await fetch(preview)).status, 404);
});

test('CI Node helper preserves executable identity and literal arguments without shell expansion', () => {
  const args = ['file with spaces', 'one&two', '(x)', '$HOME', 'a|b'];
  const result = spawnSync(process.execPath, [
    resolve(import.meta.dirname, '../scripts/ci/node-env.mjs'), 'node', '-e',
    'console.log(JSON.stringify([process.execPath, ...process.argv.slice(1)]))', ...args,
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [process.execPath, ...args]);
});

test('CI Node helper preserves the inherited Windows shell environment', () => {
  const result = spawnSync(process.execPath, [
    resolve(import.meta.dirname, '../scripts/ci/node-env.mjs'), 'node', '-e',
    'console.log(JSON.stringify({ hasComSpec: Boolean(process.env.ComSpec), hasPathExt: Boolean(process.env.PATHEXT), pathKeys: Object.keys(process.env).filter(key => /^path$/i.test(key)) }))',
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const env = JSON.parse(result.stdout);
  if (process.platform === 'win32') {
    assert.equal(env.hasComSpec, true);
    assert.equal(env.hasPathExt, true);
    assert.deepEqual(env.pathKeys, ['Path']);
  }
});
