import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  classifyPrNode,
  installAssayMiddleware,
  isValidTokensSummary,
  validateBridgeRequest,
} from '../scripts/assayDevBridge.mjs';
import {
  listExternalProviders,
  readBoundedJsonl,
  readLiveExternalSession,
  resolveConfinedRegularFile,
} from '../scripts/externalSessionsBridge.mjs';

function makeMiddlewareInvoker(projectDir) {
  let handler = null;
  installAssayMiddleware(
    {
      use(fn) {
        handler = fn;
      },
    },
    projectDir,
  );
  return async function invoke({ method = 'GET', url, headers = {}, body = '' }) {
    const req = Readable.from(body ? [Buffer.from(body, 'utf8')] : []);
    req.method = method;
    req.url = url;
    req.headers = headers;
    let statusCode = 200;
    const resHeaders = {};
    let payload = '';
    const res = {
      set statusCode(code) {
        statusCode = code;
      },
      get statusCode() {
        return statusCode;
      },
      setHeader(k, v) {
        resHeaders[k.toLowerCase()] = v;
      },
      end(chunk = '') {
        payload += String(chunk);
      },
    };
    let calledNext = false;
    await handler(req, res, () => {
      calledNext = true;
    });
    return {
      statusCode,
      headers: resHeaders,
      calledNext,
      json: payload ? JSON.parse(payload) : null,
    };
  };
}

test('validateBridgeRequest enforces loopback Host allowlist and same-origin JSON POST checks', () => {
  assert.equal(
    validateBridgeRequest({ method: 'GET', headers: { host: '127.0.0.1:5173' } }).ok,
    true,
  );
  assert.equal(
    validateBridgeRequest({ method: 'GET', headers: { host: 'localhost:1420' } }).ok,
    true,
  );
  assert.equal(
    validateBridgeRequest({ method: 'GET', headers: { host: '[::1]:4173' } }).ok,
    true,
  );
  assert.equal(
    validateBridgeRequest({ method: 'GET', headers: { host: 'evil.example:5173' } }).status,
    403,
  );
  assert.equal(
    validateBridgeRequest({ method: 'GET', headers: { host: '127.0.0.1.evil.test' } }).status,
    403,
  );
  assert.equal(validateBridgeRequest({ method: 'GET', headers: {} }).status, 403);

  // POST without Origin -> 403
  assert.equal(
    validateBridgeRequest({
      method: 'POST',
      headers: { host: '127.0.0.1:5173', 'content-type': 'application/json' },
    }).status,
    403,
  );
  // POST with cross-origin -> 403
  assert.equal(
    validateBridgeRequest({
      method: 'POST',
      headers: {
        host: '127.0.0.1:5173',
        origin: 'https://attacker.example',
        'content-type': 'application/json',
      },
    }).status,
    403,
  );
  // POST with different local port -> 403
  assert.equal(
    validateBridgeRequest({
      method: 'POST',
      headers: {
        host: '127.0.0.1:5173',
        origin: 'http://127.0.0.1:9999',
        'content-type': 'application/json',
      },
    }).status,
    403,
  );
  // POST with text/plain -> 415
  assert.equal(
    validateBridgeRequest({
      method: 'POST',
      headers: {
        host: '127.0.0.1:5173',
        origin: 'http://127.0.0.1:5173',
        'content-type': 'text/plain',
      },
    }).status,
    415,
  );
  // Valid same-origin JSON POST -> ok
  assert.equal(
    validateBridgeRequest({
      method: 'POST',
      headers: {
        host: '127.0.0.1:5173',
        origin: 'http://127.0.0.1:5173',
        'content-type': 'application/json; charset=utf-8',
      },
    }).ok,
    true,
  );
});

test('hook-mode middleware blocks CSRF before writing and honors valid same-origin JSON writes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'assay-bridge-test-'));
  const targetModeFile = path.join(tmpDir, 'nested', 'dir', 'hook-mode.txt');
  const prevEnv = process.env.ASSAY_HOOK_MODE_FILE;
  process.env.ASSAY_HOOK_MODE_FILE = targetModeFile;
  try {
    const invoke = makeMiddlewareInvoker(tmpDir);

    const badHost = await invoke({
      method: 'GET',
      url: '/__external/providers',
      headers: { host: 'attacker.test:5173' },
    });
    assert.equal(badHost.statusCode, 403);

    const badCsrf = await invoke({
      method: 'POST',
      url: '/__assay/hook-mode',
      headers: {
        host: '127.0.0.1:5173',
        origin: 'https://evil.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ mode: 'disabled' }),
    });
    assert.equal(badCsrf.statusCode, 403);
    assert.equal(fs.existsSync(targetModeFile), false);

    const badContentType = await invoke({
      method: 'POST',
      url: '/__assay/hook-mode',
      headers: {
        host: '127.0.0.1:5173',
        origin: 'http://127.0.0.1:5173',
        'content-type': 'text/plain',
      },
      body: JSON.stringify({ mode: 'disabled' }),
    });
    assert.equal(badContentType.statusCode, 415);
    assert.equal(fs.existsSync(targetModeFile), false);

    const valid = await invoke({
      method: 'POST',
      url: '/__assay/hook-mode',
      headers: {
        host: '127.0.0.1:5173',
        origin: 'http://127.0.0.1:5173',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ mode: 'enforce' }),
    });
    assert.equal(valid.statusCode, 200);
    assert.equal(valid.json.ok, true);
    assert.equal(fs.readFileSync(targetModeFile, 'utf8').trim(), 'enforce');
  } finally {
    if (prevEnv === undefined) delete process.env.ASSAY_HOOK_MODE_FILE;
    else process.env.ASSAY_HOOK_MODE_FILE = prevEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('isValidTokensSummary rejects malformed summary shapes', () => {
  assert.equal(isValidTokensSummary(null), false);
  assert.equal(isValidTokensSummary({ windows: {} }), false);
  assert.equal(isValidTokensSummary({ windows: [], totals: {} }), false);
  assert.equal(isValidTokensSummary({ windows: ['bad'], totals: { total_tokens: 10 } }), false);
  assert.equal(
    isValidTokensSummary({
      windows: [{ bucket: 'T-1', total_tokens: 10 }],
      totals: { total_tokens: 10 },
      by_runtime: {},
    }),
    true,
  );
});

test('classifyPrNode rejects CANCELLED/STALE as passed and refuses open_ready on incomplete pages', () => {
  const cancelledPr = classifyPrNode({
    number: 10,
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    repository: { nameWithOwner: 'dcc-mcp/dcc-mcp-desktop' },
    reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              state: 'FAILURE',
              contexts: {
                pageInfo: { hasNextPage: false },
                nodes: [
                  { name: 'build', status: 'COMPLETED', conclusion: 'CANCELLED' },
                  { name: 'stale', status: 'COMPLETED', conclusion: 'STALE' },
                  { name: 'ok', status: 'COMPLETED', conclusion: 'SUCCESS' },
                ],
              },
            },
          },
        },
      ],
    },
  });
  assert.equal(cancelledPr.checks_passed, 1);
  assert.equal(cancelledPr.checks_failed, 1);
  assert.equal(cancelledPr.checks_pending, 1);
  assert.equal(cancelledPr.state, 'ci_failed');

  const incompleteThreads = classifyPrNode({
    number: 11,
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    repository: { nameWithOwner: 'dcc-mcp/dcc-mcp-desktop' },
    reviewThreads: { pageInfo: { hasNextPage: true }, nodes: [{ isResolved: true }] },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              state: 'SUCCESS',
              contexts: {
                pageInfo: { hasNextPage: false },
                nodes: [{ name: 'ok', status: 'COMPLETED', conclusion: 'SUCCESS' }],
              },
            },
          },
        },
      ],
    },
  });
  assert.notEqual(incompleteThreads.state, 'open_ready');

  const incompleteChecks = classifyPrNode({
    number: 12,
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    repository: { nameWithOwner: 'dcc-mcp/dcc-mcp-desktop' },
    reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              state: 'PENDING',
              contexts: {
                pageInfo: { hasNextPage: true },
                nodes: [{ name: 'ok', status: 'COMPLETED', conclusion: 'SUCCESS' }],
              },
            },
          },
        },
      ],
    },
  });
  assert.notEqual(incompleteChecks.state, 'open_ready');

  const completeGreen = classifyPrNode({
    number: 13,
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    repository: { nameWithOwner: 'dcc-mcp/dcc-mcp-desktop' },
    reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [{ isResolved: true }] },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              state: 'SUCCESS',
              contexts: {
                pageInfo: { hasNextPage: false },
                nodes: [
                  { name: 'ok', status: 'COMPLETED', conclusion: 'SUCCESS' },
                  { name: 'skip', status: 'COMPLETED', conclusion: 'SKIPPED' },
                  { name: 'neutral', status: 'COMPLETED', conclusion: 'NEUTRAL' },
                ],
              },
            },
          },
        },
      ],
    },
  });
  assert.equal(completeGreen.checks_passed, 3);
  assert.equal(completeGreen.state, 'open_ready');
});

test('external sessions bridge enforces regular files, 192 KiB detail head, provider confinement, and honest capabilities', async () => {
  const { providers } = listExternalProviders();
  for (const unimplementedId of ['grok-bot', 'dsh']) {
    const prov = providers.find((p) => p.id === unimplementedId);
    assert.ok(prov);
    assert.equal(prov.capabilities.can_list, false);
    assert.equal(prov.capabilities.can_read, false);
    assert.equal(prov.available, false);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-sessions-test-'));
  try {
    const root = path.join(tmpDir, 'root');
    const outside = path.join(tmpDir, 'outside');
    fs.mkdirSync(root);
    fs.mkdirSync(outside);
    const insideFile = path.join(root, 'sess.jsonl');
    const outsideFile = path.join(outside, 'secret.jsonl');
    fs.writeFileSync(outsideFile, '{"type":"user","message":{"content":"secret"}}\n');

    // Write >4 MiB file whose first user message sits around ~120 KiB.
    const fillerLine = `${JSON.stringify({ type: 'system', pad: 'x'.repeat(1024) })}\n`;
    const userLine = `${JSON.stringify({
      type: 'user',
      sessionId: 'large-1',
      message: { content: 'First user message at 120 KiB' },
    })}\n`;
    const tailLine = `${JSON.stringify({
      type: 'assistant',
      message: { content: 'a'.repeat(2048) },
    })}\n`;
    const parts = [];
    for (let i = 0; i < 110; i += 1) parts.push(fillerLine);
    parts.push(userLine);
    for (let i = 0; i < 2100; i += 1) parts.push(tailLine);
    fs.writeFileSync(insideFile, parts.join(''));

    const detailRaw = readBoundedJsonl(insideFile, true).raw;
    assert.ok(detailRaw.includes('First user message at 120 KiB'));

    assert.throws(() => readBoundedJsonl(root, true));
    assert.ok(resolveConfinedRegularFile(insideFile, root, '.jsonl'));
    assert.equal(resolveConfinedRegularFile(outsideFile, root, '.jsonl'), null);
    assert.equal(
      resolveConfinedRegularFile(path.join(root, '..', 'outside', 'secret.jsonl'), root, '.jsonl'),
      null,
    );

    // Caller-supplied file_path outside provider root must never be read.
    await assert.rejects(
      () => readLiveExternalSession('claude-code', 'unindexed-secret-id', outsideFile),
      /not found|outside/i,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
