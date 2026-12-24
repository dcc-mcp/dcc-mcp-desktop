/**
 * Recovery guidance for startup blocked by newer user data.
 *
 * The launcher reads a complete, verified Stable release only through the
 * signed updater stream; nothing here downloads, installs, or switches channels.
 * All action URLs stay on official HTTPS GitHub routes for this repository.
 */

export const OFFICIAL_RELEASES_URL = 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases';
export const STABLE_UPDATER_MANIFEST_URL =
  'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/latest/download/latest.json';

export type StartupRecoveryReason = 'newerProfile' | 'storageFailure';

export interface CompatibleRelease {
  version: string;
  downloadUrl: string;
  notesUrl: string;
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const TAG_VERSION = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const RELEASE_ASSET_HOST = 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/';
const RELEASE_TAG_PREFIX = 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/';

interface TauriUpdaterPlatform {
  signature?: string;
}

interface StableManifest {
  version?: string;
  platforms?: Record<string, TauriUpdaterPlatform>;
}

function compareSemver(left: string, right: string): number {
  const a = SEMVER.exec(left.trim().replace(/^v/, ''));
  const b = SEMVER.exec(right.trim().replace(/^v/, ''));
  if (!a || !b) return 0;
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(a[i]) - Number(b[i]);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** A compatible release must be stable, newer, and signed for this platform. */
export function selectCompatibleRelease(
  manifest: unknown,
  currentVersion: string,
  platformKey: string,
): CompatibleRelease | null {
  if (!manifest || typeof manifest !== 'object') return null;
  const parsed = manifest as StableManifest;
  const candidate = typeof parsed.version === 'string' ? parsed.version.trim() : '';
  if (!SEMVER.test(candidate.replace(/^v/, '')) || compareSemver(candidate, currentVersion) <= 0) {
    return null;
  }
  const platform = parsed.platforms?.[platformKey];
  if (!platform || typeof platform.signature !== 'string' || !platform.signature.trim()) {
    return null;
  }
  const tagMatch = TAG_VERSION.exec(candidate);
  if (!tagMatch) return null;
  const tag = `v${tagMatch[1]}`;
  return {
    version: tagMatch[1],
    downloadUrl: `${RELEASE_TAG_PREFIX}${tag}`,
    notesUrl: `${RELEASE_TAG_PREFIX}${tag}`,
  };
}

export function nativeRecoveryHints(error: unknown): {
  reason: StartupRecoveryReason;
  requiredVersion: string | null;
} {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const requiredVersion = /^\s*v?(\d+\.\d+\.\d+)\s*$/m.exec(raw)?.[1] ?? null;
  const lower = raw.toLowerCase();
  const newerProfile = lower.includes('newer') || lower.includes('downgrade')
    || lower.includes('cannot open this profile') || lower.includes('schema');
  return { reason: newerProfile ? 'newerProfile' : 'storageFailure', requiredVersion };
}

export type RecoveryFetch = (url: string) => Promise<Response>;

export interface RecoveryProbe {
  compatibleRelease: CompatibleRelease | null;
  manifestReady: boolean;
  offline: boolean;
}

/**
 * Probe the current Stable manifest without installing anything. A 404, a
 * missing signature, or a network failure never produces a download target.
 */
export async function probeCompatibleRelease(
  options: {
    currentVersion: string;
    platformKey: string;
    fetchImpl?: RecoveryFetch;
  },
): Promise<RecoveryProbe> {
  const fetchImpl = options.fetchImpl ?? ((url) => fetch(url));
  try {
    const response = await fetchImpl(STABLE_UPDATER_MANIFEST_URL);
    if (!response.ok) {
      return { compatibleRelease: null, manifestReady: false, offline: false };
    }
    const manifest: unknown = await response.json();
    return {
      compatibleRelease: selectCompatibleRelease(manifest, options.currentVersion, options.platformKey),
      manifestReady: true,
      offline: false,
    };
  } catch {
    return { compatibleRelease: null, manifestReady: false, offline: true };
  }
}

export const RECOVERY_ACTIONS = {
  download: 'download',
  releaseNotes: 'releaseNotes',
  retry: 'retry',
  exit: 'exit',
} as const;

export type RecoveryAction = (typeof RECOVERY_ACTIONS)[keyof typeof RECOVERY_ACTIONS];

export function recoveryActionUrl(action: RecoveryAction, release: CompatibleRelease | null): string {
  if (action === 'download' && release) return release.downloadUrl;
  return OFFICIAL_RELEASES_URL;
}
