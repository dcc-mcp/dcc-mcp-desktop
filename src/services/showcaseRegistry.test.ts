import { describe, expect, it } from 'vitest';
import { getBundledAppVersion, getShowcaseEntry, listShowcaseVersions } from './showcaseRegistry';

describe('version-scoped highlights', () => {
  it('never substitutes an older showcase when a version is unknown', () => {
    expect(getShowcaseEntry('9.9.999')).toBeNull();
    expect(getShowcaseEntry('0.1.11')?.showcase?.version).toBe('0.1.11');
  });

  it('includes the running release and its own offline notes, even without a showcase', () => {
    const bundled = getBundledAppVersion();
    expect(getShowcaseEntry()?.version).toBe(bundled);
    expect(listShowcaseVersions().filter(item => item.version === bundled)).toHaveLength(1);
    const previous = getShowcaseEntry('0.1.14');
    expect(previous?.notesByLocale['en-US']).toContain('forward scoped embedded assistant input');
    expect(previous?.notesByLocale['en-US']).not.toContain('0.1.13');
    expect(previous?.showcase).toBeNull();
  });
});
