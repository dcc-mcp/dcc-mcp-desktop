import assert from 'node:assert/strict';
import test from 'node:test';
import { uncertainAssignmentOutcome } from '../src/windows/main/cuemesh/assignmentOutcome.ts';

test('transport and server failures preserve the assignment key until the result is known', () => {
  for (const error of ['CueMesh request timed out', 'Unable to reach the CueMesh service',
    'CueMesh returned HTTP 500 Internal Server Error', 'CueMesh returned HTTP 408 Request Timeout',
    'CueMesh returned HTTP 429 Too Many Requests', 'Unexpected transport failure']) {
    assert.equal(uncertainAssignmentOutcome(new Error(error)), true, error);
  }
  assert.equal(uncertainAssignmentOutcome(new Error('CueMesh returned HTTP 400 Bad Request')), false);
  assert.equal(uncertainAssignmentOutcome(new Error('CueMesh returned HTTP 404 Not Found')), false);
});
import {
  dccAssignmentConfirmationKey,
  dccSourceMatchesInventory,
  mapDccInventory,
  mergeSubagentChildren,
  readDccAssignmentSource,
  subagentAssignmentErrorMessage,
  subagentAssignmentKey,
  supportsDccReadAssignment,
  unsupportedSubagentAssignment,
} from '../src/windows/main/cuemesh/client.ts';

const recipient = {
  agent_id: 'reviewer',
  label: 'reviewer',
  task: 'Review the draft',
  instructions: '',
  skill_ids: [],
};

test('derives one stable idempotency key from the complete assignment', async () => {
  const first = await subagentAssignmentKey('parent-session', 'message-1', recipient);
  const replay = await subagentAssignmentKey('parent-session', 'message-1', { ...recipient });
  assert.equal(first, replay);
  assert.match(first, /^desktop-handoff-[0-9a-f]{64}$/);
  assert.notEqual(first, await subagentAssignmentKey('other-session', 'message-1', recipient));
  assert.notEqual(first, await subagentAssignmentKey('parent-session', 'message-2', recipient));
  assert.notEqual(first, await subagentAssignmentKey('parent-session', 'message-1', {
    ...recipient,
    task: 'Review the final draft',
  }));
  const withSource = await subagentAssignmentKey('parent-session', 'message-1', recipient, 'source-run-1');
  assert.notEqual(first, withSource, 'granting DCC access must change the assignment identity');
  assert.equal(withSource, await subagentAssignmentKey('parent-session', 'message-1', recipient, ' source-run-1 '));
  assert.notEqual(withSource, await subagentAssignmentKey('parent-session', 'message-1', recipient, 'source-run-2'));
});

test('authorizes only a complete server-returned DCC source for a declared target', () => {
  const source = {
    run_id: 'source-run-1',
    app: 'maya',
    instance_id: '12345678-90ab-4cde-8f01-234567890abc',
    gateway_id: 'gateway-opaque-1',
    display_id: 'Maya Hero',
  };
  assert.deepEqual(readDccAssignmentSource({ run_id: 'source-run-1', dcc_assignment_source: source }), source);
  assert.equal(supportsDccReadAssignment({ subagents: { dcc_read_target: true } }), true);
  assert.equal(supportsDccReadAssignment({ subagents: { dcc_read_target: false } }), false);
  assert.equal(supportsDccReadAssignment({
    subagents: { dcc_read_target: false },
    runtime_provider: { id: 'codex-app-server', kind: 'agent', registered: true, execution: 'native',
      capabilities: { prompt: true, subagent_dcc_read_target: true },
      availability: { command: 'resolved', command_available: true, login: 'unknown' } },
  }), true, 'the provider capability field governs native DCC read targets');
  assert.equal(supportsDccReadAssignment({
    subagents: { dcc_read_target: true },
    runtime_provider: { id: 'external', kind: 'agent', registered: true,
      capabilities: { prompt: true, subagent_dcc_read_target: false } },
  }), false, 'a provider must not inherit legacy subagent DCC capability');
  assert.equal(supportsDccReadAssignment({
    subagents: { dcc_read_target: true },
    runtime_provider: { id: 'legacy', kind: 'agent', registered: true,
      capabilities: { prompt: true, subagent_dcc_read_target: true } },
    runtime_contract: { id: 'contract', kind: 'agent', registered: true,
      capabilities: { prompt: true, subagent_dcc_read_target: false } },
  }), false, 'a runtime contract false value must override legacy provider metadata');
  assert.equal(supportsDccReadAssignment({
    subagents: { dcc_read_target: false },
    runtime_provider: null,
    runtime_contract: { id: 'contract', kind: 'agent', registered: true,
      capabilities: { prompt: true, subagent_dcc_read_target: true } },
  }), true, 'a runtime contract may provide capability data when runtime_provider is null');
  assert.equal(supportsDccReadAssignment({
    subagents: { dcc_read_target: true },
    runtime_provider: { id: 'legacy', kind: 'agent', registered: true,
      capabilities: { prompt: true, subagent_dcc_read_target: true } },
    runtime_contract: null,
  }), true, 'a null runtime contract preserves the legacy provider fallback');
  assert.equal(supportsDccReadAssignment({ subagents: { dcc_read_target: 'true' } }), false);
  assert.equal(supportsDccReadAssignment(undefined), false);

  const malformedSources = [
    undefined,
    null,
    { ...source, run_id: null },
    { ...source, run_id: 42 },
    { ...source, run_id: '   ' },
    { ...source, app: null },
    { ...source, app: 7 },
    { ...source, instance_id: null },
    { ...source, instance_id: 'instance-only' },
    { ...source, gateway_id: null },
    { ...source, gateway_id: [] },
  ];
  for (const candidate of malformedSources) {
    assert.equal(readDccAssignmentSource({ run_id: 'source-run-1', dcc_assignment_source: candidate }), undefined);
  }
  assert.equal(readDccAssignmentSource({
    run_id: 'different-run',
    dcc_assignment_source: source,
  }), undefined, 'ambiguous message provenance must remain unauthorized');
  assert.equal(readDccAssignmentSource({ run_id: 42, dcc_assignment_source: source }), undefined);
});

test('requires the exact CueMesh inventory gateway and binds confirmation to connection and source', () => {
  const source = {
    run_id: 'source-run-1',
    app: 'maya',
    instance_id: '12345678-90ab-4cde-8f01-234567890abc',
    gateway_id: 'gateway-opaque-1',
  };
  const rawInstance = {
    id: source.instance_id, app: source.app, label: 'Maya Hero', gateway_id: 'untrusted-instance-field',
  };
  const instances = mapDccInventory({
    instances: [rawInstance], gateway: { gateway_id: source.gateway_id },
  });
  assert.equal(dccSourceMatchesInventory(source, instances), true);
  assert.equal(instances[0].gateway_id, source.gateway_id, 'only the top-level gateway may authorize the inventory');
  assert.equal(dccSourceMatchesInventory(source,
    mapDccInventory({ instances: [rawInstance], gateway: { gateway_id: 'gateway-opaque-2' } })), false);
  assert.equal(dccSourceMatchesInventory(source,
    mapDccInventory({ instances: [rawInstance], gateway: { gateway_id: null } })), false);
  assert.equal(dccSourceMatchesInventory(source,
    mapDccInventory({ instances: [rawInstance], gateway: { gateway_id: 42 } })), false);
  assert.equal(dccSourceMatchesInventory(source,
    mapDccInventory({ instances: [rawInstance], gateway: { gateway_id: '  ' } })), false);
  assert.equal(dccSourceMatchesInventory(source,
    mapDccInventory({ instances: [rawInstance], gateway: { gateway_id: ' gateway-opaque-1 ' } })), false);
  assert.equal(dccSourceMatchesInventory(source,
    mapDccInventory({ instances: [{ ...rawInstance, app: 'blender' }], gateway: { gateway_id: source.gateway_id } })), false);
  assert.equal(dccSourceMatchesInventory(source,
    mapDccInventory({ instances: [{ ...rawInstance, id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' }], gateway: { gateway_id: source.gateway_id } })), false);

  const connection = { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token-1' };
  const confirmation = dccAssignmentConfirmationKey(connection, 'parent-session', 'message-1', recipient, source);
  assert.equal(confirmation, dccAssignmentConfirmationKey(connection, 'parent-session', 'message-1', { ...recipient }, { ...source }));
  assert.notEqual(confirmation, dccAssignmentConfirmationKey(
    { ...connection, token: 'gateway-token-2' }, 'parent-session', 'message-1', recipient, source,
  ));
  assert.notEqual(confirmation, dccAssignmentConfirmationKey(
    connection, 'parent-session', 'message-1', recipient, { ...source, run_id: 'source-run-2' },
  ));
  assert.notEqual(confirmation, dccAssignmentConfirmationKey(
    connection, 'parent-session', 'message-1', recipient, { ...source, gateway_id: 'gateway-opaque-2' },
  ));
  assert.notEqual(confirmation, dccAssignmentConfirmationKey(
    connection, 'parent-session', 'message-1', recipient, { ...source, instance_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' },
  ));
});

test('distinguishes an old gateway from assignment validation conflicts', () => {
  assert.equal(unsupportedSubagentAssignment('CueMesh returned HTTP 404 Not Found'), true);
  assert.equal(unsupportedSubagentAssignment('CueMesh returned HTTP 405 Method Not Allowed'), true);
  assert.equal(unsupportedSubagentAssignment(
    'CueMesh returned HTTP 404 Not Found: resource not found: selected Agent',
  ), false);
  assert.match(subagentAssignmentErrorMessage(
    'CueMesh returned HTTP 409 Conflict: Assignment key already used',
  ), /参数已变化/);
  assert.match(subagentAssignmentErrorMessage(
    'CueMesh returned HTTP 409 Conflict: Delegation proposal is no longer current',
  ), /最新回复/);
  assert.match(subagentAssignmentErrorMessage(
    'CueMesh returned HTTP 400 Bad Request: invalid request: This Agent is not enabled for delegation',
  ), /未启用任务分派/);
  assert.match(subagentAssignmentErrorMessage(
    'CueMesh request timed out',
  ), /尚未确认交接是否完成/);
  assert.match(subagentAssignmentErrorMessage(
    'Invalid CueMesh JSON response',
  ), /尚未确认交接是否完成/);
});

test('assignment replay updates one visible child instead of duplicating it', () => {
  const existing = [
    { proposal_id: 'assignment-1', agent_id: 'reviewer', session_id: 'child-1', run_id: 'run-1', label: 'reviewer', status: 'running' },
    { proposal_id: 'proposal-2', agent_id: 'researcher', session_id: 'child-2', run_id: 'run-2', label: 'researcher', status: 'queued' },
  ];
  const replayed = [
    { proposal_id: 'assignment-1', agent_id: 'reviewer', session_id: 'child-1', run_id: 'run-1', label: 'reviewer', status: 'queued' },
  ];
  const merged = mergeSubagentChildren(existing, replayed);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged.map((child) => child.session_id), ['child-1', 'child-2']);
  assert.equal(merged[0].status, 'queued');
});
