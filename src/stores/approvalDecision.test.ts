import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient as client, type CueMeshPendingApproval } from '../api/cuemeshClient';
import { approvalKey, isDeciding, matchesApprovalReceipt, pendingDecision } from '../lib/approvalDecision';
import { useWorkbenchStore as store } from './useWorkbenchStore';

const initial = store.getState();
const expires = () => new Date(Date.now() + 30000).toISOString();
const card = (session_id: string, run_id: string): CueMeshPendingApproval => ({
  session_id, run_id, approval_id: 'callback', title: 'Review a file',
  detail: 'Synthetic', expires_at: expires(),
  options: [{ id: 'acceptForSession', label: 'Allow this session', kind: 'allow_always' },
    { id: 'decline', label: 'Decline', kind: 'reject_once' }],
});
const decision = { session_id: 'a', run_id: 'run-a', approval_id: 'callback', option_id: 'acceptForSession' };
const receipt = { ...decision, status: 'resolved', control: { outcome: 'resolved' } };
const choose = () => store.getState().resolvePendingApproval('a', 'run-a', 'callback', 'acceptForSession');
const pending = (session: string) => store.getState().pendingApprovalsBySession[session];
beforeEach(() => {
  vi.spyOn(client, 'decideRunApproval').mockResolvedValue(receipt);
  vi.spyOn(client, 'listSessionApprovals').mockImplementation(async session =>
    [card(session, 'run-' + session), card('foreign', 'run-mismatch')]);
  store.setState({ pendingApprovalsBySession: {}, resolvingApprovalIds: {}, showToast: vi.fn() });
  for (const id of ['a','b']) store.getState().upsertPendingApproval(card(id,'run-' + id));
});
afterEach(() => {
  store.setState(initial, true);
  vi.restoreAllMocks();
});

describe('session approval binding', () => {
  it('only clears the matching run when two pending callbacks share an ID', () => {
    store.getState().upsertPendingApproval(card('a', 'other-run'));
    store.getState().removePendingApproval('a', 'run-a', 'callback');
    expect(pending('a').map(item => item.run_id)).toEqual(['other-run']);
    expect(pending('b').map(item => item.run_id)).toEqual(['run-b']);
  });

  it('submits exactly the advertised callback once and leaves a peer session untouched', async () => {
    const request = choose();
    expect(isDeciding(store.getState().resolvingApprovalIds, decision)).toBe(true);
    expect(isDeciding(store.getState().resolvingApprovalIds, pending('b')[0])).toBe(false);
    await Promise.all([request, choose()]);
    expect(client.decideRunApproval).toHaveBeenCalledExactlyOnceWith('run-a', 'callback', 'acceptForSession', 'a');
    expect(pending('a')).toHaveLength(0);
    await store.getState().refreshSessionApprovals('b');
    expect(pending('b')).toEqual([expect.objectContaining({ session_id: 'b', run_id: 'run-b' })]);
    expect(store.getState().resolvingApprovalIds).toEqual({});
    expect(approvalKey(decision)).not.toEqual(approvalKey(pending('b')[0]));
  });
  it.each([{ session_id: 'b' }, { run_id: 'run-b' }, { approval_id: 'other' },
    { option_id: 'decline' }, { status: 'pending' }, { control: { outcome: 'expired' } }])(
    'refreshes instead of treating a mismatched receipt %j as success', async patch => {
      vi.mocked(client.decideRunApproval).mockResolvedValueOnce({ ...receipt, ...patch });
      await choose();
      expect(client.decideRunApproval).toHaveBeenCalledOnce();
      expect(client.listSessionApprovals).toHaveBeenCalledExactlyOnceWith('a', expect.anything());
      expect(pending('a')).toHaveLength(1);
      expect(store.getState().showToast).toHaveBeenCalledOnce();
    });
  it('does not submit stale or unadvertised actions and does not expose upstream errors', async () => {
    expect(matchesApprovalReceipt(null, decision)).toBe(false);
    expect(pendingDecision([], decision)).toBe(false);
    const a = pending('a')[0];
    expect(pendingDecision([{ ...a, expires_at: 'invalid' }], decision)).toBe(false);
    expect(pendingDecision([a,a], decision)).toBe(false);
    await store.getState().resolvePendingApproval('a','run-b','callback','decline');
    await store.getState().resolvePendingApproval('a','run-a','callback','unknown');
    expect(client.decideRunApproval).not.toHaveBeenCalled();
    vi.mocked(client.decideRunApproval).mockRejectedValueOnce(new Error('private upstream content'));
    await choose();
    expect(JSON.stringify(vi.mocked(store.getState().showToast).mock.calls)).not.toContain('private upstream');
  });
  it('ignores a receipt from a replaced connection and leaves the pending request active', async () => {
    const revision = client.getConnectionRevision();
    const revisionSpy = vi.spyOn(client,'getConnectionRevision').mockReturnValue(revision);
    vi.mocked(client.decideRunApproval).mockImplementationOnce(async () => {
      revisionSpy.mockReturnValue(revision + 1);
      return receipt;
    });
    await choose();
    expect(pending('a')).toHaveLength(1);
    expect(client.listSessionApprovals).not.toHaveBeenCalled();
  });
});
