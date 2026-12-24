/**
 * Pure domain utilities for DCC Buddy Live Feed:
 * - Dynamic customizable topic tags (add / rename / edit keywords / toggle / remove / reset)
 * - Incremental cache merge preserving previously collected items & liked flags
 * - Theme-aware palette metadata for light vs dark modes
 * - Shared IM channel platform catalog (`wecom`, `wechat`, `feishu`, `dingtalk`, `webhook`)
 *   reused across Bot Bindings, Agent Drawers, and Feed Subscription Settings.
 */

import type {
  FeedCuratedItem,
  FeedPreferences,
  FeedSubscriptionConfig,
  FeedTopicTag,
  ImBotPlatform,
} from '../types/workbench';

export const FEED_PREFS_STORAGE_KEY = 'dcc_buddy_feed_prefs_v2';
export const FEED_CACHE_STORAGE_KEY = 'dcc_buddy_feed_cache_v2';
export const LEGACY_FEED_PREFS_STORAGE_KEY = 'dcc_buddy_feed_prefs_v1';
export const MAX_LOCAL_FEED_CACHE_ITEMS = 120;

export interface SharedImPlatformSpec {
  id: ImBotPlatform;
  shortLabel: string;
  label: string;
  description: string;
  webhookPlaceholder: string;
  supportsSignature: boolean;
}

export const SHARED_IM_CHANNEL_PLATFORMS: ReadonlyArray<SharedImPlatformSpec> = [
  {
    id: 'wecom',
    shortLabel: '企微',
    label: '企业微信机器人',
    description: '复用企微扫码智能机器人长连接或群 Webhook，实时接收动态速递与 Agent 回执',
    webhookPlaceholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
    supportsSignature: false,
  },
  {
    id: 'wechat',
    shortLabel: '微信',
    label: '微信通道',
    description: '支持微信桥接 / Push 网关 / 个人微信机器人 Webhook 推送动态摘要',
    webhookPlaceholder: 'https://your-wechat-bridge.local/webhook/send 或微信推送网关 URL',
    supportsSignature: false,
  },
  {
    id: 'feishu',
    shortLabel: '飞书',
    label: '飞书机器人',
    description: '以飞书交互卡片格式推送动态流，支持自定义加签校验',
    webhookPlaceholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
    supportsSignature: true,
  },
  {
    id: 'dingtalk',
    shortLabel: '钉钉',
    label: '钉钉机器人',
    description: '以钉钉 Markdown 格式推送动态流，自动执行 SEC HMAC-SHA256 签名',
    webhookPlaceholder: 'https://oapi.dingtalk.com/robot/send?access_token=...',
    supportsSignature: true,
  },
  {
    id: 'webhook',
    shortLabel: 'Webhook',
    label: '自定义 Webhook',
    description: '向任意内部群桥接或自动化管线 POST 标准 JSON 摘要',
    webhookPlaceholder: 'https://internal.studio/hooks/dcc-feed',
    supportsSignature: false,
  },
];

export const DEFAULT_FEED_PROMPT =
  '关注 DCC-MCP、Blender / Houdini / Maya / UE5 智能体工作流、Rust 工具链与最新 AI Agent 开源动态；遇到值得借鉴的仓库请直接给出你能帮我做的落地建议。';

export const DEFAULT_FEED_TOPIC_TAGS: ReadonlyArray<FeedTopicTag> = [
  {
    id: 'DCC & 3D AI',
    label: 'DCC & 3D AI',
    keywords: [
      'blender',
      'houdini',
      'maya',
      'unreal',
      'ue5',
      'usd',
      'openusd',
      '3d',
      'gltf',
      'dcc',
      'auroraview',
    ],
    enabled: true,
  },
  {
    id: 'MCP 生态',
    label: 'MCP 生态',
    keywords: ['mcp', 'modelcontextprotocol', 'fastmcp', 'dcc-mcp'],
    enabled: true,
  },
  {
    id: 'Agent & LLM',
    label: 'Agent & LLM',
    keywords: ['agent', 'llm', 'claude', 'codex', 'gemini', 'openai', 'cuemesh'],
    enabled: true,
  },
  {
    id: 'Rust & Graphics',
    label: 'Rust & 图形',
    keywords: ['rust', 'cargo', 'tauri', 'wasm', 'gpu', 'vulkan', 'wgpu'],
    enabled: true,
  },
];

export const DEFAULT_FEED_SUBSCRIPTION_CONFIG: FeedSubscriptionConfig = {
  enabled: false,
  channelIds: [],
  topicIds: [],
  autoPushOnRefresh: false,
  maxItemsPerPush: 5,
  scheduleExpr: '0 9 * * 1-5',
  lastDispatchedAt: null,
};

export interface FeedThemePalette {
  theme: 'dark' | 'light';
  surfaceToken: string;
  headerBgToken: string;
  cardBgToken: string;
  accentHex: string;
  repostHex: string;
  likeHex: string;
  badgeOverlayClass: string;
}

export function resolveFeedThemePalette(theme: 'dark' | 'light'): FeedThemePalette {
  if (theme === 'light') {
    return {
      theme: 'light',
      surfaceToken: 'var(--dcc-canvas)',
      headerBgToken: 'var(--dcc-feed-header-bg)',
      cardBgToken: 'var(--dcc-card)',
      accentHex: '#0f74d8',
      repostHex: '#15803d',
      likeHex: '#be185d',
      badgeOverlayClass: 'bg-[var(--dcc-popover)]/92 text-[var(--dcc-text)] border border-[var(--dcc-card-border)]',
    };
  }
  return {
    theme: 'dark',
    surfaceToken: 'var(--dcc-canvas)',
    headerBgToken: 'var(--dcc-feed-header-bg)',
    cardBgToken: 'var(--dcc-card)',
    accentHex: '#38bdf8',
    repostHex: '#22c55e',
    likeHex: '#f43f5e',
    badgeOverlayClass: 'bg-[var(--dcc-popover)]/88 text-[var(--dcc-text)] border border-[var(--dcc-card-border)]',
  };
}

export function parseTagKeywords(raw: string | string[]): string[] {
  const parts = Array.isArray(raw)
    ? raw.flatMap((s) => String(s).split(/[,，&/|;\s]+/))
    : String(raw || '').split(/[,，&/|;\s]+/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const clean = part.trim().toLowerCase();
    if (clean.length < 2 || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function normalizeFeedTopicTags(
  rawTags?: FeedTopicTag[] | null,
  fallbackTopicIds?: string[] | null,
): FeedTopicTag[] {
  const defaultsById = new Map(
    DEFAULT_FEED_TOPIC_TAGS.map((t) => [t.id.toLowerCase(), { ...t, keywords: [...t.keywords] }]),
  );

  const source: FeedTopicTag[] = [];
  if (Array.isArray(rawTags) && rawTags.length > 0) {
    for (const tag of rawTags) {
      if (!tag) continue;
      const label = String(tag.label || tag.id || '').trim();
      const id = String(tag.id || tag.label || '').trim();
      if (!id && !label) continue;
      const known = defaultsById.get(id.toLowerCase());
      const keywords = parseTagKeywords(tag.keywords ?? []);
      source.push({
        id: id || label,
        label: label || id,
        keywords: keywords.length > 0 ? keywords : known?.keywords ?? parseTagKeywords(label),
        enabled: tag.enabled !== false,
      });
    }
  } else if (Array.isArray(fallbackTopicIds) && fallbackTopicIds.length > 0) {
    for (const rawId of fallbackTopicIds) {
      const id = String(rawId || '').trim();
      if (!id) continue;
      const known = defaultsById.get(id.toLowerCase());
      source.push(
        known
          ? { ...known, keywords: [...known.keywords] }
          : { id, label: id, keywords: parseTagKeywords(id), enabled: true },
      );
    }
  }

  const deduped: FeedTopicTag[] = [];
  const seen = new Set<string>();
  for (const tag of source) {
    const key = tag.id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(tag);
  }
  if (deduped.length === 0) {
    return DEFAULT_FEED_TOPIC_TAGS.map((t) => ({ ...t, keywords: [...t.keywords] }));
  }
  return deduped;
}

export function normalizeFeedSubscriptions(
  raw?: Partial<FeedSubscriptionConfig> | null,
): FeedSubscriptionConfig {
  return {
    enabled: Boolean(raw?.enabled),
    channelIds: Array.isArray(raw?.channelIds)
      ? Array.from(new Set(raw.channelIds.map((id) => String(id).trim()).filter(Boolean)))
      : [],
    topicIds: Array.isArray(raw?.topicIds)
      ? Array.from(new Set(raw.topicIds.map((id) => String(id).trim()).filter(Boolean)))
      : [],
    autoPushOnRefresh: Boolean(raw?.autoPushOnRefresh),
    maxItemsPerPush: Math.max(
      1,
      Math.min(20, Number(raw?.maxItemsPerPush) || DEFAULT_FEED_SUBSCRIPTION_CONFIG.maxItemsPerPush),
    ),
    scheduleExpr: String(raw?.scheduleExpr || DEFAULT_FEED_SUBSCRIPTION_CONFIG.scheduleExpr).trim(),
    lastDispatchedAt: raw?.lastDispatchedAt ?? null,
  };
}

export function normalizeFeedPreferences(
  raw?: Partial<FeedPreferences> | null,
  patch?: Partial<FeedPreferences> | null,
): FeedPreferences {
  const mergedTopicTags = normalizeFeedTopicTags(
    patch?.topicTags ?? raw?.topicTags,
    patch?.topics ?? raw?.topics,
  );
  const enabledTopics = mergedTopicTags.filter((t) => t.enabled).map((t) => t.id);
  const layoutCandidate = patch?.layout ?? raw?.layout ?? 'x';
  const layout =
    layoutCandidate === 'x' || layoutCandidate === 'xiaohongshu' || layoutCandidate === 'moments'
      ? layoutCandidate
      : 'x';

  return {
    prompt: (patch?.prompt ?? raw?.prompt ?? DEFAULT_FEED_PROMPT).trim() || DEFAULT_FEED_PROMPT,
    topics: enabledTopics.length > 0 ? enabledTopics : mergedTopicTags.map((t) => t.id),
    topicTags: mergedTopicTags,
    layout,
    likedIds: Array.isArray(patch?.likedIds)
      ? Array.from(new Set(patch.likedIds))
      : Array.isArray(raw?.likedIds)
        ? Array.from(new Set(raw.likedIds))
        : [],
    subscriptions: normalizeFeedSubscriptions(
      patch?.subscriptions
        ? { ...(raw?.subscriptions ?? {}), ...patch.subscriptions }
        : raw?.subscriptions,
    ),
  };
}

export function addDynamicFeedTag(
  tags: FeedTopicTag[],
  input: { label: string; keywords?: string | string[] },
): FeedTopicTag[] {
  const cleanLabel = input.label.trim();
  if (!cleanLabel) return tags;
  const kw = parseTagKeywords(input.keywords ?? cleanLabel);
  const existsIdx = tags.findIndex(
    (t) =>
      t.id.toLowerCase() === cleanLabel.toLowerCase() ||
      t.label.toLowerCase() === cleanLabel.toLowerCase(),
  );
  if (existsIdx >= 0) {
    return tags.map((t, idx) =>
      idx === existsIdx
        ? {
            ...t,
            label: cleanLabel,
            keywords: kw.length > 0 ? kw : t.keywords,
            enabled: true,
          }
        : t,
    );
  }
  return [
    ...tags,
    {
      id: cleanLabel,
      label: cleanLabel,
      keywords: kw.length > 0 ? kw : parseTagKeywords(cleanLabel),
      enabled: true,
    },
  ];
}

export function updateDynamicFeedTag(
  tags: FeedTopicTag[],
  targetId: string,
  patch: { label?: string; keywords?: string | string[]; enabled?: boolean },
): FeedTopicTag[] {
  return tags.map((tag) => {
    if (tag.id !== targetId) return tag;
    const nextLabel = patch.label !== undefined ? patch.label.trim() || tag.label : tag.label;
    const nextKeywords =
      patch.keywords !== undefined
        ? parseTagKeywords(patch.keywords)
        : tag.keywords;
    return {
      ...tag,
      label: nextLabel,
      keywords: nextKeywords.length > 0 ? nextKeywords : parseTagKeywords(nextLabel),
      enabled: patch.enabled !== undefined ? patch.enabled : tag.enabled,
    };
  });
}

export function removeDynamicFeedTag(tags: FeedTopicTag[], targetId: string): FeedTopicTag[] {
  const next = tags.filter((t) => t.id !== targetId);
  return next.length > 0 ? next : tags;
}

export function classifyFeedItemTopic(
  item: Pick<FeedCuratedItem, 'title' | 'linkText' | 'summaryAfterLink' | 'topicTag' | 'metrics'>,
  topicTags: FeedTopicTag[],
): string {
  const enabledTags = topicTags.filter((t) => t.enabled);
  const pool = enabledTags.length > 0 ? enabledTags : topicTags;
  if (pool.length === 0) return item.topicTag || 'Agent & LLM';

  const haystack = `${item.title} ${item.linkText} ${item.summaryAfterLink} ${
    item.metrics?.language || ''
  }`.toLowerCase();

  let bestTag: FeedTopicTag | null = null;
  let bestScore = 0;

  for (const tag of pool) {
    let score = 0;
    const lbl = tag.label.toLowerCase();
    const idLow = tag.id.toLowerCase();
    if (lbl && haystack.includes(lbl)) score += 4;
    if (idLow && idLow !== lbl && haystack.includes(idLow)) score += 4;
    for (const kw of tag.keywords) {
      const k = kw.trim().toLowerCase();
      if (k && haystack.includes(k)) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      bestTag = tag;
    }
  }

  if (bestTag) return bestTag.id;
  if (pool.some((t) => t.id === item.topicTag)) return item.topicTag;
  return pool[0]!.id;
}

export function filterFeedItemsByTopic(
  items: FeedCuratedItem[],
  activeTopicId: string,
  topicTags: FeedTopicTag[],
): FeedCuratedItem[] {
  if (!activeTopicId || activeTopicId === '全部') return items;
  const activeTag = topicTags.find((t) => t.id === activeTopicId);
  if (!activeTag) {
    return items.filter((it) => it.topicTag === activeTopicId);
  }
  const kwList = activeTag.keywords.map((k) => k.toLowerCase()).filter(Boolean);
  const labelLow = activeTag.label.toLowerCase();
  return items.filter((it) => {
    if (it.topicTag === activeTag.id || it.topicTag === activeTag.label) return true;
    const hay = `${it.title} ${it.linkText} ${it.summaryBeforeLink} ${it.summaryAfterLink}`.toLowerCase();
    if (labelLow && hay.includes(labelLow)) return true;
    return kwList.some((kw) => hay.includes(kw));
  });
}

/** Canonicalize a feed item's link URL for cross-source deduplication. */
export function normalizeFeedLinkUrl(raw?: string | null): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    u.hash = '';
    for (const key of Array.from(u.searchParams.keys())) {
      if (/^(?:utm_|ref$|fbclid$|gclid$|spm$)/i.test(key)) {
        u.searchParams.delete(key);
      }
    }
    const cleanPath = u.pathname.replace(/\/+$/, '') || '/';
    return `${u.protocol}//${u.host.toLowerCase()}${cleanPath}${u.search}`;
  } catch {
    return trimmed.replace(/\/+$/, '').toLowerCase();
  }
}

/** Preserve the earliest valid publication/first-seen timestamp so refreshed items never resurface as "1m ago". */
function preserveStablePublishedAt(prevIso?: string, nextIso?: string): string {
  const prevMs = prevIso ? Date.parse(prevIso) : Number.NaN;
  const nextMs = nextIso ? Date.parse(nextIso) : Number.NaN;
  const prevValid = Number.isFinite(prevMs) && prevMs > 0;
  const nextValid = Number.isFinite(nextMs) && nextMs > 0;
  if (prevValid && nextValid) {
    return prevMs <= nextMs ? prevIso! : nextIso!;
  }
  if (prevValid) return prevIso!;
  if (nextValid) return nextIso!;
  return prevIso || nextIso || '';
}

function compareFeedItemsStable(a: FeedCuratedItem, b: FeedCuratedItem): number {
  const ta = Date.parse(a.publishedAt) || 0;
  const tb = Date.parse(b.publishedAt) || 0;
  if (tb !== ta) return tb - ta;
  return a.id.localeCompare(b.id);
}

/**
 * Incrementally merges freshly fetched Feed items with previously cached items:
 * - Deduplicates by both `id` AND canonical `linkUrl` so the same article/repo never duplicates
 * - Preserves earlier `publishedAt` so previously-seen items never jump back to the top as "just now"
 * - Preserves `liked` state from both prior cache and `preferences.likedIds`
 * - Uses deterministic timestamp + id tie-breaking to eliminate refresh jitter
 */
export function mergeFeedItemsWithCache(
  existing: FeedCuratedItem[],
  incoming: FeedCuratedItem[],
  prefs: FeedPreferences,
  maxItems = MAX_LOCAL_FEED_CACHE_ITEMS,
): { items: FeedCuratedItem[]; freshCount: number } {
  const likedSet = new Set(prefs.likedIds ?? []);
  const tags = normalizeFeedTopicTags(prefs.topicTags, prefs.topics);
  const map = new Map<string, FeedCuratedItem>();
  const urlToId = new Map<string, string>();

  for (const prev of existing) {
    const entry: FeedCuratedItem = {
      ...prev,
      liked: likedSet.has(prev.id) || Boolean(prev.liked),
    };
    map.set(prev.id, entry);
    const normUrl = normalizeFeedLinkUrl(prev.linkUrl);
    if (normUrl && !urlToId.has(normUrl)) {
      urlToId.set(normUrl, prev.id);
    }
  }

  let freshCount = 0;
  for (const item of incoming) {
    const normUrl = normalizeFeedLinkUrl(item.linkUrl);
    const urlMatchedId = normUrl ? urlToId.get(normUrl) : undefined;
    const urlCandidate = urlMatchedId ? map.get(urlMatchedId) : undefined;
    const isUrlDuplicate =
      Boolean(urlCandidate) &&
      urlCandidate!.title.trim().toLowerCase() === item.title.trim().toLowerCase();
    const matchedId = map.has(item.id) ? item.id : (isUrlDuplicate ? urlMatchedId : undefined);
    const prev = matchedId ? map.get(matchedId) : undefined;
    if (!prev) {
      freshCount += 1;
    }
    const targetId = prev?.id ?? item.id;
    map.set(targetId, {
      ...item,
      id: targetId,
      publishedAt: prev ? preserveStablePublishedAt(prev.publishedAt, item.publishedAt) : item.publishedAt,
      liked: likedSet.has(targetId) || likedSet.has(item.id) || Boolean(prev?.liked) || Boolean(item.liked),
      topicTag: classifyFeedItemTopic(item, tags),
    });
    if (normUrl && !urlToId.has(normUrl)) {
      urlToId.set(normUrl, targetId);
    }
  }

  const activeIds = new Set(tags.filter((t) => t.enabled).map((t) => t.id));
  const merged = Array.from(map.values()).map((it) =>
    activeIds.has(it.topicTag)
      ? it
      : {
          ...it,
          topicTag: classifyFeedItemTopic(it, tags),
        },
  );

  merged.sort(compareFeedItemsStable);

  // Always preserve saved favorites outside the rolling history cap so long-term bookmarks are never evicted.
  const likedItems = merged.filter((it) => it.liked);
  const regularItems = merged.filter((it) => !it.liked).slice(0, maxItems);
  const retained = [...likedItems, ...regularItems].sort(compareFeedItemsStable);

  return {
    items: retained,
    freshCount,
  };
}

export function formatFeedDigestMarkdown(
  items: FeedCuratedItem[],
  maxItems = 5,
): { title: string; markdown: string } {
  const slice = items.slice(0, Math.max(1, Math.min(20, maxItems)));
  const title = `DCC Buddy 动态订阅速递（${slice.length} 条精选）`;
  const lines = slice.map((item, idx) => {
    const summary = `${item.summaryBeforeLink}${item.linkText}${item.summaryAfterLink}`
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 110);
    return `${idx + 1}. **[${item.topicTag}]** [${item.title}](${item.linkUrl})\n   ${summary}`;
  });
  return { title, markdown: lines.join('\n') };
}
