import assert from 'node:assert/strict';
import test from 'node:test';
import { gatewayInstanceLabel, normalizeGatewayCall, normalizeGatewayInstance } from '../src/api/gatewayClient.ts';

test('projects a gateway audit record into the Desktop activity feed', () => {
  const call = normalizeGatewayCall({
    trace_id: 'trace',
    request_id: 'request',
    timestamp: '2026-11-28T12:00:00Z',
    transport: 'rest',
    dcc_type: 'blender',
    instance_id: 'instance',
    tool: 'blender_animation__get_frame_range',
    success: true,
  });
  assert.equal(call.request_id, 'request');
  assert.equal(call.status, 'completed');
  assert.equal(call.target.dcc_app, 'blender');
  assert.equal(call.skill_action, 'blender_animation__get_frame_range');
});

test('skips audit events without a tool instead of displaying an undefined action', () => {
  assert.equal(normalizeGatewayCall({ trace_id: 'trace', timestamp: '2026-11-28T12:00:00Z' }), null);
});

test('projects live gateway instances with their full identity and scene files', () => {
  const wire = {
    instance_id: '12345678-90ab-cdef-0123-456789abcdef',
    display_id: 'blender@5.1.1-12345678',
    dcc_type: 'blender',
    version: '5.1.1',
    pid: 1792,
    host_pid: 2416,
    status: 'available',
    scene: 'D:/tests/scene.blend',
    documents: ['D:/tests/scene.blend', 'D:/tests/scene.blend', 'D:\\tests\\other.blend'],
    lifecycle: { instance_type: 'standalone' },
    stale: false,
  };
  const instance = normalizeGatewayInstance(wire);
  assert.equal(instance.instance_id, wire.instance_id);
  assert.equal(instance.dcc_app, 'blender');
  assert.equal(instance.instance_type, 'standalone');
  assert.equal(instance.status, 'connected');
  assert.equal(instance.pid, 2416);
  assert.deepEqual(instance.files, ['scene.blend', 'other.blend']);
  assert.equal(normalizeGatewayInstance({ ...wire, stale: true }), null);
});

test('uses the gateway label for a legacy Max row without changing its routing identity', () => {
  const wire = {
    instance_id: '12345678-90ab-cdef-0123-456789abcdef',
    display_id: '3dsmax@unknown-12345678',
    display_name: '3ds Max 2024 pid 2416',
    dcc_type: '3dsmax',
    version: null,
    lifecycle: { instance_type: 'gui' },
  };
  const legacy = normalizeGatewayInstance(wire);
  assert.equal(gatewayInstanceLabel(legacy), wire.display_name);
  assert.equal(legacy.instance_id, wire.instance_id);
  assert.equal(legacy.display_id, wire.display_id);
  assert.equal(legacy.instance_type, 'gui');
  assert.equal(legacy.version, '');

  const updated = normalizeGatewayInstance({ ...wire, version: '2024', display_id: '3dsmax@2024-12345678' });
  const another = normalizeGatewayInstance({
    ...wire, instance_id: '87654321-90ab-cdef-0123-456789abcdef',
    version: '2024', display_id: '3dsmax@2024-87654321',
  });
  assert.equal(gatewayInstanceLabel(updated), '3dsmax@2024-12345678');
  assert.equal(gatewayInstanceLabel(another), '3dsmax@2024-87654321');
  assert.notEqual(updated.instance_id, another.instance_id);
});
