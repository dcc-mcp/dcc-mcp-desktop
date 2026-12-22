import { describe, expect, it } from 'vitest';
import {
  EcosystemRefreshError,
  isNewerSemver,
  normalizeEcosystemComponentId,
  normalizeSemver,
  reconcileEcosystemSnapshot,
} from './ecosystemClient';
import type { EcosystemComponentsSnapshot } from '../types/ecosystem';

describe('ecosystemClient semver and snapshot reconciliation', () => {
  it('extracts clean semver from raw CLI --version strings', () => {
    expect(normalizeSemver('agent-buddy-daemon 0.3.7\n')).toBe('0.3.7');
    expect(normalizeSemver('cuemesh 0.9.0 (529219c)')).toBe('0.9.0');
    expect(normalizeSemver('v1.29.0')).toBe('1.29.0');
    expect(normalizeSemver('invalid-output')).toBeNull();
  });

  it('compares SemVer 2.0.0 ordering including multi-digit minor and prereleases', () => {
    expect(isNewerSemver('0.3.0', '0.3.7')).toBe(true);
    expect(isNewerSemver('0.9.0', '0.10.0')).toBe(true);
    expect(isNewerSemver('0.4.0-rc.1', '0.4.0')).toBe(true);
    expect(isNewerSemver('0.3.7', '0.3.7')).toBe(false);
    expect(isNewerSemver('0.3.7', '0.3.0')).toBe(false);
    expect(isNewerSemver(null, '0.3.7')).toBe(false);
  });

  it('normalizes legacy dcc-buddy and cli aliases to canonical component ids', () => {
    expect(normalizeEcosystemComponentId('dcc-buddy')).toBe('agent-buddy');
    expect(normalizeEcosystemComponentId('agent-buddy-daemon')).toBe('agent-buddy');
    expect(normalizeEcosystemComponentId('cli')).toBe('dcc-mcp');
    expect(normalizeEcosystemComponentId('desktop')).toBe('dcc-mcp-desktop');
  });

  it('does not fabricate latest_version before a check and reconciles native check results accurately', () => {
    const legacySnapshot: EcosystemComponentsSnapshot = {
      policy: {
        auto_upgrade_enabled: true,
        channel: 'stable',
        check_interval_minutes: 60,
        component_auto_upgrade: { 'dcc-buddy': false },
        last_checked_at: null,
        cached_latest: {},
      },
      components: [
        {
          id: 'dcc-buddy',
          name: 'Agent Buddy',
          role_desc: 'Overlay daemon',
          repo: 'dcc-mcp/dcc-buddy',
          installed_version: '0.3.0',
          latest_version: '0.3.0',
          installed_path: null,
          managed_by: 'legacy',
          status: 'up_to_date',
          update_available: false,
          auto_upgrade: false,
          upgrade_method: 'legacy',
        },
      ],
    };

    const unchecked = reconcileEcosystemSnapshot(legacySnapshot, [
      {
        id: 'agent-buddy-daemon',
        label: 'Agent Buddy',
        version: 'agent-buddy-daemon 0.3.0',
        path: 'C:\\Users\\demo\\AppData\\Local\\dcc-mcp\\bin\\agent-buddy-daemon.exe',
        status: 'installed',
        managed_by: 'User bin',
        update_supported: true,
      },
    ]);

    const buddyBefore = unchecked.components.find((c) => c.id === 'agent-buddy')!;
    expect(buddyBefore.repo).toBe('dcc-mcp/agent-buddy');
    expect(buddyBefore.installed_version).toBe('0.3.0');
    expect(buddyBefore.latest_version).toBeNull();
    expect(buddyBefore.status).toBe('installed');
    expect(buddyBefore.auto_upgrade).toBe(false);

    const checked = reconcileEcosystemSnapshot(legacySnapshot, undefined, {
      channel: 'stable',
      checked_at: '2026-12-15T16:00:00Z',
      errors: {},
      components: [
        {
          id: 'agent-buddy',
          repo: 'dcc-mcp/agent-buddy',
          installed_version: '0.3.0',
          latest_version: '0.3.7',
          installed_path: 'C:\\Users\\demo\\AppData\\Local\\dcc-mcp\\bin\\agent-buddy-daemon.exe',
          managed_by: 'User bin',
          update_available: true,
          release_url: 'https://github.com/dcc-mcp/agent-buddy/releases/tag/v0.3.7',
          status: 'update_available',
          error: null,
        },
        {
          id: 'cuemesh',
          repo: 'dcc-mcp/cuemesh',
          installed_version: '0.8.1',
          latest_version: '0.9.0',
          installed_path: 'C:\\Users\\demo\\AppData\\Local\\dcc-mcp\\bin\\cuemesh.exe',
          managed_by: 'CueMesh runtime updater',
          update_available: true,
          release_url: 'https://github.com/dcc-mcp/cuemesh/releases/tag/v0.9.0',
          status: 'update_available',
          error: null,
        },
      ],
    });

    const buddyAfter = checked.components.find((c) => c.id === 'agent-buddy')!;
    expect(buddyAfter.update_available).toBe(true);
    expect(buddyAfter.latest_version).toBe('0.3.7');
    expect(buddyAfter.status).toBe('update_available');

    const cuemeshAfter = checked.components.find((c) => c.id === 'cuemesh')!;
    expect(cuemeshAfter.update_available).toBe(true);
    expect(cuemeshAfter.installed_version).toBe('0.8.1');
    expect(cuemeshAfter.latest_version).toBe('0.9.0');
  });

  it('preserves saved nightly channel and prefers fresh native version over stale cached check', () => {
    const nightlySnapshot: EcosystemComponentsSnapshot = {
      policy: {
        auto_upgrade_enabled: true,
        channel: 'nightly',
        check_interval_minutes: 60,
        component_auto_upgrade: {},
        last_checked_at: null,
        cached_latest: {},
      },
      components: [],
    };
    const staleStableCheck = {
      channel: 'stable',
      checked_at: '2026-12-15T15:00:00Z',
      errors: {},
      components: [
        {
          id: 'agent-buddy',
          repo: 'dcc-mcp/agent-buddy',
          installed_version: '0.3.0',
          latest_version: '0.3.7',
          installed_path: null,
          managed_by: 'User bin',
          update_available: true,
          release_url: null,
          status: 'update_available',
          error: null,
        },
      ],
    };

    const reconciled = reconcileEcosystemSnapshot(
      nightlySnapshot,
      [
        {
          id: 'agent-buddy-daemon',
          label: 'Agent Buddy',
          version: '0.3.7',
          path: 'C:\\Users\\demo\\AppData\\Local\\dcc-mcp\\bin\\agent-buddy-daemon.exe',
          status: 'installed',
          managed_by: 'User bin',
          update_supported: true,
        },
      ],
      staleStableCheck,
    );

    expect(reconciled.policy.channel).toBe('nightly');
    const buddy = reconciled.components.find((c) => c.id === 'agent-buddy')!;
    expect(buddy.installed_version).toBe('0.3.7');
    expect(buddy.latest_version).toBeNull();
  });
});

describe('EcosystemRefreshError', () => {
  it('carries the original cause and the operation for structured diagnostics', () => {
    const cause = new Error('bridge offline');
    const error = new EcosystemRefreshError(cause, 'fetch_components');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('EcosystemRefreshError');
    expect(error.message).toBe('bridge offline');
    expect(error.cause).toBe(cause);
    expect(error.operation).toBe('fetch_components');
  });

  it('stringifies non-Error causes and tags check_updates', () => {
    const error = new EcosystemRefreshError('timeout', 'check_updates');
    expect(error.message).toBe('timeout');
    expect(error.operation).toBe('check_updates');
  });
});
