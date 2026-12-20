import { describe, expect, it } from 'vitest';
import {
  canonicalRunLookupPath,
  canonicalTaskReceipt,
  retainReceiptAfterHangUp,
} from './canonicalTaskEvent';

describe('canonical task receipts', () => {
  it('normalizes voice, text, and sidebar events to the same identity contract', () => {
    const common = { session_id: 's1', run_id: 'r1', task_id: 't1', status: 'running', instance: { app: 'Maya', id: 'maya-1', gateway_id: 'g1' } };
    expect(canonicalTaskReceipt({ ...common, source: 'voice', event: 'live.run.progress' })).toMatchObject({ sessionId: 's1', runId: 'r1', taskId: 't1', source: 'voice', status: 'running', instance: { gatewayId: 'g1' } });
    expect(canonicalTaskReceipt({ ...common, source: 'text', event: 'run.progress' })).toMatchObject({ sessionId: 's1', runId: 'r1', source: 'text', status: 'running' });
    expect(canonicalTaskReceipt({ ...common, source: 'sidebar', event: 'task.progress' })).toMatchObject({ sessionId: 's1', runId: 'r1', source: 'sidebar', status: 'running' });
  });

  it('keeps unknown outcomes explicit instead of claiming success', () => {
    expect(canonicalTaskReceipt({ session_id: 's1', run_id: 'r1', source: 'voice', event: 'transport.closed' })).toMatchObject({ status: 'unknown' });
  });

  it('retains an admitted receipt when the voice call hangs up', () => {
    const receipt = canonicalTaskReceipt({ session_id: 's1', run_id: 'r1', source: 'voice', status: 'running' })!;
    expect(retainReceiptAfterHangUp(receipt)).toEqual(receipt);
  });

  it('builds the canonical run read-back path', () => {
    expect(canonicalRunLookupPath('run/1')).toBe('/api/v1/runs/run%2F1');
  });
});
