import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { ArrowRightLeft, CircleAlert, CircleCheck, LockKeyhole } from 'lucide-react';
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
  warning?: boolean;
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

  async function send(action: Action, failOnce = false) {
    // The ref changes before React commits, fencing duplicate clicks and old handlers.
    if (!screen || active.current !== screen) return;
    if (screen.pending && (action !== 'cancel' || screen.pending !== 'use' || screen.snapshot.step.kind !== 'verify')) return;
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
      if (current()) show({ session, snapshot });
    } catch {
      if (!current()) return;
      // Reconcile a rejected or expired intent without replaying its side effects.
      const snapshot = await session.dispatch().catch(() => null);
      if (!current()) return;
      if (!snapshot) {
        show(null);
        setError(true);
      } else {
        show({ session, snapshot, warning: snapshot.status !== 'expired' });
      }
    }
  }

  function reload() {
    setError(false);
    setAttempt((value) => value + 1);
  }

  return { screen, send, error, reload };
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
  const heading = <GuideHeading label={t('badge')} title={t('title')} />;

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

  const { snapshot, pending, warning } = screen;
  const { binding, status, total, step } = snapshot;
  const done = status === 'completed';
  const terminal = done || status === 'cancelled';
  const manual = status === 'active' && step.kind === 'private';
  const verify = status === 'active' && step.kind === 'verify';
  const checking = verify && pending === 'use';
  const failed = status === 'failed' || status === 'expired';
  const action = mainAction(snapshot);
  const progress = t('progress', { current: Math.min(binding.checkpoint + 1, total), total });
  const instruction = checking ? 'verifying' : status === 'active' ? 'lesson.' + step.id : status;
  const Icon = manual ? LockKeyhole : done ? CircleCheck : failed ? CircleAlert : ArrowRightLeft;

  function handle(action: Action, failOnce = false) {
    return (event: MouseEvent<HTMLButtonElement>) => {
      if (event?.detail > 1) return;
      void send(action, failOnce);
    };
  }

  return (
    <section className="flex min-w-0 flex-col gap-3 text-sm text-[var(--dcc-text)]"
      aria-label={t('entry')} data-practice-state={status}>
      {heading}
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 items-center gap-2 text-xs text-[var(--dcc-secondary)]">
          <Icon aria-hidden="true" size={15} className={done ? 'shrink-0 text-[var(--dcc-connected)]' : 'shrink-0'} />
          <span className="min-w-0 flex-1 truncate">{t(binding.surface === 'workbench' ? 'workbench' : 'client')}</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">{progress}</span>
        </div>
        <progress className="h-1 w-full accent-[var(--dcc-text)]" aria-label={progress}
          max={total} value={done ? total : binding.checkpoint} />
      </div>
      <p role={failed ? 'alert' : 'status'} className="break-words leading-6 text-[var(--dcc-secondary)]">
        {t(instruction)}
      </p>
      {warning && <p role="alert" className="border-l-2 border-[var(--dcc-warning)] pl-3">{t('actionError')}</p>}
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
        {action && (
          <button type="button" className={primary} disabled={!!pending}
            onClick={handle(action[0])}>
            {t(action[1])}
          </button>
        )}
      </footer>
    </section>
  );
}
