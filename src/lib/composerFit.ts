import { type RefObject, useLayoutEffect, useState } from 'react';

export interface ComposerFit {
  /** Primary control indices that collapsed into the overflow (`...`) menu. */
  hidden: ReadonlySet<number>;
  /** Primary control indices rendered as compact icon-only triggers. */
  iconOnly: ReadonlySet<number>;
  /** True only when even the narrowest layout overflows and must wrap. */
  wrap: boolean;
}

export interface ComposerSlots {
  /** Natural rendered width of each primary control, in slot order. */
  widths: number[];
  /** Narrowest width the model pill can shrink to by truncating its label. */
  modelMinWidth: number;
  iconWidth: number;
  moreWidth: number;
  gap: number;
  available: number;
  isModel: boolean[];
  /** Active danger/approval controls never hide into the overflow menu. */
  danger: boolean[];
  /** True if the overflow menu already contains secondary actions. */
  hasExtra: boolean;
}

export interface ComposerSlot {
  id: string;
  model: boolean;
  danger: boolean;
}

const NONE: ComposerFit = { hidden: new Set(), iconOnly: new Set(), wrap: false };

/**
 * Deterministic single-row toolbar fit algorithm (inspired by Verre / T3 Code):
 * 1. Non-model controls degrade to icon-only from right to left.
 * 2. Non-model, non-danger controls move into the overflow (`...`) menu from right to left.
 * 3. Model label truncates down to `modelMinWidth`, then icon-only as a last resort.
 * 4. Wraps only when even icon-only controls cannot fit in `available`.
 */
export function fitComposerSlots(slots: ComposerSlots): ComposerFit {
  const count = slots.widths.length;
  const hidden = new Set<number>();
  const iconOnly = new Set<number>();

  const width = (truncated: boolean) => {
    let total = 0;
    let shown = 0;
    slots.widths.forEach((natural, index) => {
      if (hidden.has(index)) return;
      shown += 1;
      if (iconOnly.has(index)) {
        total += slots.iconWidth;
      } else {
        total +=
          truncated && slots.isModel[index]
            ? Math.min(natural, slots.modelMinWidth)
            : natural;
      }
    });
    if (slots.hasExtra || hidden.size > 0) {
      total += slots.moreWidth;
      shown += 1;
    }
    return total + slots.gap * Math.max(0, shown - 1);
  };

  const fits = (truncated: boolean) => width(truncated) <= slots.available + 0.5;

  const steps: Array<() => void> = [];
  for (let index = count - 1; index >= 0; index -= 1) {
    if (!slots.isModel[index]) {
      steps.push(() => iconOnly.add(index));
    }
  }
  for (let index = count - 1; index >= 0; index -= 1) {
    if (!slots.isModel[index] && !slots.danger[index]) {
      steps.push(() => {
        hidden.add(index);
        iconOnly.delete(index);
      });
    }
  }

  for (const step of steps) {
    if (fits(false)) break;
    step();
  }

  for (let index = count - 1; index >= 0 && !fits(true); index -= 1) {
    if (slots.isModel[index]) {
      iconOnly.add(index);
    }
  }

  const wrap = !fits(true);
  return hidden.size === 0 && iconOnly.size === 0 && !wrap ? NONE : { hidden, iconOnly, wrap };
}

function sameFit(a: ComposerFit, b: ComposerFit): boolean {
  const sameSet = (x: ReadonlySet<number>, y: ReadonlySet<number>) =>
    x.size === y.size && [...x].every((v) => y.has(v));
  return a.wrap === b.wrap && sameSet(a.hidden, b.hidden) && sameSet(a.iconOnly, b.iconOnly);
}

/**
 * Measures natural control widths from a hidden probe row via `ResizeObserver`
 * and computes responsive icon-only / overflow degradation without layout thrash.
 */
export function useComposerFit(
  rowRef: RefObject<HTMLElement | null>,
  probeRef: RefObject<HTMLElement | null>,
  slots: ComposerSlot[],
  hasExtra: boolean,
): ComposerFit {
  const [fit, setFit] = useState<ComposerFit>(NONE);
  const signature = `${slots.map((s) => `${s.id}:${s.model}:${s.danger}`).join('|')}|${hasExtra}`;

  useLayoutEffect(() => {
    const row = rowRef.current;
    const probe = probeRef.current;
    if (!row || !probe) return undefined;

    const isModel = slots.map((s) => s.model);
    const danger = slots.map((s) => s.danger);
    const widthOf = (el: Element | null) => el?.getBoundingClientRect().width ?? 0;

    const measure = () => {
      const optionNodes = [...probe.querySelectorAll('[data-probe="option"]')];
      const modelEl = optionNodes.find((_, idx) => isModel[idx])?.firstElementChild;
      const next = fitComposerSlots({
        widths: optionNodes.map(widthOf),
        modelMinWidth: modelEl ? Number.parseFloat(getComputedStyle(modelEl).minWidth) || 84 : 84,
        iconWidth: widthOf(probe.querySelector('[data-probe="icon"]')) || 28,
        moreWidth: widthOf(probe.querySelector('[data-probe="more"]')) || 28,
        gap: Number.parseFloat(getComputedStyle(row).columnGap) || 4,
        available: row.clientWidth,
        isModel,
        danger,
        hasExtra,
      });
      setFit((current) => (sameFit(current, next) ? current : next));
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    for (const el of probe.querySelectorAll('[data-probe]')) {
      observer.observe(el);
    }
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowRef, probeRef, signature]);

  return fit;
}
