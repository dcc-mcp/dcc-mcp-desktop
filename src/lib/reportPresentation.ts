import type { DefaultTreeAdapterTypes } from 'parse5';

type Element = DefaultTreeAdapterTypes.Element;
type Edges = [number, number, number, number];
type Border = { width: number; color: string };
const sides = ['top', 'right', 'bottom', 'left'] as const;
type Side = typeof sides[number];
type Rule = { selector: string; declarations: string; priority: number };
type Box = {
  size: number;
  family: string;
  weight: number;
  color: string;
  lineHeight?: number;
  margin: Edges;
  padding: Edges;
  borders: Partial<Record<Side, Border>>;
  width?: number;
  minHeight?: number;
  background?: string;
  unsupportedBackground?: boolean;
  preformatted?: boolean;
};
type Block = { tag: string; text: string; box: Box };
type Measure = (text: string) => number;

const zero = (): Edges => [0, 0, 0, 0];
const color = /^(?:#[a-f\d]{3}|#[a-f\d]{6}|black|white|red|green|blue|teal|gray|grey|navy|maroon)$/i;
const rgbColor = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i;

function normalizeColor(value: string): string | undefined {
  if (color.test(value)) return value;
  const rgb = rgbColor.exec(value);
  if (!rgb) return;
  const channels = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  if (channels.some(channel => channel > 255)) return;
  return '#' + channels.map(channel => channel.toString(16).padStart(2, '0')).join('');
}
const genericFamily = /^(?:system-ui|sans-serif|serif|monospace)$/;
const blocks = new Set('h1 h2 h3 h4 h5 h6 article section header footer main div p aside'.split(' '));
const headingScale = [0, 2, 1.5, 1.17, 1, 0.83, 0.67];

// This is a small report vocabulary, not a CSS execution environment. No author
// selectors, names, attributes or CSS source are ever serialized into this view.
function pixels(value: string): number | undefined {
  if (value === '0') return 0;
  if (!/^\d{1,3}(?:\.\d{1,2})?px$/.test(value)) return;
  const n = Number(value.slice(0, -2));
  return n <= 256 ? n : undefined;
}

function spacing(value: string): Edges | undefined {
  const parts = value.split(/\s+/).map(pixels);
  if (parts.length > 4 || parts.some(n => n === undefined)) return;
  const [top = 0, right = top, bottom = top, left = right] = parts;
  return [top, right, bottom, left];
}

function apply(box: Box, declarations: string) {
  for (const part of declarations.split(';')) {
    const split = part.indexOf(':');
    if (split < 1 || part.length > 160) continue;
    const name = part.slice(0, split).trim().toLowerCase();
    const value = part.slice(split + 1).trim().toLowerCase();
    if (name === 'font') {
      const match = /^(?:(bold|normal|[1-9]00)\s+)?(\d{1,3}px)(?:\/(\d{1,3}px))?\s+([a-z-]+)$/.exec(value);
      if (!match || !genericFamily.test(match[4])) continue;
      const size = pixels(match[2]);
      if (!size || size > 96) continue;
      box.size = size;
      box.family = match[4];
      box.weight = match[1] === 'bold' ? 700 : Number(match[1]) || 400;
      box.lineHeight = match[3] ? pixels(match[3]) : undefined;
    } else if (name === 'font-family' && genericFamily.test(value)) {
      box.family = value;
    } else if (name === 'font-size' || name === 'line-height') {
      const n = pixels(value);
      if (n && name === 'line-height') box.lineHeight = n;
      if (n && n <= 96 && name === 'font-size') box.size = n;
    } else if (name === 'font-weight' && /^(?:normal|bold|[1-9]00)$/.test(value)) {
      box.weight = value === 'bold' ? 700 : Number(value) || 400;
    } else if (name === 'color') {
      const normalized = normalizeColor(value);
      if (normalized) box.color = normalized;
    } else if (name === 'background' || name === 'background-color') {
      const normalized = normalizeColor(value);
      if (normalized) {
        box.background = normalized;
        box.unsupportedBackground = false;
      } else {
        box.unsupportedBackground = true;
      }
    } else if (name === 'white-space') {
      box.preformatted = value !== 'normal';
    } else if (name === 'border' || name.startsWith('border-')) {
      const [width, style, paint, extra] = value.split(/\s+/);
      const n = pixels(width);
      const normalized = paint ? normalizeColor(paint) : undefined;
      if (n && n <= 16 && style === 'solid' && !extra && normalized) {
        for (const side of sides) {
          if (name === 'border' || name === 'border-' + side) box.borders[side] = { width: n, color: normalized };
        }
      }
    } else if (name === 'width' || name === 'min-height') {
      if (!/^\d{1,4}px$/.test(value)) continue;
      const n = Number(value.slice(0, -2));
      if (n && n <= 4096) box[name === 'width' ? 'width' : 'minHeight'] = n;
    } else if (name === 'padding' || name === 'margin') {
      const edges = spacing(value);
      if (edges) box[name] = edges;
    } else {
      const side = /^(padding|margin)-(top|right|bottom|left)$/.exec(name);
      const n = pixels(value);
      if (side && n !== undefined) {
        const edges = side[1] === 'padding' ? box.padding : box.margin;
        edges[sides.indexOf(side[2] as Side)] = n;
      }
    }
  }
}

function attribute(node: Element, name: string) {
  return node.attrs.find(item => item.name === name)?.value ?? '';
}

function styleFor(node: Element, rules: Rule[], parent?: Box): Box {
  const level = /^h[1-6]$/.test(node.tagName) ? Number(node.tagName[1]) : 0;
  const size = (parent?.size ?? 16) * (headingScale[level] || 1);
  const box: Box = {
    size, weight: level ? 700 : parent?.weight ?? 400, family: parent?.family ?? 'serif',
    color: parent?.color ?? 'CanvasText', lineHeight: parent?.lineHeight,
    borders: {}, padding: zero(), margin: parent ? zero() : [8, 8, 8, 8],
  };
  if (level || node.tagName === 'p') box.margin = [-1, 0, -1, 0];
  const classes = new Set(attribute(node, 'class').split(/\s+/));
  const id = attribute(node, 'id');
  const matches = (s: string) => s === node.tagName || (s.startsWith('.') && classes.has(s.slice(1))) ||
    (s.startsWith('#') && s.slice(1) === id);
  for (const rule of rules) if (matches(rule.selector)) apply(box, rule.declarations);
  apply(box, attribute(node, 'style'));
  const naturalMargin = Math.round(box.size * (level === 1 ? 0.67 : 1));
  if (box.margin[0] < 0) box.margin[0] = naturalMargin;
  if (box.margin[2] < 0) box.margin[2] = naturalMargin;
  return box;
}

function plainText(node: Element) {
  return node.childNodes.map(child => child.nodeName === '#text' && 'value' in child ? child.value : '').join('');
}

function readRules(styles: Element[]): Rule[] | undefined {
  const rules: Rule[] = [];
  let remaining = 16_384;
  for (const style of styles) {
    const raw = plainText(style);
    remaining -= raw.length;
    if (remaining < 0) return;
    const css = raw.replace(/\/\*[\s\S]*?\*\//g, ' ').trim();
    if (!css) continue;
    if (css.includes('@') || !css.endsWith('}')) return;
    for (const block of css.slice(0, -1).split('}')) {
      const [selectors, declarations, extra] = block.split('{');
      if (!declarations || extra !== undefined) return;
      const unique = new Set(selectors.split(',').map(selector => selector.trim()));
      for (const selector of unique) {
        if (rules.length >= 64 || !/^[.#]?[a-zA-Z][\w-]{0,63}$/.test(selector)) return;
        rules.push({ selector, declarations, priority: selector[0] === '#' ? 2 : selector[0] === '.' ? 1 : 0 });
      }
    }
  }
  return rules.sort((a, b) => a.priority - b.priority);
}

function graphemes(text: string): string[] {
  const Segmenter = (Intl as typeof Intl & {
    Segmenter?: new (locale?: string, options?: { granularity: 'grapheme' }) => {
      segment: (input: string) => Iterable<{ segment: string }>;
    };
  }).Segmenter;
  if (Segmenter) {
    return Array.from(new Segmenter(undefined, { granularity: 'grapheme' }).segment(text), part => part.segment);
  }
  return Array.from(text);
}

// Split by measured advances. The measurement surface never receives markup,
// stylesheet input, source-specified font names or raster content.
function lines(text: string, width: number, size: number, measure?: Measure): string[] {
  const result: string[] = [];
  const advances = new Map<string, number>();
  let line = '';
  let used = 0;
  for (const cluster of graphemes(text)) {
    let advance = advances.get(cluster);
    if (advance === undefined) {
      advance = measure?.(cluster) ?? (cluster.charCodeAt(0) < 128 ? size * 0.6 : size);
      advances.set(cluster, advance);
    }
    if (line && used + advance > width) {
      result.push(line.trimEnd());
      line = '';
      used = 0;
    }
    if (!line && cluster === ' ') continue;
    line += cluster;
    used += advance;
  }
  if (line) result.push(line);
  return result;
}

function escapeText(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const policy = "default-src 'none'; style-src 'none'; script-src 'none'; font-src 'none'; img-src 'none'; " +
  "connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
const prologue = '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="' + policy +
  '"><meta name="referrer" content="no-referrer"><meta charset="utf-8">' +
  '<meta name="color-scheme" content="only light"></head><body marginwidth="0" marginheight="0">';

function rect(x: number, y: number, width: number, height: number, fill: string) {
  return '<rect x="' + x + '" y="' + y + '" width="' + width + '" height="' + height +
    '" fill="' + fill + '" aria-hidden="true"/>';
}

function paintBox(parts: string[], box: Box, x: number, y: number, w: number, h: number) {
  if (box.background) parts.push(rect(x, y, w, h, box.background));
  const { top, right, bottom, left } = box.borders;
  if (top) parts.push(rect(x, y, w, top.width, top.color));
  if (bottom) parts.push(rect(x, y + h - bottom.width, w, bottom.width, bottom.color));
  if (left) parts.push(rect(x, y, left.width, h, left.color));
  if (right) parts.push(rect(x + w - right.width, y, right.width, h, right.color));
}

function insets(box: Box): Edges {
  return sides.map((side, i) => box.padding[i] + (box.borders[side]?.width ?? 0)) as Edges;
}

// Only fixed presentation primitives are emitted. There is no foreignObject,
// style attribute, author markup, URL, identifier, event or active SVG feature.
function draw(body: Box, items: Block[], viewport: number): string {
  const requestedWidth = Number.isFinite(viewport) ? Math.max(1, Math.floor(viewport)) : 640;
  const bodyInsets = insets(body);
  const left = body.margin[3] + bodyInsets[3];
  const right = body.margin[1] + bodyInsets[1];
  const minBlockWidth = items.reduce((max, { box }) => {
    const inset = insets(box);
    return Math.max(max, left + box.margin[3] + inset[3] + 1 + inset[1] + box.margin[1] + right);
  }, left + right + 1);
  const width = Math.max(requestedWidth, minBlockWidth);
  const available = Math.max(1, Math.min(body.width ?? width, width - left - right));
  const measure = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1).getContext('2d') : null;
  const parts: string[] = [];
  let y = body.margin[0] + bodyInsets[0];
  let previous = 0;
  for (const { tag, text, box } of items) {
    const x = left + box.margin[3];
    const inset = insets(box);
    const space = available - box.margin[1] - box.margin[3] - inset[1] - inset[3];
    const contentWidth = Math.max(1, Math.min(box.width ?? available, space));
    const w = contentWidth + inset[1] + inset[3];
    const lineHeight = Math.max(box.size, box.lineHeight ?? Math.ceil(box.size * 1.25));
    const level = /^h[1-6]$/.test(tag) ? Number(tag[1]) : 0;
    const group = level ? '<g role="heading" aria-level="' + level + '">'
      : tag === 'article' ? '<g role="article">' : '<g>';
    if (measure) measure.font = box.weight + ' ' + box.size + 'px ' + box.family;
    const rows = lines(text, contentWidth, box.size, measure ? char => measure.measureText(char).width : undefined);
    y += Math.max(previous, box.margin[0]);
    const height = inset[0] + Math.max(box.minHeight ?? 0, rows.length * lineHeight) + inset[2];
    parts.push(group);
    paintBox(parts, box, x, y, w, height);
    let baseline = y + inset[0] + lineHeight / 2;
    for (const line of rows) {
      parts.push('<text x="' + (x + inset[3]) + '" y="' + baseline + '" dominant-baseline="central" font-size="' +
        box.size + '" font-family="' + box.family + '" font-weight="' + box.weight + '" fill="' + box.color +
        '">' + escapeText(line) + '</text>');
      baseline += lineHeight;
    }
    parts.push('</g>');
    y += height;
    previous = box.margin[2];
  }
  const contentHeight = Math.max(body.minHeight ?? 0, y + previous - body.margin[0] - bodyInsets[0]);
  const bodyHeight = bodyInsets[0] + contentHeight + bodyInsets[2];
  const height = Math.ceil(body.margin[0] + bodyHeight + body.margin[2]);
  const surface: string[] = [];
  paintBox(surface, body, body.margin[3], body.margin[0], available + bodyInsets[1] + bodyInsets[3], bodyHeight);
  const svgWidth = width > requestedWidth ? String(width) : '100%';
  return prologue + '<svg width="' + svgWidth + '" height="' + height + '" role="document">' +
    '<rect width="100%" height="100%" fill="' + (body.background ?? 'Canvas') + '" aria-hidden="true"/>' +
    surface.join('') + parts.join('') + '</svg></body></html>';
}

/** Build a bounded view of flat text reports after the existing passive HTML pass.
 * Richer documents keep their original sandboxed table, list and inline semantics.
 */
export function reportPresentation(root: Element): ((width: number) => string) | undefined {
  const children = root.childNodes.filter((child): child is Element => 'tagName' in child);
  const body = children.find(child => child.tagName === 'body');
  const head = children.find(child => child.tagName === 'head');
  if (!body || !head || body.childNodes.length > 1024) return;
  if (attribute(root, 'dir').trim() || attribute(root, 'lang').trim() || attribute(root, 'style').trim()) return;
  if (attribute(body, 'dir').trim() || attribute(body, 'lang').trim()) return;
  const styles: Element[] = head.childNodes.filter((child): child is Element =>
    'tagName' in child && child.tagName === 'style');
  const content: Element[] = [];
  let budget = 32_768;
  let styled = !!attribute(body, 'style');
  for (const node of body.childNodes) {
    if (!('tagName' in node)) {
      if ('value' in node && node.value.trim()) return;
      continue;
    }
    if (node.tagName === 'style') { styles.push(node); continue; }
    if (!blocks.has(node.tagName) || node.childNodes.some(child => child.nodeName !== '#text')) return;
    if (attribute(node, 'dir').trim() || attribute(node, 'lang').trim()) return;
    if (attribute(node, 'style')) styled = true;
    budget -= plainText(node).length;
    if (budget < 0 || content.length >= 256) return;
    content.push(node);
  }
  if (!content.length || (!styled && !styles.length)) return;
  const rules = readRules(styles);
  if (!rules || (!rules.length && !styled) || rules.some(rule => rule.selector.toLowerCase() === 'html')) return;
  const base = styleFor(body, rules);
  if (base.preformatted) return;
  const items: Block[] = [];
  for (const node of content) {
    const box = styleFor(node, rules, base);
    if ((box.unsupportedBackground && box.color !== 'CanvasText') || box.preformatted) return;
    items.push({
      tag: node.tagName,
      text: plainText(node).trim().replace(/\s+/g, ' '),
      box,
    });
  }
  if (base.unsupportedBackground && items.some(item => item.box.color !== 'CanvasText')) return;
  return width => draw(base, items, width);
}
