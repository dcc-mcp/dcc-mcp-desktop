import assert from 'node:assert/strict';

const baseUrl = (process.env.DCC_MCP_GATEWAY_URL ?? 'http://127.0.0.1:9765').replace(/\/$/, '');

async function get(path) {
  const response = await fetch(`${baseUrl}${path}`);
  assert.equal(response.ok, true, `${path} returned HTTP ${response.status}`);
  return response;
}

const health = await (await get('/health')).json();
const openapi = await (await get('/v1/openapi.json')).json();
await get('/admin');
const instances = await (await get('/v1/instances')).json();

assert.ok(health);
assert.ok(openapi.paths && Object.keys(openapi.paths).length > 0, 'OpenAPI document has no paths');
assert.ok(instances, 'instances endpoint returned no JSON');

console.log(JSON.stringify({
  base_url: baseUrl,
  health: 'ok',
  openapi_paths: Object.keys(openapi.paths).length,
  instances: Array.isArray(instances) ? instances.length : instances.instances?.length ?? 0,
}, null, 2));
