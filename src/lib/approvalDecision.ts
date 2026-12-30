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

export function matchesApprovalReceipt(raw: unknown, expected: ApprovalDecision): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const receipt = raw as Record<string, unknown>;
  const control = receipt.control;
  return receipt.status === 'resolved' && receipt.session_id === expected.session_id &&
    receipt.run_id === expected.run_id && receipt.approval_id === expected.approval_id &&
    receipt.option_id === expected.option_id && (control === undefined ||
      (!!control && typeof control === 'object' && 'outcome' in control && control.outcome === 'resolved'));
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
