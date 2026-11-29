import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { GatewayClient, normalizeGatewayInstance } from '../src/api/gatewayClient.ts';
import { parseUnrealCanvasReceipt } from '../src/api/liveCanvas.ts';

const instanceId = 'unreal-qa';
const receipt = (context, id = instanceId) => ({
  _meta: { dcc: { instance_id: id } },
  output: { success: true, context },
});
const canvas = (document_id, x) => ({
  document_id,
  nodes: [{ id: 'node', title: 'Test node', position: [x, 20], size: [180, 100] }],
  links: [],
});

test('requests the registered Unreal instance and tracks document and layout changes', async (t) => {
  const frames = [
    { status: 'idle', canvas: null },
    { status: 'live', canvas: canvas('board-a', 30) },
    { status: 'live', canvas: canvas('board-a', 70) },
    { status: 'live', canvas: canvas('board-b', 90) },
    { status: 'idle', canvas: null },
  ];
  const calls = [];
  const fixture = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    calls.push([request.url, JSON.parse(body)]);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(receipt(frames[calls.length - 1])));
  });
  t.after(() => fixture.close());
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  const client = new GatewayClient({ baseUrl: `http://127.0.0.1:${fixture.address().port}` });
  const instance = normalizeGatewayInstance({
    instance_id: instanceId, instance_short: 'qa59', dcc_type: 'unreal', version: '5.9.0', status: 'available',
  });
  const observed = [];
  for (const frame of frames) {
    observed.push(await client.getUnrealCanvas(instance, new AbortController().signal));
  }
  assert.deepEqual(observed, frames);
  assert.deepEqual(calls, frames.map(() => ['/v1/call', {
    tool_slug: 'unreal.qa59.unreal_canvas__get_live_canvas', arguments: {}, response_format: 'json',
  }]));
});

test('rejects another editor receipt and out-of-contract canvas geometry', () => {
  const context = { status: 'live', canvas: canvas('board-a', 30) };
  assert.throws(() => parseUnrealCanvasReceipt(receipt(context, 'another-editor'), instanceId), /confirm/);
  assert.throws(() => parseUnrealCanvasReceipt(receipt({
    status: 'live', canvas: canvas('board-a', 1000001),
  }), instanceId), /invalid snapshot/);
});
