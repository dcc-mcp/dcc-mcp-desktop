/**
 * Machine-readable App State Contract & Invariant Evaluator (`window.__DCC_CONTRACT__`).
 *
 * Designed for Bombadil (`@antithesishq/bombadil`) autonomous property-based UI testing
 * and zero-boilerplate CI verification. Reads deterministic workbench state + live DOM
 * invariants without coupling tests to brittle per-feature selectors.
 */

import type { DccUiAuditGlobal } from './uiAuditRuntime';
import type { DccTelemetryGlobal } from './telemetryLogger';
import { readClientHealth } from './clientHealth';

export interface AppContractStateInput {
  conversation?: ReturnType<typeof import('../windows/main/assistant/conversationActions').conversationSnapshot>;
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

export type UiAuditStatus = 'ok' | 'unavailable' | 'error';

export interface AppContractSnapshot extends AppContractStateInput {
  timestamp: string;
  projectContextBarVisible: boolean;
  projectContextExplicitlyExpanded?: boolean;
  liveViewportStageMounted: boolean;
  headlessHubMounted: boolean;
  errorBoundaryVisible: boolean;
  workbenchRootAlive: boolean;
  uiAuditErrors: number | null;
  uiAuditStatus: UiAuditStatus;
  uiAuditError?: string;
  telemetrySpanCount: number;
}

export interface AppInvariantCheck {
  id: string;
  ok: boolean;
  detail?: string;
}

export interface AppContractBridge {
  snapshot: () => AppContractSnapshot;
  diagnostics: typeof readClientHealth;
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
        !snapshot.projectContextExplicitlyExpanded &&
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
        (snapshot.railView !== 'home' &&
          snapshot.railView !== 'feed' &&
          snapshot.railView !== 'memory') ||
        snapshot.rightPaneCollapsed ||
        snapshot.activeRightTabKind !== 'dcc-viewport' ||
        snapshot.liveViewportStageMounted,
      detail: `railView=${snapshot.railView}, collapsed=${snapshot.rightPaneCollapsed}, tab=${snapshot.activeRightTabKind}, mounted=${snapshot.liveViewportStageMounted}`,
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
      id: 'conversation_display_matches_preference',
      ok: snapshot.conversation?.render.state !== 'mismatch',
      detail: snapshot.conversation
        ? `display=${snapshot.conversation.display}, render=${snapshot.conversation.render.state}`
        : 'no_conversation',
    },
    {
      id: 'ui_audit_zero_errors',
      ok: snapshot.uiAuditStatus === 'ok' && snapshot.uiAuditErrors === 0,
      detail: `status=${snapshot.uiAuditStatus}, uiAuditErrors=${String(snapshot.uiAuditErrors)}${
        snapshot.uiAuditError ? `, error=${snapshot.uiAuditError}` : ''
      }`,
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

  let uiAuditErrors: number | null = null;
  let uiAuditStatus: UiAuditStatus = 'unavailable';
  let uiAuditError: string | undefined;
  if (typeof auditApi?.runFullAudit === 'function') {
    try {
      const result = auditApi.runFullAudit();
      const errCount = result?.counts?.error;
      if (typeof errCount === 'number' && Number.isFinite(errCount)) {
        uiAuditErrors = errCount;
        uiAuditStatus = 'ok';
      } else {
        uiAuditErrors = null;
        uiAuditStatus = 'error';
        uiAuditError = 'runFullAudit() returned an invalid counts.error value';
      }
    } catch (err) {
      uiAuditErrors = null;
      uiAuditStatus = 'error';
      uiAuditError = err instanceof Error ? err.message : String(err);
    }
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
    projectContextExplicitlyExpanded: isElementVisible('[data-testid="project-context-bar"][data-explicit-open="true"]'),
    liveViewportStageMounted: isElementVisible('[data-testid="dcc-live-viewport-stage"]'),
    headlessHubMounted: isElementVisible('[data-testid="headless-service-hub-card"]'),
    errorBoundaryVisible: isElementVisible('[data-testid="root-error-boundary"]'),
    workbenchRootAlive: isElementVisible('.dcc-personal-workbench, [data-dcc-mobile]'),
    uiAuditErrors,
    uiAuditStatus,
    ...(uiAuditError ? { uiAuditError } : {}),
    telemetrySpanCount,
  };
}

export function installAppContractBridge(): void {
  if (typeof window === 'undefined') return;
  const bridge: AppContractBridge = {
    snapshot: buildAppContractSnapshot,
    diagnostics: readClientHealth,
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
