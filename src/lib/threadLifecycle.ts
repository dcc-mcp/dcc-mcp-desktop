/**
 * Conversation and thread lifecycle helpers: draft blank chats, orphan empty
 * thread filtering, structured turn-failure classification, repeat-stop guard,
 * and Start Fresh keyboard shortcut matching.
 */

import type { ChatTurn, WorkbenchThread } from '../types/workbench';
import { turnDiagnostic, type TurnFailureKind } from './turnDiagnostic';
import {
  classifyAcpTimeoutStage,
  DEFAULT_ACP_APPROVAL_WAIT_MS,
  DEFAULT_ACP_IDLE_TIMEOUT_MS,
  type AcpTimeoutStage,
} from './acpTurnTiming';

export { storedTurnFailure, type TurnFailureKind } from './turnDiagnostic';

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

export interface ClassifiedTurnFailure {
  kind: TurnFailureKind;
  titleKey: string;
  defaultTitle: string;
  hintKey: string;
  defaultHint: string;
  /** Historical field name. Only allowlisted diagnostics may reach the view. */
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

export function classifyTurnFailure(
  rawError: string,
  stageContext?: TimeoutStageContext,
): ClassifiedTurnFailure {
  const { kind, technicalDetail: detail } = turnDiagnostic(rawError);

  if (kind === 'input_rejected') {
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

  if (kind === 'dcc_cua') {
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

  if (kind === 'reconciliation') {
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

  if (kind === 'predecessor_blocked') {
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

  if (kind === 'rate_limit') {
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

  if (kind === 'auth') {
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

  if (kind === 'dcc_target_changed') {
    return {
      kind,
      titleKey: 'chat.failure.genericTitle',
      defaultTitle: 'Turn could not be completed',
      hintKey: 'chat.dccTargetUnavailable',
      defaultHint: 'The DCC instance changed or could not be uniquely verified. Select the intended instance and send again.',
      rawDetail: '',
      canRetry: false,
      suggestFreshStart: false,
    };
  }

  if (kind === 'policy_changed') {
    return {
      kind,
      titleKey: 'chat.failure.policyChangedTitle',
      defaultTitle: 'Chat settings changed',
      hintKey: 'chat.failure.policyChangedHint',
      defaultHint: 'Check the current engine and permissions below the message box before retrying.',
      rawDetail: '',
      canRetry: true,
      suggestFreshStart: false,
    };
  }

  if (kind === 'workspace_root_denied') {
    return {
      kind,
      titleKey: 'chat.failure.workspaceRootDeniedTitle',
      defaultTitle: 'Extra writable root is not allowed',
      hintKey: 'chat.failure.workspaceRootDeniedHint',
      defaultHint: 'Remove the extra writable root from the native session configuration, then read the policy again and send without granting broader access.',
      rawDetail: '',
      canRetry: false,
      suggestFreshStart: false,
    };
  }

  if (kind === 'model_rejected') {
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

  if (kind === 'timeout') {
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
