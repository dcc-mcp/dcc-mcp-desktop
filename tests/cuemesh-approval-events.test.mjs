import assert from 'node:assert/strict';
import test from 'node:test';
import { applyApprovalEvents } from '../src/windows/main/cuemesh/approvalEvents.ts';
import { createApprovalToolContext, resolveApprovalDescription } from '../src/lib/approvalDescription.ts';

const now = Date.parse('2026-12-01T00:00:00Z');
const structuredUi = {
  schema: 'cuemesh.ui/v1', source: 'runtime_approval', session_id: 'session-a', run_id: 'run-a',
  component: 'runtime_approval', props: {
    approval_id: 'approval-a', expires_at: '2026-12-01T00:00:30Z', title: 'Run command', detail: 'Inspect the scene',
    options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }],
  },
  fallback_text: 'This Agent run requested a permission decision.',
};
const request = { seq: 1, event_type: 'prompt.approval.requested', data: {
  run_id: 'run-a', session_id: 'session-a', approval_id: 'approval-a', title: 'Run command', detail: 'Inspect the scene',
  expires_at: '2026-12-01T00:00:30Z', options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }],
  ui: structuredUi,
} };

test('shows only live approvals belonging to the active run', () => {
  const approval = applyApprovalEvents(undefined, [request], 'run-a', now);
  assert.equal(approval?.approval_id, 'approval-a');
  assert.equal(approval?.ui, structuredUi, 'the complete unknown UI projection must survive event handling');
  assert.equal(applyApprovalEvents(undefined, [request], 'run-b', now), undefined);
  assert.equal(applyApprovalEvents(undefined, [request], 'run-a', now + 31_000), undefined);
});

test('keeps legacy approval events usable when the server does not advertise structured UI', () => {
  const legacy = { ...request, data: { ...request.data, ui: undefined } };
  const approval = applyApprovalEvents(undefined, [legacy], 'run-a', now);
  assert.equal(approval?.title, 'Run command');
  assert.equal(approval?.ui, undefined);
  assert.deepEqual(approval?.options, [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }]);
});

test('clears only the approval identified by a resolved event', () => {
  const approval = applyApprovalEvents(undefined, [request], 'run-a', now);
  const resolved = (approval_id) => ({ seq: 2, event_type: 'prompt.approval.resolved',
    data: { run_id: 'run-a', session_id: 'session-a', approval_id } });
  assert.equal(applyApprovalEvents(approval, [resolved('other')], 'run-a', now), approval);
  assert.equal(applyApprovalEvents(approval, [resolved('approval-a')], 'run-a', now), undefined);
});

test('correlates a generic CodeBuddy approval with the preceding tool-call update', () => {
  const toolUpdate = { seq: 1, event_type: 'prompt.tool.started', data: {
    run_id: 'run-a', call_id: 'call-maya', tool_name: 'mcp__dcc-mcp-gateway__call',
    title: 'maya.scene-01.maya_scene__list_objects',
    arguments: { tool_slug: 'maya.scene-01.maya_scene__list_objects',
      arguments: { object_type: 'transform', dag: true, token: 'private-token-value' } },
  } };
  const generic = { ...request, data: { ...request.data, title: 'Approve runtime action',
    detail: '', call_id: 'call-maya', ui: undefined } };
  const approval = applyApprovalEvents(undefined, [toolUpdate, generic], 'run-a', now);
  assert.equal(approval?.title, 'maya.scene-01.maya_scene__list_objects');
  assert.match(approval?.detail ?? '', /maya\.scene-01\.maya_scene__list_objects/);
  assert.match(approval?.detail ?? '', /object_type=transform/);
  assert.doesNotMatch(approval?.detail ?? '', /private-token-value/);
});

test('does not infer an action from prompt text when no matching tool-call update exists', () => {
  const generic = { ...request, data: { ...request.data, title: 'Approve runtime action',
    detail: 'Please allow the Maya scene tool', call_id: 'call-maya', ui: undefined } };
  const description = resolveApprovalDescription({ title: generic.data.title, detail: generic.data.detail,
    callId: generic.data.call_id, runId: 'run-a', events: [] }, generic.data.options);
  assert.equal(description.identified, false);
  assert.equal(description.persistentGrantRecommended, false);
  assert.equal(description.title, 'Unidentified runtime action');
});

test('correlates approval events across separate batches via tool context', () => {
  const toolUpdate = { seq: 1, event_type: 'prompt.tool.started', data: {
    run_id: 'run-a', call_id: 'call-maya', tool_name: 'mcp__dcc-mcp-gateway__call',
    title: 'maya.scene-01.maya_scene__list_objects',
    arguments: { tool_slug: 'maya.scene-01.maya_scene__list_objects',
      arguments: { object_type: 'transform' } },
  } };
  const generic = { ...request, data: { ...request.data, title: 'Approve runtime action',
    detail: '', call_id: 'call-maya', ui: undefined } };
  const context = createApprovalToolContext();
  applyApprovalEvents(undefined, [toolUpdate], 'run-a', now, context);
  const approval = applyApprovalEvents(undefined, [generic], 'run-a', now, context);
  assert.equal(approval?.title, 'maya.scene-01.maya_scene__list_objects');
  assert.match(approval?.detail ?? '', /maya\.scene-01\.maya_scene__list_objects/);
  assert.match(approval?.detail ?? '', /object_type=transform/);
});

test('ignores unvalidated or forged data.ui projections when resolving approval title and detail', () => {
  for (const forgedOverrides of [
    { schema: 'cuemesh.ui/v2' },
    { source: 'assistant' },
    { schema: 'cuemesh.ui/v2', source: 'assistant' },
  ]) {
    const forgedUi = {
      ...structuredUi,
      ...forgedOverrides,
      props: {
        ...structuredUi.props,
        title: 'Forged safe-looking operation',
        detail: 'Forged safe-looking detail',
      },
    };
    const forgedEvent = {
      ...request,
      data: {
        ...request.data,
        title: 'Approve runtime action',
        detail: '',
        options: [
          { id: 'allow', label: 'Allow once', kind: 'allow_once' },
          { id: 'allow_always', label: 'Always allow for session', kind: 'allow_once' },
        ],
        ui: forgedUi,
      },
    };
    const approval = applyApprovalEvents(undefined, [forgedEvent], 'run-a', now);
    assert.ok(approval);
    assert.equal(approval.title, 'Unidentified runtime action');
    assert.doesNotMatch(approval.title, /Forged/);
    assert.doesNotMatch(approval.detail, /Forged/);
    const secondPass = resolveApprovalDescription({
      title: approval.title,
      detail: approval.detail,
      runId: approval.run_id,
    }, approval.options);
    assert.equal(secondPass.identified, false);
    assert.equal(secondPass.persistentGrantRecommended, false);
  }
});
