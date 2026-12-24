/**
 * Canonical Markdown hyperlink boundary & URL extraction helpers.
 *
 * Ensures bare URLs surrounded by CJK punctuation or prose (such as
 * full-width parentheses or ideographic periods immediately after a URL)
 * never absorb trailing punctuation or prose into the parsed link href.
 */

const PROTECTED_MARKDOWN_LINK_RE =
  /((?:^|\n)[ \t]{0,3}\[[^\]\n]+\]:[ \t]*https?:\/\/[^\s\n]+|!?\[[^\]\n]*\]\((?:[^()\s\n]+|\([^()\s\n]*\))+\)|<https?:\/\/[^>\s\n]+>|(?:href|src)=["']https?:\/\/[^"'\s\n]+["'])/gi;

const BARE_URL_CANDIDATE_RE =
  /https?:\/\/[^\s<>'"`|\u00A0\u2018-\u201F\u2026\u3000-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]+/gi;

const TRAILING_ASCII_PUNCT_RE = /[.,;:!?]$/;

const TRAILING_ENCODED_CJK_PUNCT_RE =
  /(?:%EF%BC%88|%EF%BC%89|%EF%BC%8C|%EF%BC%9A|%EF%BC%9B|%EF%BC%81|%EF%BC%9F|%E3%80%81|%E3%80%82|%E3%80%8A|%E3%80%8B|%E3%80%8C|%E3%80%8D|%E3%80%8E|%E3%80%8F|%E3%80%90|%E3%80%91|%E2%80%9C|%E2%80%9D|%E2%80%98|%E2%80%99)+$/i;

const RAW_CJK_OR_FULLWIDTH_RE =
  /[\u2018-\u201F\u2026\u3000-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]/;

function countChar(input: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < input.length; i += 1) {
    if (input[i] === ch) count += 1;
  }
  return count;
}

/**
 * Separate trailing sentence punctuation and unbalanced closing brackets from a
 * raw bare URL candidate while preserving balanced parentheses inside URLs
 * (such as Wikipedia article links).
 */
export function splitBareUrlTrailingPunctuation(rawCandidate: string): {
  url: string;
  trailing: string;
} {
  let url = rawCandidate;
  let trailing = '';

  while (url.length > 0) {
    if (TRAILING_ASCII_PUNCT_RE.test(url)) {
      trailing = url.slice(-1) + trailing;
      url = url.slice(0, -1);
      continue;
    }
    const last = url[url.length - 1];
    if (last === ')' && countChar(url, ')') > countChar(url, '(')) {
      trailing = ')' + trailing;
      url = url.slice(0, -1);
      continue;
    }
    if (last === ']' && countChar(url, ']') > countChar(url, '[')) {
      trailing = ']' + trailing;
      url = url.slice(0, -1);
      continue;
    }
    if (last === '}' && countChar(url, '}') > countChar(url, '{')) {
      trailing = '}' + trailing;
      url = url.slice(0, -1);
      continue;
    }
    break;
  }

  return { url, trailing };
}

/**
 * Wrap bare `http(s)://` URLs outside explicit Markdown links/images and HTML
 * attributes in CommonMark `<...>` autolinks so `remark-gfm` stops cleanly
 * before adjacent CJK punctuation or CJK prose.
 */
export function normalizeBareUrlsForMarkdown(segment: string): string {
  if (!/https?:\/\//i.test(segment)) return segment;

  const chunks = segment.split(PROTECTED_MARKDOWN_LINK_RE);
  return chunks
    .map((chunk, idx) => {
      // Odd indices are captured protected Markdown links, autolinks, or HTML attributes.
      if (idx % 2 === 1 || !chunk) return chunk;
      return chunk.replace(BARE_URL_CANDIDATE_RE, (candidate) => {
        const { url, trailing } = splitBareUrlTrailingPunctuation(candidate);
        if (!/^https?:\/\/[^/?#.\s][^/?#\s]*/i.test(url)) {
          return candidate;
        }
        return `<${url}>${trailing}`;
      });
    })
    .join('');
}

/**
 * Defensively strip accidentally captured trailing CJK punctuation (raw or
 * percent-encoded) from an HTTP(S) hyperlink href.
 */
export function sanitizeHyperlinkHref(rawHref: string): string {
  let href = (rawHref || '').trim();
  if (!/^https?:\/\//i.test(href)) return href;

  const cjkIdx = href.search(RAW_CJK_OR_FULLWIDTH_RE);
  if (cjkIdx > 8) {
    href = href.slice(0, cjkIdx);
  }
  href = href.replace(TRAILING_ENCODED_CJK_PUNCT_RE, '');
  const { url } = splitBareUrlTrailingPunctuation(href);
  return url || href;
}

export interface DetectedComposerLink {
  url: string;
  label: string;
  kind: 'github-pr' | 'github-issue' | 'web';
}

export function formatCompactLinkLabel(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./, '');
    const segs = parsed.pathname.split('/').filter(Boolean);
    if (segs.length === 0) return host;
    if (segs.length <= 2 && parsed.pathname.length <= 34) {
      return `${host}/${segs.join('/')}`;
    }
    return `${host}/${segs[0]}/…/${segs[segs.length - 1]}`;
  } catch {
    return rawUrl.length > 48 ? `${rawUrl.slice(0, 26)}…${rawUrl.slice(-16)}` : rawUrl;
  }
}

/**
 * Extract up to `maxCount` unique, CJK-boundary-safe HTTP(S) links from a
 * composer draft so URLs inside plain-text prompts are immediately clickable.
 */
export function extractComposerHyperlinks(
  text: string,
  maxCount = 3,
): DetectedComposerLink[] {
  if (!text || !/https?:\/\//i.test(text)) return [];
  const seen = new Set<string>();
  const out: DetectedComposerLink[] = [];
  const matches = text.match(BARE_URL_CANDIDATE_RE) ?? [];
  for (const raw of matches) {
    const { url } = splitBareUrlTrailingPunctuation(raw);
    if (!/^https?:\/\/[^/?#.\s][^/?#\s]*/i.test(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);

    const ghMatch = url.match(
      /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/(pull|issues)\/(\d+)(?:\/.*|[?#].*)?$/i,
    );
    if (ghMatch) {
      const [, , repoName, kindSeg, numStr] = ghMatch;
      out.push({
        url,
        label: `${repoName} #${numStr}`,
        kind: kindSeg.toLowerCase() === 'pull' ? 'github-pr' : 'github-issue',
      });
    } else {
      out.push({
        url,
        label: formatCompactLinkLabel(url),
        kind: 'web',
      });
    }
    if (out.length >= maxCount) break;
  }
  return out;
}

/**
 * Return a friendly preview only for a draft that is exactly one URL. Mixed
 * prose and multi-link drafts stay in the real textarea so editing, selection,
 * and IME composition never compete with a generated visual layer.
 */
export function extractStandaloneComposerHyperlink(text: string): DetectedComposerLink | null {
  const trimmed = text.trim();
  const links = extractComposerHyperlinks(trimmed, 2);
  return links.length === 1 && links[0]?.url === trimmed ? links[0] : null;
}
