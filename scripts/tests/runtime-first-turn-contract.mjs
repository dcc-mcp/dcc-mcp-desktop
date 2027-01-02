#!/usr/bin/env node
/**
 * Deterministic fixture contract for new-user first-turn and follow-up execution.
 *
 * Models the exact sequence reported for Codex and Antigravity:
 *   discovery -> first harmless greeting -> verified reply ->
 *   follow-up read-only workspace/skill discovery -> verified reply
 * plus missing/failed runtime, denial, disconnect and silent-failure boundaries.
 *
 * Uses a local loopback fixture only: never opens a real provider session,
 * never installs a plugin, and never claims a real external provider response.
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';

const diagnostics = await build({
  entryPoints: ['src/lib/runtimeTurnDiagnostics.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  logLevel: 'silent',
});
const { classifyRuntimeTurn, redactedRuntimeDetail } = await import(
  `data:text/javascript;base64,${Buffer.from(diagnostics.outputFiles[0].text).toString('base64')}`
);

const GREETING = 'Hello, please confirm you are ready.';
const FOLLOW_UP = 'List available skills and read-only workspace files.';

function scenario(name, run) {
  return { name, run };
}

const scenarios = [
  scenario('codex: missing runtime stops before any run', () => {
    const result = classifyRuntimeTurn({
      runtimeId: 'codex',
      inventory: { probes: [{ id: 'codex', availability: 'missing' }], pending: false },
      turnAdmitted: false,
    });
    assert.equal(result.stage, 'runtime_missing');
    assert.equal(result.verified, false);
    assert.equal(result.canRetrySameTurn, false);
  }),
  scenario('antigravity: ambiguous agy/antigravity probes require configuration', () => {
    const result = classifyRuntimeTurn({
      runtimeId: 'antigravity',
      inventory: { probes: [
        { id: 'agy', availability: 'available' },
        { id: 'antigravity', availability: 'needs_login' },
      ], pending: false },
    });
    assert.equal(result.stage, 'configuration_required');
    assert.equal(result.detail, 'ambiguous_discovery');
    assert.equal(result.canRetrySameTurn, false);
  }),
  scenario('codex: pending discovery never counts as chat readiness', () => {
    const result = classifyRuntimeTurn({
      runtimeId: 'codex',
      inventory: { probes: [{ id: 'codex', availability: 'available' }], pending: true },
    });
    assert.equal(result.stage, 'discovery_pending');
    assert.equal(result.detail, 'discovery_pending');
  }),
  scenario('codex: auth denial on first greeting is actionable and privacy-safe', () => {
    const raw = 'CueMesh HTTP 401: OAuth token expired for /synthetic/private/fixture --token=REDACTED_TOKEN';
    const result = classifyRuntimeTurn({ runtimeId: 'codex', errorText: raw });
    assert.equal(result.stage, 'auth_required');
    assert.equal(result.detail, 'auth_failed');
    assert.equal(redactedRuntimeDetail(raw), 'auth_failed');
    assert.ok(!JSON.stringify(result).includes('REDACTED_TOKEN'));
  }),
  scenario('antigravity: permission denial on follow-up discovery is not a new-context problem', () => {
    const raw = 'permission denied: read /synthetic/private/fixture --flag=SECRET_9';
    const result = classifyRuntimeTurn({ runtimeId: 'antigravity', errorText: raw });
    assert.equal(result.stage, 'permission_denied');
    assert.equal(result.detail, 'permission_denied');
    assert.equal(result.recovery, 'refresh_connection');
    assert.ok(!JSON.stringify(result).includes('SECRET_9'));
  }),
  scenario('antigravity: transport disconnect on follow-up requires refresh', () => {
    const result = classifyRuntimeTurn({
      runtimeId: 'antigravity',
      errorText: 'Failed to fetch while contacting CueMesh',
    });
    assert.equal(result.stage, 'transport_disconnected');
    assert.equal(result.detail, 'transport_disconnected');
    assert.equal(result.recovery, 'refresh_connection');
  }),
  scenario('codex: admitted but failed turn is not a verified reply', () => {
    const result = classifyRuntimeTurn({
      runtimeId: 'codex',
      inventory: { probes: [{ id: 'codex', availability: 'available' }], pending: false },
      turnAdmitted: true,
      runStatus: 'failed',
    });
    assert.equal(result.stage, 'turn_failed');
    assert.equal(result.verified, false);
    assert.equal(result.canRetrySameTurn, true);
  }),
  scenario('codex: silent finish without verified completion stays unverified', () => {
    const result = classifyRuntimeTurn({
      runtimeId: 'codex',
      inventory: { probes: [{ id: 'codex', availability: 'available' }], pending: false },
      turnAdmitted: false,
      runStatus: 'completed',
    });
    assert.equal(result.stage, 'configuration_required');
    assert.equal(result.verified, false);
  }),
];

async function loopbackFirstAndSecondTurn(runtimeId, probeId) {
  const state = { discovery: 0, runs: [], replies: [] };
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const send = (payload, status = 200) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(payload));
      };
      if (url.pathname === '/api/v1/runtimes') {
        state.discovery += 1;
        return send({
          runtimes: [{ agent_id: runtimeId, entrypoints: { acp: { available: true, configured: true, transport: 'command' } } }],
          local_discovery: { runtimes: [{ id: probeId, availability: 'available' }] },
          discovery_pending: false,
        });
      }
      if (url.pathname === '/api/v1/sessions' && req.method === 'POST') {
        return send({ id: 'ses_fixture_1', agent_id: runtimeId, status: 'open' }, 201);
      }
      if (url.pathname === '/api/v1/sessions/ses_fixture_1/runs' && req.method === 'POST') {
        const index = state.runs.length;
        assert.ok(index < 2, 'the fixture models exactly two turns');
        assert.equal(body.content, index === 0 ? GREETING : FOLLOW_UP, 'turn order must be greeting then read-only discovery');
        const runId = `run_fixture_${index + 1}`;
        state.runs.push({ id: runId, session_id: 'ses_fixture_1', status: 'completed', output: `VERIFIED_${index + 1}` });
        state.replies.push(`VERIFIED_${index + 1}`);
        return send(state.runs.at(-1), 201);
      }
      return send({ error: 'not_found' }, 404);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const request = async (path, method, body) => {
      const response = await fetch(origin + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, body: await response.json() };
    };
    const inventory = (await request('/api/v1/runtimes', 'GET')).body;
    const probes = inventory.local_discovery.runtimes.map(row => ({ id: row.id, availability: row.availability }));
    const discovered = classifyRuntimeTurn({
      runtimeId, inventory: { probes, pending: inventory.discovery_pending }, turnAdmitted: false,
    });
    assert.equal(discovered.stage, 'configuration_required', 'discovery alone is not chat readiness');
    assert.equal(discovered.verified, false);

    await request('/api/v1/sessions', 'POST', { agent_id: runtimeId });
    const first = await request('/api/v1/sessions/ses_fixture_1/runs', 'POST', { content: GREETING });
    assert.equal(first.status, 201);
    const firstTurn = classifyRuntimeTurn({
      runtimeId, inventory: { probes, pending: false }, turnAdmitted: true, runStatus: first.body.status,
    });
    assert.equal(firstTurn.stage, 'ready');
    assert.equal(firstTurn.verified, true);

    const second = await request('/api/v1/sessions/ses_fixture_1/runs', 'POST', { content: FOLLOW_UP });
    assert.equal(second.status, 201);
    const secondTurn = classifyRuntimeTurn({
      runtimeId, inventory: { probes, pending: false }, turnAdmitted: true, runStatus: second.body.status,
    });
    assert.equal(secondTurn.stage, 'ready');
    assert.equal(secondTurn.verified, true);
    assert.deepEqual(state.replies, ['VERIFIED_1', 'VERIFIED_2']);
    assert.equal(state.discovery, 1);
    return { runtimeId, evidenceTier: 'fixture_loopback', verifiedTurns: state.replies.length, discoveryReads: state.discovery };
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

async function loopbackFailure(runtimeId, probeId, stageError, expectedStage) {
  const state = { firstError: stageError === 'first' ? 'permission denied: /synthetic/private/fixture' : null,
    secondError: stageError === 'second' ? 'permission denied: /synthetic/private/fixture --flag=SECRET' : null };
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      const send = (payload, status = 200) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(payload));
      };
      if (req.url === '/api/v1/runtimes') return send({
        runtimes: [{ agent_id: runtimeId }],
        local_discovery: { runtimes: [{ id: probeId, availability: 'available' }] },
        discovery_pending: false,
      });
      if (req.url === '/api/v1/sessions/ses_fixture_1/runs' && req.method === 'POST') {
        const index = body.content === GREETING ? 0 : 1;
        const error = index === 0 ? state.firstError : state.secondError;
        return error ? send({ error }, 500) : send({ id: `run_fixture_${index + 1}`, status: 'completed' }, 201);
      }
      return send({ error: 'not_found' }, 404);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const post = async (path, body) => {
      const response = await fetch(origin + path, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };
    const first = await post('/api/v1/sessions/ses_fixture_1/runs', { content: GREETING });
    if (stageError === 'first') {
      assert.equal(first.status, 500);
      const diagnosis = classifyRuntimeTurn({ runtimeId, errorText: first.body.error });
      assert.equal(diagnosis.stage, expectedStage);
      assert.ok(!JSON.stringify(diagnosis).includes('/synthetic/home\\private'));
      return { runtimeId, stage: 'first', outcome: diagnosis.stage, evidenceTier: 'fixture_loopback' };
    }
    assert.equal(first.status, 201);
    const second = await post('/api/v1/sessions/ses_fixture_1/runs', { content: FOLLOW_UP });
    assert.equal(second.status, 500);
    const diagnosis = classifyRuntimeTurn({ runtimeId, errorText: second.body.error });
    assert.equal(diagnosis.stage, expectedStage);
    assert.ok(!JSON.stringify(diagnosis).includes('SECRET'));
    return { runtimeId, stage: 'second', outcome: diagnosis.stage, evidenceTier: 'fixture_loopback' };
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

const report = {
  evidenceTier: 'fixture_loopback',
  liveProviderVerified: false,
  scenarios: [],
  verifiedSequences: [],
  failures: [],
};

for (const item of scenarios) {
  item.run();
  report.scenarios.push({ name: item.name, passed: true });
}
for (const [runtimeId, probeId] of [['codex', 'codex'], ['antigravity', 'agy']]) {
  report.verifiedSequences.push(await loopbackFirstAndSecondTurn(runtimeId, probeId));
  report.failures.push(await loopbackFailure(runtimeId, probeId, 'first', 'permission_denied'));
  report.failures.push(await loopbackFailure(runtimeId, probeId, 'second', 'permission_denied'));
}
console.log(JSON.stringify({
  evidenceTier: report.evidenceTier,
  liveProviderVerified: report.liveProviderVerified,
  deterministicScenarios: report.scenarios.length,
  verifiedSequences: report.verifiedSequences,
  failureBoundaries: report.failures.length,
}, null, 2));
