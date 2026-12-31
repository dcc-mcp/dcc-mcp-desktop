#!/usr/bin/env node
/**
 * Automated UI/UX E2E Verification Suite for dcc-mcp-desktop (Zero external deps).
 *
 * Dual-mode architecture (industry standard for Tauri v2 desktop apps):
 * 1. Headless CI Mode (default): serves the built `dist/` bundle + deterministic
 *    local Mock CueMesh HTTP/SSE server + Tauri IPC stub inside headless Chrome/Edge
 *    driven via native Chrome DevTools Protocol (CDP over Node 22 WebSocket).
 * 2. Native WebView2 CDP Mode (`--cdp http://127.0.0.1:9333`): attaches directly
 *    to a live running dcc-mcp-desktop.exe with CDP bridge enabled (`CDP_PORT = 9333`).
 *
 * Usage:
 *   node scripts/tests/ui-e2e-automation.mjs
 *   node scripts/tests/ui-e2e-automation.mjs --out artifacts/e2e-report
 *   node scripts/tests/ui-e2e-automation.mjs --cdp http://127.0.0.1:9333
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRuntimeTripwire } from '../lib/e2e-runtime-tripwire.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const DIST_DIR = path.join(REPO_ROOT, 'dist');

function parseArgs(argv) {
  const opts = { cdp: null, cuemeshOrigin: null, outDir: null, width: 1360, height: 860 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--cdp') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        opts.cdp = next;
        i += 1;
      } else {
        opts.cdp = 'http://127.0.0.1:9333';
      }
    } else if (argv[i] === '--cuemesh-origin' && argv[i + 1]) opts.cuemeshOrigin = argv[++i];
    else if (argv[i] === '--out' && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
    else if (argv[i] === '--width' && argv[i + 1]) opts.width = Number(argv[++i]);
    else if (argv[i] === '--height' && argv[i + 1]) opts.height = Number(argv[++i]);
  }
  return opts;
}

function findChromiumBinary() {
  const candidates =
    process.platform === 'win32'
      ? [
          process.env.CHROME_PATH || process.env.CHROME_BIN,
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : process.platform === 'darwin'
        ? [
            process.env.CHROME_PATH,
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
          ]
        : [
            process.env.CHROME_PATH,
            '/usr/bin/google-chrome',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/microsoft-edge',
          ];
  for (const bin of candidates) {
    if (bin && fs.existsSync(bin)) return bin;
  }
  return null;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

function startStaticDistServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      let filePath = path.join(DIST_DIR, urlPath === '/' ? 'index.html' : urlPath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(DIST_DIR, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, origin: `http://127.0.0.1:${port}` });
    });
  });
}

function startMockCueMeshServer() {
  const nowIso = new Date().toISOString();
  const state = {
    sessions: [
      {
        id: 'personal_voxy-lead',
        agent_id: 'voxy-lead',
        status: 'open',
        title: 'Voxy Personal Inbox',
        pinned: true,
        is_default_inbox: true,
        updated_at: nowIso,
      },
      {
        id: 'ses_voice_demo',
        agent_id: 'voxy-lead',
        status: 'open',
        title: 'Maya Lighting Voice Review',
        pinned: false,
        thread_kind: 'voice',
        has_voice: true,
        project_dir: '/studio/maya-lighting-shot01',
        updated_at: nowIso,
      },
      {
        id: 'ses_branch_demo',
        agent_id: 'voxy-lead',
        status: 'open',
        title: 'Rigging Pipeline Investigation',
        pinned: false,
        worktree_path: '/studio/rig-wt',
        git_branch: 'feat/fk-ik',
        updated_at: nowIso,
      },
      {
        id: 'ses_empty_cleanup_01',
        agent_id: 'voxy-lead',
        status: 'open',
        title: 'ses_empty_cleanup_01',
        pinned: false,
        updated_at: nowIso,
      },
    ],
    deletedIds: [],
    compactedCount: 0,
  };

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const p = url.pathname;
      const method = req.method || 'GET';

      const corsOrigin = req.headers.origin || '*';
      const corsHeaders = {
        'Access-Control-Allow-Origin': corsOrigin,
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept, Idempotency-Key, If-Match',
        'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
      };

      const sendJson = (code, payload) => {
        res.writeHead(code, {
          'Content-Type': 'application/json; charset=utf-8',
          ...corsHeaders,
        });
        res.end(JSON.stringify(payload));
      };

      if (method === 'OPTIONS') {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
      }

      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        let body = {};
        try {
          if (rawBody) body = JSON.parse(rawBody);
        } catch {
          // ignore
        }

        if (p === '/api/v1/health' || p === '/api/v1/runtime') {
          return sendJson(200, {
            status: 'ok',
            version: '0.6.0-e2e',
            mode: 'local',
            database: 'sqlite',
          });
        }
        if (p === '/api/v1/bots' || p === '/api/v1/channels') {
          return sendJson(200, { bots: [], channels: [] });
        }
        if (p === '/api/v1/agents') {
          return sendJson(200, {
            agents: [
              {
                id: 'voxy-lead',
                name: 'Voxy',
                provider: 'codex',
                avatar: 'classic',
                description: 'Lead DCC Control Plane Agent',
                instructions: 'Coordinate DCC tasks.',
                model: 'gpt-5.4',
                isLead: true,
              },
              {
                id: 'maya-td-bot',
                name: 'Maya Lighting TD',
                provider: 'codex',
                avatar: 'cube',
                description: 'Lookdev & Arnold Lighting Specialist',
                instructions: 'Inspect Maya shaders.',
                model: 'gpt-5.4',
              },
              {
                id: 'blender-rig-bot',
                name: 'Blender Rig Bot',
                provider: 'claude-code',
                avatar: 'prism',
                description: 'Rigging & Skinning Automation',
                instructions: 'Check armature weights.',
                model: 'sonnet',
              },
            ],
          });
        }
        if (p === '/api/v1/runtimes') {
          return sendJson(200, { runtimes: [] });
        }
        if (p === '/api/v1/sessions/search') {
          const q = (url.searchParams.get('q') || '').toLowerCase();
          const hits = state.sessions
            .filter((s) => !q || s.title.toLowerCase().includes(q) || s.id.includes(q))
            .map((s) => ({
              session_id: s.id,
              agent_id: s.agent_id,
              title: s.title,
              thread_kind: s.thread_kind || null,
              has_voice: Boolean(s.has_voice),
              updated_at: s.updated_at,
              matched_snippets: [
                {
                  role: 'assistant',
                  snippet: `Matched historical record inside "${s.title}" for "${q}"`,
                },
              ],
            }));
          return sendJson(200, { sessions: hits });
        }
        if (p === '/api/v1/sessions/cleanup' && method === 'POST') {
          const before = state.sessions.length;
          state.sessions = state.sessions.filter((s) => !s.id.startsWith('ses_empty_'));
          return sendJson(200, { deleted_count: before - state.sessions.length });
        }
        if (p === '/api/v1/sessions' && method === 'GET') {
          return sendJson(200, { sessions: state.sessions });
        }
        if (p === '/api/v1/sessions' && method === 'POST') {
          const created = {
            id: `ses_new_${Date.now()}`,
            agent_id: body.agent_id || 'voxy-lead',
            status: 'open',
            title: body.title || 'New Conversation',
            pinned: false,
            updated_at: new Date().toISOString(),
          };
          state.sessions.unshift(created);
          return sendJson(201, created);
        }
        const ctxMatch = p.match(/^\/api\/v1\/sessions\/([^/]+)\/context$/);
        if (ctxMatch) {
          const sid = decodeURIComponent(ctxMatch[1]);
          const s = state.sessions.find((x) => x.id === sid);
          return sendJson(200, {
            session_id: sid,
            title: s?.title || sid,
            agent_id: s?.agent_id || 'voxy-lead',
            message_count: 4,
            formatted_digest: `- User: Check Maya keylight intensity\n- Assistant: Set keylight exposure to 2.4 EV and verified shadow maps.`,
          });
        }
        const usageMatch = p.match(/^\/api\/v1\/sessions\/([^/]+)\/usage$/);
        if (usageMatch) {
          return sendJson(200, {
            sessionId: decodeURIComponent(usageMatch[1]),
            usage: {
              contextUsed: state.compactedCount > 0 ? 18400 : 84000,
              contextWindow: 200000,
              usedPercent: state.compactedCount > 0 ? 9 : 42,
              cacheHitPercent: 78,
              total: { inputTokens: 120000, outputTokens: 14500 },
            },
            config: {
              autoCompactEnabled: true,
              autoCompactThreshold: 85,
              keepRecentMessages: 12,
            },
            compaction:
              state.compactedCount > 0
                ? {
                    count: state.compactedCount,
                    savedTokens: 65600,
                    mode: 'managed',
                  }
                : null,
            rateLimits: {
              limits: [{ label: 'Codex 5h Window', usedPercent: 24 }],
            },
          });
        }
        const compactMatch = p.match(/^\/api\/v1\/sessions\/([^/]+)\/compact$/);
        if (compactMatch && method === 'POST') {
          state.compactedCount += 1;
          return sendJson(200, {
            ok: true,
            usage: {
              contextUsed: 18400,
              contextWindow: 200000,
              usedPercent: 9,
              cacheHitPercent: 78,
              total: { inputTokens: 120000, outputTokens: 14500 },
            },
            compaction: {
              count: state.compactedCount,
              savedTokens: 65600,
              mode: 'managed',
            },
          });
        }
        const sessMatch = p.match(/^\/api\/v1\/sessions\/([^/]+)$/);
        if (sessMatch) {
          const sid = decodeURIComponent(sessMatch[1]);
          if (method === 'DELETE') {
            state.sessions = state.sessions.filter((s) => s.id !== sid);
            state.deletedIds.push(sid);
            return sendJson(200, { ok: true });
          }
          if (method === 'PATCH') {
            const s = state.sessions.find((x) => x.id === sid);
            if (s) Object.assign(s, body);
            return sendJson(200, s || { id: sid });
          }
        }
        if (p.endsWith('/messages')) {
          return sendJson(200, { messages: [], event_cursor: 0 });
        }
        if (p.includes('/personal/') && p.endsWith('/timeline')) {
          return sendJson(200, {
            session: { id: 'personal_voxy-lead', agent_id: 'voxy-lead', updated_at: nowIso },
            identity_name: 'Voxy',
            messages: [
              {
                id: 'm1',
                seq: 1,
                role: 'user',
                content: 'Hello Voxy',
                created_at: nowIso,
              },
              {
                id: 'm2',
                seq: 2,
                role: 'assistant',
                content: 'Ready to assist with your DCC scenes.',
                created_at: nowIso,
              },
            ],
            has_more: false,
            earliest_seq: 1,
            event_cursor: 2,
            episodes: [
              {
                summary:
                  'user: [Proactive Check-in · auto_heartbeat] - World Sensor Snapshot: live_dcc=none',
              },
            ],
            memory_gauge: { lines: 12, max_lines: 200, pct: 6 },
          });
        }
        if (p === '/api/v1/web-auth/network' || p === '/api/v1/mobile/network') {
          return sendJson(200, {
            bind: '0.0.0.0:48921',
            port: 48921,
            mode: 'lan',
            loopback_only: false,
            relay_connected: false,
            lan_hosts: ['192.168.1.42'],
            paired_sessions: [],
          });
        }
        if ((p === '/api/v1/web-auth/pair' || p === '/api/v1/mobile/pair/ticket') && method === 'POST') {
          return sendJson(200, {
            ticket: 'tkt_e2e_demo_9911',
            expires_at: Math.floor(Date.now() / 1000) + 300,
            primary_redeem_url: 'http://192.168.1.42:48921/auth/pair?ticket=tkt_e2e_demo_9911',
            redeem_urls: ['http://192.168.1.42:48921/auth/pair?ticket=tkt_e2e_demo_9911'],
            lan_hosts: ['192.168.1.42'],
          });
        }
        if (p === '/api/v1/relay/status') {
          return sendJson(200, {
            enabled: false,
            connected: false,
            relay_url: '',
            node_id: '',
            state: 'disabled',
          });
        }
        if (p === '/api/v1/dcc/instances') {
          return sendJson(200, { instances: [] });
        }
        if (p === '/api/v1/client/state') {
          if (method === 'POST') {
            state.clientState = body;
            return sendJson(200, { ok: true });
          }
          return sendJson(200, { connected: Boolean(state.clientState), state: state.clientState ?? null });
        }
        if (p === '/api/v1/client/actions/stream') {
          const originHdr = req.headers.origin || '*';
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'Access-Control-Allow-Origin': originHdr,
            'Access-Control-Allow-Credentials': 'true',
          });
          res.write(': connected\n\n');
          state.actionStreams = state.actionStreams || [];
          state.actionStreams.push(res);
          const hb = setInterval(() => {
            if (!res.writableEnded) res.write(': ping\n\n');
          }, 10000);
          res.on('close', () => {
            clearInterval(hb);
            state.actionStreams = (state.actionStreams || []).filter((r) => r !== res);
          });
          return;
        }
        if (p === '/api/v1/runs') {
          return sendJson(200, { runs: [] });
        }
        // Default benign JSON for background polls (feed, goals, plugins, etc.)
        return sendJson(200, { ok: true, items: [], artifacts: [], active: [], recent: [] });
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, origin: `http://127.0.0.1:${port}`, state });
    });
  });
}

class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.runtimeTripwire = createRuntimeTripwire({
      // The deterministic fixture does not implement every optional background
      // endpoint. Keep those known connection failures out of the application
      // error assertion; any other console error still fails the suite.
      ignoreConsoleErrors: [
        /Failed to load resource/i,
        /ERR_CONNECTION_REFUSED/i,
        /127\.0\.0\.1:18789/i,
      ],
    });
    this.consoleErrors = this.runtimeTripwire.consoleErrors;
    this.pageErrors = this.runtimeTripwire.pageErrors;
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      }
      this.runtimeTripwire.observe(msg);
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval failed',
      );
    }
    return res.result?.value;
  }

  async waitFor(predicateExpr, timeoutMs = 10000, label = predicateExpr) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const ok = await this.eval(`Boolean(${predicateExpr})`);
      if (ok) return true;
      await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
  }

  async screenshot(outFile) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, Buffer.from(data, 'base64'));
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function connectCdp(cdpHttpOrigin) {
  let targets = [];
  for (let i = 0; i < 40; i++) {
    try {
      const resp = await fetch(`${cdpHttpOrigin}/json/list`);
      if (resp.ok) {
        targets = await resp.json();
        // Select the primary desktop main window target (skip tray webview, DevTools, extensions).
        const page =
          targets.find(
            (t) =>
              t.type === 'page' &&
              t.webSocketDebuggerUrl &&
              !/tray\.html|^devtools:|^chrome-extension:/i.test(String(t.url || '')),
          ) || targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) {
          const ws = new WebSocket(page.webSocketDebuggerUrl);
          await new Promise((resolve, reject) => {
            ws.addEventListener('open', resolve, { once: true });
            ws.addEventListener('error', reject, { once: true });
          });
          return new CdpSession(ws);
        }
      }
    } catch {
      // retry until browser binds CDP port
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Could not connect to CDP at ${cdpHttpOrigin}`);
}

async function runUiSuite(argv) {
  const opts = parseArgs(argv);
  const report = {
    startedAt: new Date().toISOString(),
    mode: opts.cdp ? 'live-cdp' : 'headless',
    tests: [],
    passed: false,
    error: null,
  };
  const recordSkipped = (name, reason) => {
    report.tests.push({ name, status: 'skipped', durationMs: 0, reason });
    console.log(`  SKIP  ${name} — ${reason}`);
  };
  const record = async (name, fn) => {
    const t0 = Date.now();
    try {
      await fn();
      const ms = Date.now() - t0;
      report.tests.push({ name, status: 'pass', durationMs: ms });
      console.log(`  PASS  ${name} (${ms}ms)`);
    } catch (err) {
      const ms = Date.now() - t0;
      const diag = cdp
        ? await cdp
            .eval(
              `({ url: location.href, threads: [...document.querySelectorAll('[data-testid^="thread-row-"]')].map(e => e.getAttribute('data-testid')), text: document.body.innerText.slice(0, 400) })`,
            )
            .catch(() => null)
        : null;
      report.tests.push({
        name,
        status: 'fail',
        durationMs: ms,
        error: String(err),
        diag,
        runtimeIssues: {
          pageErrors: [...(cdp?.pageErrors ?? [])],
          consoleErrors: [...(cdp?.consoleErrors ?? [])],
        },
      });
      console.error(`  FAIL  ${name} (${ms}ms): ${err instanceof Error ? err.message : err}`);
      if (diag) console.error('  DIAG ', JSON.stringify(diag));
      if (cdp?.pageErrors?.length) console.error('  PAGE_ERRORS ', cdp.pageErrors);
      if (cdp?.consoleErrors?.length) console.error('  CONSOLE_ERRORS ', cdp.consoleErrors);
      throw err;
    }
  };

  let staticSrv = null;
  let mockSrv = null;
  let browserProc = null;
  let userDataDir = null;
  let cdp = null;
  let failure = null;

  try {
    if (!opts.cdp) {
      assert.ok(fs.existsSync(path.join(DIST_DIR, 'index.html')), 'dist/index.html missing — run npm run build first');
      const bin = findChromiumBinary();
      assert.ok(bin, 'No Chrome/Edge binary found for headless E2E');

      staticSrv = await startStaticDistServer();
      mockSrv = await startMockCueMeshServer();
      const debugPort = 19222 + Math.floor(Math.random() * 2000);
      userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-e2e-profile-'));

      browserProc = spawn(
        bin,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-first-run',
          '--no-default-browser-check',
          `--window-size=${opts.width},${opts.height}`,
          `--remote-debugging-port=${debugPort}`,
          `--user-data-dir=${userDataDir}`,
          'about:blank',
        ],
        { stdio: 'ignore' },
      );

      cdp = await connectCdp(`http://127.0.0.1:${debugPort}`);
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: opts.width,
        height: opts.height,
        deviceScaleFactor: 1,
        mobile: false,
      });

      // Pre-seed CueMesh endpoint + Codex+Dots mode into localStorage before page scripts run.
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `
          window.localStorage.setItem('cuemesh_base_url', ${JSON.stringify(mockSrv.origin)});
          window.localStorage.setItem('dcc_buddy_workbench_prefs_v2', JSON.stringify({
            workspaceMode: 'codex-dots',
            locale: 'zh-CN',
            theme: 'dark',
          }));
        `,
      });
      await cdp.send('Page.navigate', {
        url: `${staticSrv.origin}/?cuemesh=${encodeURIComponent(mockSrv.origin)}`,
      });
    } else {
      cdp = await connectCdp(opts.cdp);
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
    }

    if (opts.cdp) {
      await record('1. Real desktop window boot, contract snapshot, and zero horizontal overflow', async () => {
        await cdp.waitFor(
          `Boolean(window.__DCC_CONTRACT__?.snapshot?.()?.workbenchRootAlive)`,
          15000,
          'Real desktop workbench root alive',
        );
        const metrics = await cdp.eval(`({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          snapshot: window.__DCC_CONTRACT__.snapshot(),
          invariants: window.__DCC_CONTRACT__.checkInvariants(),
        })`);
        assert.ok(
          metrics.scrollWidth <= metrics.innerWidth + 2,
          `Horizontal overflow detected: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
        );
        assert.equal(metrics.snapshot.errorBoundaryVisible, false, 'RootErrorBoundary must not be visible');
        assert.equal(metrics.invariants.ok, true, `Invariants failed: ${JSON.stringify(metrics.invariants.checks.filter((c) => !c.ok))}`);
        if (opts.outDir) await cdp.screenshot(path.join(opts.outDir, '01-real-window-boot.png'));
      });
      recordSkipped(
        '2. Right-click thread context menu, cross-thread reference, and deletion',
        'Uses synthetic mock session IDs (ses_voice_demo / ses_empty_cleanup_01) in headless fixture mode.',
      );
      recordSkipped(
        '3. GrokBot mode roster, collapsible 56px mini mascot rail, and Create Bot modal',
        'Legacy GrokBot layout check applies to headless mock seed only; workspace mode switching is verified by desktop-e2e-scenarios.',
      );
      recordSkipped(
        '4. Codex two-column Settings layout, search filter, and QR pairing plate',
        'Headless mock settings layout check; real window settings verified via __DCC_CONTRACT__ invariants.',
      );
      if (opts.cuemeshOrigin) {
        await record('5. Real CueMesh backend reachability from live desktop session', async () => {
          const base = opts.cuemeshOrigin.replace(/\/$/, '');
          let okStatus = 0;
          for (const endpoint of ['/api/v1/daemon/status', '/api/v1/health', '/health']) {
            try {
              const resp = await fetch(`${base}${endpoint}`);
              if (resp.ok) {
                okStatus = resp.status;
                break;
              }
              okStatus = resp.status;
            } catch {
              // try next health endpoint
            }
          }
          assert.equal(okStatus, 200, `Isolated CueMesh health check failed on ${base}: HTTP ${okStatus}`);
        });
      } else {
        recordSkipped(
          '5. Surface Bridge state mirror and agent-dispatched UI action over SSE',
          'No mock server or --cuemesh-origin supplied in live --cdp attach mode.',
        );
      }
    } else {
    await record('1. Boot, patrol banner hidden, and zero horizontal overflow', async () => {
      await cdp.waitFor(
        `document.querySelector('aside[aria-label="DCC Buddy Threads Sidebar"], [data-testid="muse-sidebar"], [data-testid="muse-compact-rail"]') !== null`,
        15000,
        'workspace sidebar mounted',
      );
      await cdp.waitFor(
        `document.querySelector('[data-testid="thread-row-ses_voice_demo"]') !== null`,
        10000,
        'Mock sessions hydrated into sidebar',
      );
      const metrics = await cdp.eval(`({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        bodyText: document.body.innerText,
      })`);
      assert.ok(
        metrics.scrollWidth <= metrics.innerWidth + 2,
        `Horizontal overflow detected: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
      );
      assert.ok(
        !metrics.bodyText.includes('[Proactive Check-in') &&
          !metrics.bodyText.includes('World Sensor Snapshot:'),
        'System patrol leaked into foreground chat or archive banner!',
      );
    });

    await record('2. Right-click thread context menu, cross-thread reference, and deletion', async () => {
      // Dispatch right-click on voice thread row and assert custom menu appears
      await cdp.eval(`(() => {
        const row = document.querySelector('[data-testid="thread-row-ses_voice_demo"]');
        const rect = row.getBoundingClientRect();
        row.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true, clientX: rect.left + 40, clientY: rect.top + 10
        }));
      })()`);
      await cdp.waitFor(
        `document.querySelector('[data-testid="thread-context-menu"]') !== null`,
        5000,
        'Custom right-click thread context menu',
      );
      if (opts.outDir) await cdp.screenshot(path.join(opts.outDir, '01-codex-context-menu.png'));

      // Click first menuitem ("Reference in current chat")
      await cdp.eval(`document.querySelector('[data-testid="thread-context-menu"] button[role="menuitem"]').click()`);
      await cdp.waitFor(
        `document.body.innerText.includes('Maya Lighting Voice Review') && document.body.innerText.includes('引用对话')`,
        5000,
        'Referenced thread chip attached to composer',
      );

      // Right-click empty thread and delete it
      await cdp.eval(`(() => {
        const row = document.querySelector('[data-testid="thread-row-ses_empty_cleanup_01"]');
        const rect = row.getBoundingClientRect();
        row.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true, clientX: rect.left + 40, clientY: rect.top + 10
        }));
      })()`);
      await cdp.waitFor(
        `document.querySelector('[data-testid="thread-context-menu"]') !== null`,
        4000,
        'Context menu on empty thread',
      );
      await cdp.eval(`(() => {
        const items = [...document.querySelectorAll('[data-testid="thread-context-menu"] button[role="menuitem"]')];
        items[items.length - 1].click();
      })()`);
      await cdp.waitFor(
        `document.querySelector('[data-testid="thread-row-ses_empty_cleanup_01"]') === null`,
        5000,
        'Empty thread deleted from sidebar',
      );
    });

    await record('3. Workspace mode menu exposes only the supported Muse and Studio layouts', async () => {
      const trigger = `[...document.querySelectorAll('aside button')].find(b => /研发工作台|Bots 与项目|专注助理/.test(b.textContent.trim()))`;
      const opened = await cdp.eval(`(() => {
        const btn = ${trigger};
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      assert.equal(opened, true, 'Workspace mode switcher button must be available');
      await cdp.waitFor(
        `[...document.querySelectorAll('button')].some(b => b.textContent.trim() === '专注助理')`,
        4000,
        'workspace mode menu open',
      );
      const labels = await cdp.eval(`[...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(text => ['专注助理', '专员名册', 'Bots 与项目'].includes(text))`);
      assert.ok(labels.includes('专注助理'), `Muse option missing: ${JSON.stringify(labels)}`);
      assert.ok(labels.includes('Bots 与项目'), `Studio option missing: ${JSON.stringify(labels)}`);
      assert.equal(
        labels.includes('专员名册'),
        false,
        'Retired Grok Bots mode must not reappear; it now normalizes to Studio',
      );
      // Close the menu without changing the active Studio layout.
      const closed = await cdp.eval(`(() => {
        const btn = ${trigger};
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      assert.equal(closed, true, 'Workspace mode switcher must close the open menu');
      await cdp.waitFor(
        `[...document.querySelectorAll('button')].every(b => b.textContent.trim() !== '专注助理')`,
        3000,
        'workspace mode menu closed',
      );
    });

    await record('4. Codex two-column Settings layout, search filter, and QR pairing plate', async () => {
      // Navigate to Settings via ActivityRail or GrokBot footer button
      await cdp.eval(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b =>
          /设置|Settings/i.test(b.getAttribute('title') || b.getAttribute('aria-label') || b.textContent || '')
        );
        btn.click();
      })()`);
      await cdp.waitFor(
        `document.querySelector('[data-testid="codex-settings-workspace"]') !== null`,
        5000,
        'Codex two-column settings mounted',
      );
      await cdp.waitFor(
        `document.querySelector('[data-testid="reasoning-mode-hidden"]') !== null`,
        4000,
        'Muse IM hidden reasoning mode card visible',
      );
      await cdp.eval(`document.querySelector('[data-testid="reasoning-mode-hidden"]').click()`);
      await cdp.waitFor(
        `document.querySelector('[data-testid="reasoning-mode-hidden"]')?.getAttribute('aria-pressed') === 'true' && /正在输入|Typing/i.test(document.querySelector('[data-testid="activity-style-preview"]')?.textContent || '')`,
        3000,
        'Hidden execution preview rendered',
      );
      if (opts.outDir) await cdp.screenshot(path.join(opts.outDir, '04-codex-settings.png'));

      // Switch to Mobile Pairing tab and generate QR code
      await cdp.eval(`document.querySelector('[data-testid="settings-tab-mobile"]').click()`);
      await cdp.waitFor(
        `[...document.querySelectorAll('button')].some(b => /生成手机扫码配对码/.test(b.textContent))`,
        5000,
        'Mobile pairing card visible',
      );
      await cdp.eval(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => /生成手机扫码配对码/.test(b.textContent));
        btn.click();
      })()`);
      await cdp.waitFor(
        `document.querySelector('[data-testid="wecom-qr-plate"] svg path') !== null`,
        5000,
        'ISO QR SVG rendered',
      );
      if (opts.outDir) await cdp.screenshot(path.join(opts.outDir, '05-mobile-qr-pairing.png'));

      // Switch to Debug/Automation tab and assert CDP bridge card mounts
      await cdp.eval(`document.querySelector('[data-testid="settings-tab-debug"]').click()`);
      await cdp.waitFor(
        `document.querySelector('h1')?.textContent?.includes('调试与自动化')`,
        4000,
        'Debug CDP settings tab rendered',
      );
    });

    await record('5. Surface Bridge state mirror and agent-dispatched UI action over SSE', async () => {
      if (mockSrv) {
        // Wait up to 3s for debounced POST /api/v1/client/state mirror
        const start = Date.now();
        while (!mockSrv.state.clientState && Date.now() - start < 3000) {
          await new Promise((r) => setTimeout(r, 100));
        }
        assert.ok(mockSrv.state.clientState, 'Desktop must push surface state to CueMesh');
        assert.ok(
          Array.isArray(mockSrv.state.clientState.supportedActions) &&
            mockSrv.state.clientState.supportedActions.includes('navigate_view'),
          'Surface state must advertise currently available UI actions',
        );
        if (mockSrv.state.clientState.activeView === 'settings') {
          assert.ok(
            !mockSrv.state.clientState.supportedActions.includes('open_url'),
            'Settings view must not advertise right-pane-only open_url action',
          );
        }
        // Dispatch navigate_view + open_report over live SSE action stream
        const streams = mockSrv.state.actionStreams || [];
        assert.ok(streams.length > 0, 'Desktop must hold an active /api/v1/client/actions/stream SSE');
        const emitAction = (seq, action, params) => {
          const ev = JSON.stringify({
            seq,
            id: `act_e2e_${seq}`,
            action,
            params,
            createdAt: new Date().toISOString(),
          });
          for (const res of streams) {
            if (!res.writableEnded) res.write(`id: ${seq}\nevent: client.action\ndata: ${ev}\n\n`);
          }
        };
        emitAction(1, 'navigate_view', { view: 'home' });
        const homeStart = Date.now();
        while (
          !(
            Array.isArray(mockSrv.state.clientState?.supportedActions) &&
            mockSrv.state.clientState.supportedActions.includes('open_url')
          ) &&
          Date.now() - homeStart < 3000
        ) {
          await new Promise((r) => setTimeout(r, 100));
        }
        assert.ok(
          Array.isArray(mockSrv.state.clientState?.supportedActions) &&
            mockSrv.state.clientState.supportedActions.includes('open_url'),
          'Surface state on home view must advertise right-pane UI actions',
        );
        emitAction(2, 'open_report', {
          title: 'Agent Hotspot Briefing',
          markdown: '# Live Surface Bridge OK\n\nAgent opened this report directly in the right pane.',
        });
        await cdp.waitFor(
          `document.body.innerText.includes('Agent Hotspot Briefing') && document.body.innerText.includes('Live Surface Bridge OK')`,
          5000,
          'Agent-dispatched report rendered in Desktop right split pane',
        );
        const homeStateStart = Date.now();
        while (
          (!mockSrv.state.clientState ||
            mockSrv.state.clientState.activeView !== 'home' ||
            !mockSrv.state.clientState.supportedActions?.includes('open_url')) &&
          Date.now() - homeStateStart < 3000
        ) {
          await new Promise((r) => setTimeout(r, 100));
        }
        assert.equal(
          mockSrv.state.clientState?.activeView,
          'home',
          'Surface state must update activeView to home after navigate_view',
        );
        assert.ok(
          mockSrv.state.clientState?.supportedActions?.includes('open_url'),
          'Home view surface state must advertise open_url',
        );
        if (opts.outDir) await cdp.screenshot(path.join(opts.outDir, '06-surface-bridge-action.png'));
      } else {
        recordSkipped(
          '5. Surface Bridge state mirror and agent-dispatched UI action over SSE',
          'Mock server not active; pass --cuemesh-origin for real backend verification.',
        );
      }
    });
    }

    await record('6. Zero uncaught page exceptions or console errors', async () => {
      assert.equal(cdp.pageErrors.length, 0, `Uncaught page errors: ${cdp.pageErrors.join('; ')}`);
      assert.equal(cdp.consoleErrors.length, 0, `Console errors: ${cdp.consoleErrors.join('; ')}`);
    });

    report.finishedAt = new Date().toISOString();
    report.passed = true;
    console.log(`\nALL ${report.tests.length} AUTOMATED UI E2E SUITES PASSED.`);
  } catch (error) {
    failure = error;
    report.passed = false;
    report.error = error instanceof Error ? error.stack || error.message : String(error);
    throw error;
  } finally {
    try {
      cdp?.close();
      if (browserProc) {
        try {
          browserProc.kill();
        } catch {
          // ignore
        }
      }
      staticSrv?.server?.close();
      mockSrv?.server?.close();
      if (userDataDir) {
        try {
          fs.rmSync(userDataDir, { recursive: true, force: true });
        } catch {
          // Best-effort removal of the temporary browser profile; Windows may
          // still hold files briefly while the killed browser process exits.
        }
      }
    } catch (error) {
      console.error('Cleanup warning:', error);
    }
    report.finishedAt ??= new Date().toISOString();
    let reportError = null;
    if (opts.outDir) {
      try {
        fs.mkdirSync(opts.outDir, { recursive: true });
        fs.writeFileSync(path.join(opts.outDir, 'report.json'), JSON.stringify(report, null, 2));
      } catch (error) {
        reportError = error;
        console.error('Failed to write report.json:', error);
      }
    }
    if (reportError && !failure) throw reportError;
    if (reportError) {
      console.error('Original UI E2E failure:', failure);
      throw failure;
    }
  }
}

export async function run(argv = process.argv.slice(2)) {
  return runUiSuite(argv);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
