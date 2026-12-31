type Data = Record<string, unknown>;
type Source = 'requested' | 'resolved' | 'audit' | 'receipt';
type Notice =
  | { kind: 'requested'; sessionId: string; title: string }
  | { kind: 'resolved'; sessionId: string; runId: string; approvalId: string; before?: string; after?: string }
  | { kind: 'ambiguous' | 'blocked' | 'refresh'; sessionId: string };

function field(data: Data, camel: string, snake: string) {
  if (data[camel] != null && data[snake] != null && data[camel] !== data[snake]) return null;
  const value = data[camel] ?? data[snake];
  return value == null ? undefined :
    typeof value === 'string' && value.trim() === value && value.length > 0 ? value : null;
}

/** One instance per negotiated call. Never pick a pending card from its title or order. */
export function liveApprovals(callId: string) {
  const pending = new Map<string, { sessionId: string; title: string }>();
  const settled = new Set<string>();
  function lastLabel(sessionId: string) {
    let title: string | undefined;
    for (const item of pending.values()) if (item.sessionId === sessionId) title = item.title;
    return title;
  }
  return (source: Source, data: Data, sessionId: string | null): Notice | undefined => {
    const session = field(data, 'sessionId', 'session_id');
    const call = field(data, 'callId', 'call_id');
    if (!sessionId || (session !== undefined && session !== sessionId) ||
        (call !== undefined && call !== callId)) return;
    const runId = field(data, 'runId', 'run_id');
    const approvalId = field(data, 'approvalId', 'approval_id');
    if (runId === null || approvalId === null) return;
    const key = JSON.stringify([sessionId, runId, approvalId]);
    if (settled.has(key)) return;
    if (source === 'requested') {
      if (!runId || !approvalId) return { kind: 'refresh', sessionId };
      if (pending.has(key)) return;
      const title = typeof data.title === 'string' && data.title.trim() ? data.title : 'Permission required';
      pending.set(key, { sessionId, title });
      return { kind: 'requested', sessionId, title };
    }
    if (data.accepted === false) {
      if (data.reason === 'no_pending_approval') return { kind: 'refresh', sessionId };
      return;
    }
    if (data.decision === 'ambiguous' || data.reason === 'ambiguous_approval') {
      return { kind: 'ambiguous', sessionId };
    }
    if (data.decision === 'blocked_ui_required' || data.requiresUi === true) return { kind: 'blocked', sessionId };
    if (data.approvalResolved === false) return;
    if (source === 'receipt' && (data.approvalResolved !== true || data.accepted !== true)) return;
    if (source !== 'resolved' && !['approved', 'denied'].includes(String(data.decision))) {
      return { kind: 'refresh', sessionId };
    }
    // Legacy acknowledgements can request a fresh snapshot, but never remove a card directly.
    if (!runId || !approvalId || (source === 'receipt' && (!session || !call))) return { kind: 'refresh', sessionId };
    const before = pending.has(key) ? lastLabel(sessionId) : undefined;
    pending.delete(key);
    settled.add(key);
    if (settled.size > 128) settled.delete(settled.values().next().value!);
    return { kind: 'resolved', sessionId, runId, approvalId, before, after: lastLabel(sessionId) };
  };
}
