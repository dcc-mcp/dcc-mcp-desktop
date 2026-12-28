// Windows only. Builds the locked test binary once. Default runs have no window or network I/O.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, release } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { summarize } from './viewport-benchmark/summary.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const profiles = [
  [1080, 24], [1080, 30], [1080, 60], [960, 24], [960, 30],
  [680, 20], [480, 12], [360, 8], [300, 6], [1440, 60],
];

function integer(name, value, min, max) {
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw new Error(name + ' must be an integer from ' + min + ' to ' + max);
  }
  return Number(value);
}

export function plan(args) {
  const { values } = parseArgs({
    args, options: {
      ...Object.fromEntries(['width', 'fps', 'samples', 'warmup', 'repeats', 'fixture',
        'path', 'out', 'pid', 'hwnd'].map(key => [key, { type: 'string' }])),
      live: { type: 'boolean' }, 'buddy-fixture': { type: 'boolean' },
    },
  });
  const { live, width, fps, fixture, path, pid, hwnd, 'buddy-fixture': buddyFixture } = values;
  const binding = {};
  if (live) {
    binding.DCC_BUDDY_VIEWPORT_PID = String(integer('pid', pid, 1, 0xffffffff));
    binding.DCC_BUDDY_VIEWPORT_HWND = String(integer('hwnd', hwnd, 1, Number.MAX_SAFE_INTEGER));
    if (fixture !== undefined) throw new Error('Live runs do not accept synthetic fixtures');
  } else if (pid !== undefined || hwnd !== undefined || buddyFixture) {
    throw new Error('A window binding requires explicit --live');
  }
  const samples = integer('samples', values.samples ?? '60', 1, 1800);
  const warmup = integer('warmup', values.warmup ?? '8', 1, 120);
  const repeats = integer('repeats', values.repeats ?? '1', 1, 10);
  const sizes = width === undefined && fps === undefined
    ? profiles : [[integer('width', width, 300, 1440), integer('fps', fps, 1, 60)]];
  const paths = live ? ['mjpeg', 'frame'] : ['wgc', 'gdi', 'frame'];
  if (path !== undefined && !paths.includes(path)) throw new Error('Expected a path in ' + paths);
  const fixtures = live ? ['live'] : ['grid', 'detail'];
  if (fixture !== undefined && !fixtures.includes(fixture)) throw new Error('Unknown synthetic fixture');
  const cases = [];
  for (let i = 0; i < repeats; i++) {
    // Alternate path order so repeated comparisons do not always warm up in one direction.
    const order = i % 2 ? [...paths].reverse() : paths;
    for (const [width, fps] of sizes) {
      for (const scene of fixture ? [fixture] : fixtures) {
        for (const route of path ? [path] : order) {
          cases.push({ width, fps, path: route, fixture: scene, samples, warmup,
            ...(buddyFixture ? { buddyFixture: true } : {}) });
        }
      }
    }
  }
  const stamp = new Date().toISOString().replaceAll(':', '-');
  const out = resolve(values.out ?? ('.audit-output/viewport-' + stamp + '.json'));
  return { cases, binding, out };
}

function run(command, args, options = {}) {
  const child = spawnSync(command, args, {
    cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'], ...options,
  });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error('Benchmark subprocess failed (' + child.status + ')');
  return child.stdout;
}

function build(execute) {
  // Neither production assets nor bundled executables are used by these tests.
  const config = { bundle: { externalBin: [] }, build: { frontendDist: ['../index.html'] } };
  const messages = execute('vx', [
    'cargo', 'test', '--manifest-path', 'src-tauri/Cargo.toml', '--locked', '--release',
    '--bin', 'dcc-mcp-desktop', '--no-run', '--message-format=json-render-diagnostics', '-j', '3',
  ], { env: { ...process.env, TAURI_CONFIG: JSON.stringify(config) } });
  for (const line of messages.split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    const artifact = JSON.parse(line);
    if (artifact.reason === 'compiler-artifact' && artifact.target.name === 'dcc-mcp-desktop'
      && artifact.profile.test && artifact.executable) return artifact.executable;
  }
  throw new Error('Cargo did not emit a Windows viewport test binary');
}

function measure(execute, executable, config, binding) {
  const test = config.fixture === 'live' ? 'window' : 'pixels';
  const stdout = execute(executable, [
    '--ignored', '--exact', 'dcc_viewport::benchmark::' + test, '--nocapture', '--test-threads=1',
  ], {
    timeout: 30000 + Math.ceil(4000 * (config.samples + config.warmup) / config.fps),
    env: { ...process.env, ...binding, DCC_BUDDY_VIEWPORT_CASE: JSON.stringify(config) },
  });
  const match = stdout.match(/VIEWPORT_BENCHMARK (\{[^\r\n]+\})/);
  if (!match) throw new Error('Missing telemetry. Check that this is a Windows release test build.');
  return summarize(config, JSON.parse(match[1]));
}

function inputDigest() {
  const hash = createHash('sha256');
  for (const path of [
    'src-tauri/Cargo.lock', 'src-tauri/src/dcc_viewport.rs',
    ...['jpeg.rs', 'mjpeg_client.rs', 'wgc_frame_slot.rs', 'benchmark.rs',
      'benchmark/live.rs', 'benchmark/synthetic.rs'].map(name => 'src-tauri/src/dcc_viewport/' + name),
    'scripts/viewport-benchmark.mjs', 'scripts/viewport-benchmark/reader.cjs', 'scripts/viewport-benchmark/summary.mjs',
  ]) {
    hash.update(path).update('\0').update(readFileSync(resolve(root, path), 'utf8').replaceAll('\r\n', '\n')).update('\0');
  }
  return hash.digest('hex');
}

export function collect({ cases, binding }, execute = run, log = console.log) {
  const inputSha256 = inputDigest();
  const executable = build(execute);
  const processors = cpus();
  const report = {
    schemaVersion: 1, revision: execute('git', ['rev-parse', 'HEAD']).trim(), inputSha256,
    startedAt: new Date().toISOString(), os: 'Windows ' + release(), arch: process.arch,
    cpu: processors[0].model, logicalProcessors: processors.length, runs: [],
  };
  log('case     fixture path    width@fps   decoded fps   CPU %    p95 ms (capture, encode, transfer, decode)');
  for (const config of cases) {
    const run = measure(execute, executable, config, binding);
    report.runs.push(run);
    const { metrics, decodedFps, nativeCpuPercent, webviewCpuPercent } = run.summary;
    log(
      (report.runs.length + '/' + cases.length).padEnd(8), config.fixture.padEnd(7), config.path.padEnd(7),
      (config.width + '@' + config.fps).padEnd(11), decodedFps.toFixed(1).padEnd(13),
      (nativeCpuPercent + (webviewCpuPercent ?? 0)).toFixed(1).padEnd(8),
      ...['captureMs', 'encodeMs', 'transferMs', 'decodeMs'].map(key => metrics[key].p95.toFixed(3)),
    );
  }
  if (inputDigest() !== inputSha256) throw new Error('Benchmark inputs changed during the run');
  report.completedAt = new Date().toISOString();
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'win32') throw new Error('Windows is required for process CPU accounting');
  const options = plan(process.argv.slice(2));
  if (existsSync(options.out)) throw new Error('Choose a new output file');
  mkdirSync(dirname(options.out), { recursive: true });
  const report = collect(options);
  writeFileSync(options.out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log('Saved ' + options.out);
}
