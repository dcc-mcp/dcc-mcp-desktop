import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThreadPrefetchManager } from './threadPrefetch';

describe('ThreadPrefetchManager', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits for dwell delay and cancels cleanly if pointer leaves early', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async (id: string) => ({ id }));
    const mgr = new ThreadPrefetchManager(fetcher, { delayMs: 120 });

    mgr.schedule('ses_a');
    vi.advanceTimersByTime(60);
    mgr.cancel('ses_a');
    vi.advanceTimersByTime(200);

    expect(fetcher).not.toHaveBeenCalled();
  });

  it('caches prefetched payload within TTL and expires stale entries', async () => {
    vi.useFakeTimers();
    let clock = 1000;
    const fetcher = vi.fn(async (id: string) => ({ id, count: 3 }));
    const mgr = new ThreadPrefetchManager(fetcher, {
      delayMs: 100,
      ttlMs: 5000,
      now: () => clock,
    });

    mgr.schedule('ses_1');
    vi.advanceTimersByTime(100);
    await Promise.resolve();

    expect(mgr.hasFresh('ses_1')).toBe(true);
    expect(mgr.consume('ses_1')).toEqual({ id: 'ses_1', count: 3 });
    expect(mgr.consume('ses_1')).toBeNull();

    // Re-fetch and expire
    mgr.schedule('ses_2');
    vi.advanceTimersByTime(100);
    await Promise.resolve();
    clock += 6000;
    expect(mgr.consume('ses_2')).toBeNull();
  });

  it('bounds concurrent in-flight prefetches to maxConcurrent', async () => {
    vi.useFakeTimers();
    const pending: Array<() => void> = [];
    const fetcher = vi.fn(
      (_id: string, signal: AbortSignal) =>
        new Promise<string | null>((resolve) => {
          signal.addEventListener('abort', () => resolve(null), { once: true });
          pending.push(() => resolve('ok'));
        }),
    );
    const mgr = new ThreadPrefetchManager(fetcher, { delayMs: 50, maxConcurrent: 2 });

    mgr.schedule('ses_1');
    mgr.schedule('ses_2');
    mgr.schedule('ses_3');
    vi.advanceTimersByTime(50);

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(mgr.inflightCount).toBe(2);

    mgr.cancel('ses_1');
    expect(mgr.inflightCount).toBe(1);
    pending.forEach((fn) => fn());
  });
});
