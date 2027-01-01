/**
 * Deterministic CueMesh + static `dist/` fixture server for automated core desktop E2E tests (#95).
 *
 * Supplies repeatable conversation turns, incremental streaming (`prompt.delta`), cancellable
 * runs (`POST /api/v1/runs/:id/cancel`), pending tool approvals (`prompt.approval.requested` /
 * `prompt.approval.resolved`), and a deterministic live DCC instance without any external model provider.
 */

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
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

export async function startDeterministicE2eFixture(distDir = path.resolve(process.cwd(), 'dist')) {
  const resolvedDist = path.resolve(distDir);
  if (!fs.existsSync(path.join(resolvedDist, 'index.html'))) {
    throw new Error(`dist/index.html missing at ${resolvedDist}. Run npm run build first.`);
  }

  const nowIso = new Date().toISOString();
  // Synthetic files only. Previews never resolve paths on the machine running the fixture.
  const sampleFiles = [
    ['tools/scene.py', 'python', 'def scene_name():\n    return "Courtyard"\n'],
    ['tools/scene_export.py', 'python', 'def export_frame():\n    return 48\n'],
    ['shots/courtyard/lighting.usda', 'usd', '#usda 1.0\n'],
    ['renders/courtyard/frame_0048.json', 'json', '{"frame":48}\n'],
    ['notes/review.md', 'markdown', '# Courtyard\n\nReview the shadows at frame 48.\n'],
  ].map(([relativePath, language, content]) => ({
    path: '/workspace/' + relativePath, relativePath, language, content,
    name: path.basename(relativePath), ext: path.extname(relativePath),
    updatedAt: nowIso, sizeBytes: Buffer.byteLength(content),
    source: relativePath.startsWith('renders/') ? 'dcc_output' : 'workspace',
  }));
  const state = {
    seq: 1,
    runCounter: 1,
    approvalCounter: 1,
    sessions: [
      {
        id: 'personal_voxy-lead',
        agent_id: 'voxy-lead',
        status: 'open',
        title: 'DCC Buddy · Personal Agent',
        pinned: true,
        is_default_inbox: true,
        updated_at: nowIso,
      },
    ],
    messagesBySession: new Map([['personal_voxy-lead', []]]),
    eventsBySession: new Map([['personal_voxy-lead', []]]),
    runs: new Map(),
    approvalsBySession: new Map([['personal_voxy-lead', []]]),
    approvalDecisions: [],
    cancelledRunIds: [],
    longStreamRunId: null,
    timers: new Set(),
    artifacts: [],
    surfaceState: null,
    surfaceActionSeq: 0,
    surfaceActionResults: [],
    surfaceStreams: new Set(),
  };

  const dispatchSurfaceAction = (action, params = {}, extra = {}) => {
    const seq = ++state.surfaceActionSeq;
    const id = extra.id || `act_e2e_${seq}`;
    const frame = {
      seq,
      id,
      action,
      params,
      createdAt: new Date().toISOString(),
      ...(extra.targetClientId ? { targetClientId: extra.targetClientId } : {}),
      ...(extra.sessionId ? { sessionId: extra.sessionId } : {}),
      ...(extra.agentId ? { agentId: extra.agentId } : {}),
    };
    const encoded = `data: ${JSON.stringify(frame)}\n\n`;
    for (const stream of state.surfaceStreams) {
      try {
        stream.write(encoded);
      } catch {
        state.surfaceStreams.delete(stream);
      }
    }
    return frame;
  };

  const pushEvent = (sessionId, eventType, data) => {
    const list = state.eventsBySession.get(sessionId) ?? [];
    const seq = state.seq++;
    list.push({
      seq,
      event_type: eventType,
      timestamp: new Date().toISOString(),
      data,
    });
    state.eventsBySession.set(sessionId, list);
    return seq;
  };

  const pushMessage = (sessionId, msg) => {
    const list = state.messagesBySession.get(sessionId) ?? [];
    list.push({
      id: `msg_${state.seq++}`,
      session_id: sessionId,
      created_at: new Date().toISOString(),
      ...msg,
    });
    state.messagesBySession.set(sessionId, list);
  };

  const schedule = (fn, ms) => {
    const t = setTimeout(() => {
      state.timers.delete(t);
      fn();
    }, ms);
    state.timers.add(t);
    return t;
  };

  const startDeterministicRun = (sessionId, content) => {
    const runId = `run_e2e_${state.runCounter++}`;
    const run = {
      id: runId,
      session_id: sessionId,
      agent_id: 'voxy-lead',
      lane_id: 'main',
      status: 'running',
      output: '',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    state.runs.set(runId, run);
    pushMessage(sessionId, { role: 'user', run_id: runId, content });

    const text = String(content || '');
    if (text.includes('TRIGGER_APPROVAL')) {
      const approvalId = `appr_e2e_${state.approvalCounter++}`;
      const approval = {
        approval_id: approvalId,
        session_id: sessionId,
        run_id: runId,
        title: 'Run Maya Export Check',
        detail: 'Inspect selected meshes and verify UV mirrors in Maya 2025.',
        expires_at: new Date(Date.now() + 300_000).toISOString(),
        options: [
          { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
          { id: 'reject_once', label: 'Deny', kind: 'reject_once' },
        ],
      };
      const curApprovals = state.approvalsBySession.get(sessionId) ?? [];
      curApprovals.push(approval);
      state.approvalsBySession.set(sessionId, curApprovals);
      pushEvent(sessionId, 'prompt.approval.requested', approval);
      return run;
    }

    if (text.includes('LONG_STREAM')) {
      state.longStreamRunId = runId;
      const chunks = [
        'Streaming step 1: scanning scene graph… ',
        'Streaming step 2: inspecting shader links… ',
        'Streaming step 3: waiting for user stop… ',
        'Streaming step 4: checking texture paths… ',
        'Streaming step 5: checking rigging weights… ',
      ];
      chunks.forEach((chunk, idx) => {
        schedule(() => {
          const live = state.runs.get(runId);
          if (!live || live.status !== 'running') return;
          live.output += chunk;
          pushEvent(sessionId, 'prompt.delta', { run_id: runId, delta: chunk });
        }, 200 + idx * 650);
      });
      schedule(() => {
        const live = state.runs.get(runId);
        if (!live || live.status !== 'running') return;
        live.status = 'completed';
        live.updated_at = new Date().toISOString();
        pushMessage(sessionId, { role: 'assistant', run_id: runId, content: live.output });
      }, 6500);
      return run;
    }

    // Default deterministic streaming reply (emits multiple chunks then completes cleanly).
    const parts = [
      'Deterministic fixture reply: ',
      '**Maya 2025** scene verified ',
      'with zero errors.',
    ];
    parts.forEach((part, idx) => {
      schedule(() => {
        const live = state.runs.get(runId);
        if (!live || live.status !== 'running') return;
        live.output += part;
        pushEvent(sessionId, 'prompt.delta', { run_id: runId, delta: part });
      }, 180 + idx * 240);
    });
    schedule(() => {
      const live = state.runs.get(runId);
      if (!live || live.status !== 'running') return;
      live.status = 'completed';
      live.updated_at = new Date().toISOString();
      pushMessage(sessionId, { role: 'assistant', run_id: runId, content: live.output });
    }, 950);
    return run;
  };

  const sendJson = (req, res, payload, status = 200) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': req.headers.origin || '*',
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers':
        req.headers['access-control-request-headers'] ||
        'Content-Type, Authorization, Idempotency-Key, If-Match',
    });
    res.end(JSON.stringify(payload));
  };

  const server = http.createServer((req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': req.headers.origin || '*',
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers':
          req.headers['access-control-request-headers'] ||
          'Content-Type, Authorization, Idempotency-Key, If-Match',
      });
      res.end();
      return;
    }

    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const p = u.pathname;
    const method = req.method || 'GET';

    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = {};
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (raw) body = JSON.parse(raw);
      } catch {
        // ignore non-json body
      }

      if (p === '/health' || p === '/api/health' || p === '/api/v1/health') {
        return sendJson(req, res, { status: 'ok', service: 'cuemesh-fixture', version: '0.12.0-e2e' });
      }
      if (p === '/api/v1/runtime') {
        return sendJson(req, res, { product: 'cuemesh', status: 'ok', api_version: '1', version: '0.12.0-e2e' });
      }
      if (p === '/api/v1/daemon/status') {
        return sendJson(req, res, {
          status: 'running',
          product: 'CueMesh',
          instance_id: 'fixture-e2e-1',
          version: '0.12.0-e2e',
          pid: process.pid,
        });
      }
      if (p === '/api/v1/client/state') {
        if (method === 'POST') {
          state.surfaceState = body;
          return sendJson(req, res, { ok: true, state: state.surfaceState });
        }
        return sendJson(req, res, { state: state.surfaceState });
      }
      if (p === '/api/v1/client/actions/result' && method === 'POST') {
        state.surfaceActionResults.push(body);
        return sendJson(req, res, { ok: true, actionId: body.actionId, seq: body.seq });
      }
      if (p === '/api/v1/gateway') {
        return sendJson(req, res, { status: 'ok', version: '0.22.5', online: true });
      }
      if (method === 'GET' && p === '/api/workspace/files') {
        const q = (u.searchParams.get('q') ?? '').trim().toLowerCase();
        const items = sampleFiles.filter(file => file.relativePath.toLowerCase().includes(q))
          .map(({ content, ...metadata }) => metadata);
        return sendJson(req, res, { items });
      }
      if (method === 'GET' && p === '/api/workspace/file') {
        const file = sampleFiles.find(item => item.path === u.searchParams.get('path'));
        return file ? sendJson(req, res, { ...file, exists: true }) : sendJson(req, res, { error: 'File not found' }, 404);
      }
      if (p === '/api/v1/agents') {
        return sendJson(req, res, {
          agents: [
            {
              id: 'voxy-lead',
              name: 'DCC Buddy',
              avatar: 'fold',
              role: 'lead',
              online: true,
              can_chat: true,
              model: 'fixture-deterministic',
            },
            {
              id: 'maya-td-bot',
              name: 'Maya Lighting TD',
              avatar: 'cube',
              role: 'specialist',
              online: true,
              can_chat: true,
              model: 'fixture-deterministic',
            },
          ],
        });
      }
      if (p === '/api/v1/sessions') {
        if (method === 'POST') {
          const created = {
            id: `ses_e2e_${state.sessions.length + 1}`,
            agent_id: body.agent_id || 'voxy-lead',
            title: body.title || 'New Conversation',
            pinned: false,
            updated_at: new Date().toISOString(),
          };
          state.sessions.push(created);
          state.messagesBySession.set(created.id, []);
          state.eventsBySession.set(created.id, []);
          state.approvalsBySession.set(created.id, []);
          return sendJson(req, res, created, 201);
        }
        return sendJson(req, res, { sessions: state.sessions });
      }
      if (p === '/api/v1/personal/voxy-lead/timeline') {
        const msgs = state.messagesBySession.get('personal_voxy-lead') ?? [];
        return sendJson(req, res, {
          identity_name: 'DCC Buddy',
          session: state.sessions[0],
          messages: msgs,
          total_messages: msgs.length,
          has_more: false,
          event_cursor: state.seq - 1,
          episodes: [],
        });
      }
      if (p === '/api/v1/personal/voxy-lead/runs' && method === 'POST') {
        const run = startDeterministicRun('personal_voxy-lead', body.content || '');
        return sendJson(req, res, { ...run, personal_session_id: 'personal_voxy-lead' }, 201);
      }
      if (p === '/api/v1/personal/voxy-lead/lanes') {
        const active = Array.from(state.runs.values())
          .filter((r) => r.status === 'running')
          .map((r) => ({
            run_id: r.id,
            lane_id: r.lane_id,
            status: r.status,
            source: 'desktop',
          }));
        return sendJson(req, res, { active, recent: [] });
      }
      if (p === '/api/v1/personal/voxy-lead/memory') {
        return sendJson(req, res, {
          workspace_path: '~/.dcc-buddy/memory',
          memory_md: '# DCC Buddy Memory\n\n- Deterministic E2E fixture profile\n',
          hash: 'e2e-hash-v1',
          topics: [],
          episodes: [],
          logs: [],
          gauge: { used_bytes: 96, max_bytes: 65536, ratio: 0.0015 },
        });
      }

      const sessionRunsMatch = p.match(/^\/api\/v1\/sessions\/([^/]+)\/runs$/);
      if (sessionRunsMatch && method === 'POST') {
        const sid = decodeURIComponent(sessionRunsMatch[1]);
        const run = startDeterministicRun(sid, body.content || '');
        return sendJson(req, res, run, 201);
      }

      const sessionEventsMatch = p.match(/^\/api\/v1\/sessions\/([^/]+)\/events\.json$/);
      if (sessionEventsMatch) {
        const sid = decodeURIComponent(sessionEventsMatch[1]);
        const after = Number(u.searchParams.get('after') ?? -1);
        const all = state.eventsBySession.get(sid) ?? [];
        const events = all.filter((e) => e.seq > after);
        const nextAfter = events.length > 0 ? events[events.length - 1].seq : Math.max(after, 0);
        return sendJson(req, res, { events, next_after: nextAfter });
      }

      const sessionApprovalsMatch = p.match(/^\/api\/v1\/sessions\/([^/]+)\/approvals$/);
      if (sessionApprovalsMatch) {
        const sid = decodeURIComponent(sessionApprovalsMatch[1]);
        return sendJson(req, res, { session_id: sid, approvals: state.approvalsBySession.get(sid) ?? [] });
      }

      if (p === '/api/v1/accounts/me') {
        return sendJson(req, res, {
          account_id: 'default',
          subject_id: 'local:e2e-fixture',
          auth_method: 'local',
          roles: ['owner'],
        });
      }

      const sessionPolicyMatch = p.match(/^\/api\/v1\/sessions\/([^/]+)\/policy$/);
      if (sessionPolicyMatch) {
        return sendJson(req, res, { error: 'not_found' }, 404);
      }

      const engineOptionsMatch = p.match(/^\/api\/v1\/agents\/([^/]+)\/engine-options$/);
      if (engineOptionsMatch) {
        return sendJson(req, res, { error: 'not_found' }, 404);
      }

      const sessionMsgsMatch = p.match(/^\/api\/v1\/sessions\/([^/]+)\/messages$/);
      if (sessionMsgsMatch) {
        const sid = decodeURIComponent(sessionMsgsMatch[1]);
        if (!state.messagesBySession.has(sid)) {
          return sendJson(req, res, { error: 'session_not_found' }, 404);
        }
        return sendJson(req, res, {
          messages: state.messagesBySession.get(sid) ?? [],
          event_cursor: state.seq - 1,
        });
      }

      const approvalResolveMatch = p.match(/^\/api\/v1\/runs\/([^/]+)\/approvals\/([^/]+)$/);
      if (approvalResolveMatch && method === 'POST') {
        const runId = decodeURIComponent(approvalResolveMatch[1]);
        const approvalId = decodeURIComponent(approvalResolveMatch[2]);
        const optionId = String(body.option_id || 'allow_once');
        const run = state.runs.get(runId);
        const sid = run?.session_id;
        if (!sid || (body.session_id !== undefined && body.session_id !== sid)) {
          return sendJson(req, res, { error: 'approval_session_changed' }, 409);
        }
        const cur = state.approvalsBySession.get(sid) ?? [];
        const card = cur.find(a => a.run_id === runId && a.approval_id === approvalId);
        if (!card?.options?.some(option => option.id === optionId)) {
          return sendJson(req, res, { error: 'approval_not_pending' }, 409);
        }
        state.approvalsBySession.set(
          sid,
          cur.filter((a) => a !== card),
        );
        state.approvalDecisions.push({ runId, approvalId, optionId });
        pushEvent(sid, 'prompt.approval.resolved', {
          session_id: sid,
          approval_id: approvalId,
          run_id: runId,
          option_id: optionId,
        });
        if (run && run.status === 'running') {
          const outcome = optionId.includes('reject')
            ? 'Tool call denied by user.'
            : 'Tool call approved and completed in Maya 2025.';
          run.output = outcome;
          run.status = 'completed';
          run.updated_at = new Date().toISOString();
          pushEvent(sid, 'prompt.delta', { run_id: runId, delta: outcome });
          pushMessage(sid, { role: 'assistant', run_id: runId, content: outcome });
        }
        return sendJson(req, res, {
          session_id: sid,
          run_id: runId,
          approval_id: approvalId,
          option_id: optionId,
          status: 'resolved',
          control: { outcome: 'resolved' },
        });
      }

      const runCancelMatch = p.match(/^\/api\/v1\/runs\/([^/]+)\/cancel$/);
      if (runCancelMatch && method === 'POST') {
        const runId = decodeURIComponent(runCancelMatch[1]);
        const run = state.runs.get(runId);
        if (run) {
          run.status = 'cancelled';
          run.updated_at = new Date().toISOString();
          state.cancelledRunIds.push(runId);
        }
        return sendJson(req, res, { ok: true, id: runId, status: 'cancelled' });
      }

      const runGetMatch = p.match(/^\/api\/v1\/runs\/([^/]+)$/);
      if (runGetMatch) {
        const runId = decodeURIComponent(runGetMatch[1]);
        const run = state.runs.get(runId);
        if (!run) return sendJson(req, res, { error: 'run_not_found' }, 404);
        return sendJson(req, res, run);
      }

      if (p === '/api/live/dccs') {
        return sendJson(req, res, [
          {
            id: 'maya-2025-e2e',
            name: 'Maya 2025 · PID 4242',
            dcc_app: 'maya',
            version: '2025',
            scene: 'hero_character.ma',
            protocol: 'mcp',
            port: 18821,
            pid: 4242,
            display_name: 'Maya 2025',
            online: true,
          },
        ]);
      }

      if (p === '/api/v1/artifacts' && method === 'GET') {
        return sendJson(req, res, { artifacts: state.artifacts });
      }
      const artifactReadMatch = p.match(/^\/api\/v1\/artifacts\/([^/]+)$/);
      if (artifactReadMatch && method === 'GET') {
        const id = decodeURIComponent(artifactReadMatch[1]);
        const artifact = state.artifacts.find((item) => item.id === id);
        return artifact
          ? sendJson(req, res, artifact)
          : sendJson(req, res, { error: 'artifact_not_found' }, 404);
      }
      if (p === '/api/v1/artifacts/events' || p === '/api/v1/surface/events' || p === '/api/v1/client/actions/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Access-Control-Allow-Origin': req.headers.origin || '*',
        });
        res.write(': ok\n\n');
        if (p === '/api/v1/client/actions/stream') {
          state.surfaceStreams.add(res);
          res.on('close', () => {
            state.surfaceStreams.delete(res);
          });
          return;
        }
        res.on('close', () => res.end());
        return;
      }

      if (p.startsWith('/api/')) {
        return sendJson(req, res, {
          ok: true,
          items: [],
          instances: [],
          artifacts: [],
          tasks: [],
          schedules: [],
          approvals: [],
          events: [],
          messages: [],
          handoffs: [],
          children: [],
        });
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
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    url: `${origin}/?cuemesh=${encodeURIComponent(origin)}`,
    state,
    dispatchSurfaceAction,
    close: () =>
      new Promise((resolve) => {
        for (const t of state.timers) clearTimeout(t);
        state.timers.clear();
        const timer = setTimeout(resolve, 1200);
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
