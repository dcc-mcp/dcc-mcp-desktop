import { describe, expect, it } from 'vitest';
import {
  isHandoffDeliveredOnly,
  isHandoffGrantInvalid,
  isHandoffSuccessful,
  mergeDurableHandoffs,
  normalizeHandoffStatus,
  subagentToDurableHandoff,
  type DurableHandoffRecord,
} from './handoffClient';

function makeRecord(overrides: Partial<DurableHandoffRecord>): DurableHandoffRecord {
  return {
    handoffId: 'hf-1',
    rootId: 'hf-1',
    parentHandoffId: null,
    depth: 0,
    kind: 'cross_host',
    readOnly: true,
    sourceSessionId: 'personal_voxy-lead',
    sourceRunId: null,
    sourceInstanceId: 'inst-maya-1',
    sourceLabel: 'Maya 2025 · PID 101',
    targetAgentId: null,
    targetInstanceId: 'inst-blender-2',
    targetLabel: 'Blender 4.3 · PID 202',
    targetInstance: { dccType: 'blender', instanceId: 'inst-blender-2', pid: 202 },
    status: 'delivered_to_inbox',
    summary: 'Maya 2025 -> Blender 4.3 · inspect UV mirrors',
    detail: 'hero.ma · 24 meshes',
    sha256: 'deadbeef1234',
    resultRef: { kind: 'handoff_snapshot', handoffId: 'hf-1', sha256: 'deadbeef1234', readOnly: true },
    expiresAt: '2026-12-18T12:00:00Z',
    createdAt: '2026-12-18T10:00:00Z',
    updatedAt: '2026-12-18T10:00:00Z',
    idempotencyKey: 'req-1',
    auditTrail: [{ fromStatus: null, toStatus: 'delivered_to_inbox', reason: 'delivered', at: '2026-12-18T10:00:00Z' }],
    ...overrides,
  };
}

describe('handoffClient durable state contract (#105)', () => {
  it('distinguishes delivered_to_inbox from completed execution', () => {
    const delivered = makeRecord({ status: normalizeHandoffStatus('delivered') });
    expect(delivered.status).toBe('delivered_to_inbox');
    expect(isHandoffDeliveredOnly(delivered)).toBe(true);
    expect(isHandoffSuccessful(delivered)).toBe(false);

    const completed = makeRecord({ kind: 'delegated', readOnly: false, status: 'completed' });
    expect(isHandoffDeliveredOnly(completed)).toBe(false);
    expect(isHandoffSuccessful(completed)).toBe(true);
  });

  it('never treats expired or revoked grants as successful handoffs', () => {
    const expired = makeRecord({ status: 'expired' });
    const revoked = makeRecord({ status: 'revoked' });

    expect(isHandoffGrantInvalid(expired)).toBe(true);
    expect(isHandoffSuccessful(expired)).toBe(false);
    expect(isHandoffGrantInvalid(revoked)).toBe(true);
    expect(isHandoffSuccessful(revoked)).toBe(false);
  });

  it('never promotes an expired or revoked grant to completed during merge', () => {
    const revokedRecord = makeRecord({
      status: 'revoked',
      updatedAt: '2026-12-18T10:01:00Z',
    });
    const staleSuccess = makeRecord({
      status: 'completed',
      updatedAt: '2026-12-18T10:05:00Z',
    });

    const merged = mergeDurableHandoffs([revokedRecord], [staleSuccess]);
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBe('revoked');
    expect(merged[0].readOnly).toBe(true);
    expect(isHandoffSuccessful(merged[0])).toBe(false);
  });

  it('maps delegated subagent summaries with target, status, and result reference', () => {
    const record = subagentToDurableHandoff('personal_voxy-lead', {
      proposal_id: 'prop_42',
      session_id: 'ses_child_42',
      agent_id: 'maya-td-bot',
      label: 'Maya Lookdev TD',
      role: 'shader-audit',
      status: 'needs_input',
      run_id: 'run_42',
    });

    expect(record.kind).toBe('delegated');
    expect(record.targetLabel).toBe('Maya Lookdev TD');
    expect(record.status).toBe('waiting_for_input');
    expect(record.resultRef?.kind).toBe('subagent_session');
    expect(record.resultRef?.sessionId).toBe('ses_child_42');
    expect(isHandoffSuccessful(record)).toBe(false);
  });
});
