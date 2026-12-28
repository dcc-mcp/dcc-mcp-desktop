import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { setWorkbenchPanels } from '../../windows/main/workbenchPanels';
import { observeGuideTarget } from './tourAnchor';
import './microTour.css';

export function AnchoredMicroTourPopover() {
  const { t } = useTranslation();
  const { microTourOpen, microTourStep, setMicroTourStep, closeMicroTour } = useGuidanceStore();
  const panel = useRef<HTMLElement>(null);
  const [target, setTarget] = useState<'direct' | 'more' | null>(null);
  const active = microTourOpen && target !== null;
  useOverlayOcclusion(active);

  useLayoutEffect(() => {
    const element = panel.current;
    if (!microTourOpen || !element) return;
    return observeGuideTarget(element, microTourStep, box => {
      if (box) {
        // CSS keeps the last measured card inside the new viewport before the next frame.
        element.style.left = `clamp(12px, ${box.left}px, 100dvw - min(${box.width}px, 100dvw - 24px) - 12px)`;
        element.style.top = `clamp(16px, ${box.top}px, 100dvh - min(${box.height}px, 100dvh - 32px) - 16px)`;
        element.style.setProperty('--tour-height', box.height + 'px');
        element.style.setProperty('--tour-caret', box.caret + 'px');
        element.style.maxWidth = `min(${box.width}px, 100dvw - 24px)`;
        element.dataset.side = box.side;
      }
      setTarget(box ? box.fallback ? 'more' : 'direct' : null);
    });
  }, [microTourOpen, microTourStep]);

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229) {
        closeMicroTour(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, closeMicroTour]);

  if (!microTourOpen || typeof document === 'undefined' || !document.body) return null;

  const title = t('guidance.tour.step' + microTourStep + 'Title');
  const description = t('guidance.tour.step' + microTourStep + (target === 'more' ? 'More' : 'Desc'));
  const action = t('guidance.tour.' + (microTourStep === 3 ? 'finish' : microTourStep === 2 ? 'step2Action' : 'next'));

  const handlePrimary = () => {
    // Use the same responsive panel controller as the title bar, including on stacked layouts.
    if (microTourStep === 2) void setWorkbenchPanels({ rightPaneCollapsed: false });
    if (microTourStep < 3) setMicroTourStep(microTourStep + 1);
    else closeMicroTour(true);
  };

  return createPortal(
    <aside
      ref={panel}
      role="dialog"
      aria-label={title}
      aria-describedby="dcc-tour-description"
      data-testid="anchored-micro-tour-popover"
      data-step={microTourStep}
      className="dcc-micro-tour fixed z-40 text-[var(--dcc-text)]"
      style={{ visibility: active ? 'visible' : 'hidden' }}
    >
      <div className="dcc-scroll-thin dcc-tour-content">
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-[13.5px] font-semibold leading-snug text-[var(--dcc-text)]">
            {title}
          </h3>
          <button
            type="button"
            aria-label={t('guidance.common.close')}
            onClick={() => closeMicroTour(false)}
            className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <X size={13} />
          </button>
        </div>

        <p id="dcc-tour-description" className="mt-1.5 text-[12px] leading-[1.55] text-[var(--dcc-muted)]">{description}</p>

        <div className="mt-3.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="dcc-tour-dots flex items-center gap-1" aria-hidden="true">
              {[1, 2, 3].map((idx) => (
                <span
                  key={idx}
                  className={`h-[4px] rounded-full transition-all ${
                    idx === microTourStep
                      ? 'w-[14px] bg-[var(--dcc-text)]'
                      : 'w-[4px] bg-[var(--dcc-subtle)]'
                  }`}
                />
              ))}
            </div>
            <span className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
              {microTourStep} / 3
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {microTourStep > 1 && (
              <button
                type="button"
                onClick={() => setMicroTourStep(microTourStep - 1)}
                className="shrink-0 whitespace-nowrap rounded-md px-2 py-1 text-[11.5px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                {t('guidance.tour.back')}
              </button>
            )}
            <button
              type="button"
              data-testid="micro-tour-next-btn"
              onClick={handlePrimary}
              className="inline-flex h-[28px] shrink-0 items-center whitespace-nowrap rounded-[8px] bg-[var(--dcc-ink-btn)] px-3 text-[12px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
            >
              {action}
            </button>
          </div>
        </div>
      </div>
    </aside>,
    document.body,
  );
}
