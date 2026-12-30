import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InlineApprovalCard } from '../../../components/chat/InlineApprovalCard';
import { approvalDirectoryLabel, oneTimeApprovalLabel } from '../../../lib/approvalDescription';
import { useWorkbenchStore as store } from '../../../stores/useWorkbenchStore';
import { cuemeshClient as client, type CueMeshPendingApproval } from '../../../api/cuemeshClient';
import { applyApprovalEvents } from './approvalEvents';
import type { PromptEvent } from './client';
import StructuredApproval from './StructuredApproval.tsx';

vi.mock('react-i18next', async importOriginal => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (_key: string, text: string) => text }),
}));
const initial = store.getState();
const session = 'chat-a';
const run = 'run-a';
const callback = 'decision-a';
const scope = { session_id: session, run_id: run, approval_id: callback };
const command = { thread_id: 'thread-a', turn_id: 'turn-a', item_id: 'tool-a', approval_id: 'retry-callback',
  identity_source: 'request_params', command: 'Get-ChildItem', kind: 'command', session_scope: 'native_thread' };
const event = (): PromptEvent => ({
  seq: 1, event_type: 'prompt.approval.requested', session_id: session,
  data: { ...scope, title: 'Approve command execution', approval_kind: 'command_execution',
    command_execution: command, expires_at: new Date(Date.now() + 60000).toISOString(), options: [
      { id: 'accept', label: 'Allow once', kind: 'allow_once' },
      { id: 'acceptForSession', label: 'Allow for session', kind: 'allow_always' },
      { id: 'decline', label: 'Decline', kind: 'reject_once' },
    ] },
});
const fromEvent = (evt: PromptEvent) => applyApprovalEvents(undefined, [evt], run, Date.now(), undefined, undefined, session);
let view: ReactTestRenderer;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  store.setState({ pendingApprovalsBySession: {}, resolvingApprovalIds: {}, showToast: vi.fn() });
});
afterEach(() => {
  act(() => view?.unmount());
  store.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('approval cards through the session decision contract', () => {
  it('localizes one-time choices without relabeling a custom or permanent action', () => {
    const translate = (key: string) => key;
    expect(oneTimeApprovalLabel({ kind: 'allow_once', label: 'Allow once' }, translate)).toBe('approval.allowOnce');
    expect(oneTimeApprovalLabel({ kind: 'reject_once', label: 'Decline' }, translate)).toBe('approval.decline');
    expect(oneTimeApprovalLabel({ kind: 'allow_once', label: 'Read only' }, translate)).toBe('Read only');
    expect(oneTimeApprovalLabel({ kind: 'allow_always', label: 'Allow once' }, translate)).toBe('Allow once');
  });
  it('distinguishes project directories without exposing a home account name', () => {
    expect(approvalDirectoryLabel('/home/example/one/work')).toBe('~ › one › work');
    expect(approvalDirectoryLabel('/home/example/two/work')).toBe('~ › two › work');
    expect(approvalDirectoryLabel('D:\\shots\\测试')).toBe('D: › shots › 测试');
  });

  it('distinguishes CueMesh command memory from a native session grant on both cards', async () => {
    const request = event();
    request.data.command_execution = { ...command, approval_id: undefined, cwd: 'workspace', session_scope: 'cuemesh_command' };
    const option = 'allowCommandForSession';
    request.data.options = [
      { id: option, label: 'Remember command', kind: 'allow_always' },
      { id: 'acceptForSession', label: 'Unrelated option', kind: 'allow_always' },
      { id: 'decline', label: 'Decline', kind: 'reject_once' },
    ];
    const approval = fromEvent(request)!;
    const onDecision = vi.fn(async () => {});
    act(() => { view = create(createElement(StructuredApproval, {
      approval, ui: approval.ui, sessionId: session, onDecision,
    })); });
    expect(view.root.findAllByProps({ 'data-option-id': 'acceptForSession' })).toHaveLength(0);
    expect(view.root.findByProps({ 'data-testid': 'approval-directory' }).findByType('bdi').children).toEqual(['workspace']);
    expect(view.root.findByType('footer').children.join('')).toContain('session choice');
    await act(async () => { view.root.findByProps({ 'data-option-id': option }).props.onClick(); });
    expect(onDecision).toHaveBeenCalledExactlyOnceWith({
      kind: 'decide_run_approval', run_id: run, approval_id: callback, option_id: option,
    });
    const onDecide = vi.fn();
    act(() => { view.update(createElement(InlineApprovalCard, {
      approval: { ...approval, session_id: session }, onDecide,
    })); });
    expect(view.root.findAllByProps({ 'data-testid': 'approval-option-acceptForSession' })).toHaveLength(0);
    expect(view.root.findByProps({ 'data-testid': 'approval-directory' }).findByType('bdi').children).toEqual(['workspace']);
    act(() => view.root.findByProps({ 'data-testid': 'approval-option-' + option }).props.onClick());
    expect(onDecide).toHaveBeenCalledExactlyOnceWith(run, callback, option);
  });

  it.each([{ cwd: '' }, { cwd: '/home/example/.ssh' }, { cwd: 'one/../two' }, { cwd: 'one\u202etwo' },
    { cwd: 'private=token' }, { cwd: 'https://example.invalid' }, { network_target: 'https://example.invalid' }, { approval_id: 'retry' },
    { kind: 'writeStdin' }, { command: 'x'.repeat(321) }, { session_scope: 'native_thread' }])(
    'excludes the local command grant when the scope is incomplete or changed %j', patch => {
      const request = event();
      request.data.command_execution = { ...command, cwd: 'workspace', approval_id: undefined, session_scope: 'cuemesh_command', ...patch };
      request.data.options = [{ id: 'allowCommandForSession', label: 'Remember', kind: 'allow_always' },
        { id: 'decline', label: 'Decline', kind: 'reject_once' }];
      const approval = fromEvent(request)!;
      act(() => { view = create(createElement(InlineApprovalCard, {
        approval: { ...approval, session_id: session }, onDecide: vi.fn(),
      })); });
      expect(view.root.findAllByProps({ 'data-testid': 'approval-option-allowCommandForSession' })).toHaveLength(0);
      expect(view.root.findAllByProps({ 'data-testid': 'approval-option-decline' })).toHaveLength(1);
    });

  it('routes a click through the store to the exact CueMesh callback, never the provider retry ID', async () => {
    const approval: CueMeshPendingApproval = { ...fromEvent(event())!, session_id: session };
    store.getState().upsertPendingApproval(approval);
    const network = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(client.getBaseUrl() + '/api/v1/runs/run-a/approvals/decision-a');
      expect(init.method).toBe('POST');
      expect(JSON.parse(String(init.body))).toEqual({ session_id: session, option_id: 'acceptForSession' });
      return Response.json({ ...scope, status: 'resolved', option_id: 'acceptForSession', control: { outcome: 'resolved' } });
    });
    vi.stubGlobal('fetch', network);
    act(() => { view = create(createElement(InlineApprovalCard, {
      approval, onDecide: (id, nonce, option) => store.getState().resolvePendingApproval(session, id, nonce, option),
    })); });
    await act(async () => { await view.root.findByProps({ 'data-testid': 'approval-option-acceptForSession' }).props.onClick(); });
    expect(network).toHaveBeenCalledOnce();
    expect(store.getState().pendingApprovalsBySession[session]).toEqual([]);
    expect(store.getState().showToast).not.toHaveBeenCalled();
  });

  it('binds the structured card to the same session action and only accepts one click', async () => {
    const approval = fromEvent(event())!;
    const onDecision = vi.fn(async () => {});
    act(() => { view = create(createElement(StructuredApproval, {
      approval, ui: approval.ui, sessionId: session, onDecision,
    })); });
    const button = view.root.findByProps({ 'data-option-id': 'acceptForSession' });
    await act(async () => { button.props.onClick(); button.props.onClick(); });
    expect(onDecision).toHaveBeenCalledExactlyOnceWith({
      kind: 'decide_run_approval', run_id: run, approval_id: callback, option_id: 'acceptForSession',
    });
  });

  it.each([{ session_scope: undefined }, { identity_source: 'unidentified' }, { item_id: '' }, { kind: 'humanCommand' }])(
    'keeps the session action unavailable for %j', patch => {
      const request = event();
      request.data.command_execution = { ...command, ...patch };
      const approval = fromEvent(request)!;
      act(() => { view = create(createElement(InlineApprovalCard, {
        approval: { ...approval, session_id: session }, onDecide: vi.fn(),
      })); });
      expect(view.root.findAllByProps({ 'data-testid': 'approval-option-acceptForSession' })).toHaveLength(0);
      expect(view.root.findAllByProps({ 'data-testid': 'approval-option-decline' })).toHaveLength(1);
    });

  it('ignores an envelope from another session even when the body looks current', () => {
    expect(fromEvent({ ...event(), session_id: 'foreign' })).toBeUndefined();
  });
});
