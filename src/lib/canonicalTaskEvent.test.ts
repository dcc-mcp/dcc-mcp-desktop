import { describe, expect, it } from 'vitest';
import {
  canonicalRunLookupPath,
  canonicalStatus,
  canonicalTaskReceipt,
  retainReceiptAfterHangUp,
} from './canonicalTaskEvent';

describe('canonical task receipts', () => {
  it('normalizes voice, text, and sidebar events to the same identity contract', () => {
    const common = { session_id: 's1', run_id: 'r1', task_id: 't1', status: 'running', instance: { app: 'Maya', id: 'maya-1', gateway_id: 'g1' } };
    expect(canonicalTaskReceipt({ ...common, source: 'voice', event: 'live.run.progress' })).toMatchObject({ sessionId: 's1', runId: 'r1', taskId: 't1', source: 'voice', status: 'running', instance: { app: 'Maya', id: 'maya-1', gatewayId: 'g1' } });
    expect(canonicalTaskReceipt({ ...common, source: 'text', event: 'run.progress' })).toMatchObject({ sessionId: 's1', runId: 'r1', source: 'text', status: 'running' });
    expect(canonicalTaskReceipt({ ...common, source: 'sidebar', event: 'task.progress' })).toMatchObject({ sessionId: 's1', runId: 'r1', source: 'sidebar', status: 'running' });
  });

  it('returns null when sessionId or runId is missing or blank', () => {
    expect(canonicalTaskReceipt({ run_id: 'r1', status: 'running' })).toBeNull();
    expect(canonicalTaskReceipt({ session_id: '   ', run_id: 'r1', status: 'running' })).toBeNull();
    expect(canonicalTaskReceipt({ session_id: 's1', status: 'running' })).toBeNull();
    expect(canonicalTaskReceipt({ session_id: 's1', run_id: ' ', status: 'running' })).toBeNull();
  });

  it('keeps unknown outcomes explicit instead of claiming success', () => {
    expect(canonicalTaskReceipt({ session_id: 's1', run_id: 'r1', source: 'voice', event: 'transport.closed' })).toMatchObject({ status: 'unknown' });
    expect(canonicalStatus({ event: 'live.transcript.done' })).toBe('unknown');
    expect(canonicalStatus({ event: 'live.reply.done' })).toBe('unknown');
    expect(canonicalStatus({ event: 'task.result' })).toBe('unknown');
    expect(canonicalStatus({ status: 'unsuccessful' })).toBe('unknown');
    expect(canonicalStatus({ status: 'incomplete' })).toBe('unknown');
    expect(canonicalStatus({ status: 'not_completed' })).toBe('unknown');
    expect(canonicalStatus({ status: 'unknown', event: 'task.completed' })).toBe('unknown');
  });

  it('prioritizes explicit status and failure over event names or completion tokens', () => {
    expect(canonicalStatus({ event: 'live.reply.done', status: 'failed' })).toBe('failed');
    expect(canonicalStatus({ event: 'task.result', status: 'error' })).toBe('failed');
    expect(canonicalStatus({ event: 'live.transcript.done', status: 'running' })).toBe('running');
    expect(canonicalStatus({ event: 'task.queued', status: 'running' })).toBe('running');
    expect(canonicalStatus({ event: 'run.cancel_failed', status: 'failed' })).toBe('failed');
    expect(canonicalStatus({ event: 'run.cancel_failed' })).toBe('failed');
    expect(canonicalStatus({ status: 'cancel_failed' })).toBe('failed');
    expect(canonicalStatus({ status: 'cancel_requested' })).toBe('cancelled');
    expect(canonicalStatus({ event: 'task.completed' })).toBe('completed');
    expect(canonicalStatus({ event: 'run.not_completed' })).toBe('unknown');
    expect(canonicalStatus({ event: 'run.completed_with_error' })).toBe('failed');
    expect(canonicalStatus({ status: '  ', event: 'task.queued' })).toBe('queued');
  });

  it('normalizes errorClass with fallback and strict allowlist', () => {
    expect(canonicalTaskReceipt({ session_id: 's1', run_id: 'r1', error_class: '', errorClass: 'transport' })).toMatchObject({ errorClass: 'transport' });
    expect(canonicalTaskReceipt({ session_id: 's1', run_id: 'r1', error_class: 'routing' })).toMatchObject({ errorClass: 'routing' });
    expect(canonicalTaskReceipt({ session_id: 's1', run_id: 'r1', error_class: 'timeout' })).toMatchObject({ errorClass: 'unknown' });
    const blank = canonicalTaskReceipt({ session_id: 's1', run_id: 'r1', error_class: '   ' })!;
    expect('errorClass' in blank).toBe(false);
  });

  it('omits empty instance objects', () => {
    const empty = canonicalTaskReceipt({ session_id: 's1', run_id: 'r1', instance: {} })!;
    const blank = canonicalTaskReceipt({ session_id: 's1', run_id: 'r1', instance: { app: ' ', id: '', gateway_id: '  ' } })!;
    expect('instance' in empty).toBe(false);
    expect('instance' in blank).toBe(false);
    const partial = canonicalTaskReceipt({ session_id: 's1', run_id: 'r1', instance: { app: 'Blender' } })!;
    expect(partial.instance).toEqual({ app: 'Blender' });
    expect('id' in partial.instance!).toBe(false);
  });

  it('retains an admitted receipt with a cloned instance when the voice call hangs up', () => {
    const receipt = canonicalTaskReceipt({ session_id: 's1', run_id: 'r1', source: 'voice', status: 'running', instance: { app: 'Maya', id: 'maya-1' } })!;
    const retained = retainReceiptAfterHangUp(receipt);
    expect(retained).toEqual(receipt);
    expect(retained.instance).not.toBe(receipt.instance);
    retained.instance!.app = 'Houdini';
    expect(receipt.instance!.app).toBe('Maya');
  });

  it('builds the canonical run read-back path and rejects unsafe segments', () => {
    expect(canonicalRunLookupPath('run/1')).toBe('/api/v1/runs/run%2F1');
    for (const unsafe of ['', ' ', '.', '..', ' . ', ' .. ']) {
      expect(() => canonicalRunLookupPath(unsafe)).toThrow();
    }
  });
});
