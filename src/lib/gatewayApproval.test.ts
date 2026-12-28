import { describe, expect, it } from 'vitest';
import { mergeApprovalSnapshotDescriptions, resolveApprovalDescription, type ApprovalToolUpdate } from './approvalDescription';

const title = 'Approve MCP action (dcc-mcp-gateway)';
const input = { title, detail: 'Allow tool call? private-fragment', runId: 'run', callId: 'read', sessionId: 'session' };
const options = [{ id: 'accept', kind: 'allow_once' }, { id: 'allow_always' }, { id: 'decline', kind: 'reject_once' }];
const operation = 'maya.instance-A.maya_scene__list_objects';
function call(token: string, tool: string, params: object = {}): ApprovalToolUpdate {
  return {
    event_type: 'prompt.tool.started', seq: 10,
    data: { run_id: 'run', session_id: 'session', tool_call_id: token, tool_name: 'mcp__dcc-mcp-gateway__call',
      arguments: { tool_slug: tool, arguments: params } },
  };
}

describe('Codex DCC approvals', () => {
  it('retains the bound target and safe filter of a native CueMesh receipt', () => {
    const id = 'fe061d43-96ec-4f31-b3bb-158342ea038b';
    const action = 'maya_scene__list_objects';
    const result = resolveApprovalDescription({
      title: 'Approve DCC operation · ' + action,
      detail: 'permissions: dcc-mcp-gateway.call · tool_slug=maya.' + id + '.' + action +
        ' · target=maya/' + id + ' · pid=831 · object_type=mesh',
    });
    expect(result.identified).toBe(true);
    expect(result.title).toContain(action);
    expect(result.detail).toContain('target=maya/' + id);
    expect(result.detail).toContain('pid=831');
    expect(result.detail).toContain('object_type=mesh');
  });

  it.each([title, 'dcc-mcp-gateway · call', 'mcp__dcc-mcp-gateway__call', 'Unidentified DCC operation',
    'Approve unidentified MCP action (dcc-mcp-gateway)', 'mcp__dcc-mcp-gateway__call_tools'])(
    'does not use wrapper prose as the operation for %s', wrapper => {
      const answer = resolveApprovalDescription({ ...input, title: wrapper,
        detail: 'Allow tool call? ' + operation + ' private-fragment' }, options);
      expect(answer).toMatchObject({ identified: false, persistentGrantRecommended: false });
      expect(answer.title).toBe('Unidentified runtime action');
      expect(answer.detail).not.toContain('private-fragment');
      expect(answer.detail).not.toContain('list_objects');
    });

  it('uses the exact call among interleaved reads and changes and summarizes safe fields', () => {
    const events = [
      call('read', operation, { object_type: 'mesh', dag: true, script: 'private-fragment',
        authorization: 'private-fragment', node_name: 'private-fragment', path: '/private-fragment' }),
      call('write', 'maya.instance-B.maya_scene__rename_object', { object_type: 'transform' }),
    ];
    const result = resolveApprovalDescription({ ...input, events }, options);
    expect(result).toMatchObject({ identified: true, title: operation });
    expect(result.detail).toContain('object_type=mesh');
    expect(result.detail).toContain('dag=true');
    expect(result.detail).not.toMatch(/private-fragment|transform|rename_object|instance-B/);
    expect(result.detail.length).toBeLessThanOrEqual(320);
  });

  it('rejects ambiguous bindings, non-gateway events and mismatched identities', () => {
    const event = call('read', operation);
    const other = call('read', 'maya.instance-B.maya_scene__delete_objects');
    for (const events of [
      [event, other],
      [event, { ...other, event_type: 'prompt.tool.updated' }],
      [event, { ...event, event_type: 'prompt.tool.completed' }],
      [{ ...event, event_type: 'prompt.tool.updated' }],
      [event, { ...call('read', operation, { object_type: 'mesh' }), event_type: 'prompt.tool.updated' },
        { ...call('read', operation, { object_type: 'light' }), event_type: 'prompt.tool.updated' }],
      [{ ...event, data: { ...event.data, session_id: 'different' } }],
      [{ ...event, data: { ...event.data, call_id: 'other' } }],
      [{ ...event, data: { ...event.data, run_id: 'different' } }],
      [{ ...event, data: { ...event.data, tool_name: 'unrelated' } }],
      [{ ...event, data: { ...event.data, tool_name: 'dcc-mcp-gateway.call_tools' } }],
      [call('write', operation)],
      [call('read', 'missing_instance')],
      [call('read', 'maya.instance-A.maya_scene__list_objects\nprivate-fragment')],
    ]) {
      const answer = resolveApprovalDescription({ ...input, events }, options);
      expect(answer.identified).toBe(false);
      expect(answer.detail).not.toMatch(/list_objects|private-fragment|delete_objects/);
    }
  });

  it('never replaces an explicitly unidentified server decision with a local guess', () => {
    const legacy = resolveApprovalDescription({ ...input, title: 'Approve unidentified MCP action (dcc-mcp-gateway)',
      events: [call('read', operation)] }, options);
    expect(legacy.identified).toBe(false);
    expect(legacy.detail).not.toMatch(/private-fragment|list_objects/);
    const service = resolveApprovalDescription({
      title: 'Approve DCC action: maya_scene__list_objects (maya.instance-A)',
      detail: 'target: maya.instance-A · args: object_type=mesh · via: dcc-mcp-gateway.call',
    });
    expect(service.identified).toBe(true);
    expect(service.detail).toContain('object_type=mesh');
    expect(service.title).toContain('maya_scene__list_objects');
    const answer = resolveApprovalDescription({ ...input, title: 'Unidentified DCC operation',
      events: [call('read', operation)] }, options);
    expect(answer.identified).toBe(false);
    expect(answer.detail).not.toContain('list_objects');
    const row = { approval_id: 'same', run_id: 'run', session_id: 'session', call_id: 'read', title: operation, detail: 'mesh' };
    for (const changed of [{ call_id: 'write' }, { run_id: 'other' }, { session_id: 'other' }]) {
      const refreshed = { ...row, ...changed, title: 'Approve runtime action', detail: '' };
      expect(mergeApprovalSnapshotDescriptions([refreshed], [row])).toEqual([refreshed]);
    }
  });
});
