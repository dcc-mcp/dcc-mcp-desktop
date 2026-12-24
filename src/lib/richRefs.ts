/**
 * Canonical Rich Reference & Deep-Link Protocol for DCC Buddy / CueMesh chat turns.
 *
 * Supported custom URI schemes:
 * - `web-el://pin?url=...&selector=...&tag=...&rect=x,y,w,h`  -> Pinned webpage DOM element
 * - `region://box?url=...&rect=x,y,w,h&count=...`             -> Drag-selected webpage/viewport box
 * - `skill://<skill-id>`                                      -> DCC-MCP / Agent Skill
 * - `mcp-app://<app-id>` / `plugin://<plugin-id>`             -> Embedded MCP App or Plugin
 * - `thread://<session-or-thread-id>`                         -> Clickable Conversation Thread Jump
 */

export type RichRefKind = 'web-el' | 'region' | 'skill' | 'mcp-app' | 'plugin' | 'thread';

export interface ParsedRichRef {
  kind: RichRefKind;
  rawUri: string;
  label: string;
  url?: string;
  selector?: string;
  tag?: string;
  rect?: { x: number; y: number; width: number; height: number };
  targetId?: string;
  count?: number;
}

export interface BrowserElementAnnotation {
  mode?: 'element' | 'region';
  url: string;
  tag: string;
  selector: string;
  text: string;
  outerHtml?: string;
  rect?: { x: number; y: number; width: number; height: number };
  color: string;
  background: string;
  opacity: string;
  font: string;
  comment: string;
  elementCount?: number;
}

function parseRectParam(raw: string | null): ParsedRichRef['rect'] {
  if (!raw) return undefined;
  const parts = raw.split(',').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return undefined;
  return {
    x: Math.round(parts[0]!),
    y: Math.round(parts[1]!),
    width: Math.max(1, Math.round(parts[2]!)),
    height: Math.max(1, Math.round(parts[3]!)),
  };
}

export function shortHostOf(url?: string): string {
  if (!url) return '';
  try {
    return new URL(url).host;
  } catch {
    return url.replace(/^https?:\/\//i, '').split('/')[0] || url;
  }
}

function safeDecodeComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseRichRefUri(rawHref: string, fallbackLabel = ''): ParsedRichRef | null {
  const href = rawHref.trim();
  const match = href.match(/^(web-el|region|skill|mcp-app|plugin|thread):\/\/(.*)$/i);
  if (!match) return null;

  const kind = match[1]!.toLowerCase() as RichRefKind;
  const rest = match[2] || '';
  const [pathPart, queryPart = ''] = rest.split('?');
  const params = new URLSearchParams(queryPart);

  if (kind === 'web-el') {
    const url = params.get('url') || undefined;
    const selector = params.get('selector') || undefined;
    const tag = params.get('tag') || undefined;
    const rect = parseRectParam(params.get('rect'));
    const host = shortHostOf(url);
    const defaultLabel = [tag ? `<${tag}>` : '', host || selector || 'Web Element']
      .filter(Boolean)
      .join(' · ');
    return {
      kind,
      rawUri: href,
      label: fallbackLabel || defaultLabel,
      url,
      selector,
      tag,
      rect,
    };
  }

  if (kind === 'region') {
    const url = params.get('url') || undefined;
    const rect = parseRectParam(params.get('rect'));
    const countRaw = params.get('count');
    const count = countRaw ? Number(countRaw) : undefined;
    const host = shortHostOf(url);
    const dims = rect ? `${rect.width}×${rect.height}` : 'Region';
    const defaultLabel = [dims, host].filter(Boolean).join(' · ');
    return {
      kind,
      rawUri: href,
      label: fallbackLabel || defaultLabel,
      url,
      rect,
      count: Number.isFinite(count) ? count : undefined,
    };
  }

  const targetId = safeDecodeComponent(pathPart || params.get('id') || '').trim();
  const explicitLabel = params.get('label')?.trim() || '';
  return {
    kind,
    rawUri: href,
    label: fallbackLabel || explicitLabel || targetId || kind,
    targetId,
  };
}

export function buildThreadRefUri(sessionId: string, label?: string): string {
  const cleanId = sessionId.trim();
  const base = `thread://${encodeURIComponent(cleanId)}`;
  const cleanLabel = label?.trim();
  if (!cleanLabel) return base;
  const params = new URLSearchParams();
  params.set('label', cleanLabel);
  return `${base}?${params.toString()}`;
}

export function buildWebElementRefUri(annotation: BrowserElementAnnotation): string {
  const params = new URLSearchParams();
  params.set('url', annotation.url);
  if (annotation.rect) {
    params.set(
      'rect',
      `${Math.round(annotation.rect.x)},${Math.round(annotation.rect.y)},${Math.round(annotation.rect.width)},${Math.round(annotation.rect.height)}`,
    );
  }
  if (annotation.mode === 'region') {
    if (annotation.elementCount) params.set('count', String(annotation.elementCount));
    return `region://box?${params.toString()}`;
  }
  if (annotation.selector) params.set('selector', annotation.selector);
  if (annotation.tag) params.set('tag', annotation.tag);
  return `web-el://pin?${params.toString()}`;
}

/**
 * Formats a browser element or box-region annotation into a clean Markdown turn
 * containing a clickable protocol pill (`web-el://` or `region://`) plus concise
 * machine-readable context for the Agent.
 */
export function formatBrowserAnnotationMessage(annotation: BrowserElementAnnotation): string {
  const uri = buildWebElementRefUri(annotation);
  const host = shortHostOf(annotation.url) || 'page';
  const isRegion = annotation.mode === 'region';
  const pillLabel = isRegion
    ? `Region ${annotation.rect ? `${Math.round(annotation.rect.width)}×${Math.round(annotation.rect.height)}` : ''} · ${host}`.trim()
    : `<${annotation.tag}> · ${host}`;

  const metaLines = [
    `- URL: ${annotation.url}`,
    isRegion
      ? `- Region: ${annotation.rect ? `x=${Math.round(annotation.rect.x)}, y=${Math.round(annotation.rect.y)}, w=${Math.round(annotation.rect.width)}, h=${Math.round(annotation.rect.height)}` : 'custom'}${annotation.elementCount ? ` (${annotation.elementCount} elements)` : ''}`
      : `- Selector: \`${annotation.selector}\``,
    annotation.text ? `- Text: "${annotation.text.slice(0, 160)}"` : '',
    !isRegion && (annotation.color || annotation.font)
      ? `- Style: color=${annotation.color}, bg=${annotation.background}, font=${annotation.font.split(',')[0]}`
      : '',
    annotation.outerHtml
      ? `- HTML: \`${annotation.outerHtml.replace(/\s+/g, ' ').slice(0, 220)}\``
      : '',
  ].filter(Boolean);

  return `[${pillLabel}](${uri}) ${annotation.comment.trim()}\n\n<details>\n<summary>Element Context</summary>\n\n${metaLines.join('\n')}\n</details>`;
}
