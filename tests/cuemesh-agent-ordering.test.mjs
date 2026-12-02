import assert from 'node:assert/strict';
import test from 'node:test';
import { pinMainAgentFirst } from '../src/windows/main/cuemesh/agentOrdering.ts';

test('pins the configured main agent first without changing the other agents', () => {
  const agents = [{ id: 'maya' }, { id: 'main' }, { id: 'nuke' }, { id: 'tools' }];

  assert.deepEqual(pinMainAgentFirst(agents, 'main').map(({ id }) => id), ['main', 'maya', 'nuke', 'tools']);
  assert.deepEqual(agents.map(({ id }) => id), ['maya', 'main', 'nuke', 'tools']);
});

test('keeps the gateway order when no configured main agent is present', () => {
  const agents = [{ id: 'maya' }, { id: 'nuke' }];

  assert.deepEqual(pinMainAgentFirst(agents, 'missing').map(({ id }) => id), ['maya', 'nuke']);
  assert.deepEqual(pinMainAgentFirst(agents).map(({ id }) => id), ['maya', 'nuke']);
});
