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

interface MatchRule {
  id: string;
  exactTokens: Set<string>;
  substringTokens: string[];
}

const MATCH_RULES: MatchRule[] = DCC_CATALOG.products.map((entry) => {
  const exact = new Set<string>([entry.id.toLowerCase()]);
  const substrings: string[] = [];

  const register = (rawToken: string | undefined) => {
    const token = (rawToken ?? '').trim().toLowerCase();
    if (!token) return;
    exact.add(token);
    if (token.length >= 3) {
      substrings.push(token);
    }
  };

  register(entry.id);
  register(entry.adapter);
  register(entry.bridgeSkill);
  register(entry.name);
  register(entry.shortName);
  for (const alias of entry.aliases ?? []) {
    register(alias);
  }

  // Sort longest substring first so e.g. "substance 3d designer" matches before "substance".
  substrings.sort((a, b) => b.length - a.length);
  return { id: entry.id, exactTokens: exact, substringTokens: substrings };
});

// Pre-sort rules by longest substring token so more specific products (e.g. substance-designer)
// are evaluated ahead of broader aliases (e.g. substance-painter's "substance").
const SUBSTRING_SEARCH_PAIRS: Array<{ id: string; token: string }> = MATCH_RULES.flatMap((rule) =>
  rule.substringTokens.map((token) => ({ id: rule.id, token })),
).sort((a, b) => b.token.length - a.token.length);


/** Resolve only explicit catalog identifiers and aliases for safety-sensitive routing. */
export function exactDccKey(raw: string | null | undefined): string | undefined {
  const s = String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/^@+/, '')
    .replace(/^dcc-target:/, '')
    .trim();
  if (!s) return undefined;
  for (const rule of MATCH_RULES) {
    if (rule.exactTokens.has(s)) return rule.id;
  }
  const versionStripped = s.replace(/[-_\s]+\d+(?:\.\d+)*$/, '');
  if (versionStripped !== s) {
    for (const rule of MATCH_RULES) {
      if (rule.exactTokens.has(versionStripped)) return rule.id;
    }
  }
  return undefined;
}
export function normalizeDccKey(raw: string | null | undefined): string {
  const s = String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/^@+/, '')
    .replace(/^dcc-target:/, '')
    .trim();
  if (!s) return 'dcc';

  // 1. Exact ID / alias / adapter match
  for (const rule of MATCH_RULES) {
    if (rule.exactTokens.has(s)) {
      return rule.id;
    }
  }

  // 2. Legacy version-suffixed IDs like "maya-2025", "blender-4.2", "unreal-5.4"
  const versionStripped = s.replace(/[-_\s]+\d+(?:\.\d+)*$/, '');
  if (versionStripped !== s) {
    for (const rule of MATCH_RULES) {
      if (rule.exactTokens.has(versionStripped)) {
        return rule.id;
      }
    }
  }

  // 3. Longest-token substring match (e.g. "Autodesk 3ds Max 2024", "SideFX Houdini 21.0", "Substance 3D Designer")
  for (const { id, token } of SUBSTRING_SEARCH_PAIRS) {
    if (s.includes(token)) {
      return id;
    }
  }

  return s;
}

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

