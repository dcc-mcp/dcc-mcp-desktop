/**
 * Canonical File, Line-Anchor & Local Media URI Parser (`src/lib/fileUri.ts`).
 *
 * Unifies parsing of `file://`, `vscode://file/`, `cursor://file/`, Windows/POSIX paths,
 * display-truncated `.../` / `…/` paths, and trailing `:line`, `:line:col`, `#L10-L20`
 * anchors across Markdown rendering, chat chips, right-pane file/media preview, and
 * workspace bridge requests.
 */

import { DEFAULT_AGENT_LINK_REGISTRY } from '@auroraview/agent-ui/link-protocol';

export type FileMediaKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'model3d'
  | 'hdr'
  | 'document'
  | 'presentation'
  | null;

export interface ParsedFileRef {
  raw: string;
  /** Clean filesystem or workspace-relative path stripped of protocol, query, hash, and :line/:col. */
  path: string;
  line?: number;
  endLine?: number;
  column?: number;
  ext: string;
  basename: string;
  isEllipsisTruncated: boolean;
  isAbsolute: boolean;
  isFolderLike: boolean;
  mediaKind: FileMediaKind;
  isFileLike: boolean;
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|bmp|avif|ico)$/i;
const VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v)$/i;
const AUDIO_EXT_RE = /\.(?:mp3|wav|flac|ogg|m4a|aac)$/i;
const MODEL_3D_EXT_RE =
  /\.(?:fbx|glb|gltf|obj|mtl|stl|ply|dae|3ds|usd|usda|usdc|usdz|abc|vdb|ma|mb|hip|hiplc|hipnc|blend|max|c4d|nk|kra|psd)$/i;
const HDR_EXT_RE = /\.(?:exr|hdr)$/i;
const DOCUMENT_EXT_RE = /\.(?:md|mdx|docx?|pdf|csv|tsv|xlsx?|rtf|html?|pptx?|potx|odp)$/i;
const KNOWN_FILE_EXT_RE =
  /\.(?:py|tsx?|jsx?|mjs|cjs|rs|toml|json|jsonl|xml|ya?ml|ini|cfg|md|mdx|txt|log|csv|tsv|pdf|docx?|xlsx?|rtf|css|scss|less|html?|sh|ps1|bat|cmd|cpp|cc|cxx|hpp|h|c|cs|go|java|kt|swift|mel|vex|glsl|hlsl|wgsl|sql|env|lock|png|jpe?g|webp|gif|svg|bmp|avif|ico|tga|tiff?|mp4|webm|mov|m4v|mp3|wav|flac|ogg|m4a|aac|fbx|glb|gltf|obj|mtl|stl|ply|dae|3ds|usd|usda|usdc|usdz|abc|vdb|ma|mb|hip|hiplc|hipnc|blend|max|c4d|nk|kra|psd|exr|hdr)$/i;

function safeDecodeUri(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

export function classifyFileExtension(cleanPath: string): {
  ext: string;
  mediaKind: FileMediaKind;
  isKnownFile: boolean;
} {
  const noTrail = cleanPath.replace(/[/\\]+$/, '');
  const base = noTrail.split(/[/\\]/).pop() || '';
  const dotIdx = base.lastIndexOf('.');
  const ext = dotIdx > 0 ? base.slice(dotIdx).toLowerCase() : '';
  if (IMAGE_EXT_RE.test(base)) return { ext, mediaKind: 'image', isKnownFile: true };
  if (VIDEO_EXT_RE.test(base)) return { ext, mediaKind: 'video', isKnownFile: true };
  if (AUDIO_EXT_RE.test(base)) return { ext, mediaKind: 'audio', isKnownFile: true };
  if (MODEL_3D_EXT_RE.test(base)) return { ext, mediaKind: 'model3d', isKnownFile: true };
  if (HDR_EXT_RE.test(base)) return { ext, mediaKind: 'hdr', isKnownFile: true };
  if (/\.(?:pptx?|potx|odp)$/i.test(base)) {
    return { ext, mediaKind: 'presentation', isKnownFile: true };
  }
  if (DOCUMENT_EXT_RE.test(base)) return { ext, mediaKind: 'document', isKnownFile: true };
  return { ext, mediaKind: null, isKnownFile: KNOWN_FILE_EXT_RE.test(base) };
}

/**
 * Parse a raw file/protocol reference (e.g. `file:///C:/foo%20bar/doc.md:12:4`,
 * `vscode://file/C:/src/app.ts:42`, `.../workspace/analysis.md:1`, `src/App.tsx#L10-L24`).
 */
export function parseFileReference(rawInput: string): ParsedFileRef | null {
  const raw = (rawInput || '').trim();
  if (!raw || /[<>]/.test(raw) || /^https?:\/\//i.test(raw) || /^(?:mailto:|javascript:|data:)/i.test(raw)) {
    return null;
  }

  let body = raw;
  let line: number | undefined;
  let endLine: number | undefined;
  let column: number | undefined;
  let hasFileProtocol = false;

  // 1. Strip editor/file protocols (`file://`, `file://localhost/`, `vscode://file/`, `cursor://file/`)
  if (/^(?:vscode|vscode-insiders|cursor|windsurf):\/\/file\//i.test(body)) {
    hasFileProtocol = true;
    body = body.replace(/^(?:vscode|vscode-insiders|cursor|windsurf):\/\/file\//i, '');
  } else if (/^file:\/\//i.test(body)) {
    hasFileProtocol = true;
    body = body.replace(/^file:\/\/(?:localhost)?/i, '');
  }

  // 2. Extract `#L12-L24` or `#L12C4` or `#12` hash line anchors.
  //    For protocol URIs the hash is a fragment and is always stripped; for raw
  //    filesystem paths a non-anchor hash is a literal filename character
  //    (e.g. `hero#2.png`) and must be preserved.
  const hashIdx = body.indexOf('#');
  if (hashIdx >= 0) {
    const hash = body.slice(hashIdx + 1);
    const lMatch = hash.match(/^L?(\d+)(?:C(\d+))?(?:-L?(\d+))?$/i);
    if (hasFileProtocol || lMatch) {
      body = body.slice(0, hashIdx);
      if (lMatch) {
        line = Number.parseInt(lMatch[1], 10);
        if (lMatch[2]) column = Number.parseInt(lMatch[2], 10);
        if (lMatch[3]) endLine = Number.parseInt(lMatch[3], 10);
      }
    }
  }

  // 3. Strip query parameters (`?foo=bar`)
  const queryIdx = body.indexOf('?');
  if (queryIdx >= 0) {
    body = body.slice(0, queryIdx);
  }

  // 4. Decode URI percent-encoding when coming from protocol URIs or encoded paths
  if (hasFileProtocol || /%[0-9a-fA-F]{2}/.test(body)) {
    body = safeDecodeUri(body);
  }

  // 5. Normalize Windows `/C:/...` -> `C:/...`
  if (/^\/+[a-zA-Z]:[/\\]/.test(body)) {
    body = body.replace(/^\/+/, '');
  }

  // 6. Extract trailing `:line` or `:line:col` or `:line-endLine` (preserving Windows `C:/` drive prefix)
  const colonAnchor = body.match(/^([a-zA-Z]:[/\\].+?|[^:]+):(\d+)(?::(\d+)|-(\d+))?$/);
  if (colonAnchor && colonAnchor[1].length >= 2) {
    body = colonAnchor[1];
    line = Number.parseInt(colonAnchor[2], 10);
    if (colonAnchor[3]) column = Number.parseInt(colonAnchor[3], 10);
    if (colonAnchor[4]) endLine = Number.parseInt(colonAnchor[4], 10);
  }

  // 7. Detect and strip leading display-truncation ellipsis (`.../` or `…/`)
  let isEllipsisTruncated = false;
  if (/^(?:\.\.\.|…)[/\\]/.test(body)) {
    isEllipsisTruncated = true;
    body = body.replace(/^(?:\.\.\.|…)[/\\]+/, '');
  }

  const cleanPath = body.replace(/\\/g, '/').trim();
  if (!cleanPath) return null;

  const isAbsolute = /^[a-zA-Z]:\//.test(cleanPath) || cleanPath.startsWith('/');
  const { ext, mediaKind, isKnownFile } = classifyFileExtension(cleanPath);
  const basename = cleanPath.replace(/\/+$/, '').split('/').pop() || cleanPath;

  const isFileLike = isKnownFile || Boolean(line && ext);
  const isFolderLike =
    !isFileLike &&
    !ext &&
    (cleanPath.endsWith('/') ||
      (/^[a-zA-Z]:\/[^\s<>|"*?]+$/.test(cleanPath) && cleanPath.length >= 4) ||
      (/^(?:\.{1,2}\/|\/|[a-zA-Z0-9_.-]+\/)[a-zA-Z0-9_./-]+\/$/.test(cleanPath) && cleanPath.length >= 4));

  if (!isFileLike && !isFolderLike && !hasFileProtocol) {
    return null;
  }

  return {
    raw,
    path: cleanPath,
    line,
    endLine,
    column,
    ext,
    basename,
    isEllipsisTruncated,
    isAbsolute,
    isFolderLike,
    mediaKind,
    isFileLike,
  };
}

/**
 * Strip protocol, `:line:col`, `#L...`, and `.../` prefixes to obtain a clean path
 * ready for workspace file API calls.
 */
export function normalizeWorkspaceFileRequest(rawInput: string): {
  path: string;
  line?: number;
  column?: number;
  isEllipsisTruncated: boolean;
} {
  const parsed = parseFileReference(rawInput);
  if (parsed) {
    return {
      path: parsed.path,
      line: parsed.line,
      column: parsed.column,
      isEllipsisTruncated: parsed.isEllipsisTruncated,
    };
  }
  const trimmed = (rawInput || '').trim();
  const hadProtocol =
    /^(?:vscode|vscode-insiders|cursor|windsurf):\/\/file\/|^file:\/\//i.test(trimmed);
  let fallback = trimmed
    .replace(/^(?:vscode|vscode-insiders|cursor|windsurf):\/\/file\//i, '')
    .replace(/^file:\/\/(?:localhost)?/i, '')
    .replace(/^\/+([a-zA-Z]:[/\\])/, '$1');
  // A hash in a URI is always a fragment; in a raw path it may be a literal
  // filename character, so only strip it when it is a recognized line anchor.
  const hashIdx = fallback.indexOf('#');
  if (hashIdx >= 0) {
    const hash = fallback.slice(hashIdx + 1);
    const isAnchor = /^L?\d+(?:C\d+)?(?:-L?\d+)?$/i.test(hash);
    if (hadProtocol || isAnchor) fallback = fallback.slice(0, hashIdx);
  }
  fallback = fallback
    .replace(/\?.*$/, '')
    .replace(/:(\d+)(?::\d+|-\d+)?$/, '')
    .replace(/^(?:\.\.\.|…)[/\\]+/, '');
  return {
    path: safeDecodeUri(fallback).replace(/\\/g, '/').trim(),
    isEllipsisTruncated: /^(?:\.\.\.|…)[/\\]/.test(trimmed),
  };
}

/**
 * Allowlist check for `react-markdown`'s `urlTransform`.
 * Permits standard protocols, DCC/rich-ref schemes (`dcc:`, `thread:`, `skill:`, `web-el:`,
 * `region:`, `mcp-app:`, `plugin:`), editor schemes (`vscode:`, `cursor:`), local paths,
 * and relative paths carrying `:line` anchors (e.g. `.../workspace/report.md:1`).
 */
export function safeMarkdownUrlTransform(url: string): string {
  const trimmed = (url || '').trim();
  if (!trimmed) return '';
  if (/^(?:javascript|vbscript):/i.test(trimmed)) return '';
  if (
    /^(?:https?:|mailto:|dcc:|file:|vscode:|vscode-insiders:|cursor:|windsurf:|web-el:|region:|skill:|mcp-app:|plugin:|thread:|cmd:|exec:|app:|issue:|pr:|teach:|\/artifacts\/|\/api\/media\?|data:image\/|[a-zA-Z]:[/\\])/i.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  // Permit any custom scheme registered on DEFAULT_AGENT_LINK_REGISTRY
  const schemeMatch = trimmed.match(/^([a-z][a-z0-9+.-]*):/i);
  if (schemeMatch && DEFAULT_AGENT_LINK_REGISTRY.get(schemeMatch[1].toLowerCase())) {
    return trimmed;
  }
  // Allow relative paths that carry `:line` or `:line:col` suffixes (e.g. `src/App.tsx:42`, `.../workspace/doc.md:1`)
  if (/^(?:\.\.\.|…|\.{1,2}|[a-zA-Z0-9_.-]+)[/\\][^\s<>]+(?::\d+(?::\d+|-\d+)?)?$/.test(trimmed)) {
    return trimmed;
  }
  if (!trimmed.includes(':')) {
    return trimmed;
  }
  return '';
}

/**
 * Format a compact display label and optional line anchor badge for inline file chips.
 */
export function formatFileChipDisplay(ref: ParsedFileRef): {
  label: string;
  lineBadge: string | null;
} {
  const segments = ref.path.split('/').filter(Boolean);
  const compact =
    ref.path.length > 44 && segments.length >= 3
      ? `…/${segments.slice(-2).join('/')}`
      : ref.isEllipsisTruncated
        ? `…/${ref.path}`
        : ref.path;
  const lineBadge = ref.line
    ? ref.endLine
      ? `L${ref.line}-${ref.endLine}`
      : ref.column
        ? `:${ref.line}:${ref.column}`
        : `:${ref.line}`
    : null;
  return { label: compact, lineBadge };
}
