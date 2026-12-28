import assert from 'node:assert/strict';

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = p => sorted[Math.ceil(p * sorted.length) - 1];
  return {
    mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
    p50: rank(0.5), p95: rank(0.95), p99: rank(0.99),
  };
}

function nonnegative(value) {
  assert(Number.isFinite(value) && value >= 0, 'Missing, negative or non-finite measurement');
  return value;
}

function positive(value) {
  assert(nonnegative(value) > 0, 'Expected a positive measurement');
  return value;
}

export function summarize(config, { native, reader, quality, copyMs }) {
  const { width, fps, path, warmup, samples, fixture } = config;
  const expected = samples + warmup;
  assert.equal(native.length, expected, 'Incomplete native samples');
  assert.equal(reader.frames.length, expected, 'Incomplete decoder samples');
  assert.equal(copyMs.length, fixture === 'live' ? 0 : samples, 'Wrong copy reference sample count');
  copyMs.forEach(nonnegative);
  assert.equal(quality, width <= 680 ? (path === 'frame' ? 72 : 70) : 78, 'Unexpected JPEG quality');
  const uncertainty = nonnegative(reader.clockErrorMs);
  assert(uncertainty <= 2, 'Clock uncertainty exceeds 2 ms. Repeat on an idle machine.');
  const budgetMs = 1000 / fps;
  const effectiveWidth = Math.max(width, 320);
  const frames = [];
  const backends = {};
  for (let i = 0; i < expected; i++) {
    const sender = native[i];
    const frame = reader.frames[i];
    const { backend, jpegBytes, sentMs, captureMs, encodeMs, queueMs } = sender;
    const { receivedMs, decodedMs, payloadBytes, width: w, height: h } = frame;
    for (const t of [captureMs, encodeMs, queueMs, sender.cpuMs, sender.webviewCpuMs,
      sentMs, receivedMs, decodedMs]) nonnegative(t);
    assert(path === 'mjpeg' ? ['wgc', 'gdi'].includes(backend) : backend === path, 'Wrong backend');
    assert(Number.isInteger(w) && w > 0 && w <= effectiveWidth && Number.isInteger(h) && h > 0,
      'Invalid decoded size');
    if (fixture !== 'live') {
      assert.equal(w, effectiveWidth);
      assert.equal(h, Math.round(w * 1080 / 1920));
    }
    assert(Number.isSafeInteger(jpegBytes) && jpegBytes > 0);
    assert.equal(frame.jpegBytes, jpegBytes, 'Native and decoded frame lengths differ');
    const expectedBytes = backend === 'frame'
      ? 'data:image/jpeg;base64,'.length + 4 * Math.ceil(jpegBytes / 3)
      : '--dccframe\r\nContent-Type: image/jpeg\r\nContent-Length: \r\n\r\n'.length + String(jpegBytes).length + jpegBytes + 2;
    assert.equal(payloadBytes, expectedBytes, 'Wrong framing or base64 expansion');
    const delta = receivedMs - sentMs;
    assert(delta >= -uncertainty, 'Receipt predates send beyond clock uncertainty');
    const transferMs = Math.max(0, delta);
    const decodeMs = nonnegative(decodedMs - receivedMs);
    if (!i) continue;
    const previous = native[i - 1];
    const intervalMs = positive(sentMs - previous.sentMs);
    const cadenceMs = positive(decodedMs - reader.frames[i - 1].decodedMs);
    const cpuMs = nonnegative(sender.cpuMs - previous.cpuMs);
    const webviewCpuMs = nonnegative(sender.webviewCpuMs - previous.webviewCpuMs);
    if (i < warmup) continue;
    backends[backend] = (backends[backend] ?? 0) + 1;
    const jpegPathMs = encodeMs + transferMs + decodeMs;
    frames.push({
      index: i - warmup, backend, width: w, height: h, jpegBytes, payloadBytes,
      captureMs, encodeMs, queueMs, transferMs, observedTransferMs: delta, decodeMs,
      jpegPathMs, totalMs: captureMs + queueMs + jpegPathMs, intervalMs, cadenceMs,
      cpuMs, webviewCpuMs,
    });
  }
  const dimensions = new Set(frames.map(f => f.width + 'x' + f.height));
  assert.equal(dimensions.size, 1, 'Window resized during the run. Repeat at a fixed size.');
  const values = key => frames.map(frame => frame[key]);
  const sum = key => values(key).reduce((a, b) => a + b, 0);
  const elapsedMs = sum('intervalMs');
  const metrics = Object.fromEntries([
    'captureMs', 'encodeMs', 'queueMs', 'transferMs', 'decodeMs', 'jpegPathMs',
    'totalMs', 'cadenceMs', 'jpegBytes', 'payloadBytes', 'cpuMs', 'webviewCpuMs',
  ].map(key => [key, stats(values(key))]));
  const summary = {
    effectiveWidth, size: [...dimensions][0], quality, backends, budgetMs,
    clockErrorMs: uncertainty, unresolvedTransfers: frames.filter(f => f.transferMs <= uncertainty).length,
    decodedFps: samples * 1000 / sum('cadenceMs'),
    nativeCpuPercent: 100 * sum('cpuMs') / elapsedMs,
    webviewCpuPercent: fixture === 'live' ? 100 * sum('webviewCpuMs') / elapsedMs : null,
    jpegPathP95BudgetPercent: 100 * metrics.jpegPathMs.p95 / budgetMs,
    jpegPathOverBudget: frames.filter(f => f.jpegPathMs > budgetMs).length,
    totalOverBudget: frames.filter(f => f.totalMs > budgetMs).length,
    payloadMiBPerSecondAtTarget: metrics.payloadBytes.mean * fps / 2 ** 20,
    rawBgraMiBPerSecondAtTarget: frames[0].width * frames[0].height * 4 * fps / 2 ** 20,
    metrics,
  };
  const reference = copyMs.length ? { warmCopyMs: stats(copyMs), samplesMs: copyMs } : null;
  return { config, summary, frames, reference };
}
