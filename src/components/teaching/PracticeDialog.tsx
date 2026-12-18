import { lazy, Suspense, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { isTauriRuntime } from '../../api/workbenchCommands';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useDesktopUpdaterStore } from '../../services/desktopUpdater';
import { useGuidanceStore } from '../../stores/useGuidanceStore';

const Practice = lazy(() => import('./WeComPractice'));

export function PracticeButton() {
  const { t } = useTranslation();
  const requested = useGuidanceStore((s) => s.practiceRequested);
  const open = useGuidanceStore((s) => s.requestPractice);
  const close = useGuidanceStore((s) => s.closePractice);
  if (!isTauriRuntime()) return null;

  return <div className="flex max-w-full flex-col items-start gap-1">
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
  const close = useGuidanceStore((s) => s.closePractice);
  const ready = useGuidanceStore((s) =>
    s.practiceRequested && !s.wizardOpen && !s.whatsNewOpen && !s.microTourOpen);
  const updating = useDesktopUpdaterStore((s) => s.updateModalOpen);
  const visible = ready && !updating;
  useOverlayOcclusion(visible);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!visible || !node) return;
    node.showModal();
    return () => node.close();
  }, [visible]);

  if (!visible) return null;
  return <dialog ref={dialog} onCancel={close} onKeyDown={(event) => event.stopPropagation()}
    aria-label={t('desktopGuide.practice.entry')}
    className="m-auto max-h-[calc(100vh-32px)] w-[520px] max-w-[calc(100vw-24px)] overflow-auto rounded-xl border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-5 text-[var(--dcc-text)] shadow-xl backdrop:bg-black/40">
    <Suspense fallback={<p role="status">{t('desktopGuide.practice.loading')}</p>}>
      <Practice onClose={close} />
    </Suspense>
  </dialog>;
}
