import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';

/** Agent UI owns the open state. Mirror its trigger for native airspace and dismissal. */
export function HeaderPopoverBoundary({ children }: { children: ReactNode }) {
  const container = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useOverlayOcclusion(open);

  // The shared panel aligns to the trigger's trailing edge. A wide preview
  // may move that trigger closer to the window edge than the panel's width.
  useLayoutEffect(() => {
    if (!open) return;
    const host = container.current;
    const panel = host?.querySelector<HTMLElement>('[role="dialog"]');
    if (!host || !panel) return;
    const trigger = host.querySelector<HTMLElement>('button[aria-expanded="true"]');
    let shift = 0;
    let frame: number | undefined;
    const fit = () => {
      const { left, width } = panel.getBoundingClientRect();
      if (!width || !Number.isFinite(left)) {
        shift = 0;
        panel.style.translate = '';
        return;
      }
      const origin = left - shift;
      const limit = Math.max(12, window.innerWidth - width - 12);
      shift = Math.max(12, Math.min(origin, limit)) - origin;
      panel.style.translate = shift ? `${shift}px 0` : '';
    };
    // Docking can move an unchanged trigger a frame after window.resize.
    // Recheck once the responsive toolbar has committed its new layout.
    const reflow = () => {
      fit();
      if (frame !== undefined || !window.requestAnimationFrame) return;
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        fit();
      });
    };
    panel.style.maxWidth = 'calc(100vw - 24px)';
    reflow();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(reflow) : null;
    observer?.observe(panel);
    if (trigger) observer?.observe(trigger);
    const header = panel.closest('header');
    if (header) observer?.observe(header);
    const layout = panel.closest('[data-chat-layout]');
    layout?.addEventListener?.('transitionend', reflow);
    window.addEventListener('resize', reflow);
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      layout?.removeEventListener?.('transitionend', reflow);
      window.removeEventListener('resize', reflow);
      panel.style.translate = '';
    };
  }, [open]);

  useEffect(() => {
    const host = container.current;
    if (!host) return;
    const sync = () => setOpen(!!host.querySelector('button[aria-expanded="true"]'));
    const observer = new MutationObserver(sync);
    observer.observe(host, { attributes: true, attributeFilter: ['aria-expanded'], subtree: true });
    sync();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const host = container.current;
    if (!host || !open) return;
    const dismiss = (restoreFocus: boolean) => {
      const button = host.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
      if (!button) return;
      button.click();
      if (restoreFocus) button.focus({ preventScroll: true });
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      dismiss(true);
    };
    const outside = (event: PointerEvent) => {
      if (!event.composedPath().includes(host)) dismiss(false);
    };
    document.addEventListener('keydown', keyboard);
    document.addEventListener('pointerdown', outside, true);
    return () => {
      document.removeEventListener('keydown', keyboard);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [open]);

  // Display contents keeps the flex layout, but direct-child selectors still
  // need the toolbar scope on this parent of the shared control.
  return <div ref={container} className="dcc-chat-header-tools contents">{children}</div>;
}
