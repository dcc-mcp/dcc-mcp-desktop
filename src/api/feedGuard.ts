import type { FeedCuratedItem, FeedResponse } from '../types/workbench';

export const FEED_CACHE_TTL_MS = 10 * 60 * 1000;

export function isFeedTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

export function isFeedFetchStale(
  fetchedAt: string | null | undefined,
  now = Date.now(),
): boolean {
  if (!isFeedTimestamp(fetchedAt)) return true;
  return now - Date.parse(fetchedAt) >= FEED_CACHE_TTL_MS;
}

const sources = new Set<FeedCuratedItem['sourceKind']>(['github', 'pypi', 'hn', 'proposal']);

export function isCuratedArticle(item: FeedCuratedItem): boolean {
  return !!item && typeof item.id === 'string' && !!item.id && typeof item.title === 'string' &&
    typeof item.topicTag === 'string' && typeof item.linkText === 'string' &&
    typeof item.linkUrl === 'string' && typeof item.publishedAt === 'string' && sources.has(item.sourceKind) &&
    !!item.metrics && typeof item.metrics === 'object' && !Array.isArray(item.metrics);
}

// An HTTP 200 alone cannot distinguish a curated snapshot from the collaboration feed.
export function requireFeedSnapshot(feed: FeedResponse | null): void {
  if (feed?.ok !== true || feed.unavailable || !isFeedTimestamp(feed.fetchedAt) ||
      !Array.isArray(feed.items) || !feed.items.every(isCuratedArticle)) {
    throw new Error('Invalid curated feed response');
  }
}

/** Only native failures can carry the validated service-owned cache across a cold start. */
export function nativeFeedSnapshot(feed: FeedResponse): FeedResponse {
  if (feed.ok !== false) {
    requireFeedSnapshot(feed);
    return feed;
  }
  if (feed.freshCount !== 0 || typeof feed.fromCache !== 'boolean' ||
      !Array.isArray(feed.items) || !feed.items.every(isCuratedArticle) ||
      (feed.fromCache ? !isFeedTimestamp(feed.fetchedAt) : feed.fetchedAt !== '' || feed.items.length !== 0)) {
    throw new Error('Invalid cached feed response');
  }
  const disabled = feed.unavailable === true;
  return { ...feed, unavailable: disabled, error: disabled ? 'feed_sources_disabled' : 'All curated feed requests failed' };
}

// Native IPC and some response readers do not observe abort. Race the entire read,
// keeping cache writes outside the operation so a late answer has no side effects.
export async function withFeedDeadline<T>(read: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new DOMException('Feed request timed out', 'AbortError'));
          controller.abort();
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
