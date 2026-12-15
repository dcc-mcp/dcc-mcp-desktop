import { describe, expect, it } from 'vitest';
import {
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
    uiAuditErrors: 0,
    telemetrySpanCount: 2,
    ...overrides,
  };
}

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
});
