import { describe, expect, it } from 'vitest';
import {
  buildEcosystemRefreshDiagnostic,
  formatEcosystemDiagnosticToast,
  isConfirmedCurrent,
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
        error: 'timeout',
        reason: 'timeout',
      },
    ]);
    expect(diag.summary).toBe('fallback');
    expect(formatEcosystemDiagnosticToast(diag)).toBe('fallback Retry update check.');
  });

  it('keeps a safe failure code and the route out of the primary toast', () => {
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
    expect(diag.causeCode).toBe('HTTP 503');
    expect(formatEcosystemDiagnosticToast(diag)).toBe('fallback Check runtime.');
  });

  it('groups component aliases and retains a safe receipt without raw paths or credentials', () => {
    const message = 'Release list for org/repo failed. Check the network and retry.';
    const receipt = buildEcosystemRefreshDiagnostic({
      isTauri: true,
      components: [
        { ...failedComponent, id: 'cli', name: 'DCC-MCP CLI', check_error: message },
        { ...failedComponent, id: 'dcc-mcp', name: 'DCC-MCP CLI', check_error: message },
        { ...failedComponent, id: 'agent-buddy', name: 'Agent Buddy', check_error: 'Local version probe timed out for agent-buddy.' },
        { ...failedComponent, id: 'dcc-cua', name: 'DCC-CUA', check_error: null, status: 'timed_out' },
      ],
      checkErrors: { 'dcc-mcp-cli': message, cuemesh: 'HTTP 403 /private/folder?access_token=fixture-secret' },
      cause: new Error('tauri://other C:\\private\\local.exe Authorization: Bearer fixture-secret'),
      fallbackSummary: '更新检查未完成',
      recoveryAction: '请稍后重试。',
    });
    expect(receipt.failedComponents.map(item => [item.id, item.reason])).toEqual([
      ['dcc-mcp', 'release'], ['agent-buddy', 'localTimeout'], ['dcc-cua', 'timeout'], ['cuemesh', 'access'],
    ]);
    expect(receipt.failedComponents[3].error).toBe('HTTP 403');
    expect(JSON.stringify(receipt)).not.toMatch(/fixture-secret|private|org\/repo|Authorization|tauri:\/\/other/);
    expect(formatEcosystemDiagnosticToast(receipt)).toBe('更新检查未完成 请稍后重试。');
  });

  it('treats only confirmed successful reads as current', () => {
    const current = { ...failedComponent, status: 'up_to_date', check_error: null, latest_version: '0.13.0' };
    expect(isConfirmedCurrent(current)).toBe(true);
    for (const patch of [
      { status: 'check_failed' }, { status: 'timeout' }, { check_error: 'timed out' },
      { latest_version: null }, { installed_version: null }, { publication_note: 'still publishing' },
      { restart_required: true }, { update_available: true }, { status: 'verified' },
    ]) expect(isConfirmedCurrent({ ...current, ...patch })).toBe(false);
  });
});
