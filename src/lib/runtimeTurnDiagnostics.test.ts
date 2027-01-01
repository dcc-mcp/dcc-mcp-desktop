import { describe, expect, it } from 'vitest';
import en from '../locales/en-US.json';
import { storedTurnFailure } from './turnDiagnostic';
import {
  canonicalRuntimeId,
  classifyRuntimeTurn,
  redactedRuntimeDetail,
  runtimeFailureCard,
  runtimeFailurePayload,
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
    [extraRoot, 'permission_denied'],
    ['permission denied: read /synthetic/private/fixture', 'permission_denied'],
    ['HTTP 403 forbidden', 'permission_denied'],
    ['connection lost while contacting CueMesh', 'transport_disconnected'],
    ['transport_disconnected', 'transport_disconnected'],
  ])('keeps %s classified through storedTurnFailure and direct classification', (error, stage) => {
    const stored = storedTurnFailure(error);
    expect(stored).toBe(stage);
    expect(classifyRuntimeTurn({ errorText: error })).toMatchObject({
      stage, detail: stage, canRetrySameTurn: false,
    });
    expect(classifyRuntimeTurn({ errorText: stored })).toMatchObject({
      stage, detail: stage, canRetrySameTurn: false,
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
        stage: 'permission_denied', reason: 'permission_denied', recovered_by_new_context: false,
      });
    }
  });
});
