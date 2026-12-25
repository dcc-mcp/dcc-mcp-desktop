import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadKitBundle() {
  const stubPlugin = {
    name: 'cuemesh-ui-test-stubs',
    setup(builder) {
      builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
        path: pathToFileURL(require.resolve(args.path)).href,
        external: true,
      }));
      builder.onResolve({ filter: /^zustand$/ }, (args) => ({
        path: pathToFileURL(require.resolve(args.path)).href,
        external: true,
      }));
      builder.onResolve({ filter: /^@dcc-mcp\/agent-screen$/ }, () => ({
        path: path.join(repoRoot, 'packages/agent-screen/src/index.ts'),
      }));
      builder.onResolve({ filter: /^@dcc-mcp\/agent-screen\// }, (args) => {
        const sub = args.path.slice('@dcc-mcp/agent-screen/'.length);
        return { path: path.join(repoRoot, 'packages/agent-screen/src', `${sub}.ts`) };
      });
      builder.onResolve({ filter: /^react-i18next$/ }, () => ({
        path: 'react-i18next',
        namespace: 'stub',
      }));
      builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
        path: 'tauri-core',
        namespace: 'stub',
      }));
      builder.onResolve({ filter: /^lucide-react$/ }, () => ({
        path: 'lucide',
        namespace: 'stub',
      }));
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => {
        if (path === 'react-i18next') {
          return {
            loader: 'js',
            contents:
              'export const useTranslation = () => ({ t: (k, o) => o?.defaultValue ?? k });',
          };
        }
        if (path === 'tauri-core') {
          return {
            loader: 'js',
            contents: 'export const invoke = async () => { throw new Error("offline"); };',
          };
        }
        return {
          loader: 'js',
          contents: `
            import React from 'react';
            const Icon = () => React.createElement('i');
            export {
              Icon as Activity, Icon as AlertCircle, Icon as AlertTriangle, Icon as Archive,
              Icon as ArchiveRestore, Icon as ArrowRight, Icon as ArrowUpRight, Icon as AtSign,
              Icon as BellOff, Icon as BookMarked, Icon as Bot, Icon as CalendarClock,
              Icon as Camera, Icon as Check, Icon as CheckCircle2, Icon as ChevronDown,
              Icon as ChevronRight, Icon as Clock, Icon as Command, Icon as Copy,
              Icon as Database, Icon as Download, Icon as FileBox, Icon as FileText,
              Icon as GitCommitHorizontal, Icon as Hand, Icon as HardDriveDownload, Icon as ImagePlus,
              Icon as Inbox, Icon as Kanban, Icon as KeyRound, Icon as Layers, Icon as Lock,
              Icon as Maximize2, Icon as MessageSquare, Icon as Minimize2, Icon as Monitor,
              Icon as Moon, Icon as PanelLeft, Icon as PanelRight, Icon as Pause, Icon as PauseCircle,
              Icon as Pencil, Icon as Pin, Icon as Play, Icon as Plus, Icon as Radio,
              Icon as RefreshCw, Icon as Rotate3D, Icon as RotateCcw, Icon as Scan, Icon as Search, Icon as Send,
              Icon as Server, Icon as ShieldAlert, Icon as ShieldCheck, Icon as Sparkles, Icon as Square,
              Icon as Terminal, Icon as Trash2, Icon as Upload, Icon as Users,
              Icon as Webhook, Icon as Workflow, Icon as X, Icon as Zap
            };
          `,
        };
      });
    },
  };

  const result = await build({
    entryPoints: ['src/cuemesh-ui/index.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [stubPlugin],
    logLevel: 'silent',
  });

  const encoded = Buffer.from(result.outputFiles[0].text).toString('base64');
  return import(`data:text/javascript;base64,${encoded}`);
}

test('CueMeshSdkClient sends expected headers and paths to CueMesh HTTP endpoints', async () => {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString();
    });
    req.on('end', () => {
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: body ? JSON.parse(body) : null,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/v1/runtime') {
        res.end(JSON.stringify({ product: 'cuemesh', storage: 'localfs', storage_mode: 'local-first' }));
      } else {
        res.end(JSON.stringify({ ok: true, id: 'run_1' }));
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const kit = await loadKitBundle();
    const client = new kit.CueMeshSdkClient({ baseUrl, bearerToken: 'secret-tok' });

    const runtime = await client.probeRuntime();
    assert.equal(runtime.product, 'cuemesh');

    await client.updateAgentProfile('director-td', '"etag-9"', { name: 'Lead TD' });
    await client.startSessionRun('ses_1', {
      content: 'Inspect scene',
      idempotencyKey: 'idem-123',
      options: { model: 'claude-sonnet-4-6', effort: 'high' },
    });
    await client.reviewArtifactVersion('studio-main', 'wi_1', 'art_1', 2, 'approved', 'LGTM');

    assert.equal(requests[1].method, 'PATCH');
    assert.equal(requests[1].url, '/api/v1/agents/director-td');
    assert.equal(requests[1].headers['if-match'], '"etag-9"');
    assert.equal(requests[1].headers.authorization, 'Bearer secret-tok');

    assert.equal(requests[2].method, 'POST');
    assert.equal(requests[2].url, '/api/v1/sessions/ses_1/runs');
    assert.equal(requests[2].headers['idempotency-key'], 'idem-123');

    assert.equal(requests[3].method, 'PUT');
    assert.equal(
      requests[3].url,
      '/api/v1/workspaces/studio-main/work-items/wi_1/artifacts/art_1/versions/2/review',
    );
    assert.equal(requests[3].body.decision, 'approved');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('useCueKitStore enforces Always-On deferred proposals and 412 artifact review gates across domains', async () => {
  const kit = await loadKitBundle();
  const store = kit.useCueKitStore;

  store.getState().switchDomain('dcc-studio');
  store.getState().setArchetype('agent-team');

  // Verify 412 review gate blocks unapproved artifact transition to done
  store.getState().moveWorkItem('wi_102', 'done');
  assert.match(store.getState().workGateWarning ?? '', /412/);
  assert.equal(
    store.getState().workItems.find((w) => w.id === 'wi_102').status,
    'in_review',
  );

  // Approve pending v2 artifact and confirm transition to done unlocks
  store.getState().reviewArtifact('wi_102', 'art_pauldron_glb', 2, 'approved');
  store.getState().moveWorkItem('wi_102', 'done');
  assert.equal(store.getState().workGateWarning, null);
  assert.equal(
    store.getState().workItems.find((w) => w.id === 'wi_102').status,
    'done',
  );

  // Verify supervised_write defers risky mutation at 0 tok/hr, then approves cleanly
  store.getState().selectSession('ses_dir_01');
  store.getState().sendMessage('导出并覆盖当前选中网格贴图');
  const dirAgentAfterSend = store.getState().agents.find((a) => a.id === 'director-td');
  assert.equal(dirAgentAfterSend.sleep_state, 'deferred');

  const newestOutbox = store.getState().outboxItems[0];
  assert.equal(newestOutbox.pending_decision, true);
  store.getState().decideProposal('pln_905', 'approved');
  store.getState().decideProposal(newestOutbox.target.proposal_id, 'approved');
  assert.equal(
    store.getState().agents.find((a) => a.id === 'director-td').sleep_state,
    'sleeping',
  );

  // Verify domain switching to general-team has zero DCC hardcoding leakage
  store.getState().switchDomain('general-team');
  assert.equal(store.getState().supportsViewportCapture, false);
  assert.equal(store.getState().targets[0].id, 'repo-core-api');
});

test('CueChatbotShell, CuePersonalAgentShell, and CueAgentTeamShell render cleanly', async () => {
  const oldAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const kit = await loadKitBundle();

  let renderer;
  try {
    kit.useCueKitStore.getState().switchDomain('dcc-studio');

    kit.useCueKitStore.getState().setArchetype('chatbot');
    await act(async () => {
      renderer = create(React.createElement(kit.CueChatbotShell));
    });
    assert.ok(JSON.stringify(renderer.toJSON()).includes('CueChatbot'));
    await act(async () => renderer.unmount());

    kit.useCueKitStore.getState().setArchetype('personal-agent');
    await act(async () => {
      renderer = create(React.createElement(kit.CuePersonalAgentShell));
    });
    assert.ok(JSON.stringify(renderer.toJSON()).includes('PERSONAL AGENT'));
    await act(async () => renderer.unmount());

    kit.useCueKitStore.getState().setArchetype('agent-team');
    await act(async () => {
      renderer = create(React.createElement(kit.CueAgentTeamShell));
    });
    assert.ok(JSON.stringify(renderer.toJSON()).includes('AGENT TEAM EDITION'));
  } finally {
    if (renderer) {
      await act(async () => renderer.unmount());
    }
    globalThis.IS_REACT_ACT_ENVIRONMENT = oldAct;
  }
});

test('enforceMcpAppCsp strips untrusted CSP tags and injects strict CSP on headless or uppercase HTML', async () => {
  const kit = await loadKitBundle();
  const { enforceMcpAppCsp } = kit;

  const bareFragment = enforceMcpAppCsp('<div>Unsafe widget</div>');
  assert.match(bareFragment, /<head><meta charset="utf-8" \/><meta http-equiv="Content-Security-Policy"/);
  assert.ok(bareFragment.includes("default-src 'none'"));

  const uppercaseWithWeakCsp = enforceMcpAppCsp(
    '<!DOCTYPE html><HTML><HEAD><meta http-equiv="Content-Security-Policy" content="default-src *"><title>App</title></HEAD><BODY>Hi</BODY></HTML>',
  );
  const cspMatches = uppercaseWithWeakCsp.match(/http-equiv="Content-Security-Policy"/gi) ?? [];
  assert.equal(cspMatches.length, 1);
  assert.ok(!uppercaseWithWeakCsp.includes('default-src *'));
  assert.ok(uppercaseWithWeakCsp.includes("default-src 'none'"));
});

test('transcript round-trip preserves multi-paragraph messages, IDs stay unique, and changes_requested reopens done items', async () => {
  const kit = await loadKitBundle();
  const store = kit.useCueKitStore;

  store.getState().switchDomain('dcc-studio');
  store.getState().setArchetype('agent-team');

  // 1. Multi-paragraph transcript export -> import round-trip
  store.getState().createNewSession('director-td');
  const sourceSessionId = store.getState().activeSessionId;
  store.getState().sendMessage('第一段问题说明。\n\n第二段补充材质路径约束。');
  const exported = store.getState().exportSessionTranscript(sourceSessionId);
  const originalMsgs = store
    .getState()
    .messagesBySession[sourceSessionId].filter((m) => m.role === 'user' || m.role === 'assistant');

  store.getState().importSessionTranscript('director-td', '回导多段会话', exported);
  const importedSessionId = store.getState().activeSessionId;
  const importedMsgs = store.getState().messagesBySession[importedSessionId];
  assert.equal(importedMsgs.length, originalMsgs.length);
  assert.equal(importedMsgs[0].role, 'user');
  assert.equal(importedMsgs[0].content, '第一段问题说明。\n\n第二段补充材质路径约束。');
  assert.equal(importedMsgs[1].role, 'assistant');

  // 2. Rapid back-to-back proposals never collide on IDs
  store.getState().selectSession('ses_dir_01');
  store.getState().sendMessage('导出选中网格批次 A');
  store.getState().sendMessage('导出选中网格批次 B');
  const dirMsgs = store.getState().messagesBySession.ses_dir_01;
  const recentProposals = dirMsgs.slice(-4).map((m) => m.proposal_id).filter(Boolean);
  assert.equal(recentProposals.length, 2);
  assert.notEqual(recentProposals[0], recentProposals[1]);

  // 3. Requesting changes on an artifact of a done item reopens it to in_review
  store.getState().reviewArtifact('wi_102', 'art_pauldron_glb', 2, 'approved');
  store.getState().moveWorkItem('wi_102', 'done');
  assert.equal(store.getState().workItems.find((w) => w.id === 'wi_102').status, 'done');

  store.getState().reviewArtifact('wi_102', 'art_pauldron_glb', 2, 'changes_requested', 'Fix seam');
  assert.equal(store.getState().workItems.find((w) => w.id === 'wi_102').status, 'in_review');
});

test('live runtime sync preserves server agent IDs/ETags and surfaces backup/restore errors honestly', async () => {
  let failBackups = false;
  let etagCounter = 10;
  const seenIfMatch = [];

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString();
    });
    req.on('end', () => {
      if (req.url === '/api/v1/runtime') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ product: 'cuemesh', storage: 'sqlite', storage_mode: 'local-wal' }));
        return;
      }
      if (req.method === 'POST' && req.url === '/api/v1/agents') {
        const parsed = JSON.parse(body);
        res.writeHead(201, { 'Content-Type': 'application/json', ETag: '"srv-etag-1"' });
        res.end(
          JSON.stringify({
            id: 'srv_agent_42',
            etag: '"srv-etag-1"',
            name: parsed.name,
            avatar: parsed.avatar,
            description: parsed.description,
            instructions: parsed.instructions,
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/api/v1/sessions') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'srv_ses_99', agent_id: 'srv_agent_42', title: 'Init' }));
        return;
      }
      if (req.method === 'PATCH' && req.url === '/api/v1/agents/srv_agent_42') {
        seenIfMatch.push(req.headers['if-match']);
        const nextTag = `"srv-etag-${++etagCounter}"`;
        const parsed = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json', ETag: nextTag });
        res.end(JSON.stringify({ id: 'srv_agent_42', ...parsed, etag: nextTag }));
        return;
      }
      if (req.method === 'POST' && req.url === '/api/v1/backups') {
        if (failBackups) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'disk full' }));
          return;
        }
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'bkp_srv_001',
            created_at: '2026-12-03T22:00:00Z',
            bytes: 5242880,
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/api/v1/backups/bkp_srv_001/restore') {
        if (failBackups) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'corrupt archive' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ restore_id: 'res_88', location: '/tmp/restores/res_88' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const kit = await loadKitBundle();
    const store = kit.useCueKitStore;
    kit.defaultCueMeshClient.setBaseUrl(baseUrl);
    store.setState({
      endpointStatus: {
        status: 'ok',
        address: baseUrl,
        pid: 1234,
        mode: 'local-wal',
        token_required: false,
        source: 'tauri-endpoint',
      },
    });

    // Live template clone adopts server ID + ETag + server session ID
    const createdOk = await store.getState().createAgentFromTemplate({
      templateId: store.getState().templates[0].id,
      name: 'Server Lighting Bot',
      avatar: 'open-bot-avatar:specialist',
      description: 'Live agent',
      instructions: 'Be strict',
    });
    assert.equal(createdOk, true);
    assert.equal(store.getState().selectedAgentId, 'srv_agent_42');
    assert.equal(store.getState().activeSessionId, 'srv_ses_99');

    // Changing local run option (model) must NOT clobber server ETag
    await store.getState().updateAgent('srv_agent_42', { model: 'gpt-5.3-codex' });
    await store.getState().updateAgent('srv_agent_42', { name: 'Server Lighting Lead' });
    await store.getState().updateAgent('srv_agent_42', { description: 'Updated twice' });
    assert.deepEqual(seenIfMatch, ['"srv-etag-1"', '"srv-etag-11"']);

    // Live backup records server ID & size; failed backup/restore sets operationError without faking state
    const prevCount = store.getState().backups.length;
    await store.getState().createSnapshotBackup();
    assert.equal(store.getState().backups.length, prevCount + 1);
    assert.equal(store.getState().backups[0].id, 'bkp_srv_001');
    assert.equal(store.getState().backups[0].size_label, '5.0 MB');

    failBackups = true;
    await store.getState().createSnapshotBackup();
    assert.equal(store.getState().backups.length, prevCount + 1);
    assert.match(store.getState().operationError ?? '', /500/);

    await store.getState().restoreSnapshotBackup('bkp_srv_001');
    assert.equal(store.getState().restoredNotice, null);
    assert.match(store.getState().operationError ?? '', /500/);

    failBackups = false;
    await store.getState().restoreSnapshotBackup('bkp_srv_001');
    assert.match(store.getState().restoredNotice ?? '', /\/tmp\/restores\/res_88/);
    assert.equal(store.getState().operationError, null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
