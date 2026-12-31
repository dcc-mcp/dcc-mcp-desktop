import { describe, expect, it } from 'vitest';
import { exactDccKey as exact, normalizeDccKey as normalize } from '@auroraview/agent-ui/icons-catalog';
import {
  DCC_CATALOG, exactDccKey, getFeaturedBindingTargets, getOriginHostOptions, normalizeDccKey,
  resolveDccCatalogEntry,
} from './dccCatalog';

describe('host catalog projection', () => {
  it('shares the released identity resolver with every host and retains native metadata', () => {
    expect(exactDccKey).toBe(exact);
    expect(normalizeDccKey).toBe(normalize);
    for (const product of DCC_CATALOG.products) {
      expect(resolveDccCatalogEntry(product.name)).toBe(product);
      expect(resolveDccCatalogEntry(product.id + '-2026.1')).toBe(product);
    }
    expect(resolveDccCatalogEntry('unknown-studio')).toBeUndefined();
  });

  it('puts live hosts before featured products, deduplicates aliases and retains unknown labels', () => {
    const featured = getFeaturedBindingTargets();
    expect(getOriginHostOptions()).toEqual([{ id: 'desktop', label: 'Desktop' }, ...featured]);
    const options = getOriginHostOptions(['desktop', 'dcc', '', 'maya', 'Autodesk Maya 2026', 'Studio Q', 'nukex']);
    expect(options.slice(0, 4).map(item => item.id)).toEqual(['desktop', 'maya', 'studio q', 'nuke']);
    expect(options[2].label).toBe('Studio Q');
    expect(options[3].label).toBeTruthy();
    expect(new Set(options.map(item => item.id)).size).toBe(options.length);
    for (const item of featured) expect(options).toContainEqual(item);
  });
});
