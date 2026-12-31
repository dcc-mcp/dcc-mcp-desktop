// Share the exact module already loaded by AgentDccIcon and the workspace.
import { exactDccKey, normalizeDccKey } from '@auroraview/agent-ui/icons-catalog';
import rawCatalog from '../../config/dcc-catalog.json';

export type DccCategory = '3d' | 'fx' | 'engine' | 'comp' | 'pipeline';

export interface DccLogoMeta {
  src: string;
  pad?: boolean;
  tileBg?: string;
}

export interface DccCatalogEntry {
  id: string;
  name: string;
  shortName?: string;
  aliases?: string[];
  category: DccCategory;
  categoryLabel: string;
  monogram: string;
  bg: string;
  fg: string;
  logo?: DccLogoMeta;
  adapter?: string;
  protocol: string;
  bridgeSkill?: string;
  featuredBinding?: boolean;
  hiddenInCatalogGrid?: boolean;
}

export interface DccCatalogDocument {
  schema: 'dcc-mcp.catalog/v1';
  products: DccCatalogEntry[];
}

export interface DccCatalogProduct {
  id: string;
  name: string;
  category: DccCategory;
  categoryLabel: string;
  monogram: string;
  bg: string;
  fg: string;
  logoSrc?: string;
}

export const DCC_CATALOG: DccCatalogDocument = rawCatalog as DccCatalogDocument;

/**
 * Curated official multi-color vector SVGs and verified vendor marks stored locally in `public/dcc-logos/`.
 * Derived directly from `config/dcc-catalog.json` so Rust and TypeScript share one source of truth.
 */
export const DCC_OFFICIAL_LOGO_MAP: Record<string, DccLogoMeta> = Object.fromEntries(
  DCC_CATALOG.products
    .filter((entry): entry is DccCatalogEntry & { logo: DccLogoMeta } => Boolean(entry.logo))
    .map((entry) => [entry.id, entry.logo]),
);

export const DCC_ECOSYSTEM_CATALOG: DccCatalogProduct[] = DCC_CATALOG.products
  .filter((entry) => !entry.hiddenInCatalogGrid)
  .map((entry) => ({
    id: entry.id,
    name: entry.name,
    category: entry.category,
    categoryLabel: entry.categoryLabel,
    monogram: entry.monogram,
    bg: entry.bg,
    fg: entry.fg,
    ...(entry.logo ? { logoSrc: entry.logo.src } : {}),
  }));

// Detection, protocol and local asset policy stay here. Both clients share the same ID and alias resolver.
export { exactDccKey, normalizeDccKey };

export function resolveDccCatalogEntry(raw: string | null | undefined): DccCatalogEntry | undefined {
  const key = normalizeDccKey(raw);
  return DCC_CATALOG.products.find((entry) => entry.id === key);
}

export function getFeaturedBindingTargets(): Array<{ id: string; label: string }> {
  return DCC_CATALOG.products
    .filter((entry) => entry.featuredBinding)
    .map((entry) => ({
      id: entry.id,
      label: entry.shortName || entry.name,
    }));
}

export function getOriginHostOptions(
  liveDccApps: string[] = [],
): Array<{ id: string; label: string }> {
  const seen = new Set<string>(['desktop']);
  const options: Array<{ id: string; label: string }> = [{ id: 'desktop', label: 'Desktop' }];

  for (const rawApp of liveDccApps) {
    const id = normalizeDccKey(rawApp);
    if (!id || id === 'dcc' || seen.has(id)) continue;
    seen.add(id);
    const entry = resolveDccCatalogEntry(id);
    options.push({ id, label: entry?.shortName || entry?.name || rawApp });
  }

  for (const target of getFeaturedBindingTargets()) {
    if (seen.has(target.id)) continue;
    seen.add(target.id);
    options.push(target);
  }

  return options;
}
