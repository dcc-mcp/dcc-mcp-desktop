import { LiveStreamIcon, RemoteDisplayIcon } from '@auroraview/icons/ui';
import { useTranslation } from 'react-i18next';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { RightTab } from '../../types/workbench';
import { parseInstancePid, resolveScreenSource, selectScreenInstance } from './screenSource';
import { DccLiveViewportSurface } from './DccLiveViewportSurface';
import VirtualWorkspace from './VirtualWorkspace';

export function ScreenWorkspace({ tab }: { tab: RightTab }) {
  const { t } = useTranslation();
  const { instances, runningDccWindows, openDccLiveViewportTab, openPrivateDisplayTab } = useWorkbenchStore();
  const selectedInstance = selectScreenInstance(instances, tab);
  const localDcc = tab.dccApp?.trim() || selectedInstance?.dccApp || runningDccWindows[0]?.dccApp;
  const hostSource = resolveScreenSource(selectedInstance);
  const hostLabel = t(
    hostSource === 'remote' ? 'screen.sources.remote' : 'screen.sources.local',
    { defaultValue: hostSource === 'remote' ? 'Remote' : 'Local' },
  );
  const virtualLabel = t('screen.sources.virtual', { defaultValue: 'Virtual display' });
  const virtual = tab.monitorSource === 'virtual';

  const switchLocal = () => {
    if (!localDcc) return;
    const pid =
      selectedInstance && selectedInstance.dccApp.toLowerCase() === localDcc.toLowerCase()
        ? parseInstancePid(selectedInstance.name) ?? tab.dccPid
        : tab.dccPid;
    openDccLiveViewportTab(localDcc, selectedInstance?.name, pid);
  };

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--dcc-canvas)] text-[var(--dcc-text)]" data-testid="screen-workspace">
      <header className="flex min-w-0 shrink-0 items-center gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 py-2">
        <RemoteDisplayIcon decorative size={15} className="shrink-0 text-[var(--dcc-secondary)]" />
        <strong className="shrink-0 text-[12px]">{t('screen.tabTitle', { defaultValue: 'Screen' })}</strong>
        <span className="shrink-0 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-1 text-[10px] text-[var(--dcc-secondary)]">
          {t('screen.sourceLabel', { source: virtual ? virtualLabel : hostLabel, defaultValue: `Source · ${virtual ? virtualLabel : hostLabel}` })}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-pressed={virtual}
            onClick={openPrivateDisplayTab}
            className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] whitespace-nowrap ${virtual ? 'border-[var(--dcc-connected)] bg-[color-mix(in_srgb,var(--dcc-connected)_12%,transparent)] text-[var(--dcc-text)]' : 'border-[var(--dcc-card-border)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'}`}
          >
            <LiveStreamIcon decorative size={12} />{virtualLabel}
          </button>
          <button
            type="button"
            aria-pressed={!virtual}
            disabled={!localDcc}
            onClick={switchLocal}
            className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] whitespace-nowrap disabled:opacity-50 ${!virtual ? 'border-[var(--dcc-connected)] bg-[color-mix(in_srgb,var(--dcc-connected)_12%,transparent)] text-[var(--dcc-text)]' : 'border-[var(--dcc-card-border)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'}`}
          >
            <RemoteDisplayIcon decorative size={12} />{hostLabel}
          </button>
        </div>
      </header>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {virtual ? <VirtualWorkspace showLocalSwitch={false} /> : <DccLiveViewportSurface tab={tab} />}
      </div>
    </section>
  );
}

export default ScreenWorkspace;
