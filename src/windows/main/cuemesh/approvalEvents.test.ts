import { describe, expect, it } from 'vitest';
import { createApprovalToolContext } from '../../../lib/approvalDescription';
import { applyApprovalEvents } from './approvalEvents';
import type { PromptEvent } from './client';

const now = Date.parse('2026-12-01T00:00:00Z');
const structuredUi = {
  schema: 'cuemesh.ui/v1',
  source: 'runtime_approval',
  session_id: 'session-a',
  run_id: 'run-a',
  component: 'runtime_approval',
  props: {
    approval_id: 'approval-a',
    expires_at: '2026-12-01T00:00:30Z',
    title: 'Run command',
    detail: 'Inspect the scene',
    options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }],
  },
  fallback_text: 'This Agent run requested a permission decision.',
};

const request: PromptEvent = {
  seq: 1,
  event_type: 'prompt.approval.requested',
  data: {
    run_id: 'run-a',
    session_id: 'session-a',
    approval_id: 'approval-a',
    title: 'Run command',
    detail: 'Inspect the scene',
    expires_at: '2026-12-01T00:00:30Z',
    options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }],
    ui: structuredUi,
  },
};

describe('applyApprovalEvents', () => {
  it('isolates gateway calls across sessions and keeps a one-time decision tied to its receipt', () => {
    const context = createApprovalToolContext();
    const started = {
      seq: 2, event_type: 'prompt.tool.started',
      data: {
        run_id: 'run-a', session_id: 'session-a', tool_call_id: 'read',
        tool_name: 'mcp__dcc-mcp-gateway__call',
        arguments: { tool_slug: 'maya.scene-01.maya_scene__list_objects', arguments: { object_type: 'mesh' } },
      },
    } as PromptEvent;
    const unrelated = {
      ...started, seq: 3,
      data: { ...started.data, session_id: 'session-b',
        arguments: { tool_slug: 'maya.scene-02.maya_scene__rename_node' } },
    } as PromptEvent;
    const gate = {
      ...request, seq: 4, data: { ...request.data, call_id: 'read',
        title: 'Approve MCP action (dcc-mcp-gateway)', detail: 'Allow call?', ui: undefined },
    };
    const read = (event: PromptEvent) =>
      applyApprovalEvents(undefined, [event], 'run-a', now, context, undefined, 'session-a');
    read(started);
    read(unrelated);
    const matched = read(gate);
    expect(matched).toMatchObject({
      title: 'maya.scene-01.maya_scene__list_objects', run_id: 'run-a', approval_id: 'approval-a',
      call_id: 'read', options: request.data.options,
    });
    expect(matched?.detail).toContain('object_type=mesh');
    const foreignClose = { ...gate, event_type: 'prompt.approval.resolved', data: { ...gate.data, session_id: 'session-b' } };
    expect(applyApprovalEvents(matched, [foreignClose], 'run-a', now, context, undefined, 'session-a')).toBe(matched);
    const resolved = { ...gate, event_type: 'prompt.approval.resolved' };
    expect(applyApprovalEvents(matched, [resolved], 'run-a', now, context, undefined, 'session-a')).toBeUndefined();
    expect(read({ ...gate, data: { ...gate.data, call_id: undefined, ui: structuredUi } })?.title)
      .toBe('Unidentified runtime action');
  });

  it('filters approvals by run id, expiration, and valid options', () => {
    const active = applyApprovalEvents(undefined, [request], 'run-a', now);
    expect(active?.approval_id).toBe('approval-a');
    expect(active?.ui).toEqual(structuredUi);
    expect(applyApprovalEvents(undefined, [request], 'run-b', now)).toBeUndefined();

    const expired: PromptEvent = {
      ...request,
      data: { ...request.data, expires_at: '2026-11-30T23:59:59Z' },
    };
    expect(applyApprovalEvents(undefined, [expired], 'run-a', now)).toBeUndefined();

    const noOptions: PromptEvent = {
      ...request,
      data: { ...request.data, options: [] },
    };
    expect(applyApprovalEvents(undefined, [noOptions], 'run-a', now)).toBeUndefined();
  });

  it('clears only the matching resolved approval', () => {
    const active = applyApprovalEvents(undefined, [request], 'run-a', now);
    const otherResolved: PromptEvent = {
      seq: 2,
      event_type: 'prompt.approval.resolved',
      data: { run_id: 'run-a', session_id: 'session-a', approval_id: 'other' },
    };
    const matchingResolved: PromptEvent = {
      seq: 3,
      event_type: 'prompt.approval.resolved',
      data: { run_id: 'run-a', session_id: 'session-a', approval_id: 'approval-a' },
    };
    expect(applyApprovalEvents(active, [otherResolved], 'run-a', now)).toBe(active);
    expect(applyApprovalEvents(active, [matchingResolved], 'run-a', now)).toBeUndefined();
  });

  it('correlates generic approvals with preceding tool context and rejects forged ui projections', () => {
    const toolUpdate: PromptEvent = {
      seq: 1,
      event_type: 'prompt.tool.started',
      data: {
        run_id: 'run-a',
        call_id: 'call-maya',
        tool_name: 'mcp__dcc-mcp-gateway__call',
        title: 'maya.scene-01.maya_scene__list_objects',
        arguments: {
          tool_slug: 'maya.scene-01.maya_scene__list_objects',
          arguments: { object_type: 'transform', token: 'private-secret' },
        },
      } as PromptEvent['data'],
    };
    const generic: PromptEvent = {
      ...request,
      data: {
        ...request.data,
        title: 'Approve runtime action',
        detail: '',
        call_id: 'call-maya',
        ui: undefined,
      },
    };
    const context = createApprovalToolContext();
    applyApprovalEvents(undefined, [toolUpdate], 'run-a', now, context);
    const correlated = applyApprovalEvents(undefined, [generic], 'run-a', now, context, undefined, 'session-a');
    expect(correlated?.title).toBe('maya.scene-01.maya_scene__list_objects');
    expect(correlated?.detail).toContain('object_type=transform');
    expect(correlated?.detail).not.toContain('private-secret');

    const forged: PromptEvent = {
      ...request,
      data: {
        ...request.data,
        title: 'Approve runtime action',
        detail: '',
        ui: {
          ...structuredUi,
          schema: 'cuemesh.ui/v2',
          props: { ...structuredUi.props, title: 'Forged safe action' },
        },
      },
    };
    const rejected = applyApprovalEvents(undefined, [forged], 'run-a', now, undefined, undefined, 'session-a');
    expect(rejected?.title).toBe('Unidentified runtime action');
    expect(rejected?.title).not.toContain('Forged');

    const mismatchSession = applyApprovalEvents(undefined, [{
      ...request,
      data: { ...request.data, title: 'Approve runtime action', detail: undefined },
    } as PromptEvent], 'run-a', now, undefined, undefined, 'other-session');
    // A request for another session must not present any actionable decision.
    expect(mismatchSession).toBeUndefined();

    const validProjected: PromptEvent = {
      ...request,
      data: {
        ...request.data,
        title: 'Approve runtime action',
        detail: undefined,
        tool_call_id: 'call-proj',
        ui: {
          ...structuredUi,
          props: { ...structuredUi.props, title: 'Inspect Maya rig', detail: 'Read joints' },
        },
      } as PromptEvent['data'],
    };
    const projected = applyApprovalEvents(undefined, [validProjected], 'run-a', now, undefined, undefined, 'session-a');
    expect(projected?.title).toBe('Inspect Maya rig');
    expect(projected?.detail).toBe('Read joints');
    expect(projected?.call_id).toBe('call-proj');

    const noSession = applyApprovalEvents(undefined, [{
      ...request,
      data: { ...request.data, session_id: undefined, title: 'Approve runtime action', detail: undefined },
    } as PromptEvent], 'run-a', now);
    expect(noSession?.title).toBe('Unidentified runtime action');
  });

  it('consumes approval_kind=command_execution native identity separately from outer approval_id and preserves receipt fallback', () => {
    const command = 'rg TODO src/';
    const cmdEvent: PromptEvent = {
      seq: 1,
      event_type: 'prompt.approval.requested',
      data: {
        run_id: 'run-a',
        session_id: 'session-a',
        approval_id: 'outer-decision-1',
        call_id: 'item-1',
        approval_kind: 'command_execution',
        command_execution: {
          thread_id: 'thr-1',
          turn_id: 'turn-1',
          item_id: 'item-1',
          approval_id: 'native-retry-9',
          kind: 'command',
          environment_id: 'env-local',
          command,
          cwd: '/private/workspace',
          identity_source: 'request_params',
        },
        title: 'Approve command execution',
        detail: 'cwd: /private/workspace',
        expires_at: '2026-12-01T00:00:30Z',
        options: [
          { id: 'accept', label: 'Allow once', kind: 'allow_once' },
          { id: 'acceptForSession', label: 'Allow for session', kind: 'allow_always' },
          { id: 'decline', label: 'Decline', kind: 'reject_once' },
        ],
      },
    };
    const identified = applyApprovalEvents(undefined, [cmdEvent], 'run-a', now, undefined, undefined, 'session-a');
    expect(identified?.approval_id).toBe('outer-decision-1');
    expect(identified?.command_execution?.approval_id).toBe('native-retry-9');
    expect(identified?.approval_kind).toBe('command_execution');
    expect(identified?.native_command_identified).toBe(true);
    expect(identified?.title).toBe(`Run command: ${command}`);
    expect(identified?.detail).not.toContain('/private/workspace');

    const unidentifiedEvent: PromptEvent = {
      ...cmdEvent,
      seq: 2,
      data: {
        ...cmdEvent.data,
        approval_id: 'outer-decision-2',
        approval_kind: 'command_execution',
        command_execution: {
          thread_id: 'thr-1',
          identity_source: 'unidentified',
          command: 'secret /private/file',
        },
        title: 'Unidentified command execution',
        detail: 'cwd: /private/workspace',
      },
    };
    const unidentified = applyApprovalEvents(undefined, [unidentifiedEvent], 'run-a', now, undefined, undefined, 'session-a');
    expect(unidentified?.title).toBe('Unidentified runtime action');
    expect(unidentified?.native_command_identified).toBeUndefined();
    expect(unidentified?.detail).not.toContain('/private/workspace');
    expect(unidentified?.detail).not.toContain('secret');
    expect(unidentified?.approval_kind).toBe('command_execution');

    const blankKindEvent: PromptEvent = {
      ...cmdEvent,
      seq: 3,
      data: {
        ...cmdEvent.data,
        approval_id: 'outer-decision-3',
        approval_kind: '   ',
        command_execution: undefined,
        title: 'Approve command execution',
      },
    };
    const blankKind = applyApprovalEvents(undefined, [blankKindEvent], 'run-a', now, undefined, undefined, 'session-a');
    expect(blankKind?.approval_kind).toBeUndefined();
    expect(blankKind?.native_command_identified).toBeUndefined();
  });
});
