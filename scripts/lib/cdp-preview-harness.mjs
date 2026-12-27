#!/usr/bin/env node
/**
 * Shared cross-platform, zero-dependency Chromium/Edge CDP + static dist preview harness
 * for AI-native UI audit and Bombadil chaos invariant verification in local & GitHub Actions CI.
 */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
};

/**
 * Requests eligible for deterministic fault injection in the preview fixture.
 * Keep boot/discovery health endpoints and event streams reliable so one
 * injected failure cannot prevent the explorer from ever reaching the UI.
 */
export function isFaultEligiblePreviewRequest(method, pathname) {
  if (method === 'OPTIONS') return false;
  if (!pathname.startsWith('/api/')) return false;
  if (pathname === '/api/health' || pathname === '/api/v1/runtime') return false;
  if (pathname.endsWith('/events') || pathname.endsWith('/stream')) return false;
  return true;
}

export function findBrowserBinary() {
  const envBin = process.env.CHROME_BIN || process.env.CHROMIUM_BIN || process.env.EDGE_BIN;
  if (envBin && fs.existsSync(envBin)) return envBin;

  const candidates =
    process.platform === 'win32'
      ? [
          // Prefer Chrome over Edge on Windows because Edge Startup Boost can exit 0 on --headless=new.
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/snap/bin/chromium',
            '/usr/bin/microsoft-edge',
          ];

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }

  if (process.platform !== 'win32') {
    for (const cmd of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge']) {
      try {
        const resolved = execFileSync('which', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        if (resolved && fs.existsSync(resolved)) return resolved;
      } catch {
        // continue
      }
    }
  }
  return null;
}

export async function startDistPreviewServer(
  distDir = path.resolve(process.cwd(), 'dist'),
  options = {},
) {
  const resolvedDist = path.resolve(distDir);
  if (!fs.existsSync(path.join(resolvedDist, 'index.html'))) {
    throw new Error(`dist/index.html not found at ${resolvedDist}. Run \`npm run build\` first.`);
  }

  const faultRate = Math.max(0, Math.min(0.5, Number(options?.faultRate) || 0));
  let faultState = (Number(options?.seed) || 1337) >>> 0;
  const nextFaultRoll = () => {
    faultState = (faultState + 0x6d2b79f5) | 0;
    let t = Math.imul(faultState ^ (faultState >>> 15), 1 | faultState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let injectedFaults = 0;
  const faultsByRoute = new Map();

  const nowIso = new Date().toISOString();
  const sessions = [
    {
      id: 'personal_voxy-lead',
      agent_id: 'voxy-lead',
      title: 'DCC Buddy · Personal Agent',
      pinned: true,
      updated_at: nowIso,
    },
  ];

  const sendJson = (req, res, payload, status = 200) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': req.headers.origin || '*',
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] || 'Content-Type, Authorization',
    });
    res.end(JSON.stringify(payload));
  };

  const server = http.createServer((req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': req.headers.origin || '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] || 'Content-Type, Authorization',
      });
      res.end();
      return;
    }

    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const p = u.pathname;

    if (faultRate > 0 && isFaultEligiblePreviewRequest(req.method || 'GET', p) && nextFaultRoll() < faultRate) {
      injectedFaults += 1;
      faultsByRoute.set(p, (faultsByRoute.get(p) ?? 0) + 1);
      // Alternate between malformed partial payloads and transient 503 errors
      // across real API routes, not only the generic fallback response.
      if (injectedFaults % 2 === 1) {
        return sendJson(req, res, { ok: true, partial: true });
      }
      return sendJson(req, res, { ok: false, error: 'Injected chaos fault' }, 503);
    }

    if (p === '/health' || p === '/api/health') return sendJson(req, res, { status: 'ok', service: 'cuemesh', version: '0.4.2' });
    if (p === '/api/v1/runtime') return sendJson(req, res, { product: 'cuemesh', status: 'ok', api_version: '1', version: '0.4.2' });
    if (p === '/api/v1/gateway') return sendJson(req, res, { status: 'ok', version: '0.22.5', online: true });
    if (p === '/api/v1/agents') {
      return sendJson(req, res, {
        agents: [{ id: 'voxy-lead', name: 'DCC Buddy', avatar: 'fold', role: 'lead', online: true }],
      });
    }
    if (p === '/api/v1/sessions') {
      if (req.method === 'POST') {
        const created = {
          id: `ses_preview_${sessions.length + 1}`,
          agent_id: 'voxy-lead',
          title: 'New Conversation',
          pinned: false,
          updated_at: new Date().toISOString(),
        };
        sessions.push(created);
        return sendJson(req, res, created, 201);
      }
      return sendJson(req, res, { sessions });
    }
    if (p === '/api/v1/personal/voxy-lead/timeline') {
      return sendJson(req, res, {
        identity_name: 'DCC Buddy',
        session: sessions[0],
        messages: [],
        total_messages: 0,
        has_more: false,
        event_cursor: 0,
        episodes: [],
      });
    }
    if (p === '/api/v1/personal/voxy-lead/lanes') return sendJson(req, res, { active: [], recent: [] });
    if (p === '/api/v1/personal/voxy-lead/memory') {
      return sendJson(req, res, {
        workspace_path: '~/.dcc-buddy/memory',
        memory_md: '# DCC Buddy Memory\n\n- Active profile: Studio Pipeline\n',
        hash: 'mock-hash-v1',
        topics: [],
        episodes: [],
        logs: [],
        gauge: { used_bytes: 128, max_bytes: 65536, ratio: 0.002 },
      });
    }
    if (p === '/__assay/snapshot') {
      return sendJson(req, res, {
        generated_at: new Date().toISOString(),
        assay_cli_available: false,
        assay_version: null,
        hook_mode: 'observe',
        state_dir: null,
        platform_tokens: null,
        local_tokens: null,
        guardrails: {
          total_calls: 0,
          allowed: 0,
          denied: 0,
          enforced_denies: 0,
          p50_ms: 0,
          p95_ms: 0,
          self_correction_pct: 0,
          est_tokens_saved: 0,
          top_rules: [],
          recent_events: [],
        },
        watch: null,
      });
    }
    if (p === '/api/workspace/git-diff') {
      return sendJson(req, res, { files: [], totalAdded: 0, totalRemoved: 0 });
    }
    if (p === '/api/live/dccs') return sendJson(req, res, []);
    if (p === '/api/v1/artifacts/events' || p === '/api/v1/surface/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(': ok\n\n');
      req.on('close', () => res.end());
      return;
    }
    if (p.startsWith('/api/')) {
      return sendJson(req, res, { ok: true, items: [], instances: [], artifacts: [], tasks: [], schedules: [], approvals: [], events: [], messages: [] });
    }

    const rel = decodeURIComponent(p === '/' ? '/index.html' : p);
    let target = path.join(resolvedDist, rel);
    if (!target.startsWith(resolvedDist) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
      target = path.join(resolvedDist, 'index.html');
    }
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(target).pipe(res);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    url: `${origin}/?cuemesh=${encodeURIComponent(origin)}`,
    getInjectedFaultCount: () => injectedFaults,
    getInjectedFaultRoutes: () => Object.fromEntries([...faultsByRoute].sort(([a], [b]) => a.localeCompare(b))),
    close: () =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, 1500);
        timer.unref?.();
        server.close(() => {
          clearTimeout(timer);
          resolve();
        });
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
      }),
  };
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Poll a JSON endpoint until it responds, the deadline passes, or `shouldAbort`
 * reports that the underlying process died. `fetchImpl` and `sleep` are
 * injectable so the polling behaviour can be unit tested without a real server.
 */
export async function waitForJson(
  url,
  timeoutMs = 35000,
  { fetchImpl = fetch, sleep = defaultSleep, shouldAbort } = {},
) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (shouldAbort?.()) {
      throw new Error(`Aborted waiting for ${url}: browser process exited before CDP endpoint became ready`);
    }
    try {
      const res = await fetchImpl(url);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${url} after ${timeoutMs}ms`);
}

/**
 * Run `launchOnce` up to `attempts` times, returning the first success and
 * throwing the last error if every attempt fails. Used to absorb transient
 * headless-browser startup failures (slow port binding, stale profile locks).
 */
export async function withLaunchRetry({ attempts = 3, launchOnce, onAttemptFailure } = {}) {
  let lastErr;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await launchOnce(attempt);
    } catch (err) {
      lastErr = err;
      onAttemptFailure?.(attempt, err);
    }
  }
  throw lastErr;
}

export class CdpSession {
  constructor(wsUrl, { onException, onConsoleError, onEvent } = {}) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    // Reject in-flight commands on disconnect so runners can finish reporting
    // and reach cleanup instead of hanging on a promise that never settles.
    const failPending = (err) => {
      for (const { reject } of this.pending.values()) reject(err);
      this.pending.clear();
    };
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out connecting to CDP')), 20000);
      timer.unref?.();
      this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      this.ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP connection error')); }, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.method === 'Runtime.exceptionThrown' && onException) {
        const details = msg.params?.exceptionDetails;
        const raw = `${details?.url || ''} ${details?.exception?.description || ''} ${details?.text || ''}`;
        if (!raw.includes('chrome-extension://') && !raw.includes('extension://')) {
          onException(details);
        }
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error' && onConsoleError) {
        const args = Array.isArray(msg.params?.args) ? msg.params.args : [];
        const text = args
          .map((arg) => arg?.value ?? arg?.description ?? '')
          .filter(Boolean)
          .join(' ');
        if (text) onConsoleError(text);
      }
      if (msg.method && onEvent) {
        try {
          onEvent(msg);
        } catch {
          // Event observers must never break the command-response channel.
        }
      }
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else entry.resolve(msg.result);
      }
    });
    this.ws.addEventListener('close', () => failPending(new Error('CDP connection closed')));
    this.ws.addEventListener('error', () => failPending(new Error('CDP connection error')));
  }

  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command ${method} timed out`));
      }, 60000);
      timer.unref?.();
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async evalJs(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'JS evaluation failed');
    }
    return res.result?.value;
  }

  async screenshot(outFile) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(outFile, Buffer.from(res.data, 'base64'));
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

export async function launchHeadlessCdp({
  width = 1440,
  height = 900,
  port = 9229,
  userDataDir,
  onException,
  onConsoleError,
  onEvent,
} = {}) {
  const browser = findBrowserBinary();
  if (!browser) {
    throw new Error('No Chromium/Chrome/Edge binary found for headless CDP verification.');
  }

  // CI runners can be slow to bind the debugging port on a cold start. Make the
  // wait configurable and retry with a fresh profile so a transient stall or a
  // stale profile lock does not fail an otherwise healthy UI audit.
  const startupTimeoutMs = Number(process.env.CDP_STARTUP_TIMEOUT_MS) || 35000;
  const startAttempts = Math.max(1, Number(process.env.CDP_START_ATTEMPTS) || 3);

  return withLaunchRetry({
    attempts: startAttempts,
    onAttemptFailure: (attempt, err) => {
      console.error(
        `Headless browser CDP startup attempt ${attempt + 1}/${startAttempts} failed: ${err.message}`,
      );
    },
    launchOnce: async (attempt) => {
      // A distinct profile and debug port per attempt avoids reusing a lock or
      // a not-yet-released port left by a browser killed on a previous attempt.
      const attemptProfile = startAttempts > 1 ? `${userDataDir}-attempt-${attempt}` : userDataDir;
      const attemptPort = port + attempt;
      fs.mkdirSync(attemptProfile, { recursive: true });

      const browserArgs = [
        '--headless=new',
        `--remote-debugging-port=${attemptPort}`,
        `--user-data-dir=${attemptProfile}`,
        `--window-size=${width},${height}`,
        '--disable-gpu',
        '--disable-extensions',
        '--disable-component-extensions-with-background-pages',
        '--no-first-run',
        '--no-default-browser-check',
        '--remote-allow-origins=*',
      ];
      if (process.platform === 'linux') {
        browserArgs.push('--no-sandbox', '--disable-dev-shm-usage');
      }
      browserArgs.push('about:blank');

      // Keep stderr so an early browser exit can be reported with its cause
      // instead of a generic "Timed out" with no diagnostics.
      let stderrTail = '';
      const proc = spawn(browser, browserArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
      proc.stderr?.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk.toString()).slice(-4000);
      });

      let exited = false;
      let exitInfo = '';
      proc.once('exit', (code, signal) => {
        exited = true;
        exitInfo = `exit code ${code}${signal ? ` (signal ${signal})` : ''}`;
      });
      proc.once('error', (err) => {
        exited = true;
        exitInfo = `spawn error: ${err.message}`;
      });

      const cleanup = () => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
        try {
          fs.rmSync(attemptProfile, { recursive: true, force: true });
        } catch {
          // ignore
        }
      };

      try {
        const targets = await waitForJson(`http://127.0.0.1:${attemptPort}/json/list`, startupTimeoutMs, {
          shouldAbort: () => exited,
        });
        const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
        if (!pageTarget?.webSocketDebuggerUrl) {
          throw new Error(`CDP endpoint exposed no page target${stderrTail ? `: ${stderrTail}` : ''}`);
        }
        const cdp = new CdpSession(pageTarget.webSocketDebuggerUrl, { onException, onConsoleError, onEvent });
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width,
          height,
          deviceScaleFactor: 1,
          mobile: false,
        });
        return {
          browser,
          cdp,
          close: () => {
            cdp.close();
            cleanup();
          },
        };
      } catch (err) {
        const context = exited
          ? `browser exited early (${exitInfo})`
          : stderrTail
            ? `stderr: ${stderrTail}`
            : null;
        cleanup();
        if (context && !err.message.includes(context)) {
          err.message = `${err.message} — ${context}`;
        }
        throw err;
      }
    },
  });
}
