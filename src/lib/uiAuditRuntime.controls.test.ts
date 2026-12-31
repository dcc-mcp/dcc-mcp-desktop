import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearTelemetryLogs, logTelemetry } from './telemetryLogger';
import { installUiAuditBridge, runDomUiAudit } from './uiAuditRuntime';

// Geometry and computed colors are synthetic. No live document or browser is required.
class AuditNode {
  static readonly TEXT_NODE = 3;
  nodeType = 1;
  style: Partial<CSSStyleDeclaration> = {};
  attrs: Record<string, string> = {};
  tagName = 'SPAN';
  textContent = '';
  className = '';
  id = '';
  clientWidth = 60;
  scrollWidth = 60;
  offsetWidth = 60;
  parentElement?: AuditNode;
  row?: AuditNode;
  overlay?: AuditNode;
  reply = false;

  constructor(public x = 10, public y = 10, public width = 60, public height = 24) {}
  get childNodes() { return [{ nodeType: 3, textContent: this.textContent }]; }
  getAttribute(name: string) { return this.attrs[name] ?? null; }
  hasAttribute(name: string) { return name in this.attrs; }
  getBoundingClientRect() {
    const { x, y, width, height } = this;
    return { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height };
  }
  contains(other: AuditNode) { return other.parentElement === this; }
  closest(selector: string) {
    if (selector.includes('.dcc-history-row')) return this.row;
    if (selector.includes('[role="dialog"]')) return this.overlay;
    return null;
  }
  querySelector(selector: string) {
    if (selector === 'pre') return this.textContent ? { textContent: this.textContent } : null;
    return this.reply && selector.includes('reply') ? {} : null;
  }
}

function fixture(nodes: AuditNode[], turns: AuditNode[] = [], boundary?: AuditNode) {
  return {
    querySelector: () => boundary,
    querySelectorAll: (selector: string) => selector === '*' ? nodes : turns,
    documentElement: { dataset: { theme: 'light' } },
  } as unknown as Document;
}

describe('workspace audit of shared controls', () => {
  beforeEach(() => {
    vi.stubGlobal('Node', AuditNode);
    vi.stubGlobal('HTMLElement', AuditNode);
    vi.stubGlobal('document', fixture([]));
    vi.stubGlobal('window', {
      innerWidth: 800, innerHeight: 500, location: { href: '' },
      getComputedStyle: (node: AuditNode) => ({ backgroundColor: 'transparent', ...node.style }),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    clearTelemetryLogs();
  });

  it('composites translucent text and its actual parent layers only once', () => {
    const surface = new AuditNode();
    surface.style.backgroundColor = 'rgb(255, 255, 255)';
    const text = new AuditNode();
    text.parentElement = surface;
    text.textContent = 'Status';
    text.attrs['data-testid'] = 'status';
    text.style = { fontSize: '12px', fontFamily: 'System, sans-serif',
      color: 'rgba(255, 255, 255, 0.5)', backgroundColor: 'rgba(0, 0, 0, 0.5)' };
    const hidden = new AuditNode();
    hidden.style.display = 'none';
    const root = fixture([text, hidden]);
    const report = runDomUiAudit(root);
    expect(report.metrics.visibleElements).toBe(1);
    expect(report.metrics.uniqueFontFamilies).toEqual(['System']);
    expect(report.issues).toContainEqual(expect.objectContaining({
      rule: 'contrast.text-legibility', selector: '[data-testid="status"]', severity: 'error',
      details: expect.objectContaining({ ratio: expect.closeTo(2.16, 1) }),
    }));
    text.style.color = 'rgb(0, 0, 0)';
    expect(runDomUiAudit(root).issues).toEqual([]);
  });

  it('checks labels, ellipsis, narrow scroll surfaces and off-screen panels', () => {
    const text = new AuditNode(790);
    text.textContent = 'Quota';
    text.className = 'label truncate';
    text.style = { color: '#999', backgroundColor: '#fff', fontSize: '9px', fontFamily: 'System',
      textOverflow: 'ellipsis', overflowY: 'auto' };
    text.offsetWidth = 75;
    text.scrollWidth = 80;
    const panel = new AuditNode(-8);
    panel.attrs = { role: 'dialog', 'data-dcc-slot': 'status' };
    const root = fixture([panel, text]);
    const report = runDomUiAudit(root);
    expect(report.issues.map(issue => issue.rule)).toEqual(expect.arrayContaining([
      'layout.dialog-viewport-bounds', 'layout.narrow-column-scrollbar',
      'layout.narrow-column-horizontal-leak', 'layout.viewport-horizontal-clip',
      'typography.truncated-without-tooltip', 'typography.min-font-size',
    ]));
    expect(report.issues).toContainEqual(expect.objectContaining({
      selector: 'span.label.truncate', severity: 'warn', category: 'contrast',
    }));
    text.attrs.title = 'Quota';
    text.style.fontSize = '18px';
    const updated = runDomUiAudit(root).issues;
    expect(updated.some(issue => issue.category === 'typography')).toBe(false);
    expect(updated.find(issue => issue.category === 'contrast')?.details?.minRatio).toBe(3);
  });

  it('audits only visible button intersections within a shared layer', () => {
    const row = new AuditNode(0, 0, 110, 48);
    row.style = { overflowX: 'hidden', overflowY: 'auto' };
    const action = (x: number) => {
      const button = new AuditNode(x, 10, 26);
      button.tagName = 'BUTTON';
      button.row = button.parentElement = row;
      button.attrs['aria-label'] = 'Pin';
      return button;
    };
    const first = action(0);
    const second = action(24);
    const obscured = action(109);
    const overlay = action(0);
    overlay.overlay = new AuditNode();
    const tiny = action(80);
    tiny.id = 'more';
    tiny.width = 14;
    tiny.attrs = {};
    const root = fixture([first, second, tiny, obscured, overlay]);
    const report = runDomUiAudit(root);
    expect(report.metrics.interactiveElements).toBe(4);
    expect(report.issues.map(issue => issue.rule).sort()).toEqual([
      'a11y.icon-button-label', 'layout.interactive-overlap', 'spacing.min-hit-target',
    ]);
    second.x = 27;
    tiny.attrs.title = 'More';
    tiny.width = 20;
    expect(runDomUiAudit(root).issues.map(i => i.rule)).toEqual(['spacing.adjacent-actions']);
    second.x = 28;
    expect(runDomUiAudit(root).issues).toEqual([]);
  });

  it('distinguishes floating actions from peers in a single-axis scroll region', () => {
    const strip = new AuditNode(0, 0, 150, 40);
    strip.style = { overflowX: 'visible', overflowY: 'clip' };
    const layer = new AuditNode();
    layer.style = { position: 'fixed', zIndex: '40' };
    const first = new AuditNode();
    const second = new AuditNode();
    for (const node of [first, second]) {
      node.tagName = 'BUTTON';
      node.textContent = 'Confirm';
      node.style = { fontFamily: 'System', fontWeight: '600', fontSize: '14px', color: '#fff' };
    }
    first.parentElement = strip;
    second.parentElement = layer;
    const root = fixture([first, second]);
    expect(runDomUiAudit(root).issues).toEqual([]);
    layer.style.zIndex = '2';
    expect(runDomUiAudit(root).issues.map(issue => issue.rule)).toEqual(['layout.interactive-overlap']);
    first.y = 39;
    expect(runDomUiAudit(root).metrics.interactiveElements).toBe(1);
  });

  it('keeps a visible panel inside the viewport and ignores hidden conversation placeholders', () => {
    const dialog = new AuditNode(720, 450, 80, 50);
    dialog.attrs.role = 'dialog';
    const placeholder = new AuditNode();
    placeholder.style.visibility = 'hidden';
    const root = fixture([dialog], [placeholder]);
    expect(runDomUiAudit(root).passed).toBe(true);
    dialog.y += 8;
    expect(runDomUiAudit(root).issues.map(issue => issue.rule)).toEqual(['layout.dialog-viewport-bounds']);
  });

  it('retains host checks for crash boundaries, empty turns and runtime errors through the bridge', () => {
    const error = new AuditNode();
    const turn = new AuditNode();
    vi.stubGlobal('document', fixture([], [turn], error));
    logTelemetry({ category: 'ui', level: 'error', action: 'synthetic' });
    installUiAuditBridge();
    const report = window.__DCC_UI_AUDIT__!.runFullAudit();
    expect(report.passed).toBe(false);
    expect(report.issues.map(issue => issue.rule)).toEqual([
      'runtime.error-boundary-triggered', 'conversation.empty-assistant-turn', 'telemetry.runtime-errors',
    ]);
    error.textContent = 'Synthetic error';
    expect(window.__DCC_UI_AUDIT__!.runFullAudit().issues[0].message).toContain('Synthetic error');
    turn.reply = true;
    expect(runDomUiAudit(fixture([], [turn])).passed).toBe(true);
    expect(runDomUiAudit(fixture([], Array(128).fill(error))).issues).toHaveLength(120);
  });

  it('accepts an empty snapshot outside a mounted host', () => {
    vi.unstubAllGlobals();
    expect(() => installUiAuditBridge()).not.toThrow();
    const report = runDomUiAudit(fixture([]));
    expect(report.passed).toBe(true);
    expect(report.metrics.viewport).toEqual({ width: 1280, height: 720 });
  });
});
