import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { LocateFixed, LoaderCircle, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Persona, type PersonaProps } from '../../vendor/conversation/Persona';
import type { Snapshot } from '../../vendor/guidekit/runtime.js';
import { primary, secondary } from './GuideHeading';
import strings from './guideCoachLocales.json';

type Mode = 'anchor' | 'window' | 'navigating' | 'manual' | 'dispatched' | 'uncertain';
type Hint = { state: Snapshot; side: 'window' | 'left' | 'right'; mode?: Mode; offset?: number | null };
type Reply = Hint | { closed: true };
type Action = 'initial' | 'refresh' | 'confirm' | 'exit';
type Screen = {
  hint?: Hint;
  pending?: Action;
  error?: 'retry' | 'stop';
  closed?: boolean;
};

const updates = 'guide-coach-state';
const controlSize = ' !min-h-[32px] [@media(pointer:coarse)]:!min-h-[44px]';
const portrait: PersonaProps['portrait'] = (pose) =>
  pose === 'idle' ? '/branding/portraits/chick.webp' : '/branding/portraits/chick-' + pose + '.webp';
const motion: PersonaProps['motion'] = (pose) => '/branding/portraits/motion/chick/' + pose + '.webp';

function isHint(value: Reply): value is Hint {
  if (!value || typeof value !== 'object' || !('state' in value)) return false;
  const { binding, step, status } = value.state ?? {};
  return status === 'active' && step?.kind === 'fact' && (step?.id === 'workspace' || step?.id === 'bot')
    && binding?.surface === 'workbench' && binding.step_id === step.id
    && !!binding.session_id && Number.isSafeInteger(binding.seq);
}

function sealed(hint?: Hint) {
  return (hint?.mode === 'dispatched' || hint?.mode === 'uncertain') && hint.state.step.id === 'bot';
}

function useGuideCoach() {
  const [screen, setScreen] = useState<Screen>({ pending: 'initial' });
  const current = useRef(screen);
  const revision = useRef(0);
  const queued = useRef<Hint | null>(null);

  function show(next: Screen) {
    current.current = next;
    setScreen(next);
  }

  function receive(reply: Reply, pushed = false) {
    const previous = current.current;
    if (previous.closed || previous.pending === 'exit') return;
    if (reply && typeof reply === 'object' && 'closed' in reply && reply.closed) {
      revision.current++;
      show({ closed: true });
      return;
    }
    if (reply && typeof reply === 'object' && 'state' in reply && reply.state?.step?.kind === 'private' &&
        reply.state.binding?.session_id === previous.hint?.state.binding.session_id) {
      revision.current++;
      show({ closed: true });
      return;
    }
    if (!isHint(reply)) {
      if (!pushed) show({ error: 'stop' });
      return;
    }
    const before = previous.hint?.state.binding;
    const next = reply.state.binding;
    if (before && (before.session_id !== next.session_id || before.guide_id !== next.guide_id ||
        next.seq < before.seq || (next.seq === before.seq && next.step_id !== before.step_id))) {
      if (!pushed) show({ error: 'stop' });
      return;
    }
    if (pushed) {
      if (previous.error === 'stop' || sealed(previous.hint)) return;
      if (previous.pending) {
        // The host can finish navigation before the first IPC reply resolves.
        const last = queued.current;
        if (!last || (!sealed(last) && last.state.binding.seq <= next.seq)) queued.current = reply;
        return;
      }
      if (!before || (previous.hint?.mode === 'dispatched' && reply.mode === 'navigating' && next.seq === before.seq)) return;
      revision.current++;
    }
    const update = queued.current;
    queued.current = null;
    show({ hint: reply });
    if (update && update.state.binding.seq >= next.seq) {
      receive(update, true);
    }
  }

  async function send(action: Action) {
    const prior = current.current;
    if (prior.closed || prior.pending === 'exit') return;
    if (action !== 'exit' && action !== 'initial') {
      if (prior !== screen || prior.pending || prior.hint?.mode === 'navigating' || prior.error === 'stop') return;
      if (action === 'refresh' && sealed(prior.hint)) return;
      if (action === 'confirm' && (!prior.hint || prior.error)) return;
    }
    const ticket = ++revision.current;
    show({ hint: prior.hint, pending: action });
    try {
      const result = await invoke<Reply>('guide_coach_done', {
        binding: action === 'confirm' ? prior.hint!.state.binding : null,
        refresh: action === 'refresh' || action === 'confirm',
        ...(action === 'exit' ? { exit: true } : {}),
      });
      if (revision.current !== ticket) return;
      if (action === 'exit') {
        show(result && 'closed' in result && result.closed ? { closed: true } : { error: 'stop' });
      } else {
        receive(result);
      }
    } catch (error) {
      if (revision.current !== ticket) return;
      const stop = action === 'exit' || sealed(prior.hint) || ['changed', 'cleanup', 'expired', 'wrong_window'].includes(String(error));
      queued.current = null;
      show({ hint: prior.hint, error: stop ? 'stop' : 'retry' });
    }
  }

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const detach = () => { if (unlisten) void Promise.resolve(unlisten()).catch(() => {}); };
    async function connect() {
      if (disposed) return;
      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
        try {
          // Register before boot. Navigation can finish faster than the first command reply.
          unlisten = await listen<Reply>(updates, ({ payload }) => {
            if (!disposed) receive(payload, true);
          }, { target: 'guide-coach' });
        } catch {
          if (!disposed) show({ error: 'stop' });
          return;
        }
        if (disposed) { detach(); return; }
      }
      await send('initial');
    }
    queueMicrotask(() => { void connect(); });
    return () => {
      disposed = true;
      revision.current++;
      queued.current = null;
      detach();
    };
  }, []);

  return { screen, send };
}

// The native placement already converts the target centre to logical client pixels.
// Keep the tail outside the scrollable content and never infer a direction from a step.
function pointer(hint?: Hint) {
  if (!hint || (hint.mode !== 'anchor' && hint.mode !== 'navigating')) return null;
  const { side, offset } = hint;
  const height = typeof window === 'undefined' ? undefined : window.innerHeight;
  if ((side !== 'left' && side !== 'right') || !Number.isFinite(offset) ||
      offset == null || offset < 14 || (height != null && offset > height - 14)) return null;
  return { side, offset };
}

function usePointer(hint?: Hint) {
  const [stale, setStale] = useState<Hint>();
  const tip = pointer(hint);
  const active = !!tip && stale !== hint;
  useLayoutEffect(() => {
    if (!active) return;
    const clear = () => setStale(hint);
    if (typeof window !== 'undefined' && window.document?.hidden) {
      clear();
      return;
    }
    const timer = setTimeout(clear, 2400);
    if (typeof window !== 'undefined') {
      window.addEventListener('blur', clear);
      window.addEventListener('resize', clear);
      window.document?.addEventListener('visibilitychange', clear);
    }
    return () => {
      clearTimeout(timer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('blur', clear);
        window.removeEventListener('resize', clear);
        window.document?.removeEventListener('visibilitychange', clear);
      }
    };
  }, [active, hint]);
  return { tip: active ? tip : null, expired: !!tip && !active };
}

export function GuideCoach({ language }: { language: string }) {
  const { t } = useTranslation();
  const live = (key: string) => t('desktopGuide.live.' + key, { lng: language });
  const copy = strings[language as keyof typeof strings] ?? strings['en-US'];
  const { screen, send } = useGuideCoach();
  const { hint, pending, error } = screen;
  const [slow, setSlow] = useState(false);
  const navigating = hint?.mode === 'navigating';
  const busy = !!pending || (!error && navigating);
  const bot = hint?.state.step.id === 'bot';
  const dispatched = hint?.mode === 'dispatched' || hint?.mode === 'uncertain';
  const { tip, expired } = usePointer(error || pending ? undefined : hint);

  useLayoutEffect(() => {
    if (typeof document === 'undefined' || !document.body || document.body.classList.contains('tray-body')) return;
    document.body.classList.add('tray-body');
    return () => document.body.classList.remove('tray-body');
  }, []);

  useEffect(() => {
    setSlow(false);
    if (!busy) return;
    const timer = setTimeout(() => setSlow(true), 12000);
    return () => clearTimeout(timer);
  }, [busy]);

  if (screen.closed) return null;
  const progress = copy.step.replace('{{current}}', bot ? '2' : '1');
  const title = bot ? copy.bot : copy.workspace;
  const pose = error ? 'failed' : busy ? 'searching' : dispatched ? 'waiting' : 'speaking';
  const missing = !busy && !error && !tip && !expired && !dispatched && hint?.mode !== 'manual';
  const instruction = error ? copy[error]
    : pending === 'exit' ? copy.closing
    : busy ? slow ? copy.wait : navigating ? copy.navigating : copy.preparing
    : hint?.mode === 'uncertain' ? copy.uncertain
    : dispatched ? copy.dispatched
    : tip ? copy[tip.side]
    : expired ? copy.stale
    : missing ? copy.missing : copy.manual;
  const canLocate = !busy && !error && !sealed(hint);
  const canContinue = !busy && error !== 'stop';

  return (
    <main lang={language} data-guide-coach={hint?.mode ?? 'window'} aria-label={copy.name}
      className="relative h-screen w-full text-[var(--dcc-text)]"
      style={{ paddingLeft: tip?.side === 'left' ? 12 : 0, paddingRight: tip?.side === 'right' ? 12 : 0 }}>
      {tip && (
        <svg aria-hidden="true" data-guide-arrow={tip.side} width="13" height="22" viewBox="0 0 13 22"
          className="pointer-events-none absolute z-10 -translate-y-1/2 fill-current text-[var(--dcc-link)]"
          style={{ top: tip.offset, [tip.side]: 0 }}>
          <path d={tip.side === 'left' ? 'M13 0L0 11L13 22Z' : 'M0 0L13 11L0 22Z'} />
        </svg>
      )}
      <section className={'flex h-full min-w-0 flex-col gap-1 overflow-y-auto rounded-xl border bg-[var(--dcc-popover)] px-3 py-2 ' +
        '[@media(pointer:coarse)]:gap-0 [@media(pointer:coarse)]:py-1 [@media(min-height:200px)]:gap-3 ' +
        (tip ? 'border-[var(--dcc-link)]' : 'border-[var(--dcc-border-strong)]')}>
        <header className="mt-auto flex min-w-0 shrink-0 items-center gap-2">
          <Persona portrait={portrait} motion={motion} workPet="/branding/voxy/chick/work.svg"
            className="[@media(min-height:200px)]:!size-16" state={pose} size={48} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[12px] leading-[16px]">
              <strong className="text-[var(--dcc-link)]">{copy.name}</strong>
              <span className="tabular-nums text-[var(--dcc-secondary)]" aria-label={progress}>
                {bot ? '2 / 2' : '1 / 2'}
              </span>
            </div>
            <h1 className="mt-0.5 break-words text-[18px] font-semibold leading-[24px]" aria-label={live(bot ? 'bot' : 'workspace')}>
              {title}
            </h1>
          </div>
          <button type="button" aria-label={copy.exit} title={copy.exit} disabled={pending === 'exit'}
            className={secondary + controlSize + ' size-[32px] !p-0 [@media(pointer:coarse)]:size-[44px]'} onClick={() => void send('exit')}>
            <X size={18} aria-hidden />
          </button>
        </header>
        <p role={error ? 'alert' : 'status'} aria-atomic="true" aria-label={missing ? live('noMatch') : undefined}
          className="flex min-w-0 shrink-0 items-center gap-2 break-words text-[14px] leading-[20px] text-[var(--dcc-secondary)] last:mb-auto">
          <span className="sr-only">{progress} · {title} </span>
          {busy && <LoaderCircle size={14} className="shrink-0 motion-safe:animate-spin" aria-hidden />}
          {instruction}
        </p>
        {canContinue && (
          <footer className="mb-auto flex shrink-0 flex-wrap items-center justify-end gap-1">
            {canLocate && (
              <button type="button" className={secondary + controlSize + ' !px-2'} onClick={() => void send('refresh')}>
                <LocateFixed size={14} aria-hidden className="hidden min-[320px]:block" />
                {live('locate')}
              </button>
            )}
            <button type="button" className={primary + controlSize + ' !px-2'}
              onClick={e => { if (!(e?.detail > 1)) void send(error ? 'refresh' : 'confirm'); }}>
              {live(error ? 'locate' : bot ? 'hide' : 'next')}
            </button>
          </footer>
        )}
      </section>
    </main>
  );
}

export default GuideCoach;
