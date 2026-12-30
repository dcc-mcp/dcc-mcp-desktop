import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

function childProcess(command, args, options) {
  const child = spawn(command, args, { ...options, windowsHide: true });
  const closed = new Promise(resolve => {
    child.once('error', () => { if (!child.pid) resolve(-1); });
    child.once('exit', code => resolve(code ?? -1));
  });
  const running = () => !!child.pid && child.exitCode == null && child.signalCode == null;
  const stop = async (grace, terminate) => {
    if (terminate && running()) child.kill('SIGTERM');
    const timer = setTimeout(() => { if (running()) child.kill('SIGKILL'); }, grace);
    try { return await closed; } finally { clearTimeout(timer); }
  };
  return { child, closed, running, stop };
}

/** Own the two processes and only the directory made by this invocation.
 * Signals resolve the same awaited cleanup path as failures and successful exits. */
export async function runContract(start) {
  const parent = realpathSync(tmpdir());
  const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129, ...(process.platform === 'win32' && { SIGBREAK: 149 }) };
  let signalCode = 0;
  let interrupt;
  const interrupted = new Promise(resolve => { interrupt = resolve; });
  const handlers = Object.entries(signals).map(([name, code]) => {
    const stop = () => { signalCode ||= code; interrupt(signalCode); };
    process.on(name, stop);
    return [name, stop];
  });
  let host, client, root;
  try {
    root = await mkdtemp(join(parent, 'dcc-buddy-contract-'));
    if (signalCode) return;
    const result = await start({
      root,
      async launchHost(command, args, options) {
        if (host || signalCode) throw new Error('Host startup cancelled or repeated.');
        host = childProcess(command, args, { ...options, cwd: root, stdio: 'ignore' });
        const file = join(root, 'ready.json');
        for (let i = 0; i < 150 && !signalCode && host.running() && !existsSync(file); i++) await delay(100);
        if (signalCode) return;
        if (!host.running() || !existsSync(file)) throw new Error('Isolated CueMesh did not start.');
        return { file, pid: host.child.pid };
      },
      async launchClient(command, args, options, input) {
        if (client || signalCode || !host?.running()) throw new Error('Client startup cancelled or repeated.');
        client = childProcess(command, args, { ...options, stdio: ['pipe', 'inherit', 'inherit'] });
        client.child.stdin.on('error', () => {});
        client.child.stdin.end(input);
        const expired = new AbortController();
        try {
          return await Promise.race([client.closed, interrupted, host.closed.then(() => 1),
            delay(200_000, 1, { signal: expired.signal })]);
        } finally {
          expired.abort();
        }
      },
    });
    if (result !== 0 && !signalCode) process.exitCode = 1;
  } finally {
    try {
      const owned = root && dirname(root) === parent && basename(root).startsWith('dcc-buddy-contract-') &&
        existsSync(root) && realpathSync(root) === root;
      if (host && owned) {
        try { writeFileSync(join(root, 'stop'), '', { flag: 'wx' }); }
        catch (e) { if (e.code !== 'EEXIST') process.exitCode = 1; }
      }
      const [result] = await Promise.all([host?.stop(8000, !owned), client?.stop(2000, true)]);
      if (host && result !== 0) process.exitCode = 1;
      // Windows providers can release their working directory shortly after process exit.
      if (owned && existsSync(root) && realpathSync(root) === root) {
        await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 240 });
      }
    } finally {
      for (const [name, stop] of handlers) process.off(name, stop);
      if (signalCode) process.exitCode = signalCode;
    }
  }
}
