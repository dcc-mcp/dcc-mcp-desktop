import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);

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
      builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
        path: 'tauri-core',
        namespace: 'stub',
      }));
      builder.onResolve({ filter: /^lucide-react$/ }, () => ({
        path: 'lucide',
        namespace: 'stub',
      }));
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => {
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
              Icon as GitCommitHorizontal, Icon as HardDriveDownload, Icon as ImagePlus,
              Icon as Inbox, Icon as Kanban, Icon as KeyRound, Icon as Layers, Icon as Lock,
              Icon as Maximize2, Icon as MessageSquare, Icon as Minimize2, Icon as Monitor,
              Icon as Moon, Icon as PanelLeft, Icon as PanelRight, Icon as PauseCircle,
              Icon as Pencil, Icon as Pin, Icon as Play, Icon as Plus, Icon as Radio,
              Icon as RefreshCw, Icon as RotateCcw, Icon as Search, Icon as Send,
              Icon as Server, Icon as ShieldAlert, Icon as Sparkles, Icon as Square,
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
