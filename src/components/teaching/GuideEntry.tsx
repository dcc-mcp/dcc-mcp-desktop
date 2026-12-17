import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { GraduationCap, X } from 'lucide-react';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { GuideHeading, primary, secondary } from './GuideHeading';

const DccOnboarding = lazy(() => import('./DccOnboarding'));
const seenKey = 'dcc-buddy.guide.first-connection.v1';
let shownThisSession = false;

function firstVisit() {
  if (shownThisSession) return false;
  try { return localStorage.getItem(seenKey) !== 'seen'; }
  catch { return true; }
}

function rememberTip() {
  shownThisSession = true;
  try { localStorage.setItem(seenKey, 'seen'); }
  catch { /* Session memory still prevents repeated prompts. */ }
}

type Bounds = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;

export function guidePlacement(anchor: Bounds, width: number, height: number, vw: number, vh: number) {
  const gap = 12;
  const x = (anchor.left + anchor.right) / 2;
  if (anchor.right <= anchor.left || anchor.bottom <= anchor.top ||
      x < gap || x > vw - gap || anchor.top < 0 || anchor.bottom > vh) return null;
  const left = Math.max(gap, Math.min(x - width / 2, vw - width - gap));
  const below = vh - anchor.bottom - 2 * gap;
  const above = anchor.top - 2 * gap;
  const flip = height > below && above > below;
  const maxHeight = flip ? above : below;
  if (maxHeight < 96 || width > vw - 2 * gap) return null;
  const top = flip ? anchor.top - gap - Math.min(height, maxHeight) : anchor.bottom + gap;
  return { left, top, maxHeight, flip, arrow: Math.min(width - 18, Math.max(18, x - left)) };
}

type Mode = 'tip' | 'guide' | null;

export function GuideEntry() {
  const [mode, setMode] = useState<Mode>(null);
  const [position, setPosition] = useState<ReturnType<typeof guidePlacement>>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const ready = useWorkbenchStore((s) => s.railView === 'home' && !s.filePickerOpen &&
    !s.lightboxImageUrl && !s.importModalOpen && !s.goalsPanelOpen && !s.overlayOcclusionCount);
  const boundName = useWorkbenchStore((s) =>
    s.instances.find((item) => item.online && item.id === s.activeBoundDccId)?.name);
  useOverlayOcclusion(Boolean(mode && position));

  useEffect(() => {
    if (mode || !ready || !firstVisit()) return;
    const show = () => {
      if (!document.hidden && firstVisit()) setMode('tip');
    };
    const timer = window.setTimeout(show, 1200);
    document.addEventListener('visibilitychange', show);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', show);
    };
  }, [ready, mode]);

  function close() {
    rememberTip();
    setMode(null);
    setPosition(null);
  }

  useLayoutEffect(() => {
    const target = anchor.current;
    const panel = bubble.current;
    if (!mode || !target || !panel) return;
    const place = () => {
      const rect = target.getBoundingClientRect();
      const visible = target.isConnected && target.getClientRects().length &&
        getComputedStyle(target).visibility === 'visible';
      const next = visible ? guidePlacement(rect, panel.offsetWidth, panel.scrollHeight,
        window.innerWidth, window.innerHeight) : null;
      setPosition(next);
      if (next) shownThisSession = true;
    };
    const outside = (event: PointerEvent) => {
      if (!panel.contains(event.target as Node) && !target.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      close();
      target.focus({ preventScroll: true });
    };
    place();
    const resize = new ResizeObserver(place);
    const visibility = new IntersectionObserver(place);
    visibility.observe(target);
    resize.observe(target);
    resize.observe(panel);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    window.visualViewport?.addEventListener('resize', place);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      resize.disconnect();
      visibility.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
      window.visualViewport?.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [mode]);

  function openGuide() {
    rememberTip();
    setMode('guide');
  }

  return (
    <>
      <button ref={anchor} type="button" aria-haspopup="dialog" aria-expanded={Boolean(mode && position)}
        aria-controls={mode ? 'dcc-guide' : undefined}
        className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 text-xs text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] aria-expanded:bg-[var(--dcc-active)]"
        onClick={() => mode === 'guide' ? close() : openGuide()}>
        <GraduationCap size={14} aria-hidden />新手引导
      </button>
      {mode && (
        <div ref={bubble} id="dcc-guide" role="dialog" aria-modal="false" aria-labelledby="dcc-onboarding-title"
          onDoubleClick={(event) => event.stopPropagation()}
          className="fixed z-50 w-[348px] max-w-[calc(100vw-24px)] rounded-xl border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] text-sm leading-relaxed text-[var(--dcc-text)] shadow-xl"
          style={{ visibility: position ? 'visible' : 'hidden', left: position?.left, top: position?.top }}>
          <span aria-hidden className={'absolute size-3 rotate-45 border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] ' +
            (position?.flip ? '-bottom-[7px] border-b border-r' : '-top-[7px] border-l border-t')}
            style={{ left: (position?.arrow ?? 0) - 7 }} />
          <div className="overflow-y-auto p-4" style={{ maxHeight: position?.maxHeight }}>
            <button type="button" onClick={close} aria-label="关闭新手引导"
              className="absolute right-2 top-2 grid size-8 shrink-0 place-items-center rounded-md text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]">
              <X size={15} />
            </button>
            {mode === 'tip' ? (
              <>
                <GuideHeading label="新功能" title="连接你的创作软件" />
                <p className="mt-2 break-words text-[var(--dcc-secondary)]">
                  {boundName ? '已检测到 ' + boundName + '。' : '在这里选择正在使用的创作软件。'}
                  用只读握手检查连接，不会修改场景。
                </p>
                <footer className="mt-4 flex items-center justify-end gap-2">
                  <button type="button" className={secondary} onClick={close}>知道了</button>
                  <button type="button" className={primary} onClick={openGuide}>开始引导</button>
                </footer>
              </>
            ) : (
              <Suspense fallback={<GuideHeading label="引导" title="正在检测连接…" />}>
                <DccOnboarding onClose={close} />
              </Suspense>
            )}
          </div>
        </div>
      )}
    </>
  );
}
