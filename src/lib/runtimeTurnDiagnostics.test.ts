import { describe, expect, it } from 'vitest';
import en from '../locales/en-US.json';
import { classifyTurnFailure } from './threadLifecycle';
import { storedTurnFailure } from './turnDiagnostic';
import {
  actionableFailedStepTexts,
  canAdoptScopedRootDenial,
  canonicalRuntimeId,
  classifyRuntimeTurn,
  effectiveFailedTurnError,
  redactedRuntimeDetail,
  runtimeFailureCard,
  runtimeFailurePayload,
  selectEffectiveRuntimeError,
} from './runtimeTurnDiagnostics';

const probes = (...rows: Array<[string, string]>) => ({
  probes: rows.map(([id, availability]) => ({ id, availability })),
  pending: false,
});

describe('runtime first-turn and follow-up diagnostics', () => {
  it('canonicalizes only known runtime identifiers, never model names or paths', () => {
    expect(canonicalRuntimeId('AGY')).toBe('antigravity');
    expect(canonicalRuntimeId('codex')).toBe('codex');
    for (const value of ['gpt-5', '/synthetic/private/fixture', 'gemini', null, undefined]) {
      expect(canonicalRuntimeId(value)).toBeNull();
    }
  });

  it.each(['codex', 'antigravity'])('does not treat installed or connected status as chat readiness for %s', runtime => {
    expect(classifyRuntimeTurn({
      runtimeId: runtime,
      inventory: probes([runtime, 'available']),
      turnAdmitted: false,
    })).toMatchObject({ stage: 'configuration_required', verified: false });
    expect(classifyRuntimeTurn({
      runtimeId: runtime,
      inventory: { probes: probes([runtime, 'available']).probes, pending: true },
    })).toMatchObject({ stage: 'discovery_pending', detail: 'discovery_pending', verified: false });
    expect(classifyRuntimeTurn({
      runtimeId: runtime,
      inventory: probes([runtime, 'available']),
      serviceOnline: false,
    })).toMatchObject({ stage: 'transport_disconnected', detail: 'service_offline', verified: false });
    expect(classifyRuntimeTurn({
      runtimeId: runtime,
      inventory: probes([runtime, 'needs_login']),
    })).toMatchObject({ stage: 'auth_required', detail: 'needs_login', verified: false });
    expect(classifyRuntimeTurn({
      runtimeId: runtime,
      inventory: probes([runtime, 'unavailable']),
    })).toMatchObject({ stage: 'runtime_unavailable', detail: 'runtime_unavailable', verified: false });
  });

  it.each([
    ['HTTP 401 Unauthorized: missing bearer token', 'auth_required', 'auth_failed'],
    ['permission denied by policy', 'permission_denied', 'permission_denied'],
    ['connection lost while negotiating transport', 'transport_disconnected', 'transport_disconnected'],
    ['model_not_found: /private/model/path', 'model_rejected', 'model_rejected'],
    ['You hit your usage limit (HTTP 429) rate_limit_exceeded', 'rate_limited', 'rate_limited'],
    ['Codex turn did not complete', 'model_rejected', 'model_rejected'],
    ['provider_failed: unknown runtime error', 'turn_failed', 'provider_failed'],
  ])('classifies %s into a closed stage and detail', (error, stage, detail) => {
    const result = classifyRuntimeTurn({ runtimeId: 'codex', errorText: error });
    expect(result.stage).toBe(stage);
    expect(result.detail).toBe(detail);
    expect(result.verified).toBe(false);
    expect(result.hintKey).toBeTruthy();
    expect(en.chat.failure[result.hintKey!.split('.').at(-1)!]).toBeTruthy();
  });

  it('requires an admitted, completed run with no error to report a verified reply', () => {
    expect(classifyRuntimeTurn({
      runtimeId: 'antigravity', inventory: probes(['agy', 'available']),
      turnAdmitted: true, runStatus: 'completed',
    })).toMatchObject({ stage: 'ready', detail: '', verified: true });
    expect(classifyRuntimeTurn({
      runtimeId: 'antigravity', inventory: probes(['agy', 'available']),
      turnAdmitted: true, runStatus: 'failed',
    })).toMatchObject({ stage: 'turn_failed', verified: false });
    expect(classifyRuntimeTurn({
      runtimeId: 'antigravity', inventory: probes(['agy', 'available']),
      turnAdmitted: false, runStatus: 'completed',
    })).toMatchObject({ stage: 'configuration_required', verified: false });
  });

  it('never leaks command arguments, credentials or personal paths into diagnostics', () => {
    const raw = 'CueMesh HTTP 400 invalid_request_error: failed running pwsh Get-Secret on /synthetic/private/fixture --key=REDACTED_TOKEN';
    expect(redactedRuntimeDetail(raw)).toBe('HTTP 400 (invalid_request_error)');
    const card = runtimeFailureCard(raw);
    expect(JSON.stringify(card)).not.toMatch(/private|Get-Secret|SYNTHETIC_SECRET|synthetic.home/);
    expect(card.hintKey).toMatch(/^chat\.failure\.runtime/);
    const payload = runtimeFailurePayload({ agentId: 'codex', requestId: 'run_1', errorText: raw });
    expect(JSON.stringify(payload)).not.toMatch(/private|Get-Secret|REDACTED_TOKEN/);
    expect(payload).toMatchObject({
      outcome: 'failed', stage: 'turn_failed', recovered_by_new_context: false,
      agent_id: 'codex', request_id: 'run_1',
    });
  });

  it.each([
    ['HTTP 401 Unauthorized', 'auth_required', 'auth_failed'],
    ['permission denied by policy', 'permission_denied', 'permission_denied'],
    ['connection lost during turn', 'transport_disconnected', 'transport_disconnected'],
    ['model_not_found', 'model_rejected', 'model_rejected'],
    ['provider_failed', 'turn_failed', 'provider_failed'],
  ])('keeps exact retry and recovery rules for %s', (error, stage, reason) => {
    const card = runtimeFailureCard(error);
    expect(card).toMatchObject({
      stage, canRetry: stage === 'turn_failed', suggestFreshStart: false,
      titleKey: 'chat.failure.runtimeTitle', rawDetail: reason,
    });
    expect(card.hintKey).toMatch(/^chat\.failure\.runtime/);
  });

  it('falls back to the failed step text when no turn-level error is stored', () => {
    const payload = runtimeFailurePayload({
      agentId: 'antigravity',
      requestId: 'run_2',
      failedStepText: 'permission denied while reading /synthetic/private/fixture --flag=SECRET_9',
    });
    expect(payload).toMatchObject({
      reason: 'permission_denied', stage: 'permission_denied', recovered_by_new_context: false,
    });
    expect(JSON.stringify(payload)).not.toMatch(/private|SECRET_9/);
  });
});

describe('runtime diagnostic regressions on preserved failure contracts', () => {
  const extraRoot = 'invalid request: Codex broadened workspace-write sandbox with an extra writable root outside the session workspace';
  const stepPermission = 'permission denied while reading /synthetic/private/fixture --flag=SECRET_9';

  it.each([
    ['timeout', 'chat.failure.timeoutHint'],
    ['needs_reconciliation', 'chat.failure.reconciliationHint'],
    ['blocked_by_uncertain_predecessor', 'chat.failure.predecessorBlockedHint'],
  ])('preserves the legacy failure card for %s', (error, hintKey) => {
    expect(runtimeFailureCard(error)).toMatchObject({ hintKey });
  });

  it.each([
    'connection lost while contacting CueMesh',
    'network request failed',
    'failed to fetch',
  ])('redacts transport disconnect phrase %s to the closed code', error => {
    expect(redactedRuntimeDetail(error)).toBe('transport_disconnected');
  });

  it('keeps failed-step timeout and reconciliation classifications in card and copy', () => {
    for (const [step, hintKey, suggestFreshStart, reason] of [
      ['HTTP 504 timeout', 'chat.failure.timeoutHint', true, 'timeout'],
      ['HTTP 409 unconfirmed prompt outcome', 'chat.failure.reconciliationHint', true, 'needs_reconciliation'],
    ] as const) {
      const payload = runtimeFailurePayload({ errorText: 'Run failed', failedStepText: step });
      const selected = selectEffectiveRuntimeError({ errorText: 'Run failed', failedStepText: step });
      expect(payload).toMatchObject({ reason, stage: 'turn_failed' });
      expect(runtimeFailureCard(selected)).toMatchObject({ hintKey, suggestFreshStart });
      expect(runtimeFailureCard(payload.reason)).toMatchObject({ hintKey, suggestFreshStart });
    }
  });

  it('separates normal completed replies from failure evidence', () => {
    expect(effectiveFailedTurnError({})).toBe('');
    expect(effectiveFailedTurnError({
      failedStepText: 'HTTP 504 timeout after a recovered tool call', runStatus: 'completed',
    })).toBe('');
    expect(effectiveFailedTurnError({ errorText: 'Run failed', failedStepText: 'HTTP 504 timeout' })).toBe('HTTP 504 timeout');
    expect(runtimeFailurePayload({})).toMatchObject({ reason: 'turn_failed', outcome: 'failed' });
  });

  it.each([
    [extraRoot, 'permission_denied', 'workspace_root_denied'],
    ['permission denied: read /synthetic/private/fixture', 'permission_denied', 'permission_denied'],
    ['HTTP 403 forbidden', 'permission_denied', 'permission_denied'],
    ['connection lost while contacting CueMesh', 'transport_disconnected', 'transport_disconnected'],
    ['transport_disconnected', 'transport_disconnected', 'transport_disconnected'],
  ])('keeps %s classified through storedTurnFailure and direct classification', (error, stage, detail) => {
    const stored = storedTurnFailure(error);
    expect(stored).toBe(detail);
    expect(classifyRuntimeTurn({ errorText: error })).toMatchObject({
      stage, detail, canRetrySameTurn: false,
    });
    expect(classifyRuntimeTurn({ errorText: stored })).toMatchObject({
      stage, detail, canRetrySameTurn: false,
    });
  });

  it('classifies a generic turn error together with a specific failed step consistently', () => {
    const payload = runtimeFailurePayload({
      agentId: 'codex', requestId: 'run_failed_step',
      errorText: 'Failed', failedStepText: stepPermission,
    });
    expect(payload).toMatchObject({ stage: 'permission_denied', reason: 'permission_denied' });
    expect(JSON.stringify(payload)).not.toMatch(/private|SECRET_9/);
  });

  it('never leaks raw command arguments or personal paths into repeated diagnostic copies', () => {
    for (let i = 0; i < 238; i += 1) {
      const payload = JSON.stringify(runtimeFailurePayload({
        agentId: 'codex', requestId: 'run_' + i,
        errorText: extraRoot + ' on /synthetic/private/fixture --token=REDACTED_TOKEN',
      }));
      expect(payload).not.toMatch(/private|REDACTED_TOKEN|Get-Secret|pwsh/);
      expect(JSON.parse(payload)).toMatchObject({
        stage: 'permission_denied', reason: 'workspace_root_denied', recovered_by_new_context: false,
      });
    }
  });

  it.each([
    ['Failed', extraRoot, 'permission_denied', 'workspace_root_denied', 'chat.failure.workspaceRootDeniedHint', false, ''],
    ['generic turn failed', stepPermission, 'permission_denied', 'permission_denied', 'chat.failure.runtimePermissionHint', false, 'permission_denied'],
    ['Failed', 'connection lost while contacting CueMesh', 'transport_disconnected', 'transport_disconnected', 'chat.failure.runtimeTransportHint', false, 'transport_disconnected'],
    ['connection lost while contacting CueMesh', stepPermission, 'transport_disconnected', 'transport_disconnected', 'chat.failure.runtimeTransportHint', false, 'transport_disconnected'],
  ])('unifies turn error %s with failed step %s across card, retry and copy', (errorText, failedStepText, stage, reason, hintKey, canRetry, rawDetail) => {
    const payload = runtimeFailurePayload({ agentId: 'codex', requestId: 'run_mixed', errorText, failedStepText });
    const selected = selectEffectiveRuntimeError({ errorText, failedStepText });
    expect(runtimeFailureCard(selected)).toMatchObject({ hintKey });
    expect(runtimeFailureCard(payload.reason)).toMatchObject({ hintKey, canRetry, rawDetail });
    expect(payload).toMatchObject({ reason, stage });
    expect(JSON.stringify(payload)).not.toMatch(/private|SECRET_9|writable root/);
  });

  it.each([
    ['target_minimized', 'chat.failure.dccCuaHint', true, 'target_minimized'],
    ['needs_reconciliation: connection lost', 'chat.failure.reconciliationHint', true, 'needs_reconciliation'],
    ['dcc_target_changed', 'chat.dccTargetUnavailable', false, 'dcc_target_changed'],
  ])('preserves the legacy recovery contract for %s in both card and copy', (errorText, hintKey, canRetry, reason) => {
    const effective = selectEffectiveRuntimeError({ errorText });
    expect(runtimeFailureCard(effective)).toMatchObject({ hintKey, canRetry });
    expect(runtimeFailurePayload({ errorText }).reason).toBe(reason);
    expect(storedTurnFailure(errorText)).toBe(reason);
  });

  it('preserves reconciliation and input rejection when a stored error also mentions connection lost', () => {
    expect(storedTurnFailure('needs_reconciliation: connection lost')).toBe('needs_reconciliation');
    expect(runtimeFailureCard('needs_reconciliation')).toMatchObject({
      hintKey: 'chat.failure.reconciliationHint', canRetry: true,
    });
    expect(runtimeFailurePayload({ errorText: 'needs_reconciliation' }).reason).toBe('needs_reconciliation');
    expect(storedTurnFailure('HTTP 422 (model): connection lost')).toBe('HTTP 422');
    expect(classifyTurnFailure('CueMesh HTTP 422 (options.model)')).toMatchObject({ kind: 'input_rejected' });
    expect(runtimeFailurePayload({ errorText: 'HTTP 422' })).toMatchObject({
      reason: 'HTTP 422', stage: 'turn_failed',
    });
  });

  it.each([
    ['Failed', extraRoot],
    ['generic turn failed', stepPermission],
    ['Failed', 'connection lost while contacting CueMesh'],
  ])('copies the specific failed step even when the turn error is %s and step is %s', (errorText, failedStepText) => {
    const expected = runtimeFailurePayload({ failedStepText });
    expect(runtimeFailurePayload({ errorText, failedStepText })).toMatchObject({
      reason: expected.reason, stage: expected.stage,
    });
  });

  it('uses the same closed reason for the card and copy when a transport turn error precedes a failed step', () => {
    const payload = runtimeFailurePayload({
      errorText: 'connection lost while contacting CueMesh', failedStepText: stepPermission,
    });
    expect(runtimeFailureCard(payload.reason)).toMatchObject({
      hintKey: 'chat.failure.runtimeTransportHint', canRetry: false, rawDetail: 'transport_disconnected',
    });
  });

  it.each([stepPermission, 'connection lost while contacting CueMesh'])(
    'keeps the reconciliation hint when the stored error needs review alongside %s', (failedStepText) => {
      const stored = storedTurnFailure('needs_reconciliation');
      expect(stored).toBe('needs_reconciliation');
      expect(runtimeFailureCard(stored)).toMatchObject({
        hintKey: 'chat.failure.reconciliationHint', rawDetail: 'needs_reconciliation',
      });
      const payload = runtimeFailurePayload({ errorText: stored, failedStepText });
      expect(payload.reason).toBe('needs_reconciliation');
      expect(runtimeFailureCard(payload.reason)).toMatchObject({
        hintKey: 'chat.failure.reconciliationHint', canRetry: true,
      });
    },
  );

  it('recognizes stable permission and transport failures in step-only evidence', () => {
    for (const [step, hintKey, reason] of [
      ['permission denied: read /synthetic/private/fixture', 'chat.failure.runtimePermissionHint', 'permission_denied'],
      ['connection lost while contacting CueMesh', 'chat.failure.runtimeTransportHint', 'transport_disconnected'],
    ] as const) {
      const error = effectiveFailedTurnError({ failedStepText: step, runStatus: 'failed' });
      expect(error).toBe(step);
      expect(runtimeFailureCard(selectEffectiveRuntimeError({ failedStepText: error }))).toMatchObject({
        hintKey, canRetry: false,
      });
      expect(runtimeFailurePayload({ failedStepText: error })).toMatchObject({ reason, stage: reason });
    }
    expect(effectiveFailedTurnError({ failedStepText: 'unrecognized private step', runStatus: 'failed' })).toBe('');
  });

  it('skips internal markers and selects actionable failed-step evidence across all steps', () => {
    const steps = [
      { id: 'step_cuemesh_run_1', status: 'failed' as const, text: 'CueMesh Run · codex (run_1)' },
      { id: 'tool-1', status: 'failed' as const, text: 'HTTP 504 timeout' },
      { id: 'tool-2', status: 'failed' as const, text: 'HTTP 409 unconfirmed prompt outcome' },
      { id: 'tool-3', status: 'failed' as const, text: 'cancelled' },
    ];
    expect(actionableFailedStepTexts({ steps })).toEqual([
      'HTTP 504 timeout', 'HTTP 409 unconfirmed prompt outcome',
    ]);
    const payload = runtimeFailurePayload({ errorText: 'Failed', failedStepTexts: actionableFailedStepTexts({ steps }) });
    expect(payload).toMatchObject({ reason: 'needs_reconciliation', stage: 'turn_failed' });
    expect(runtimeFailureCard(selectEffectiveRuntimeError({
      errorText: 'Failed', failedStepTexts: actionableFailedStepTexts({ steps }),
    }))).toMatchObject({ hintKey: 'chat.failure.reconciliationHint' });
    expect(actionableFailedStepTexts({
      steps: [{ id: 'step_cuemesh_run_1', status: 'failed' as const, text: 'CueMesh Run · codex (run_1)' }],
    })).toEqual([]);
  });

  it.each([undefined, 'timeout'])('prioritizes uncertain admission over timeout (%s)', errorText => {
    const input = { errorText, runStatus: 'failed',
      failedStepTexts: ['HTTP 504 timeout', 'HTTP 409 unconfirmed prompt outcome'] };
    expect(effectiveFailedTurnError(input)).toBe('HTTP 409 unconfirmed prompt outcome');
    expect(runtimeFailurePayload(input).reason).toBe('needs_reconciliation');
  });

  it('accepts step-only failure evidence only for terminal failed runs without assistant content', () => {
    const step = 'HTTP 504 timeout';
    expect(effectiveFailedTurnError({ failedStepText: step, runStatus: 'failed' })).toBe(step);
    for (const input of [
      { runStatus: 'completed' },
      { runStatus: undefined },
      { runStatus: 'failed', streaming: true },
      { runStatus: 'failed', hasAssistantContent: true },
    ]) {
      expect(effectiveFailedTurnError({ failedStepText: step, ...input })).toBe('');
    }
    expect(effectiveFailedTurnError({ errorText: 'Failed', runStatus: 'completed' })).toBe('');
    expect(effectiveFailedTurnError({ errorText: 'Failed', failedStepText: step })).toBe(step);
  });

  it('allows scoped root-denial adoption only for generic non-uncertain failures', () => {
    for (const generic of [undefined, '', 'Failed', 'Run failed', 'provider_failed', 'turn_failed']) {
      expect(canAdoptScopedRootDenial({ errorText: generic })).toBe(true);
    }
    for (const specific of [
      'Run status unavailable',
      'needs_reconciliation',
      'needs_reconciliation cancelled',
      'blocked_by_uncertain_predecessor',
      'HTTP 504 timeout',
      'auth_failed',
      'permission_denied',
      'transport_disconnected',
      'HTTP 500',
    ]) {
      expect(canAdoptScopedRootDenial({ errorText: specific })).toBe(false);
    }
    expect(canAdoptScopedRootDenial({
      errorText: 'Failed',
      failedStepTexts: ['HTTP 409 unconfirmed prompt outcome'],
    })).toBe(false);
    expect(canAdoptScopedRootDenial({
      errorText: 'Failed',
      failedStepTexts: ['HTTP 504 timeout'],
    })).toBe(false);
    expect(canAdoptScopedRootDenial({
      errorText: 'Failed',
      hasUnresolvedReview: true,
    })).toBe(false);
  });
});
