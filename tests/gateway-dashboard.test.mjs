import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { GatewayClient } from '../src/api/gatewayClient.ts';
import { agentUsageSql, gatewayCallsSql } from '../src/api/gatewayDashboard.ts';

test('reads the Dashboard routes and checks the exact call request ID', async (t) => {
  const requests = [];
  const trace = { request_id: 'request 42', tool_slug: 'fixture_echo', total_ms: 14 };
  const stats = { total_calls: 9, failed_calls: 1, total_input_tokens: 100, total_output_tokens: 200 };
  const logs = [{ timestamp: '2026-11-30T00:00:00Z', level: 'info', message: 'completed', request_id: 'request 42' }];
  const responses = [stats, { logs }, trace, { ...trace, request_id: 'different' }];
  const server = createServer((request, response) => {
    requests.push(request.url);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(responses[requests.length - 1]));
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = new GatewayClient({ baseUrl: `http://127.0.0.1:${server.address().port}` });
  assert.deepEqual(await client.getDashboardStats('24h'), stats);
  assert.deepEqual(await client.getDashboardLogs(), logs);
  assert.deepEqual(await client.getDashboardTrace('request 42'), trace);
  await assert.rejects(client.getDashboardTrace('request 42'), /请求 ID/);
  assert.deepEqual(requests, [
    '/admin/api/stats?range=24h', '/admin/api/logs?limit=20',
    '/admin/api/traces/request%2042', '/admin/api/traces/request%2042',
  ]);
});

test('generated SQL filters gateway calls and rolls up recorded Agent costs', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE tool_calls(request_id TEXT, trace_id TEXT, agent_id TEXT, tool_name TEXT, dcc_type TEXT,
        transport TEXT, started_at_ms INTEGER, duration_ms INTEGER, success INTEGER, error_kind TEXT);
      INSERT INTO tool_calls (request_id, started_at_ms) VALUES ('old', 9), ('recent', 11);
      CREATE TABLE usage_records(agent_id TEXT, input_tokens INTEGER, output_tokens INTEGER,
        cost_micros INTEGER, created_at TEXT);
      INSERT INTO usage_records VALUES
        ('agent', 9, 2, 1500, '2026-11-30T09:00:00Z'),
        ('agent', 7, 5, 3500, '2026-11-30T10:00:00Z'),
        ('agent', 8, 1, 6000, '2026-11-29T09:00:00Z');
    `);
    const calls = db.prepare(gatewayCallsSql('1h', 3_600_010)).all({ from_ms: 10 });
    assert.deepEqual(calls.map(({ request_id }) => request_id), ['recent']);
    const rows = db.prepare(agentUsageSql('2026-11-30T00:00:00Z')).all({ from: '2026-11-30T00:00:00Z' });
    assert.deepEqual(rows.map((value) => ({ ...value })), [
      { agent_id: 'agent', requests: 2, input_tokens: 16, output_tokens: 7, cost_micros: 5000 },
    ]);
  } finally {
    db.close();
  }
});
