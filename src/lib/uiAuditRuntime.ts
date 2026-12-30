/**
 * AI-Native Zero-Boilerplate UI/UX Self-Audit Runtime (`window.__DCC_UI_AUDIT__`).
 *
 * Instead of writing brittle per-feature E2E test assertions for every new button
 * or view, this runtime continuously evaluates universal geometric, typographic,
 * contrast, accessibility, semantic-conversation, and telemetry invariants on
 * whatever DOM is currently rendered.
 *
 * Designed to be queried by:
 * 1. Autonomous headless crawlers (`scripts/ai-ui-audit.mjs` / `npm run audit:ui`)
 * 2. Live desktop agents over WebView2 CDP / StageCut capture pipelines
 * 3. Multimodal VLM aesthetic critics consuming the exported JSON + annotated PNGs
 */

import { getTelemetrySummary, type TelemetrySummary } from './telemetryLogger';

export type AuditSeverity = 'error' | 'warn' | 'info';

export type AuditCategory =
  | 'layout'
  | 'typography'
  | 'spacing'
  | 'contrast'
  | 'accessibility'
  | 'conversation'
  | 'live-call'
  | 'telemetry';

export interface AuditRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface UiAuditIssue {
  id: string;
  rule: string;
  category: AuditCategory;
  severity: AuditSeverity;
  message: string;
  selector: string;
  rect?: AuditRect;
  details?: Record<string, unknown>;
}

export interface UiAuditMetrics {
  viewport: { width: number; height: number };
  theme: string;
  visibleElements: number;
  interactiveElements: number;
  fontSizeHistogram: Record<string, number>;
  uniqueFontFamilies: string[];
  score: number;
}

export interface UiAuditReport {
  timestamp: string;
  url: string;
  passed: boolean;
  metrics: UiAuditMetrics;
  counts: { error: number; warn: number; info: number };
  issues: UiAuditIssue[];
  telemetry: TelemetrySummary;
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function parseCssColor(raw: string): RgbColor | null {
  const m = raw
    .trim()
    .match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i);
  if (!m) return null;
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: m[4] === undefined ? 1 : Number(m[4]),
  };
}

function relativeLuminance(c: RgbColor): number {
  const toLinear = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(c.r) + 0.7152 * toLinear(c.g) + 0.0722 * toLinear(c.b);
}

export function computeContrastRatio(fg: RgbColor, bg: RgbColor): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
}

function blendOver(fg: RgbColor, bg: RgbColor): RgbColor {
  const a = Math.max(0, Math.min(1, fg.a));
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function resolveEffectiveBg(el: Element): RgbColor {
  const fallback: RgbColor = { r: 27, g: 27, b: 30, a: 1 };
  const layers: RgbColor[] = [];
  let cur: Element | null = el;
  while (cur && cur.nodeType === 1) {
    const style = window.getComputedStyle(cur);
    const parsed = parseCssColor(style.backgroundColor);
    if (parsed && parsed.a > 0) {
      layers.push(parsed);
      if (parsed.a >= 0.99) break;
    }
    cur = cur.parentElement;
  }
  let acc = fallback;
  for (let i = layers.length - 1; i >= 0; i -= 1) {
    acc = blendOver(layers[i], acc);
  }
  return acc;
}

function buildSelector(el: Element): string {
  const testId = el.getAttribute('data-testid');
  if (testId) return `[data-testid="${testId}"]`;
  const slot = el.getAttribute('data-dcc-slot');
  if (slot) return `${el.tagName.toLowerCase()}[data-dcc-slot="${slot}"]`;
  if (el.id) return `#${el.id}`;
  const aria = el.getAttribute('aria-label');
  if (aria) return `${el.tagName.toLowerCase()}[aria-label="${aria.slice(0, 32)}"]`;
  const tag = el.tagName.toLowerCase();
  const cls = typeof el.className === 'string'
    ? el.className
        .split(/\s+/)
        .filter((c) => c && !c.includes(':') && !c.includes('[') && c.length < 24)
        .slice(0, 2)
        .join('.')
    : '';
  return cls ? `${tag}.${cls}` : tag;
}

function isElementVisible(el: Element): boolean {
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0.5 && rect.height > 0.5;
}

function rectOf(el: Element): AuditRect {
  const r = el.getBoundingClientRect();
  return {
    x: Math.round(r.x),
    y: Math.round(r.y),
    width: Math.round(r.width),
    height: Math.round(r.height),
  };
}

function clipRectToScrollAncestors(el: Element, rect: AuditRect): AuditRect | null {
  let left = rect.x;
  let top = rect.y;
  let right = rect.x + rect.width;
  let bottom = rect.y + rect.height;
  let parent = el.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const cs = window.getComputedStyle(parent);
    const clipsX = cs.overflowX === 'hidden' || cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'clip';
    const clipsY = cs.overflowY === 'hidden' || cs.overflowY === 'auto' || cs.overflowY === 'scroll' || cs.overflowY === 'clip';
    if (clipsX || clipsY) {
      const pr = parent.getBoundingClientRect();
      if (clipsX) {
        left = Math.max(left, pr.left);
        right = Math.min(right, pr.right);
      }
      if (clipsY) {
        top = Math.max(top, pr.top);
        bottom = Math.min(bottom, pr.bottom);
      }
      if (right - left <= 2 || bottom - top <= 2) return null;
    }
    parent = parent.parentElement;
  }
  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.round(right - left),
    height: Math.round(bottom - top),
  };
}

/**
 * Identify live controls that participate in hit-testing and accessibility audits.
 * Native HTML `inert` disables pointer hit-testing, focus, and assistive-tech
 * exposure (for example, an exiting drawer still animating behind a rail).
 * Bare `aria-hidden="true"` without `inert` stays included so mis-hidden live
 * controls cannot bypass overlap checks.
 */
export function isAuditInteractiveCandidate(el: {
  tagName: string;
  getAttribute: (name: string) => string | null;
  hasAttribute: (name: string) => boolean;
  closest: (selector: string) => unknown;
}): boolean {
  const tag = el.tagName.toLowerCase();
  const isInteractive =
    tag === 'button' ||
    tag === 'a' ||
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    el.getAttribute('role') === 'button';
  if (!isInteractive || el.hasAttribute('disabled')) return false;
  return !el.closest('[inert]');
}

/** Compare clipped hit areas, independently of their text or test selectors. */
export function interactiveConflict(
  a: AuditRect, b: AuditRect,
  relation: { sameLayer: boolean; nested: boolean; sameRow: boolean },
): 'overlap' | 'spacing' | null {
  if (!relation.sameLayer || relation.nested) return null;
  const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (overlapY < 6) return null;
  if (overlapX >= 6 || (relation.sameRow && overlapX > 0)) return 'overlap';
  // Reserve at least two pixels between adjacent actions in a compact row.
  return relation.sameRow && overlapX > -2 ? 'spacing' : null;
}

export function runDomUiAudit(root: ParentNode = document): UiAuditReport {
  const issues: UiAuditIssue[] = [];
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
  const theme =
    (typeof document !== 'undefined' && document.documentElement.dataset.theme) || 'dark';

  const allElements = Array.from(root.querySelectorAll('*'));
  let visibleElements = 0;
  const interactiveBoxes: Array<{ el: Element; rect: AuditRect; selector: string }> = [];
  const fontSizeHistogram: Record<string, number> = {};
  const fontFamilies = new Set<string>();

  let issueSeq = 1;
  const pushIssue = (issue: Omit<UiAuditIssue, 'id'>) => {
    if (issues.length >= 120) return;
    issues.push({ id: `aud_${issueSeq++}`, ...issue });
  };

  // 0. Fatal React Error Boundary crash check (caught render errors MUST fail UI audit gates!)
  const errorBoundaryEl = root.querySelector('[data-testid="root-error-boundary"]');
  if (errorBoundaryEl) {
    const errPreview = (errorBoundaryEl.querySelector('pre')?.textContent || '')
      .trim()
      .slice(0, 160);
    pushIssue({
      rule: 'runtime.error-boundary-triggered',
      category: 'layout',
      severity: 'error',
      message: `RootErrorBoundary is active (caught render crash): ${errPreview || 'unknown error'}`,
      selector: '[data-testid="root-error-boundary"]',
      rect: rectOf(errorBoundaryEl),
    });
  }

  for (const el of allElements) {
    if (!isElementVisible(el)) continue;
    visibleElements += 1;

    const style = window.getComputedStyle(el);
    const rect = rectOf(el);
    const tag = el.tagName.toLowerCase();
    const selector = buildSelector(el);

    // 1. Typography floor & font distribution (text-bearing leaf nodes)
    const directText = Array.from(el.childNodes)
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent?.trim() ?? '')
      .join(' ')
      .trim();

    if (directText.length > 0) {
      const fontSizePx = Number.parseFloat(style.fontSize);
      if (Number.isFinite(fontSizePx)) {
        const bucket = `${Math.round(fontSizePx)}px`;
        fontSizeHistogram[bucket] = (fontSizeHistogram[bucket] ?? 0) + 1;
        if (fontSizePx < 9.5) {
          pushIssue({
            rule: 'typography.min-font-size',
            category: 'typography',
            severity: 'warn',
            message: `Text "${directText.slice(0, 28)}" renders at ${fontSizePx}px (< 9.5px floor)`,
            selector,
            rect,
            details: { fontSizePx },
          });
        }
      }
      const primaryFamily = style.fontFamily.split(',')[0]?.trim().replace(/['"]/g, '');
      if (primaryFamily) fontFamilies.add(primaryFamily);

      // Contrast check for body/label text
      const fg = parseCssColor(style.color);
      if (fg && fg.a > 0.2) {
        const bg = resolveEffectiveBg(el);
        const effectiveFg = fg.a < 0.99 ? blendOver(fg, bg) : fg;
        const ratio = computeContrastRatio(effectiveFg, bg);
        const isLarge = fontSizePx >= 18 || (fontSizePx >= 14 && Number(style.fontWeight) >= 600);
        const minRatio = isLarge ? 3.0 : 3.5;
        if (ratio < minRatio && !el.closest('[disabled], [aria-disabled="true"]')) {
          pushIssue({
            rule: 'contrast.text-legibility',
            category: 'contrast',
            severity: ratio < 2.4 ? 'error' : 'warn',
            message: `Low contrast (${ratio}:1 < ${minRatio}:1) on "${directText.slice(0, 24)}"`,
            selector,
            rect,
            details: { ratio, minRatio, fg: style.color },
          });
        }
      }

      // Truncation without tooltip check
      if (
        style.textOverflow === 'ellipsis' &&
        el.scrollWidth > el.clientWidth + 2 &&
        !el.getAttribute('title') &&
        !el.closest('[title]')
      ) {
        pushIssue({
          rule: 'typography.truncated-without-tooltip',
          category: 'typography',
          severity: 'info',
          message: `Truncated label "${directText.slice(0, 24)}" has no title tooltip`,
          selector,
          rect,
        });
      }
    }

    // 2. Viewport horizontal clipping check (exclude intentionally scrollable containers)
    if (
      rect.width > 12 &&
      rect.x + rect.width > vw + 6 &&
      style.overflowX !== 'auto' &&
      style.overflowX !== 'scroll' &&
      !el.closest('[style*="overflow"]')
    ) {
      pushIssue({
        rule: 'layout.viewport-horizontal-clip',
        category: 'layout',
        severity: 'warn',
        message: `Element extends ${Math.round(rect.x + rect.width - vw)}px past right viewport edge`,
        selector,
        rect,
      });
    }

    // 2b. Narrow rail scrollbar & horizontal leak guardrail (prevents thick native Windows scrollbars squeezing narrow columns)
    const isScrollableY = style.overflowY === 'auto' || style.overflowY === 'scroll';
    if (isScrollableY && rect.width > 0 && rect.width <= 140) {
      const scrollbarWidth = el instanceof HTMLElement ? el.offsetWidth - el.clientWidth : 0;
      if (scrollbarWidth > 10) {
        pushIssue({
          rule: 'layout.narrow-column-scrollbar',
          category: 'layout',
          severity: 'error',
          message: `Narrow column (${rect.width}px) shows ${scrollbarWidth}px native scrollbar; apply .dcc-scroll-none or .dcc-scroll-thin`,
          selector,
          rect,
          details: { width: rect.width, scrollbarWidth },
        });
      }
      if (el.scrollWidth > el.clientWidth + 2) {
        pushIssue({
          rule: 'layout.narrow-column-horizontal-leak',
          category: 'layout',
          severity: 'error',
          message: `Narrow column (${rect.width}px) overflows horizontally (${el.scrollWidth}px > ${el.clientWidth}px)`,
          selector,
          rect,
          details: { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth },
        });
      }
    }

    // 2c. Active dialog viewport bounds guardrail
    if (el.getAttribute('role') === 'dialog') {
      if (rect.x < -2 || rect.y < -2 || rect.x + rect.width > vw + 2 || rect.y + rect.height > vh + 2) {
        pushIssue({
          rule: 'layout.dialog-viewport-bounds',
          category: 'layout',
          severity: 'error',
          message: `Dialog extends outside viewport (${rect.x},${rect.y} ${rect.width}x${rect.height} vs ${vw}x${vh})`,
          selector,
          rect,
        });
      }
    }

    // 3. Interactive element ergonomics & accessibility
    if (isAuditInteractiveCandidate(el)) {
      const clipped = clipRectToScrollAncestors(el, rect);
      if (clipped) {
        interactiveBoxes.push({ el, rect: clipped, selector });
      }

      if (rect.width < 18 || rect.height < 18) {
        pushIssue({
          rule: 'spacing.min-hit-target',
          category: 'spacing',
          severity: 'warn',
          message: `Interactive target is tiny (${rect.width}x${rect.height}px < 18px)`,
          selector,
          rect,
        });
      }

      if (tag === 'button') {
        const text = (el.textContent || '').trim();
        const hasLabel =
          text.length > 0 ||
          Boolean(el.getAttribute('aria-label')) ||
          Boolean(el.getAttribute('title'));
        if (!hasLabel) {
          pushIssue({
            rule: 'a11y.icon-button-label',
            category: 'accessibility',
            severity: 'warn',
            message: 'Icon-only button is missing aria-label and title',
            selector,
            rect,
          });
        }
      }
    }
  }

  // 4. Interactive element overlap detection (only between non-ancestor visible peers in the same stacking layer)
  const resolveOverlayLayer = (el: Element): Element | null => {
    const semanticOverlay = el.closest(
      'dialog[open], [role="dialog"], [role="menu"], [role="listbox"], [data-popover-surface], .dcc-composer-popover',
    );
    if (semanticOverlay) return semanticOverlay;
    let cur: Element | null = el;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const st = window.getComputedStyle(cur);
      const z = Number.parseInt(st.zIndex, 10);
      if ((st.position === 'fixed' || st.position === 'absolute') && Number.isFinite(z) && z >= 30) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  };

  // Resolve ancestors once per target, outside the pairwise comparison.
  const targets = interactiveBoxes.map(box => ({
    ...box,
    layer: resolveOverlayLayer(box.el),
    row: box.el.closest('.dcc-history-row, .dcc-composer-toolbar'),
  }));
  for (let i = 0; i < targets.length; i += 1) {
    const a = targets[i];
    for (let j = i + 1; j < targets.length; j += 1) {
      const b = targets[j];
      const conflict = interactiveConflict(a.rect, b.rect, {
        sameLayer: a.layer === b.layer,
        nested: a.el.contains(b.el) || b.el.contains(a.el),
        sameRow: Boolean(a.row && a.row === b.row && !a.layer),
      });
      if (conflict) {
        const overlap = conflict === 'overlap';
        pushIssue({
          rule: overlap ? 'layout.interactive-overlap' : 'spacing.adjacent-actions',
          category: overlap ? 'layout' : 'spacing',
          severity: 'error',
          message: (overlap ? 'Interactive controls overlap: ' : 'Adjacent actions need a 2px gap: ')
            + a.selector + ' and ' + b.selector,
          selector: a.selector,
          rect: a.rect,
          details: { otherSelector: b.selector, otherRect: b.rect },
        });
      }
    }
  }

  // 5. Semantic Conversation Invariant: zero ghost empty assistant turns!
  const assistantTurns = Array.from(root.querySelectorAll('[data-assistant-turn="true"]'));
  for (const block of assistantTurns) {
    if (!isElementVisible(block)) continue;
    const hasReply = Boolean(block.querySelector('[data-dcc-slot="reply"]'));
    const hasTyping = Boolean(block.querySelector('[data-testid="muse-typing-indicator"]'));
    const hasFailed = Boolean(block.querySelector('[data-testid="muse-failed-indicator"]'));
    const hasStatus = Boolean(block.querySelector('[data-turn-status]'));
    const hasTrace = Boolean(block.querySelector('details, [data-testid="activity-trace"]'));
    if (!hasReply && !hasTyping && !hasFailed && !hasStatus && !hasTrace) {
      pushIssue({
        rule: 'conversation.empty-assistant-turn',
        category: 'conversation',
        severity: 'error',
        message: 'Ghost assistant header rendered without reply, typing indicator, error, or trace',
        selector: buildSelector(block),
        rect: rectOf(block),
      });
    }
  }

  // 6. Telemetry error invariant
  const telemetry = getTelemetrySummary();
  if (telemetry.byLevel.error && telemetry.byLevel.error > 0) {
    pushIssue({
      rule: 'telemetry.runtime-errors',
      category: 'telemetry',
      severity: 'warn',
      message: `${telemetry.byLevel.error} runtime/API error(s) recorded in telemetry buffer`,
      selector: 'window.__DCC_TELEMETRY__',
      details: { lastError: telemetry.lastError },
    });
  }

  const counts = { error: 0, warn: 0, info: 0 };
  for (const issue of issues) {
    counts[issue.severity] += 1;
  }

  const score = Math.max(0, 100 - counts.error * 18 - counts.warn * 4 - counts.info * 1);

  return {
    timestamp: new Date().toISOString(),
    url: typeof window !== 'undefined' ? window.location.href : '',
    passed: counts.error === 0,
    metrics: {
      viewport: { width: vw, height: vh },
      theme,
      visibleElements,
      interactiveElements: interactiveBoxes.length,
      fontSizeHistogram,
      uniqueFontFamilies: Array.from(fontFamilies),
      score,
    },
    counts,
    issues,
    telemetry,
  };
}

export interface DccUiAuditGlobal {
  runFullAudit: () => UiAuditReport;
  version: string;
}

declare global {
  interface Window {
    __DCC_UI_AUDIT__?: DccUiAuditGlobal;
  }
}

export function installUiAuditBridge(): void {
  if (typeof window === 'undefined') return;
  window.__DCC_UI_AUDIT__ = {
    version: '1.0.0',
    runFullAudit: () => runDomUiAudit(document),
  };
}
