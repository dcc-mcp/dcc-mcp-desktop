import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RemoteDisplayIcon } from '@auroraview/icons/ui/remote-display';
import { cuemeshClient } from '../../api/cuemeshClient';
import { privateDisplay, type DisplayScope } from '../../api/privateDisplay';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { PrivateDisplayMonitor } from './PrivateDisplayMonitor';

function sameScope(a: DisplayScope | null, b: DisplayScope | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.account === b.account && a.workspace === b.workspace && a.session === b.session;
}

export default function VirtualWorkspace({ showLocalSwitch = true }: { showLocalSwitch?: boolean }) {
  const { t } = useTranslation();
  const [resolved, setResolved] = useState<{ revision: number; scope: DisplayScope | null }>({
    revision: -1,
    scope: null,
  });
  const activeThreadId = useWorkbenchStore((s) => s.activeThreadId);
  const activeThread = useWorkbenchStore((s) =>
    s.threads.find((thread) => thread.id === s.activeThreadId),
  );
  const instances = useWorkbenchStore((s) => s.instances);
  const windows = useWorkbenchStore((s) => s.runningDccWindows);
  const open = useWorkbenchStore((s) => s.openDccLiveViewportTab);
  const local = instances.find((item) => item.online)?.dccApp || windows[0]?.dccApp;
  const workspace = (activeThread?.worktreePath || activeThread?.projectDir || '').trim();
  const session = (activeThreadId || '').trim();

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let lastRevision = cuemeshClient.getConnectionRevision();
    // Immediately drop the previous scope when thread or workspace changes so
    // the prior PrivateDisplayMonitor reader is unmounted right away.
    setResolved({ revision: lastRevision, scope: null });

    const refresh = async () => {
      const currentRevision = cuemeshClient.getConnectionRevision();
      if (currentRevision !== lastRevision) {
        lastRevision = currentRevision;
        if (!disposed) setResolved({ revision: currentRevision, scope: null });
      }
      let next: { revision: number; scope: DisplayScope | null };
      if (workspace && session) {
        const accountScope = await cuemeshClient.getDisplayAccountScope().catch(() => null);
        if (disposed) return;
        next = accountScope
          ? { revision: accountScope.revision, scope: { account: accountScope.account, workspace, session } }
          : { revision: cuemeshClient.getConnectionRevision(), scope: null };
      } else {
        next = { revision: currentRevision, scope: null };
      }
      if (!disposed && !next.scope && !(workspace && session)) {
        const showcase = await privateDisplay.showcaseEnabled().catch(() => false);
        if (disposed) return;
        if (showcase) {
          const scopes = await privateDisplay.scopes().catch(() => []);
          if (disposed) return;
          if (scopes.length === 1) {
            next = { revision: cuemeshClient.getConnectionRevision(), scope: scopes[0] };
          }
        }
      }
      if (disposed) return;
      setResolved((previous) =>
        previous.revision === next.revision && sameScope(previous.scope, next.scope)
          ? previous
          : next,
      );
      timer = setTimeout(refresh, 950);
    };
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [workspace, session]);

  return (
    <PrivateDisplayMonitor
      key={JSON.stringify([resolved.revision, resolved.scope])}
      scope={resolved.scope}
      localSwitch={
        showLocalSwitch ? (
          <button
            type="button"
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] disabled:opacity-50"
            disabled={!local}
            onClick={() => {
              if (local) open(local);
            }}
            title={t(local ? 'displayMonitor.local' : 'displayMonitor.noLocal')}
          >
            <RemoteDisplayIcon decorative size={13} />
            {t('displayMonitor.local')}
          </button>
        ) : undefined
      }
    />
  );
}
