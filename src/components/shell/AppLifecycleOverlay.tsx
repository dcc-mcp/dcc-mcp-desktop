import { DccBuddyAppIcon } from '@auroraview/icons/brand/dcc-buddy-app-icon';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { AgentActivityDots } from '@auroraview/agent-ui/streaming-cards';
import { useVisibleActivity } from '../../vendor/conversation/ActivityDots';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

export const AppLifecycleOverlay = memo(function AppLifecycleOverlay() {
  const { t } = useTranslation();
  const phase = useWorkbenchStore(({ bootstrapPhase, threads }) =>
    bootstrapPhase === 'starting' && threads.length > 0 ? 'syncing' : bootstrapPhase,
  );
  const showActivity = useVisibleActivity(phase !== 'ready');
  useOverlayOcclusion(phase === 'starting');

  if (phase === 'starting') {
    return (
      <div role="status" aria-atomic="true" className="dcc-startup fixed inset-0 z-[60] select-none">
        <DccBuddyAppIcon decorative size={48} />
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
