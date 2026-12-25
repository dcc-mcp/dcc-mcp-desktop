import { describe, expect, it, vi } from 'vitest';
import {
  OFFICIAL_RELEASES_URL,
  probeCompatibleRelease,
  recoveryActionUrl,
  RECOVERY_ACTIONS,
  releaseTagFromAssetUrl,
  selectCompatibleRelease,
} from './startupRecovery';

const defaultAssetUrl = (version: string) =>
  `https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/v${version}/DCC.Buddy_${version}_x64-setup.exe`;

const signedManifest = (
  version: string,
  signature = 'dW50cnVzdGVkIGNvbW1lbnQ=',
  url: string | null = defaultAssetUrl(version),
) => ({
  version,
  platforms: {
    'windows-x86_64': { signature, ...(url !== null ? { url } : {}) },
    'windows-aarch64': { signature, ...(url !== null ? { url } : {}) },
    'darwin-aarch64': { signature, ...(url !== null ? { url } : {}) },
    'linux-x86_64': { signature, ...(url !== null ? { url } : {}) },
    'linux-aarch64': { signature, ...(url !== null ? { url } : {}) },
  },
});

describe('startup recovery release selection', () => {
  it('picks a newer signed Stable release for the current platform', () => {
    const release = selectCompatibleRelease(signedManifest('0.1.16'), '0.1.5', 'windows-x86_64');
    expect(release).toEqual({
      version: '0.1.16',
      downloadUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.16',
      notesUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.16',
    });
    expect(selectCompatibleRelease(signedManifest('0.1.16'), '0.1.5', 'windows-aarch64')?.version)
      .toBe('0.1.16');
    expect(selectCompatibleRelease(signedManifest('0.1.16'), '0.1.5', 'linux-aarch64')?.version)
      .toBe('0.1.16');
  });

  it('rejects older, equal, unsigned, missing-url, mismatched-tag, or wrong-platform releases', () => {
    expect(selectCompatibleRelease(signedManifest('0.1.4'), '0.1.5', 'windows-x86_64')).toBeNull();
    expect(selectCompatibleRelease(signedManifest('0.1.5'), '0.1.5', 'windows-x86_64')).toBeNull();
    expect(selectCompatibleRelease(signedManifest('0.1.16', ''), '0.1.5', 'windows-x86_64')).toBeNull();
    expect(selectCompatibleRelease(signedManifest('0.1.16', 'sig', null), '0.1.5', 'windows-x86_64')).toBeNull();
    expect(
      selectCompatibleRelease(
        signedManifest('0.1.18', 'sig', defaultAssetUrl('0.1.16')),
        '0.1.17',
        'windows-x86_64',
      ),
    ).toBeNull();
    expect(selectCompatibleRelease(signedManifest('0.1.16'), '0.1.5', 'darwin-x86_64')).toBeNull();
  });

  it('requires the candidate to meet the known minimum compatible version and fails closed on invalid floors', () => {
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
    expect(selectCompatibleRelease(signedManifest('0.1.18'), '0.1.17', 'windows-x86_64', '0.1.19-rc.1'))
      .toBeNull();
    expect(selectCompatibleRelease(signedManifest('0.1.18'), '0.1.17', 'windows-x86_64', 'invalid-floor'))
      .toBeNull();
  });

  it('preserves the real release tag from a signed platform asset URL', () => {
    expect(releaseTagFromAssetUrl(
      'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/0.1.18/DCC.Buddy_0.1.18_x64.msi.zip',
    )).toBe('0.1.18');
    expect(releaseTagFromAssetUrl(
      'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/v0.1.18/DCC.Buddy_0.1.18_x64.msi.zip',
    )).toBe('v0.1.18');
    expect(releaseTagFromAssetUrl('https://evil.example/releases/download/0.1.18/app.zip')).toBeNull();
    expect(releaseTagFromAssetUrl('https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/0.1.18-nightly.1/app.zip')).toBeNull();
    const release = selectCompatibleRelease(
      signedManifest(
        '0.1.18',
        'dW50cnVzdGVkIGNvbW1lbnQ=',
        'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/0.1.18/app.zip',
      ),
      '0.1.17',
      'windows-x86_64',
    );
    expect(release?.downloadUrl).toBe('https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/0.1.18');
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

  it('probes the native command and maps verified, unavailable, and offline outcomes', async () => {
    const invoke = vi.fn(async () => ({
      compatibleRelease: {
        version: '0.1.18',
        downloadUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/0.1.18',
        notesUrl: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/0.1.18',
      },
      available: true,
      offline: false,
    }));
    const result = await probeCompatibleRelease({
      currentVersion: '0.1.17',
      platformKey: 'windows-x86_64',
      requiredVersion: '0.1.18',
      invokeImpl: invoke,
    });
    expect(invoke).toHaveBeenCalledWith('probe_compatible_release', { requiredVersion: '0.1.18' });
    expect(result.compatibleRelease?.version).toBe('0.1.18');
    expect(result.manifestReady).toBe(true);
    expect(result.offline).toBe(false);

    const unavailable = vi.fn(async () => ({ compatibleRelease: null, available: false, offline: false }));
    expect(await probeCompatibleRelease({
      currentVersion: '0.1.17', platformKey: 'windows-x86_64', invokeImpl: unavailable,
    })).toEqual({ compatibleRelease: null, manifestReady: false, offline: false });

    const offline = vi.fn(async () => { throw new Error('IPC unavailable'); });
    expect(await probeCompatibleRelease({
      currentVersion: '0.1.17', platformKey: 'windows-x86_64', invokeImpl: offline,
    })).toEqual({ compatibleRelease: null, manifestReady: false, offline: true });
  });
});
