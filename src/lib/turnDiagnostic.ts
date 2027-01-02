import { runFields } from '../api/runFields.ts';

export type TurnFailureKind =
  | 'input_rejected'
  | 'reconciliation'
  | 'cancelled'
  | 'predecessor_blocked'
  | 'rate_limit'
  | 'auth'
  | 'policy_changed'
  | 'dcc_target_changed'
  | 'workspace_root_denied'
  | 'model_rejected'
  | 'timeout'
  | 'dcc_cua'
  | 'generic';

function isAuthenticationFailure(low: string): boolean {
  return low.includes('unauthorized') ||
    /\b(?:http\s*|status\s*[:=]?\s*)401\b/.test(low) ||
    /\bsign[ -]in\b/.test(low) ||
    low.includes('missing bearer') ||
    low.includes('auth_failed') ||
    /\b(?:failed to authenticate|authentication (?:failed|required))\b/.test(low) ||
    /\b(?:oauth2? (?:session|token)|(?:access|refresh) token) (?:has )?expired\b/.test(low) ||
    /\b(?:failed to refresh oauth2? (?:session|token)|oauth2? token refresh failed)\b/.test(low);
}

/** Closed runtime codes that must survive history reload instead of degrading to 'Failed'. */
export const STABLE_RUNTIME_FAILURE_CODES = [
  'permission_denied',
  'transport_disconnected',
] as const;

/** Additional sandbox permission rejections carry no HTTP status. */
const PERMISSION_TEXT_PATTERNS = [
  /\bpermission[ _-]?denied\b/i,
  /\bforbidden\b/i,
  /\bapproval[_ -]?denied\b/i,
  /\b403\b/,
];

export function isStablePermissionDenial(message: string): boolean {
  return PERMISSION_TEXT_PATTERNS.some(pattern => pattern.test(message));
}

/** Transport disconnects carry no HTTP status; keep the closed code across history reload. */
const TRANSPORT_DISCONNECT_PATTERNS = [
  /\bconnection lost\b/i,
  /\bnetwork request failed\b/i,
  /\bfailed to fetch\b/i,
  /\bdisconnect(?:ed)?\b/i,
];

export function isStableTransportDisconnect(message: string): boolean {
  return TRANSPORT_DISCONNECT_PATTERNS.some(pattern => pattern.test(message));
}

// Never copy excerpts from an error into a turn, the clipboard or a voice transcript.
// Older services can include the entire upstream response in an error string.
export const PUBLIC_FAILURE_CODES = [
  'permission_denied',
  'transport_disconnected',
  'invalid_request_error',
  'model_not_found',
  'rate_limit_exceeded',
  'context_length_exceeded',
  'insufficient_quota',
  'server_error',
  'overloaded_error',
  'needs_reconciliation',
  'blocked_by_uncertain_predecessor',
  'window_already_held_on_connection',
  'window_already_held',
  'queue_unavailable',
  'target_minimized',
  'foreground_activation_refused',
  'runtime_missing',
  'discovery_pending',
  'ambiguous_discovery',
  'workspace_root_denied',
] as const;

// Native workspace-root denials arrive either as a closed reason code or as a
// redacted CueMesh/Codex phrase. Match only the bounded phrases so no path or
// free-form upstream text can reach a turn, receipt, or clipboard.
export const WORKSPACE_ROOT_DENIED_CODE = 'workspace_root_denied';
const WORKSPACE_ROOT_DENIED_PATTERNS = [
  /\bworkspace_root_denied\b/i,
  /\bextra writable root\b/i,
  /\bbroadened (?:workspace-write|read-only) sandbox\b/i,
  /\bunverifiable writable root\b/i,
];

export function isWorkspaceRootDenial(message: string): boolean {
  return WORKSPACE_ROOT_DENIED_PATTERNS.some(pattern => pattern.test(message));
}

const SAFE_INPUT_REJECTION_REASONS = new Set([
  'selected model not supported',
  'selected model is not supported',
  'model not supported',
  'attachment upload timed out',
  'invalid model',
  'unsupported attachment',
]);

function formatInputRejectedDetail(message: string): string {
  const match = message.match(
    /^(CueMesh HTTP 422|Invalid run input)\b(?:[ \t]*\(([a-z_.]{1,64})\))?/,
  );
  if (!match) return 'Invalid run input';
  const [, prefix, field] = match;
  if (field) return runFields.has(field) ? `${prefix} (${field})` : prefix;
  const reason = message.slice(match[0].length).match(/^:\s*(.+)$/)?.[1]?.trim().toLowerCase();
  if (reason && SAFE_INPUT_REJECTION_REASONS.has(reason)) {
    return `${prefix}: ${reason}`;
  }
  return prefix;
}

/**
 * Project raw provider/runner errors to a closed, privacy-safe diagnostic string.
 * Free-form text (paths, filenames, shell commands, arguments, tokens) must never
 * reach user-visible technical details or copied failure summaries.
 */
function formatPublicFailureDetail(message: string): string {
  const statusMatch = message.match(/\b(?:http\s*|status\s*[:=]?\s*)([45]\d\d)\b/i);
  const low = message.toLowerCase();
  const codes: string[] = [];
  for (const code of PUBLIC_FAILURE_CODES) {
    if (
      new RegExp(`\\b${code}\\b`).test(low) &&
      !codes.some((existing) => existing.includes(code))
    ) {
      codes.push(code);
      if (codes.length >= 2) break;
    }
  }
  if (statusMatch && codes.length > 0) {
    return `HTTP ${statusMatch[1]} (${codes.join(', ')})`;
  }
  if (statusMatch) {
    return `HTTP ${statusMatch[1]}`;
  }
  return codes.join(', ');
}

function failureKind(message: string, low: string, auth: boolean): TurnFailureKind {
  if (isWorkspaceRootDenial(message)) return 'workspace_root_denied';
  if (message === 'The selected DCC process changed. Please choose it again.' ||
      message === 'dcc_target_changed') return 'dcc_target_changed';
  if (/^(?:CueMesh HTTP 422|Invalid run input)\b/.test(message)) return 'input_rejected';
  if (
    low.includes('window_already_held') ||
    low.includes('queue_unavailable') ||
    low.includes('target_minimized') ||
    low.includes('foreground_activation_refused') ||
    low.includes('dcc-cua') ||
    low.includes('dcc_cua') ||
    low.includes('ui-control')
  ) return 'dcc_cua';
  if (
    low.includes('needs_reconciliation') ||
    low.includes('unconfirmed prompt outcome') ||
    (low.includes('409') && low.includes('reconcile'))
  ) return 'reconciliation';
  if (low.includes('blocked_by_uncertain_predecessor')) return 'predecessor_blocked';
  if (
    low.includes('usage limit') ||
    low.includes('rate_limit') ||
    low.includes('rate limit') ||
    low.includes('quota') ||
    /\b(?:http\s*|status\s*[:=]?\s*)429\b/.test(low)
  ) return 'rate_limit';
  if (auth) return 'auth';
  if (
    low === 'policy_changed' ||
    low.includes('session policy revision changed before dispatch') ||
    low.includes('session policy revision is stale') ||
    low.includes('stale policy revision') ||
    low.includes('coding runtime or originating policy changed before dispatch')
  ) return 'policy_changed';
  if (
    low === 'model_rejected' ||
    low.includes('model_not_found') ||
    low.includes('not supported') ||
    low.includes('did not start with the selected model') ||
    low.includes('did not complete')
  ) return 'model_rejected';
  if (low.includes('timed out') || low.includes('timeout') || low.includes('no output for')) return 'timeout';
  return 'generic';
}

/** Extract only a category and schema-approved details, even for earlier stored responses. */
export function turnDiagnostic(raw: unknown) {
  const message = typeof raw === 'string' ? raw.trim() : '';
  const low = message.toLowerCase();
  const auth = isAuthenticationFailure(low);
  const kind = failureKind(message, low, auth);
  const technicalDetail = auth || kind === 'policy_changed' || kind === 'workspace_root_denied' ? ''
    : kind === 'input_rejected' ? formatInputRejectedDetail(message) : formatPublicFailureDetail(message);
  return { kind, technicalDetail };
}

/** Store only stable categories that can be classified again when a thread is restored.
 * Timeout stages are resolved later from the original turn timestamps. */
export function storedTurnFailure(raw: unknown, fallback: 'Failed' | 'Run status unavailable' = 'Failed'): string {
  const message = typeof raw === 'string' ? raw : '';
  const { kind, technicalDetail } = turnDiagnostic(message);
  // Native workspace-root denials arrive with a redacted reason. Never store
  // raw text (which may echo paths or diagnostic prose) on a turn or receipt.
  if (kind === 'workspace_root_denied') return WORKSPACE_ROOT_DENIED_CODE;
  const cancelled = /\bcancell?ed\b/i.test(message) ? ' cancelled' : '';
  if (kind === 'generic') {
    // HTTP 422 rejection precedes transport phrase overrides so the status is preserved.
    const http422 = /\b(?:http\s*|status\s*[:=]?\s*)422\b/i.test(message) ? 'HTTP 422' : '';
    if (isStablePermissionDenial(message)) return http422 || 'permission_denied';
    if (isStableTransportDisconnect(message)) return http422 || 'transport_disconnected';
    for (const code of STABLE_RUNTIME_FAILURE_CODES) {
      if (new RegExp('\\b' + code + '\\b', 'i').test(message)) return code;
    }
    return http422 || technicalDetail || fallback;
  }
  if (technicalDetail && kind !== 'reconciliation' && turnDiagnostic(technicalDetail).kind === kind) {
    return technicalDetail;
  }
  switch (kind) {
    case 'input_rejected': return technicalDetail || 'Invalid run input';
    case 'reconciliation': return 'needs_reconciliation' + cancelled;
    case 'predecessor_blocked': return 'blocked_by_uncertain_predecessor';
    case 'rate_limit': return 'rate_limit';
    case 'auth': return 'auth_failed';
    case 'policy_changed': return 'policy_changed';
    case 'dcc_target_changed': return 'dcc_target_changed';
    case 'model_rejected': return 'model_rejected';
    case 'timeout': return 'timeout' + cancelled;
    case 'dcc_cua': return 'dcc_cua';
    case 'cancelled': return 'cancelled';
  }
}
