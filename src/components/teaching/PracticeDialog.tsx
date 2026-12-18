import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isTauriRuntime } from '../../api/workbenchCommands';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useDesktopUpdaterStore } from '../../services/desktopUpdater';
import { useGuidanceStore } from '../../stores/useGuidanceStore';

const Practice = lazy(() => import('./WeComPractice'));
const LiveGuide = lazy(() => import('./LiveConnection'));
const BindSettings = lazy(() => import('../../windows/main/integrations/WeComBindingPanel')
  .then(({ WeComBindingPanel }) => ({ default: WeComBindingPanel })));

export function PracticeButton() {
  const { t } = useTranslation();
  const requested = useGuidanceStore((s) => s.practiceRequested);
  const open = useGuidanceStore((s) => s.requestPractice);
  const connect = useGuidanceStore((s) => s.requestLiveGuide);
  const close = useGuidanceStore((s) => s.closePractice);
  if (!isTauriRuntime()) return null;

  return <div className="flex max-w-full flex-col items-start gap-1">
    {!requested && <button type="button" aria-haspopup="dialog" onClick={() => connect()}
      className="inline-flex min-h-9 items-center whitespace-nowrap rounded-lg bg-[var(--dcc-text)] px-3 text-sm text-[var(--dcc-canvas)]">
      {t('desktopGuide.live.entry')}
    </button>}
    <button type="button" aria-haspopup="dialog" onClick={requested ? close : open}
      className="inline-flex min-h-8 items-center rounded-lg border border-[var(--dcc-border-strong)] px-3 text-sm hover:bg-[var(--dcc-hover)]">
      {t(requested ? 'desktopGuide.cancelWait' : 'desktopGuide.practice.entry')}
    </button>
    <span role="status" className="text-xs leading-5 text-[var(--dcc-secondary)]">
      {t(requested ? 'desktopGuide.waitForModal' : 'desktopGuide.practice.notice')}
    </span>
  </div>;
}

// Keep the dialog outside the draggable title bar and the settings subtree.
// Wizard/update dialogs retain priority without dropping a manual request.
export function PracticeDialog() {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const verifyOnly = useGuidanceStore((s) => s.verifyGuideOnly);
  const live = useGuidanceStore((s) => s.liveGuideRequested);
  const [editing, setEditing] = useState(false);
  const close = useGuidanceStore((s) => s.closePractice);
  const ready = useGuidanceStore((s) =>
    s.practiceRequested && !s.wizardOpen && !s.whatsNewOpen && !s.microTourOpen);
  const updating = useDesktopUpdaterStore((s) => s.updateModalOpen);
  const visible = ready && !updating;
  useOverlayOcclusion(visible);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!visible || !node) {
      setEditing(false);
      return;
    }
    node.showModal();
    return () => node.close();
  }, [visible]);

  if (!visible) return null;
  return <dialog ref={dialog} onCancel={close} onKeyDown={(event) => event.stopPropagation()}
    aria-label={t(live ? 'desktopGuide.live.entry' : 'desktopGuide.practice.entry')}
    className="m-auto max-h-[calc(100vh-32px)] w-[520px] max-w-[calc(100vw-24px)] overflow-auto rounded-xl border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-5 text-[var(--dcc-text)] shadow-xl backdrop:bg-black/40">
    <Suspense fallback={<p role="status">{t(live ? 'desktopGuide.live.loading' : 'desktopGuide.practice.loading')}</p>}>
      {live ? <>
        <div hidden={editing}>
          <LiveGuide verifyOnly={verifyOnly} onClose={close} onSettings={() => setEditing(true)} />
        </div>
        {editing && <div className="space-y-3">
          <header className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{t('desktopGuide.live.settingsTitle')}</h2>
            <button className="min-h-9 rounded-lg border border-[var(--dcc-border-strong)] px-3 text-sm"
              type="button" onClick={() => setEditing(false)}>{t('desktopGuide.live.settingsBack')}</button>
          </header>
          <BindSettings agentId="voxy-lead" agentName="DCC Buddy" initialTab="existing" setupAction={t('desktopGuide.live.bindAction')} />
        </div>}
      </> : <Practice onClose={close} />}
    </Suspense>
  </dialog>;
}
