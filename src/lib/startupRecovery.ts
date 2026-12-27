/**
 * Recovery guidance for startup blocked by newer user data.
 *
 * The launcher reads a complete, verified Stable release only through the
 * signed updater stream; nothing here downloads, installs, or switches channels.
 * All action URLs stay on official HTTPS GitHub routes for this repository.
 */

import { invoke } from '@tauri-apps/api/core';
import { compareSimpleSemver, parseSimpleSemver } from './storageMigration';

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
const RELEASE_TAG_PREFIX = 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/';

function normalizeStableVersion(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('-') || trimmed.includes('+')) return null;
  const clean = trimmed.replace(/^[vV]/, '');
  return SEMVER.test(clean) ? clean : null;
}

function isOfficialReleaseUrl(url: string | null | undefined): url is string {
  if (typeof url !== 'string' || !url.trim()) return false;
  if (url === OFFICIAL_RELEASES_URL) return true;
  return releaseTagFromAssetUrl(url) !== null;
}

/**
 * Compare a Stable candidate version against an optional compatibility floor.
 * Fails closed (-1) if the candidate is not a valid Stable SemVer or if a
 * non-empty floor string cannot be parsed.
 */
export function compareRecoveryVersions(
  candidateVersion: string,
  requiredFloor?: string | null,
): number {
  const candidate = normalizeStableVersion(candidateVersion);
  if (!candidate) return -1;
  const trimmedFloor = requiredFloor?.trim() ?? '';
  if (!trimmedFloor) return 1;
  if (!parseSimpleSemver(trimmedFloor)) return -1;
  return compareSimpleSemver(candidate, trimmedFloor);
}

interface TauriUpdaterPlatform {
  signature?: string;
  url?: string;
}

interface StableManifest {
  version?: string;
  platforms?: Record<string, TauriUpdaterPlatform>;
}

/**
 * A compatible release must be Stable, newer than the running version, at
 * least the version required by the user data, signed for this platform, and
 * backed by an official GitHub release asset URL matching the manifest version.
 */
export function selectCompatibleRelease(
  manifest: unknown,
  currentVersion: string,
  platformKey: string,
  requiredVersion?: string | null,
): CompatibleRelease | null {
  if (!manifest || typeof manifest !== 'object') return null;
  const parsed = manifest as StableManifest;
  const candidate = normalizeStableVersion(parsed.version);
  if (!candidate) return null;
  if (!parseSimpleSemver(currentVersion) || compareSimpleSemver(candidate, currentVersion) <= 0) {
    return null;
  }
  const floor = requiredVersion?.trim() ?? '';
  if (floor && (!parseSimpleSemver(floor) || compareSimpleSemver(candidate, floor) < 0)) {
    return null;
  }
  const platform = parsed.platforms?.[platformKey];
  if (!platform || typeof platform.signature !== 'string' || !platform.signature.trim()) {
    return null;
  }
  const tag = releaseTagFromAssetUrl(platform.url ?? '');
  if (!tag || tag.replace(/^[vV]/, '') !== candidate) {
    return null;
  }
  return {
    version: candidate,
    downloadUrl: `${RELEASE_TAG_PREFIX}${tag}`,
    notesUrl: `${RELEASE_TAG_PREFIX}${tag}`,
  };
}

/** Derive the exact release tag from a verified signed platform asset URL. */
export function releaseTagFromAssetUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') return null;
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments[0] !== 'dcc-mcp' || segments[1] !== 'dcc-mcp-desktop' || segments[2] !== 'releases') {
      return null;
    }
    const tag = segments[3] === 'tag' ? segments[4] : segments[3] === 'download' ? segments[4] : null;
    if (!tag || tag.includes('+') || tag.replace(/^[vV]/, '').includes('-')) return null;
    return SEMVER.test(tag.replace(/^[vV]/, '')) ? tag : null;
  } catch {
    return null;
  }
}

export function nativeRecoveryHints(error: unknown): {
  reason: StartupRecoveryReason;
  requiredVersion: string | null;
} {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const requiredVersion = /^\s*v?(\d+\.\d+\.\d+)\s*$/m.exec(raw)?.[1] ?? null;
  const lower = raw.toLowerCase();
  const newerProfile = lower.includes('newer') || lower.includes('downgrade')
    || lower.includes('cannot open this profile')
    || lower.includes('cannot open the existing dcc buddy data')
    || lower.includes('schema');
  return { reason: newerProfile ? 'newerProfile' : 'storageFailure', requiredVersion };
}

export type RecoveryFetch = (url: string) => Promise<Response>;

export interface RecoveryProbe {
  compatibleRelease: CompatibleRelease | null;
  manifestReady: boolean;
  offline: boolean;
}

interface NativeRecoveryProbe {
  compatibleRelease?: CompatibleRelease | null;
  available?: boolean;
  offline?: boolean;
}

function sanitizeProbedRelease(
  candidate: CompatibleRelease | null | undefined,
  currentVersion: string,
  requiredVersion?: string | null,
): CompatibleRelease | null {
  if (!candidate) return null;
  const clean = normalizeStableVersion(candidate.version);
  if (!clean) return null;
  if (
    compareRecoveryVersions(clean, currentVersion) <= 0
    || compareSimpleSemver(clean, currentVersion) <= 0
    || compareRecoveryVersions(clean, requiredVersion) < 0
  ) {
    return null;
  }
  if (!isOfficialReleaseUrl(candidate.downloadUrl) || !isOfficialReleaseUrl(candidate.notesUrl)) {
    return null;
  }
  return {
    version: clean,
    downloadUrl: candidate.downloadUrl,
    notesUrl: candidate.notesUrl,
  };
}

/**
 * Probe the current Stable manifest through the native HTTP client to avoid
 * WebView CORS restrictions on the GitHub release redirect. A 404, a missing
 * signature, or a network failure never produces a download target.
 */
export async function probeCompatibleRelease(
  options: {
    currentVersion: string;
    platformKey?: string | null;
    requiredVersion?: string | null;
    invokeImpl?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  },
): Promise<RecoveryProbe> {
  const invokeImpl = options.invokeImpl ?? ((
    command: string,
    args?: Record<string, unknown>,
  ) => invoke(command, args));
  try {
    const result = await invokeImpl('probe_compatible_release', {
      requiredVersion: options.requiredVersion ?? null,
    });
    const probe = result as NativeRecoveryProbe | null | undefined;
    return {
      compatibleRelease: sanitizeProbedRelease(
        probe?.compatibleRelease,
        options.currentVersion,
        options.requiredVersion,
      ),
      manifestReady: probe?.available === true,
      offline: probe?.offline === true,
    };
  } catch {
    return { compatibleRelease: null, manifestReady: false, offline: true };
  }
}

export const RECOVERY_ACTIONS = {
  download: 'download',
  releaseNotes: 'releaseNotes',
  refresh: 'refresh',
  retry: 'retry',
  exit: 'exit',
} as const;

export type RecoveryAction = (typeof RECOVERY_ACTIONS)[keyof typeof RECOVERY_ACTIONS];

export function recoveryActionUrl(action: RecoveryAction, release: CompatibleRelease | null): string {
  if (action === 'download' && release && isOfficialReleaseUrl(release.downloadUrl)) {
    return release.downloadUrl;
  }
  if (action === 'releaseNotes' && release && isOfficialReleaseUrl(release.notesUrl)) {
    return release.notesUrl;
  }
  return OFFICIAL_RELEASES_URL;
}
