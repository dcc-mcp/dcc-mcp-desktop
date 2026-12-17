import { describe, expect, it } from 'vitest';
import { computeContrastRatio, parseCssColor } from './uiAuditRuntime';

describe('uiAuditRuntime color & contrast math', () => {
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
