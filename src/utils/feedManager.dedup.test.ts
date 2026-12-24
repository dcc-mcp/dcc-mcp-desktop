import { describe, expect, it } from 'vitest';
import {
  mergeFeedItemsWithCache,
  normalizeFeedLinkUrl,
  normalizeFeedPreferences,
} from './feedManager';
import type { FeedCuratedItem } from '../types/workbench';

function makeItem(overrides: Partial<FeedCuratedItem> & { id: string }): FeedCuratedItem {
  return {
    sourceKind: 'github',
    coverImageUrl: null,
    packageCard: null,
    metrics: {},
    actionKind: 'discuss',
    actionLabel: 'Discuss',
    chatPrompt: '',
    title: overrides.id,
    summaryBeforeLink: '',
    linkText: overrides.id,
    linkUrl: `https://github.com/example/${overrides.id}`,
    summaryAfterLink: '',
    topicTag: 'MCP 生态',
    publishedAt: '2026-12-10T08:00:00.000Z',
    liked: false,
    ...overrides,
  };
}

describe('feedManager refresh deduplication & stable sorting', () => {
  it('canonicalizes tracking params, fragments, and trailing slashes', () => {
    expect(
      normalizeFeedLinkUrl('https://GitHub.com/dcc-mcp/dcc-mcp-desktop/?utm_source=hn&ref=top#readme'),
    ).toBe('https://github.com/dcc-mcp/dcc-mcp-desktop');
  });

  it('never bumps previously-seen items back to the top when refreshed with a newer timestamp', () => {
    const prefs = normalizeFeedPreferences();
    const olderSeen = makeItem({
      id: 'item_old',
      linkUrl: 'https://github.com/prateekmulye/blender-gpu-mcp',
      publishedAt: '2026-12-10T08:00:00.000Z',
    });
    const newerItem = makeItem({
      id: 'item_new',
      linkUrl: 'https://github.com/dcc-mcp/new-release',
      publishedAt: '2026-12-13T10:00:00.000Z',
    });

    // Simulate a refresh returning the old item with a brand new fetch timestamp and a different id + utm param
    const refreshedOldWithNewTs = makeItem({
      id: 'item_old_dup',
      title: 'item_old',
      linkUrl: 'https://github.com/prateekmulye/blender-gpu-mcp/?utm_source=feed',
      publishedAt: '2026-12-14T02:20:00.000Z',
    });

    const { items, freshCount } = mergeFeedItemsWithCache(
      [olderSeen],
      [refreshedOldWithNewTs, newerItem],
      prefs,
    );

    expect(freshCount).toBe(1);
    expect(items).toHaveLength(2);
    expect(items[0].id).toBe('item_new');
    expect(items[1].id).toBe('item_old');
    expect(items[1].publishedAt).toBe('2026-12-10T08:00:00.000Z');
  });
});
