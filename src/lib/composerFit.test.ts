import { describe, expect, it } from 'vitest';
import { fitComposerSlots } from './composerFit';

describe('fitComposerSlots', () => {
  const base = {
    widths: [140, 88, 92, 90],
    modelMinWidth: 84,
    iconWidth: 28,
    moreWidth: 28,
    gap: 4,
    isModel: [true, false, false, false],
    danger: [false, false, false, true],
    hasExtra: false,
  };

  it('keeps every slot expanded when available width suffices', () => {
    const res = fitComposerSlots({ ...base, available: 450 });
    expect(res.hidden.size).toBe(0);
    expect(res.iconOnly.size).toBe(0);
    expect(res.wrap).toBe(false);
  });

  it('shrinks non-model slots to icon-only right-to-left before hiding anything', () => {
    const res = fitComposerSlots({ ...base, available: 310 });
    expect(res.hidden.size).toBe(0);
    expect(res.iconOnly.has(3)).toBe(true);
    expect(res.iconOnly.has(2)).toBe(true);
    expect(res.iconOnly.has(0)).toBe(false);
  });

  it('never hides an active danger slot into the overflow menu', () => {
    const res = fitComposerSlots({ ...base, available: 185 });
    expect(res.hidden.has(3)).toBe(false);
    expect(res.iconOnly.has(3)).toBe(true);
    expect(res.hidden.has(2)).toBe(true);
  });

  it('degrades the model pill to icon-only and wraps only at extreme narrow widths', () => {
    const res = fitComposerSlots({ ...base, available: 60 });
    expect(res.iconOnly.has(0)).toBe(true);
    expect(res.wrap).toBe(true);
  });
});
