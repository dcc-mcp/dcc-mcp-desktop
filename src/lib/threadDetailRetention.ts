/**
 * Thread detail memory ownership & LRU retention helper.
 *
 * Keeps the renderer heap bounded during long desktop sessions by retaining
 * full turn histories for:
 * 1. Protected threads (active thread, primary personal inbox, running threads,
 *    active live-call thread, and unsent draft threads); and
 * 2. Up to `maxRetainedInactive` most recently visited inactive threads.
 *
 * Older inactive threads keep their shell metadata (title, timestamps, pin,
 * workspace metadata) while releasing their in-memory `turns` array until
 * revisited or hover-prefetched.
 */

export const DEFAULT_MAX_RETAINED_INACTIVE_THREADS = 16;

export interface RetainableThreadLike {
  id: string;
  cuemeshSessionId?: string | null;
  running?: boolean;
  isDraft?: boolean;
  turns: unknown[];
}

export interface ThreadRetentionOptions {
  activeThreadId: string | null;
  liveSessionId?: string | null;
  recentOrder: readonly string[];
  maxRetainedInactive?: number;
}

export function isProtectedThread(
  thread: RetainableThreadLike,
  activeThreadId: string | null,
  liveSessionId?: string | null,
): boolean {
  if (thread.id === activeThreadId) return true;
  if (thread.running || thread.isDraft) return true;
  if ((thread.cuemeshSessionId || thread.id || '').startsWith('personal_')) return true;
  if (liveSessionId && thread.cuemeshSessionId === liveSessionId) return true;
  return false;
}

/** Record a newly visited thread at the front of the bounded LRU list. */
export function touchRecentThreadOrder(
  prevOrder: readonly string[],
  threadId: string,
  maxLength = 64,
): string[] {
  if (!threadId) return [...prevOrder];
  const next = [threadId, ...prevOrder.filter((id) => id !== threadId)];
  return next.length > maxLength ? next.slice(0, maxLength) : next;
}

/**
 * Return the set of inactive thread IDs whose cached `turns` should be released.
 */
export function selectEvictableThreadIds(
  threads: readonly RetainableThreadLike[],
  options: ThreadRetentionOptions,
): Set<string> {
  const maxRetained = Math.max(0, options.maxRetainedInactive ?? DEFAULT_MAX_RETAINED_INACTIVE_THREADS);
  const rankById = new Map<string, number>();
  options.recentOrder.forEach((id, idx) => {
    if (!rankById.has(id)) rankById.set(id, idx);
  });

  const candidates: Array<{ id: string; rank: number; listIndex: number }> = [];
  threads.forEach((thread, listIndex) => {
    if (thread.turns.length === 0) return;
    if (isProtectedThread(thread, options.activeThreadId, options.liveSessionId)) return;
    candidates.push({
      id: thread.id,
      rank: rankById.get(thread.id) ?? Number.MAX_SAFE_INTEGER,
      listIndex,
    });
  });

  if (candidates.length <= maxRetained) {
    return new Set();
  }

  candidates.sort((a, b) => a.rank - b.rank || a.listIndex - b.listIndex);
  const evictable = new Set<string>();
  for (let i = maxRetained; i < candidates.length; i++) {
    evictable.add(candidates[i]!.id);
  }
  return evictable;
}
