import assert from 'node:assert/strict';
import test from 'node:test';
import { readMcpBindingConnections } from '../src/windows/main/cuemesh/client.ts';

const pluginId = 'example.org/tool';

test('recovers only one exact enabled MCP binding for the current Agent and plugin', () => {
  const recovery = readMcpBindingConnections({ connections: [
    { id: 'enabled-current', kind: 'mcp_binding', agent_id: 'reviewer', plugin_id: pluginId, enabled: true },
    { id: 'disabled-current', kind: 'mcp_binding', agent_id: 'reviewer', plugin_id: pluginId, enabled: false },
    { id: 'other-agent', kind: 'mcp_binding', agent_id: 'other', plugin_id: pluginId, enabled: true },
    { id: 'other-plugin', kind: 'mcp_binding', agent_id: 'reviewer', plugin_id: 'example.org/other', enabled: true },
    { id: 'channel', kind: 'channel', agent_id: 'reviewer', plugin_id: pluginId, enabled: true },
  ] }, 'reviewer', [pluginId]);
  assert.deepEqual(recovery, { ids: { [pluginId]: 'enabled-current' }, ambiguous: [], invalid: [] });
});

test('duplicate or malformed matching bindings never produce an unbind ID', () => {
  const ambiguous = readMcpBindingConnections({ connections: [
    { id: 'first', kind: 'mcp_binding', agent_id: 'reviewer', plugin_id: pluginId, enabled: true },
    { id: 'second', kind: 'mcp_binding', agent_id: 'reviewer', plugin_id: pluginId, enabled: true },
  ] }, 'reviewer', [pluginId]);
  assert.deepEqual(ambiguous.ids, {});
  assert.deepEqual(ambiguous.ambiguous, [pluginId]);

  const invalid = readMcpBindingConnections({ connections: [
    { id: '..', kind: 'mcp_binding', agent_id: 'reviewer', plugin_id: pluginId, enabled: true },
    { id: 'valid', kind: 'mcp_binding', agent_id: 'reviewer', plugin_id: pluginId, enabled: 'true' },
  ] }, 'reviewer', [pluginId]);
  assert.deepEqual(invalid.ids, {});
  assert.deepEqual(invalid.invalid, [pluginId]);
});

test('missing or malformed connection lists remain unavailable', () => {
  assert.deepEqual(
    readMcpBindingConnections({ connections: [] }, 'reviewer', [pluginId]),
    { ids: {}, ambiguous: [], invalid: [] },
  );
  assert.match(
    readMcpBindingConnections({ connections: 'invalid' }, 'reviewer', [pluginId]).error ?? '',
    /invalid connection list/,
  );
});
