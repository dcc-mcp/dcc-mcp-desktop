import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { CircleCheck, ExternalLink, Radio, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Snapshot } from '../../vendor/guidekit/runtime.js';
import { GuideHeading, primary, secondary } from './GuideHeading';

type Session = {
  direct?: boolean;
  target: { runtime: string; pid: number; hwnd: number; guide_target: boolean; navigation?: boolean; navigation_hints?: boolean; navigation_bot?: boolean; workbench_auto?: boolean } | null;
  state: Snapshot;
  error?: string;
};
type Channel = { id: string; bot_name: string; connected: boolean };

const title = 'desktopGuide.live';
const problem = (reason: unknown) => typeof reason === 'string' && /^[a-zA-Z_]+$/.test(reason) ? reason : 'cua';

export default function LiveConnection({ onClose, onSettings, verifyOnly = false }: {
  verifyOnly?: boolean;
  onClose: () => void;
  onSettings?: () => void;
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: title });
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState('');
  const [channels, setChannels] = useState<Channel[]>();
  const [selected, setSelected] = useState('');
  const [resumeBot, setResumeBot] = useState(false);
  const [botHandoff, setBotHandoff] = useState(false);
  const chosen = channels?.find(item => item.id === selected);
  const [busy, setBusy] = useState('loading');
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!['switching', 'launching', 'loading'].includes(busy)) return;
    const timer = setTimeout(() => setSlow(true), 4500);
    return () => clearTimeout(timer);
  }, [busy]);
  const current = useRef(0);
  const held = useRef('');
  const terminal = useRef('');
  const pending = useRef(false);
  const binding = session?.state.binding;
  const done = session?.state.status === 'completed';
  const verifying = session?.state.step.kind === 'verify' && !done;
  const away = binding?.surface === 'workbench';
  const release = async () => {
    const id = held.current;
    held.current = '';
    if (id) await invoke('live_guide', { command: { op: 'close', session_id: id } }).catch(() => {});
  };
  async function run(op: 'prepare' | 'launch' | 'open' | 'return' | 'verify' | 'existing' | 'list', automatic = false) {
    if (pending.current || (op === 'verify' && (!chosen?.connected || !verifying))) return;
    pending.current = true;
    const token = ++current.current;
    setError('');
    setBusy(({ prepare: 'loading', existing: 'loading', list: 'reading', launch: 'launching', open: 'switching', return: 'returning', verify: 'checking' })[op]);
    try {
      if (op === 'list') {
        setSelected('');
        setChannels(undefined);
        const list = await invoke<Channel[]>('read_bound_channels');
        if (token === current.current) setChannels(list);
        return;
      }
      const starting = op === 'prepare' || op === 'launch' || op === 'existing';
      if (starting) {
        if (op !== 'prepare') setResumeBot(false);
        setBotHandoff(false);
        setSelected('');
        setChannels(undefined);
        terminal.current = '';
        await release();
        setSession(undefined);
      }
      if (token !== current.current) return;
      let result = op === 'verify'
        ? await invoke<Session>('verify_live_channel', { binding, installationId: selected })
        : await invoke<Session>('live_guide', { command: starting ? { op }
          : op === 'open' ? { op, binding, locale: i18n.language, ...(resumeBot ? { from_workbench: true } : {}), ...(automatic ? { automatic } : {}) } : { op, binding } });
      if (token !== current.current) {
        if (starting) void invoke('live_guide', { command: { op: 'close', session_id: result.state.binding.session_id } }).catch(() => {});
        return;
      }
      held.current = result.state.binding.session_id;
      setSession(result);
      if (op === 'prepare' && result.direct === true && result.target && result.state.binding.step_id === 'open') {
        setBusy('switching');
        result = await invoke<Session>('live_guide', { command: {
          op: 'open', binding: result.state.binding, locale: i18n.language, automatic: result.target.navigation === true,
        } });
        if (token !== current.current) return;
        setSession(result);
      }
      setError(terminal.current || result.error || '');
    } catch (cause) {
      if (token === current.current) setError(problem(cause));
    } finally {
      if (token === current.current) {
        pending.current = false;
        setBusy('');

      }
    }
  }
  useEffect(() => {
    let mounted = true;
    let unsubscribe: (() => void) | undefined;
    const start = async () => {
      if (!mounted) return;
      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window && (window.__TAURI_INTERNALS__ as { transformCallback?: unknown })?.transformCallback) {
        try {
          const off = await listen<{ session_id: string; code: string }>('guide-surface-status', ({ payload }) => {
            if (!mounted || !held.current || held.current !== payload.session_id) return;
            if (payload.code === 'handoffReady') {
              if (!terminal.current) setBotHandoff(true);
              return;
            }
            terminal.current = problem(payload.code);
            setError(terminal.current);
          });
          if (!mounted) { off(); return; }
          unsubscribe = off;
        } catch {
          if (mounted) { setError('transport'); setBusy(''); }
          return;
        }
      }
      if (mounted) void run(verifyOnly ? 'existing' : 'prepare');
    };
    queueMicrotask(() => { void start(); });
    return () => {
      mounted = false;
      unsubscribe?.();
      current.current++;
      void release();
    };
  }, []);

  const preparing = ['loading', 'launching', 'switching'].includes(busy);
  const retry = !!error && (!verifying || error === 'changed') && error !== 'incomplete';
  const action = error === 'notRunning' ? 'launch' : retry ? 'prepare' : away ? 'return' : 'open';
  const allowAuto = resumeBot
    ? session?.target?.navigation_bot === true && session.target.workbench_auto === true
    : session?.target?.navigation === true;
  const waitingForBot = resumeBot && away && !botHandoff;
  const phase = done ? 'success' : verifying ? 'verification' : away ? 'private' : 'start';
  const description = waitingForBot ? 'waitForBot'
    : resumeBot && away ? 'botHandoff'
      : resumeBot && phase === 'start' ? (allowAuto ? 'botOnlyInfo' : 'botReadOnly') : phase;
  return <section className="flex min-w-0 flex-col gap-3 text-sm leading-6 text-[var(--dcc-text)]">
    <GuideHeading label={t('badge')} title={t('entry')} />
    {session && <div className="flex flex-col gap-1 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3">
      <div className="flex items-center gap-2 font-medium">
        {done ? <CircleCheck size={17} className="text-[var(--dcc-connected)]" /> : <ShieldCheck size={17} />}
        {waitingForBot ? t('locateBot') : t('phase.' + phase)}
      </div>
      <p>{t(description)}</p>
      {session.target && !away && !verifying && !done && <>
        {!resumeBot && <p className="text-xs leading-5 text-[var(--dcc-secondary)]">{t(session.target.navigation ? 'automatic' : session.target.guide_target ? 'scoped' : 'windowOnly')}</p>}
        <p className="break-words font-mono text-xs text-[var(--dcc-secondary)]">
          provider=dcc-cua runtime={session.target.runtime} PID={session.target.pid} HWND={session.target.hwnd}
        </p>
      </>}
    </div>}
    {away && !waitingForBot && <ol className="list-decimal space-y-1 pl-5">
      {!resumeBot && <li>{t('path')}</li>}<li>{t('setup')}</li><li>{t('save')}</li>
    </ol>}
    {away && !busy && <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--dcc-secondary)]">
      <span>{t('recover')}</span><button type="button" className={secondary} onClick={() => void run('prepare')}>{t('restart')}</button>
    </div>}
    {!busy && !away && !done && !verifying && onSettings &&
      <button type="button" className={secondary + ' self-start'} onClick={() => void run('existing')}>{t('existing')}</button>}
    {verifying && !retry && !onSettings && <p role="status">{t('noService')}</p>}
    {verifying && !retry && onSettings && <>
      <p className="text-[var(--dcc-secondary)]">{t('readOnly')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={secondary} disabled={!!busy} onClick={() => {
          setChannels(undefined);
          setSelected('');
          setError('');
          onSettings();
        }}>{t('settings')}</button>
        <button type="button" className={secondary} disabled={!!busy}
          onClick={() => void run('list')}>{t(channels ? 'refresh' : 'list')}</button>
      </div>
      {channels?.length === 0 && <p role="status">{t('empty')}</p>}
      {!!channels?.length && <>
        <select aria-label={t('choose')} disabled={!!busy} value={selected}
          className="min-h-10 w-full rounded-lg border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2"
          onChange={e => { if (!pending.current) { setSelected(e.currentTarget.value); setError(''); } }}>
          <option value="" disabled>{t('choose')}</option>
          {channels.map(item => <option key={item.id} value={item.id}>{item.bot_name}</option>)}
        </select>
        {chosen && !busy && <p role="status">{t(chosen.connected ? 'reportedOnline' : 'reportedOffline')}</p>}
      </>}
    </>}
    {(preparing || (retry && !verifying)) && (
      <div className="flex min-w-0 items-center gap-3 rounded-xl border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-3">
        <img width={48} height={48} aria-hidden alt="" className="shrink-0" src="/branding/portraits/chick.webp" />
        <div className="min-w-0">
          <strong className="text-xs text-[var(--dcc-link)]">{t('coach')}</strong>
          <p role={preparing ? 'status' : 'alert'} className="break-words">
            {preparing ? t(busy) : t('errors.' + error, { defaultValue: t('errors.cua') })}
          </p>
          {preparing && slow && <p className="text-xs leading-5 text-[var(--dcc-secondary)]">{t('slow')}</p>}
        </div>
      </div>
    )}
    {busy && !preparing && <p role="status">{t(busy)}</p>}
    {error && (!retry || verifying) && <p role="alert" className="border-l-2 border-[var(--dcc-warning)] pl-3">
      {error === 'noService' && onSettings ? t('unavailable') : t('errors.' + error, { defaultValue: t('errors.cua') })}
    </p>}
    {!busy && !verifying && !done && action==='open' && (session?.target?.navigation_hints || resumeBot) &&
      <button type="button" className={secondary + ' self-start'} aria-pressed={resumeBot}
        onClick={() => setResumeBot(value => !value)}>{t(resumeBot ? 'wholeGuide' : 'alreadyInWorkbench')}</button>}
    <footer className="flex flex-wrap items-center justify-end gap-2">
      <button type="button" className={secondary + ' mr-auto'} onClick={onClose}>{t('close')}</button>
      {!done && !busy && !verifying && action === 'open' && allowAuto &&
        <button type="button" className={secondary} onClick={() => void run('open')}>{t('guideOnly')}</button>}
      {!done && !busy && (!waitingForBot || retry) && (retry || !verifying) &&
        <button type="button" className={primary + ' !min-h-10'} disabled={action === 'open' && resumeBot && !session?.target?.navigation_hints} onClick={() => void run(action, action === 'open' && allowAuto)}>
          {action === 'open' && <ExternalLink size={15} />}{t(action === 'open' && resumeBot ? (allowAuto ? 'autoBot' : 'locateBot') : action === 'open' && allowAuto ? 'autoOpen' : action)}
        </button>}
      {verifying && !!onSettings && !retry &&
        <button type="button" className={primary + ' !min-h-10'} disabled={!chosen?.connected || !!busy}
          onClick={() => void run('verify')}><Radio size={15} />{t('verify')}</button>}
    </footer>
  </section>;
}
