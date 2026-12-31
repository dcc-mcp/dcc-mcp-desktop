import { describe, expect, it, vi } from 'vitest';
import {
  computeContrastRatio,
  runDomUiAudit,
  interactiveConflict,
  isAuditInteractiveCandidate,
  parseCssColor,
} from './uiAuditRuntime';

describe('uiAuditRuntime color & contrast math', () => {
  it('shares the SDK color model and applies translucent foregrounds only once', () => {
    const white = parseCssColor('#fff')!;
    const translucent = parseCssColor('rgba(0, 0, 0, 0.5)')!;
    expect(computeContrastRatio(translucent, white)).toBeCloseTo(3.98, 2);
    expect(computeContrastRatio(parseCssColor('transparent')!, white)).toBe(1);
  });

  it('audits text against the composited background and excludes hidden labels', () => {
    const surface = { nodeType: 1, style: { backgroundColor: 'rgb(255, 255, 255)' } };
    const text = {
      nodeType: 1, tagName: 'SPAN', parentElement: surface,
      childNodes: [{ nodeType: 3, textContent: 'Status' }],
      getAttribute: (name: string) => name === 'data-testid' ? 'status' : null,
      closest: () => null,
      getBoundingClientRect: () => ({ x: 10, y: 10, width: 60, height: 20 }),
      style: {
        opacity: '1', fontSize: '12px', fontFamily: 'System, sans-serif',
        color: 'rgba(255, 255, 255, 0.5)', backgroundColor: 'rgba(0, 0, 0, 0.5)',
      },
    };
    const hidden = { ...text, style: { ...text.style, display: 'none' } };
    const root = {
      querySelector: () => null,
      querySelectorAll: (selector: string) => selector === '*' ? [text, hidden] : [],
    } as unknown as ParentNode;
    vi.stubGlobal('Node', { TEXT_NODE: 3 });
    vi.stubGlobal('window', {
      innerWidth: 800, innerHeight: 500, location: { href: '' },
      getComputedStyle: (node: typeof text) => node.style,
    });
    try {
      const report = runDomUiAudit(root);
      expect(report.metrics.visibleElements).toBe(1);
      expect(report.metrics.uniqueFontFamilies).toEqual(['System']);
      expect(report.issues).toContainEqual(expect.objectContaining({
        rule: 'contrast.text-legibility', selector: '[data-testid="status"]', severity: 'error',
        details: expect.objectContaining({ ratio: expect.closeTo(2.16, 1) }),
      }));
      text.style.color = 'rgb(0, 0, 0)';
      expect(runDomUiAudit(root).issues.filter(issue => issue.category === 'contrast')).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('parses rgb and rgba strings accurately', () => {
    expect(parseCssColor('rgb(236, 236, 239)')).toEqual({ r: 236, g: 236, b: 239, a: 1 });
    expect(parseCssColor('rgba(255, 255, 255, 0.5)')).toEqual({
      r: 255,
      g: 255,
      b: 255,
      a: 0.5,
    });
    expect(parseCssColor('invalid')).toBeNull();
  });

  it('verifies Magpie matte dark primary text exceeds WCAG AAA and muted text meets legible floor', () => {
    const canvas = { r: 27, g: 27, b: 30, a: 1 }; // #1b1b1e
    const primary = { r: 236, g: 236, b: 239, a: 1 }; // #ececef
    const muted = { r: 142, g: 142, b: 147, a: 1 }; // #8e8e93
    const primaryRatio = computeContrastRatio(primary, canvas);
    const mutedRatio = computeContrastRatio(muted, canvas);
    expect(primaryRatio).toBeGreaterThan(14);
    expect(mutedRatio).toBeGreaterThan(4.5);
  });
});

describe('seed 306615618 · history and composer hit targets', () => {
  const peers = { nested: false, sameLayer: true, sameRow: true };
  const target = (x: number, width: number, y = 0) => ({ x, width, y, height: 30 });

  it.each([188, 216])('flags a pin positioned over a full-width %ipx history button', width => {
    // Synthetic negative control for steps 13 and 27.
    const pin = target(width - 32, 32);
    expect(interactiveConflict(target(0, width), pin, peers)).toBe('overlap');
    expect(interactiveConflict(target(0, width - 36), pin, peers)).toBeNull();
  });

  // Model the failure at the edge of the effort selector (steps 38–40).
  // The fixtures are synthetic and intentionally exercise both thresholds.
  it.each([
    [-8, 'overlap'], [-1, 'overlap'], [0, 'spacing'], [1, 'spacing'], [2, null], [4, null],
  ] as const)('checks an action gap of %i CSS pixels', (gap, expected) => {
    const effort = target(325, 56);
    const ring = target(381 + gap, 30);
    expect(interactiveConflict(effort, ring, peers)).toBe(expected);
    expect(interactiveConflict(ring, effort, peers)).toBe(expected);
  });

  it('keeps adjacent rows and the original tolerance outside compact controls', () => {
    expect(interactiveConflict(target(0, 56), target(12, 30, 32), peers)).toBeNull();
    const unrelated = { ...peers, sameRow: false };
    expect(interactiveConflict(target(0, 56), target(51, 30), unrelated)).toBeNull();
    expect(interactiveConflict(target(0, 56), target(50, 30), unrelated)).toBe('overlap');
  });

  it('distinguishes a nested control or popover from overlapping sibling targets', () => {
    const parent = target(0, 196);
    const inside = target(160, 28);
    expect(interactiveConflict(parent, inside, { ...peers, nested: true })).toBeNull();
    expect(interactiveConflict(parent, inside, { ...peers, sameLayer: false })).toBeNull();
    expect(interactiveConflict(parent, inside, { ...peers, sameRow: false })).toBe('overlap');
  });
});

describe('isAuditInteractiveCandidate', () => {
  const control = (opts: {
    tagName?: string;
    role?: string | null;
    disabled?: boolean;
    inert?: boolean;
    ariaHidden?: boolean;
  } = {}) => ({
    tagName: opts.tagName ?? 'BUTTON',
    getAttribute: (name: string) => {
      if (name === 'role') return opts.role ?? null;
      if (name === 'aria-hidden') return opts.ariaHidden ? 'true' : null;
      return null;
    },
    hasAttribute: (name: string) => name === 'disabled' && Boolean(opts.disabled),
    closest: (selector: string) => (selector === '[inert]' && opts.inert ? {} : null),
  });

  it('excludes native inert subtrees such as an exiting sidebar drawer', () => {
    expect(isAuditInteractiveCandidate(control({ inert: true }))).toBe(false);
    expect(isAuditInteractiveCandidate(control({ inert: true, ariaHidden: true }))).toBe(false);
    expect(isAuditInteractiveCandidate(control({ disabled: true }))).toBe(false);
  });

  it('keeps live interactive controls audited even if bare aria-hidden is set', () => {
    expect(isAuditInteractiveCandidate(control())).toBe(true);
    expect(isAuditInteractiveCandidate(control({ ariaHidden: true }))).toBe(true);
    expect(isAuditInteractiveCandidate(control({ tagName: 'DIV', role: 'button' }))).toBe(true);
    expect(isAuditInteractiveCandidate(control({ tagName: 'DIV' }))).toBe(false);
  });
});
