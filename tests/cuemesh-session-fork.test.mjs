import assert from 'node:assert/strict';
import test from 'node:test';
import {
  sessionForkOperation,
  unsupportedSessionFork,
} from '../src/windows/main/cuemesh/client.ts';

test('builds the exact typed fork operation without changing its idempotency key', () => {
  const input = {
    source_session_id: 'ses_source',
    target_agent_id: 'codex-agent',
    key: 'Desktop-Fork:Replay/01',
    through_seq: 42,
  };

  const operation = sessionForkOperation(input);

  assert.deepEqual(operation, {
    kind: 'fork_session',
    session_id: input.source_session_id,
    agent_id: input.target_agent_id,
    key: input.key,
    through_seq: 42,
  });
  assert.deepEqual(Object.keys(operation).sort(), [
    'agent_id', 'key', 'kind', 'session_id', 'through_seq',
  ]);
});

test('omits an unspecified cutoff and never invents transfer fields', () => {
  const operation = sessionForkOperation({
    source_session_id: 'ses_source',
    target_agent_id: 'claude-agent',
    key: 'fork replay key',
  });

  assert.equal(operation.key, 'fork replay key');
  assert.equal('through_seq' in operation, false);
  for (const field of ['dcc_read_scope', 'dcc_source_run_id', 'attachments', 'grants', 'token']) {
    assert.equal(field in operation, false, `${field} must not be sent by the fork transport`);
  }
});

test('distinguishes an old gateway from a fork conflict or detailed 404', () => {
  assert.equal(unsupportedSessionFork(new Error('CueMesh returned HTTP 404 Not Found')), true);
  assert.equal(unsupportedSessionFork('CueMesh returned HTTP 405 Method Not Allowed'), true);
  assert.equal(unsupportedSessionFork(
    new Error('CueMesh returned HTTP 404 Not Found: source session not found'),
  ), false);
  assert.equal(unsupportedSessionFork(
    new Error('CueMesh returned HTTP 409 Conflict: fork key already used'),
  ), false);
});
