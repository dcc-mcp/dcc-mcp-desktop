import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Monitor } from 'lucide-react';
import { privateDisplay, type DisplayScope } from '../../api/privateDisplay';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { PrivateDisplayMonitor } from './PrivateDisplayMonitor';

function sameScope(a: DisplayScope, b: DisplayScope): boolean {
  return a.account === b.account && a.workspace === b.workspace && a.session === b.session;
}

export default function VirtualWorkspace() {
  const { t } = useTranslation();
  const [scopes, setScopes] = useState<DisplayScope[]>([]);
  const instances = useWorkbenchStore((s) => s.instances);
  const windows = useWorkbenchStore((s) => s.runningDccWindows);
  const open = useWorkbenchStore((s) => s.openDccLiveViewportTab);
  const local = instances.find((item) => item.online)?.dccApp || windows[0]?.dccApp;
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const next = await privateDisplay.scopes().catch(() => []);
      if (disposed) return;
      setScopes((previous) => previous.length === next.length && previous.every((scope, index) => {
        const candidate = next[index];
        return candidate ? sameScope(scope, candidate) : false;
      }) ? previous : next);
      timer = setTimeout(refresh, 950);
    };
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, []);
  const scope = scopes.length === 1 ? scopes[0] : null;
  return (
    <PrivateDisplayMonitor
      key={JSON.stringify([scope])}
      scope={scope}
      localSwitch={
        <button type="button" className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] disabled:opacity-50"
          disabled={!local} onClick={() => { if (local) open(local); }}
          title={t(local ? 'displayMonitor.local' : 'displayMonitor.noLocal')}>
          <Monitor size={13} aria-hidden />{t('displayMonitor.local')}
        </button>
      }
    />
  );
}
