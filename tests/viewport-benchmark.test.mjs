import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { collect, plan } from '../scripts/viewport-benchmark.mjs';
import { summarize } from '../scripts/viewport-benchmark/summary.mjs';
import reader from '../scripts/viewport-benchmark/reader.cjs';
import { resolveMonitorGridLayout } from '@auroraview/agent-ui/live-viewport';

test('default matrix covers single, idle and tile budgets plus the native width cap without a target', () => {
  const { cases, binding } = plan([]);
  assert.deepEqual(binding, {});
  const surface = readFileSync(new URL('../src/components/viewport/DccLiveViewportSurface.tsx', import.meta.url), 'utf8');
  const presets = surface.match(/type ViewportFpsPreset = ([\d |]+);/)[1].split('|').map(Number);
  const layouts = [1, 2, 4, 8, 16, 24].map(count => resolveMonitorGridLayout(count, count));
  assert.deepEqual(layouts.map(layout => layout.slotCount), [1, 2, 4, 8, 16, 24]);
  for (const fixture of ['grid', 'detail']) {
    for (const path of ['wgc', 'gdi', 'frame']) {
      const has = (width, fps) => cases.some(c =>
        c.width === width && c.fps === fps && c.fixture === fixture && c.path === path);
      for (const { maxFps, captureMaxWidth } of layouts) {
        for (const preset of presets) assert.ok(has(captureMaxWidth, Math.min(preset, maxFps)));
      }
      assert.ok(has(1440, 60));
    }
  }
  assert.equal(new Set(cases.map(c => JSON.stringify(c))).size, cases.length);
});

test('only explicit live mode accepts both positive PID and HWND, neither is emitted in case data', () => {
  for (const args of [
    ['--pid', '5'], ['--buddy-fixture'], ['--live'], ['--live', '--pid', '1'], ['--live', '--pid', '0', '--hwnd', '4'],
    ['--live', '--pid', '1', '--hwnd', '2', '--fixture', 'grid'],
    ['--path', 'mjpeg'], ['--fps', '61', '--width', '1080'], ['--width', '960'],
    ['--warmup', '0'], ['--samples', 'NaN'], ['--repeats', '11'], ['--fixture', 'live'],
  ]) assert.throws(() => plan(args));
  const { cases, binding } = plan(['--live', '--pid', '1', '--hwnd', '2', '--width', '680', '--fps', '20', '--repeats', '2']);
  assert.deepEqual(cases.map(c => c.path), ['mjpeg', 'frame', 'frame', 'mjpeg']);
  assert.ok(cases.every(c => c.fixture === 'live' && !('pid' in c) && !('hwnd' in c)));
  assert.deepEqual(binding, { DCC_BUDDY_VIEWPORT_PID: '1', DCC_BUDDY_VIEWPORT_HWND: '2' });
  assert.ok(cases.every(c => !c.buddyFixture));
  const isolated = plan(['--live', '--buddy-fixture', '--pid', '11', '--hwnd', '22']);
  assert.ok(isolated.cases.every(c => c.buddyFixture && c.fixture === 'live'));
});

function source(chunks) {
  return {
    cancelled: false,
    async read() { return chunks.length ? { value: chunks.shift(), done: false } : { done: true }; },
    async cancel() { this.cancelled = true; },
  };
}

function part(jpeg) {
  return Buffer.concat([
    Buffer.from('--dccframe\r\nContent-Type: image/jpeg\r\nContent-Length: ' + jpeg.length + '\r\n\r\n'),
    jpeg, Buffer.from('\r\n'),
  ]);
}

test('multipart parser handles coalescing, arbitrary fragmentation and embedded boundaries then cancels', async () => {
  const expected = [Buffer.from('\xff\r\n--dccframe\r\n'), Buffer.from([0, 1, 13, 10])];
  const combined = Buffer.concat(expected.map(part));
  for (const chunks of [[combined], [...combined].map(b => Uint8Array.of(b))]) {
    const stream = source(chunks);
    const received = [];
    for await (const frame of reader.parts(stream)) {
      received.push(Buffer.from(frame.jpeg));
      assert.equal(frame.payloadBytes, part(frame.jpeg).length);
      if (received.length === 2) break;
    }
    assert.deepEqual(received, expected);
    assert.equal(stream.cancelled, true);
  }
});

test('corrupt, truncated or oversized parts cannot be timed as frames', async () => {
  const valid = part(Buffer.from([0xff, 0xd8]));
  for (const bad of [
    valid.subarray(0, -1), Buffer.alloc(257), Buffer.from('bad\r\n\r\n'),
    Buffer.from(valid.toString().replace('Length: 2', 'Length: 999999999')),
    Buffer.concat([valid.subarray(0, -2), Buffer.from('..')]),
  ]) {
    const stream = source([bad]);
    await assert.rejects(reader.parts(stream).next());
    assert.equal(stream.cancelled, true);
  }
});

test('calibration uses the shortest IPC round trip', async () => {
  let time = 0;
  const result = await reader.calibrate(async () => {
    const first = time === 0;
    time += first ? 1 : 10;
    return first ? 100.5 : time + 120;
  }, () => time);
  assert.deepEqual(result, { offset: 100, error: 0.5 });
});

test('fallback rejects stale or empty replies before touching a decoder', async () => {
  for (const reply of [{}, { ok: true, liveWindowFound: true, pid: 12, frameUrl: 'data:image/jpeg;base64,AQID' }]) {
    const invoke = async cmd => {
      if (cmd === 'viewport_start') return { count: 1, pid: 11, fps: 60 };
      if (cmd === 'viewport_clock') return 0;
      return reply;
    };
    await assert.rejects(reader.measure(invoke, () => 0), /target lost/);
  }
});

test('both readers wait for decode and release their resources without emitting pixels', async t => {
  let released = 0;
  let clock = 0;
  let route = 'frame';
  const jpeg = Buffer.of(1, 2, 3, 4);
  const stream = source([part(jpeg)]);
  const frameUrl = 'data:image/jpeg;base64,AQIDBA==';
  const original = globalThis.Image;
  globalThis.Image = class {
    naturalWidth = 321;
    naturalHeight = 187;
    async decode() {
      if (route === 'frame') assert.equal(this.src, frameUrl);
      else assert.match(this.src, /^blob:/);
      clock += 4;
    }
    removeAttribute(attr) { assert.equal(attr, 'src'); released++; }
  };
  t.after(() => {
    if (original === undefined) delete globalThis.Image;
    else globalThis.Image = original;
  });
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, body: { getReader: () => stream } }));
  const revoke = t.mock.method(URL, 'revokeObjectURL');
  const invoke = async (cmd, args) => {
    if (cmd === 'viewport_start') {
      return { count: 1, pid: 11, fps: 60, width: 321, quality: 72, url: route === 'mjpeg' ? 'fixture' : null };
    }
    if (cmd === 'viewport_clock') return clock + 1000;
    assert.equal(cmd, 'capture_dcc_live_frame');
    assert.deepEqual(args, { dcc: 'fixture', pid: 11, maxWidth: 321, quality: 72 });
    return { ok: true, liveWindowFound: true, pid: 11, frameUrl, width: 321, height: 187 };
  };
  for (route of ['frame', 'mjpeg']) {
    const before = clock;
    const result = await reader.measure(invoke, () => clock);
    assert.deepEqual(result.frames, [{
      receivedMs: before + 1000, decodedMs: before + 1004, width: 321, height: 187,
      jpegBytes: jpeg.length, payloadBytes: route === 'frame' ? frameUrl.length : part(jpeg).length,
    }]);
  }
  assert.equal(stream.cancelled, true);
  assert.equal(revoke.mock.calls.length, 1);
  assert.equal(released, 2);
});

const config = { width: 300, path: 'frame', fixture: 'grid', fps: 6, warmup: 1, samples: 2 };
function sample() {
  return {
    quality: 72,
    copyMs: [0.01, 0.03],
    native: [0, 1, 2].map(i => ({
      backend: 'frame', captureMs: i ? 1 : 1000, encodeMs: i ? i * 2 : 300, queueMs: 1,
      sentMs: 2000 + i * 200, jpegBytes: 4, cpuMs: 60 + i * 25, webviewCpuMs: 0,
    })),
    reader: {
      clockErrorMs: 0,
      frames: [0, 1, 2].map(i => ({
        receivedMs: 2002 + i * 200, decodedMs: 2005 + i * 200, width: 320, height: 180,
        jpegBytes: 4, payloadBytes: 31,
      })),
    },
  };
}

test('uses per-frame sums and measured intervals, discards warm-up, distinguishes actual width and one-core CPU', () => {
  const { frames, summary, reference } = summarize(config, sample());
  assert.equal(reference.warmCopyMs.p95, 0.03);
  assert.deepEqual(frames.map(f => f.totalMs), [9, 11]);
  assert.equal(summary.metrics.jpegPathMs.p95, 9);
  assert.equal(summary.metrics.encodeMs.p50, 2);
  assert.equal(summary.metrics.encodeMs.mean, 3);
  assert.equal(summary.nativeCpuPercent, 12.5);
  assert.equal(summary.webviewCpuPercent, null);
  assert.equal(summary.decodedFps, 5);
  assert.equal(summary.size, '320x180');
  assert.equal(summary.effectiveWidth, 320);
  assert.equal(summary.totalOverBudget, 0);
});

test('bounded clock error leaves the observed delta inspectable and mixed MJPEG producers visible', () => {
  const data = sample();
  data.quality = 70;
  data.copyMs = [];
  data.reader.clockErrorMs = 0.5;
  data.native.forEach((n, i) => {
    n.backend = i === 2 ? 'wgc' : 'gdi';
    n.webviewCpuMs = i * 10;
    data.reader.frames[i].receivedMs = n.sentMs - 0.25;
    data.reader.frames[i].payloadBytes = part(Buffer.alloc(4)).length;
  });
  const { frames, summary } = summarize({ ...config, fixture: 'live', path: 'mjpeg' }, data);
  assert.equal(frames[0].observedTransferMs, -0.25);
  assert.equal(frames[0].transferMs, 0);
  assert.equal(summary.webviewCpuPercent, 5);
  assert.equal(summary.unresolvedTransfers, 2);
  assert.deepEqual(summary.backends, { gdi: 1, wgc: 1 });
});

test('incomplete or inconsistent telemetry fails closed', () => {
  for (const change of [
    r => r.reader.frames.pop(), r => r.native.shift(), r => r.copyMs.pop(), r => { r.quality = 70; },
    r => { r.native[1].cpuMs = 0; }, r => { r.native[1].encodeMs = Infinity; },
    r => { r.reader.frames[1].receivedMs -= 4; }, r => { r.reader.clockErrorMs = 3; },
    r => { r.reader.frames[2].width = 300; }, r => { r.reader.frames[1].jpegBytes++; },
    r => { r.reader.frames[1].payloadBytes--; }, r => { r.native[2].backend = 'gdi'; },
  ]) {
    const report = sample();
    change(report);
    assert.throws(() => summarize(config, report));
  }
});

test('runner builds the locked test binary once and invokes only the exact synthetic test', () => {
  const commands = [];
  const options = plan(['--width', '300', '--fps', '6', '--warmup', '1', '--samples', '2',
    '--fixture', 'grid', '--path', 'frame', '--repeats', '2']);
  const artifact = JSON.stringify({
    reason: 'compiler-artifact', target: { name: 'dcc-mcp-desktop' }, profile: { test: true }, executable: 'owned-test',
  });
  const execute = (command, args, settings) => {
    commands.push(command);
    if (command === 'vx') {
      assert.deepEqual(args.slice(0, 2), ['cargo', 'test']);
      for (const flag of ['--no-run', '--locked', '--release']) assert.ok(args.includes(flag));
      return 'progress\n{"reason":"build-finished"}\n' + artifact;
    }
    if (command === 'git') return 'fixture-revision\n';
    assert.deepEqual(args.slice(0, 3), ['--ignored', '--exact', 'dcc_viewport::benchmark::pixels']);
    assert.deepEqual(JSON.parse(settings.env.DCC_BUDDY_VIEWPORT_CASE), config);
    return 'test case ... VIEWPORT_BENCHMARK ' + JSON.stringify(sample()) + '\nok';
  };
  const report = collect(options, execute, () => {});
  assert.equal(report.runs.length, 2);
  assert.match(report.inputSha256, /^[0-9a-f]{64}$/);
  assert.equal(report.revision, 'fixture-revision');
  assert.deepEqual(commands, ['vx', 'git', 'owned-test', 'owned-test']);
  assert.throws(() => collect(options, () => ''), /test binary/);
  assert.throws(() => collect(options, cmd => cmd === 'vx' ? artifact : '', () => {}), /Missing telemetry/);
});

test('an isolated Buddy source is explicit, hidden and read-only with no binding in the report', () => {
  const opts = plan(['--live', '--buddy-fixture', '--pid', '87654321', '--hwnd', '12345678',
    '--path', 'frame', '--width', '300', '--fps', '6', '--warmup', '1', '--samples', '2']);
  const result = collect(opts, (command, args, settings) => {
    if (command === 'vx') return JSON.stringify({
      reason: 'compiler-artifact', target: { name: 'dcc-mcp-desktop' }, profile: { test: true }, executable: 'fixture',
    });
    if (command === 'git') return 'revision';
    assert.equal(args[2], 'dcc_viewport::benchmark::window');
    const { env } = settings;
    assert.equal(env.DCC_BUDDY_VIEWPORT_PID, '87654321');
    assert.equal(env.DCC_BUDDY_VIEWPORT_HWND, '12345678');
    assert.equal(JSON.parse(env.DCC_BUDDY_VIEWPORT_CASE).buddyFixture, true);
    return 'VIEWPORT_BENCHMARK ' + JSON.stringify({ ...sample(), copyMs: [] });
  }, () => {});
  assert.equal(result.runs[0].config.buddyFixture, true);
  assert.doesNotMatch(JSON.stringify(result), /87654321|12345678/);
  const source = readFileSync(new URL('../src-tauri/src/dcc_viewport/benchmark/live.rs', import.meta.url), 'utf8');
  for (const option of ['.visible(false)', '.focused(false)', '.focusable(false)', '.skip_taskbar(true)']) {
    assert.ok(source.includes(option));
  }
  const handler = source.match(/generate_handler!\[([^\]]+)\]/)[1];
  assert.deepEqual(handler.split(',').map(name => name.trim()).filter(Boolean), [
    'viewport_clock', 'viewport_start', 'viewport_finish', 'super::super::capture_dcc_live_frame',
  ]);
});
