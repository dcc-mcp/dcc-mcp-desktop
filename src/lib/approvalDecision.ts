import { eventPageLimit, readEventPage, type SessionEventPosition } from './cueMeshCursor.ts';

/** Desktop decision IDs are distinct from the provider's optional callback ID. */
export interface ApprovalBinding {
  session_id: string;
  run_id: string;
  approval_id: string;
}

export interface ApprovalDecision extends ApprovalBinding {
  option_id: string;
}

export function approvalKey(approval: ApprovalBinding): string {
  return JSON.stringify([approval.session_id, approval.run_id, approval.approval_id]);
}

export function isDeciding(resolving: Record<string, boolean>, approval: ApprovalBinding): boolean {
  return resolving[approvalKey(approval)] === true || resolving[approval.approval_id] === true;
}

function matchesDecision(raw: unknown, expected: ApprovalDecision): raw is Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const receipt = raw as Record<string, unknown>;
  const control = receipt.control;
  return receipt.status === 'resolved' &&
    receipt.run_id === expected.run_id && receipt.approval_id === expected.approval_id &&
    receipt.option_id === expected.option_id && (control === undefined ||
      (!!control && typeof control === 'object' && 'outcome' in control && control.outcome === 'resolved'));
}

export function matchesApprovalReceipt(raw: unknown, expected: ApprovalDecision): boolean {
  return matchesDecision(raw, expected) && raw.session_id === expected.session_id;
}

interface DecisionPage {
  session_id?: string;
  events: Array<SessionEventPosition & { event_type: string; data: unknown }>;
  next_after: number;
}

/** An empty acknowledgement or a legacy receipt without its session
 * needs an independently scoped resolution event. Never repeat the POST. */
export async function confirmApprovalReceipt(
  raw: unknown, expected: ApprovalDecision, after: number,
  current: () => boolean, read: (cursor: number, signal: AbortSignal) => Promise<DecisionPage>,
): Promise<boolean> {
  if (!current()) return false;
  if (matchesApprovalReceipt(raw, expected)) return true;
  if (raw !== null && (!matchesDecision(raw, expected) || 'session_id' in raw)) return false;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<false>(resolve => {
    timer = setTimeout(() => { controller.abort(); resolve(false); }, 3000);
  });
  const active = () => current() && !controller.signal.aborted;
  const reconcile = async () => {
    let cursor = after;
    let resolved = false;
    for (let page = 0; page < 4 && active(); page++) {
      const response = await read(cursor, controller.signal);
      if (!active()) return false;
      const result = readEventPage(cursor, response, expected.session_id);
      for (const event of result.events) {
        if (!event.data || typeof event.data !== 'object') continue;
        const data = event.data as Record<string, unknown>;
        if (data.run_id !== expected.run_id || data.approval_id !== expected.approval_id) continue;
        if ((data.session_id != null && data.session_id !== expected.session_id) ||
            (event.session_id ?? data.session_id ?? response.session_id) !== expected.session_id) return false;
        if (event.event_type === 'prompt.approval.requested') resolved = false;
        if (event.event_type === 'prompt.approval.resolved') resolved = data.option_id === expected.option_id;
      }
      cursor = result.next_after;
      if (result.events.length >= eventPageLimit) continue;
      if (resolved || page >= 2) return resolved;
      await new Promise(resolve => setTimeout(resolve, 180));
    }
    return false;
  };
  try {
    return await Promise.race([reconcile(), deadline]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export function pendingDecision(
  list: readonly (ApprovalBinding & { expires_at?: string; options: readonly { id: string }[] })[],
  expected: ApprovalDecision,
): boolean {
  const matches = list.filter(item => approvalKey(item) === approvalKey(expected));
  if (matches.length !== 1) return false;
  const [item] = matches;
  if (item.expires_at && !(Date.parse(item.expires_at) > Date.now())) return false;
  return !!expected.option_id && item.options.filter(option => option.id === expected.option_id).length === 1;
}
