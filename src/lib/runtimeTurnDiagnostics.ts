/**
 * First-turn and follow-up readiness classification for local coding runtimes.
 *
 * Installed/connected status and queue admission are not chat readiness: this
 * module projects bounded discovery and turn evidence into an actionable stage,
 * without copying provider messages, command arguments, credentials or paths.
 */

import { classifyTurnFailure, storedTurnFailure, type ClassifiedTurnFailure, type TimeoutStageContext } from './threadLifecycle';
import { PUBLIC_FAILURE_CODES, STABLE_RUNTIME_FAILURE_CODES, isStablePermissionDenial, isStableTransportDisconnect, turnDiagnostic, type TurnFailureKind } from './turnDiagnostic';
import type { ChatTurn } from '../types/workbench';

export type RuntimeId = 'codex' | 'antigravity';

export type RuntimeReadinessStage =
  | 'discovery_pending'
  | 'runtime_missing'
  | 'runtime_unavailable'
  | 'auth_required'
  | 'configuration_required'
  | 'permission_denied'
  | 'transport_disconnected'
  | 'model_rejected'
  | 'rate_limited'
  | 'turn_failed'
  | 'ready';

export interface RuntimeDiscoveryInventory {
  probes?: ReadonlyArray<{ id: string; availability: string }>;
  pending?: boolean;
}

export interface RuntimeTurnEvidence {
  /** Canonical runtime id (`codex`, `antigravity`); never a model name or folder. */
  runtimeId?: string | null;
  /** Discovery state from `listRuntimes`, if a live read was completed. */
  inventory?: RuntimeDiscoveryInventory | null;
  /** True when the CueMesh service was reachable for the discovery read. */
  serviceOnline?: boolean;
  /** True when a run was actually admitted (HTTP 201/202), not merely queued or refused. */
  turnAdmitted?: boolean;
  /** Authoritative terminal status of the admitted run, when available. */
  runStatus?: 'completed' | 'failed' | 'cancelled' | string | null;
  /** Raw provider/runner error, or a failed step's text, classified with closed codes. */
  errorText?: string | null;
}

export interface RuntimeTurnDiagnostic {
  stage: RuntimeReadinessStage;
  /** Closed, privacy-safe code shown in technical details; never raw provider text. */
  detail: string;
  /** One of the bounded `chat.failure.runtime*` hint keys, or null for a verified turn. */
  hintKey: string | null;
  recovery: 'refresh_connection' | 'select_runtime_model' | 'retry_same_turn' | 'none';
  canRetrySameTurn: boolean;
  verified: boolean;
}

/** Legacy failure kinds whose existing recovery contract must stay intact. */
const RUNTIME_AGNOSTIC_FAILURE_KINDS = new Set<TurnFailureKind>([
  'input_rejected', 'dcc_target_changed', 'policy_changed', 'workspace_root_denied',
  'cancelled', 'timeout', 'reconciliation', 'predecessor_blocked', 'dcc_cua',
]);

const runtimeAliases: Record<string, RuntimeId> = {
  codex: 'codex', agy: 'antigravity', antigravity: 'antigravity',
};

const publicCodes = PUBLIC_FAILURE_CODES;
const permissionPattern = isStablePermissionDenial;
const disconnectPattern = isStableTransportDisconnect;

export function canonicalRuntimeId(value?: string | null): RuntimeId | null {
  if (typeof value !== 'string') return null;
  return runtimeAliases[value.trim().toLowerCase()] ?? null;
}

/** Keep only closed status codes from raw run errors; never echo free-form text. */
export function redactedRuntimeDetail(raw: unknown): string {
  const message = typeof raw === 'string' ? raw : '';
  const { kind, technicalDetail } = turnDiagnostic(message);
  const low = message.toLowerCase();
  if (kind === 'workspace_root_denied') return 'workspace_root_denied';
  if (kind === 'auth') return 'auth_failed';
  if (kind === 'rate_limit') return 'rate_limited';
  if (kind === 'reconciliation') return 'needs_reconciliation';
  if (kind === 'predecessor_blocked') return 'blocked_by_uncertain_predecessor';
  if (kind === 'model_rejected') return 'model_rejected';
  if (kind === 'timeout') return 'timeout';
  if (kind === 'dcc_cua') return 'queue_unavailable';
  if (permissionPattern(low)) return 'permission_denied';
  if (disconnectPattern(message)) return 'transport_disconnected';
  if (/\blogin[_ -]?required\b|unauthenticated|not logged in/.test(low)) return 'login_required';
  if (/\bprovider[_ -]?failed\b|turn[_ -]?failed/.test(low)) return 'provider_failed';
  if (technicalDetail) return technicalDetail;
  for (const code of publicCodes) {
    if (new RegExp(`\\b${code}\\b`).test(low)) return code;
  }
  return '';
}

function fromFailureKind(kind: TurnFailureKind): RuntimeTurnDiagnostic {
  switch (kind) {
    case 'auth':
      return {
        stage: 'auth_required', detail: 'auth_failed',
        hintKey: 'chat.failure.runtimeAuthHint', recovery: 'refresh_connection',
        canRetrySameTurn: false, verified: false,
      };
    case 'rate_limit':
      return {
        stage: 'rate_limited', detail: 'rate_limited',
        hintKey: 'chat.failure.runtimeModelHint', recovery: 'select_runtime_model',
        canRetrySameTurn: false, verified: false,
      };
    case 'model_rejected':
      return {
        stage: 'model_rejected', detail: 'model_rejected',
        hintKey: 'chat.failure.runtimeModelHint', recovery: 'select_runtime_model',
        canRetrySameTurn: false, verified: false,
      };
    case 'dcc_cua':
      return {
        stage: 'transport_disconnected', detail: 'queue_unavailable',
        hintKey: 'chat.failure.runtimeTransportHint', recovery: 'refresh_connection',
        canRetrySameTurn: false, verified: false,
      };
    default:
      return {
        stage: 'turn_failed', detail: '',
        hintKey: 'chat.failure.runtimeTurnHint', recovery: 'retry_same_turn',
        canRetrySameTurn: true, verified: false,
      };
  }
}

/**
 * Classify one runtime turn. Discovery precedes admission, admission precedes
 * model execution, and a terminal failure never counts as a verified reply.
 */
export function classifyRuntimeTurn(evidence: RuntimeTurnEvidence): RuntimeTurnDiagnostic {
  const runtime = canonicalRuntimeId(evidence.runtimeId);
  const probes = evidence.inventory?.probes ?? [];
  const matching = runtime ? probes.filter(probe => canonicalRuntimeId(probe.id) === runtime) : [];

  if (evidence.errorText) {
    const low = evidence.errorText.toLowerCase();
    const kind = turnDiagnostic(evidence.errorText).kind;
    if (kind === 'workspace_root_denied') {
      return {
        stage: 'permission_denied', detail: 'workspace_root_denied',
        hintKey: 'chat.failure.workspaceRootDeniedHint', recovery: 'none',
        canRetrySameTurn: false, verified: false,
      };
    }
    const failure = fromFailureKind(kind);
    if (RUNTIME_AGNOSTIC_FAILURE_KINDS.has(kind)) return failure;
    const detail = redactedRuntimeDetail(evidence.errorText);
    const stableCode = STABLE_RUNTIME_FAILURE_CODES.find(code => new RegExp('\\b' + code + '\\b').test(low));
    if (stableCode === 'permission_denied' || permissionPattern(evidence.errorText)) {
      return {
        stage: 'permission_denied', detail: 'permission_denied',
        hintKey: 'chat.failure.runtimePermissionHint', recovery: 'refresh_connection',
        canRetrySameTurn: false, verified: false,
      };
    }
    if (stableCode === 'transport_disconnected' || disconnectPattern(evidence.errorText)) {
      return {
        stage: 'transport_disconnected', detail: 'transport_disconnected',
        hintKey: 'chat.failure.runtimeTransportHint', recovery: 'refresh_connection',
        canRetrySameTurn: false, verified: false,
      };
    }
    return { ...failure, detail: detail || failure.detail, hintKey: failure.hintKey ?? null, canRetrySameTurn: failure.canRetrySameTurn };
  }

  if (evidence.runStatus === 'failed') {
    return {
      stage: 'turn_failed', detail: '',
      hintKey: 'chat.failure.runtimeTurnHint', recovery: 'retry_same_turn',
      canRetrySameTurn: true, verified: false,
    };
  }

  if (evidence.serviceOnline === false) {
    return {
      stage: 'transport_disconnected', detail: 'service_offline',
      hintKey: 'chat.failure.runtimeTransportHint', recovery: 'refresh_connection',
      canRetrySameTurn: false, verified: false,
    };
  }

  if (evidence.inventory && evidence.inventory.pending) {
    return {
      stage: 'discovery_pending', detail: 'discovery_pending',
      hintKey: 'chat.failure.runtimeDiscoveryHint', recovery: 'refresh_connection',
      canRetrySameTurn: false, verified: false,
    };
  }

  if (runtime && evidence.inventory) {
    if (matching.length > 1 && matching.some(probe => probe.availability !== matching[0].availability)) {
      return {
        stage: 'configuration_required', detail: 'ambiguous_discovery',
        hintKey: 'chat.failure.runtimeConfigHint', recovery: 'select_runtime_model',
        canRetrySameTurn: false, verified: false,
      };
    }
    const probe = matching[0];
    if (probe) {
      switch (probe.availability) {
        case 'available': break;
        case 'checking':
          return {
            stage: 'discovery_pending', detail: 'discovery_pending',
            hintKey: 'chat.failure.runtimeDiscoveryHint', recovery: 'refresh_connection',
            canRetrySameTurn: false, verified: false,
          };
        case 'needs_login':
          return {
            stage: 'auth_required', detail: 'needs_login',
            hintKey: 'chat.failure.runtimeAuthHint', recovery: 'refresh_connection',
            canRetrySameTurn: false, verified: false,
          };
        case 'unavailable':
          return {
            stage: 'runtime_unavailable', detail: 'runtime_unavailable',
            hintKey: 'chat.failure.runtimeConfigHint', recovery: 'select_runtime_model',
            canRetrySameTurn: false, verified: false,
          };
        case 'missing':
          return {
            stage: 'runtime_missing', detail: 'runtime_missing',
            hintKey: 'chat.failure.runtimeConfigHint', recovery: 'select_runtime_model',
            canRetrySameTurn: false, verified: false,
          };
        default:
          return {
            stage: 'configuration_required', detail: probe.availability,
            hintKey: 'chat.failure.runtimeConfigHint', recovery: 'select_runtime_model',
            canRetrySameTurn: false, verified: false,
          };
      }
    }
  }

  if (evidence.runStatus === 'completed' && evidence.turnAdmitted) {
    return {
      stage: 'ready', detail: '', hintKey: null, recovery: 'none',
      canRetrySameTurn: false, verified: true,
    };
  }

  return {
    stage: 'configuration_required', detail: '',
    hintKey: 'chat.failure.runtimeConfigHint', recovery: 'select_runtime_model',
    canRetrySameTurn: false, verified: false,
  };
}

/** Project one classified turn into the error-card shape without claiming a new context is required. */
export function runtimeFailureCard(
  rawError: string,
  stageContext?: TimeoutStageContext,
): ClassifiedTurnFailure & { stage?: RuntimeReadinessStage } {
  const classified = classifyTurnFailure(rawError, stageContext);
  if (RUNTIME_AGNOSTIC_FAILURE_KINDS.has(classified.kind)) return classified;
  const diagnostic = classifyRuntimeTurn({ errorText: rawError });
  return {
    ...classified,
    stage: diagnostic.stage,
    titleKey: 'chat.failure.runtimeTitle',
    hintKey: diagnostic.hintKey ?? classified.hintKey,
    rawDetail: diagnostic.detail || classified.rawDetail,
    canRetry: diagnostic.canRetrySameTurn,
    suggestFreshStart: false,
  };
}

/**
 * Single error selector for the failure card, technical details and copy payload.
 * A generic stored turn error yields to a specific failed step; legacy recovery
 * stages and non-generic turn errors keep their own classification.
 */
export function selectEffectiveRuntimeError(input: {
  errorText?: string | null;
  failedStepText?: string | null;
  failedStepTexts?: ReadonlyArray<string>;
}): string {
  const { kind } = turnDiagnostic(input.errorText ?? '');
  const turnDetail = input.errorText ? redactedRuntimeDetail(input.errorText) : '';
  const isGenericTurnError = Boolean(input.errorText) && (
    kind === 'generic' && (!turnDetail || turnDetail === 'provider_failed' || turnDetail === 'turn_failed')
  );
  const steps = input.failedStepTexts ?? (input.failedStepText ? [input.failedStepText] : []);
  // Unconfirmed admission takes precedence over other failure evidence.
  if (kind === 'reconciliation' && input.errorText) return input.errorText;
  const uncertain = steps.find(step => turnDiagnostic(step).kind === 'reconciliation');
  if (uncertain) return uncertain;
  if (!isGenericTurnError && input.errorText) return input.errorText;
  return steps.find(step => Boolean(step.trim())) || input.errorText || '';
}

/**
 * Return true only when a failed turn carries generic, non-uncertain failure
 * evidence that can be refined to `workspace_root_denied` from a same-scope
 * rejected policy readback. Previously uncertain outcomes, reconciliation
 * steps, and specific classified failures retain higher priority.
 */
export function canAdoptScopedRootDenial(input: {
  errorText?: string | null;
  failedStepTexts?: ReadonlyArray<string>;
  hasUnresolvedReview?: boolean;
}): boolean {
  if (input.hasUnresolvedReview) return false;
  const steps = input.failedStepTexts ?? [];
  const effective = selectEffectiveRuntimeError({
    errorText: input.errorText,
    failedStepTexts: steps,
  }).trim();
  if (!effective) return true;
  if (/^run status unavailable$/i.test(effective)) return false;
  const { kind } = turnDiagnostic(effective);
  if (kind !== 'generic') return false;
  const detail = redactedRuntimeDetail(effective);
  return !detail || detail === 'provider_failed' || detail === 'turn_failed';
}

/**
 * Internal progress markers are settled as failed when a run terminates, but
 * they never carry actionable failure evidence. Select recognized failed steps
 * in order so a later timeout/reconciliation step is not masked by `CueMesh Run`.
 */
export function actionableFailedStepTexts(turn: Pick<ChatTurn, 'steps'>): string[] {
  return turn.steps
    .filter(step => step.status === 'failed' && !step.cancelled)
    .map(step => step.text || '')
    .filter(text => Boolean(text.trim()))
    .filter(text => {
      if (isInternalProgressMarker(text)) return false;
      const { kind } = turnDiagnostic(text);
      return (kind !== 'generic' && kind !== 'dcc_cua') || Boolean(redactedRuntimeDetail(text));
    });
}

function isInternalProgressMarker(text: string): boolean {
  return /^(?:5-Layer Personal Context|CueMesh Run\b)/i.test(text.trim());
}

/**
 * Confirmed terminal-failure evidence shared by the failure card, Review and
 * Retry paths. Step-only failures count only when the run is terminally failed
 * and carries a stable runtime classification.
 */
export function confirmedTurnFailure(input: {
  errorText?: string | null;
  failedStepTexts?: ReadonlyArray<string>;
  failedStepText?: string | null;
  runStatus?: string | null;
  streaming?: boolean;
  hasAssistantContent?: boolean;
}): string {
  if (input.streaming || input.runStatus === 'completed') return '';
  // Explicit turn errors (including stored legacy errors without runStatus)
  // always evidence a terminal failure; assistant content only disambiguates
  // recovered tool steps inside an otherwise successful turn.
  if (input.errorText) return selectEffectiveRuntimeError(input);
  if (input.runStatus !== 'failed' || input.hasAssistantContent) return '';
  const steps = input.failedStepTexts ?? (input.failedStepText ? [input.failedStepText] : []);
  const actionable = steps.filter(stepText => {
    const { kind } = turnDiagnostic(stepText);
    return (kind !== 'generic' && kind !== 'dcc_cua') || Boolean(redactedRuntimeDetail(stepText));
  });
  return selectEffectiveRuntimeError({ failedStepTexts: actionable });
}

/** Return the raw error text that actually evidences a failed turn, or '' for a normal reply. */
export function effectiveFailedTurnError(input: {
  errorText?: string | null;
  failedStepText?: string | null;
  failedStepTexts?: ReadonlyArray<string>;
  runStatus?: string | null;
  streaming?: boolean;
  hasAssistantContent?: boolean;
}): string {
  return confirmedTurnFailure(input);
}

/** Build the closed, copyable diagnostic payload for a failed turn. */
export function runtimeFailurePayload(input: {
  agentId?: string | null;
  requestId?: string | null;
  errorText?: string | null;
  failedStepText?: string | null;
  failedStepTexts?: ReadonlyArray<string>;
}): {
  outcome: 'failed';
  reason: string;
  stage: RuntimeReadinessStage;
  agent_id: string;
  request_id: string;
  recovered_by_new_context: false;
} {
  const effectiveError = selectEffectiveRuntimeError(input);
  const effectiveKind = effectiveError ? turnDiagnostic(effectiveError).kind : undefined;
  if (effectiveKind === 'workspace_root_denied') {
    return {
      outcome: 'failed',
      reason: 'workspace_root_denied',
      stage: 'permission_denied',
      agent_id: input.agentId || '',
      request_id: input.requestId || '',
      recovered_by_new_context: false,
    };
  }
  if (effectiveKind && RUNTIME_AGNOSTIC_FAILURE_KINDS.has(effectiveKind)) {
    const classified = classifyTurnFailure(effectiveError);
    return {
      outcome: 'failed',
      reason: effectiveKind === 'reconciliation' || effectiveKind === 'timeout'
        ? storedTurnFailure(effectiveError)
        : classified.rawDetail || effectiveKind,
      stage: 'turn_failed',
      agent_id: input.agentId || '',
      request_id: input.requestId || '',
      recovered_by_new_context: false,
    };
  }
  const diagnostic = classifyRuntimeTurn({ errorText: effectiveError });
  const effectiveDetail = diagnostic.detail || redactedRuntimeDetail(effectiveError) || 'turn_failed';
  return {
    outcome: 'failed',
    reason: effectiveDetail,
    stage: diagnostic.stage,
    agent_id: input.agentId || '',
    request_id: input.requestId || '',
    recovered_by_new_context: false,
  };
}
