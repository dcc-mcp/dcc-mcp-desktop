/**
 * Security policy for rendering local and workspace HTML previews inside the right container.
 *
 * Combining `allow-scripts` with `allow-same-origin` lets inline `srcDoc` or same-origin
 * loopback documents access the parent Desktop window, `localStorage`, and Tauri IPC bridge.
 * Keeping the iframe on a unique opaque origin (`sandbox="allow-scripts"`) preserves interactive
 * report filters, tabs, Canvas, and charts while fully isolating the host application.
 */

export const HTML_PREVIEW_SANDBOX = 'allow-scripts' as const;
export const HTML_PREVIEW_REFERRER_POLICY = 'no-referrer' as const;

export interface HtmlPreviewSource {
  content?: string | null;
  mediaUrl?: string | null;
}

export type HtmlPreviewBinding =
  | {
      mode: 'srcDoc';
      srcDoc: string;
      sandbox: typeof HTML_PREVIEW_SANDBOX;
      referrerPolicy: typeof HTML_PREVIEW_REFERRER_POLICY;
    }
  | {
      mode: 'src';
      src: string;
      sandbox: typeof HTML_PREVIEW_SANDBOX;
      referrerPolicy: typeof HTML_PREVIEW_REFERRER_POLICY;
    }
  | {
      mode: 'blocked';
      reason: 'empty' | 'unsafe-url';
      sandbox: typeof HTML_PREVIEW_SANDBOX;
      referrerPolicy: typeof HTML_PREVIEW_REFERRER_POLICY;
    };

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'blob:']);

export const HTML_PREVIEW_TRUNCATED_PREFIX_LEN = 64_000;

/**
 * Validate whether a URL is safe to bind to an isolated HTML preview iframe `src`.
 * Accepts root-relative paths (`/api/...`, excluding protocol-relative `//...`) and
 * explicit `http:`, `https:`, or `blob:` URLs; rejects `javascript:`, `data:`, `file:`,
 * and embedded ASCII control characters.
 */
export function isSafeHtmlPreviewUrl(rawUrl?: string | null): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//') && !trimmed.startsWith('/\\');
  }
  try {
    const parsed = new URL(trimmed);
    return ALLOWED_PROTOCOLS.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Resolve safe iframe binding attributes for HTML previews.
 *
 * Prefers `srcDoc` when complete textual HTML content is available so same-origin loopback
 * file URLs never share an origin with the Desktop shell. When content appears truncated
 * (matching the Studio Bridge prefix limit) and a safe `mediaUrl` exists, loads the full
 * document via sandboxed `src` instead of silently truncating the report.
 */
export function resolveHtmlPreviewBinding(source: HtmlPreviewSource): HtmlPreviewBinding {
  const hasContent = typeof source.content === 'string' && source.content.trim().length > 0;
  const trimmedUrl = typeof source.mediaUrl === 'string' ? source.mediaUrl.trim() : '';
  const isTruncatedPrefix =
    typeof source.content === 'string' && source.content.length >= HTML_PREVIEW_TRUNCATED_PREFIX_LEN;

  if (hasContent && !(isTruncatedPrefix && trimmedUrl && isSafeHtmlPreviewUrl(trimmedUrl))) {
    return {
      mode: 'srcDoc',
      srcDoc: source.content as string,
      sandbox: HTML_PREVIEW_SANDBOX,
      referrerPolicy: HTML_PREVIEW_REFERRER_POLICY,
    };
  }

  if (!trimmedUrl) {
    return {
      mode: 'blocked',
      reason: 'empty',
      sandbox: HTML_PREVIEW_SANDBOX,
      referrerPolicy: HTML_PREVIEW_REFERRER_POLICY,
    };
  }

  if (!isSafeHtmlPreviewUrl(trimmedUrl)) {
    return {
      mode: 'blocked',
      reason: 'unsafe-url',
      sandbox: HTML_PREVIEW_SANDBOX,
      referrerPolicy: HTML_PREVIEW_REFERRER_POLICY,
    };
  }

  return {
    mode: 'src',
    src: trimmedUrl,
    sandbox: HTML_PREVIEW_SANDBOX,
    referrerPolicy: HTML_PREVIEW_REFERRER_POLICY,
  };
}
