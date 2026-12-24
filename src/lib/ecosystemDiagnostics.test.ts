import { describe, expect, it } from 'vitest';
import {
  buildEcosystemRefreshDiagnostic,
  formatEcosystemDiagnosticToast,
  resolveEcosystemRoute,
} from './ecosystemDiagnostics';
import type { EcosystemComponentCard } from '../types/ecosystem';

const failedComponent: EcosystemComponentCard = {
  id: 'cuemesh',
  name: 'CueMesh',
  role_desc: 'Scheduler',
  repo: 'dcc-mcp/cuemesh',
  installed_version: '0.13.0',
  latest_version: null,
  status: 'check_failed',
  update_available: false,
  auto_upgrade: true,
  upgrade_method: 'swap',
  managed_by: 'CueMesh',
  check_error: 'Version check timed out. Please retry.',
};

describe('ecosystemDiagnostics', () => {
  it('resolves exact transport routes for Tauri and HTTP bridge modes', () => {
    expect(resolveEcosystemRoute('check_updates', true)).toBe('tauri://check_ecosystem_updates');
    expect(resolveEcosystemRoute('check_updates', false)).toBe('/api/v1/ecosystem/check-updates');
    expect(resolveEcosystemRoute('fetch_components', true)).toBe('tauri://get_component_versions');
    expect(resolveEcosystemRoute('fetch_components', false)).toBe('/api/v1/ecosystem/components');
    expect(resolveEcosystemRoute('update_policy', true)).toBe('/api/v1/ecosystem/update-policy');
  });

  it('builds structured diagnostics with failing components and recovery action', () => {
    const diag = buildEcosystemRefreshDiagnostic({
      operation: 'check_updates',
      isTauri: true,
      components: [failedComponent],
      fallbackSummary: 'fallback',
      recoveryAction: 'Retry update check.',
    });
    expect(diag.route).toBe('tauri://check_ecosystem_updates');
    expect(diag.recoveryKey).toBe('retry_check');
    expect(diag.failedComponents).toEqual([
      {
        id: 'cuemesh',
        name: 'CueMesh',
        error: 'Version check timed out. Please retry.',
      },
    ]);
    expect(diag.summary).toContain('CueMesh: Version check timed out.');
    expect(formatEcosystemDiagnosticToast(diag)).toContain('[tauri://check_ecosystem_updates]');
    expect(formatEcosystemDiagnosticToast(diag)).toContain('Retry update check.');
  });

  it('prefers explicit cause message over component summaries', () => {
    const diag = buildEcosystemRefreshDiagnostic({
      operation: 'update_policy',
      isTauri: false,
      components: [failedComponent],
      cause: new Error('HTTP 503'),
      fallbackSummary: 'fallback',
      recoveryAction: 'Check runtime.',
    });
    expect(diag.route).toBe('/api/v1/ecosystem/update-policy');
    expect(diag.recoveryKey).toBe('check_runtime');
    expect(diag.summary).toBe('HTTP 503');
  });
});
