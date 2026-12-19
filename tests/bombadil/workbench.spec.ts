/**
 * Bombadil (`@antithesishq/bombadil`) Autonomous Property-Based UI Specification
 * for DCC Buddy Desktop (`dcc-mcp-desktop`).
 *
 * Run against local Vite preview + deterministic CueMesh/Bridge sandbox:
 *   npx @antithesishq/bombadil browser test http://127.0.0.1:4173/?cuemesh=http://127.0.0.1:17488 tests/bombadil/workbench.spec.ts
 *
 * Encodes cross-time LTL invariants (`always`, `eventually`, `implies`, `within`) so newly
 * added views, controls, and scheduling paths are automatically stress-tested without
 * hand-written step-by-step E2E boilerplate.
 */

// @ts-expect-error Optional dev-only Bombadil package imported when running `bombadil browser test`.
import { always, eventually, extract, now } from '@antithesishq/bombadil';
// @ts-expect-error Re-export Bombadil default autonomous browser action generators.
export * from '@antithesishq/bombadil/browser/defaults';

interface ContractBridge {
  snapshot?: () => {
    workspaceMode: string;
    railView: string;
    boundProjectDir: string | null;
    projectContextBarVisible: boolean;
    activeThreadRunning: boolean;
    queuedPromptsCount: number;
    allQueuedThreadsValid: boolean;
    liveCallState: string;
    rightPaneCollapsed: boolean;
    activeRightTabKind: string | null;
    liveViewportStageMounted: boolean;
    errorBoundaryVisible: boolean;
    workbenchRootAlive: boolean;
    activeTurnHasDuplicateIds: boolean;
    uiAuditErrors: number | null;
    uiAuditStatus: 'ok' | 'unavailable' | 'error';
    telemetrySpanCount: number;
  };
}

const contract = extract((state: { window: Window & { __DCC_CONTRACT__?: ContractBridge } }) =>
  state.window.__DCC_CONTRACT__?.snapshot?.() ?? null,
);

// 1. Zero hard layout/overlap/clipping/contrast UI errors across any reachable state.
export const zeroUiAuditErrors = always(() =>
  contract.current
    ? contract.current.uiAuditStatus === 'ok' && contract.current.uiAuditErrors === 0
    : true,
);

// 1b. React RootErrorBoundary must never trigger and root workbench must stay mounted.
export const noErrorBoundaryActive = always(() => !(contract.current?.errorBoundaryVisible ?? false));
export const workbenchRootAlive = always(() => contract.current?.workbenchRootAlive ?? true);

// 2. Personal Agent clean context invariant: Muse mode never leaks developer project bar unless explicitly bound.
export const personalAgentCleanContext = always(
  () =>
    !(
      contract.current?.workspaceMode === 'muse' &&
      !contract.current?.boundProjectDir &&
      contract.current?.projectContextBarVisible
    ),
);

// 3. Thread queue isolation invariant: queued prompts never dangle across deleted or mismatched threads.
export const queuedPromptsAlwaysBoundToValidThreads = always(
  () => contract.current?.allQueuedThreadsValid ?? true,
);

// 4. Streaming turn deduplication invariant: concurrent interrupts / steers never duplicate turn IDs.
export const noDuplicateConversationTurns = always(
  () => !(contract.current?.activeTurnHasDuplicateIds ?? false),
);

// 5. Live DCC Viewport Stage coherence invariant: active dcc-viewport tab always mounts the live stage cleanly.
export const liveDccViewportTabMountsStage = always(
  () =>
    !contract.current ||
    contract.current.rightPaneCollapsed ||
    contract.current.activeRightTabKind !== 'dcc-viewport' ||
    contract.current.liveViewportStageMounted,
);

// 6. Temporal convergence invariant: whenever a thread starts running, it must eventually settle or stay traceable.
export const runningTurnEventuallyRecordsTelemetry = always(
  now(() => Boolean(contract.current?.activeThreadRunning)).implies(
    eventually(() => (contract.current?.telemetrySpanCount ?? 0) > 0).within(10, 'seconds'),
  ),
);
