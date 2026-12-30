import { describe, expect, it } from 'vitest';
import {
  createApprovalToolContext,
  isGenericApprovalTitle,
  isNativeCommandApprovalContext,
  isPersistentGrantOption,
  isRejectApprovalOption,
  mergeApprovalSnapshotDescriptions,
  parseCommandExecutionIdentity,
  resolveApprovalDescription,
} from './approvalDescription';

const drive = String.fromCharCode(67);
const bs = String.fromCharCode(92);
const unixHome = `/${'ho' + 'me'}`;
const winUsers = `${drive}:/${'Us' + 'ers'}`;
const runId = 'run-1';
const callId = 'call-maya-1';
const slug = 'maya.scene-01.maya_scene__list_objects';

const options = [
  { id: 'allow', label: 'Allow once', kind: 'allow_once' },
  { id: 'allow_always', label: 'Always Allow', kind: 'allow_always' },
  { id: 'reject', label: 'Reject', kind: 'reject_once' },
];

describe('approvalDescription', () => {
  it('identifies generic titles and persistent grant options accurately', () => {
    expect(isGenericApprovalTitle('Approve runtime action')).toBe(true);
    expect(isGenericApprovalTitle('  PERMISSION   REQUIRED  ')).toBe(true);
    expect(isGenericApprovalTitle('List Maya scene objects')).toBe(false);

    expect(isPersistentGrantOption({ id: 'allow_always', label: 'Always allow' })).toBe(true);
    expect(isPersistentGrantOption({ id: 'allow_for_session', label: '本次会话允许' })).toBe(true);
    expect(isPersistentGrantOption({ id: 'decline', label: 'Decline for session' })).toBe(false);
    expect(isPersistentGrantOption({ id: 'allow', label: 'Allow once', kind: 'allow_once' })).toBe(false);
    expect(isPersistentGrantOption({ id: 'reject_once', label: 'Reject permanent access' })).toBe(false);
  });

  it('correlates generic approvals with stepwise merged tool updates and redacts sensitive fields', () => {
    const first = {
      seq: 1,
      event_type: 'prompt.tool.started',
      data: {
        run_id: runId,
        call_id: callId,
        tool_name: 'mcp__dcc-mcp-gateway__call',
        title: slug,
        arguments: {
          tool_slug: slug,
          arguments: {
            dag: true,
            api_key: `sk-${'1234567890abcdef'}`,
            script: `${winUsers}/Alice/scene.ma`,
          },
        },
      },
    };
    const second = {
      seq: 2,
      event_type: 'prompt.tool.updated',
      data: {
        run_id: runId,
        call_id: callId,
        arguments: {
          tool_slug: slug,
          arguments: {
            object_type: 'transform',
            items: [1, 2, 3],
            nested: { mode: 'read' },
          },
        },
      },
    };

    const result = resolveApprovalDescription({
      title: 'Approve runtime action',
      detail: '',
      callId,
      runId,
      events: [second, first],
    }, options);

    expect(result.identified).toBe(true);
    expect(result.persistentGrantRecommended).toBe(true);
    expect(result.title).toBe(slug);
    expect(result.detail).toContain('dag=true');
    expect(result.detail).toContain('object_type=transform');
    expect(result.detail).toContain('items=<3 items>');
    expect(result.detail).not.toContain('sk-1234567890abcdef');
    expect(result.detail).not.toContain('Alice');

    const nestedResult = resolveApprovalDescription({
      title: 'Approve runtime action',
      callId,
      runId,
      events: [{
        seq: 1,
        event_type: 'prompt.tool.started',
        data: {
          run_id: runId,
          call_id: callId,
          tool_name: 'mcp__dcc-mcp-gateway__call',
          title: slug,
          arguments: { tool_slug: slug, arguments: { nested: { mode: 'read' }, emptyObj: {} } },
        },
      }],
    }, options);
    expect(nestedResult.detail).toContain('mode=read');
    expect(nestedResult.detail).toContain('emptyObj=<object>');
  });

  it('does not treat generic gateway wrapper calls or unrelated updates as identified', () => {
    const wrapperOnly = {
      seq: 1,
      event_type: 'prompt.tool.started',
      data: {
        run_id: runId,
        call_id: callId,
        tool_name: 'mcp__dcc-mcp-gateway__call',
        title: 'mcp__dcc-mcp-gateway__call',
        arguments: { arguments: { object_type: 'transform' } },
      },
    };
    const result = resolveApprovalDescription({
      title: 'Approve runtime action',
      callId,
      runId,
      events: [wrapperOnly],
    }, options);
    expect(result.identified).toBe(false);
    expect(result.persistentGrantRecommended).toBe(false);
    expect(result.title).toBe('Unidentified runtime action');
    expect(result.detail).toContain('object_type=transform');

    const empty = resolveApprovalDescription({ title: 'Approve runtime action', detail: '' }, options);
    expect(empty.identified).toBe(false);
    expect(empty.hasResolvedDetail).toBe(false);
  });

  it('redacts secrets, Bearer tokens, nested escaped JSON, and Windows/Unix/UNC paths', () => {
    const escaped = JSON.stringify({
      payload: JSON.stringify({ token: 'top-secret', path: `${unixHome}/alice/file.ma` }),
      ok: true,
    });
    const r1 = resolveApprovalDescription({ title: 'Run tool', detail: escaped });
    expect(r1.detail).not.toContain('top-secret');
    expect(r1.detail).not.toContain('alice');
    expect(r1.detail).toContain('[REDACTED]');

    const unc = `copy ${bs}${bs}server${bs}share${bs}Jane Doe${bs}file.ma and ${unixHome}/bob/out.exr for maya`;
    const r2 = resolveApprovalDescription({ title: 'Run tool', detail: unc });
    expect(r2.detail).toContain('[REDACTED]');
    expect(r2.detail).not.toContain('Jane Doe');
    expect(r2.detail).not.toContain('bob');

    const urlAndRatio = 'fetch https://example.com/api with ratio 1/2 yes / no and Authorization: Bearer tok_abc123';
    const r3 = resolveApprovalDescription({ title: 'Run tool', detail: urlAndRatio });
    expect(r3.detail).toContain('https://example.com/api');
    expect(r3.detail).toContain('1/2');
    expect(r3.detail).not.toContain('tok_abc123');

    const winEscaped = `script="${drive}:${bs}${bs}Users${bs}${bs}Alice${bs}${bs}My File.ma"`;
    const r4 = resolveApprovalDescription({ title: 'Run tool', detail: winEscaped });
    expect(r4.detail).not.toContain('Alice');
    expect(r4.detail).toContain('[REDACTED]');

    const homeTilde = `open ~/projects/demo.ma and ${drive}:/x/a.txt`;
    const r5 = resolveApprovalDescription({ title: 'Run tool', detail: homeTilde });
    expect(r5.detail).not.toContain('demo.ma');

    const oversized = `${drive}:/${'x'.repeat(9000)}`;
    const r6 = resolveApprovalDescription({ title: 'Run tool', detail: oversized });
    expect(r6.detail).toBe('[REDACTED]');
  });

  it('bounds approval tool context per run and supports forgetRun/clear', () => {
    const context = createApprovalToolContext();
    context.remember({ event_type: 'ignored', data: { run_id: runId } });
    context.remember({ event_type: 'prompt.tool.started', data: { run_id: '' } });
    for (let i = 0; i < 20; i += 1) {
      context.remember({
        seq: i,
        event_type: 'prompt.tool.started',
        data: { run_id: 'run-a', call_id: `call-${i}` },
      });
    }
    context.remember({
      seq: 21,
      event_type: 'prompt.tool.started',
      data: { run_id: 'run-b', call_id: 'call-b' },
    });
    expect(context.snapshot().filter((e) => e.data?.run_id === 'run-a').length).toBeLessThanOrEqual(16);
    context.forgetRun('run-a');
    expect(context.snapshot().some((e) => e.data?.run_id === 'run-a')).toBe(false);
    expect(context.snapshot().some((e) => e.data?.run_id === 'run-b')).toBe(true);
    context.forgetRun('');
    context.clear();
    expect(context.snapshot()).toHaveLength(0);
  });

  it('merges snapshot descriptions without overwriting identified details with generic ones', () => {
    const snapshots = [
      { approval_id: 'a1', run_id: 'r1', title: 'Approve runtime action', detail: '' },
      { approval_id: 'a2', run_id: 'r1', title: 'Explicit title', detail: 'Explicit detail' },
    ];
    const current = [
      { approval_id: 'a1', run_id: 'r1', title: slug, detail: `${slug} · args: dag=true`, call_id: callId },
      { approval_id: 'a2', run_id: 'r1', title: 'Unidentified runtime action', detail: 'The runtime did not identify the requested operation, target, or arguments.' },
    ];
    const merged = mergeApprovalSnapshotDescriptions(snapshots, current);
    expect(merged[0]).toMatchObject({ title: slug, call_id: callId });
    expect(merged[1]).toMatchObject({ title: 'Explicit title', detail: 'Explicit detail' });
  });

  it('preserves native_command_identified on snapshot merge and ignores unidentified command fallbacks', () => {
    const cmdExec = parseCommandExecutionIdentity({
      thread_id: 'thr-1',
      turn_id: 'turn-1',
      item_id: 'item-1',
      approval_id: 'retry-1',
      command: 'rg TODO src/',
      identity_source: 'correlated_item',
    });
    expect(isNativeCommandApprovalContext({ approvalKind: 'command_execution' })).toBe(true);
    expect(isRejectApprovalOption({ id: 'decline', label: 'Decline', kind: 'reject_once' })).toBe(true);
    expect(isRejectApprovalOption({ id: 'accept', label: 'Allow once', kind: 'allow_once' })).toBe(false);
    expect(isRejectApprovalOption({ id: 'cancel', label: 'Cancel request' })).toBe(true);
    expect(isRejectApprovalOption({ id: 'allow', label: 'Allow once' })).toBe(false);

    const [mergedIdentified] = mergeApprovalSnapshotDescriptions(
      [{ approval_id: 'a-cmd', session_id: 's1', run_id: 'r1', title: 'Approve command execution', detail: '' }],
      [{
        approval_id: 'a-cmd',
        session_id: 's1',
        run_id: 'r1',
        call_id: 'item-1',
        title: 'Run command: rg TODO src/',
        detail: 'rg TODO src/',
        native_command_identified: true,
        approval_kind: 'command_execution',
        command_execution: cmdExec,
      }],
    );
    expect(mergedIdentified.native_command_identified).toBe(true);
    expect(mergedIdentified.approval_kind).toBe('command_execution');
    expect(mergedIdentified.command_execution?.approval_id).toBe('retry-1');

    const [mergedSnapshotOnly] = mergeApprovalSnapshotDescriptions(
      [{ approval_id: 'a-cmd', session_id: 's1', run_id: 'r1', title: 'Approve command execution', detail: '' }],
      [{
        approval_id: 'a-cmd',
        session_id: 's1',
        run_id: 'r1',
        title: 'Unidentified runtime action',
        detail: 'Command identity is unavailable. Reject this request or stop the run, then inspect the runtime trace.',
        native_command_identified: true,
      }],
    );
    expect(mergedSnapshotOnly.native_command_identified).toBeUndefined();
    expect(mergedSnapshotOnly.title).toBe('Approve command execution');
  });
});
