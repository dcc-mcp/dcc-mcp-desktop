/**
 * Conversation and thread lifecycle helpers: draft blank chats, orphan empty
 * thread filtering, structured turn-failure classification, repeat-stop guard,
 * and Start Fresh keyboard shortcut matching.
 */

import type { ChatTurn, WorkbenchThread } from '../types/workbench';
import { isRunInputField } from './runInputFields';
import {
  classifyAcpTimeoutStage,
  DEFAULT_ACP_APPROVAL_WAIT_MS,
  DEFAULT_ACP_IDLE_TIMEOUT_MS,
  type AcpTimeoutStage,
} from './acpTurnTiming';

/** Retiring one lane must leave any other streaming turn active. */
export function updateThreadTurns(thread: WorkbenchThread, turns: ChatTurn[]): WorkbenchThread {
  const remaining = turns.find((turn) => turn.streaming && turn.runId === thread.activeRunId)
    ?? turns.find((turn) => turn.streaming);
  return { ...thread, turns, running: !!remaining, activeRunId: remaining?.runId };
}

export interface TimeoutStageContext {
  startedAtMs?: number | null;
  lastProgressAtMs?: number | null;
  approvalRequestedAtMs?: number | null;
  approvalExpiresAtMs?: number | null;
  idleTimeoutMs?: number;
  approvalTimeoutMs?: number;
  nowMs?: number;
  cancelled?: boolean;
}

export const DRAFT_THREAD_PREFIX = 'draft:';
export const STOP_REPEAT_GUARD_MS = 1_000;

export function createDraftThreadId(agentId: string): string {
  const safeAgent = (agentId || 'voxy-lead').trim() || 'voxy-lead';
  return `${DRAFT_THREAD_PREFIX}${safeAgent}:${Date.now()}`;
}

export function isDraftThreadId(threadId: string | null | undefined): boolean {
  return typeof threadId === 'string' && threadId.startsWith(DRAFT_THREAD_PREFIX);
}

/** Detect raw internal CueMesh session IDs (`ses_2b833bc7...`) that must never render as visible thread titles. */
export function isRawSessionIdTitle(title: string | null | undefined): boolean {
  if (!title) return true;
  const trimmed = title.trim();
  if (!trimmed) return true;
  return /^ses_[a-f0-9]{8,}$/i.test(trimmed) || /^personal_[a-z0-9_-]+$/i.test(trimmed);
}

/**
 * Legacy zero-message untitled orphan side-threads (`ses_...` created by earlier builds
 * when clicking New Chat without ever sending a message) stay hidden from sidebar lists
 * so the sidebar never fills with empty rows, while remaining purgeable via Clean Empty Threads.
 */
export function isOrphanEmptySideThread(
  thread: {
    id: string;
    cuemeshSessionId?: string | null;
    title?: string | null;
    rawTitleWasSessionId?: boolean;
    isDraft?: boolean;
    pinned?: boolean;
    hasVoice?: boolean;
    threadKind?: string;
    running?: boolean;
    turns?: unknown[];
  },
  activeThreadId: string | null,
): boolean {
  if (thread.isDraft) return true;
  if ((thread.cuemeshSessionId || thread.id || '').startsWith('personal_')) return false;
  if (thread.id === activeThreadId) return false;
  if (thread.pinned || thread.hasVoice || thread.threadKind === 'voice' || thread.running) {
    return false;
  }
  if ((thread.turns?.length ?? 0) > 0) return false;
  return Boolean(thread.rawTitleWasSessionId) || isRawSessionIdTitle(thread.title);
}

export type TurnFailureKind =
  | 'input_rejected'
  | 'reconciliation'
  | 'cancelled'
  | 'predecessor_blocked'
  | 'rate_limit'
  | 'auth'
  | 'model_rejected'
  | 'timeout'
  | 'dcc_cua'
  | 'generic';

export interface ClassifiedTurnFailure {
  kind: TurnFailureKind;
  titleKey: string;
  defaultTitle: string;
  hintKey: string;
  defaultHint: string;
  rawDetail: string;
  canRetry: boolean;
  suggestFreshStart: boolean;
}

function classifyFailureStage(stageContext?: TimeoutStageContext): AcpTimeoutStage | null {
  if (!stageContext) return null;
  return classifyAcpTimeoutStage({
    idleTimeoutMs: stageContext.idleTimeoutMs ?? DEFAULT_ACP_IDLE_TIMEOUT_MS,
    approvalTimeoutMs: stageContext.approvalTimeoutMs ?? DEFAULT_ACP_APPROVAL_WAIT_MS,
    startedAtMs: stageContext.startedAtMs,
    lastProgressAtMs: stageContext.lastProgressAtMs,
    approvalRequestedAtMs: stageContext.approvalRequestedAtMs,
    approvalExpiresAtMs: stageContext.approvalExpiresAtMs,
    nowMs: stageContext.nowMs ?? Date.now(),
    cancelled: stageContext.cancelled,
  });
}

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

const PUBLIC_FAILURE_CODES = [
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
] as const;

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
    /^(CueMesh HTTP 422|Invalid run input)(?:\s*\(([a-zA-Z][a-zA-Z0-9_.-]{0,63})\))?(?::\s*(.+))?$/,
  );
  if (!match) return 'Invalid run input';
  const [, prefix, field, rawReason] = match;
  if (field) return isRunInputField(field) ? `${prefix} (${field})` : prefix;
  const reason = rawReason?.trim();
  if (reason && SAFE_INPUT_REJECTION_REASONS.has(reason.toLowerCase())) {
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

export function classifyTurnFailure(
  rawError: string,
  stageContext?: TimeoutStageContext,
): ClassifiedTurnFailure {
  const message = (rawError || '').trim();
  const low = message.toLowerCase();
  const auth = isAuthenticationFailure(low);
  // Provider errors may include private diagnostics (paths, commands, arguments,
  // tokens). Suppress them even when a higher-priority outcome determines the card.
  const isInputRejected = /^(?:CueMesh HTTP 422|Invalid run input)\b/.test(message);
  const detail = auth
    ? ''
    : isInputRejected
      ? formatInputRejectedDetail(message)
      : formatPublicFailureDetail(message);

  if (isInputRejected) {
    return {
      kind: 'input_rejected',
      titleKey: 'chat.failure.inputRejectedTitle',
      defaultTitle: 'Message not accepted',
      hintKey: 'chat.failure.inputRejectedHint',
      defaultHint: 'Check the model and attachments before sending again. See technical details for the rejected field.',
      rawDetail: detail,
      canRetry: false,
      suggestFreshStart: false,
    };
  }

  if (
    low.includes('window_already_held') ||
    low.includes('queue_unavailable') ||
    low.includes('target_minimized') ||
    low.includes('foreground_activation_refused') ||
    low.includes('dcc-cua') ||
    low.includes('dcc_cua') ||
    low.includes('ui-control')
  ) {
    return {
      kind: 'dcc_cua',
      titleKey: 'chat.failure.dccCuaTitle',
      defaultTitle: 'DCC control route could not reach the bound window',
      hintKey: 'chat.failure.dccCuaHint',
      defaultHint:
        'Verify the exact DCC PID/HWND and release any stale DCC-CUA task lease, then retry. The desktop client will keep the failed receipt for review.',
      rawDetail: detail,
      canRetry: true,
      suggestFreshStart: false,
    };
  }

  if (
    low.includes('needs_reconciliation') ||
    low.includes('unconfirmed prompt outcome') ||
    (low.includes('409') && low.includes('reconcile'))
  ) {
    const timeoutStage = classifyFailureStage(stageContext);
    if (timeoutStage === 'cancelled') {
      return {
        kind: 'cancelled',
        titleKey: 'chat.failure.cancelledTitle',
        defaultTitle: 'Agent run was cancelled',
        hintKey: 'chat.failure.cancelledHint',
        defaultHint: 'The turn was stopped before a tool could be replayed. Nothing was retried automatically.',
        rawDetail: detail,
        canRetry: true,
        suggestFreshStart: false,
      };
    }
    if (timeoutStage === 'idle' || timeoutStage === 'pending_approval') {
      const isApproval = timeoutStage === 'pending_approval';
      return {
        kind: 'timeout',
        titleKey: isApproval ? 'chat.failure.approvalTimeoutTitle' : 'chat.failure.idleTimeoutTitle',
        defaultTitle: isApproval
          ? 'Turn timed out while waiting for approval'
          : 'Turn timed out after a period of inactivity',
        hintKey: isApproval ? 'chat.failure.approvalTimeoutHint' : 'chat.failure.idleTimeoutHint',
        defaultHint: isApproval
          ? 'The approval card expired before a decision arrived. Inspect the last action before retrying; no tool was replayed automatically.'
          : 'The agent stopped reporting progress. Inspect the last tool result before retrying; no tool was replayed automatically.',
        rawDetail: detail,
        canRetry: true,
        suggestFreshStart: true,
      };
    }
    return {
      kind: 'reconciliation',
      titleKey: 'chat.failure.reconciliationTitle',
      defaultTitle: 'Previous turn was interrupted before finishing',
      hintKey: 'chat.failure.reconciliationHint',
      defaultHint:
        'Check the result of the previous run before deciding whether to retry.',
      rawDetail: detail,
      canRetry: true,
      suggestFreshStart: true,
    };
  }

  if (low.includes('blocked_by_uncertain_predecessor')) {
    return {
      kind: 'predecessor_blocked',
      titleKey: 'chat.failure.predecessorBlockedTitle',
      defaultTitle: 'Queued follow-up paused after previous turn failed',
      hintKey: 'chat.failure.predecessorBlockedHint',
      defaultHint: 'Retry this message or Start Fresh to reset the thread engine session.',
      rawDetail: detail,
      canRetry: true,
      suggestFreshStart: true,
    };
  }

  if (
    low.includes('usage limit') ||
    low.includes('rate_limit') ||
    low.includes('rate limit') ||
    low.includes('quota') ||
    /\b(?:http\s*|status\s*[:=]?\s*)429\b/.test(low)
  ) {
    return {
      kind: 'rate_limit',
      titleKey: 'chat.failure.rateLimitTitle',
      defaultTitle: 'Provider usage or rate limit reached',
      hintKey: 'chat.failure.rateLimitHint',
      defaultHint: 'Switch models in the composer or wait briefly before retrying.',
      rawDetail: detail,
      canRetry: true,
      suggestFreshStart: false,
    };
  }

  if (auth) {
    return {
      kind: 'auth',
      titleKey: 'chat.failure.authTitle',
      defaultTitle: 'Check your sign-in for the selected engine',
      hintKey: 'chat.failure.authHint',
      defaultHint: 'Your sign-in may have expired. Check that the engine selected in Desktop and its settings match your usual setup. Sign in again if needed.',
      rawDetail: detail,
      canRetry: true,
      suggestFreshStart: false,
    };
  }

  if (
    low.includes('model_not_found') ||
    low.includes('not supported') ||
    low.includes('did not start with the selected model') ||
    low.includes('did not complete')
  ) {
    return {
      kind: 'model_rejected',
      titleKey: 'chat.failure.modelRejectedTitle',
      defaultTitle: 'The selected model could not complete this turn',
      hintKey: 'chat.failure.modelRejectedHint',
      defaultHint: 'Try Retry, Start Fresh, or switch to another model in the composer.',
      rawDetail: detail,
      canRetry: true,
      suggestFreshStart: true,
    };
  }

  if (low.includes('timed out') || low.includes('timeout') || low.includes('no output for')) {
    const timeoutStage = classifyFailureStage(stageContext);
    if (timeoutStage === 'cancelled') {
      return {
        kind: 'cancelled',
        titleKey: 'chat.failure.cancelledTitle',
        defaultTitle: 'Agent run was cancelled',
        hintKey: 'chat.failure.cancelledHint',
        defaultHint: 'The turn was stopped before a tool could be replayed. Nothing was retried automatically.',
        rawDetail: detail,
        canRetry: true,
        suggestFreshStart: false,
      };
    }
    const isApproval = timeoutStage === 'pending_approval';
    const isIdle = timeoutStage === 'idle';
    return {
      kind: 'timeout',
      titleKey: isApproval
        ? 'chat.failure.approvalTimeoutTitle'
        : isIdle
          ? 'chat.failure.idleTimeoutTitle'
          : 'chat.failure.timeoutTitle',
      defaultTitle: isApproval
        ? 'Turn timed out while waiting for approval'
        : isIdle
          ? 'Turn timed out after a period of inactivity'
          : 'Agent run timed out before replying',
      hintKey: isApproval
        ? 'chat.failure.approvalTimeoutHint'
        : isIdle
          ? 'chat.failure.idleTimeoutHint'
          : 'chat.failure.timeoutHint',
      defaultHint: isApproval
        ? 'The approval card expired before a decision arrived. Inspect the last action before retrying; no tool was replayed automatically.'
        : isIdle
          ? 'The agent stopped reporting progress. Inspect the last tool result before retrying; no tool was replayed automatically.'
          : 'Retry the message or Start Fresh to restart the underlying session.',
      rawDetail: detail,
      canRetry: true,
      suggestFreshStart: true,
    };
  }

  return {
    kind: 'generic',
    titleKey: 'chat.failure.genericTitle',
    defaultTitle: 'Turn could not be completed',
    hintKey: 'chat.failure.genericHint',
    defaultHint: 'Retry this message or Start Fresh if the session became stale.',
    rawDetail: detail,
    canRetry: true,
    suggestFreshStart: true,
  };
}

/** A double-click targets one run. A new run in the same thread is independent. */
const lastStopByThread = new Map<string, { runId: string; at: number }>();

export function shouldSuppressRepeatStop(threadId: string, nowMs = Date.now(), runId = threadId): boolean {
  const prev = lastStopByThread.get(threadId);
  if (prev?.runId === runId && nowMs - prev.at < STOP_REPEAT_GUARD_MS) {
    return true;
  }
  lastStopByThread.set(threadId, { runId, at: nowMs });
  return false;
}

export function resetStopGuard(threadId?: string): void {
  if (threadId) {
    lastStopByThread.delete(threadId);
  } else {
    lastStopByThread.clear();
  }
}

export interface ShortcutKeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
}

/** `Ctrl+Shift+K` / `Cmd+Shift+K` triggers Start Fresh. */
export function isStartFreshShortcut(ev: ShortcutKeyLike): boolean {
  return (
    !ev.defaultPrevented &&
    !ev.isComposing &&
    (ev.metaKey || ev.ctrlKey) &&
    ev.shiftKey &&
    !ev.altKey &&
    ev.key.toLowerCase() === 'k'
  );
}
