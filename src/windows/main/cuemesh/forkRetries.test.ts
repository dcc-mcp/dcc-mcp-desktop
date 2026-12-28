import { describe, expect, it, vi } from 'vitest';
import { ForkRetries } from './forkRetries';

describe('fork idempotency', () => {
  it('keeps uncertain forks separate and retires only the confirmed operation', () => {
    const retries = new ForkRetries();
    const original = retries.key('gateway', 'source', 'reviewer');
    const otherScope = retries.key('other', 'source', 'reviewer');
    const otherSource = retries.key('gateway', 'second', 'reviewer');
    const otherAgent = retries.key('gateway', 'source', 'artist');
    expect(new Set([original, otherScope, otherSource, otherAgent]).size).toBe(4);
    expect(retries.key('gateway', 'source', 'reviewer')).toBe(original);

    retries.complete('gateway', 'source', 'reviewer');
    retries.complete('gateway', 'source', 'reviewer');
    expect(retries.key('gateway', 'source', 'reviewer')).not.toBe(original);
    expect(retries.key('other', 'source', 'reviewer')).toBe(otherScope);
    expect(retries.key('gateway', 'second', 'reviewer')).toBe(otherSource);
    expect(retries.key('gateway', 'source', 'artist')).toBe(otherAgent);
  });

  it('does not alias scopes and session IDs containing the same separators', () => {
    const retries = new ForkRetries();
    const first = retries.key('gateway:qa', 'source', 'target');
    const second = retries.key('gateway', 'qa:source', 'target');
    expect(first).not.toBe(second);
    retries.complete('gateway:qa', 'source', 'target');
    expect(retries.key('gateway', 'qa:source', 'target')).toBe(second);
  });

  it('preserves an outstanding key if allocation for a new fork fails', () => {
    const retries = new ForkRetries();
    const pending = retries.key('gateway', 'source', 'reviewer');
    const generate = vi.spyOn(crypto, 'randomUUID').mockImplementationOnce(() => {
      throw new Error('UUID unavailable');
    });
    try {
      expect(retries.key('gateway', 'source', 'reviewer')).toBe(pending);
      expect(() => retries.key('gateway', 'source', 'artist')).toThrow('UUID unavailable');
    } finally {
      generate.mockRestore();
    }
    const recovered = retries.key('gateway', 'source', 'artist');
    expect(recovered).not.toBe(pending);
    expect(retries.key('gateway', 'source', 'artist')).toBe(recovered);
  });
});
