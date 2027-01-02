import { CardMarkdown } from './CardMarkdown';
import type { Root, Parents, PhrasingContent } from 'mdast';
import {
  Children,
  createContext,
  useContext,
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
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ImageDownload } from './chat/ChatAttachments';
import remarkMath from 'remark-math';
import { AgentActivityList, AgentAttachmentCard, AgentDiffPreview, parseAgentActivityFences } from '@auroraview/agent-ui';
import { attachmentLimit, attachmentName, canOpenChatPathExternally, canPreviewChatFileRef, canPreviewChatHref, canPreviewChatLink } from '../lib/chatAttachments';
import { publicReceiptText } from './chat/activityTrace';
import { MathExpression, markOpenBlocks, safeWidget } from './chat/TranscriptBlocks';
import { FoldedOutput, longOutput } from './chat/FoldedOutput';
import { FitViewIcon } from '@auroraview/icons/ui';
import { ChatGlyph, LayersGlyph } from './ui/choiceIcons';
import {
  AlertTriangle,
  CalendarCheck2,
  Check,
  Copy,
  Crosshair,
  ExternalLink,
  FileCode2,
  Film,
  GitPullRequest,
  ImagePlus,
  Info,
  Lightbulb,
  PanelRightOpen,
  Plug,
  Scan,
  Sparkles,
  WrapText,
} from 'lucide-react';
import { useOverlayOcclusion } from '../lib/useOverlayOcclusion';
import { detectMediaKind } from '../lib/mediaPreview';
import {
  embeddedBrowserAction,
  LIVE_BRIDGE_HTTP,
  openExternalUrl,
  openPathInOs,
  revealPathInExplorer,
} from '../api/workbenchCommands';
import { isLoopbackHostname, normalizeWorkspaceMediaUrl } from '../platform/platformAdapter';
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
import { AGENT_A2UI_PROTOCOL, normalizeAgentA2UISurface } from '@auroraview/agent-ui/a2ui-model';
import { A2UISurface } from './a2ui/A2UISurface';
import {
  classifyMermaidSource,
  verifyRenderedMermaidBlock,
  type MermaidRenderStatus,
  type MermaidSurface,
} from '../lib/mermaidVerification';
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
  type AgUiBlockPayload,
} from './AgUiWidgets';
import { DocumentPreviewCard } from '../vendor/conversation/DocumentPreviewCard';
import { ConversationGallery, ImagePreviewGroup } from './ConversationGallery';
import type { Picture } from '../vendor/conversation/images';
import { useTranslation } from 'react-i18next';
import { blenderObjectLink } from '../lib/blenderObjectLink.mjs';
import { embeddedReader, LinkedReplyLink, type LinkedReply } from './LinkedReplyLink';
import { remarkLinkedReply, replyTarget } from './remarkLinkedReply';

export interface RichMarkdownProps {
  /** File references in an external transcript cannot authorize path access. */
  referenceOnlyFiles?: boolean;
  /** Stable host scope for editable A2UI fields. */
  actionScope?: string;
  content: string;
  linkedReply?: LinkedReply;
  /** Only host-projected raster previews belong here. */
  pictures?: readonly (Picture & { viewed?: boolean })[];
  variant?: 'assistant' | 'user';
  surface?: MermaidSurface;
  streaming?: boolean;
  onOpenFile?: (filePath: string, options?: { isDecodedPath?: boolean }) => void;
  onOpenWebLink?: (url: string, label?: string) => void;
  onDccDeepLink?: (uri: string) => void;
  onZoomImage?: (imageUrl: string) => void;
  onPinImageToBrowser?: (imageUrl: string, title?: string) => void;
  onQuoteImageToChat?: (imageUrl: string, label?: string) => void;
  onSelectAgUiChoice?: (value: string, mode?: 'send' | 'draft') => void;
  onSendAgUiChoice?: (value: string) => void;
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
  options?: { isDecodedPath?: boolean },
): { url: string; kind: 'image' | 'video' } | null {
  const rawTrimmed = rawSrc.trim();
  if (!rawTrimmed) return null;

  if (options?.isDecodedPath) {
    const normalized = rawTrimmed.replace(/\\/g, '/');
    const isAbsolute = /^[a-zA-Z]:\//.test(normalized) || normalized.startsWith('/');
    const kind = detectMediaKind(normalized, { isDecodedPath: true });
    if (isAbsolute && kind) {
      return {
        url: normalizeWorkspaceMediaUrl(`${LIVE_BRIDGE_HTTP}/api/media?path=${encodeURIComponent(normalized)}`),
        kind,
      };
    }
    return null;
  }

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
    if (/^file:/i.test(rawTrimmed) && !canPreviewChatLink(parsed)) return null;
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

/** Resolve an explicit image destination for a user-initiated preview only. */
export function linkedPicture(raw: unknown): Picture | null {
  if (typeof raw !== 'string' || !raw || raw.length > 4096) return null;
  let href = sanitizeHyperlinkHref(raw);
  let path: string;
  if (/^https?:\/\//i.test(href) || href.startsWith('/artifacts/') || href.startsWith('/api/')) {
    let url: URL;
    try { url = new URL(href, LIVE_BRIDGE_HTTP); } catch { return null; }
    if (url.username || url.password) return null;
    if (/^\/api\/(?:media|image-preview|v1\/files\/stream)$/.test(url.pathname)) {
      if (!isLoopbackHostname(url.hostname)) return null;
      const local = url.searchParams.get('path') ?? '';
      const file = parseFileReference(local);
      if (!file?.isAbsolute || !canPreviewChatFileRef(local, file.path)) return null;
      href = path = file.path;
    } else {
      if (href.startsWith('/artifacts/') && !url.pathname.startsWith('/artifacts/')) return null;
      path = url.pathname;
    }
  } else {
    const file = parseFileReference(href);
    if (!file?.isAbsolute || !canPreviewChatLink(file)) return null;
    path = file.path;
  }
  if (!/\.(?:png|jpe?g|webp|gif|bmp|avif)$/i.test(path)) return null;
  const src = resolvePreviewableImageUrl(href);
  return src ? { src, alt: attachmentName(path) } : null;
}

const INLINE_LINK_CONTAINERS = new Set(['strong', 'em', 'del']);

// Only inspect rendered inline links, never fenced code or link display text.
function linkedImages(node: ExtraProps['node']) {
  if (!node) return null;
  const pictures = new Map<string, Picture>();
  const visit = (children: NonNullable<ExtraProps['node']>['children']) => {
    for (const child of children) {
      if (pictures.size === attachmentLimit) break;
      if (child.type !== 'element') continue;
      if (INLINE_LINK_CONTAINERS.has(child.tagName)) {
        visit(child.children);
        continue;
      }
      const raw = child.tagName === 'img' ? child.properties.src
        : child.tagName === 'a' ? child.properties.href
        : child.tagName === 'code' && child.children[0]?.type === 'text' ? child.children[0].value : null;
      const picture = linkedPicture(raw);
      if (picture) pictures.set(picture.src, picture);
    }
  };
  visit(node.children);
  if (!pictures.size) return null;
  // A new link in a streaming update needs a new explicit expansion.
  return <ImagePreviewGroup key={JSON.stringify([...pictures.keys()])}
    pictures={[...pictures.values()]} source="linked" />;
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
 * Normalize custom DCC Buddy inline markers (`[TRIGGER_CARD ...]`)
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
    <ImageDownload src={src} name={alt} />
    {onZoomImage && !src.startsWith('data:') && <button type="button" onClick={() => onZoomImage(src)}>
      <FitViewIcon decorative size={12} />全屏
    </button>}
    {onPinImageToBrowser && <button type="button" onClick={() => onPinImageToBrowser(src, alt)}>
      <PanelRightOpen size={12} />右侧对比
    </button>}
    {onQuoteImageToChat && <button type="button" onClick={() => onQuoteImageToChat(src, alt)}>
      <ImagePlus size={12} />引用微调
    </button>}
  </>} />;
}

// Link only prose nodes. Decoded names must never be reparsed as Markdown.
function remarkSceneLinks({ pending, embedded, reply }: { pending: boolean; embedded: boolean; reply?: LinkedReply }) {
  if (reply) return remarkLinkedReply(reply);
  return (tree: Root) => {
    if (embedded) return;
    function visit(parent: Parents) {
      if (parent.type === 'link' || parent.type === 'linkReference') return;
      const nodes = parent.children;
      for (let i = nodes.length - 1; i >= 0; i--) {
        const node = nodes[i];
        if ('children' in node) visit(node);
        if (node.type !== 'text' || !/dcc:\/\//i.test(node.value)) continue;
        const parts: PhrasingContent[] = [];
        let cursor = 0;
        for (const match of node.value.matchAll(/(?:^|[\s，。；：、（])(dcc:\/\/[^\s)\x60'"<>，。；：、！？）】]+)/gi)) {
          const uri = match[1];
          const end = match.index + match[0].length;
          if (pending && /^dcc:\/\/blender\//i.test(uri) && end === node.value.length && node.position?.end.offset === tree.position?.end.offset) continue;
          const { target } = parseDccUriMeta(uri);
          if (!target) continue;
          parts.push({ type: 'text', value: node.value.slice(cursor, end - uri.length) });
          parts.push({ type: 'link', url: uri, children: [{ type: 'text', value: target }] });
          cursor = end;
        }
        if (cursor) {
          parts.push({ type: 'text', value: node.value.slice(cursor) });
          nodes.splice(i, 1, ...parts);
        }
      }
    }
    visit(tree);
  };
}

type SceneActions = Pick<RichMarkdownProps, 'onDccDeepLink' | 'onOpenFile'>;
const SceneActionContext = createContext<SceneActions>({});

function MarkdownDocumentCard({ label, path, onMenu }: {
  label: string;
  path: string;
  onMenu?: (event: React.MouseEvent, path: string, name: string) => void;
}) {
  const { onOpenFile } = useContext(SceneActionContext);
  const name = !label || label === path || parseFileReference(label)?.isAbsolute
    ? attachmentName(path) : label;
  const card = <DocumentPreviewCard name={name} path={path}
    onOpen={onOpenFile ? () => onOpenFile(path) : undefined} />;
  if (!onMenu) return card;
  return <div className="contents" onContextMenu={onOpenFile ? event => onMenu(event, path, name) : undefined}>
    {card}
  </div>;
}

function ChatFileCard({ path, name, sizeBytes }: { path: string; name?: string; sizeBytes?: number }) {
  const { t } = useTranslation();
  const { onOpenFile } = useContext(SceneActionContext);
  const file = parseFileReference(path);
  const supported = file && canPreviewChatFileRef(path, file.path);
  const basename = attachmentName(file?.basename || path);
  return <AgentAttachmentCard compact
    attachment={{
      id: basename, name: supported && typeof name === 'string' ? attachmentName(name) : basename,
      typeLabel: supported ? file.ext : t('chat.attachments.unavailable'),
      sizeBytes: Number.isSafeInteger(sizeBytes) && sizeBytes >= 0 ? sizeBytes : undefined,
    }}
    openLabel={t('chat.attachments.open')}
    onOpen={supported && onOpenFile ? () => onOpenFile(file.path) : undefined} />;
}

function SceneLink({ title, label, action, destination, menu }: {
  action: keyof SceneActions;
  destination: string;
  title: string;
  label: string;
  menu?: React.MouseEventHandler<HTMLAnchorElement>;
}) {
  const dispatch = useContext(SceneActionContext)[action];
  if (!dispatch) return <span>{label}</span>;
  const open = () => dispatch(destination);
  // Keep local references out of WebView navigation, downloads and external handlers.
  return (
    <a role="link" tabIndex={0} title={title} onClick={open} onContextMenu={menu}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.repeat) {
          event.preventDefault();
          open();
        }
      }}
      className="cursor-pointer text-[var(--dcc-link)] underline decoration-1 underline-offset-2 [overflow-wrap:anywhere] hover:decoration-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-focus)]"
    >{label}</a>
  );
}

function CodeBlockCard({
  lang,
  code,
  incomplete,
  foldCode,
  surface = 'chat',
  onSelectAgUiChoice,
  onSendAgUiChoice,
  actionScope,
  onOpenFile,
  onOpenWebLink,
}: {
  lang: string;
  code: string;
  incomplete: boolean;
  foldCode: boolean;
  surface?: MermaidSurface;
  onSelectAgUiChoice?: (value: string, mode?: 'send' | 'draft') => void;
  onSendAgUiChoice?: (value: string) => void;
  actionScope?: string;
  onOpenFile?: (filePath: string, options?: { isDecodedPath?: boolean }) => void;
  onOpenWebLink?: (url: string, label?: string) => void;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [wrapLines, setWrapLines] = useState(true);
  const mermaidRef = useRef<HTMLDivElement | null>(null);
  const [diagramExpanded, setDiagramExpanded] = useState(false);
  const theme = useWorkbenchStore((s) => s.theme);
  const lowLang = lang.toLowerCase();
  const lines = useMemo(() => code.split('\n'), [code]);
  const showLineNumbers = lines.length >= 4;
  const mermaidClassification = useMemo(
    () => (lowLang === 'mermaid' ? classifyMermaidSource(code) : null),
    [lowLang, code],
  );
  const [mermaidStatus, setMermaidStatus] = useState<MermaidRenderStatus>(() => {
    if (!mermaidClassification) return 'pending';
    return mermaidClassification.status === 'ok' ? 'pending' : mermaidClassification.status;
  });
  useOverlayOcclusion(diagramExpanded && mermaidClassification?.status === 'ok');

  useEffect(() => {
    if (lowLang !== 'mermaid' || !mermaidClassification) return undefined;
    if (mermaidClassification.status !== 'ok') {
      setMermaidStatus(mermaidClassification.status);
      return undefined;
    }
    const check = () => {
      setDiagramExpanded(Boolean(mermaidRef.current?.querySelector('.av-diagram-lightbox')));
      const result = verifyRenderedMermaidBlock(mermaidRef.current, code, theme, surface);
      setMermaidStatus(result.status);
    };
    check();
    const timer = window.setTimeout(check, 250);
    const node = mermaidRef.current;
    const observer = node && typeof MutationObserver !== 'undefined' ? new MutationObserver(check) : null;
    if (node) observer?.observe(node, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ['data-diagram-kind', 'data-view-mode', 'data-diagram-error'],
    });
    return () => {
      window.clearTimeout(timer);
      observer?.disconnect();
    };
  }, [lowLang, code, theme, surface, mermaidClassification]);

  if (lowLang === 'mcp-app' || lowLang === 'mcp_app') {
    // A Markdown fence is not a trusted resource or an authorized sandbox.
    return <AgentAttachmentCard compact attachment={{ id: 'mcp-app', name: 'MCP App',
      typeLabel: t('chat.attachments.unavailable') }} />;
  }
  if (!incomplete && (lowLang === 'diff' || lowLang === 'patch') && /^@@ /m.test(code)) {
    return <AgentDiffPreview activity={{ kind: 'diff', status: 'pending', patch: code }}
      labels={{ pending: t('chat.activity.preview'), copyDiff: t('chat.copyReply'), copied: t('chat.copied') }} />;
  }
  const activityFence = /^auroraview-(?:tool|command|diff|activity|activities)$/.test(lowLang);
  if (!incomplete && lowLang.startsWith('auroraview-')) {
    const { activities, content } = parseAgentActivityFences(['```' + lowLang, code, '```'].join('\n'));
    if (!content && activities.length === 1) {
      const item = activities[0];
      const activity = item.kind === 'diff' ? { ...item, path: item.path && attachmentName(item.path) }
        : item.kind === 'tool' ? { ...item, name: publicReceiptText(item.name) || t('chat.activity.tool'), input: undefined,
            output: publicReceiptText(item.output), error: publicReceiptText(item.error) }
        : { ...item, command: publicReceiptText(item.command)?.split(/\s/, 1)[0] || t('chat.activity.command'), cwd: undefined,
            output: publicReceiptText(item.output), error: publicReceiptText(item.error) };
      return <AgentActivityList activities={[activity]} />;
    }
  }

  // A partial or invalid activity payload can contain private arguments and log grants.
  if (activityFence) return <span role="status">{t('chat.attachments.unavailable')}</span>;

  if (!incomplete && lowLang === 'mermaid' && code.trim().length > 0) {
    return (
      <div
        ref={mermaidRef}
        data-mermaid-block=""
        data-mermaid-status={mermaidStatus}
        data-mermaid-theme={theme}
        data-mermaid-surface={surface}
        data-mermaid-type={mermaidClassification?.diagramType ?? 'unknown'}
      >
        {(mermaidStatus === 'unsupported' || mermaidStatus === 'parse_error') && (
          <p role="status" className="mb-2 break-words text-xs leading-5 text-[var(--dcc-secondary)]">
            {t(mermaidStatus === 'unsupported' ? 'diagramStatus.unsupported' : 'diagramStatus.parseError')}
          </p>
        )}
        <AgentDiagramBlock
          code={code}
          language="mermaid"
          onCopySource={(src) => {
            void navigator.clipboard.writeText(src).catch(() => undefined);
            useWorkbenchStore.getState().showToast('已复制流程图代码');
          }}
        />
      </div>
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

  const fileWidget = /"type"\s*:\s*"(?:[\w.-]+\.)?(?:file-card|changed-files)"/i.test(code);
  if (!incomplete && (isExplicitAgUiFence || isJsonAgUiFence)) {
    try {
      const parsed = JSON.parse(code) as AgUiBlockPayload & {
        name?: string;
        path?: string;
        preview?: string;
        sizeBytes?: number;
      };
      // A complete, explicitly marked document can draft a response. It cannot execute a prompt or load a URL.
      if (lowLang === 'a2ui') {
        const document = normalizeAgentA2UISurface(parsed);
        if (document) return <A2UISurface scopeKey={actionScope ?? (surface ?? 'chat') + ':message'} surface={document} disabled={!onSelectAgUiChoice}
          onAction={onSelectAgUiChoice && (({ surfaceId, action, revision, componentId }) => {
            onSelectAgUiChoice(JSON.stringify({
              type: 'a2ui.action', protocol: AGENT_A2UI_PROTOCOL, surface_id: surfaceId,
              component_id: componentId, revision, action,
            }), 'draft');
          })} />;
      }
      const cleanType = (parsed.type || '').replace(/^(?:a2ui|ag-ui|agui)[.:/_-]/i, '');
      if (cleanType === 'file-card' && typeof parsed.path === 'string') {
        return <ChatFileCard path={parsed.path} name={parsed.name} sizeBytes={parsed.sizeBytes} />;
      }
      if (safeWidget(parsed, cleanType)) return (
        <AgUiInteractiveCard key={JSON.stringify([actionScope ?? surface, code])} spec={parsed}
          onDraftIntent={onSelectAgUiChoice && (intent => onSelectAgUiChoice(intent.text, 'draft'))}
          onSend={onSendAgUiChoice}
          onOpenFile={onOpenFile} onOpenWebLink={onOpenWebLink} />
      );
    } catch {
      // Fall through to standard code fence if JSON is still streaming
    }
  }

  if ((isExplicitAgUiFence || isJsonAgUiFence) && fileWidget) {
    return <span role="status">{t('chat.attachments.unavailable')}</span>;
  }

  if (!incomplete && lang === 'trigger-card') {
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

  const renderCode = (wrap: boolean) => (
    <pre
      className={`m-0 overflow-x-auto px-3.5 py-3 font-mono-tabular text-[12.5px] leading-[1.64] text-[var(--dcc-text)] ${
        wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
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
            {lang ? renderHighlightedCodeLine(ln) : ln}
          </span>
        ))}
      </code>
    </pre>
  );

  if (foldCode && !isExplicitAgUiFence && !isJsonAgUiFence && lowLang !== 'trigger-card' &&
      lowLang !== 'mermaid' && !lowLang.startsWith('auroraview-') && longOutput(code, lines.length)) {
    return <FoldedOutput text={code} lines={lines.length} renderCode={renderCode}
      label={lang || t('chat.fold.code', 'Code')} />;
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-code-block)]">
      <div className="flex items-center justify-between border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3.5 py-1.5 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
        <span className="uppercase tracking-wider">{lang || 'text'}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setWrapLines((v) => !v)}
            title={wrapLines ? t('chat.fold.noWrap', 'Disable wrapping') : t('chat.fold.wrap', 'Wrap lines')}
            aria-label={wrapLines ? t('chat.fold.noWrap', 'Disable wrapping') : t('chat.fold.wrap', 'Wrap lines')}
            aria-pressed={wrapLines}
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
            aria-label={t('chat.fold.copyText', 'Copy')}
            title={t('chat.fold.copyText', 'Copy')}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? t('chat.copied', '已复制') : t('chat.fold.copyText', 'Copy')}</span>
          </button>
        </div>
      </div>
      {renderCode(wrapLines)}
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
const MarkdownPart = memo(function MarkdownPart({ text, components, pending, embedded, reply }: {
  embedded: boolean;
  reply?: LinkedReply;
  pending: boolean;
  text: string;
  components: Components;
}) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm, ...(text.includes('$') ? [remarkMath] : []),
      markOpenBlocks, remarkChatAlerts, [remarkSceneLinks, { pending, embedded, reply }]]}
      urlTransform={safeUrlTransform} components={components}>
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
  const embedded = embeddedReader();
  const reply = embedded && variant === 'assistant' && !streaming && props.surface !== 'report'
    ? props.linkedReply : undefined;
  const canOpenImage = Boolean(onZoomImage || onPinImageToBrowser);
  const canDraftAction = variant === 'assistant' && props.surface !== 'report' && Boolean(props.onSelectAgUiChoice);
  const canSendAction = variant === 'assistant' && props.surface !== 'report' && Boolean(props.onSendAgUiChoice);
  const referenceOnlyFiles = Boolean(props.referenceOnlyFiles);
  const previewLinks = !referenceOnlyFiles && !embedded && variant === 'assistant' && Boolean(onZoomImage);
  const viewed = pictures?.filter(picture => picture.viewed);
  const outputs = pictures?.filter(picture => !picture.viewed);
  const sceneActions = useMemo(() => embedded ? {} : ({
    onDccDeepLink: props.onDccDeepLink, onOpenFile: props.onOpenFile,
  }), [embedded, props.onDccDeepLink, props.onOpenFile]);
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
      onRevealFile: referenceOnlyFiles ? undefined : async (fp) => {
        try {
          await revealPathInExplorer(fp);
        } catch {
          useWorkbenchStore.getState().showToast('无法在资源管理器中定位该路径');
        }
      },
      onOpenFileExternal: referenceOnlyFiles ? undefined : async (fp) => {
        if (!canOpenChatPathExternally(fp)) return;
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
      onCopyFileContent: referenceOnlyFiles ? undefined : async (fp) => {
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
        const prompt = `请帮我执行以下命令并汇报结果：\n\`\`\`sh\n${cmd}\n\`\`\``;
        if (cbRef.current.onSendAgUiChoice) {
          cbRef.current.onSendAgUiChoice(prompt);
          return;
        }
        if (cbRef.current.onSelectAgUiChoice) {
          cbRef.current.onSelectAgUiChoice(prompt, 'send');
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
      onDccAction: (lnk) => {
        if (!embeddedReader()) cbRef.current.onDccDeepLink?.(lnk.rawUri);
      },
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
      onQuoteToChat: referenceOnlyFiles ? undefined : (lnk) => {
        const quote = lnk.filePath ? `@${lnk.filePath} ` : `${lnk.rawUri} `;
        cbRef.current.onSelectAgUiChoice?.(quote, 'draft');
      },
      onCopyUri: async (uri) => {
        await navigator.clipboard.writeText(uri).catch(() => undefined);
        useWorkbenchStore.getState().showToast('已复制链接');
      },
    }),
    [referenceOnlyFiles],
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
          label: cbRef.current.referenceOnlyFiles ? '查看文件引用' : '打开文件',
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
      const actions = cbRef.current.referenceOnlyFiles
        ? localizedActions.filter(item => item.id === 'open-file' || item.id === 'copy-path')
        : canOpenChatPathExternally(filePath) ? localizedActions
          : localizedActions.filter(item => item.id !== 'open-external');
      setActionMenu({ x: e.clientX, y: e.clientY, link: parsed, actions });
    },
    [linkHost],
  );

  const normalizedContent = useMemo(
    () =>
      preprocessMarkdownForAst(
        (renderContent || '')
          .replace(/\[(?:AUTONOMY_DONE|AUTONOMY_TASK|MEMORY_REMEMBER):[^\]]*\]/gi, '')
          .replace(/^\s*\[HEARTBEAT_OK\]\s*$/gim, '')
          .trimEnd(),
      ),
    [renderContent],
  );

  // Completion flushes the text, but must not move cards to a different React parent.
  const parts = useMemo(() => {
    // Scene evidence and duplicate basenames can span Markdown chunks.
    if (reply) return [normalizedContent];
    const split = markdownParts(normalizedContent);
    if (!streaming || split.length === 0) return split;
    const lastIdx = split.length - 1;
    const completedTail = completeStreamingInlineMarkdown(split[lastIdx]);
    if (completedTail === split[lastIdx]) return split;
    const next = split.slice();
    next[lastIdx] = completedTail;
    return next;
  }, [normalizedContent, streaming, reply]);

  const components = useMemo<Components>(
    () => ({
      p({ children, node }) {
        // Preserve plain chat lines without adding whitespace after Markdown hard breaks.
        const multiline = typeof children === 'string' && children.includes('\n');
        return <>
          <p className={multiline ? 'whitespace-pre-line' : undefined}>{children}</p>
          {previewLinks && linkedImages(node)}
        </>;
      },

      li({ children, node, ...props }) {
        return <li {...props}>{children}{previewLinks && linkedImages(node)}</li>;
      },

      pre({ children }) {
        if (
          isValidElement<{ className?: string; children?: ReactNode; 'data-incomplete'?: string }>(children) &&
          children.props
        ) {
          const cls = children.props.className || '';
          const langMatch = cls.match(/language-([\w-]+)/);
          const lang = langMatch ? langMatch[1] : '';
          const rawCode = flattenChildrenText(children.props.children).replace(/\n$/, '');
          const incomplete = children.props['data-incomplete'] === 'true';
          if (!incomplete && lang === 'math') return <MathExpression value={rawCode} display />;
          return (
            <CodeBlockCard
              lang={lang}
              code={rawCode}
              incomplete={incomplete}
              foldCode={variant === 'assistant' && props.surface !== 'report'}
              surface={props.surface ?? 'chat'}
              actionScope={props.actionScope}
              onSelectAgUiChoice={canDraftAction ? (value, mode) => {
                if (cbRef.current.actionScope === props.actionScope) cbRef.current.onSelectAgUiChoice?.(value, mode);
              } : undefined}
              onSendAgUiChoice={canSendAction ? (value) => {
                if (cbRef.current.actionScope === props.actionScope) cbRef.current.onSendAgUiChoice?.(value);
              } : undefined}
              onOpenFile={(fp) => cbRef.current.onOpenFile?.(fp)}
              onOpenWebLink={(u, l) => cbRef.current.onOpenWebLink?.(u, l)}
            />
          );
        }
        return <pre>{children}</pre>;
      },

      code({ className, children, node }) {
        const inner = flattenChildrenText(children);
        if (className?.includes('math-inline')) return <MathExpression value={inner} />;
        const isBlock = Boolean(className && className.includes('language-'));
        if (isBlock) {
          return <code className={className}>{children}</code>;
        }

        if (embedded) {
          const target = replyTarget(node?.properties);
          const code = <code className="whitespace-pre-wrap [overflow-wrap:anywhere]">{children}</code>;
          return reply && target
            ? <LinkedReplyLink reply={reply} target={target}>{code}</LinkedReplyLink> : code;
        }
        if (/^dcc:/i.test(inner)) return <code>{children}</code>;

        const mediaPreview = !referenceOnlyFiles && !/[<>]/.test(inner) ? resolvePreviewableMediaUrl(inner) : null;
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
          if (!referenceOnlyFiles && /^file:/i.test(trimmedInner) && !canPreviewChatLink(parsedInlineFile)) {
            return <code>{attachmentName(parsedInlineFile.basename)}</code>;
          }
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

      a({ href, children, node }) {
        const cleanHref = sanitizeHyperlinkHref(href || '');
        const textLabel = flattenChildrenText(children);

        if (embedded) {
          const target = replyTarget(node?.properties);
          if (reply && target) return <LinkedReplyLink reply={reply} target={target}>{children}</LinkedReplyLink>;
          // No legacy file menus, command chips or unbound DCC handler in a panel.
          if (!/^(?:https?:|mailto:|#|thread:|skill:|plugin:|mcp-app:)/i.test(cleanHref)) {
            return <span className="[overflow-wrap:anywhere]">{textLabel}</span>;
          }
        }

        if (/^dcc:/i.test(cleanHref)) {
          const { dcc, target } = parseDccUriMeta(cleanHref);
          const scoped = dcc.toLowerCase() === 'blender' ? blenderObjectLink(cleanHref) : undefined;
          const label = stripLeadingSlopEmoji(textLabel).replace(/^(?:点击(?:选中|定位|跳转到)|click to (?:select|focus))\s*/i, '');
          if (!target || scoped === null || !/^dcc:\/\/[^/]+\/[^/]+\/[^?#]+/i.test(cleanHref)) {
            return <span>{label || target || textLabel}</span>;
          }
          return <SceneLink title={[dcc.toUpperCase(), scoped?.instanceId, target].filter(Boolean).join(' · ')}
            label={label && label !== cleanHref ? label : target}
            action="onDccDeepLink" destination={cleanHref} />;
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
                    ? LayersGlyph
                    : richRef.kind === 'thread'
                      ? ChatGlyph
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

        // Parse `file://`, `vscode://file/`, `cursor://file/`, local, and relative `:line` links cleanly
        const parsedLinkFile = parseFileReference(cleanHref);
        if (parsedLinkFile) {
          if (referenceOnlyFiles) return <FileReferenceChip fileRef={parsedLinkFile}
            displayOverride={textLabel || undefined}
            titleOverride={parsedLinkFile.path}
            onOpen={(path) => cbRef.current.onOpenFile?.(path)}
            onContextMenu={(event, ref) => openFileActionMenu(event, ref.path, textLabel || ref.basename)} />;
          if (!canPreviewChatLink(parsedLinkFile)) {
            const label = textLabel && textLabel !== cleanHref ? textLabel : parsedLinkFile.basename;
            return <span>{attachmentName(label)}</span>;
          }
          if (parsedLinkFile.mediaKind === 'model3d') {
            const { path, basename, isEllipsisTruncated } = parsedLinkFile;
            const label = textLabel && textLabel !== cleanHref ? textLabel : basename;
            if (isEllipsisTruncated) {
              return <span>{label}</span>;
            }
            return <SceneLink title={path} label={label}
              action="onOpenFile" destination={path}
              menu={(event) => openFileActionMenu(event, path, basename)} />;
          }
          const media = resolvePreviewableMediaUrl(cleanHref);
          if (media) {
            return (
              <button
                type="button"
                onClick={() => {
                  const title = textLabel || parsedLinkFile.basename;
                  if (cbRef.current.onPinImageToBrowser) {
                    cbRef.current.onPinImageToBrowser(media.url, title);
                  } else {
                    // Not every host publishes the media-container callback
                    // (user messages only pass onOpenFile). Fall back to the
                    // file opener so the link still does something useful.
                    cbRef.current.onOpenFile?.(parsedLinkFile.path);
                  }
                }}
                title={`${parsedLinkFile.path}\n点击在右侧内置媒体容器中预览`}
                className="mx-0.5 inline-flex max-w-full items-center gap-1 rounded-[6px] border border-[var(--dcc-divider)] bg-[var(--dcc-code-pill)] px-2 py-0.5 font-mono-tabular text-[12.2px] text-[var(--dcc-link)] transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-active)]"
              >
                {media.kind === 'video' ? <Film size={10.5} className="shrink-0" /> : <PanelRightOpen size={10.5} className="shrink-0" />}
                <span className="min-w-0 truncate">{children}</span>
              </button>
            );
          }

          if (parsedLinkFile.mediaKind === 'document' && !parsedLinkFile.line) {
            const hasMenu = /\.(?:xlsx?|csv|tsv|pdf|docx?|pptx?)$/i.test(parsedLinkFile.ext);
            return <MarkdownDocumentCard label={textLabel} path={parsedLinkFile.path}
              onMenu={hasMenu ? openFileActionMenu : undefined} />;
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

        if (referenceOnlyFiles && /(?:^|https?:\/\/[^/]+)\/(?:artifacts\/|api\/(?:media|image-preview|v1\/files\/stream)(?:[/?]|$))/i.test(cleanHref)) {
          return <button type="button" className="max-w-full [overflow-wrap:anywhere] text-[var(--dcc-link)] hover:underline"
            onClick={() => cbRef.current.onOpenFile?.(cleanHref)}>{children}</button>;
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
          return <MarkdownDocumentCard label={textLabel === cleanHref ? '' : textLabel} path={cleanPath} />;
        }

        // Fallback relative links not matched by known extensions
        if (cleanHref && !/^(https?:|mailto:|dcc:|#|javascript:)/i.test(cleanHref)) {
          if (!canPreviewChatHref(cleanHref)) return <span>{attachmentName(textLabel || cleanHref)}</span>;
          return (
            <button
              type="button"
              onClick={() => cbRef.current.onOpenFile?.(cleanHref, { isDecodedPath: false })}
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
        if (referenceOnlyFiles) return <button type="button" className="max-w-full [overflow-wrap:anywhere] text-[var(--dcc-link)] hover:underline"
          onClick={() => cbRef.current.onOpenFile?.(src)}>{alt || openImageLabel}</button>;
        const media = resolvePreviewableMediaUrl(src);
        if (media?.kind === 'video') {
          return (
            <a
              href={media.url}
              onClick={(e) => {
                // Only intercept the default navigation when a host handler can
                // actually open the media. Otherwise let the link navigate so
                // clicking it in user/sub-agent messages is not a dead end.
                const pin = cbRef.current.onPinImageToBrowser;
                if (!pin) return;
                e.preventDefault();
                pin(media.url, alt || media.url.split('/').pop());
              }}
              className="inline-flex items-center gap-1 text-[var(--dcc-link)] underline decoration-current/30 underline-offset-[3px] hover:decoration-current"
            >
              <Film size={11} className="shrink-0" />
              <span>{alt || media.url.split('/').pop() || 'video'}</span>
            </a>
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
          <FitViewIcon decorative className="shrink-0" size={13} /><span className="truncate">{label}</span>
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
    [openImageLabel, canOpenImage, canDraftAction, canSendAction, previewLinks, referenceOnlyFiles, linkHost, openFileActionMenu, variant, props.surface, props.actionScope, embedded, reply],
  );

  if (!content && !pictures?.length) return null;

  return (
    <div className={`dcc-prose ${variant === 'user' ? 'dcc-prose-user' : 'dc-prose'}`} aria-busy={streaming}>
      {viewed?.length ? <ImagePreviewGroup pictures={viewed} source="viewed" /> : null}
      <SceneActionContext.Provider value={sceneActions}>
        {parts.map((text, index) => (
          <Fragment key={index}>
            {index > 0 && '\n'}
            <MarkdownPart text={text} components={components} embedded={embedded} reply={reply}
              pending={streaming && index === parts.length - 1 && /dcc:\/\//i.test(text)} />
          </Fragment>
        ))}
      </SceneActionContext.Provider>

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

      {Boolean(outputs?.length) && <RenderGallery pictures={outputs}
        onZoomImage={onZoomImage} onPinImageToBrowser={onPinImageToBrowser}
        onQuoteImageToChat={onQuoteImageToChat} />}
    </div>
  );
});
