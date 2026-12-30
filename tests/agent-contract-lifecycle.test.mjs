import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const lifecycle = new URL('../scripts/tests/agent-contract-lifecycle.mjs', import.meta.url).href;

// This uses real, inert child processes. No model, credentials, network or UI.
// Windows TerminateProcess cannot be handled by JS. Exercise the registered
// listener there, and deliver a native process signal on POSIX.
function interruptFixture(at, signal) {
  const parent = realpathSync(tmpdir());
  const evidence = mkdtempSync(join(parent, 'dcc-buddy-lifetime-'));
  const supervisor = `
    import { runContract } from ${JSON.stringify(lifecycle)};
    import { existsSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const evidence = ${JSON.stringify(evidence)};
    const at = ${JSON.stringify(at)};
    const signal = ${JSON.stringify(signal)};
    const interrupt = () => {
      if (process.platform === 'win32') process.emit(signal);
      else process.kill(process.pid, signal);
    };
    observe();
    await runContract(async ({ root, launchHost, launchClient }) => {
      writeFileSync(join(evidence, 'owned'), root);
      const env = { ...process.env, EVIDENCE: evidence, STAGE: at };
      const host = await launchHost(process.execPath, ['-e', [
        "const fs = require('node:fs'), path = require('node:path');",
        "const out = file => path.join(process.env.EVIDENCE, file);",
        "fs.writeFileSync(out('host'), String(process.pid));",
        "if (process.env.STAGE !== 'starting') fs.writeFileSync('ready.json', '{}');",
        "setInterval(() => { if (fs.existsSync('stop')) { fs.writeFileSync(out('stopped'), 'yes'); process.exit(0); } }, 30);",
        "setTimeout(() => process.exit(4), 20000);",
      ].join(' ')], { env });
      if (!host) return;
      return launchClient(process.execPath, ['-e', [
        "const fs = require('node:fs'), path = require('node:path');",
        "fs.writeFileSync(path.join(process.env.EVIDENCE, 'client'), String(process.pid));",
        "setTimeout(() => process.exit(4), 20000);",
      ].join(' ')], { env }, '');
    });
    function observe() {
      const file = join(evidence, at === 'starting' ? 'host' : 'client');
      if (!existsSync(file)) return setTimeout(observe, 30);
      interrupt();
    }
  `;
  try {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', supervisor], {
      timeout: 30_000, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(result.status, signal === 'SIGTERM' ? 143 : 130, result.stderr);
    assert.ok(existsSync(join(evidence, 'stopped')), 'host observed stop marker');
    assert.ok(!existsSync(readFileSync(join(evidence, 'owned'), 'utf8')), 'no profile survived');
    for (const name of at === 'starting' ? ['host'] : ['host', 'client']) {
      const pid = Number(readFileSync(join(evidence, name), 'utf8'));
      assert.ok(Number.isSafeInteger(pid) && pid > 0);
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    }
    if (at === 'starting') assert.ok(!existsSync(join(evidence, 'client')));
  } finally {
    if (dirname(evidence) === parent && basename(evidence).startsWith('dcc-buddy-lifetime-') &&
        realpathSync(evidence) === evidence) rmSync(evidence, { recursive: true, force: true });
  }
}

test('a termination before readiness prevents client launch and releases the profile', () => {
  interruptFixture('starting', 'SIGTERM');
});

test('a termination in a live contract joins both children and removes only its own data', () => {
  interruptFixture('running', 'SIGTERM');
});

test('an interrupt preserves its distinct exit code', () => {
  interruptFixture('running', 'SIGINT');
});
