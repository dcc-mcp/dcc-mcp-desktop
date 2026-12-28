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
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol) || parsed.username || parsed.password) return false;
    if (parsed.protocol === 'blob:') {
      // Object URL identifiers are host-specific, including opaque origins.
      if (/^null\/.+/i.test(parsed.pathname) || /^nodedata:[\da-f-]{36}$/i.test(parsed.pathname)) return true;
      const owner = new URL(parsed.pathname);
      return /^(?:https?|tauri):\/\//i.test(parsed.pathname) && !!owner.hostname &&
        !owner.username && !owner.password && owner.pathname.length > 1;
    }
    return /^https?:\/\//i.test(trimmed);
  } catch {
    return false;
  }
}

/**
 * Resolve safe iframe binding attributes for HTML previews.
 *
 * Prefer the validated document URL so scripts, relative resources and full
 * report contents load from the intended origin. Use inline HTML only if the
 * URL is missing or rejected. Both paths use the same opaque sandbox.
 */
export function resolveHtmlPreviewBinding(source: HtmlPreviewSource): HtmlPreviewBinding {
  const content = typeof source.content === 'string' ? source.content : '';
  const trimmedUrl = typeof source.mediaUrl === 'string' ? source.mediaUrl.trim() : '';

  if (isSafeHtmlPreviewUrl(trimmedUrl)) {
    return {
      mode: 'src',
      src: trimmedUrl,
      sandbox: HTML_PREVIEW_SANDBOX,
      referrerPolicy: HTML_PREVIEW_REFERRER_POLICY,
    };
  }

  // A link echoed into the content field is still a link. Never reinterpret
  // a rejected URL (including raw markup in a data URL) as executable srcdoc.
  const text = content.trim();
  if (text && text !== trimmedUrl && !/^(?:data:|javascript:|vbscript:|file:|https?:\/\/|\/\/)/i.test(text)) {
    return {
      mode: 'srcDoc',
      srcDoc: content,
      sandbox: HTML_PREVIEW_SANDBOX,
      referrerPolicy: HTML_PREVIEW_REFERRER_POLICY,
    };
  }

  return {
    mode: 'blocked',
    reason: trimmedUrl || text ? 'unsafe-url' : 'empty',
    sandbox: HTML_PREVIEW_SANDBOX,
    referrerPolicy: HTML_PREVIEW_REFERRER_POLICY,
  };
}
