import { version as bundledVersion } from '../../package.json';
import showcase0111 from '../config/showcases/0.1.11.json';
import showcase019 from '../config/showcases/0.1.9.json';
import type { ReleaseShowcaseManifest } from '../types/guidance';

// Import authored release-notes markdown files statically so the What's New
// "Full Changelog" tab works 100% offline with zero extra network calls.
// Guarded with try/catch so non-Vite esbuild Node tests run cleanly.
let markdownModules: Record<string, string> = {};
try {
  markdownModules = import.meta.glob<string>('../../release-notes/*/*.md', {
    eager: true,
    query: '?raw',
    import: 'default',
  });
} catch {
  markdownModules = {};
}

export interface VersionChangelogEntry {
  version: string;
  showcase: ReleaseShowcaseManifest | null;
  notesByLocale: Partial<Record<'en-US' | 'zh-CN' | 'ja-JP', string>>;
}

function compareSemverDesc(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((n) => Number.parseInt(n, 10));
  const pb = b.split(/[.-]/).map((n) => Number.parseInt(n, 10));
  for (let i = 0; i < 3; i += 1) {
    const va = Number.isFinite(pa[i]) ? pa[i] : 0;
    const vb = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (va !== vb) return vb - va;
  }
  return b.localeCompare(a);
}

export function isSemverGreater(candidate: string, baseline: string): boolean {
  return compareSemverDesc(candidate, baseline) < 0;
}

const SHOWCASE_MANIFESTS: ReadonlyArray<ReleaseShowcaseManifest> = [
  showcase0111 as ReleaseShowcaseManifest,
  showcase019 as ReleaseShowcaseManifest,
];

const versionMap = new Map<string, VersionChangelogEntry>();

for (const manifest of SHOWCASE_MANIFESTS) {
  versionMap.set(manifest.version, {
    version: manifest.version,
    showcase: manifest,
    notesByLocale: {},
  });
}

for (const [filePath, rawContent] of Object.entries(markdownModules)) {
  const match = filePath.match(/release-notes\/([^/]+)\/(en-US|zh-CN|ja-JP)\.md$/);
  if (!match) continue;
  const [, ver, locale] = match;
  let entry = versionMap.get(ver);
  if (!entry) {
    entry = { version: ver, showcase: null, notesByLocale: {} };
    versionMap.set(ver, entry);
  }
  entry.notesByLocale[locale as 'en-US' | 'zh-CN' | 'ja-JP'] = rawContent;
}

export function getBundledAppVersion(): string {
  return bundledVersion;
}

export function listShowcaseVersions(): VersionChangelogEntry[] {
  return Array.from(versionMap.values()).sort((a, b) => compareSemverDesc(a.version, b.version));
}

export function getShowcaseEntry(version?: string | null): VersionChangelogEntry | null {
  const versions = listShowcaseVersions();
  if (versions.length === 0) return null;
  if (version) {
    const exact = versionMap.get(version);
    if (exact) return exact;
  }
  return versionMap.get(bundledVersion) ?? versions[0] ?? null;
}

export function hasRichShowcaseForVersion(version: string): boolean {
  const entry = versionMap.get(version);
  return Boolean(entry?.showcase && entry.showcase.features.length > 0);
}
