import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClientActionCompletionTracker } from './clientActionCompletionTracker';
import type { ClientActionCompletionEvent } from '../api/surfaceBridgeClient';

const event = (actionId: string, status: string): ClientActionCompletionEvent => ({
  seq: 1,
  eventType: 'client.action.completed',
  actionId,
  action: 'save_automation',
  status,
  clientId: 'client-1',
  operationId: null,
  result: null,
  error: null,
  createdAt: '2027-01-01T00:00:00Z',
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ClientActionCompletionTracker', () => {
  it('resolves exactly once and ignores duplicate terminal events', async () => {
    const tracker = new ClientActionCompletionTracker(1000);
    const pending = tracker.wait('act-1', (id, reason) => ({ ...event(id, 'unknown'), error: reason }));
    expect(tracker.resolve(event('act-1', 'succeeded'))).toBe(true);
    expect(tracker.resolve(event('act-1', 'failed'))).toBe(false);
    await expect(pending.promise).resolves.toMatchObject({ actionId: 'act-1', status: 'succeeded' });
    expect(tracker.size).toBe(0);
  });

  it('emits unknown after the bounded timeout without retrying the mutation', async () => {
    vi.useFakeTimers();
    const tracker = new ClientActionCompletionTracker(250);
    const pending = tracker.wait('act-timeout', (id, reason) => ({ ...event(id, 'unknown'), error: reason }));
    await vi.advanceTimersByTimeAsync(249);
    expect(tracker.size).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending.promise).resolves.toMatchObject({ status: 'unknown', error: 'completion_timeout' });
    expect(tracker.size).toBe(0);
  });

  it('marks unresolved actions unknown when the stream instance is replaced', async () => {
    const tracker = new ClientActionCompletionTracker(1000);
    const first = tracker.wait('act-1', (id, reason) => ({ ...event(id, 'unknown'), error: reason }));
    const second = tracker.wait('act-2', (id, reason) => ({ ...event(id, 'unknown'), error: reason }));
    tracker.resolveUnknown((id, reason) => ({ ...event(id, 'unknown'), error: reason }), 'cue_mesh_reset');
    await expect(first.promise).resolves.toMatchObject({ actionId: 'act-1', error: 'cue_mesh_reset' });
    await expect(second.promise).resolves.toMatchObject({ actionId: 'act-2', error: 'cue_mesh_reset' });
  });
});
