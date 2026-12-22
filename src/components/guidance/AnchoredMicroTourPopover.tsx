import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

/**
 * Orca-style Zero-Scrim 3-Step Anchored Micro-Tour (`1/3 -> 2/3 -> 3/3`).
 * - Never blacks out the main workspace: users stay 100% interactive.
 * - Step 2 provides an actionable "Split Right Pane" CTA that opens the real split container live.
 * - Automatically suppresses on narrow embedded DCC docks (< 560px).
 */
export function AnchoredMicroTourPopover({ isEmbeddedDcc }: { isEmbeddedDcc: boolean }) {
  const { t } = useTranslation();
  const {
    microTourOpen,
    microTourStep,
    setMicroTourStep,
    closeMicroTour,
    markChecklistFlag,
  } = useGuidanceStore();
  const { rightPaneCollapsed, toggleRightPane } = useWorkbenchStore();

  useOverlayOcclusion(microTourOpen && !isEmbeddedDcc);

  useEffect(() => {
    if (!microTourOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeMicroTour(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [microTourOpen, closeMicroTour]);

  if (!microTourOpen || isEmbeddedDcc) return null;

  const steps = [
    {
      title: t('guidance.tour.step1Title'),
      desc: t('guidance.tour.step1Desc'),
      cta: t('guidance.tour.next'),
      positionClass: 'left-[min(268px,calc(100vw-324px))] top-[50px]',
      caretClass: '-top-[5px] left-7 border-l border-t',
    },
    {
      title: t('guidance.tour.step2Title'),
      desc: t('guidance.tour.step2Desc'),
      cta: t('guidance.tour.step2Action'),
      positionClass: 'right-[18px] top-[50px]',
      caretClass: '-top-[5px] right-7 border-l border-t',
    },
    {
      title: t('guidance.tour.step3Title'),
      desc: t('guidance.tour.step3Desc'),
      cta: t('guidance.tour.finish'),
      positionClass: 'bottom-[112px] left-1/2 -translate-x-1/2',
      caretClass: '-bottom-[5px] left-1/2 -translate-x-1/2 border-b border-r',
    },
  ] as const;

  const current = steps[Math.max(0, Math.min(2, microTourStep - 1))]!;

  const handlePrimary = () => {
    if (microTourStep === 2) {
      if (rightPaneCollapsed) {
        toggleRightPane();
      }
      markChecklistFlag('openedRightSplit');
      setMicroTourStep(3);
      return;
    }
    if (microTourStep < 3) {
      setMicroTourStep(microTourStep + 1);
    } else {
      closeMicroTour(true);
    }
  };

  return (
    <aside
      role="dialog"
      aria-label={current.title}
      data-testid="anchored-micro-tour-popover"
      style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
      className={`fixed z-40 w-[312px] max-w-[calc(100vw-24px)] rounded-[13px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-4 text-[var(--dcc-text)] ${current.positionClass}`}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute h-[10px] w-[10px] rotate-45 border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] ${current.caretClass}`}
      />
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-[13.5px] font-semibold leading-snug text-[var(--dcc-text)]">
          {current.title}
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

      <p className="mt-1.5 text-[12px] leading-[1.55] text-[var(--dcc-muted)]">{current.desc}</p>

      <div className="mt-3.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1" aria-hidden="true">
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
            {current.cta}
          </button>
        </div>
      </div>
    </aside>
  );
}
