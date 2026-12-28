// Runs only in the ignored Windows test's isolated WebView2. No DOM attachments or saved pixels.
'use strict';

const JPEG_PREFIX = 'data:image/jpeg;base64,';

// Do not search for boundaries inside JPEG data or assume one fetch chunk per part.
async function* parts(reader) {
  const header = new Uint8Array(256);
  const decoder = new TextDecoder();
  let prefix = 0;
  let body;
  let filled = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error('MJPEG stream ended early');
      let offset = 0;
      while (offset < value.length) {
        if (!body) {
          if (prefix === header.length) throw new Error('Oversize MJPEG header');
          header[prefix++] = value[offset++];
          if (prefix < 4 || header[prefix - 4] !== 13 || header[prefix - 3] !== 10
            || header[prefix - 2] !== 13 || header[prefix - 1] !== 10) continue;
          const match = /^--dccframe\r\nContent-Type: image\/jpeg\r\nContent-Length: (\d+)\r\n\r\n$/
            .exec(decoder.decode(header.subarray(0, prefix)));
          const length = Number(match?.[1]);
          if (!(length > 0 && length <= 32 * 1024 * 1024)) throw new Error('Invalid MJPEG part');
          body = new Uint8Array(length + 2);
        }
        const n = Math.min(body.length - filled, value.length - offset);
        body.set(value.subarray(offset, offset + n), filled);
        offset += n;
        filled += n;
        if (filled !== body.length) continue;
        if (body[filled - 2] !== 13 || body[filled - 1] !== 10) throw new Error('Invalid MJPEG trailer');
        yield { jpeg: body.subarray(0, filled - 2), payloadBytes: filled + prefix };
        prefix = 0;
        body = null;
        filled = 0;
      }
    }
  } finally {
    await reader.cancel();
  }
}

// A native Instant and performance.now() have different epochs. Each IPC round trip
// bounds the offset. Keep the shortest trip, and repeat after the run to detect drift.
async function calibrate(invoke, now) {
  let best = { error: Infinity };
  for (let i = 0; i < 16; i++) {
    const before = now();
    const native = await invoke('viewport_clock');
    const after = now();
    const error = (after - before) / 2;
    if (error < best.error) best = { offset: native - before - error, error };
  }
  return best;
}

async function measure(invoke, now, phase = () => {}) {
  phase('process counter setup');
  const config = await invoke('viewport_start');
  phase('initial clock calibration');
  const start = await calibrate(invoke, now);
  const frames = [];
  const decode = async (source, receivedMs, jpegBytes, payloadBytes) => {
    phase('image decode');
    const image = new Image();
    image.src = source;
    try {
      await image.decode();
      const decodedMs = now();
      frames.push({
        receivedMs, decodedMs, jpegBytes, payloadBytes,
        width: image.naturalWidth, height: image.naturalHeight,
      });
    } finally {
      image.removeAttribute('src');
    }
  };

  if (config.url) {
    phase('stream connection');
    const response = await fetch(config.url, {
      cache: 'no-store', credentials: 'omit', redirect: 'error',
      signal: AbortSignal.timeout(15000 + Math.ceil(3000 * config.count / config.fps)),
    });
    if (!response.ok || !response.body) throw new Error('No MJPEG body');
    phase('multipart read');
    for await (const { jpeg, payloadBytes } of parts(response.body.getReader())) {
      const received = now();
      const url = URL.createObjectURL(new Blob([jpeg], { type: 'image/jpeg' }));
      try {
        await decode(url, received, jpeg.length, payloadBytes);
      } finally {
        URL.revokeObjectURL(url);
      }
      if (frames.length === config.count) break;
      phase('multipart read');
    }
  } else {
    const budget = Math.max(16, Math.round(1000 / config.fps));
    for (let i = 0; i < config.count; i++) {
      phase('frame command or target validation');
      const before = now();
      const frame = await invoke('capture_dcc_live_frame', {
        dcc: 'fixture', pid: config.pid, maxWidth: config.width, quality: config.quality,
      });
      const received = now();
      const url = frame?.frameUrl;
      if (!frame?.ok || !frame.liveWindowFound || frame.iconic || frame.pid !== config.pid
        || !url?.startsWith(JPEG_PREFIX)) throw new Error('Invalid frame or target lost');
      const padding = url.endsWith('==') ? 2 : Number(url.endsWith('='));
      const bytes = (url.length - JPEG_PREFIX.length) * 3 / 4 - padding;
      // Schedule the next poll from IPC completion, as in the single-view workbench.
      const delay = Math.max(1, budget - (received - before));
      const wait = i + 1 < config.count ? new Promise(resolve => setTimeout(resolve, delay)) : null;
      await decode(url, received, bytes, url.length);
      if (frame.width !== frames[i].width || frame.height !== frames[i].height) {
        throw new Error('Decoded dimensions changed');
      }
      await wait;
    }
  }

  phase('final clock calibration');
  const end = await calibrate(invoke, now);
  const offset = (start.offset + end.offset) / 2;
  const clockErrorMs = Math.max(start.error, end.error) + Math.abs(end.offset - start.offset) / 2 + 0.1;
  for (const frame of frames) {
    frame.receivedMs += offset;
    frame.decodedMs += offset;
  }
  return { clockErrorMs, frames };
}

if (typeof module !== 'undefined') {
  module.exports = { parts, calibrate, measure };
} else {
  window.addEventListener('DOMContentLoaded', async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    let phase = 'setup';
    const result = await measure(invoke, () => performance.now(), value => { phase = value; }).catch(() => null);
    await invoke('viewport_finish', { result, phase });
  }, { once: true });
}
