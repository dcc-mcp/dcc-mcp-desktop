import { describe, expect, it, vi } from 'vitest';
import {
  OFFICIAL_RELEASES_URL,
  probeCompatibleRelease,
  recoveryActionUrl,
  RECOVERY_ACTIONS,
  selectCompatibleRelease,
  STABLE_UPDATER_MANIFEST_URL,
} from './startupRecovery';

const signedManifest = (version: string, signature = 'dW50cnVzdGVkIGNvbW1lbnQ=') => ({
  version,
  platforms: {
    'windows-x86_64': { signature },
    'darwin-aarch64': { signature },
    'linux-x86_64': { signature },
  },
});

const jsonResponse = (body: unknown, ok = true, status = 200) =>
  ({ ok, status, json: async () => body }) as Response;

describe('startup recovery release selection', () => {
  it('picks a newer signed Stable release for the current platform', () => {
    const release = selectCompatibleRelease(signedManifest('0.1.16'), '0.1.5', 'windows-x86_64');
    expect(release).toEqual({
      version: '0.1.16',
      downloadUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.16',
      notesUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.16',
    });
  });

  it('rejects older, equal, unsigned, or wrong-platform releases', () => {
    expect(selectCompatibleRelease(signedManifest('0.1.4'), '0.1.5', 'windows-x86_64')).toBeNull();
    expect(selectCompatibleRelease(signedManifest('0.1.5'), '0.1.5', 'windows-x86_64')).toBeNull();
    expect(selectCompatibleRelease(signedManifest('0.1.16', ''), '0.1.5', 'windows-x86_64')).toBeNull();
    expect(selectCompatibleRelease(signedManifest('0.1.16'), '0.1.5', 'windows-aarch64')).toBeNull();
  });

  it('requires the candidate to meet the known minimum compatible version', () => {
    expect(selectCompatibleRelease(signedManifest('0.1.18'), '0.1.17', 'windows-x86_64', '0.1.18'))
      .toEqual({
        version: '0.1.18',
        downloadUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.18',
        notesUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.18',
      });
    expect(selectCompatibleRelease(signedManifest('0.1.16'), '0.1.17', 'windows-x86_64', '0.1.18'))
      .toBeNull();
    expect(selectCompatibleRelease(signedManifest('0.1.18'), '0.1.17', 'windows-x86_64', '0.1.19'))
      .toBeNull();
  });

  it('never offers Nightly or non-GitHub download URLs', () => {
    const nightly = selectCompatibleRelease(
      { ...signedManifest('0.1.16'), version: '0.1.16-nightly.1' },
      '0.1.5',
      'windows-x86_64',
    );
    expect(nightly).toBeNull();
    const release = selectCompatibleRelease(signedManifest('0.1.16'), '0.1.5', 'windows-x86_64');
    expect(recoveryActionUrl(RECOVERY_ACTIONS.download, release)).toMatch(
      /^https:\/\/github\.com\/dcc-mcp\/dcc-mcp-desktop\/releases\/tag\/v0\.1\.16$/,
    );
    expect(recoveryActionUrl(RECOVERY_ACTIONS.releaseNotes, null)).toBe(OFFICIAL_RELEASES_URL);
  });

  it('reports missing manifest separately from offline failures', async () => {
    const missing = vi.fn(async () => jsonResponse({}, false, 404));
    expect(await probeCompatibleRelease({
      currentVersion: '0.1.5', platformKey: 'windows-x86_64', fetchImpl: missing,
    })).toEqual({ compatibleRelease: null, manifestReady: false, offline: false });
    expect(missing).toHaveBeenCalledWith(STABLE_UPDATER_MANIFEST_URL);

    const offline = vi.fn(async () => { throw new Error('ENOTFOUND'); });
    expect(await probeCompatibleRelease({
      currentVersion: '0.1.5', platformKey: 'windows-x86_64', fetchImpl: offline,
    })).toEqual({ compatibleRelease: null, manifestReady: false, offline: true });

    const available = vi.fn(async () => jsonResponse(signedManifest('0.1.16')));
    const result = await probeCompatibleRelease({
      currentVersion: '0.1.5', platformKey: 'windows-x86_64', fetchImpl: available,
    });
    expect(result.compatibleRelease?.version).toBe('0.1.16');
    expect(result.offline).toBe(false);
    expect(result.manifestReady).toBe(true);

    const belowFloor = vi.fn(async () => jsonResponse(signedManifest('0.1.16')));
    const floorResult = await probeCompatibleRelease({
      currentVersion: '0.1.5',
      platformKey: 'windows-x86_64',
      requiredVersion: '0.1.18',
      fetchImpl: belowFloor,
    });
    expect(floorResult).toEqual({ compatibleRelease: null, manifestReady: true, offline: false });
  });

  it('never produces a download target when the latest manifest is broken', async () => {
    const broken = vi.fn(async () => jsonResponse({ version: '0.1.17', platforms: {} }));
    const result = await probeCompatibleRelease({
      currentVersion: '0.1.5', platformKey: 'windows-x86_64', fetchImpl: broken,
    });
    expect(result.compatibleRelease).toBeNull();
    expect(recoveryActionUrl(RECOVERY_ACTIONS.download, result.compatibleRelease))
      .toBe(OFFICIAL_RELEASES_URL);
  });
});
