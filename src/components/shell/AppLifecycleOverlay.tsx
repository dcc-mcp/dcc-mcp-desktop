import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { AgentActivityDots } from '@auroraview/agent-ui/streaming-cards';
import { useVisibleActivity } from '../../vendor/conversation/ActivityDots';
import { WorkbenchAvatar } from '../WorkbenchAvatar';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import {
  resolveAgentDisplayName,
  useWorkbenchStore,
} from '../../stores/useWorkbenchStore';

export const AppLifecycleOverlay = memo(function AppLifecycleOverlay() {
  const { t } = useTranslation();
  const agentName = useWorkbenchStore((state) =>
    state.exitingState === 'quitting' ? resolveAgentDisplayName(state) : null,
  );
  const showGoodbyeCurtain = agentName !== null;
  const phase = useWorkbenchStore(({ bootstrapPhase, threads }) =>
    bootstrapPhase === 'starting' && threads.length > 0 ? 'syncing' : bootstrapPhase,
  );
  const showActivity = useVisibleActivity(!showGoodbyeCurtain && phase !== 'ready');
  useOverlayOcclusion(phase === 'starting' || showGoodbyeCurtain);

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
            <WorkbenchAvatar size={76} live={false} />
          </div>
          <div className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--dcc-text)]">
            {t('lifecycle.goodbyeTitle', 'See you next time', { agent: agentName })}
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

  if (phase === 'starting') {
    return (
      <div role="status" aria-atomic="true" className="dcc-startup fixed inset-0 z-[60] select-none">
        <img src="/branding/dcc-mcp-desktop-mark.svg" width={48} height={48} alt="" />
        DCC Buddy
        <div className="dcc-startup-detail">
          <span>{t('lifecycle.restoringWorkspace')}</span>
          {showActivity && <AgentActivityDots variant="compact" />}
        </div>
      </div>
    );
  }

  if (phase === 'syncing') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed left-1/2 top-[44px] z-[45] -translate-x-1/2"
      >
        <div className="inline-flex items-center gap-2 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] px-3 py-1 text-[11px] text-[var(--dcc-secondary)] shadow-md">
          {showActivity && <AgentActivityDots variant="compact" />}
          <span className="whitespace-nowrap">
            {t('lifecycle.syncingBanner', 'Syncing latest sessions & workspace…')}
          </span>
        </div>
      </div>
    );
  }

  return null;
});
