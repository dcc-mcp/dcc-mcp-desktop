import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AgentDecodedImageCache,
  AgentFeedViewCache,
  AgentProgressiveFeed,
} from '@auroraview/agent-ui/feed';
import { ChatIcon, MoreIcon } from '@auroraview/icons/ui';
import {
  BarChart2,
  Bell,
  Bookmark,
  Check,
  Database,
  ExternalLink,
  Heart,
  LayoutGrid,
  List,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Repeat2,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  FloatingLinkContextMenu,
  type LinkContextMenuState,
} from '../../components/RichMarkdown';
import { isFeedFetchStale } from '../../api/feedGuard';
import { WorkbenchAvatar } from '../../components/WorkbenchAvatar';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { FeedCuratedItem, FeedTopicTag } from '../../types/workbench';
import {
  addDynamicFeedTag,
  filterFeedItemsByTopic,
  normalizeFeedSubscriptions,
  normalizeFeedTopicTags,
  removeDynamicFeedTag,
  resolveFeedThemePalette,
  updateDynamicFeedTag,
} from '../../utils/feedManager';

function formatXRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '刚刚';
  const diffSec = Math.max(30, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 3600) return `${Math.max(1, Math.floor(diffSec / 60))}分钟`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时`;
  const days = Math.floor(diffSec / 86400);
  if (days <= 14) return `${days}天`;
  return iso.slice(5, 10).replace('-', '月') + '日';
}

function formatCompactMetric(n?: number): string {
  if (!n || n <= 0) return '';
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

function VerifiedCheckBadge({ accentHex }: { accentHex: string }) {
  return (
    <svg
      viewBox="0 0 22 22"
      aria-label="Verified Source"
      style={{ fill: accentHex }}
      className="h-[15px] w-[15px] shrink-0"
    >
      <path d="M20.396 11c-.018-.646-.215-1.275-.57-1.816-.354-.54-.852-.972-1.438-1.246.223-.607.27-1.264.14-1.897-.131-.634-.437-1.218-.882-1.687-.47-.445-1.053-.75-1.687-.882-.633-.13-1.29-.083-1.897.14-.273-.587-.704-1.086-1.245-1.44S11.647 1.62 11 1.604c-.646.017-1.273.213-1.813.568s-.969.854-1.24 1.44c-.608-.223-1.267-.272-1.902-.14-.635.13-1.22.436-1.69.882-.445.47-.749 1.055-.878 1.688-.13.633-.08 1.29.144 1.896-.587.274-1.087.705-1.443 1.245-.356.54-.555 1.17-.574 1.817.02.647.218 1.276.574 1.817.356.54.856.972 1.443 1.245-.224.606-.274 1.263-.144 1.896.13.634.433 1.218.877 1.688.47.443 1.054.747 1.687.878.633.132 1.29.084 1.897-.136.274.586.705 1.084 1.246 1.439.54.354 1.17.551 1.816.569.647-.016 1.276-.213 1.817-.567s.972-.854 1.245-1.44c.604.239 1.266.296 1.903.164.636-.132 1.22-.447 1.68-.907.46-.46.776-1.044.908-1.681s.075-1.299-.165-1.903c.586-.274 1.084-.705 1.439-1.246.354-.54.551-1.17.569-1.816zM9.662 14.85l-3.429-3.428 1.293-1.302 2.072 2.072 4.4-4.794 1.347 1.246z" />
    </svg>
  );
}

function deriveXAuthorMeta(item: FeedCuratedItem, agentName: string): {
  displayName: string;
  handle: string;
  avatarUrl: string | null;
  monogram: string;
  isVoxy: boolean;
  domainLabel: string;
} {
  let domainLabel = item.metrics.source || 'github.com';
  try {
    if (item.linkUrl) {
      domainLabel = new URL(item.linkUrl).hostname.replace(/^www\./, '');
    }
  } catch {
    // Keep fallback
  }

  if (item.sourceKind === 'proposal') {
    const ghOwner = item.linkText.includes('/') ? item.linkText.split('/')[0] : 'cuemesh';
    const agentHandle = agentName.toLowerCase().replace(/[^a-z0-9_]/g, '') || 'agent';
    return {
      displayName: `${agentName} · 管线落地提案`,
      handle: `@${agentHandle}_${ghOwner.toLowerCase().replace(/[^a-z0-9_]/g, '')}`,
      avatarUrl: null,
      monogram: agentName.slice(0, 2).toUpperCase(),
      isVoxy: true,
      domainLabel,
    };
  }

  if (item.sourceKind === 'github') {
    const parts = item.linkText.split('/');
    const owner = parts[0]?.trim() || 'github';
    const repo = parts[1]?.trim() || owner;
    return {
      displayName: owner,
      handle: `@${owner.toLowerCase()} · ${repo}`,
      avatarUrl: `https://github.com/${encodeURIComponent(owner)}.png?size=80`,
      monogram: owner.slice(0, 2).toUpperCase(),
      isVoxy: false,
      domainLabel: 'github.com',
    };
  }

  if (item.sourceKind === 'pypi') {
    const author = item.packageCard?.author || 'PyPI Release';
    const pkgName = item.packageCard?.name || item.linkText.split(' ')[0] || 'pypi';
    return {
      displayName: pkgName,
      handle: `@${author.replace(/\s+/g, '_').toLowerCase().slice(0, 18)} · PyPI`,
      avatarUrl: null,
      monogram: 'Py',
      isVoxy: false,
      domainLabel: 'pypi.org',
    };
  }

  const hnAuthor = (item.packageCard?.author || '@hackernews').replace(/^@/, '');
  return {
    displayName: domainLabel,
    handle: `@${hnAuthor} · HN`,
    avatarUrl: null,
    monogram: 'HN',
    isVoxy: false,
    domainLabel,
  };
}

const XTimelinePost = memo(function XTimelinePost({
  item,
  agentName,
  theme,
  onLike,
  onDiscuss,
  onDoIt,
  onOpenContainer,
  onContextLink,
}: {
  item: FeedCuratedItem;
  agentName: string;
  theme: 'dark' | 'light';
  onLike: (it: FeedCuratedItem) => void;
  onDiscuss: (it: FeedCuratedItem) => void;
  onDoIt: (it: FeedCuratedItem) => void;
  onOpenContainer: (url: string, title: string) => void;
  onContextLink: (e: React.MouseEvent, url: string, label: string) => void;
}) {
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [coverLoaded, setCoverLoaded] = useState(() =>
    AgentDecodedImageCache.has(item.coverImageUrl),
  );
  const [expanded, setExpanded] = useState(false);

  const palette = useMemo(() => resolveFeedThemePalette(theme), [theme]);
  const author = useMemo(() => deriveXAuthorMeta(item, agentName), [item, agentName]);

  const fullBody = `${item.summaryBeforeLink}${item.linkText}${item.summaryAfterLink}`.trim();
  const isLongCopy = fullBody.length > 168;

  const primaryCount =
    item.metrics.stars ||
    item.metrics.points ||
    (item.sourceKind === 'pypi' ? 128 : 42);
  const commentCount =
    item.metrics.comments ||
    Math.max(3, Math.min(96, Math.round((primaryCount || 24) * 0.06)));
  const likeCount = Math.max(
    item.liked ? 1 : 0,
    Math.round((primaryCount || 18) * 0.18) + (item.liked ? 1 : 0),
  );

  return (
    <article
      data-feed-post-theme={theme}
      className="flex items-start gap-3 border-b border-[var(--dcc-divider)] px-4 py-3.5 transition-colors hover:bg-[var(--dcc-hover)]"
    >
      {/* Left 40x40 Circular Avatar */}
      <button
        type="button"
        onClick={() => onOpenContainer(item.linkUrl, item.linkText || item.title)}
        title={`在右侧内置容器中查看 ${author.displayName}`}
        className="mt-0.5 flex h-[40px] w-[40px] shrink-0 items-center justify-center overflow-hidden rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] transition-opacity hover:opacity-90"
      >
        {author.isVoxy ? (
          <WorkbenchAvatar size={27} live={false} />
        ) : author.avatarUrl && !avatarFailed ? (
          <img
            src={author.avatarUrl}
            alt={author.displayName}
            onError={() => setAvatarFailed(true)}
            className="h-full w-full object-cover"
          />
        ) : (
          <span className="font-mono-tabular text-[12px] font-bold text-[var(--dcc-secondary)]">
            {author.monogram}
          </span>
        )}
      </button>

      {/* Right Main Post Column */}
      <div className="min-w-0 flex-1">
        {/* 1. Header Row */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[14px] leading-tight">
            <button
              type="button"
              onClick={() => onOpenContainer(item.linkUrl, item.linkText || item.title)}
              className="truncate font-bold text-[var(--dcc-text)] hover:underline"
            >
              {author.displayName}
            </button>
            <VerifiedCheckBadge accentHex={palette.accentHex} />
            <span className="truncate text-[13px] text-[var(--dcc-muted)]">
              {author.handle}
            </span>
            <span className="text-[13px] text-[var(--dcc-muted)]">·</span>
            <time className="shrink-0 text-[13px] text-[var(--dcc-muted)]">
              {formatXRelativeTime(item.publishedAt)}
            </time>
            {item.sourceKind === 'proposal' && (
              <span
                style={{ color: palette.accentHex }}
                className="inline-flex items-center gap-0.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[10.5px] font-medium"
              >
                <Sparkles size={10} />
                <span>{agentName} 提案</span>
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={(e) => onContextLink(e, item.linkUrl, item.linkText || item.title)}
            title="更多操作（在右侧容器打开 / 外部浏览器打开 / 复制链接）"
            className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-feed-accent)]"
          >
            <MoreIcon decorative size={15.5} />
          </button>
        </div>

        {/* 2. Post Text */}
        <div
          style={{ fontWeight: 'var(--dcc-chat-weight, 400)' }}
          className="mt-1 space-y-1.5 text-[14.75px] leading-[1.58] text-[var(--dcc-text)]"
        >
          <div className="font-semibold leading-[1.48] tracking-[-0.008em] text-[var(--dcc-text)]">
            {item.title}
          </div>

          <p
            className={`text-[14.25px] leading-[1.6] text-[var(--dcc-secondary)] ${
              !expanded && isLongCopy ? 'line-clamp-3' : ''
            }`}
          >
            <span>{item.summaryBeforeLink}</span>
            <a
              href={item.linkUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => {
                if (!e.ctrlKey && !e.metaKey && !e.shiftKey && e.button === 0) {
                  e.preventDefault();
                  onOpenContainer(item.linkUrl, item.linkText);
                }
              }}
              onContextMenu={(e) => onContextLink(e, item.linkUrl, item.linkText)}
              style={{ color: palette.accentHex }}
              className="font-medium hover:underline"
            >
              {item.linkText}
            </a>
            <span>{item.summaryAfterLink}</span>{' '}
            <span style={{ color: palette.accentHex }} className="text-[13px]">
              #{item.topicTag.replace(/\s+&\s+|\s+/g, '')}
            </span>
          </p>

          {isLongCopy && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              style={{ color: palette.accentHex }}
              className="text-[13.5px] font-medium hover:underline"
            >
              {expanded ? '收起' : '显示更多'}
            </button>
          )}
        </div>

        {/* 3. Rounded Link / Media Card */}
        <a
          href={item.linkUrl}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => {
            if (!e.ctrlKey && !e.metaKey && !e.shiftKey && e.button === 0) {
              e.preventDefault();
              onOpenContainer(item.linkUrl, item.linkText);
            }
          }}
          onContextMenu={(e) => onContextLink(e, item.linkUrl, item.linkText)}
          className="group/card relative mt-2.5 block overflow-hidden rounded-[16px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] transition-colors hover:border-[var(--dcc-border-strong)]"
        >
          {item.coverImageUrl && !coverFailed && (
            <img
              src={item.coverImageUrl}
              alt={item.title}
              loading="lazy"
              decoding="async"
              onLoad={() => {
                AgentDecodedImageCache.markLoaded(item.coverImageUrl);
                setCoverLoaded(true);
              }}
              onError={() => setCoverFailed(true)}
              className={`aspect-[16/8.6] max-h-[276px] w-full object-cover transition-all duration-200 group-hover/card:scale-[1.01] ${
                coverLoaded ? 'block opacity-100' : 'hidden opacity-0'
              }`}
            />
          )}

          {item.coverImageUrl && !coverFailed && coverLoaded ? (
            <div
              style={{
                backgroundColor: 'var(--dcc-feed-overlay-bg)',
                color: 'var(--dcc-feed-overlay-fg)',
              }}
              className="pointer-events-none absolute bottom-2.5 left-2.5 inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--dcc-card-border)] px-2 py-0.5 font-mono-tabular text-[11px] font-medium backdrop-blur-sm"
            >
              <span>{author.domainLabel}</span>
              {item.metrics.stars ? (
                <span>· ★ {formatCompactMetric(item.metrics.stars)}</span>
              ) : item.metrics.language ? (
                <span>· {item.metrics.language}</span>
              ) : null}
            </div>
          ) : (
            <div className="flex items-stretch transition-colors hover:bg-[var(--dcc-hover)]">
              <div className="flex w-[88px] shrink-0 flex-col items-center justify-center border-r border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-2 py-3.5 text-[var(--dcc-secondary)] sm:w-[104px]">
                <Package size={22} strokeWidth={1.6} />
                <span className="mt-1 truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                  {item.metrics.stars
                    ? `★ ${formatCompactMetric(item.metrics.stars)}`
                    : item.metrics.version || item.metrics.language || item.sourceKind.toUpperCase()}
                </span>
              </div>
              <div className="flex min-w-0 flex-1 flex-col justify-center px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--dcc-muted)]">
                  <span className="truncate font-mono-tabular">
                    {author.domainLabel}
                    {item.metrics.language ? ` · ${item.metrics.language}` : ''}
                  </span>
                  <ExternalLink size={11.5} className="shrink-0 opacity-70" />
                </div>
                <div className="mt-0.5 truncate text-[13.5px] font-semibold text-[var(--dcc-text)]">
                  {item.packageCard?.name || item.linkText}
                </div>
                <div className="mt-0.5 line-clamp-2 text-[12px] leading-[1.48] text-[var(--dcc-secondary)]">
                  {item.packageCard?.summary ||
                    `${item.topicTag} · 点击在右侧内置容器中直接打开原文阅读`}
                </div>
              </div>
            </div>
          )}
        </a>

        {/* 4. Interactive Action Row */}
        <div className="-ml-2 mt-2 flex max-w-[500px] items-center justify-between text-[12.5px] text-[var(--dcc-muted)] select-none">
          <button
            type="button"
            onClick={() => onDiscuss(item)}
            title="作为引用卡片填入主对话框（可补充编辑后发送）"
            className="group/btn inline-flex items-center gap-1 rounded-full px-2 py-1 transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-feed-accent)]"
          >
            <ChatIcon decorative size={15.5} strokeWidth={1.75} />
            <span className="font-mono-tabular text-[12px]">{commentCount}</span>
            <span className="hidden text-[11.5px] sm:inline">聊聊</span>
          </button>

          <button
            type="button"
            onClick={() => onDoIt(item)}
            title={`让 ${agentName} 拆解核心实现并结合本地 DCC 管线给出落地步骤`}
            style={item.actionKind === 'do_it' ? { color: palette.repostHex } : undefined}
            className="inline-flex items-center gap-1 rounded-full px-2 py-1 transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-feed-repost)]"
          >
            <Repeat2 size={16} strokeWidth={1.75} />
            <span className="text-[11.5px]">落地</span>
          </button>

          <button
            type="button"
            onClick={() => onLike(item)}
            title={`点赞并同步至 ${agentName} 长期兴趣记忆 (MEMORY.md)`}
            style={item.liked ? { color: palette.likeHex } : undefined}
            className="inline-flex items-center gap-1 rounded-full px-2 py-1 transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-feed-like)]"
          >
            <Heart
              size={15.5}
              strokeWidth={1.75}
              fill={item.liked ? 'currentColor' : 'none'}
            />
            <span className="font-mono-tabular text-[12px]">{formatCompactMetric(likeCount)}</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenContainer(item.linkUrl, item.linkText)}
            title="社区热度与星标指标（点击在右侧容器打开）"
            className="inline-flex items-center gap-1 rounded-full px-2 py-1 transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-feed-accent)]"
          >
            <BarChart2 size={15.5} strokeWidth={1.75} />
            <span className="font-mono-tabular text-[12px]">
              {formatCompactMetric(primaryCount) || item.metrics.version || 'LIVE'}
            </span>
          </button>

          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => onLike(item)}
              title="加入收藏书签"
              style={item.liked ? { color: palette.accentHex } : undefined}
              className="grid h-7 w-7 place-items-center rounded-full transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-feed-accent)]"
            >
              <Bookmark
                size={14.5}
                strokeWidth={1.75}
                fill={item.liked ? 'currentColor' : 'none'}
              />
            </button>
            <button
              type="button"
              onClick={() => onOpenContainer(item.linkUrl, item.linkText)}
              title="在右侧内置容器中打开原文（右键可在外部浏览器打开）"
              onContextMenu={(e) => onContextLink(e, item.linkUrl, item.linkText)}
              className="grid h-7 w-7 place-items-center rounded-full transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-feed-accent)]"
            >
              <ExternalLink size={14} strokeWidth={1.75} />
            </button>
          </div>
        </div>
      </div>
    </article>
  );
});

const RedNoteGridCard = memo(function RedNoteGridCard({
  item,
  agentName,
  theme,
  onLike,
  onDiscuss,
  onOpenExternal,
  onContextLink,
}: {
  item: FeedCuratedItem;
  agentName: string;
  theme: 'dark' | 'light';
  onLike: (it: FeedCuratedItem) => void;
  onDiscuss: (it: FeedCuratedItem) => void;
  onOpenExternal: (url: string, title: string) => void;
  onContextLink: (e: React.MouseEvent, url: string, label: string) => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const palette = useMemo(() => resolveFeedThemePalette(theme), [theme]);

  return (
    <article
      data-feed-card-theme={theme}
      className="overflow-hidden rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] transition-colors hover:border-[var(--dcc-border-strong)]"
    >
      {item.coverImageUrl && !imgFailed ? (
        <a
          href={item.linkUrl}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => {
            if (!e.ctrlKey && !e.metaKey && !e.shiftKey && e.button === 0) {
              e.preventDefault();
              onOpenExternal(item.linkUrl, item.linkText);
            }
          }}
          onContextMenu={(e) => onContextLink(e, item.linkUrl, item.linkText)}
          className="block overflow-hidden border-b border-[var(--dcc-divider)] bg-[var(--dcc-canvas)]"
        >
          <img
            src={item.coverImageUrl}
            alt={item.title}
            loading="lazy"
            decoding="async"
            onLoad={() => AgentDecodedImageCache.markLoaded(item.coverImageUrl)}
            onError={() => setImgFailed(true)}
            className="aspect-[16/10] w-full object-cover"
          />
        </a>
      ) : (
        <div className="flex min-h-[132px] flex-col justify-between border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
              {item.topicTag}
            </span>
            <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
              {item.metrics.version ||
                (item.metrics.stars
                  ? `★ ${item.metrics.stars.toLocaleString()}`
                  : item.metrics.source)}
            </span>
          </div>
          <div className="mt-3 font-mono-tabular text-[13px] font-semibold leading-snug text-[var(--dcc-text)]">
            {item.linkText}
          </div>
        </div>
      )}

      <div className="space-y-2.5 p-3.5">
        <h3 className="line-clamp-2 text-[14px] font-semibold leading-snug text-[var(--dcc-text)]">
          {item.title}
        </h3>

        <p className="line-clamp-3 text-[12.5px] leading-[1.58] text-[var(--dcc-secondary)]">
          {item.summaryBeforeLink}
          {item.linkText}
          {item.summaryAfterLink}
        </p>

        <div className="flex items-center justify-between gap-2 pt-1 text-[11.5px] text-[var(--dcc-muted)]">
          <div className="flex min-w-0 items-center gap-1.5">
            <WorkbenchAvatar size={15} live={false} />
            <span className="truncate">
              {(item.metrics.source || agentName).replace(/^Voxy\b/i, agentName)}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => onLike(item)}
              style={item.liked ? { color: palette.likeHex } : undefined}
              className="inline-flex items-center gap-1 hover:text-[var(--dcc-text)]"
            >
              <Heart size={13.5} fill={item.liked ? 'currentColor' : 'none'} />
            </button>

            <button
              type="button"
              onClick={() => onDiscuss(item)}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
            >
              <ChatIcon decorative size={11.5} />
              <span>{item.actionKind === 'do_it' ? '帮我落地' : '去聊聊'}</span>
            </button>
          </div>
        </div>
      </div>
    </article>
  );
});

export function FeedView() {
  const revision = useWorkbenchStore((state) => state.feedRevision);
  // A source change also invalidates the old account's unsaved editor drafts.
  return <FeedPanel key={revision} cacheKey={`dcc-feed-main:${revision}`} />;
}

function FeedPanel({ cacheKey }: { cacheKey: string }) {
  const { t } = useTranslation();
  const {
    theme,
    runtimeConfig,
    feedItems,
    feedPreferences,
    feedFetchedAt,
    feedLoading,
    feedFromCache,
    feedInheritedFromLegacy,
    feedFreshCount,
    feedError,
    feedUnavailable,
    loadFeed,
    refreshFeedWithPrompt,
    setFeedLayout,
    saveFeedTopicTags,
    resetFeedTopicTags,
    toggleLikeFeedItem,
    discussFeedItemInChat,
    openBrowserTab,
    setRailView,
  } = useWorkbenchStore();

  const palette = useMemo(() => resolveFeedThemePalette(theme), [theme]);
  const dynamicTags = useMemo(
    () => normalizeFeedTopicTags(feedPreferences.topicTags, feedPreferences.topics),
    [feedPreferences.topicTags, feedPreferences.topics],
  );
  const subscriptions = useMemo(
    () => normalizeFeedSubscriptions(feedPreferences.subscriptions),
    [feedPreferences.subscriptions],
  );

  const [curatorOpen, setCuratorOpen] = useState(false);
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [promptDraft, setPromptDraft] = useState(feedPreferences.prompt);
  const [tagDrafts, setTagDrafts] = useState<FeedTopicTag[]>(dynamicTags);
  const [editingTagId, setEditingTagId] = useState<string | null>(null);
  const [newTagLabel, setNewTagLabel] = useState('');
  const [newTagKeywords, setNewTagKeywords] = useState('');
  const [activeTopic, setActiveTopic] = useState<string>(() => {
    const saved = AgentFeedViewCache.get(cacheKey)?.meta?.activeTopic;
    return typeof saved === 'string' && saved.trim() ? saved : '全部';
  });
  const [ctxMenu, setCtxMenu] = useState<LinkContextMenuState | null>(null);
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const initialLoadTriggeredRef = useRef(false);

  const agentName = runtimeConfig?.agentName || BUDDY_NAME;
  const isXLayout = feedPreferences.layout !== 'xiaohongshu';

  useEffect(() => {
    const existing = AgentFeedViewCache.get(cacheKey);
    AgentFeedViewCache.set(cacheKey, {
      scrollTop: existing?.scrollTop ?? 0,
      visibleCount: existing?.visibleCount ?? 24,
      meta: { ...(existing?.meta ?? {}), activeTopic },
    });
  }, [activeTopic, cacheKey]);

  const handleContextLink = useCallback(
    (e: React.MouseEvent, url: string, label: string) => {
      e.preventDefault();
      e.stopPropagation();
      setCtxMenu({ x: e.clientX, y: e.clientY, url, label });
    },
    [],
  );

  const handleLikeItem = useCallback(
    (it: FeedCuratedItem) => {
      void toggleLikeFeedItem(it);
    },
    [toggleLikeFeedItem],
  );

  const handleDiscussItem = useCallback(
    (it: FeedCuratedItem) => {
      void discussFeedItemInChat({ ...it, actionKind: 'discuss' });
    },
    [discussFeedItemInChat],
  );

  const handleDoItItem = useCallback(
    (it: FeedCuratedItem) => {
      void discussFeedItemInChat({ ...it, actionKind: 'do_it' });
    },
    [discussFeedItemInChat],
  );

  const handleGridDiscuss = useCallback(
    (it: FeedCuratedItem) => {
      void discussFeedItemInChat(it);
    },
    [discussFeedItemInChat],
  );

  const handleOpenContainer = useCallback(
    (url: string, title: string) => {
      openBrowserTab(url, title);
    },
    [openBrowserTab],
  );

  useEffect(() => {
    setPromptDraft(feedPreferences.prompt);
  }, [feedPreferences.prompt]);

  useEffect(() => {
    setTagDrafts(dynamicTags);
  }, [dynamicTags]);

  useEffect(() => {
    if (
      activeTopic !== '全部' &&
      activeTopic !== '__favorites__' &&
      !dynamicTags.some((t) => t.enabled && t.id === activeTopic)
    ) {
      setActiveTopic('全部');
    }
  }, [activeTopic, dynamicTags]);

  useEffect(() => {
    // Check the current store once on entry (including any startup fetch already
    // in flight) and guard against StrictMode re-invocation. An empty or offline
    // response must not trigger another request.
    if (initialLoadTriggeredRef.current) return;
    initialLoadTriggeredRef.current = true;
    const current = useWorkbenchStore.getState();
    if (!current.feedItems.length && !current.feedLoading && !current.feedError && isFeedFetchStale(current.feedFetchedAt)) {
      void current.loadFeed(false);
    }
  }, []);

  const favoriteCount = useMemo(
    () => feedItems.filter((item) => item.liked).length,
    [feedItems],
  );

  const visibleTopicTabs = useMemo(
    () => [
      { id: '全部', label: '为你推荐' },
      {
        id: '__favorites__',
        label:
          favoriteCount > 0
            ? `${t('feed.favoritesTab', 'Saved')} (${favoriteCount})`
            : t('feed.favoritesTab', 'Saved'),
      },
      ...dynamicTags
        .filter((t) => t.enabled)
        .map((t) => ({ id: t.id, label: t.label })),
    ],
    [dynamicTags, favoriteCount],
  );

  const filteredItems = useMemo(
    () =>
      activeTopic === '__favorites__'
        ? feedItems.filter((item) => item.liked)
        : filterFeedItemsByTopic(feedItems, activeTopic, dynamicTags),
    [feedItems, activeTopic, dynamicTags],
  );

  const handleAddDraftTag = () => {
    const label = newTagLabel.trim();
    if (!label) return;
    setTagDrafts((prev) =>
      addDynamicFeedTag(prev, {
        label,
        keywords: newTagKeywords.trim() || label,
      }),
    );
    setNewTagLabel('');
    setNewTagKeywords('');
  };

  const handleSaveTags = async (refresh: boolean) => {
    await saveFeedTopicTags(tagDrafts, { refresh });
    setEditingTagId(null);
    if (refresh) {
      setTagManagerOpen(false);
    }
  };

  return (
    <main
      ref={mainScrollRef}
      data-feed-theme={theme}
      data-feed-accent={palette.accentHex}
      style={{ colorScheme: theme }}
      className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden bg-[var(--dcc-canvas)] text-[var(--dcc-text)]"
    >
      <div
        className={`mx-auto min-h-full w-full ${
          isXLayout
            ? 'max-w-[656px] border-x border-[var(--dcc-divider)]'
            : 'max-w-[980px] px-4 py-5 sm:px-6'
        }`}
      >
        {/* Sticky Theme-Synced Header + Dynamic Topic Tabs */}
        <header
          style={{ backgroundColor: 'var(--dcc-feed-header-bg)' }}
          className={`sticky top-0 z-20 backdrop-blur-md ${
            isXLayout
              ? 'border-b border-[var(--dcc-divider)]'
              : 'mb-4 rounded-[14px] border border-[var(--dcc-divider)]'
          }`}
        >
          <div className="flex items-center justify-between gap-3 px-4 pb-2 pt-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h1 className="truncate text-[18px] font-bold tracking-[-0.02em] text-[var(--dcc-text)] sm:text-[20px]">
                动态 · Feed
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
                <Database size={10.5} className="text-[var(--dcc-muted)]" />
                <span>
                  {feedItems.length} 条{feedInheritedFromLegacy ? ' · 已继承历史' : feedFromCache ? ' · 已缓存' : ''}
                  {feedFreshCount > 0 ? ` · +${feedFreshCount} 新` : ''}
                </span>
              </span>
              {feedFetchedAt && (
                <span className="shrink-0 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                  {formatXRelativeTime(feedFetchedAt)}前更新
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {/* Layout Switcher */}
              <div className="inline-flex items-center rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-0.5 text-[11.5px]">
                <button
                  type="button"
                  onClick={() => void setFeedLayout('x')}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 transition-colors ${
                    isXLayout
                      ? 'bg-[var(--dcc-canvas)] font-semibold text-[var(--dcc-text)] shadow-sm'
                      : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  <List size={12.5} />
                  <span>X 资讯流</span>
                </button>
                <button
                  type="button"
                  onClick={() => void setFeedLayout('xiaohongshu')}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 transition-colors ${
                    !isXLayout
                      ? 'bg-[var(--dcc-canvas)] font-semibold text-[var(--dcc-text)] shadow-sm'
                      : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  <LayoutGrid size={12.5} />
                  <span className="hidden sm:inline">卡片瀑布</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => setRailView('settings')}
                title="在设置中配置动态流订阅（企微 / 微信 / 飞书 / 钉钉推送）"
                className="inline-flex h-[30px] items-center gap-1 rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
              >
                <Bell
                  size={12.5}
                  style={
                    subscriptions.enabled && subscriptions.channelIds.length > 0
                      ? { color: palette.accentHex }
                      : undefined
                  }
                />
                <span className="hidden sm:inline">
                  {subscriptions.enabled && subscriptions.channelIds.length > 0
                    ? `订阅 (${subscriptions.channelIds.length})`
                    : '订阅'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void loadFeed(true)}
                disabled={feedLoading}
                title="实时刷新 GitHub · PyPI · Hacker News（增量合并，保留历史缓存）"
                className="grid h-[30px] w-[30px] place-items-center rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] disabled:opacity-50"
              >
                <RefreshCw size={13.5} className={feedLoading ? 'animate-spin' : ''} />
              </button>

              <button
                type="button"
                onClick={() => setCuratorOpen((v) => !v)}
                title="自定义热点算法提示词"
                className={`grid h-[30px] w-[30px] place-items-center rounded-full border transition-colors ${
                  curatorOpen
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)]'
                    : 'border-[var(--dcc-divider)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]'
                }`}
              >
                <SlidersHorizontal size={13.5} />
              </button>
            </div>
          </div>

          {/* Dynamic Customizable Topic Tabs + Tag Editor Trigger */}
          <div className="flex items-center gap-2 pr-2">
            <nav className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto select-none">
              {visibleTopicTabs.map((tab) => {
                const active = activeTopic === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTopic(tab.id)}
                    className={`relative shrink-0 whitespace-nowrap px-3 py-2.5 text-center text-[13px] transition-colors hover:bg-[var(--dcc-hover)] ${
                      active
                        ? 'font-bold text-[var(--dcc-text)]'
                        : 'font-medium text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]'
                    }`}
                  >
                    <span>{tab.label}</span>
                    {active && (
                      <span
                        style={{ backgroundColor: palette.accentHex }}
                        className="absolute bottom-0 left-1/2 h-[3.5px] w-[44px] -translate-x-1/2 rounded-full"
                      />
                    )}
                  </button>
                );
              })}
            </nav>

            <button
              type="button"
              onClick={() => setTagManagerOpen((v) => !v)}
              title="动态添加、编辑或删除主题标签"
              className={`inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-[11px] transition-colors ${
                tagManagerOpen
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-ink-btn)] font-medium text-[var(--dcc-ink-btn-fg)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <Tag size={11} />
              <span>管理标签</span>
            </button>
          </div>
        </header>

        {/* Dynamic Topic Tags Editor Panel */}
        {tagManagerOpen && (
          <div
            data-feed-tag-manager="true"
            className="space-y-3 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] p-4 text-[12px]"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="font-semibold text-[var(--dcc-text)]">
                自定义动态主题标签（支持随时新增、重命名、修改关键词并实时拉取）
              </div>
              <button
                type="button"
                onClick={() => setTagManagerOpen(false)}
                className="rounded p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <X size={13.5} />
              </button>
            </div>

            <div className="space-y-2">
              {tagDrafts.map((tag) => {
                const isEditing = editingTagId === tag.id;
                return (
                  <div
                    key={tag.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2"
                  >
                    {isEditing ? (
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <input
                          value={tag.label}
                          onChange={(e) =>
                            setTagDrafts((prev) =>
                              updateDynamicFeedTag(prev, tag.id, { label: e.target.value }),
                            )
                          }
                          placeholder="标签显示名称"
                          className="h-[28px] w-[140px] rounded-md border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2 text-[12px] text-[var(--dcc-text)]"
                        />
                        <input
                          value={tag.keywords.join(', ')}
                          onChange={(e) =>
                            setTagDrafts((prev) =>
                              updateDynamicFeedTag(prev, tag.id, { keywords: e.target.value }),
                            )
                          }
                          placeholder="匹配与检索关键词（逗号分隔）"
                          className="h-[28px] min-w-[180px] flex-1 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 font-mono-tabular text-[11px] text-[var(--dcc-text)]"
                        />
                        <button
                          type="button"
                          onClick={() => setEditingTagId(null)}
                          className="inline-flex h-[26px] items-center gap-1 rounded-md border border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] px-2 text-[11px] text-[var(--dcc-text)]"
                        >
                          <Check size={11.5} />
                          <span>完成</span>
                        </button>
                      </div>
                    ) : (
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={tag.enabled}
                          onChange={(e) =>
                            setTagDrafts((prev) =>
                              updateDynamicFeedTag(prev, tag.id, { enabled: e.target.checked }),
                            )
                          }
                          className="h-3.5 w-3.5 accent-[var(--dcc-feed-accent)]"
                        />
                        <span
                          className={`truncate font-medium ${
                            tag.enabled
                              ? 'text-[var(--dcc-text)]'
                              : 'text-[var(--dcc-muted)] line-through'
                          }`}
                        >
                          {tag.label}
                        </span>
                        <span className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                          [{tag.keywords.slice(0, 5).join(', ')}]
                        </span>
                      </div>
                    )}

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setEditingTagId(isEditing ? null : tag.id)}
                        title="编辑标签名称与关键词"
                        className="rounded p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                      >
                        <Pencil size={12.5} />
                      </button>
                      <button
                        type="button"
                        disabled={tagDrafts.length <= 1}
                        onClick={() =>
                          setTagDrafts((prev) => removeDynamicFeedTag(prev, tag.id))
                        }
                        title="删除标签"
                        className="rounded p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-error)] disabled:opacity-35"
                      >
                        <Trash2 size={12.5} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Add New Dynamic Tag */}
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={newTagLabel}
                onChange={(e) => setNewTagLabel(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddDraftTag();
                  }
                }}
                placeholder="新增标签名（如：3DGS 渲染 / UE5 PCG）"
                className="h-[32px] w-[200px] rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[12px] text-[var(--dcc-text)]"
              />
              <input
                value={newTagKeywords}
                onChange={(e) => setNewTagKeywords(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddDraftTag();
                  }
                }}
                placeholder="检索关键词（逗号分隔，如：gaussian, splatting, 3dgs）"
                className="h-[32px] min-w-[200px] flex-1 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 font-mono-tabular text-[11px] text-[var(--dcc-text)]"
              />
              <button
                type="button"
                onClick={handleAddDraftTag}
                disabled={!newTagLabel.trim()}
                className="inline-flex h-[32px] items-center gap-1 rounded-[8px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3 text-[11.5px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)] disabled:opacity-45"
              >
                <Plus size={12.5} />
                <span>添加标签</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={() => void resetFeedTopicTags()}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <RotateCcw size={11.5} />
                <span>恢复默认标签</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleSaveTags(false)}
                  className="h-[30px] shrink-0 whitespace-nowrap rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-3 text-[11.5px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                >
                  仅保存标签
                </button>
                <button
                  type="button"
                  disabled={feedLoading}
                  onClick={() => void handleSaveTags(true)}
                  className="inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-3.5 text-[11.5px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  <RefreshCw size={11.5} className={feedLoading ? 'animate-spin' : ''} />
                  <span>保存并立即拉取</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Expandable Prompt-Driven Feed Curator Panel */}
        {curatorOpen && (
          <div className="border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] p-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[12.5px] font-semibold text-[var(--dcc-text)]">
                自定义信息流编排提示词（实时检索 GitHub · PyPI · Hacker News）
              </span>
              <button
                type="button"
                onClick={() => setCuratorOpen(false)}
                className="rounded p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <X size={13.5} />
              </button>
            </div>

            <textarea
              rows={3}
              value={promptDraft}
              onChange={(e) => setPromptDraft(e.target.value)}
              placeholder="输入你想关注的技术领域、DCC 软件、开源生态或资讯偏好…"
              className="w-full rounded-[10px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-3 text-[13px] leading-relaxed text-[var(--dcc-text)] outline-none focus:border-[var(--dcc-border-strong)]"
            />

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5 text-[11px] text-[var(--dcc-muted)]">
                {[
                  'Houdini Vellum 破碎与 USD 资产流转',
                  'Blender / Maya MCP 智能体插件与 Rust 工具链',
                  'UE5 PCG 场景生成与实时渲染最新开源项目',
                ].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setPromptDraft(preset)}
                    className="rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2.5 py-0.5 hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                  >
                    {preset}
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={feedLoading || !promptDraft.trim()}
                onClick={() => {
                  void refreshFeedWithPrompt(promptDraft.trim());
                  setCuratorOpen(false);
                }}
                className="inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <RefreshCw size={12} className={feedLoading ? 'animate-spin' : ''} />
                <span>重排信息流</span>
              </button>
            </div>
          </div>
        )}

        {/* Feed Status Notice (when stale cache is shown after failed or unsupported check) */}
        {(feedUnavailable || feedError) && filteredItems.length > 0 && (
          <div
            data-feed-status={feedUnavailable ? 'unavailable' : 'error'}
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-4 py-2.5 text-[12px] text-[var(--dcc-secondary)]"
          >
            <span className="min-w-0 flex-1">
              {feedError === 'feed_sources_disabled' ? t('feed.sourcesDisabled') : feedUnavailable
                ? t(
                    'feed.unavailableBanner',
                    'Curated live feed requires the native desktop app or a supported HTTP feed endpoint. Showing cached items.',
                  )
                : t(
                    'feed.errorBanner',
                    'Refresh failed. Showing cached items from the last successful fetch.',
                  )}
            </span>
            <button
              type="button"
              disabled={feedLoading}
              onClick={() => void loadFeed(true)}
              className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)] disabled:opacity-50"
            >
              <RefreshCw size={11} className={feedLoading ? 'animate-spin' : ''} />
              <span>{t('feed.retry', 'Retry')}</span>
            </button>
          </div>
        )}

        {/* Feed Stream Body */}
        {feedLoading && filteredItems.length === 0 ? (
          <div className="py-16 text-center text-[13.5px] text-[var(--dcc-muted)]">
            正在根据动态标签与提示词实时聚合最新技术与 DCC 热点…
          </div>
        ) : filteredItems.length === 0 ? (
          <div
            data-feed-status={
              activeTopic !== '__favorites__' && feedUnavailable
                ? 'unavailable'
                : activeTopic !== '__favorites__' && feedError
                  ? 'error'
                  : 'empty'
            }
            className="space-y-3 py-16 text-center text-[13.5px] text-[var(--dcc-muted)]"
          >
            <div>
              {activeTopic === '__favorites__'
                ? t(
                    'feed.emptyFavorites',
                    'No saved items yet. Click the bookmark icon on any card to save it and sync to Agent memory.',
                  )
                : feedError === 'feed_sources_disabled'
                  ? t('feed.sourcesDisabled')
                  : feedUnavailable
                    ? t(
                      'feed.unavailableEmpty',
                      'Curated live feed is unavailable over Mobile HTTP. Open this panel in the native desktop app or connect a supported authenticated feed endpoint.',
                    )
                  : feedError
                    ? t(
                        'feed.errorEmpty',
                        'Failed to load feed. Check the connection and try refreshing again.',
                      )
                    : t(
                        'feed.emptyTopic',
                        'No matching items for this topic. Refresh to fetch live updates or adjust your topic tags.',
                      )}
            </div>
            {activeTopic !== '__favorites__' && (
              <button
                type="button"
                disabled={feedLoading}
                onClick={() => void loadFeed(true)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)] disabled:opacity-50"
              >
                <RefreshCw size={12.5} className={feedLoading ? 'animate-spin' : ''} />
                <span>
                  {feedUnavailable || feedError
                    ? t('feed.retry', 'Retry')
                    : t('feed.fetchNow', 'Fetch Live Now')}
                </span>
              </button>
            )}
          </div>
        ) : (
          <div className={isXLayout ? 'pb-12' : 'pt-3 pb-12'}>
            <AgentProgressiveFeed
              items={filteredItems}
              getKey={(item) => item.id}
              layout={isXLayout ? 'stream' : 'masonry'}
              cacheKey={`${cacheKey}:${isXLayout ? 'stream' : 'masonry'}:${activeTopic}`}
              scrollContainerRef={mainScrollRef}
              initialBatchSize={24}
              batchSize={24}
              minColumnWidth={270}
              maxColumns={3}
              revalidating={feedLoading && filteredItems.length > 0}
              estimateItemHeight={(item) =>
                isXLayout
                  ? item.coverImageUrl
                    ? 360
                    : 210
                  : item.coverImageUrl
                    ? 330
                    : 225
              }
              labels={{
                loadMore: '加载更多',
                loadingMore: '正在加载…',
                showingCount: (visible, total) => `已显示 ${visible} / ${total}`,
                freshBanner: (count) => `↑ 有 ${count} 条新动态`,
                revalidating: '正在后台更新…',
              }}
              renderItem={(item) =>
                isXLayout ? (
                  <XTimelinePost
                    item={item}
                    agentName={agentName}
                    theme={theme}
                    onLike={handleLikeItem}
                    onDiscuss={handleDiscussItem}
                    onDoIt={handleDoItItem}
                    onOpenContainer={handleOpenContainer}
                    onContextLink={handleContextLink}
                  />
                ) : (
                  <RedNoteGridCard
                    item={item}
                    agentName={agentName}
                    theme={theme}
                    onLike={handleLikeItem}
                    onDiscuss={handleGridDiscuss}
                    onOpenExternal={handleOpenContainer}
                    onContextLink={handleContextLink}
                  />
                )
              }
            />
          </div>
        )}
      </div>

      <FloatingLinkContextMenu
        menu={ctxMenu}
        onClose={() => setCtxMenu(null)}
        onOpenInContainer={(url, label) => openBrowserTab(url, label)}
      />
    </main>
  );
}
