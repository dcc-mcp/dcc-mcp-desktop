import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildAppContractSnapshot,
  evaluateContractInvariants,
  type AppContractSnapshot,
} from './appContract';

function baseSnapshot(overrides: Partial<AppContractSnapshot> = {}): AppContractSnapshot {
  return {
    timestamp: '2026-12-14T12:00:00Z',
    workspaceMode: 'muse',
    railView: 'home',
    theme: 'dark',
    activeThreadId: 'personal_voxy-lead',
    activeThreadRunning: false,
    boundProjectDir: null,
    queuedPromptsCount: 0,
    allQueuedThreadsValid: true,
    liveCallState: 'idle',
    rightPaneCollapsed: false,
    activeRightTabKind: 'dcc-viewport',
    activeRightTabDcc: 'maya',
    autoFollowDccViewport: true,
    onlineDccCount: 3,
    overlayOccluding: false,
    activeTurnHasDuplicateIds: false,
    projectContextBarVisible: false,
    liveViewportStageMounted: true,
    headlessHubMounted: false,
    errorBoundaryVisible: false,
    workbenchRootAlive: true,
    uiAuditErrors: 0,
    uiAuditStatus: 'ok',
    telemetrySpanCount: 2,
    ...overrides,
  };
}

describe('buildAppContractSnapshot bridge lookups', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads runFullAudit().counts.error and getTraceWaterfall().spanCount from the declared bridges', () => {
    const runFullAudit = vi.fn(() => ({
      counts: { error: 2, warn: 0, info: 0 },
    }));
    const getTraceWaterfall = vi.fn(() => ({ spanCount: 5 }));
    vi.stubGlobal('window', {
      __DCC_UI_AUDIT__: { runFullAudit, version: '1.0.0' },
      __DCC_TELEMETRY__: { getTraceWaterfall },
    });

    const snapshot = buildAppContractSnapshot();
    expect(runFullAudit).toHaveBeenCalledTimes(1);
    expect(getTraceWaterfall).toHaveBeenCalledTimes(1);
    expect(snapshot.uiAuditStatus).toBe('ok');
    expect(snapshot.uiAuditErrors).toBe(2);
    expect(snapshot.telemetrySpanCount).toBe(5);
  });

  it('reports unavailable or error status instead of zero when the UI audit bridge is missing or throws (#93)', () => {
    vi.stubGlobal('window', {
      __DCC_UI_AUDIT__: { version: '1.0.0' },
      __DCC_TELEMETRY__: {
        getTraceWaterfall: () => {
          throw new Error('no trace');
        },
      },
    });
    const missingSnapshot = buildAppContractSnapshot();
    expect(missingSnapshot.uiAuditStatus).toBe('unavailable');
    expect(missingSnapshot.uiAuditErrors).toBeNull();
    expect(missingSnapshot.telemetrySpanCount).toBe(0);
    expect(
      evaluateContractInvariants(missingSnapshot).find((c) => c.id === 'ui_audit_zero_errors')?.ok,
    ).toBe(false);

    vi.stubGlobal('window', {
      __DCC_UI_AUDIT__: {
        version: '1.0.0',
        runFullAudit: () => {
          throw new Error('audit boom');
        },
      },
    });
    const errorSnapshot = buildAppContractSnapshot();
    expect(errorSnapshot.uiAuditStatus).toBe('error');
    expect(errorSnapshot.uiAuditErrors).toBeNull();
    expect(errorSnapshot.uiAuditError).toContain('audit boom');
    expect(
      evaluateContractInvariants(errorSnapshot).find((c) => c.id === 'ui_audit_zero_errors')?.ok,
    ).toBe(false);
  });
});

describe('appContract invariant evaluator (Bombadil property contract)', () => {
  it('passes all core invariants on a healthy Personal Agent + Live DCC Viewport state', () => {
    const checks = evaluateContractInvariants(baseSnapshot());
    expect(checks.every((c) => c.ok)).toBe(true);
  });

  it('flags personal_mode_hides_dev_project_bar when Muse shows project bar without a bound project', () => {
    const checks = evaluateContractInvariants(
      baseSnapshot({ workspaceMode: 'muse', boundProjectDir: null, projectContextBarVisible: true }),
    );
    const check = checks.find((c) => c.id === 'personal_mode_hides_dev_project_bar');
    expect(check?.ok).toBe(false);
  });

  it('allows project context bar in Muse mode once a coding directory is explicitly bound', () => {
    const checks = evaluateContractInvariants(
      baseSnapshot({
        workspaceMode: 'muse',
        boundProjectDir: 'C:/repo/demo',
        projectContextBarVisible: true,
      }),
    );
    expect(checks.every((c) => c.ok)).toBe(true);
  });

  it('allows the project picker before a binding only while the user explicitly requests it', () => {
    const request = baseSnapshot({
      workspaceMode: 'muse', boundProjectDir: null,
      projectContextBarVisible: true, projectContextExplicitlyExpanded: true,
    });
    expect(evaluateContractInvariants(request).every(check => check.ok)).toBe(true);
    const stale = evaluateContractInvariants({ ...request, projectContextExplicitlyExpanded: false });
    expect(stale.find(check => check.id === 'personal_mode_hides_dev_project_bar')?.ok).toBe(false);
  });

  it('flags live_viewport_tab_mounts_stage when right viewport tab is active but unmounted', () => {
    const checks = evaluateContractInvariants(
      baseSnapshot({
        rightPaneCollapsed: false,
        activeRightTabKind: 'dcc-viewport',
        liveViewportStageMounted: false,
      }),
    );
    const check = checks.find((c) => c.id === 'live_viewport_tab_mounts_stage');
    expect(check?.ok).toBe(false);
  });

  it('flags ui_audit_zero_errors when DOM audit detects hard layout/overlap errors', () => {
    const checks = evaluateContractInvariants(baseSnapshot({ uiAuditErrors: 2 }));
    const check = checks.find((c) => c.id === 'ui_audit_zero_errors');
    expect(check?.ok).toBe(false);
  });

  it('flags no_error_boundary_active when RootErrorBoundary intercepts a React crash', () => {
    const checks = evaluateContractInvariants(baseSnapshot({ errorBoundaryVisible: true }));
    const check = checks.find((c) => c.id === 'no_error_boundary_active');
    expect(check?.ok).toBe(false);
  });
});
