import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const image = process.argv[2];
if (!image) throw new Error('Provide a locally built CueMesh image; this test never pulls one.');
const targets = Array.from({ length: 2 }, () => ({
  name: `dcc-desktop-contract-${randomBytes(12).toString('hex')}`,
  token: randomBytes(32).toString('hex'),
}));
const fixture = await mkdtemp(join(tmpdir(), 'dcc-desktop-podman-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !key.toUpperCase().startsWith('CUEMESH_') && key.toUpperCase() !== 'DCC_MCP_DESKTOP_CUEMESH_TOKEN'));
const podman = (args, extra = {}) => execFileSync('podman', args, {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, ...extra },
}).trim();
const created = [];
try {
  await mkdir(join(fixture, 'manifests'));
  await writeFile(join(fixture, 'manifests', 'remote.cuemesh.yaml'), JSON.stringify({
    apiVersion: 'cuemesh.dev/v1', kind: 'Team', metadata: { name: 'desktop-remote-fixture' },
    agents: [{ id: 'desktop-remote-fixture', type: 'generic', name: 'Remote fixture',
      capabilities: { sessions: 'supported', acp: 'supported' },
      entrypoints: { acp: { command: ['/bin/sh', '/tmp/dcc-fixture/agent.sh'], cwd: '/tmp', protocol: 'claude-cli' } } }],
  }));
  await writeFile(join(fixture, 'agent.sh'), [
    '#!/bin/sh',
    'IFS= read -r input || exit 1',
    `printf '%s\\n' '{"type":"assistant","message":{"content":[{"type":"text","text":"REMOTE_STREAM_"}]}}'`,
    'sleep 1',
    `printf '%s\\n' '{"type":"assistant","message":{"content":[{"type":"text","text":"OK"}]}}'`,
    `printf '%s\\n' '{"type":"result","result":"REMOTE_STREAM_OK"}'`,
    '',
  ].join('\n'));
  podman(['image', 'exists', image]);
  for (const target of targets) {
    podman(['create', '--pull=never', '--name', target.name, '--publish', '127.0.0.1::7474',
      '--env', 'CUEMESH_TOKEN', '--env', 'CUEMESH_DCC_MCP_URL=http://127.0.0.1:1', image,
      'serve', '--mode', 'remote', '--bind', '0.0.0.0:7474', '--dir', '/tmp/dcc-fixture/manifests',
      '--database', '/tmp/dcc-fixture.sqlite'], { CUEMESH_TOKEN: target.token });
    created.push(target.name);
    podman(['cp', fixture, `${target.name}:/tmp/dcc-fixture`]);
    podman(['start', target.name]);
    const address = podman(['port', target.name, '7474/tcp']);
    assert.match(address, /^127\.0\.0\.1:\d+$/);
    target.base = `http://${address}`;
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const result = await fetch(`${target.base}/api/v1/runtime`, { headers: { Authorization: `Bearer ${target.token}` }, signal: AbortSignal.timeout(1000) });
        if (result.ok && (await result.json()).product === 'CueMesh') { ready = true; break; }
      } catch { /* Wait for this test's isolated container. */ }
      await delay(200);
    }
    assert.ok(ready, 'isolated CueMesh container did not become ready');
  }
  assert.notEqual(targets[0].base, targets[1].base);
  const cargo = spawn('vx', ['cargo', 'test', '--manifest-path', 'src-tauri/Cargo.toml',
    'cuemesh::preview_tests::podman_desktop_request_contract', '--', '--ignored', '--exact'], {
    stdio: ['ignore', 'pipe', 'inherit'], env: { ...env, DCC_TEST_CUEMESH_URL: targets[0].base,
      DCC_TEST_CUEMESH_TOKEN: targets[0].token, DCC_TEST_CUEMESH_SECOND_URL: targets[1].base,
      DCC_TEST_CUEMESH_SECOND_TOKEN: targets[1].token },
  });
  let output = '';
  cargo.stdout.on('data', (chunk) => { output += chunk; process.stdout.write(chunk); });
  const code = await new Promise((resolve, reject) => { cargo.once('error', reject); cargo.once('close', resolve); });
  assert.equal(code, 0, 'Desktop request integration test failed');
  assert.match(output, /test result: ok\. 1 passed; 0 failed/, 'the Desktop integration test must actually execute');
  console.log('PASS Desktop request layer ↔ two isolated Podman CueMesh instances');
} finally {
  try {
    let cleanupError;
    for (const name of created) {
      try { podman(['rm', '-fv', name]); }
      catch (error) { cleanupError ??= error; }
    }
    if (cleanupError) throw cleanupError;
  }
  finally { await rm(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}
