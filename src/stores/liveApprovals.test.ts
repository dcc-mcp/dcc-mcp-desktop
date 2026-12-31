import { describe, expect, it } from 'vitest';
import { liveApprovals } from './liveApprovals';

const first = { run_id: 'runA', approval_id: 'card', call_id: 'callA', session_id: 'sessionA', title: 'Read' };
const primary = { runId: 'runA', approvalId: 'card', sessionId: 'sessionA', callId: 'callA' };
const ack = { ...primary, accepted: true, approvalResolved: true, decision: 'approved' };

describe('live approval identity', () => {
  it('handles older servers conservatively and never resolves a card from a title, status or unrelated ID', () => {
    const take = liveApprovals('callA');
    for (const data of [
      { title: 'Read' }, { ...primary, status: 'accepted' }, { ...primary, decision: 'accepted' },
      { decision: 'approved', requestId: 'card', runId: 'runA' },
    ]) expect(take('audit', data, 'sessionA')).toEqual({ kind: 'refresh', sessionId: 'sessionA' });
    expect(take('requested', { title: 'Read' }, 'sessionA')).toMatchObject({ kind: 'refresh' });
    expect(take('receipt', { ...ack, callId: undefined }, 'sessionA')).toMatchObject({ kind: 'refresh' });
    expect(take('receipt', { ...ack, sessionId: undefined }, 'sessionA')).toMatchObject({ kind: 'refresh' });
    expect(take('receipt', { ...ack, accepted: undefined }, 'sessionA')).toBeUndefined();
    expect(take('receipt', { accepted: false, reason: 'no_pending_approval' }, 'sessionA'))
      .toMatchObject({ kind: 'refresh' });
    expect(take('receipt', { accepted: false }, 'sessionA')).toBeUndefined();
    expect(take('audit', { decision: 'blocked_ui_required' }, 'sessionA')).toMatchObject({ kind: 'blocked' });
    expect(take('audit', { decision: 'ambiguous' }, 'sessionA')).toMatchObject({ kind: 'ambiguous' });
  });

  it('validates every supplied spelling and retains a distinct request on the same call', () => {
    const take = liveApprovals('callA');
    expect(take('requested', first, 'sessionA')).toMatchObject({ kind: 'requested', title: 'Read' });
    expect(take('requested', { ...first, run_id: 'runB', title: 'Second' }, 'sessionA'))
      .toMatchObject({ title: 'Second' });
    for (const bad of [
      { call_id: 'wrong' }, { approval_id: 'wrong' }, { runId: 123 }, { approvalId: ' ' },
      { runId: 'runA ' }, { session_id: 'other' },
    ]) expect(take('receipt', { ...ack, ...bad }, 'sessionA')).toBeUndefined();
    expect(take('receipt', ack, null)).toBeUndefined();
    expect(take('receipt', ack, 'other')).toBeUndefined();
    expect(take('receipt', ack, 'sessionA')).toMatchObject({
      before: 'Second', after: 'Second', runId: 'runA', approvalId: 'card',
    });
    expect(take('resolved', { ...first, run_id: 'runB' }, 'sessionA')).toMatchObject({
      before: 'Second', after: undefined, runId: 'runB',
    });
  });

  it('handles receipts without a prior announcement, keeps recent replays quiet and scopes them to the session', () => {
    const take = liveApprovals('callA');
    for (let i = 0; i < 132; i++) {
      const data = { ...primary, approvalId: 'card-' + i };
      expect(take('resolved', data, 'sessionA')).toMatchObject({ kind: 'resolved', before: undefined });
      expect(take('requested', data, 'sessionA')).toBeUndefined();
    }
    expect(take('requested', { ...primary, approvalId: 'card-131', sessionId: 'next' }, 'next'))
      .toMatchObject({ kind: 'requested', sessionId: 'next' });
  });
});
