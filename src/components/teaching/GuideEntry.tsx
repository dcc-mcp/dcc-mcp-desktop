import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { FALLBACK_LOCALE } from '../../i18n';
import { GraduationCap } from 'lucide-react';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { createGuideKit, type GuideKit } from '../../vendor/guidekit/index.js';
import { currentRelease, desktopGuides, readLaunchReport, translateGuide } from './desktopGuides';
import '../../vendor/guidekit/guidekit.css';
import './guideTheme.css';

const DccOnboarding = lazy(() => import('./DccOnboarding'));

function legacyTipSeen() {
  try { return localStorage.getItem('dcc-buddy.guide.first-connection.v1') === 'seen'; }
  catch { return false; }
}

function resolveTarget(id: string, entry: HTMLElement) {
  if (id === 'external-sessions') {
    const section = document.querySelector<HTMLElement>('[data-guide-anchor="external-sessions"]');
    const rect = section?.getBoundingClientRect();
    if (rect?.width && rect.height && rect.left >= 0 && rect.top >= 0 &&
        rect.right <= innerWidth && rect.bottom <= innerHeight) return section;
  }
  return entry;
}

export function GuideEntry() {
  const { t, i18n } = useTranslation();
  const anchor = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const kit = useRef<GuideKit | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [loaded, setLoaded] = useState(false);
  const ready = useWorkbenchStore((s) => s.railView === 'home' && !s.filePickerOpen &&
    !s.lightboxImageUrl && !s.importModalOpen && !s.goalsPanelOpen &&
    s.overlayOcclusionCount <= (active ? 1 : 0));
  const sidebarCollapsed = useWorkbenchStore((s) => s.sidebarCollapsed);
  useOverlayOcclusion(Boolean(active));

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    void readLaunchReport().then((report) => {
      if (disposed || !root.current || !anchor.current) return;
      const entry = anchor.current;
      const controller = createGuideKit({
        product: 'dcc-buddy', user: 'desktop-profile', root: root.current,
        ...desktopGuides(report, legacyTipSeen()),
        resolveAnchor: (id) => resolveTarget(id, entry),
        locale: i18n.language, fallbackLocale: FALLBACK_LOCALE, translate: translateGuide,
        labels: { close: { key: 'desktopGuide.close' }, later: { key: 'desktopGuide.later' } },
        onAction: (id) => { if (id === 'connect') controller.replay('connect'); },
        onChange: (current) => setActive(current?.id ?? null),
        mountContent: (container, current) => {
          if (current.id !== 'connect') return;
          setSlot(container);
          return () => setSlot(null);
        },
      });
      kit.current = controller;
      setLoaded(true);
      unsubscribe = useWorkbenchStore.subscribe((state, previous) => {
        if (state.instances === previous.instances) return;
        const bound = previous.activeBoundDccId;
        const lost = bound && previous.instances.some((item) => item.id === bound && item.online)
          && !state.instances.some((item) => item.id === bound && item.online);
        // An open connection guide handles loss in place and retains the original instance.
        if (controller.current()?.id === 'connect') return;
        if (lost) controller.emit('connection-lost', { disconnected: true });
        else if (state.instances.some((item) => item.online)) controller.update({ disconnected: false });
      });
    });
    return () => {
      disposed = true;
      unsubscribe?.();
      kit.current?.destroy();
      kit.current = null;
    };
  }, [i18n]);

  useEffect(() => {
    if (kit.current && kit.current.locale !== i18n.language) kit.current.setLocale(i18n.language);
  }, [i18n.language]);

  useEffect(() => {
    const controller = kit.current;
    if (!loaded || !controller) return;
    if (!ready) {
      controller.update({ ready: false });
      return;
    }
    const start = () => {
      if (document.hidden) return;
      if (!controller.start({ ready: true })) controller.update({ ready: true });
    };
    const timer = window.setTimeout(start, 1200);
    document.addEventListener('visibilitychange', start);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', start);
    };
  }, [loaded, ready]);

  useEffect(() => {
    if (active) kit.current?.refresh();
  }, [active, sidebarCollapsed]);

  return (
    <>
      <button ref={anchor} type="button" disabled={!loaded} aria-haspopup="dialog" aria-expanded={Boolean(active)}
        className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 text-xs text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] aria-expanded:bg-[var(--dcc-active)]"
        onClick={() => active === 'connect' ? kit.current?.dismiss() : kit.current?.replay('connect')}>
        <GraduationCap size={14} aria-hidden />{t('desktopGuide.entry')}
      </button>
      <div ref={root} className="dcc-guide" onDoubleClick={(event) => event.stopPropagation()} />
      {slot && createPortal(
        <Suspense fallback={<p>{t('desktopGuide.loading')}</p>}>
          <DccOnboarding
            onClose={() => kit.current?.dismiss()}
            onComplete={() => kit.current?.emit('connection-verified', { disconnected: false })}
            onRelease={currentRelease ? () => kit.current?.replay('release') : undefined}
          />
        </Suspense>, slot,
      )}
    </>
  );
}
