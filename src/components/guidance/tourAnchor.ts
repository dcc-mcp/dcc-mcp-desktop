import type { AnchorRect } from '../ui/AnchoredPopover';

type Side = 'top' | 'bottom';
const EDGE_X = 12;
const EDGE_Y = 16;
const GAP = 12;

/** Both DOM rectangles and the fixed portal use viewport CSS pixels. */
export function guideLayout(
  anchor: AnchorRect,
  card: Pick<AnchorRect, 'width' | 'height'>,
  view: AnchorRect,
  preference: Side,
) {
  const above = anchor.top - view.top - EDGE_Y - GAP;
  const below = view.bottom - EDGE_Y - GAP - anchor.bottom;
  const preferred = preference === 'top' ? above : below;
  const side = preferred >= card.height ? preference : above > below ? 'top' : 'bottom';
  const width = Math.min(card.width, Math.max(0, view.width - 2 * EDGE_X));
  const height = Math.max(0, Math.min(card.height, side === 'top' ? above : below));
  const center = anchor.left + anchor.width / 2;
  const left = Math.max(view.left + EDGE_X, Math.min(center - width / 2, view.right - EDGE_X - width));
  const top = side === 'top' ? anchor.top - height - GAP : anchor.bottom + GAP;
  const caret = Math.max(16, Math.min(width - 16, center - left));
  return { left, top, width, height, side, caret };
}

const targets: Record<number, string[]> = {
  1: ['[data-testid="sidebar-new-chat"]', '[data-testid="compact-rail-new-chat"]', '[data-tour-anchor="new"]', '[data-layout-more]'],
  2: ['[data-tour-anchor="split"]', '[data-layout-more]'],
  3: ['[data-tour-anchor="model"]', '[data-tour-anchor="tools"]'],
};

function viewport(): AnchorRect {
  const visual = window.visualViewport;
  const width = visual?.width ?? window.innerWidth;
  const height = visual?.height ?? window.innerHeight;
  const left = visual?.offsetLeft ?? 0;
  const top = visual?.offsetTop ?? 0;
  return { width, height, left, top, right: left + width, bottom: top + height };
}

function findTarget(step: number, view: AnchorRect) {
  for (const selector of targets[step] ?? []) {
    for (const button of document.querySelectorAll<HTMLElement>(selector)) {
      if (button.closest('[inert],[aria-hidden="true"],[hidden]') || button.checkVisibility?.({ visibilityProperty: true }) === false) continue;
      const box = button.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      if (!box.width || !box.height || x < view.left || x > view.right || y < view.top || y > view.bottom) continue;
      return { button, box };
    }
  }
}

type Placement = ReturnType<typeof guideLayout> & { fallback: boolean };

export function observeGuideTarget(panel: HTMLElement, step: number, place: (box: Placement | null) => void) {
  let target: HTMLElement | undefined;
  let frame: number | undefined;
  let disposed = false;

  function schedule() {
    if (disposed || frame !== undefined) return;
    if (!window.requestAnimationFrame) return update();
    frame = window.requestAnimationFrame(update);
  }
  const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
  const changes = typeof MutationObserver === 'undefined' ? null : new MutationObserver(records => {
    if (records.some(record => !panel.contains(record.target))) schedule();
  });

  function update() {
    frame = undefined;
    if (disposed) return;
    const view = viewport();
    const current = findTarget(step, view);
    const next = current?.button;
    if (target !== next) {
      target?.removeAttribute('data-tour-highlight');
      sizes?.disconnect();
      target = next;
      sizes?.observe(panel);
      // A splitter can move a fixed-size button without resizing it.
      for (let element = target; element; element = element.parentElement ?? undefined) sizes?.observe(element);
    }
    if (!target || !current || target.getAttribute('aria-expanded') === 'true') {
      target?.removeAttribute('data-tour-highlight');
      place(null);
      return;
    }
    const measured = panel.getBoundingClientRect();
    const height = Math.max(measured.height, (panel.firstElementChild?.scrollHeight ?? 0) + 2);
    const preferTop = step === 3 && !target.closest('[data-creative-home]');
    const box = guideLayout(current.box, { width: 312, height }, view, preferTop ? 'top' : 'bottom');
    target.setAttribute('data-tour-highlight', '');
    place({ ...box, fallback: target.hasAttribute?.('data-layout-more') || target.getAttribute('data-tour-anchor') === 'tools' });
  }

  update();
  changes?.observe(document.documentElement, {
    subtree: true, childList: true, attributes: true,
    attributeFilter: ['inert', 'aria-hidden', 'aria-expanded', 'class', 'style', 'hidden', 'data-open'],
  });
  window.addEventListener('resize', schedule);
  window.addEventListener('scroll', schedule, true);
  window.addEventListener('transitionend', schedule);
  window.visualViewport?.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('scroll', schedule);
  return () => {
    disposed = true;
    window.removeEventListener('resize', schedule);
    window.removeEventListener('scroll', schedule, true);
    window.removeEventListener('transitionend', schedule);
    window.visualViewport?.removeEventListener('resize', schedule);
    window.visualViewport?.removeEventListener('scroll', schedule);
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    sizes?.disconnect();
    changes?.disconnect();
    target?.removeAttribute('data-tour-highlight');
  };
}
