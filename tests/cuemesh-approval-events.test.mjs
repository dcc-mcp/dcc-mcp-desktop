import assert from 'node:assert/strict';
import test from 'node:test';
import { applyApprovalEvents } from '../src/windows/main/cuemesh/approvalEvents.ts';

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
