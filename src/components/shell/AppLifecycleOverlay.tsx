import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { VoxyAvatar } from '../VoxyMascot';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import {
  resolveAgentDisplayName,
  useWorkbenchStore,
} from '../../stores/useWorkbenchStore';

/**
 * Cohesive App Lifecycle Overlay (Startup Entrance Skeleton + Pet-style Goodbye):
 * - On cold start before CueMesh answers (when no cached threads exist), displays
 *   a matte skeleton workbench silhouette with the Agent mascot popping in gently.
 * - When cold-start cache is already rendered while CueMesh reconciles live state,
 *   shows a calm non-blocking syncing pill at the top center.
 * - On app quit, hides native WebView2 via `useOverlayOcclusion` and plays a
 *   pet-style wave & fade-out goodbye transition during service teardown.
 */
export const AppLifecycleOverlay = memo(function AppLifecycleOverlay() {
  const { t } = useTranslation();
  const {
    skin,
    bootstrapPhase,
    exitingState,
    threads,
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
  } = useWorkbenchStore();

  const agentName = resolveAgentDisplayName({
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
  });

  const showFullStartupSplash = bootstrapPhase === 'starting' && threads.length === 0;
  const showNonBlockingSyncPill =
    (bootstrapPhase === 'starting' && threads.length > 0) || bootstrapPhase === 'syncing';
  const showGoodbyeCurtain = exitingState === 'quitting';

  useOverlayOcclusion(showFullStartupSplash || showGoodbyeCurtain);

  if (showGoodbyeCurtain) {
    return (
      <div
        role="status"
        aria-live="assertive"
        className="fixed inset-0 z-[70] flex flex-col items-center justify-center bg-[var(--dcc-canvas)]/95 backdrop-blur-[4px] select-none"
      >
        <div className="dcc-mascot-goodbye flex flex-col items-center gap-3.5">
          <div className="relative grid h-[92px] w-[92px] place-items-center rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] shadow-lg">
            <span className="pointer-events-none absolute -inset-1.5 rounded-full border border-[var(--dcc-divider)] opacity-70" />
            <VoxyAvatar skin={skin} size={76} animated active />
          </div>
          <div className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--dcc-text)]">
            {skin === 'fold'
              ? t('lifecycle.goodbyeTitleOrb', 'Orb is taking a break — see you next time')
              : t('lifecycle.goodbyeTitle', 'See you next time', { agent: agentName })}
          </div>
          <div className="text-[12px] text-[var(--dcc-muted)]">
            {t(
              'lifecycle.goodbyeSubtitle',
              'Saving Agent memory and shutting down local services…',
            )}
          </div>
          <div className="mt-1 h-[3px] w-[148px] overflow-hidden rounded-full bg-[var(--dcc-hover)]">
            <div className="dcc-progress-glide h-full w-1/2 rounded-full bg-[var(--dcc-secondary)]" />
          </div>
        </div>
      </div>
    );
  }

  if (showFullStartupSplash) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="fixed inset-0 z-[60] flex bg-[var(--dcc-canvas)] select-none"
      >
        {/* Left Sidebar Skeleton Silhouette */}
        <div className="hidden w-[256px] shrink-0 flex-col gap-3 border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-3.5 md:flex">
          <div className="dcc-skeleton-bar h-[28px] w-[120px] rounded-lg" />
          <div className="dcc-skeleton-bar h-[34px] w-full rounded-[9px]" />
          <div className="mt-2 space-y-2">
            {[86, 72, 92, 64, 78, 60].map((pct, i) => (
              <div
                key={i}
                style={{ width: `${pct}%` }}
                className="dcc-skeleton-bar h-[22px] rounded-md"
              />
            ))}
          </div>
        </div>

        {/* Center Mascot Welcome + Skeleton Cards */}
        <div className="relative flex flex-1 flex-col items-center justify-center px-6">
          <div className="dcc-mascot-enter flex flex-col items-center text-center">
            <div className="dcc-mascot-float grid h-[88px] w-[88px] place-items-center rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)]">
              <VoxyAvatar skin={skin} size={74} animated active />
            </div>
            <h2 className="mt-4 text-[16px] font-semibold tracking-[-0.015em] text-[var(--dcc-text)]">
              {t('lifecycle.startingTitle', 'Waking up {{agent}}…', { agent: agentName })}
            </h2>
            <p className="mt-1 text-[12px] text-[var(--dcc-muted)]">
              {t(
                'lifecycle.startingSubtitle',
                'Starting CueMesh control plane, DCC-MCP Gateway, and restoring workspace…',
              )}
            </p>
            <div className="mt-4 h-[3px] w-[180px] overflow-hidden rounded-full bg-[var(--dcc-hover)]">
              <div className="dcc-progress-glide h-full w-1/3 rounded-full bg-[var(--dcc-secondary)]" />
            </div>
          </div>

          <div className="mt-10 grid w-full max-w-[560px] gap-2.5 sm:grid-cols-3">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="space-y-2 rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3.5"
              >
                <div className="dcc-skeleton-bar h-[13px] w-2/3 rounded" />
                <div className="dcc-skeleton-bar h-[10px] w-full rounded" />
                <div className="dcc-skeleton-bar h-[10px] w-4/5 rounded" />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (showNonBlockingSyncPill) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed left-1/2 top-[44px] z-[45] -translate-x-1/2"
      >
        <div className="dcc-mascot-enter inline-flex items-center gap-2 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] px-3 py-1 text-[11px] text-[var(--dcc-secondary)] shadow-md">
          <VoxyAvatar skin={skin} size={16} animated active />
          <span className="whitespace-nowrap">
            {t('lifecycle.syncingBanner', 'Syncing latest sessions & workspace…')}
          </span>
        </div>
      </div>
    );
  }

  return null;
});
