import { CardMarkdown } from './CardMarkdown';
import type { Root } from 'mdast';
import {
  Children,
  Fragment,
  isValidElement,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  CalendarCheck2,
  Check,
  Copy,
  Crosshair,
  Download,
  ExternalLink,
  FileCode2,
  Film,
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
  WrapText,
} from 'lucide-react';
import { useOverlayOcclusion } from '../lib/useOverlayOcclusion';
import {
  embeddedBrowserAction,
  LIVE_BRIDGE_HTTP,
  openExternalUrl,
  openPathInOs,
  revealPathInExplorer,
} from '../api/workbenchCommands';
import { normalizeWorkspaceMediaUrl } from '../platform/platformAdapter';
import { cuemeshClient } from '../api/cuemeshClient';
import {
  AgentActionLinkChip,
  AgentActionLinkMenu,
  AgentCommandConfirmDialog,
  DEFAULT_AGENT_LINK_REGISTRY,
  type AgentLinkContextAction,
  type AgentLinkHostCapabilities,
  type ParsedAgentActionLink,
} from '@auroraview/agent-ui/link-protocol';
import { AgentDiagramBlock } from '@auroraview/agent-ui/diagrams';
import { AgentFileArtifactCard } from '@auroraview/agent-ui/message-rich';
import { parseRichRefUri } from '../lib/richRefs';
import { parseFileReference, safeMarkdownUrlTransform } from '../lib/fileUri';
import {
  normalizeBareUrlsForMarkdown,
  sanitizeHyperlinkHref,
} from '../lib/markdownLinks';
import { computeClampedPointPosition } from './ui/AnchoredPopover';
import { FileReferenceChip } from './ui/WorkspacePrimitives';
import {
  completeStreamingInlineMarkdown,
  markdownParts,
  useMarkdownSnapshot,
} from './richMarkdownStream';
import { useWorkbenchStore } from '../stores/useWorkbenchStore';
import {
  AgUiInteractiveCard,
  DocumentPreviewCard,
  type AgUiBlockPayload,
} from './AgUiWidgets';
import { ConversationGallery } from './ConversationGallery';
import type { Picture } from '../vendor/conversation/images';
import { useTranslation } from 'react-i18next';
import { DccBrandLogo } from './DccBrandLogo';

export interface RichMarkdownProps {
  content: string;
  /** Only host-projected raster previews belong here. */
  pictures?: readonly Picture[];
  variant?: 'assistant' | 'user';
  streaming?: boolean;
  onOpenFile?: (filePath: string) => void;
  onOpenWebLink?: (url: string, label?: string) => void;
  onDccDeepLink?: (uri: string) => void;
  onZoomImage?: (imageUrl: string) => void;
  onPinImageToBrowser?: (imageUrl: string, title?: string) => void;
  onQuoteImageToChat?: (imageUrl: string, label?: string) => void;
  onSelectAgUiChoice?: (value: string, mode?: 'send' | 'draft') => void;
  onRunCommand?: (command: string, link: ParsedAgentActionLink) => void;
  onStartTeachingFlow?: (flowId: string, params?: Readonly<Record<string, string>>) => void;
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

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const { left, top } = computeClampedPointPosition(
    menu.x,
    menu.y,
    { width: 216, height: onOpenInContainer ? 136 : 98 },
    { width: vw, height: vh },
    8,
  );

  const panel = (
    <div
      style={{
        left,
        top,
        maxWidth: 'calc(100vw - 16px)',
        boxShadow: 'var(--dcc-shadow-pop)',
      }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      className="fixed z-[70] w-[216px] rounded-[11px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1 text-[12.5px] text-[var(--dcc-text)] select-none"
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

  return typeof document !== 'undefined' && document.body
    ? createPortal(panel, document.body)
    : panel;
}

export function resolvePreviewableMediaUrl(
  rawSrc: string,
): { url: string; kind: 'image' | 'video' } | null {
  const rawTrimmed = rawSrc.trim();
  if (!rawTrimmed) return null;

  if (/^data:image\//i.test(rawTrimmed)) {
    return { url: rawTrimmed, kind: 'image' };
  }
  if (/^https?:\/\/.+\.(mp4|webm|mov|m4v)(\?.*)?$/i.test(rawTrimmed)) {
    return { url: normalizeWorkspaceMediaUrl(rawTrimmed), kind: 'video' };
  }
  if (/^https?:\/\/.+\.(png|jpe?g|webp|gif|svg|bmp|avif)(\?.*)?$/i.test(rawTrimmed)) {
    return { url: normalizeWorkspaceMediaUrl(rawTrimmed), kind: 'image' };
  }
  if (/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/api\/(?:media|image-preview)(?:[/?#]|$)/i.test(rawTrimmed)) {
    const parsedUrl = new URL(rawTrimmed);
    const isVid = /\.(mp4|webm|mov|m4v)(?:$|&)/i.test(parsedUrl.searchParams.get('path') || rawTrimmed);
    return { url: normalizeWorkspaceMediaUrl(rawTrimmed), kind: isVid ? 'video' : 'image' };
  }
  if (/^\/api\/(?:media|image-preview)\?/i.test(rawTrimmed)) {
    const isVid = /\.(mp4|webm|mov|m4v)(?:$|&)/i.test(rawTrimmed);
    return { url: normalizeWorkspaceMediaUrl(`${LIVE_BRIDGE_HTTP}${rawTrimmed}`), kind: isVid ? 'video' : 'image' };
  }
  if (/^\/artifacts\/.+\.(mp4|webm|mov|m4v)(\?.*)?$/i.test(rawTrimmed)) {
    return { url: normalizeWorkspaceMediaUrl(`${LIVE_BRIDGE_HTTP}${rawTrimmed}`), kind: 'video' };
  }
  if (/^\/artifacts\/.+\.(png|jpe?g|webp|gif|svg|bmp|avif)(\?.*)?$/i.test(rawTrimmed)) {
    return { url: normalizeWorkspaceMediaUrl(`${LIVE_BRIDGE_HTTP}${rawTrimmed}`), kind: 'image' };
  }

  // Handle `file://`, `vscode://file/`, Windows `C:\...`, POSIX `/Users/...`, and trailing `:line`
  const parsed = parseFileReference(rawTrimmed);
  if (parsed && (parsed.mediaKind === 'image' || parsed.mediaKind === 'video') && parsed.isAbsolute) {
    const normalized = parsed.path;
    if (normalized.toLowerCase().startsWith('p:/tmp/dcc_buddy_e2e/')) {
      const base = normalized.split('/').pop()!;
      return {
        url: normalizeWorkspaceMediaUrl(`${LIVE_BRIDGE_HTTP}/artifacts/${encodeURIComponent(base)}`),
        kind: parsed.mediaKind,
      };
    }
    return {
      url: normalizeWorkspaceMediaUrl(`${LIVE_BRIDGE_HTTP}/api/media?path=${encodeURIComponent(normalized)}`),
      kind: parsed.mediaKind,
    };
  }
  return null;
}

export function resolvePreviewableImageUrl(rawSrc: string): string | null {
  const media = resolvePreviewableMediaUrl(rawSrc);
  return media?.kind === 'image' ? media.url : null;
}

function parseDccUriMeta(uri: string): { dcc: string; target: string | null } {
  const body = uri.replace(/^dcc:\/\//i, '').split('?')[0];
  const segs = body.split('/').filter(Boolean);
  const dcc = segs[0] || 'maya';
  try {
    const target = decodeURIComponent(segs.slice(2).join('/') || segs[1] || '');
    return { dcc, target };
  } catch {
    // A stream can stop in the middle of an encoded character.
    return { dcc, target: null };
  }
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
  return safeMarkdownUrlTransform(url);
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
      // Wrap bare dcc:// URIs (only when they include a concrete target node!) into explicit Markdown links
      s = s.replace(/(^|[\s，。；：、])(dcc:\/\/[^\s)`'"<>]+)/gi, (full, lead, uri) => {
        const { dcc, target } = parseDccUriMeta(uri);
        if (!target) return full;
        const label = `${dcc} · ${target}`;
        return `${lead}[${label}](${uri})`;
      });
      // Wrap bare HTTP(S) URLs in CommonMark autolinks so remark-gfm never swallows adjacent CJK punctuation or prose.
      s = normalizeBareUrlsForMarkdown(s);
      return s;
    })
    .join('');
}

function RenderGallery({ pictures, onZoomImage, onPinImageToBrowser, onQuoteImageToChat }: {
  pictures: readonly Picture[];
} & Pick<RichMarkdownProps, 'onZoomImage' | 'onPinImageToBrowser' | 'onQuoteImageToChat'>) {
  return <ConversationGallery pictures={pictures} actions={({ src, alt }) => <>
    {onZoomImage && !src.startsWith('data:') && <button type="button" onClick={() => onZoomImage(src)}>
      <Maximize2 size={12} />全屏
    </button>}
    {onPinImageToBrowser && <button type="button" onClick={() => onPinImageToBrowser(src, alt)}>
      <PanelRightOpen size={12} />右侧对比
    </button>}
    {onQuoteImageToChat && <button type="button" onClick={() => onQuoteImageToChat(src, alt)}>
      <ImagePlus size={12} />引用微调
    </button>}
  </>} />;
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
  const cleanName = src.split('?')[0].split('/').pop() || caption || 'animation.mp4';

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
          preload="none"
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
  onSelectAgUiChoice,
  onOpenFile,
  onOpenWebLink,
}: {
  lang: string;
  code: string;
  onSelectAgUiChoice?: (value: string, mode?: 'send' | 'draft') => void;
  onOpenFile?: (filePath: string) => void;
  onOpenWebLink?: (url: string, label?: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [wrapLines, setWrapLines] = useState(true);
  const lowLang = lang.toLowerCase();
  const lines = useMemo(() => code.split('\n'), [code]);
  const showLineNumbers = lines.length >= 4;

  if (lowLang === 'mermaid' && code.trim().length > 0) {
    return (
      <AgentDiagramBlock
        code={code}
        language="mermaid"
        onCopySource={(src) => {
          void navigator.clipboard.writeText(src).catch(() => undefined);
          useWorkbenchStore.getState().showToast('已复制流程图代码');
        }}
      />
    );
  }

  if (lowLang.startsWith('gfm-callout-')) {
    return <ChatAlert kind={lowLang.slice('gfm-callout-'.length).toUpperCase()}>
      <CardMarkdown text={code} />
    </ChatAlert>;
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

// Mark a parsed quote instead of turning its source into a code fence. This
// preserves the chat renderer's normal inline code, list and link handling.
function remarkChatAlerts() {
  return (root: Root) => {
    for (const quote of root.children) {
      if (quote.type !== 'blockquote') continue;
      const first = quote.children[0];
      if (first?.type !== 'paragraph') continue;
      const marker = first.children[0];
      if (marker?.type !== 'text') continue;
      const match = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)/i.exec(marker.value);
      if (!match) continue;
      marker.value = marker.value.slice(match[0].length);
      if (!marker.value) first.children.shift();
      if (!first.children.length) quote.children.shift();
      quote.data = { ...quote.data, hProperties: { 'data-alert': match[1].toUpperCase() } };
    }
  };
}

function ChatAlert({ kind, children }: { kind: string; children: ReactNode }) {
  const Icon = kind === 'WARNING' || kind === 'CAUTION' ? AlertTriangle : kind === 'TIP' ? Lightbulb : Info;
  return (
    <div className="my-3 min-w-0 rounded-[11px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-pane)] px-3.5 py-2.5 text-[13.5px] leading-[1.65] text-[var(--dcc-secondary)] [overflow-wrap:anywhere]">
      <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-[var(--dcc-text)]">
        <Icon size={13} aria-hidden />
        <span>{kind}</span>
      </div>
      {children}
    </div>
  );
}

// Keep the parser behind a memo boundary. Parent updates (including new callback
// identities) must not parse an unchanged snapshot or an already sealed part.
const MarkdownPart = memo(function MarkdownPart({ text, components }: {
  text: string;
  components: Components;
}) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm, remarkChatAlerts]} urlTransform={safeUrlTransform} components={components}>
      {text}
    </ReactMarkdown>
  );
});

export const RichMarkdown = memo(function RichMarkdown(props: RichMarkdownProps) {
  const {
    content,
    variant = 'assistant',
    streaming = false,
    pictures,
    onOpenWebLink,
    onZoomImage,
    onPinImageToBrowser,
    onQuoteImageToChat,
  } = props;

  const { t } = useTranslation();
  const openImageLabel = t('chat.openImage');
  const canOpenImage = Boolean(onZoomImage || onPinImageToBrowser);
  const renderContent = useMarkdownSnapshot(content || '', streaming);

  // Keep renderers stable across token updates so media and focus survive streaming.
  const cbRef = useRef(props);
  useLayoutEffect(() => { cbRef.current = props; }, [props]);

  const [ctxMenu, setCtxMenu] = useState<LinkContextMenuState | null>(null);
  const [actionMenu, setActionMenu] = useState<{
    x: number;
    y: number;
    link: ParsedAgentActionLink;
    actions: AgentLinkContextAction[];
  } | null>(null);
  const [confirmCmdLink, setConfirmCmdLink] = useState<ParsedAgentActionLink | null>(null);

  const linkHost = useMemo<AgentLinkHostCapabilities>(
    () => ({
      onOpenFile: (fp) => cbRef.current.onOpenFile?.(fp),
      onRevealFile: async (fp) => {
        try {
          await revealPathInExplorer(fp);
        } catch {
          useWorkbenchStore.getState().showToast('无法在资源管理器中定位该路径');
        }
      },
      onOpenFileExternal: async (fp) => {
        try {
          await openPathInOs(fp);
        } catch {
          useWorkbenchStore.getState().showToast('无法使用系统默认应用打开');
        }
      },
      onCopyPath: async (fp) => {
        await navigator.clipboard.writeText(fp).catch(() => undefined);
        useWorkbenchStore.getState().showToast('已复制路径');
      },
      onCopyFileContent: async (fp) => {
        try {
          const loaded = await cuemeshClient.readWorkspaceFile(fp);
          if (typeof loaded?.content === 'string') {
            await navigator.clipboard.writeText(loaded.content);
            useWorkbenchStore.getState().showToast('已复制文件内容');
          } else {
            useWorkbenchStore.getState().showToast('该文件不支持纯文本复制');
          }
        } catch {
          useWorkbenchStore.getState().showToast('读取文件内容失败');
        }
      },
      onExecuteCommand: (lnk) => {
        const cmd = lnk.command || lnk.target;
        if (cbRef.current.onRunCommand) {
          cbRef.current.onRunCommand(cmd, lnk);
          return;
        }
        if (cbRef.current.onSelectAgUiChoice) {
          cbRef.current.onSelectAgUiChoice(
            `请帮我执行以下命令并汇报结果：\n\`\`\`sh\n${cmd}\n\`\`\``,
            'send',
          );
          return;
        }
        void navigator.clipboard.writeText(cmd).catch(() => undefined);
        useWorkbenchStore.getState().showToast('已复制命令到剪贴板');
      },
      onSendCommandToAgent: (lnk) => {
        const cmd = lnk.command || lnk.target;
        if (cbRef.current.onSelectAgUiChoice) {
          cbRef.current.onSelectAgUiChoice(
            `请检查并在安全的前提下运行：\`${cmd}\``,
            'draft',
          );
        } else {
          void navigator.clipboard.writeText(cmd).catch(() => undefined);
          useWorkbenchStore.getState().showToast('已复制命令');
        }
      },
      onCopyCommand: async (cmd) => {
        await navigator.clipboard.writeText(cmd).catch(() => undefined);
        useWorkbenchStore.getState().showToast('已复制命令');
      },
      onOpenWebInApp: (url, lbl) => cbRef.current.onOpenWebLink?.(url, lbl),
      onOpenWebExternal: (url) => openExternalUrl(url),
      onDccAction: (lnk) => cbRef.current.onDccDeepLink?.(lnk.rawUri),
      onNavigateApp: (route) => {
        const key = route.split('/')[0]?.toLowerCase() || '';
        const store = useWorkbenchStore.getState();
        if (key === 'work' || key === 'tasks' || key === 'issues') store.setRailView('work');
        else if (key === 'feed') store.setRailView('feed');
        else if (key === 'files' || key === 'library') store.setRailView('files');
        else if (key === 'plugins') store.setRailView('plugins');
        else if (key === 'settings') store.setRailView('settings');
        else if (key === 'memory') store.setRailView('memory');
        else if (key === 'agents') store.setRailView('agents');
        else if (key === 'automations') store.setRailView('automations');
        else if (key === 'assay' || key === 'observability') store.setRailView('assay');
        else if (key === 'teaching' || key === 'teach') {
          window.dispatchEvent(
            new CustomEvent('dcc:start-teaching-flow', {
              detail: { flowId: route.split('/')[1] || 'workbench-tour' },
            }),
          );
        } else {
          store.setRailView('home');
        }
      },
      onOpenIssue: () => {
        useWorkbenchStore.getState().setRailView('work');
      },
      onStartTeaching: (flowId, params, lnk) => {
        if (cbRef.current.onStartTeachingFlow) {
          cbRef.current.onStartTeachingFlow(flowId, params);
        }
        window.dispatchEvent(
          new CustomEvent('dcc:start-teaching-flow', {
            detail: { flowId: flowId || 'workbench-tour', params, label: lnk.label },
          }),
        );
      },
      onQuoteToChat: (lnk) => {
        const quote = lnk.filePath ? `@${lnk.filePath} ` : `${lnk.rawUri} `;
        cbRef.current.onSelectAgUiChoice?.(quote, 'draft');
      },
      onCopyUri: async (uri) => {
        await navigator.clipboard.writeText(uri).catch(() => undefined);
        useWorkbenchStore.getState().showToast('已复制链接');
      },
    }),
    [],
  );

  const openFileActionMenu = useMemo(
    () => (e: React.MouseEvent, filePath: string, displayLabel: string) => {
      const parsed = DEFAULT_AGENT_LINK_REGISTRY.parse(
        /^[a-z][a-z0-9+.-]*:/i.test(filePath) ? filePath : `file:///${filePath.replace(/^\/+/, '')}`,
        displayLabel,
      );
      if (!parsed) return;
      const localizedActions: AgentLinkContextAction[] = [
        {
          id: 'open-file',
          label: '打开文件',
          group: 'primary',
          onSelect: () => linkHost.onOpenFile?.(filePath, parsed),
        },
        {
          id: 'reveal-file',
          label: '在资源管理器中打开',
          group: 'primary',
          onSelect: () => linkHost.onRevealFile?.(filePath, parsed),
        },
        {
          id: 'open-external',
          label: '用系统默认应用打开',
          group: 'primary',
          onSelect: () => linkHost.onOpenFileExternal?.(filePath, parsed),
        },
        {
          id: 'copy-path',
          label: '复制路径',
          group: 'secondary',
          onSelect: () => linkHost.onCopyPath?.(filePath, parsed),
        },
        {
          id: 'copy-content',
          label: '复制文件内容',
          group: 'secondary',
          onSelect: () => linkHost.onCopyFileContent?.(filePath, parsed),
        },
        {
          id: 'quote-chat',
          label: '引用到对话',
          group: 'secondary',
          onSelect: () => linkHost.onQuoteToChat?.(parsed),
        },
      ];
      e.preventDefault();
      e.stopPropagation();
      setActionMenu({ x: e.clientX, y: e.clientY, link: parsed, actions: localizedActions });
    },
    [linkHost],
  );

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

  // Completion flushes the text, but must not move cards to a different React parent.
  const parts = useMemo(() => {
    const split = markdownParts(normalizedContent);
    if (!streaming || split.length === 0) return split;
    const lastIdx = split.length - 1;
    const completedTail = completeStreamingInlineMarkdown(split[lastIdx]);
    if (completedTail === split[lastIdx]) return split;
    const next = split.slice();
    next[lastIdx] = completedTail;
    return next;
  }, [normalizedContent, streaming]);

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
        const parsedInlineFile = parseFileReference(trimmedInner);
        if (parsedInlineFile) {
          return (
            <FileReferenceChip
              fileRef={parsedInlineFile}
              onOpen={(cleanPath) => cbRef.current.onOpenFile?.(cleanPath)}
              onContextMenu={(e, ref) => openFileActionMenu(e, ref.path, ref.basename || ref.path)}
            />
          );
        }

        return (
          <code className="mx-[1.5px] rounded-[6px] border border-[var(--dcc-code-pill-border)] bg-[var(--dcc-code-pill)] px-[5.5px] py-[1px] font-mono-tabular text-[0.875em] font-medium text-[var(--dcc-text)]">
            {children}
          </code>
        );
      },

      a({ href, children }) {
        const cleanHref = sanitizeHyperlinkHref(href || '');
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
          if (target === null) return <span>{children}</span>;
        }

        // Extensible action-link protocols (`cmd://`, `exec://`, `app://`, `issue://`, `pr://`, `teach://`, and custom registered schemes)
        if (/^(?:cmd|exec|app|issue|pr|teach):/i.test(cleanHref) && !/[<>]/.test(cleanHref)) {
          return (
            <AgentActionLinkChip
              uri={cleanHref}
              label={textLabel || undefined}
              host={linkHost}
              onRequestConfirm={(lnk) => setConfirmCmdLink(lnk)}
              onOpenContextMenu={(e, lnk, actions) =>
                setActionMenu({ x: e.clientX, y: e.clientY, link: lnk, actions })
              }
            />
          );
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

        // Parse `file://`, `vscode://file/`, `cursor://file/`, local, and relative `:line` links cleanly
        const parsedLinkFile = parseFileReference(cleanHref);
        if (parsedLinkFile) {
          const media = resolvePreviewableMediaUrl(cleanHref);
          if (media) {
            return (
              <button
                type="button"
                onClick={() =>
                  cbRef.current.onPinImageToBrowser?.(
                    media.url,
                    textLabel || parsedLinkFile.basename,
                  )
                }
                title={`${parsedLinkFile.path}\n点击在右侧内置媒体容器中预览`}
                className="mx-0.5 inline-flex max-w-full items-center gap-1 rounded-[6px] border border-[var(--dcc-divider)] bg-[var(--dcc-code-pill)] px-2 py-0.5 font-mono-tabular text-[12.2px] text-[var(--dcc-link)] transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-active)]"
              >
                {media.kind === 'video' ? <Film size={10.5} className="shrink-0" /> : <PanelRightOpen size={10.5} className="shrink-0" />}
                <span className="min-w-0 truncate">{children}</span>
              </button>
            );
          }

          if (parsedLinkFile.mediaKind === 'document' && !parsedLinkFile.line) {
            const isSpreadsheetOrOffice = /\.(?:xlsx?|csv|tsv|pdf|docx?|pptx?)$/i.test(
              parsedLinkFile.ext,
            );
            if (isSpreadsheetOrOffice) {
              return (
                <AgentFileArtifactCard
                  name={textLabel || parsedLinkFile.basename}
                  path={parsedLinkFile.path}
                  openLabel="打开"
                  onOpen={(fp) => cbRef.current.onOpenFile?.(fp)}
                  onOpenMenu={(e, fp) =>
                    openFileActionMenu(e, fp, textLabel || parsedLinkFile.basename)
                  }
                />
              );
            }
            return (
              <DocumentPreviewCard
                name={textLabel || parsedLinkFile.basename}
                path={parsedLinkFile.path}
                onOpen={(fp) => cbRef.current.onOpenFile?.(fp)}
              />
            );
          }

          return (
            <FileReferenceChip
              fileRef={parsedLinkFile}
              titleOverride={
                !parsedLinkFile.line && !parsedLinkFile.isAbsolute && !parsedLinkFile.isEllipsisTruncated
                  ? '点击在右侧内置容器中打开文件'
                  : undefined
              }
              displayOverride={
                textLabel && textLabel !== cleanHref && !textLabel.endsWith(`:${parsedLinkFile.line ?? ''}`)
                  ? textLabel
                  : undefined
              }
              onOpen={(cleanPath) => cbRef.current.onOpenFile?.(cleanPath)}
              onContextMenu={(e, ref) =>
                openFileActionMenu(e, ref.path, textLabel || ref.basename || ref.path)
              }
            />
          );
        }

        // Render loopback `/artifacts/*.md|docx|pdf|csv` document links as Document Preview Cards.
        if (
          cleanHref &&
          /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/artifacts\//i.test(cleanHref) &&
          /\.(md|mdx|docx?|pdf|csv|tsv)$/i.test(cleanHref.split(/[?#]/)[0])
        ) {
          const cleanPath = cleanHref
            .split(/[?#]/)[0]
            .replace(/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/artifacts\//i, 'P:/tmp/dcc_buddy_e2e/');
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

        // Fallback relative links not matched by known extensions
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
          /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/(pull|issues)\/(\d+)(?:\/.*|[?#].*)?$/i,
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
              className="mx-0.5 inline-flex max-w-full min-w-0 items-center gap-1 rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-code-pill)] px-1.5 py-0.5 align-baseline text-[12.5px] font-medium leading-[1.45] text-[var(--dcc-link)] transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-active)]"
            >
              <GitPullRequest size={11.5} className="shrink-0 text-[#22c55e]" />
              <span className="truncate">{chipTitle}</span>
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
            className="inline break-words [overflow-wrap:anywhere] text-[var(--dcc-link)] underline decoration-current/30 underline-offset-[3px] transition-colors hover:decoration-current"
          >
            <span className={isBareLongUrl ? 'font-mono-tabular text-[0.92em]' : ''}>
              {displayNode}
            </span>
            {/^https?:\/\//i.test(cleanHref) && (
              <PanelRightOpen size={10.5} className="ml-0.5 inline-block -translate-y-[1px] align-middle opacity-65" />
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
        // An image path in Markdown is a link, never permission to read a file.
        // Keep explicit navigation separate from the host's published gallery.
        const label = alt || openImageLabel;
        if (!media || /^data:/i.test(src) || /\.svg(?:[?#]|$)/i.test(src)) return <span>{label}</span>;
        if (!canOpenImage) return <span>{label}</span>;
        return <button type="button" className="inline-flex max-w-full items-center gap-1 text-[var(--dcc-link)] hover:underline"
          title={openImageLabel} onClick={() => {
            if (cbRef.current.onZoomImage) cbRef.current.onZoomImage(media.url);
            else cbRef.current.onPinImageToBrowser?.(media.url, label);
          }}>
          <Maximize2 className="shrink-0" size={13} /><span className="truncate">{label}</span>
        </button>;
      },

      table({ children }) {
        return (
          <div className="my-3.5 w-full overflow-x-auto rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)]">
            <table className="w-full min-w-[460px] border-collapse text-left text-[13px] leading-[1.55]">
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

      blockquote({ children, node }) {
        const kind = node?.properties['data-alert'];
        if (typeof kind === 'string') return <ChatAlert kind={kind}>{children}</ChatAlert>;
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
    [openImageLabel, canOpenImage, linkHost, openFileActionMenu],
  );

  if (!content && !pictures?.length) return null;

  return (
    <div className={`dcc-prose ${variant === 'user' ? 'dcc-prose-user' : 'dc-prose'}`} aria-busy={streaming}>
      {parts.map((text, index) => (
        <Fragment key={index}>
          {index > 0 && '\n'}
          <MarkdownPart text={text} components={components} />
        </Fragment>
      ))}

      <FloatingLinkContextMenu
        menu={ctxMenu}
        onClose={() => setCtxMenu(null)}
        onOpenInContainer={onOpenWebLink}
      />

      {actionMenu && (
        <AgentActionLinkMenu
          open
          x={actionMenu.x}
          y={actionMenu.y}
          link={actionMenu.link}
          actions={actionMenu.actions}
          onClose={() => setActionMenu(null)}
        />
      )}

      {confirmCmdLink && (
        <AgentCommandConfirmDialog
          link={confirmCmdLink}
          labels={{
            title: '确认执行命令',
            cwdLabel: '工作目录',
            confirmRun: '确认执行',
            askAgent: '交给 Agent 执行',
            copyCommand: '复制命令',
            copied: '已复制',
            cancel: '取消',
          }}
          onConfirm={(lnk) => linkHost.onExecuteCommand?.(lnk)}
          onAskAgent={(lnk) => linkHost.onSendCommandToAgent?.(lnk)}
          onCopy={(cmd) => linkHost.onCopyCommand?.(cmd, confirmCmdLink)}
          onClose={() => setConfirmCmdLink(null)}
        />
      )}

      {Boolean(pictures?.length) && <RenderGallery pictures={pictures}
        onZoomImage={onZoomImage} onPinImageToBrowser={onPinImageToBrowser}
        onQuoteImageToChat={onQuoteImageToChat} />}
    </div>
  );
});
