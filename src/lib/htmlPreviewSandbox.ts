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
 * Prefer the supplied text to a second request for a self-contained report.
 * The bridge can return only the first 64k characters. A complete document URL
 * also preserves the base for relative assets and keeps interactive reports
 * working under the packaged shell's restrictive inline script policy.
 * This decision never relaxes iframe isolation or permits an unvalidated URL.
 */
export function resolveHtmlPreviewBinding(source: HtmlPreviewSource): HtmlPreviewBinding {
  const hasContent = typeof source.content === 'string' && source.content.trim().length > 0;
  const trimmedUrl = typeof source.mediaUrl === 'string' ? source.mediaUrl.trim() : '';

  const content = source.content ?? '';
  const needsDocumentUrl = !hasContent ||
    content.length === HTML_PREVIEW_TRUNCATED_PREFIX_LEN ||
    /<script\b|\bon[a-z]+\s*=|\b(?:src|srcset|href|poster|data)\s*=|(?:url|@import)\s*[(\'"]/i.test(content);
  if (needsDocumentUrl && isSafeHtmlPreviewUrl(trimmedUrl)) {
    return {
      mode: 'src',
      src: trimmedUrl,
      sandbox: HTML_PREVIEW_SANDBOX,
      referrerPolicy: HTML_PREVIEW_REFERRER_POLICY,
    };
  }

  if (hasContent) {
    return {
      mode: 'srcDoc',
      srcDoc: content,
      sandbox: HTML_PREVIEW_SANDBOX,
      referrerPolicy: HTML_PREVIEW_REFERRER_POLICY,
    };
  }

  return {
    mode: 'blocked',
    reason: trimmedUrl ? 'unsafe-url' : 'empty',
    sandbox: HTML_PREVIEW_SANDBOX,
    referrerPolicy: HTML_PREVIEW_REFERRER_POLICY,
  };
}
