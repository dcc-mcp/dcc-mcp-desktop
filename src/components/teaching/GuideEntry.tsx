import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { GraduationCap } from 'lucide-react';
import { version } from '../../../package.json';
import { FALLBACK_LOCALE } from '../../i18n';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useDesktopUpdaterStore } from '../../services/desktopUpdater';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { createGuideKit, type GuideKit } from '../../vendor/guidekit/index.js';
import '../../vendor/guidekit/guidekit.css';
import './guideTheme.css';

const Connection = lazy(() => import('./DccOnboarding'));
const Practice = lazy(() => import('./WeComPractice'));

export function guideBlocked(state: Pick<ReturnType<typeof useGuidanceStore.getState>,
  'wizardOpen' | 'microTourOpen' | 'whatsNewOpen'>) {
  return state.wizardOpen || state.microTourOpen || state.whatsNewOpen;
}

function canOpen() {
  return !guideBlocked(useGuidanceStore.getState()) && !useDesktopUpdaterStore.getState().updateModalOpen;
}

export function GuideEntry() {
  const { t, i18n } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const controller = useRef<GuideKit | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [practice, setPractice] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const updating = useDesktopUpdaterStore((s) => s.updateModalOpen);
  const blocked = useGuidanceStore(guideBlocked) || updating;
  const launchPractice = useCallback(() => {
    if (!canOpen()) return;
    controller.current?.dismiss();
    setPractice(true);
  }, []);
  useOverlayOcclusion(Boolean(slot || practice));

  useEffect(() => {
    if (!root.current) return;
    const kit = createGuideKit({
      product: 'dcc-buddy', user: 'desktop-profile', version, root: root.current,
      locale: i18n.language, fallbackLocale: FALLBACK_LOCALE,
      translate: (key, params, lng) => i18n.t(key, { ...params, lng, fallbackLng: false }),
      labels: { close: { key: 'desktopGuide.close' } },
      guides: [
        { id: 'connection', trigger: 'manual', steps: [{
          kind: 'popover', anchor: 'entry', title: { key: 'desktopGuide.connection' },
          advanceOn: 'connection-verified',
        }] },
        { id: 'lost', trigger: 'event', event: 'connection-lost', when: { disconnected: true },
          steps: [{ kind: 'tooltip', anchor: 'entry', badge: { key: 'desktopGuide.alertBadge' },
            title: { key: 'desktopGuide.alertTitle' }, body: { key: 'desktopGuide.alertBody' },
            actions: [{ id: 'check', label: { key: 'desktopGuide.check' } }],
            nextLabel: { key: 'desktopGuide.ack' } }] },
      ],
      resolveAnchor: (id) => id === 'entry' ? anchor.current : null,
      onAction: (id) => { if (id === 'check') kit.replay('connection'); },
      mountContent: (container, current) => {
        if (current.id !== 'connection') return;
        setSlot(container);
        return () => setSlot(null);
      },
    });
    controller.current = kit;
    kit.start();
    const off = useWorkbenchStore.subscribe((next, prior) => {
      if (next.instances === prior.instances || kit.current()?.id === 'connection' || dialog.current?.open) return;
      const guidance = useGuidanceStore.getState();
      if (guideBlocked(guidance) || useDesktopUpdaterStore.getState().updateModalOpen ||
          (next.overlayOcclusionCount && !kit.current())) return;
      const id = prior.activeBoundDccId;
      if (id && prior.instances.some((i) => i.id === id && i.online) &&
        !next.instances.some((i) => i.id === id && i.online)) {
        kit.emit('connection-lost', { disconnected: true });
      } else if (next.instances.some((i) => i.online)) kit.update({ disconnected: false });
    });
    const openConnection = () => { if (canOpen()) kit.replay('connection'); };
    window.addEventListener('dcc-buddy:practice-wecom', launchPractice);
    window.addEventListener('dcc-buddy:guide-connect', openConnection);
    return () => {
      off();
      window.removeEventListener('dcc-buddy:practice-wecom', launchPractice);
      window.removeEventListener('dcc-buddy:guide-connect', openConnection);
      kit.destroy();
      controller.current = null;
    };
  }, [i18n, launchPractice]);

  useEffect(() => {
    const kit = controller.current;
    if (kit && kit.locale !== i18n.language) kit.setLocale(i18n.language);
  }, [i18n.language]);

  useEffect(() => {
    if (blocked) {
      controller.current?.dismiss();
      setPractice(false);
    }
  }, [blocked]);
  useEffect(() => {
    if (practice && !blocked) dialog.current?.showModal();
    else dialog.current?.close();
  }, [practice, blocked]);

  return <>
    <button type="button" ref={anchor} disabled={blocked} aria-haspopup="dialog" aria-expanded={!!slot}
      onClick={() => {
        if (!canOpen()) return;
        if (slot) controller.current?.dismiss();
        else controller.current?.replay('connection');
      }}
      className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 text-xs text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] disabled:opacity-50">
      <GraduationCap size={14} aria-hidden />{t('desktopGuide.entry')}
    </button>
    <div ref={root} className="dcc-guide" onDoubleClick={(event) => event.stopPropagation()} />
    {slot && createPortal(
      <Suspense fallback={<p>{t('desktopGuide.loading')}</p>}>
        <Connection onClose={() => controller.current?.dismiss()}
          onPractice={launchPractice}
          onComplete={() => controller.current?.emit('connection-verified')}
          onRelease={() => { controller.current?.dismiss(); useGuidanceStore.getState().openWhatsNew(); }} />
      </Suspense>, slot)}
    <dialog ref={dialog} onCancel={() => setPractice(false)} onKeyDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()} aria-label={t('desktopGuide.practice.entry')}
      className="m-auto max-h-[calc(100vh-32px)] w-[456px] max-w-[calc(100vw-24px)] overflow-auto rounded-xl border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-5 text-[var(--dcc-text)] shadow-xl backdrop:bg-black/40">
      {practice && <Suspense fallback={<p>{t('desktopGuide.loading')}</p>}>
        <Practice onClose={() => setPractice(false)} />
      </Suspense>}
    </dialog>
  </>;
}
