import assert from 'node:assert/strict';
import test from 'node:test';
import { createApprovalToolContext, isPersistentGrantOption, resolveApprovalDescription } from '../src/lib/approvalDescription.ts';

const callId = 'call-maya-list-objects';
const fakeLocalPath = `${String.fromCharCode(67)}:/fake-user/scene.ma`;
const runId = 'run-1';
const options = [
  { id: 'allow', label: 'Allow once', kind: 'allow_once' },
  { id: 'allow_always', label: 'Always Allow', kind: 'allow_always' },
  { id: 'reject', label: 'Reject', kind: 'reject_once' },
];

const toolCallUpdate = {
  event_type: 'prompt.tool.started',
  data: {
    run_id: runId,
    call_id: callId,
    tool_name: 'mcp__dcc-mcp-gateway__call',
    title: 'maya.scene-01.maya_scene__list_objects',
    arguments: {
      tool_slug: 'maya.scene-01.maya_scene__list_objects',
      arguments: {
        object_type: 'transform',
        dag: true,
        api_key: 'sk-secret-token',
        script: fakeLocalPath,
      },
    },
  },
};

test('correlates a generic CodeBuddy permission request with its tool-call update', () => {
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    detail: '',
    callId,
    runId,
    events: [toolCallUpdate],
  }, options);

  assert.equal(result.identified, true);
  assert.equal(result.persistentGrantRecommended, true);
  assert.match(result.title, /mcp__dcc-mcp-gateway__call/);
  assert.match(result.detail, /maya\.scene-01\.maya_scene__list_objects/);
  assert.match(result.detail, /object_type=transform/);
  assert.match(result.detail, /dag=true/);
  assert.doesNotMatch(result.detail, /sk-secret-token|fake-user/);
});

test('summarizes scoped arguments from a matching call ID and never exposes credentials or local paths', () => {
  const update = {
    ...toolCallUpdate,
    data: {
      ...toolCallUpdate.data,
      tool_call_id: callId,
      arguments: {
        tool_slug: 'maya.scene-01.maya_scene__list_objects',
        arguments: { object_type: 'transform', dag: true },
        token: 'private-token-value',
      },
    },
  };
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId,
    runId,
    events: [update],
  }, options);
  assert.equal(result.identified, true);
  assert.match(result.detail, /object_type=transform/);
  assert.match(result.detail, /dag=true/);
  assert.doesNotMatch(result.detail, /private-token-value/);
});

test('does not infer an operation from prompt text or unrelated tool input', () => {
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    detail: 'Please allow the Maya tool call to inspect transforms',
    callId,
    runId,
    events: [{ ...toolCallUpdate, data: { ...toolCallUpdate.data, call_id: 'other-call' } }],
  }, options);
  assert.equal(result.identified, false);
  assert.equal(result.persistentGrantRecommended, false);
  assert.equal(result.title, 'Unidentified runtime action');
  assert.match(result.detail, /Please allow/);
  assert.doesNotMatch(result.detail, /maya_scene__list_objects|object_type/);
});

test('keeps identified operations concise and preserves one-time options', () => {
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId,
    runId,
    events: [toolCallUpdate],
  }, [
    { id: 'allow', label: 'Allow once', kind: 'allow_once' },
    { id: 'reject', label: 'Reject', kind: 'reject_once' },
  ]);
  assert.equal(result.identified, true);
  assert.equal(result.persistentGrantRecommended, false);
});

test('preserves explicit runtime titles and details without correlation', () => {
  const result = resolveApprovalDescription({
    title: 'Run read-only scene inspection',
    detail: 'maya.scene-01.maya_scene__list_objects with object_type=transform',
  });
  assert.equal(result.identified, true);
  assert.equal(result.persistentGrantRecommended, false);
  assert.equal(result.title, 'Run read-only scene inspection');
  assert.equal(result.detail, 'maya.scene-01.maya_scene__list_objects with object_type=transform');
});

test('rejects tool updates without a matching call ID or run ID', () => {
  const generic = {
    title: 'Approve runtime action',
    detail: '',
    callId,
    runId,
  };
  const noCallId = { ...toolCallUpdate, data: { ...toolCallUpdate.data, call_id: undefined, tool_call_id: undefined } };
  const otherRun = { ...toolCallUpdate, data: { ...toolCallUpdate.data, run_id: 'run-other' } };
  const noRunId = { ...toolCallUpdate, data: { ...toolCallUpdate.data, run_id: undefined } };
  for (const events of [[noCallId], [otherRun], [noRunId]]) {
    const result = resolveApprovalDescription({ ...generic, events }, options);
    assert.equal(result.identified, false);
    assert.equal(result.persistentGrantRecommended, false);
    assert.equal(result.title, 'Unidentified runtime action');
  }
});

test('extracts the scoped target slug from arguments when the title is generic', () => {
  const genericCall = {
    ...toolCallUpdate,
    data: {
      ...toolCallUpdate.data,
      tool_name: 'dcc-mcp-gateway.call',
      title: 'Call MCP tool',
      arguments: {
        tool_slug: 'maya.scene-01.maya_scene__list_objects',
        arguments: { object_type: 'transform' },
      },
    },
  };
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId,
    runId,
    events: [genericCall],
  }, options);
  assert.equal(result.identified, true);
  assert.match(result.detail, /maya\.scene-01\.maya_scene__list_objects/);
  assert.match(result.detail, /object_type=transform/);
});

test('redacts bearer tokens, JSON credentials, key-value secrets, and Unix paths', () => {
  const leakyCall = {
    ...toolCallUpdate,
    data: {
      ...toolCallUpdate.data,
      arguments: {
        tool_slug: 'maya.scene-01.maya_scene__list_objects',
        arguments: {
          header: 'Authorization: Bearer sk-abcdef123456',
          payload: '{"access_token":"secret-value","name":"safe-scene"}',
          client_secret: 'private-client-secret',
          script: '/tmp/scene.ma',
          notes: 'see /home/user/secret.txt and ~/private',
        },
      },
    },
  };
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId,
    runId,
    events: [leakyCall],
  }, options);
  assert.equal(result.identified, true);
  assert.match(result.detail, /Authorization=\[REDACTED\]/);
  assert.match(result.detail, /"access_token":"\[REDACTED\]"/);
  assert.doesNotMatch(result.detail, /sk-abcdef123456|secret-value|private-client-secret/);
  assert.doesNotMatch(result.detail, /\/tmp\/|\/home\/|~\//);
});

test('localizes the unidentified fallback title and detail', () => {
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    detail: '',
    callId,
    runId,
    events: [],
    t: (key, fallback) => key === 'approval.unidentifiedTitle' ? '无法识别的操作与参数' : fallback,
  });
  assert.equal(result.identified, false);
  assert.equal(result.persistentGrantRecommended, false);
  assert.equal(result.title, '无法识别的操作与参数');
});

test('matches call IDs case-sensitively', () => {
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId: 'call-A',
    runId,
    events: [{ ...toolCallUpdate, data: { ...toolCallUpdate.data, call_id: 'call-a', tool_call_id: undefined } }],
  }, options);
  assert.equal(result.identified, false);
  assert.equal(result.title, 'Unidentified runtime action');
});

test('merges later updates for the same call ID including arguments and slug', () => {
  const started = {
    ...toolCallUpdate,
    seq: 1,
    data: {
      run_id: runId,
      call_id: callId,
      tool_name: 'mcp__dcc-mcp-gateway__call',
      title: 'Call MCP tool',
      arguments: { tool_slug: 'maya.scene-01.maya_scene__list_objects' },
    },
  };
  const updated = {
    ...started,
    seq: 2,
    event_type: 'prompt.tool.updated',
    data: {
      ...started.data,
      title: 'maya.scene-01.maya_scene__list_objects',
      arguments: {
        tool_slug: 'maya.scene-01.maya_scene__list_objects',
        arguments: { object_type: 'transform', dag: true },
      },
    },
  };
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId,
    runId,
    events: [started, updated],
  }, options);
  assert.equal(result.identified, true);
  assert.match(result.detail, /object_type=transform/);
  assert.match(result.detail, /dag=true/);
});

test('never exposes raw unredacted detail when tool context is present', () => {
  const leakyCall = {
    ...toolCallUpdate,
    data: {
      ...toolCallUpdate.data,
      arguments: {
        tool_slug: 'maya.scene-01.maya_scene__list_objects',
        arguments: { script: `${String.fromCharCode(67)}:\\Users\\Jane Doe\\scene.ma` },
      },
    },
  };
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    detail: `Authorization: Bearer sk-abcdef123456 and ${String.fromCharCode(67)}:\\Users\\Jane Doe\\scene.ma`,
    callId,
    runId,
    events: [leakyCall],
  }, options);
  assert.equal(result.identified, true);
  assert.doesNotMatch(result.detail, /Jane Doe|sk-abcdef123456|scene\.ma/);
});

test('redacts Windows paths with spaces and multi-word bearer secrets', () => {
  const fakePath = `${String.fromCharCode(67)}:/Users/Jane Doe/scene.ma`;
  const result = resolveApprovalDescription({
    title: 'Run inspection',
    detail: `script=${fakePath} Authorization=Bearer abc123 def456`,
  });
  assert.equal(result.identified, true);
  assert.doesNotMatch(result.detail, /Jane Doe|abc123|def456|scene\.ma/);
  assert.match(result.detail, /\[REDACTED\]/);
});

test('identifies persistent grants by session kinds but never flags explicit single-use options', () => {
  const cases = [
    [{ id: 'acceptForSession', label: 'Allow for session', kind: '' }, true],
    [{ id: 'session', label: 'Session', kind: '' }, true],
    [{ id: 'allow_always', label: 'Always', kind: 'allow_always' }, true],
    [{ id: 'allow-once', label: 'Allow operation permanent in name', kind: 'allow_once' }, false],
    [{ id: 'reject-once', label: 'Decline forever', kind: 'reject_once' }, false],
  ];
  for (const [option, expected] of cases) {
    assert.equal(isPersistentGrantOption(option), expected);
  }
});

test('bounds tool context per run and clears context when a run finishes', () => {
  const context = createApprovalToolContext();
  for (let i = 0; i < 160; i += 1) {
    context.remember({ ...toolCallUpdate, seq: i, data: { ...toolCallUpdate.data, call_id: `call-${i}` } });
  }
  assert.ok(context.snapshot().length <= 128, 'tool context must stay bounded');
  const firstRunEvents = context.snapshot().filter((entry) => entry.data?.run_id === runId);
  assert.ok(firstRunEvents.length > 0);
  context.forgetRun(runId);
  assert.equal(context.snapshot().filter((entry) => entry.data?.run_id === runId).length, 0);
});
