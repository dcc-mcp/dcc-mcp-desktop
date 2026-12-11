import {
  Children,
  isValidElement,
  memo,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  Box,
  CalendarCheck2,
  Check,
  Copy,
  Crosshair,
  Download,
  ExternalLink,
  FileCode2,
  Film,
  FolderOpen,
  GitPullRequest,
  ImagePlus,
  Info,
  Layers,
  Lightbulb,
  Maximize2,
  MessageSquare,
  PanelRightOpen,
  Play,
  Plug,
  Scan,
  Sparkles,
  Sun,
  WrapText,
} from 'lucide-react';
import { useOverlayOcclusion } from '../lib/useOverlayOcclusion';
import {
  embeddedBrowserAction,
  LIVE_BRIDGE_HTTP,
  openExternalUrl,
} from '../api/workbenchCommands';
import { parseRichRefUri } from '../lib/richRefs';
import { useSmoothStreamedText } from '../hooks/useSmoothStreamedText';
import { useThrottledStreamingValue } from '../hooks/useThrottledStreamingValue';
import { useWorkbenchStore } from '../stores/useWorkbenchStore';
import {
  AgUiInteractiveCard,
  DocumentPreviewCard,
  type AgUiBlockPayload,
} from './AgUiWidgets';
import { DccBrandLogo } from './DccBrandLogo';

export interface RichMarkdownProps {
  content: string;
  variant?: 'assistant' | 'user';
  streaming?: boolean;
  onOpenFile?: (filePath: string) => void;
  onOpenWebLink?: (url: string, label?: string) => void;
  onDccDeepLink?: (uri: string) => void;
  onZoomImage?: (imageUrl: string) => void;
  onPinImageToBrowser?: (imageUrl: string, title?: string) => void;
  onQuoteImageToChat?: (imageUrl: string, label?: string) => void;
  onSelectAgUiChoice?: (value: string, mode?: 'send' | 'draft') => void;
}

export interface LinkContextMenuState {
  x: number;
  y: number;
  url: string;
  label: string;
}

export function FloatingLinkContextMenu({
  menu,
  onClose,
  onOpenInContainer,
}: {
  menu: LinkContextMenuState | null;
  onClose: () => void;
  onOpenInContainer?: (url: string, label?: string) => void;
}) {
  // Temporarily occlude native WebView2 child surfaces so the floating menu
  // never renders underneath or collides with the embedded browser pane.
  useOverlayOcclusion(Boolean(menu));

  useEffect(() => {
    if (!menu) return;
    const dismiss = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('click', dismiss);
    window.addEventListener('contextmenu', dismiss);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', dismiss);
      window.removeEventListener('contextmenu', dismiss);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  const left = Math.min(menu.x, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 230);
  const top = Math.min(menu.y, (typeof window !== 'undefined' ? window.innerHeight : 800) - 140);

  return (
    <div
      style={{ left, top, boxShadow: 'var(--dcc-shadow-pop)' }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      className="fixed z-50 w-[216px] rounded-[11px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1 text-[12.5px] text-[var(--dcc-text)] select-none"
    >
      {onOpenInContainer && (
        <button
          type="button"
          onClick={() => {
            onOpenInContainer(menu.url, menu.label);
            onClose();
          }}
          className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left hover:bg-[var(--dcc-hover)]"
        >
          <PanelRightOpen size={13.5} className="shrink-0 text-[var(--dcc-secondary)]" />
          <span>在右侧内置容器中打开</span>
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          void openExternalUrl(menu.url);
          onClose();
        }}
        className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left hover:bg-[var(--dcc-hover)]"
      >
        <ExternalLink size={13.5} className="shrink-0 text-[var(--dcc-secondary)]" />
        <span>在系统外部浏览器中打开</span>
      </button>
      <div className="my-1 h-[1px] bg-[var(--dcc-divider)]" />
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard.writeText(menu.url).catch(() => undefined);
          onClose();
        }}
        className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left hover:bg-[var(--dcc-hover)]"
      >
        <Copy size={13.5} className="shrink-0 text-[var(--dcc-secondary)]" />
        <span>复制链接地址</span>
      </button>
    </div>
  );
}

export function resolvePreviewableMediaUrl(
  rawSrc: string,
): { url: string; kind: 'image' | 'video' } | null {
  const trimmed = rawSrc.trim().replace(/^file:\/\/\/?/i, '');
  if (!trimmed) return null;

  if (/^data:image\//i.test(trimmed)) {
    return { url: trimmed, kind: 'image' };
  }
  if (/^https?:\/\/.+\.(mp4|webm|mov)(\?.*)?$/i.test(trimmed)) {
    return { url: trimmed, kind: 'video' };
  }
  if (/^https?:\/\/.+\.(png|jpe?g|webp|gif|svg)(\?.*)?$/i.test(trimmed)) {
    return { url: trimmed, kind: 'image' };
  }
  if (/^https?:\/\/127\.0\.0\.1:17475\/api\/(?:media|image-preview)\?/i.test(trimmed)) {
    const isVid = /\.(mp4|webm|mov)(?:$|&)/i.test(decodeURIComponent(trimmed));
    return { url: trimmed, kind: isVid ? 'video' : 'image' };
  }
  if (/^[a-zA-Z]:[/\\].+\.(mp4|webm|mov)$/i.test(trimmed)) {
    const normalized = trimmed.replace(/\\/g, '/');
    if (normalized.toLowerCase().startsWith('p:/tmp/dcc_buddy_e2e/')) {
      const base = normalized.split('/').pop()!;
      return {
        url: `${LIVE_BRIDGE_HTTP}/artifacts/${encodeURIComponent(base)}`,
        kind: 'video',
      };
    }
    return {
      url: `${LIVE_BRIDGE_HTTP}/api/media?path=${encodeURIComponent(normalized)}`,
      kind: 'video',
    };
  }
  if (/^[a-zA-Z]:[/\\].+\.(png|jpe?g|webp|gif|svg)$/i.test(trimmed)) {
    const normalized = trimmed.replace(/\\/g, '/');
    if (normalized.toLowerCase().startsWith('p:/tmp/dcc_buddy_e2e/')) {
      const base = normalized.split('/').pop()!;
      return {
        url: `${LIVE_BRIDGE_HTTP}/artifacts/${encodeURIComponent(base)}`,
        kind: 'image',
      };
    }
    return {
      url: `${LIVE_BRIDGE_HTTP}/api/media?path=${encodeURIComponent(normalized)}`,
      kind: 'image',
    };
  }
  if (/^\/artifacts\/.+\.(mp4|webm|mov)(\?.*)?$/i.test(trimmed)) {
    return { url: `${LIVE_BRIDGE_HTTP}${trimmed}`, kind: 'video' };
  }
  if (/^\/artifacts\/.+\.(png|jpe?g|webp|gif|svg)(\?.*)?$/i.test(trimmed)) {
    return { url: `${LIVE_BRIDGE_HTTP}${trimmed}`, kind: 'image' };
  }
  return null;
}

export function resolvePreviewableImageUrl(rawSrc: string): string | null {
  const media = resolvePreviewableMediaUrl(rawSrc);
  return media?.kind === 'image' ? media.url : null;
}

function parseDccUriMeta(uri: string): { dcc: string; target: string } {
  const body = uri.replace(/^dcc:\/\//i, '').split('?')[0];
  const segs = body.split('/').filter(Boolean);
  const dcc = segs[0] || 'maya';
  const target = decodeURIComponent(segs.slice(2).join('/') || segs[1] || '');
  return { dcc, target };
}

function stripLeadingSlopEmoji(label: string): string {
  return label.replace(/^[\s🎯🩺✅✨🚀🔍📌⚡]+/u, '').trim();
}

function formatCompactDisplayUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./, '');
    const segs = parsed.pathname.split('/').filter(Boolean);
    if (segs.length === 0) return host;
    if (segs.length <= 2 && parsed.pathname.length <= 34) {
      return `${host}/${segs.join('/')}`;
    }
    const first = segs[0];
    const last = segs[segs.length - 1];
    return `${host}/${first}/…/${last}`;
  } catch {
    return rawUrl.length > 52 ? `${rawUrl.slice(0, 28)}…${rawUrl.slice(-18)}` : rawUrl;
  }
}

const SYNTAX_TOKEN_RE =
  /(\/\/[^\n]*|#[^\n]*)|("(?:\\.|[^"\\])*"(?:\s*:)?|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\s--?[a-zA-Z0-9][\w-]*)|(\b(?:import|from|def|class|return|async|await|if|elif|else|for|while|try|except|finally|with|as|True|False|None|const|let|var|function|export|interface|type|pub|fn|struct|enum|impl|match|use|mod|mut|echo|curl)\b)|(\b\d+(?:\.\d+)?\b)/g;

function renderHighlightedCodeLine(line: string): ReactNode[] {
  if (!line) return [''];
  const out: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  SYNTAX_TOKEN_RE.lastIndex = 0;
  while ((match = SYNTAX_TOKEN_RE.exec(line)) !== null) {
    if (match.index > lastIndex) {
      out.push(line.slice(lastIndex, match.index));
    }
    const [full, cmt, strOrKey, flag, kw, num] = match;
    const key = `${match.index}_${full.length}`;
    if (cmt) {
      out.push(
        <span key={key} style={{ color: 'var(--dcc-syn-cmt)' }}>
          {full}
        </span>,
      );
    } else if (strOrKey) {
      const isJsonKey = full.trimEnd().endsWith(':');
      out.push(
        <span
          key={key}
          style={{ color: isJsonKey ? 'var(--dcc-syn-key)' : 'var(--dcc-syn-str)' }}
        >
          {full}
        </span>,
      );
    } else if (flag) {
      out.push(
        <span key={key} style={{ color: 'var(--dcc-syn-flag)' }}>
          {full}
        </span>,
      );
    } else if (kw) {
      out.push(
        <span key={key} style={{ color: 'var(--dcc-syn-kw)', fontWeight: 500 }}>
          {full}
        </span>,
      );
    } else if (num) {
      out.push(
        <span key={key} style={{ color: 'var(--dcc-syn-num)' }}>
          {full}
        </span>,
      );
    } else {
      out.push(full);
    }
    lastIndex = match.index + full.length;
  }
  if (lastIndex < line.length) {
    out.push(line.slice(lastIndex));
  }
  return out;
}

function safeUrlTransform(url: string): string {
  const trimmed = (url || '').trim();
  if (
    /^(https?:|mailto:|dcc:|file:|web-el:|region:|skill:|mcp-app:|plugin:|\/artifacts\/|data:image\/|[a-zA-Z]:[/\\])/i.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  if (!trimmed.includes(':')) {
    return trimmed;
  }
  return '';
}

/**
 * Normalize custom DCC Buddy inline markers (`[TRIGGER_CARD ...]` and bare `dcc://...` outside code)
 * into clean CommonMark constructs before passing to the `react-markdown` + `remark-gfm` AST parser.
 */
function preprocessMarkdownForAst(raw: string): string {
  const segments = raw.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((seg) => {
      if (seg.startsWith('`')) return seg;
      // Strip any leaked raw XML tool_calls tags emitted by proxy models when offline
      let s = seg.replace(/<\/?tool_calls?(?::[a-zA-Z0-9_-]+)?[^>]*>/gi, ' ');
      s = s.replace(
        /\[TRIGGER_CARD\s+id="([^"]*)"\s+name="([^"]*)"(?:\s+schedule="([^"]*)")?(?:\s+expr="([^"]*)")?\]/gi,
        (_m, id, name, sched, expr) =>
          `\n\`\`\`trigger-card\n${JSON.stringify({ id, name, schedule: sched, expr })}\n\`\`\`\n`,
      );
      // Convert GitHub-style blockquote alerts (`> [!NOTE]\n> body`) into clean alert fences without literal `[!NOTE]`
      s = s.replace(
        /(?:^|\n)>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*\n((?:>[^\n]*(?:\n|$))+)/gi,
        (_m, kind, bodyLines) => {
          const cleanedBody = String(bodyLines)
            .split('\n')
            .map((l) => l.replace(/^>\s?/, ''))
            .join('\n')
            .trim();
          return `\n\`\`\`gfm-callout-${String(kind).toLowerCase()}\n${cleanedBody}\n\`\`\`\n`;
        },
      );
      // Wrap bare dcc:// URIs (only when they include a concrete target node!) into explicit Markdown links
      s = s.replace(/(^|[\s，。；：、])(dcc:\/\/[^\s)`'"<>]+)/gi, (full, lead, uri) => {
        const { dcc, target } = parseDccUriMeta(uri);
        if (!target) return full;
        const label = `${dcc} · ${target}`;
        return `${lead}[${label}](${uri})`;
      });
      return s;
    })
    .join('');
}

function InlineRenderEchoCard({
  src,
  caption,
  onZoomImage,
  onPinImageToBrowser,
  onQuoteImageToChat,
}: {
  src: string;
  caption?: string;
  onZoomImage?: (url: string) => void;
  onPinImageToBrowser?: (url: string, title?: string) => void;
  onQuoteImageToChat?: (url: string, label?: string) => void;
}) {
  const [failed, setFailed] = useState(false);

  const cleanName =
    decodeURIComponent(src.split('?')[0].split('/').pop() || '') || caption || 'viewport_render.png';
  const isGif = /\.gif(?:$|[?#])/i.test(src) || /\.gif$/i.test(cleanName);

  if (failed) {
    return (
      <span className="my-2 inline-flex items-center gap-2 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-1.5 text-[12px] text-[var(--dcc-secondary)]">
        <span className="truncate font-mono-tabular">{cleanName}</span>
        {onPinImageToBrowser && (
          <button
            type="button"
            onClick={() => onPinImageToBrowser(src, cleanName)}
            className="text-[var(--dcc-link)] hover:underline"
          >
            在右侧打开
          </button>
        )}
      </span>
    );
  }

  return (
    <span className="my-3 block overflow-hidden rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]">
      <span
        onClick={() => {
          if (onPinImageToBrowser) {
            onPinImageToBrowser(src, cleanName);
          } else {
            onZoomImage?.(src);
          }
        }}
        title="点击在右侧内置容器中打开高清视图"
        className="group/img relative flex max-h-[360px] cursor-pointer items-center justify-center overflow-hidden bg-[#111114] p-2"
      >
        {isGif && (
          <span className="pointer-events-none absolute left-3 top-3 z-10 rounded-full bg-black/70 px-2 py-0.5 font-mono-tabular text-[10px] font-semibold tracking-wider text-white">
            GIF · ANIMATED
          </span>
        )}
        <img
          src={src}
          alt={caption || cleanName}
          onError={() => setFailed(true)}
          className="max-h-[344px] w-auto max-w-full rounded-[9px] object-contain transition-transform duration-150 group-hover/img:scale-[1.008]"
        />
      </span>

      <span className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--dcc-divider)] px-3.5 py-1.5 text-[11.5px] text-[var(--dcc-muted)]">
        <span className="truncate font-mono-tabular text-[var(--dcc-secondary)]">
          {caption && caption !== cleanName ? `${caption} · ${cleanName}` : cleanName}
        </span>

        <span className="flex shrink-0 items-center gap-1">
          {onZoomImage && (
            <button
              type="button"
              onClick={() => onZoomImage(src)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <Maximize2 size={11} />
              <span>放大</span>
            </button>
          )}
          {onPinImageToBrowser && (
            <button
              type="button"
              onClick={() => onPinImageToBrowser(src, cleanName)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <PanelRightOpen size={11} />
              <span>右侧对比</span>
            </button>
          )}
          {onQuoteImageToChat && (
            <button
              type="button"
              onClick={() => onQuoteImageToChat(src, cleanName)}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--dcc-border-strong)] bg-[var(--dcc-hover)] px-2 py-0.5 text-[11px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
            >
              <ImagePlus size={11} />
              <span>引用微调</span>
            </button>
          )}
        </span>
      </span>
    </span>
  );
}

function InlineVideoEchoCard({
  src,
  caption,
  onPinToContainer,
}: {
  src: string;
  caption?: string;
  onPinToContainer?: (url: string, title?: string) => void;
}) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [hoverPreviewEnabled, setHoverPreviewEnabled] = useState(false);
  const [durationLabel, setDurationLabel] = useState<string>('');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cleanName =
    decodeURIComponent(src.split('?')[0].split('/').pop() || '') || caption || 'animation.mp4';

  return (
    <span
      onMouseEnter={() => {
        if (!hoverPreviewEnabled) return;
        const vid = videoRef.current;
        if (vid && vid.paused) {
          vid.muted = true;
          void vid.play().catch(() => undefined);
        }
      }}
      onMouseLeave={() => {
        if (!hoverPreviewEnabled) return;
        const vid = videoRef.current;
        if (vid && !vid.paused) {
          vid.pause();
        }
      }}
      className="group/vid my-3 block overflow-hidden rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] transition-colors hover:border-[var(--dcc-border-strong)]"
    >
      <span className="relative block aspect-video max-h-[380px] w-full overflow-hidden bg-[#0e0e11]">
        <span className="pointer-events-none absolute left-3 top-3 z-10 inline-flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-0.5 font-mono-tabular text-[10px] font-medium text-white/95">
          {isPlaying ? (
            <>
              <span className="dcc-pulse h-1.5 w-1.5 rounded-full bg-[#22c55e]" />
              <span>PLAYING</span>
            </>
          ) : (
            <>
              <Play size={9.5} fill="currentColor" />
              <span>MP4 · 点击播放</span>
            </>
          )}
        </span>

        {durationLabel && (
          <span className="pointer-events-none absolute right-3 top-3 z-10 rounded-full bg-black/70 px-2 py-0.5 font-mono-tabular text-[10px] text-white/90">
            {durationLabel}
          </span>
        )}

        <video
          ref={videoRef}
          src={src}
          controls
          playsInline
          preload="metadata"
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => setIsPlaying(false)}
          onLoadedMetadata={(e) => {
            const dur = e.currentTarget.duration;
            if (Number.isFinite(dur) && dur > 0) {
              const sec = Math.round(dur);
              setDurationLabel(
                `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`,
              );
            }
          }}
          className="h-full w-full object-contain"
        />
      </span>
      <span className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--dcc-divider)] px-3.5 py-1.5 text-[11.5px] text-[var(--dcc-muted)]">
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate font-mono-tabular text-[var(--dcc-secondary)]">
          <Film size={12} className="shrink-0" />
          <span className="truncate">
            {caption && caption !== cleanName ? `${caption} · ${cleanName}` : cleanName}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setHoverPreviewEnabled((v) => !v)}
            title="开启后鼠标移入自动静音预览"
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
              hoverPreviewEnabled
                ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                : 'border-transparent text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <span>{hoverPreviewEnabled ? '悬停预览: 开' : '悬停预览'}</span>
          </button>
          {onPinToContainer && (
            <button
              type="button"
              onClick={() => onPinToContainer(src, cleanName)}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
            >
              <PanelRightOpen size={11} />
              <span>右侧逐帧检视</span>
            </button>
          )}
          <a
            href={src}
            download={cleanName}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <Download size={11} />
            <span>下载</span>
          </a>
        </span>
      </span>
    </span>
  );
}

function DccObjectToken({
  uri,
  label,
  onDccDeepLink,
}: {
  uri: string;
  label: string;
  onDccDeepLink?: (uri: string) => void;
}) {
  const { dcc, target } = parseDccUriMeta(uri);
  const cleaned = stripLeadingSlopEmoji(label) || target || uri;
  return (
    <button
      type="button"
      onClick={() => onDccDeepLink?.(uri)}
      title={`在 ${dcc.toUpperCase()} 中定位并高亮选中 ${target || cleaned}`}
      className="mx-0.5 inline-flex items-center gap-1.5 rounded-[7px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2 py-0.5 align-baseline font-mono-tabular text-[12px] font-medium leading-[1.45] text-[var(--dcc-text)] transition-colors hover:bg-[var(--dcc-active)]"
    >
      <DccBrandLogo dccApp={dcc} size={12.5} />
      <span>{cleaned}</span>
      <Crosshair size={10.5} className="text-[var(--dcc-muted)]" />
    </button>
  );
}

function CodeBlockCard({
  lang,
  code,
  streaming = false,
  onSelectAgUiChoice,
  onOpenFile,
  onOpenWebLink,
}: {
  lang: string;
  code: string;
  streaming?: boolean;
  onSelectAgUiChoice?: (value: string, mode?: 'send' | 'draft') => void;
  onOpenFile?: (filePath: string) => void;
  onOpenWebLink?: (url: string, label?: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [wrapLines, setWrapLines] = useState(true);
  const lowLang = lang.toLowerCase();
  const displayCode = useThrottledStreamingValue(code, streaming, 160);
  const lines = useMemo(() => displayCode.split('\n'), [displayCode]);
  const showLineNumbers = lines.length >= 4;

  if (lowLang.startsWith('gfm-callout-')) {
    const kind = lowLang.replace('gfm-callout-', '').toUpperCase();
    const Icon =
      kind === 'WARNING' || kind === 'CAUTION'
        ? AlertTriangle
        : kind === 'TIP'
          ? Lightbulb
          : Info;
    return (
      <div className="my-3 rounded-[11px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-pane)] px-3.5 py-2.5 text-[13.5px] leading-[1.65] text-[var(--dcc-secondary)]">
        <div className="mb-1 flex items-center gap-1.5 font-mono-tabular text-[11px] font-semibold uppercase tracking-wide text-[var(--dcc-text)]">
          <Icon size={13} />
          <span>{kind}</span>
        </div>
        <div className="whitespace-pre-wrap">{code}</div>
      </div>
    );
  }

  const isExplicitAgUiFence =
    lowLang === 'a2ui' ||
    lowLang === 'ag-ui' ||
    lowLang === 'agui' ||
    lowLang === 'ui-choices';
  const isJsonAgUiFence =
    (lowLang === 'json' || lowLang === '') &&
    /^\s*\{[\s\S]*"type"\s*:\s*"(?:a2ui\.|ag-ui\.|agui\.|choices"|file-card"|changed-files")/i.test(
      code,
    );

  if (isExplicitAgUiFence || isJsonAgUiFence) {
    try {
      const parsed = JSON.parse(code) as AgUiBlockPayload & {
        name?: string;
        path?: string;
        preview?: string;
        sizeBytes?: number;
      };
      const cleanType = (parsed.type || '').replace(/^(?:a2ui|ag-ui|agui)[.:/_-]/i, '');
      if (cleanType === 'file-card' && parsed.path) {
        return (
          <DocumentPreviewCard
            name={parsed.name || parsed.path.split(/[/\\]/).pop() || parsed.path}
            path={parsed.path}
            previewText={parsed.preview}
            sizeBytes={parsed.sizeBytes}
            onOpen={(fp) => onOpenFile?.(fp)}
          />
        );
      }
      return (
        <AgUiInteractiveCard
          spec={parsed}
          onSelectChoice={onSelectAgUiChoice}
          onOpenFile={onOpenFile}
          onOpenWebLink={onOpenWebLink}
        />
      );
    } catch {
      // Fall through to standard code fence if JSON is still streaming
    }
  }

  if (lang === 'trigger-card') {
    try {
      const meta = JSON.parse(code) as {
        id?: string;
        name?: string;
        schedule?: string;
        expr?: string;
      };
      return (
        <div className="my-2.5 flex items-center justify-between gap-3 rounded-[10px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3.5 py-2.5 text-[12.5px]">
          <div className="flex min-w-0 items-center gap-2.5">
            <CalendarCheck2 size={15} className="shrink-0 text-[var(--dcc-secondary)]" />
            <div className="min-w-0">
              <div className="truncate font-medium text-[var(--dcc-text)]">
                {meta.name || '定时触发器'}
              </div>
              <div className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                {meta.schedule || meta.expr}
              </div>
            </div>
          </div>
          <span className="shrink-0 rounded-full bg-[var(--dcc-hover)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
            已启用
          </span>
        </div>
      );
    } catch {
      // Fall through to standard code fence
    }
  }

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="my-3 overflow-hidden rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-code-block)]">
      <div className="flex items-center justify-between border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3.5 py-1.5 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
        <span className="uppercase tracking-wider">{lang || 'text'}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setWrapLines((v) => !v)}
            title="切换代码自动换行"
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors ${
              wrapLines
                ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <WrapText size={11.5} />
            <span className="hidden sm:inline">换行</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        </div>
      </div>
      <pre
        className={`m-0 overflow-x-auto px-3.5 py-3 font-mono-tabular text-[12.5px] leading-[1.64] text-[var(--dcc-text)] ${
          wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
        }`}
      >
        <code>
          {lines.map((ln, idx) => (
            <span key={idx} className="block">
              {showLineNumbers && (
                <span className="mr-3 inline-block w-5 text-right text-[11px] text-[var(--dcc-subtle)] select-none">
                  {idx + 1}
                </span>
              )}
              {renderHighlightedCodeLine(ln)}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}

function flattenChildrenText(children: ReactNode): string {
  const parts: string[] = [];
  Children.forEach(children, (child) => {
    if (typeof child === 'string' || typeof child === 'number') {
      parts.push(String(child));
    } else if (isValidElement<{ children?: ReactNode }>(child) && child.props.children) {
      parts.push(flattenChildrenText(child.props.children));
    }
  });
  return parts.join('');
}

export const RichMarkdown = memo(function RichMarkdown(props: RichMarkdownProps) {
  const {
    content,
    variant = 'assistant',
    streaming = false,
    onOpenFile,
    onOpenWebLink,
    onDccDeepLink,
    onZoomImage,
    onPinImageToBrowser,
    onQuoteImageToChat,
    onSelectAgUiChoice,
  } = props;

  const smoothContent = useSmoothStreamedText(content || '', streaming);
  const deferredContent = useDeferredValue(smoothContent);
  const renderContent = streaming ? deferredContent : content;
  const streamingRef = useRef(streaming);
  streamingRef.current = streaming;

  // Keep callback handlers in a mutable ref so `components` inside `useMemo(..., [])` NEVER changes reference
  // across parent re-renders — preventing ReactMarkdown from unmounting/remounting `<video>` and `<img>` cards!
  const cbRef = useRef({
    onOpenFile,
    onOpenWebLink,
    onDccDeepLink,
    onZoomImage,
    onPinImageToBrowser,
    onQuoteImageToChat,
    onSelectAgUiChoice,
  });
  cbRef.current = {
    onOpenFile,
    onOpenWebLink,
    onDccDeepLink,
    onZoomImage,
    onPinImageToBrowser,
    onQuoteImageToChat,
    onSelectAgUiChoice,
  };

  const [ctxMenu, setCtxMenu] = useState<LinkContextMenuState | null>(null);

  const normalizedContent = useMemo(
    () =>
      preprocessMarkdownForAst(
        (renderContent || '')
          .replace(/\[(?:AUTONOMY_DONE|AUTONOMY_TASK|MEMORY_REMEMBER):[^\]]*\]/gi, '')
          .replace(/^\s*\[HEARTBEAT_OK\]\s*$/gim, '')
          .trim(),
      ),
    [renderContent],
  );

  const autoEchoImages = useMemo(() => {
    if (!content) return [];
    const explicitMdImages = new Set<string>();
    const mdImgRegex = /!\[[^\]]*\]\(([^)]+)\)/g;
    let m: RegExpExecArray | null;
    while ((m = mdImgRegex.exec(content)) !== null) {
      const u = resolvePreviewableImageUrl(m[1]) || m[1];
      explicitMdImages.add(u.split('?')[0]);
    }
    const found: string[] = [];
    const pathMentionRegex =
      /(?:https?:\/\/127\.0\.0\.1:17475\/artifacts\/[^\s)`'"]+\.(?:png|jpe?g|webp)|[a-zA-Z]:[/\\][^\s)`'"]+\.(?:png|jpe?g|webp))/gi;
    let pm: RegExpExecArray | null;
    while ((pm = pathMentionRegex.exec(content)) !== null) {
      const resolved = resolvePreviewableImageUrl(pm[0]);
      if (resolved) {
        const baseKey = resolved.split('?')[0];
        if (!explicitMdImages.has(baseKey) && !found.some((x) => x.split('?')[0] === baseKey)) {
          found.push(`${resolved}${resolved.includes('?') ? '&' : '?'}echo=1`);
        }
      }
    }
    return found;
  }, [content]);

  const autoEchoVideos = useMemo(() => {
    if (!content) return [];
    // Collect any video URLs already rendered inline via `[label](video.mp4)` or `![alt](video.mp4)` so we never duplicate them!
    const inlineMdVideoSet = new Set<string>();
    const mdLinkRe = /!?\[[^\]]*\]\(([^)\s]+\.(?:mp4|webm|mov)(?:\?[^)\s]*)?)\)/gi;
    let ml: RegExpExecArray | null;
    while ((ml = mdLinkRe.exec(content)) !== null) {
      const r = resolvePreviewableMediaUrl(ml[1]);
      if (r) inlineMdVideoSet.add(r.url.split('?')[0]);
    }

    const found: string[] = [];
    const videoRegex =
      /(?:https?:\/\/[^\s)`'"]+\.(?:mp4|webm|mov)|[a-zA-Z]:[/\\][^\s)`'"]+\.(?:mp4|webm|mov)|\/artifacts\/[^\s)`'"]+\.(?:mp4|webm|mov))/gi;
    let vm: RegExpExecArray | null;
    while ((vm = videoRegex.exec(content)) !== null) {
      const resolved = resolvePreviewableMediaUrl(vm[0]);
      if (resolved && resolved.kind === 'video') {
        const baseKey = resolved.url.split('?')[0];
        if (
          !inlineMdVideoSet.has(baseKey) &&
          !found.some((x) => x.split('?')[0] === baseKey)
        ) {
          found.push(resolved.url);
        }
      }
    }
    return found;
  }, [content]);

  const components = useMemo<Components>(
    () => ({
      pre({ children }) {
        if (
          isValidElement<{ className?: string; children?: ReactNode }>(children) &&
          children.props
        ) {
          const cls = children.props.className || '';
          const langMatch = cls.match(/language-([\w-]+)/);
          const lang = langMatch ? langMatch[1] : '';
          const rawCode = flattenChildrenText(children.props.children).replace(/\n$/, '');
          return (
            <CodeBlockCard
              lang={lang}
              code={rawCode}
              streaming={streamingRef.current}
              onSelectAgUiChoice={(v, m) => cbRef.current.onSelectAgUiChoice?.(v, m)}
              onOpenFile={(fp) => cbRef.current.onOpenFile?.(fp)}
              onOpenWebLink={(u, l) => cbRef.current.onOpenWebLink?.(u, l)}
            />
          );
        }
        return <pre>{children}</pre>;
      },

      code({ className, children }) {
        const inner = flattenChildrenText(children);
        const isBlock = Boolean(className && className.includes('language-'));
        if (isBlock) {
          return <code className={className}>{children}</code>;
        }

        if (/^dcc:\/\//i.test(inner) && !/[<>]/.test(inner)) {
          const { target } = parseDccUriMeta(inner);
          if (target) {
            return (
              <DccObjectToken
                uri={inner}
                label={target}
                onDccDeepLink={(u) => cbRef.current.onDccDeepLink?.(u)}
              />
            );
          }
        }

        const mediaPreview = !/[<>]/.test(inner) ? resolvePreviewableMediaUrl(inner) : null;
        if (mediaPreview) {
          return (
            <button
              type="button"
              onClick={() => {
                if (cbRef.current.onPinImageToBrowser) {
                  cbRef.current.onPinImageToBrowser(
                    mediaPreview.url,
                    inner.split(/[/\\]/).pop() || inner,
                  );
                } else {
                  cbRef.current.onOpenFile?.(inner);
                }
              }}
              title="点击在右侧内置容器中打开预览"
              className="mx-0.5 inline-flex items-center gap-1 rounded-[5px] border border-[var(--dcc-divider)] bg-[var(--dcc-code-pill)] px-1.5 py-0.5 align-baseline font-mono-tabular text-[12.2px] leading-[1.45] text-[var(--dcc-link)] hover:underline"
            >
              {mediaPreview.kind === 'video' ? <Film size={10.5} /> : <PanelRightOpen size={10.5} />}
              <span>{inner}</span>
            </button>
          );
        }

        const trimmedInner = inner.trim();
        const is3dOrSceneExt =
          /\.(fbx|glb|gltf|obj|mtl|stl|ply|dae|3ds|usd|usda|usdc|usdz|abc|vdb|ma|mb|hip|hiplc|hipnc|blend|max|c4d|nk|kra|psd)$/i.test(
            trimmedInner,
          );
        const isHdrExt = /\.(exr|hdr)$/i.test(trimmedInner);
        const looksLikeFolder =
          !/[<>]/.test(trimmedInner) &&
          !/^https?:\/\//i.test(trimmedInner) &&
          (/^[a-zA-Z]:[/\\][^\s<>|"*?]+$/i.test(trimmedInner) ||
            (/^(?:\.{1,2}\/|\/|[a-zA-Z0-9_.-]+\/)[a-zA-Z0-9_./-]+\/$/.test(trimmedInner) &&
              trimmedInner.length >= 4)) &&
          !/\.[a-zA-Z0-9]{1,8}$/.test(trimmedInner.replace(/[/\\]+$/, ''));

        const looksLikeFile =
          !/[<>]/.test(trimmedInner) &&
          !/^https?:\/\//i.test(trimmedInner) &&
          (is3dOrSceneExt ||
            isHdrExt ||
            /\.(py|tsx?|jsx?|mjs|cjs|rs|toml|json|jsonl|xml|ya?ml|ini|cfg|md|mdx|txt|log|csv|tsv|pdf|docx?|css|html?|sh|ps1|bat|cpp|h|cs|mel|vex|png|jpe?g|webp|gif|svg|bmp|tga|tiff?|mp4|webm|mov|m4v|mp3|wav|flac|ogg|m4a)$/i.test(
              trimmedInner,
            ));

        if (looksLikeFile || looksLikeFolder) {
          const segments = trimmedInner.replace(/\\/g, '/').split('/').filter(Boolean);
          const compactLabel =
            trimmedInner.length > 44 && segments.length >= 3
              ? `…/${segments.slice(-2).join('/')}`
              : inner;
          return (
            <button
              type="button"
              onClick={() => cbRef.current.onOpenFile?.(trimmedInner)}
              title={`${trimmedInner}\n${
                is3dOrSceneExt
                  ? '点击在右侧内置 3D 视口中交互预览模型/工程资产'
                  : looksLikeFolder
                    ? '点击在右侧内置容器中浏览目录资产画廊'
                    : '点击在右侧内置容器中预览文件'
              }`}
              className="mx-0.5 inline-flex max-w-full items-center gap-1 rounded-[5px] border border-[var(--dcc-divider)] bg-[var(--dcc-code-pill)] px-1.5 py-0.5 align-baseline font-mono-tabular text-[12.2px] leading-[1.45] text-[var(--dcc-file-link)] transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-active)]"
            >
              {looksLikeFolder ? (
                <FolderOpen size={11} className="shrink-0 text-[#f59e0b]" />
              ) : is3dOrSceneExt ? (
                <Box size={11} className="shrink-0 text-[#38bdf8]" />
              ) : isHdrExt ? (
                <Sun size={11} className="shrink-0 text-[#f59e0b]" />
              ) : (
                <FileCode2 size={11} className="shrink-0 opacity-75" />
              )}
              <span className="truncate">{compactLabel}</span>
            </button>
          );
        }

        return (
          <code className="mx-[1.5px] rounded-[6px] border border-[var(--dcc-code-pill-border)] bg-[var(--dcc-code-pill)] px-[5.5px] py-[1px] font-mono-tabular text-[0.875em] font-medium text-[var(--dcc-text)]">
            {children}
          </code>
        );
      },

      a({ href, children }) {
        const cleanHref = (href || '').trim();
        const textLabel = flattenChildrenText(children);

        if (/^dcc:\/\//i.test(cleanHref) && !/[<>]/.test(cleanHref)) {
          const { target } = parseDccUriMeta(cleanHref);
          if (target) {
            return (
              <DccObjectToken
                uri={cleanHref}
                label={textLabel}
                onDccDeepLink={(u) => cbRef.current.onDccDeepLink?.(u)}
              />
            );
          }
        }

        // Canonical Rich Reference deep-link pills (`web-el://`, `region://`, `skill://`, `mcp-app://`, `plugin://`, `thread://`)
        const richRef = parseRichRefUri(cleanHref, textLabel);
        if (richRef) {
          const Icon =
            richRef.kind === 'web-el'
              ? Crosshair
              : richRef.kind === 'region'
                ? Scan
                : richRef.kind === 'skill'
                  ? Sparkles
                  : richRef.kind === 'mcp-app'
                    ? Layers
                    : richRef.kind === 'thread'
                      ? MessageSquare
                      : Plug;
          const badgePrefix =
            richRef.kind === 'skill'
              ? '$'
              : richRef.kind === 'plugin'
                ? '@'
                : richRef.kind === 'mcp-app'
                  ? 'app:'
                  : '';
          const handleRichRefClick = () => {
            if (richRef.kind === 'web-el' || richRef.kind === 'region') {
              if (richRef.url) {
                cbRef.current.onOpenWebLink?.(richRef.url, richRef.label);
              }
              if (richRef.kind === 'web-el' && richRef.selector) {
                window.setTimeout(() => {
                  void embeddedBrowserAction(`highlight:${richRef.selector}`);
                }, 450);
              }
              return;
            }
            if (richRef.kind === 'thread' && richRef.targetId) {
              const target = richRef.targetId;
              const store = useWorkbenchStore.getState();
              const findMatch = (threads: typeof store.threads) =>
                threads.find((t) => t.id === target || t.cuemeshSessionId === target);
              const existing = findMatch(store.threads);
              if (existing) {
                void store.selectThread(existing.id);
              } else {
                void store.refreshSessionsList().then(() => {
                  const refreshed = useWorkbenchStore.getState();
                  const found = findMatch(refreshed.threads);
                  if (found) {
                    void refreshed.selectThread(found.id);
                  }
                });
              }
              return;
            }
            if (richRef.kind === 'skill' || richRef.kind === 'mcp-app' || richRef.kind === 'plugin') {
              useWorkbenchStore.getState().setRailView('plugins');
              return;
            }
          };
          const tooltipParts = [
            richRef.url ? richRef.url : '',
            richRef.selector ? `selector: ${richRef.selector}` : '',
            richRef.rect
              ? `box: ${richRef.rect.width}×${richRef.rect.height} @ (${richRef.rect.x}, ${richRef.rect.y})`
              : '',
            richRef.targetId ? `${richRef.kind}: ${richRef.targetId}` : '',
          ].filter(Boolean);
          return (
            <button
              type="button"
              onClick={handleRichRefClick}
              title={tooltipParts.join('\n') || richRef.rawUri}
              className="mx-0.5 inline-flex max-w-full items-center gap-1 rounded-[6px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-code-pill)] px-2 py-0.5 align-baseline font-mono-tabular text-[11.8px] font-medium leading-[1.4] text-[var(--dcc-text)] transition-colors hover:border-[var(--dcc-focus-border)] hover:bg-[var(--dcc-active)]"
            >
              <Icon size={11} className="shrink-0 text-[var(--dcc-secondary)]" />
              <span className="min-w-0 truncate">
                {badgePrefix && !richRef.label.startsWith(badgePrefix) ? badgePrefix : ''}
                {richRef.label}
              </span>
            </button>
          );
        }

        // Render `.mp4`/`.webm`/`.mov` links directly as Calm User-Controlled Video Cards!
        const directVideo = resolvePreviewableMediaUrl(cleanHref);
        if (directVideo?.kind === 'video') {
          return (
            <InlineVideoEchoCard
              src={directVideo.url}
              caption={textLabel}
              onPinToContainer={(u, t) => cbRef.current.onPinImageToBrowser?.(u, t)}
            />
          );
        }

        // Render `.md`/`.docx`/`.pdf`/`.csv` document links (`[Hermes 培训大纲.md](...)`) as 图三 Document Preview Cards!
        if (
          cleanHref &&
          !/^https?:\/\/(?!127\.0\.0\.1|localhost)/i.test(cleanHref) &&
          /\.(md|mdx|docx?|pdf|csv|tsv)$/i.test(cleanHref.split('?')[0])
        ) {
          const cleanPath = cleanHref
            .replace(/^file:\/\/\/?/, '')
            .replace(/^https?:\/\/127\.0\.0\.1:17475\/artifacts\//i, 'P:/tmp/dcc_buddy_e2e/');
          const isCompactSheet = /\.(csv|tsv)$/i.test(cleanPath);
          return (
            <DocumentPreviewCard
              name={textLabel || cleanPath.split(/[/\\]/).pop() || cleanPath}
              path={cleanPath}
              compact={isCompactSheet}
              onOpen={(fp) => cbRef.current.onOpenFile?.(fp)}
            />
          );
        }

        if (cleanHref.startsWith('file://')) {
          const cleanPath = cleanHref.replace(/^file:\/\/\/?/, '');
          const media = resolvePreviewableMediaUrl(cleanPath);
          if (media) {
            return (
              <button
                type="button"
                onClick={() =>
                  cbRef.current.onPinImageToBrowser?.(
                    media.url,
                    textLabel || cleanPath.split('/').pop(),
                  )
                }
                className="mx-0.5 inline-flex items-center gap-1 rounded-[5px] bg-[var(--dcc-code-pill)] px-2 py-0.5 font-mono-tabular text-[12.2px] text-[var(--dcc-link)] hover:underline"
              >
                {media.kind === 'video' ? <Film size={10.5} /> : <PanelRightOpen size={10.5} />}
                <span>{children}</span>
              </button>
            );
          }
          return (
            <button
              type="button"
              onClick={() => cbRef.current.onOpenFile?.(cleanPath)}
              className="mx-0.5 inline-flex items-center gap-1 rounded-[5px] bg-[var(--dcc-code-pill)] px-2 py-0.5 font-mono-tabular text-[12.2px] text-[var(--dcc-file-link)] hover:underline"
            >
              <FileCode2 size={11} />
              <span>{children}</span>
            </button>
          );
        }

        // Relative or drive-letter code/scene file links in Markdown (`[RichMarkdown.tsx](src/components/RichMarkdown.tsx)`)
        if (cleanHref && !/^(https?:|mailto:|dcc:|#|javascript:)/i.test(cleanHref)) {
          return (
            <button
              type="button"
              onClick={() => cbRef.current.onOpenFile?.(cleanHref)}
              title="点击在右侧内置容器中打开文件"
              className="mx-0.5 inline-flex items-center gap-1 rounded-[5px] bg-[var(--dcc-code-pill)] px-2 py-0.5 font-mono-tabular text-[12.2px] text-[var(--dcc-file-link)] hover:underline"
            >
              <FileCode2 size={11} />
              <span>{children}</span>
            </button>
          );
        }

        // Codex-style GitHub PR / Issue inline chip (`https://github.com/owner/repo/pull/548`)
        const ghPrMatch = cleanHref.match(
          /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/(pull|issues)\/(\d+)/i,
        );
        if (ghPrMatch) {
          const [, , repoName, kindSeg, numStr] = ghPrMatch;
          const chipTitle =
            textLabel && !textLabel.startsWith('http')
              ? textLabel
              : `${repoName} #${numStr}`;
          return (
            <a
              href={cleanHref}
              target="_blank"
              rel="noreferrer"
              title={`左键在右侧内置容器中查看 ${kindSeg === 'pull' ? 'PR' : 'Issue'} #${numStr} · 右键在外部浏览器打开`}
              onClick={(e) => {
                if (
                  cbRef.current.onOpenWebLink &&
                  !e.ctrlKey &&
                  !e.metaKey &&
                  !e.shiftKey &&
                  e.button === 0
                ) {
                  e.preventDefault();
                  cbRef.current.onOpenWebLink(cleanHref, chipTitle);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setCtxMenu({
                  x: e.clientX,
                  y: e.clientY,
                  url: cleanHref,
                  label: chipTitle,
                });
              }}
              className="mx-0.5 inline-flex items-center gap-1 rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-code-pill)] px-1.5 py-0.5 align-baseline text-[12.5px] font-medium leading-[1.45] text-[var(--dcc-link)] transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-active)]"
            >
              <GitPullRequest size={11.5} className="shrink-0 text-[#22c55e]" />
              <span>{chipTitle}</span>
            </a>
          );
        }

        const isBareLongUrl =
          /^https?:\/\//i.test(cleanHref) &&
          (textLabel.trim() === cleanHref || textLabel.trim().startsWith('http')) &&
          textLabel.trim().length > 48;
        const displayNode = isBareLongUrl ? formatCompactDisplayUrl(cleanHref) : children;

        return (
          <a
            href={cleanHref}
            target="_blank"
            rel="noreferrer"
            title={`${cleanHref}\n左键在右侧内置容器打开 · 右键在外部浏览器打开或复制链接`}
            onClick={(e) => {
              if (
                cbRef.current.onOpenWebLink &&
                /^https?:\/\//i.test(cleanHref) &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.shiftKey &&
                e.button === 0
              ) {
                e.preventDefault();
                cbRef.current.onOpenWebLink(
                  cleanHref,
                  isBareLongUrl ? formatCompactDisplayUrl(cleanHref) : textLabel || cleanHref,
                );
              }
            }}
            onContextMenu={(e) => {
              if (/^https?:\/\//i.test(cleanHref)) {
                e.preventDefault();
                e.stopPropagation();
                setCtxMenu({
                  x: e.clientX,
                  y: e.clientY,
                  url: cleanHref,
                  label: textLabel || cleanHref,
                });
              }
            }}
            className="inline-flex max-w-full items-baseline gap-0.5 text-[var(--dcc-link)] underline decoration-current/30 underline-offset-[3px] transition-colors hover:decoration-current"
          >
            <span className={isBareLongUrl ? 'font-mono-tabular text-[0.92em]' : ''}>
              {displayNode}
            </span>
            {/^https?:\/\//i.test(cleanHref) && (
              <PanelRightOpen size={10.5} className="ml-0.5 inline shrink-0 self-center opacity-65" />
            )}
          </a>
        );
      },

      img({ src, alt }) {
        if (!src) return null;
        const media = resolvePreviewableMediaUrl(src);
        if (media?.kind === 'video') {
          return (
            <InlineVideoEchoCard
              src={media.url}
              caption={alt}
              onPinToContainer={(u, t) => cbRef.current.onPinImageToBrowser?.(u, t)}
            />
          );
        }
        const resolved = media?.url || src;
        return (
          <InlineRenderEchoCard
            src={resolved}
            caption={alt}
            onZoomImage={(u) => cbRef.current.onZoomImage?.(u)}
            onPinImageToBrowser={(u, t) => cbRef.current.onPinImageToBrowser?.(u, t)}
            onQuoteImageToChat={(u, l) => cbRef.current.onQuoteImageToChat?.(u, l)}
          />
        );
      },

      table({ children }) {
        return (
          <div className="my-3.5 w-full overflow-x-auto rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)]">
            <table className="w-full min-w-[320px] border-collapse text-left text-[13.5px] leading-[1.58]">
              {children}
            </table>
          </div>
        );
      },

      thead({ children }) {
        return (
          <thead className="border-b border-[var(--dcc-divider)] bg-[var(--dcc-table-head)] text-[12px] text-[var(--dcc-secondary)]">
            {children}
          </thead>
        );
      },

      tbody({ children }) {
        return <tbody className="divide-y divide-[var(--dcc-divider)]">{children}</tbody>;
      },

      tr({ children }) {
        return (
          <tr className="transition-colors even:bg-[var(--dcc-table-stripe)] hover:bg-[var(--dcc-hover)]">
            {children}
          </tr>
        );
      },

      th({ children, style }) {
        return (
          <th
            style={style}
            className="border-r border-[var(--dcc-divider)] px-3.5 py-2.5 font-semibold tracking-[-0.005em] text-[var(--dcc-secondary)] first:whitespace-nowrap last:border-r-0"
          >
            {children}
          </th>
        );
      },

      td({ children, style }) {
        const plain = flattenChildrenText(children).trim();
        const keepKeyCompact = plain.length > 0 && plain.length <= 20;
        return (
          <td
            style={style}
            className={`border-r border-[var(--dcc-divider)] px-3.5 py-2.5 align-top text-[var(--dcc-text)] first:font-medium last:border-r-0 ${
              keepKeyCompact ? 'first:whitespace-nowrap' : ''
            }`}
          >
            {children}
          </td>
        );
      },

      blockquote({ children }) {
        const rawText = flattenChildrenText(children).trim();
        const alertMatch = rawText.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i);
        if (alertMatch) {
          const kind = alertMatch[1].toUpperCase();
          const Icon =
            kind === 'WARNING' || kind === 'CAUTION'
              ? AlertTriangle
              : kind === 'TIP'
                ? Lightbulb
                : Info;
          return (
            <div className="my-3 rounded-[10px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3.5 py-2.5 text-[13.5px] text-[var(--dcc-secondary)]">
              <div className="mb-1 flex items-center gap-1.5 font-mono-tabular text-[11px] font-semibold uppercase tracking-wide text-[var(--dcc-text)]">
                <Icon size={13} />
                <span>{kind}</span>
              </div>
              <div>{children}</div>
            </div>
          );
        }
        return (
          <blockquote className="my-3 border-l-2 border-[var(--dcc-border-strong)] pl-3.5 text-[13.8px] text-[var(--dcc-secondary)]">
            {children}
          </blockquote>
        );
      },

      hr() {
        return <hr className="my-4 border-0 border-t border-[var(--dcc-divider)]" />;
      },

      input({ type, checked }) {
        if (type === 'checkbox') {
          return (
            <input
              type="checkbox"
              checked={Boolean(checked)}
              readOnly
              className="mt-1 h-3.5 w-3.5 shrink-0 rounded border-[var(--dcc-border-strong)] accent-[var(--dcc-text)]"
            />
          );
        }
        return null;
      },

      strong({ children }) {
        return <strong className="font-semibold text-[var(--dcc-text)]">{children}</strong>;
      },

      del({ children }) {
        return <del className="text-[var(--dcc-muted)] line-through">{children}</del>;
      },
    }),
    [],
  );

  if (!content) return null;

  return (
    <div className={`dcc-prose ${variant === 'user' ? 'dcc-prose-user' : ''}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={safeUrlTransform}
        components={components}
      >
        {normalizedContent}
      </ReactMarkdown>

      <FloatingLinkContextMenu
        menu={ctxMenu}
        onClose={() => setCtxMenu(null)}
        onOpenInContainer={onOpenWebLink}
      />

      {autoEchoVideos.length > 0 && (
        <div className="mt-3 space-y-2">
          {autoEchoVideos.map((vidUrl) => (
            <InlineVideoEchoCard
              key={vidUrl}
              src={vidUrl}
              caption="视口动画视频回显"
              onPinToContainer={onPinImageToBrowser}
            />
          ))}
        </div>
      )}

      {autoEchoImages.length > 0 && (
        <div className="mt-3 space-y-2">
          {autoEchoImages.map((imgUrl) => (
            <InlineRenderEchoCard
              key={imgUrl}
              src={imgUrl}
              caption="视口截图回显"
              onZoomImage={onZoomImage}
              onPinImageToBrowser={onPinImageToBrowser}
              onQuoteImageToChat={onQuoteImageToChat}
            />
          ))}
        </div>
      )}
    </div>
  );
});
