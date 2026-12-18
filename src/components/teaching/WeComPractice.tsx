import { useEffect, useRef, useState, type MouseEvent } from 'react';
import {
  ArrowLeft, ArrowRight, Bot, Check, ChevronRight, CircleAlert, CircleCheck,
  LayoutGrid, LoaderCircle, LockKeyhole, MessagesSquare, Monitor, Pause, ShieldCheck, SlidersHorizontal,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Dispatch, Snapshot } from '../../vendor/guidekit/runtime.js';
import { GuideHeading, primary, secondary } from './GuideHeading';
import { createPracticeSession } from './practiceSession';

type Session = Awaited<ReturnType<typeof createPracticeSession>>;
type Action = NonNullable<Parameters<Dispatch>[0]>['action'];
interface Screen {
  session: Session;
  snapshot: Snapshot;
  pending?: Action;
  warning?: 'actionError' | 'ackSeparately';
  feedback?: 'restarted' | 'retryReady' | 'restored';
}

function usePractice() {
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState(false);
  const [screen, setScreen] = useState<Screen | null>(null);
  const active = useRef<Screen | null>(null);

  function show(next: Screen | null) {
    active.current = next;
    setScreen(next);
  }

  useEffect(() => {
    let disposed = false;
    let session: Session | undefined;
    async function start() {
      session = await createPracticeSession();
      if (disposed) {
        session.close();
        return;
      }
      const snapshot = await session.dispatch();
      if (!disposed) show({ session, snapshot });
    }
    void start().catch(() => {
      session?.close();
      if (!disposed) setError(true);
    });
    return () => {
      disposed = true;
      active.current = null;
      session?.close();
    };
  }, [attempt]);

  async function send(action: Action, failOnce = false, repeated = false) {
    // The ref changes before React commits, fencing duplicate clicks and old handlers.
    if (!screen || active.current !== screen) return;
    if (screen.pending && (action !== 'cancel' || screen.pending !== 'use' || screen.snapshot.step.kind !== 'verify')) return;
    // A new button may receive click detail 2 at the previous button's position.
    // Require a deliberate acknowledgement only at the private boundary.
    if (repeated && action === 'ack') {
      show({ ...screen, warning: 'ackSeparately' });
      return;
    }
    const { session } = screen;
    const pending = { session, snapshot: screen.snapshot, pending: action };
    show(pending);
    const current = () => active.current === pending;
    try {
      // Verification consumes its starting binding before waiting for the receipt.
      const { binding } = screen.pending ? await session.dispatch() : screen.snapshot;
      if (!current()) return;
      if (failOnce) session.failOnce();
      const snapshot = await session.dispatch({ binding, action }, current);
      if (!current()) return;
      const unchanged = snapshot.status === screen.snapshot.status &&
        snapshot.binding.seq === binding.seq && snapshot.binding.step_id === binding.step_id;
      show({
        session, snapshot,
        warning: unchanged ? 'actionError' : undefined,
        feedback: action === 'replay' ? 'restarted' : action === 'retry' ? 'retryReady'
          : action === 'resume' ? 'restored' : undefined,
      });
    } catch {
      if (!current()) return;
      // Reconcile a rejected or expired intent without replaying its side effects.
      const snapshot = await session.dispatch().catch(() => null);
      if (!current()) return;
      if (!snapshot) {
        show(null);
        setError(true);
      } else {
        show({ session, snapshot, warning: snapshot.status === 'expired' ? undefined : 'actionError' });
      }
    }
  }

  function reload() {
    setError(false);
    setAttempt((value) => value + 1);
  }

  return { screen, send, error, reload };
}

const features = [
  { id: 'workspace', icon: LayoutGrid },
  { id: 'assistant', icon: Bot },
  { id: 'configured', icon: SlidersHorizontal },
] as const;

function Workbench({ screen, onSelect }: {
  screen: Screen;
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: 'desktopGuide.practice' });
  const { step, facts, binding } = screen.snapshot;
  return (
    <ul className="min-w-0 divide-y divide-[var(--dcc-divider)]" aria-label={t('workbench')}>
      {features.map(({ id, icon: Icon }) => {
        if (id === step.id) {
          return (
            <li key={id} className="p-2">
              <button key={binding.seq} type="button" aria-current="step" disabled={!!screen.pending}
                onClick={onSelect} className={primary + ' w-full !min-h-11 !justify-start !gap-2'}>
                <Icon size={18} aria-hidden="true" />
                {t('actions.' + id)}
                <ChevronRight size={16} aria-hidden="true" className="ml-auto" />
              </button>
            </li>
          );
        }
        if (!facts.includes(id)) return null;
        return (
          <li key={id} data-selected={id} className="flex min-w-0 items-center gap-2 px-4 py-2">
            <Icon size={16} aria-hidden="true" className="shrink-0 text-[var(--dcc-link)]" />
            <span className="min-w-0 flex-1 truncate">{t('steps.' + id)}</span>
            <Check size={15} aria-hidden="true" className="shrink-0 text-[var(--dcc-connected)]" />
            <span className="shrink-0 text-xs text-[var(--dcc-secondary)]">
              {t(id === 'configured' ? 'ready' : 'selected')}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function mainAction({ status, step }: Snapshot): [Action, string] | null {
  switch (status) {
    case 'active': return step.kind === 'private' ? ['ack', 'ack'] : ['use', 'actions.' + step.id];
    case 'waiting': return ['enter', 'enter'];
    case 'returning': return ['enter', 'back'];
    case 'failed':
    case 'expired': return ['retry', 'retry'];
    case 'paused': return ['resume', 'resume'];
    case 'cancelled':
    case 'completed': return ['replay', 'replay'];
    case 'verifying': return null;
  }
}

export default function WeComPractice({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation(undefined, { keyPrefix: 'desktopGuide.practice' });
  const { screen, error, send, reload } = usePractice();
  const heading = (
    <>
      <GuideHeading label={t('badge')} title={t('title')} />
      <p className="flex items-center gap-2 text-[13px] font-medium leading-5 text-[var(--dcc-text)]">
        <ShieldCheck size={16} className="shrink-0 text-[var(--dcc-link)]" aria-hidden="true" />
        {t('notice')}
      </p>
    </>
  );

  if (!screen) {
    return (
      <div className="flex min-w-0 flex-col gap-3">
        {heading}
        <p role={error ? 'alert' : 'status'} className="text-sm leading-6 text-[var(--dcc-secondary)]">
          {t(error ? 'loadError' : 'loading')}
        </p>
        <footer className="flex flex-wrap justify-end gap-1">
          <button type="button" className={secondary} onClick={onClose}>{t('close')}</button>
          {error && <button type="button" className={primary} onClick={reload}>{t('reload')}</button>}
        </footer>
      </div>
    );
  }

  const { snapshot, pending, warning, feedback } = screen;
  const { binding, status, total, step } = snapshot;
  const done = status === 'completed';
  const terminal = done || status === 'cancelled';
  const manual = status === 'active' && step.kind === 'private';
  const verify = status === 'active' && step.kind === 'verify';
  const checking = (verify && pending === 'use') || status === 'verifying';
  const failed = status === 'failed' || status === 'expired';
  const action = mainAction(snapshot);
  const progress = t('progress', { current: Math.min(binding.checkpoint + 1, total), total });
  const phase = checking ? 'verifying' : status === 'active' ? step.id : status;
  const instruction = checking ? 'verifying' : pending ? 'working'
    : status === 'active' ? 'lesson.' + step.id : status;
  const inWorkbench = binding.surface === 'workbench';
  const showWorkbench = inWorkbench && status === 'active' && !manual;
  const actionInWorkbench = showWorkbench && step.kind === 'fact';
  const Direction = step.kind === 'return' || step.kind === 'verify' ? ArrowLeft : ArrowRight;
  const Icon = manual ? LockKeyhole : checking || pending ? LoaderCircle : failed ? CircleAlert
    : terminal || status === 'paused' ? (done ? CircleCheck : Pause)
    : inWorkbench ? MessagesSquare : Monitor;

  function handle(action: Action, failOnce = false) {
    return (event: MouseEvent<HTMLButtonElement>) => {
      void send(action, failOnce, event?.detail > 1);
    };
  }

  return (
    <section className="flex min-w-0 flex-col gap-3 text-sm text-[var(--dcc-text)]"
      aria-label={t('entry')} data-practice-state={status}>
      {heading}
      <div className="flex min-w-0 items-center gap-3 text-xs text-[var(--dcc-secondary)]">
        <span className="shrink-0 whitespace-nowrap tabular-nums">{progress}</span>
        <progress className="h-1.5 min-w-0 flex-1 accent-[var(--dcc-link)]" aria-label={progress}
          max={total} value={done ? total : binding.checkpoint} />
      </div>
      <div className="overflow-hidden rounded-xl border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)]">
        <div className="flex min-w-0 items-center justify-evenly gap-2 border-b border-[var(--dcc-divider)] px-3 py-2 text-xs text-[var(--dcc-secondary)]">
          <span aria-current={!inWorkbench ? 'location' : undefined}
            className="min-w-0 truncate aria-[current=location]:font-semibold aria-[current=location]:text-[var(--dcc-link)]">
            {t('client')}
          </span>
          <Direction size={15} aria-hidden="true" className="shrink-0" />
          <span aria-current={inWorkbench ? 'location' : undefined}
            className="min-w-0 truncate aria-[current=location]:font-semibold aria-[current=location]:text-[var(--dcc-link)]">
            {t('workbench')}
          </span>
        </div>
        <div role={failed ? 'alert' : 'status'} aria-atomic="true" className="flex min-w-0 items-start gap-3 p-3">
          <Icon size={22} aria-hidden="true" className={'mt-0.5 shrink-0 ' + (
            done ? 'text-[var(--dcc-connected)]' : failed ? 'text-[var(--dcc-failed)]'
              : manual ? 'text-[var(--dcc-warning)]' : 'text-[var(--dcc-link)]'
          )} />
          <div className="min-w-0 space-y-1 break-words">
            {feedback && !pending && !warning && <p className="text-xs text-[var(--dcc-secondary)]">{t(feedback)}</p>}
            <h3 className="text-base font-semibold leading-6">{t('result.' + phase)}</h3>
            <p className="leading-6 text-[var(--dcc-secondary)]">{t(instruction)}</p>
          </div>
        </div>
        {showWorkbench && <Workbench screen={screen} onSelect={handle('use')} />}
      </div>
      {warning && <p role="alert" className="border-l-2 border-[var(--dcc-warning)] pl-3">{t(warning)}</p>}
      {verify && (
        <button type="button" className={secondary + ' self-start text-xs'} disabled={!!pending}
          onClick={handle('use', true)}>
          {t('simulateFailure')}
        </button>
      )}
      <footer className="flex flex-wrap items-center justify-end gap-1">
        {terminal ? (
          <button type="button" className={secondary} onClick={onClose}>{t('close')}</button>
        ) : (
          <button type="button" className={secondary + ' mr-auto'} disabled={!!pending && !checking}
            onClick={handle('cancel')}>{t('cancel')}</button>
        )}
        {status === 'paused' && (
          <button type="button" className={secondary} onClick={onClose}>{t('close')}</button>
        )}
        {!manual && !terminal && status !== 'paused' && !failed && (
          <button type="button" className={secondary} disabled={!!pending}
            onClick={handle('pause')}>{t('pause')}</button>
        )}
        {action && !actionInWorkbench && (
          <button key={binding.seq} type="button" className={primary + ' !min-h-10'} disabled={!!pending}
            onClick={handle(action[0])}>
            {t(action[1])}
          </button>
        )}
      </footer>
    </section>
  );
}
