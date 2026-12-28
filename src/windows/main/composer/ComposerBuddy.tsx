import { memo, useEffect, useRef, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AssistantAvatar } from '../../../components/AssistantAvatar';
import { flightBounds, inFlight, returnFlight, type Offset } from './buddyFlight';
import './composerBuddy.css';

interface Grab {
  pointer: number;
  start: Offset;
  position: Offset;
  base: Offset;
  moved: boolean;
  bounds: ReturnType<typeof flightBounds>;
}

function limits(anchor: HTMLElement) {
  const screen = window.visualViewport;
  const left = screen?.offsetLeft ?? 0;
  const top = screen?.offsetTop ?? 0;
  const viewport = { left, top, right: left + (screen?.width ?? window.innerWidth),
    bottom: top + (screen?.height ?? window.innerHeight) };
  return flightBounds(anchor.getBoundingClientRect(),
    anchor.closest('.dcc-chat-body')?.getBoundingClientRect() ?? viewport, viewport);
}

function transform(point: Offset, tilt = 0) {
  return `translate3d(${point.x}px,${point.y}px,0) rotate(${tilt}deg)`;
}

export const ComposerBuddy = memo(function ComposerBuddy() {
  const { t } = useTranslation();
  const anchor = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const gesture = useRef<Grab | null>(null);
  const flight = useRef<Animation | null>(null);

  function reset() {
    const target = button.current;
    const grab = gesture.current;
    gesture.current = null;
    const animation = flight.current;
    flight.current = null;
    animation?.cancel();
    if (target) {
      if (grab && target.hasPointerCapture(grab.pointer)) target.releasePointerCapture(grab.pointer);
      target.style.removeProperty('transform');
      target.style.removeProperty('--return-time');
      delete target.dataset.flight;
    }
  }

  useEffect(() => {
    const home = anchor.current;
    if (!home) return;
    const controller = new AbortController();
    const signal = controller.signal;
    const stop = () => { if (gesture.current || flight.current) reset(); };
    const lane = home.closest('.dcc-chat-body');
    lane?.addEventListener('scroll', stop, { passive: true, signal });
    window.addEventListener('blur', stop, { signal });
    window.addEventListener('resize', stop, { signal });
    window.visualViewport?.addEventListener('resize', stop, { signal });
    window.visualViewport?.addEventListener('scroll', stop, { signal });
    document.addEventListener('visibilitychange', stop, { signal });
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    reduced?.addEventListener?.('change', stop, { signal });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(stop) : null;
    if (lane) observer?.observe(lane);
    if (home.parentElement) observer?.observe(home.parentElement);
    return () => {
      controller.abort();
      observer?.disconnect();
      reset();
    };
  }, []);

  function release(position: Offset) {
    const target = button.current;
    if (!anchor.current || !target || !target.animate ||
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      reset();
      return;
    }
    const bounds = limits(anchor.current);
    const plan = returnFlight(inFlight(position, bounds), bounds);
    reset();
    target.style.setProperty('--return-time', plan.duration + 'ms');
    target.dataset.flight = 'return';
    const animation = target.animate(plan.frames.map(({ x, y, tilt, offset }) => ({
      transform: transform({ x, y }, tilt), offset,
    })), { duration: plan.duration, easing: 'linear' });
    flight.current = animation;
    animation.onfinish = animation.oncancel = () => {
      if (flight.current === animation) reset();
    };
  }

  function grab(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || gesture.current || event.button !== 0 || !anchor.current) return;
    const target = event.currentTarget;
    const home = anchor.current.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    const bounds = limits(anchor.current);
    const base = inFlight({ x: rect.left - home.left, y: rect.top - home.top }, bounds);
    reset();
    target.setPointerCapture(event.pointerId);
    target.dataset.flight = 'held';
    target.style.transform = transform(base);
    gesture.current = { pointer: event.pointerId, start: { x: event.clientX, y: event.clientY },
      position: base, base, moved: false, bounds };
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const state = gesture.current;
    if (!state || state.pointer !== event.pointerId) return;
    const dx = event.clientX - state.start.x;
    const dy = event.clientY - state.start.y;
    if (!state.moved && Math.hypot(dx, dy) < 4) return;
    state.moved = true;
    state.position = inFlight({ x: state.base.x + dx, y: state.base.y + dy }, state.bounds);
    event.currentTarget.style.transform = transform(state.position);
  }

  function drop(event: PointerEvent<HTMLButtonElement>) {
    const state = gesture.current;
    if (!state || state.pointer !== event.pointerId) return;
    move(event);
    release(state.position);
  }

  const label = t('composerPanel.dragBuddy');
  return <span className="dcc-buddy-landing" ref={anchor}>
    <button type="button" ref={button} className="dcc-buddy-handle" aria-label={label} title={label}
      data-testid="composer-buddy" onPointerDown={grab} onPointerMove={move} onPointerUp={drop}
      onLostPointerCapture={event => { if (event.pointerId === gesture.current?.pointer) reset(); }}
      onPointerCancel={event => { if (event.pointerId === gesture.current?.pointer) reset(); }}
      onKeyDown={event => {
        if (event.key === 'Escape' && (flight.current || gesture.current)) {
          event.preventDefault();
          event.stopPropagation();
          reset();
        }
      }}
      onClick={event => {
        event.stopPropagation();
        if (event.detail === 0 && !flight.current && !gesture.current) release({ x: 0, y: 0 });
      }}>
      <svg aria-hidden="true" focusable="false" viewBox="0 0 64 44" className="dcc-buddy-canopy">
        <g fill="none" stroke="var(--dcc-illustration-copper)" strokeWidth="1.35" strokeLinecap="round">
          <path d="M3 21 21 42 18 20 M61 21 43 42 46 20" />
          <path d="M18 20 43 42 M46 20 21 42" opacity=".62" />
        </g>
        <path d="M2 22C4 10 16 2 32 2s28 8 30 20Q54 18 46 22Q32 17 18 22Q10 18 2 22Z"
          fill="var(--dcc-illustration-vermilion)" />
        <path d="M11 20Q15 6 31 2Q21 8 18 22ZM53 20Q49 6 33 2Q43 8 46 22Z"
          fill="var(--dcc-illustration-silk)" />
        <path d="M25 20Q25 9 32 2Q39 9 39 20Q32 18 25 20Z" fill="var(--dcc-illustration-gold)" />
      </svg>
      <AssistantAvatar size={36} skin="fold" state="idle" history className="dcc-buddy-sailor" />
    </button>
  </span>;
});
