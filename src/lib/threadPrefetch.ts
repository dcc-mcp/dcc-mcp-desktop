/**
 * Hover-intent conversation prefetch manager.
 *
 * Schedules thread history prefetches after a brief hover/focus dwell (120ms),
 * caps concurrent in-flight prefetches to `MAX_CONCURRENT_PREFETCHES`, caches
 * prefetched payloads for `PREFETCH_TTL_MS`, and aborts abandoned hovers when
 * the pointer moves away before the user clicks.
 */

export const HOVER_INTENT_DELAY_MS = 120;
export const MAX_CONCURRENT_PREFETCHES = 2;
export const PREFETCH_TTL_MS = 30_000;
export const MAX_PREFETCH_CACHE_ENTRIES = 16;

interface CachedEntry<T> {
  value: T;
  fetchedAt: number;
}

export class ThreadPrefetchManager<T> {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inflight = new Map<string, AbortController>();
  private readonly cache = new Map<string, CachedEntry<T>>();
  private readonly now: () => number;
  private readonly delayMs: number;
  private readonly maxConcurrent: number;
  private readonly ttlMs: number;

  constructor(
    private readonly fetcher: (sessionId: string, signal: AbortSignal) => Promise<T | null>,
    options: {
      delayMs?: number;
      maxConcurrent?: number;
      ttlMs?: number;
      now?: () => number;
    } = {},
  ) {
    this.delayMs = options.delayMs ?? HOVER_INTENT_DELAY_MS;
    this.maxConcurrent = options.maxConcurrent ?? MAX_CONCURRENT_PREFETCHES;
    this.ttlMs = options.ttlMs ?? PREFETCH_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  /** Return a still-fresh prefetched payload if available (non-destructive peek or consume). */
  consume(sessionId: string): T | null {
    const entry = this.cache.get(sessionId);
    if (!entry) return null;
    this.cache.delete(sessionId);
    if (this.now() - entry.fetchedAt > this.ttlMs) {
      return null;
    }
    return entry.value;
  }

  hasFresh(sessionId: string): boolean {
    const entry = this.cache.get(sessionId);
    if (!entry) return false;
    if (this.now() - entry.fetchedAt > this.ttlMs) {
      this.cache.delete(sessionId);
      return false;
    }
    return true;
  }

  /** Schedule a prefetch after hover/focus dwell. No-op if fresh or already in-flight. */
  schedule(sessionId: string): void {
    if (!sessionId || this.hasFresh(sessionId) || this.inflight.has(sessionId) || this.timers.has(sessionId)) {
      return;
    }
    const timer = setTimeout(() => {
      this.timers.delete(sessionId);
      this.startNow(sessionId);
    }, this.delayMs);
    this.timers.set(sessionId, timer);
  }

  /** Cancel a pending dwell timer or abort an in-flight hover prefetch when pointer leaves. */
  cancel(sessionId: string): void {
    const timer = this.timers.get(sessionId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.timers.delete(sessionId);
    }
    const controller = this.inflight.get(sessionId);
    if (controller) {
      controller.abort();
      this.inflight.delete(sessionId);
    }
  }

  invalidate(sessionId: string): void {
    this.cancel(sessionId);
    this.cache.delete(sessionId);
  }

  clear(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const controller of this.inflight.values()) controller.abort();
    this.inflight.clear();
    this.cache.clear();
  }

  get inflightCount(): number {
    return this.inflight.size;
  }

  private startNow(sessionId: string): void {
    if (this.hasFresh(sessionId) || this.inflight.has(sessionId)) return;
    if (this.inflight.size >= this.maxConcurrent) return;

    const controller = new AbortController();
    this.inflight.set(sessionId, controller);

    void this.fetcher(sessionId, controller.signal)
      .then((value) => {
        if (controller.signal.aborted || value === null) return;
        this.cache.delete(sessionId);
        this.cache.set(sessionId, { value, fetchedAt: this.now() });
        while (this.cache.size > MAX_PREFETCH_CACHE_ENTRIES) {
          const oldestKey = this.cache.keys().next().value;
          if (oldestKey === undefined) break;
          this.cache.delete(oldestKey);
        }
      })
      .catch(() => {
        // Prefetch is strictly opportunistic; ignore network or abort failures.
      })
      .finally(() => {
        if (this.inflight.get(sessionId) === controller) {
          this.inflight.delete(sessionId);
        }
      });
  }
}
