/**
 * Machine-readable App State Contract & Invariant Evaluator (`window.__DCC_CONTRACT__`).
 *
 * Designed for Bombadil (`@antithesishq/bombadil`) autonomous property-based UI testing
 * and zero-boilerplate CI verification. Reads deterministic workbench state + live DOM
 * invariants without coupling tests to brittle per-feature selectors.
 */

import type { DccUiAuditGlobal } from './uiAuditRuntime';
import type { DccTelemetryGlobal } from './telemetryLogger';

export interface AppContractStateInput {
  workspaceMode: string;
  railView: string;
  theme: string;
  activeThreadId: string | null;
  activeThreadRunning: boolean;
  boundProjectDir: string | null;
  queuedPromptsCount: number;
  allQueuedThreadsValid: boolean;
  liveCallState: string;
  rightPaneCollapsed: boolean;
  activeRightTabKind: string | null;
  activeRightTabDcc: string | null;
  autoFollowDccViewport: boolean;
  onlineDccCount: number;
  overlayOccluding: boolean;
  activeTurnHasDuplicateIds: boolean;
}

export interface AppContractSnapshot extends AppContractStateInput {
  timestamp: string;
  projectContextBarVisible: boolean;
  liveViewportStageMounted: boolean;
  headlessHubMounted: boolean;
  errorBoundaryVisible: boolean;
  workbenchRootAlive: boolean;
  uiAuditErrors: number;
  telemetrySpanCount: number;
}

export interface AppInvariantCheck {
  id: string;
  ok: boolean;
  detail?: string;
}

export interface AppContractBridge {
  snapshot: () => AppContractSnapshot;
  checkInvariants: () => { ok: boolean; checks: AppInvariantCheck[]; snapshot: AppContractSnapshot };
}

type StateReader = () => AppContractStateInput;

let registeredReader: StateReader | null = null;

export function registerAppContractReader(reader: StateReader | null): void {
  registeredReader = reader;
}

export function evaluateContractInvariants(snapshot: AppContractSnapshot): AppInvariantCheck[] {
  const checks: AppInvariantCheck[] = [
    {
      id: 'personal_mode_hides_dev_project_bar',
      ok: !(
        snapshot.workspaceMode === 'muse' &&
        !snapshot.boundProjectDir &&
        snapshot.projectContextBarVisible
      ),
      detail: `mode=${snapshot.workspaceMode}, bound=${Boolean(snapshot.boundProjectDir)}, visible=${snapshot.projectContextBarVisible}`,
    },
    {
      id: 'queue_never_references_missing_thread',
      ok: snapshot.allQueuedThreadsValid,
      detail: `queued=${snapshot.queuedPromptsCount}`,
    },
    {
      id: 'no_duplicate_turn_ids',
      ok: !snapshot.activeTurnHasDuplicateIds,
    },
    {
      id: 'live_viewport_tab_mounts_stage',
      ok:
        snapshot.rightPaneCollapsed ||
        snapshot.activeRightTabKind !== 'dcc-viewport' ||
        snapshot.liveViewportStageMounted,
      detail: `collapsed=${snapshot.rightPaneCollapsed}, tab=${snapshot.activeRightTabKind}, mounted=${snapshot.liveViewportStageMounted}`,
    },
    {
      id: 'no_error_boundary_active',
      ok: !snapshot.errorBoundaryVisible,
      detail: `errorBoundaryVisible=${snapshot.errorBoundaryVisible}`,
    },
    {
      id: 'workbench_root_alive',
      ok: snapshot.workbenchRootAlive,
      detail: `workbenchRootAlive=${snapshot.workbenchRootAlive}`,
    },
    {
      id: 'ui_audit_zero_errors',
      ok: snapshot.uiAuditErrors === 0,
      detail: `uiAuditErrors=${snapshot.uiAuditErrors}`,
    },
  ];
  return checks;
}

function isElementVisible(selector: string): boolean {
  if (typeof document === 'undefined') return false;
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function buildAppContractSnapshot(): AppContractSnapshot {
  const base: AppContractStateInput = registeredReader
    ? registeredReader()
    : {
        workspaceMode: 'unknown',
        railView: 'home',
        theme: typeof document !== 'undefined' ? document.documentElement.dataset.theme || 'dark' : 'dark',
        activeThreadId: null,
        activeThreadRunning: false,
        boundProjectDir: null,
        queuedPromptsCount: 0,
        allQueuedThreadsValid: true,
        liveCallState: 'idle',
        rightPaneCollapsed: true,
        activeRightTabKind: null,
        activeRightTabDcc: null,
        autoFollowDccViewport: true,
        onlineDccCount: 0,
        overlayOccluding: false,
        activeTurnHasDuplicateIds: false,
      };

  const auditApi: DccUiAuditGlobal | undefined =
    typeof window !== 'undefined' ? window.__DCC_UI_AUDIT__ : undefined;
  const telApi: DccTelemetryGlobal | undefined =
    typeof window !== 'undefined' ? window.__DCC_TELEMETRY__ : undefined;

  let uiAuditErrors = 0;
  try {
    uiAuditErrors = auditApi?.runFullAudit()?.counts?.error ?? 0;
  } catch {
    uiAuditErrors = 0;
  }
  let telemetrySpanCount = 0;
  try {
    telemetrySpanCount = telApi?.getTraceWaterfall()?.spanCount ?? 0;
  } catch {
    telemetrySpanCount = 0;
  }

  return {
    ...base,
    timestamp: new Date().toISOString(),
    projectContextBarVisible: isElementVisible('[data-testid="project-context-bar"]'),
    liveViewportStageMounted: isElementVisible('[data-testid="dcc-live-viewport-stage"]'),
    headlessHubMounted: isElementVisible('[data-testid="headless-service-hub-card"]'),
    errorBoundaryVisible: isElementVisible('[data-testid="root-error-boundary"]'),
    workbenchRootAlive: isElementVisible('.dcc-personal-workbench, [data-dcc-mobile]'),
    uiAuditErrors,
    telemetrySpanCount,
  };
}

export function installAppContractBridge(): void {
  if (typeof window === 'undefined') return;
  const bridge: AppContractBridge = {
    snapshot: buildAppContractSnapshot,
    checkInvariants: () => {
      const snapshot = buildAppContractSnapshot();
      const checks = evaluateContractInvariants(snapshot);
      return {
        ok: checks.every((c) => c.ok),
        checks,
        snapshot,
      };
    },
  };
  (window as unknown as Record<string, unknown>).__DCC_CONTRACT__ = bridge;
}
