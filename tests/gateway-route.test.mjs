import assert from 'node:assert/strict';
import test from 'node:test';
import { gatewayUrlMatchesLocalSidecar, normalizeGatewayUrl } from '../src/api/gatewayRoute.ts';

const sidecar = { host: '127.0.0.1', port: 9765 };

test('only the exact sidecar protocol, host, port, and root path count as local', () => {
  assert.equal(gatewayUrlMatchesLocalSidecar('http://127.0.0.1:9765', sidecar), true);
  assert.equal(gatewayUrlMatchesLocalSidecar('http://127.0.0.1:9765/', sidecar), true);
  assert.equal(gatewayUrlMatchesLocalSidecar('http://LOCALHOST:9765', sidecar), false);
  assert.equal(gatewayUrlMatchesLocalSidecar('http://[::1]:9765', sidecar), false);
  assert.equal(gatewayUrlMatchesLocalSidecar('https://127.0.0.1:9765', sidecar), false);
  assert.equal(gatewayUrlMatchesLocalSidecar('http://127.0.0.1:9765/proxy', sidecar), false);
  assert.equal(gatewayUrlMatchesLocalSidecar('http://127.0.0.1:9766', sidecar), false);
});

test('explicit routes allow loopback HTTP and require HTTPS for remote hosts', () => {
  assert.equal(normalizeGatewayUrl('http://127.0.0.1:9865/'), 'http://127.0.0.1:9865');
  assert.equal(normalizeGatewayUrl('https://gateway.example.test/'), 'https://gateway.example.test');
  assert.throws(() => normalizeGatewayUrl('http://gateway.example.test'), /must use HTTPS/);
  assert.throws(() => normalizeGatewayUrl('https://user:secret@gateway.example.test'), /credentials/);
});
