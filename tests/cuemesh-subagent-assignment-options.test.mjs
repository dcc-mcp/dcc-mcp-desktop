import assert from 'node:assert/strict';
import test from 'node:test';
import { subagentAssignmentKey } from '../src/windows/main/cuemesh/client.ts';

const recipient = {
  agent_id: 'reviewer',
  label: 'reviewer',
  task: 'Review the draft',
  instructions: '',
  skill_ids: [],
};

test('subagent assignment identity includes first-run options', async () => {
  const legacy = await subagentAssignmentKey('parent-session', 'message-1', recipient);
  const withOptions = await subagentAssignmentKey(
    'parent-session', 'message-1', recipient, 'source-run-1',
    { model: 'claude-sonnet', effort: 'high' },
  );
  assert.notEqual(withOptions, await subagentAssignmentKey(
    'parent-session', 'message-1', recipient, 'source-run-1',
  ));
  assert.notEqual(withOptions, await subagentAssignmentKey(
    'parent-session', 'message-1', recipient, 'source-run-1',
    { model: 'claude-opus', effort: 'high' },
  ));
  assert.notEqual(withOptions, await subagentAssignmentKey(
    'parent-session', 'message-1', recipient, 'source-run-1',
    { model: 'claude-sonnet', effort: 'low' },
  ));
  assert.equal(withOptions, await subagentAssignmentKey(
    'parent-session', 'message-1', recipient, ' source-run-1 ',
    { model: ' claude-sonnet ', effort: ' high ' },
  ));
  assert.equal(legacy, await subagentAssignmentKey(
    'parent-session', 'message-1', recipient, undefined,
    { model: ' ', effort: '' },
  ));
});
