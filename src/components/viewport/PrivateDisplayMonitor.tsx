import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Hand, MonitorCheck, Pause, Play, Rotate3D, Scan, ShieldCheck } from 'lucide-react';
import {
  DISPLAY_TTL_MS, advanceDisplay, availableActions, currentDisplay, privateDisplay,
  type DisplayCommand, type DisplayFrame, type DisplayInfo, type DisplayScope,
} from '../../api/privateDisplay';

const commandIcon = { pause: Pause, take: Hand, resume: Play, front: Scan, side: Scan, perspective: Rotate3D };
const stages = new Set(['connecting', 'ready', 'opening', 'listening', 'upload', 'whisper', 'planning',
  'preview', 'dispatch', 'building', 'verified', 'cancelled', 'failed', 'clarify', 'running']);
const ACTIVE_DISPLAY_POLL_MS = 25;
// Bound transient network/auth failures before failing closed. A binding/epoch
// change is reported by advanceDisplay on the next successful response, so a
// short tolerance here only absorbs jitter, not a genuinely stale channel.
const MAX_CONSECUTIVE_POLL_FAILURES = 3;

function recordX11Frame(seq: number) {
  if (typeof window === 'undefined' || new URLSearchParams(window.location.search).get('dcc_buddy_x11') !== '1') return;
  const host = window as Window & { __DCC_BUDDY_X11_FRAME_METRICS__?: {
    received: number;
    changed: number;
    lastSeq: number;
    samples: Array<{ seq: number; at: number }>;
  } };
  const metrics = host.__DCC_BUDDY_X11_FRAME_METRICS__ ?? {
    received: 0,
    changed: 0,
    lastSeq: 0,
    samples: [],
  };
  metrics.received += 1;
  if (metrics.lastSeq !== seq) metrics.changed += 1;
  metrics.lastSeq = seq;
  metrics.samples.push({ seq, at: performance.now() });
  if (metrics.samples.length > 10000) metrics.samples.splice(0, metrics.samples.length - 10000);
  host.__DCC_BUDDY_X11_FRAME_METRICS__ = metrics;
}

function BoundView({ scope, binding }: { scope: DisplayScope; binding: DisplayInfo }) {
  const { t } = useTranslation();
  const [frame, setFrame] = useState<DisplayFrame | null>(null);
  const [pending, setPending] = useState<string>();
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [warning, setWarning] = useState(false);
  const busy = useRef(false);
  const visible = useRef(true);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const latestFrameRef = useRef<DisplayFrame | null>(null);
  const pendingImageRef = useRef<DisplayFrame | null>(null);

  function showImage(frameToShow: DisplayFrame) {
    if (!frameToShow.jpeg) return;
    if (!imageRef.current) {
      pendingImageRef.current = frameToShow;
      return;
    }
    // A direct paint is authoritative. Clear any deferred frame first: if an
    // older frame is still pending while a newer one paints now, the delayed
    // [frame] effect would otherwise roll the preview back to the older JPEG.
    pendingImageRef.current = null;
    imageRef.current.src = 'data:image/jpeg;base64,' + frameToShow.jpeg;
  }

  useEffect(() => {
    let disposed = false;
    let last: DisplayFrame | null = null;
    let timer: ReturnType<typeof setTimeout>;
    let expiry: ReturnType<typeof setTimeout>;
    let active = false;
    let generation = 0;
    let nextDue = 0;
    let displayedFrame: DisplayFrame | null = null;
    let displayedAt = 0;
    let consecutiveFailures = 0;
    const discard = () => {
      last = null;
      latestFrameRef.current = null;
      pendingImageRef.current = null;
      // Reset the throttle clock so the first frame after a discard (visibility
      // restore, dropped frame, TTL expiry) is never swallowed by the 200ms gate.
      displayedFrame = null;
      displayedAt = 0;
      consecutiveFailures = 0;
      setFrame(null);
      imageRef.current?.removeAttribute('src');
      clearTimeout(expiry);
    };
    const poll = async () => {
      if (disposed || !visible.current || active) return;
      const request = generation;
      active = true;
      try {
        const next = await privateDisplay.frame(scope, binding.instance, last?.seq ?? 0);
        if (disposed || !visible.current || request !== generation) return;
        const previousSeq = last?.seq;
        last = advanceDisplay(binding, last, next);
        consecutiveFailures = 0;
        latestFrameRef.current = last;
        recordX11Frame(last.seq);
        if (last.jpeg && last.seq !== previousSeq) showImage(last);
        const now = performance.now();
        const metadataChanged = !displayedFrame || displayedFrame.epoch !== last.epoch ||
          displayedFrame.stage !== last.stage || displayedFrame.progress !== last.progress ||
          displayedFrame.owner !== last.owner || displayedFrame.ack !== last.ack ||
          displayedFrame.controls !== last.controls;
        if (!displayedFrame || metadataChanged || now - displayedAt >= 200) {
          displayedFrame = last;
          displayedAt = now;
          setFrame(last);
        }
        clearTimeout(expiry);
        expiry = setTimeout(discard, Math.max(0, last.sentMs + DISPLAY_TTL_MS - Date.now()));
      } catch {
        consecutiveFailures += 1;
        // Fail closed: once a channel has been established, any poll failure
        // must not leave a stale image plus control buttons on screen. Tolerate
        // a few consecutive transient failures so a single dropped response
        // does not blank the preview, then discard immediately at the threshold.
        if (!disposed && consecutiveFailures >= MAX_CONSECUTIVE_POLL_FAILURES) discard();
      } finally {
        active = false;
        if (!disposed && visible.current) {
          // Keep a fixed cadence. Waiting an additional interval after every
          // request makes transport latency part of the frame period and
          // drops a 20fps stream below its negotiated rate.
          const interval = last?.recording ? ACTIVE_DISPLAY_POLL_MS : 380;
          const now = performance.now();
          nextDue = nextDue || now;
          nextDue += interval;
          if (nextDue < now - interval) nextDue = now + interval;
          timer = setTimeout(poll, Math.max(0, nextDue - now));
        }
      }
    };
    const onVisibility = () => {
      visible.current = !document.hidden;
      generation += 1;
      clearTimeout(timer);
      nextDue = 0;
      discard();
      if (visible.current) void poll();
    };
    document.addEventListener('visibilitychange', onVisibility);
    onVisibility();
    return () => {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(expiry);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [scope, binding]);

  useEffect(() => {
    if (!frame?.jpeg) return;
    // Only apply frames deferred by showImage while the <img> was unmounted.
    // Falling back to the closure `frame` makes this effect a stale writer: a
    // throttled setFrame commit can run after poll already painted a newer seq
    // directly onto the mounted <img>, rolling the preview back to an older JPEG.
    const pending = pendingImageRef.current;
    if (!pending) return;
    pendingImageRef.current = null;
    showImage(pending);
  }, [frame]);

  useEffect(() => {
    if (!pending || pending === 'sending') return;
    if (frame?.ack === pending) {
      busy.current = false;
      setPending(undefined);
      setUnconfirmed(false);
      setWarning(false);
    }
  }, [pending, frame?.ack]);

  useEffect(() => {
    if (!pending || pending === 'sending') return;
    // Retain the published request ID after timeout so the viewer never
    // unlocks a duplicate click that could bypass receiver idempotency.
    const id = setTimeout(() => {
      setUnconfirmed(true);
      setWarning(true);
    }, DISPLAY_TTL_MS);
    return () => clearTimeout(id);
  }, [pending]);

  async function act(action: DisplayCommand) {
    const latest = latestFrameRef.current;
    if (busy.current || !visible.current || !latest || !availableActions(latest).includes(action)) return;
    busy.current = true;
    setUnconfirmed(false);
    setWarning(false);
    setPending('sending');
    try {
      const id = await privateDisplay.control(scope, latest.instance, latest.epoch, action);
      setPending(id);
    } catch {
      busy.current = false;
      setPending(undefined);
      setUnconfirmed(false);
      setWarning(true);
    }
  }

  if (!frame?.jpeg) return <Notice label={t('displayMonitor.waiting')} />;
  const stage = stages.has(frame.stage) ? frame.stage : 'running';
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 py-2 text-[11px]">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--dcc-connected)]" />
        <strong className="min-w-0 truncate font-medium">{frame.application}</strong>
        <span className="min-w-0 flex-1 truncate text-[var(--dcc-secondary)]">{t('displayMonitor.states.' + stage)}</span>
        {frame.recording && <span className="shrink-0 whitespace-nowrap text-[var(--dcc-warning)]">{t('displayMonitor.recording')}</span>}
      </div>
      <div className="relative grid min-h-0 flex-1 place-items-center overflow-hidden bg-[var(--dcc-viewport-bg)]">
        <img ref={imageRef} className="absolute inset-0 h-full w-full object-contain" draggable={false}
          alt={t('displayMonitor.preview', { app: frame.application })} />
      </div>
      {(frame.stage === 'building' || (frame.stage === 'running' && frame.progress > 0)) && (
        <div className="h-1 shrink-0 bg-[var(--dcc-hover)]" role="progressbar" aria-label={t('displayMonitor.states.' + stage)} aria-valuenow={frame.progress}>
          <div className="h-full bg-[var(--dcc-connected)]" style={{ width: frame.progress + '%' }} />
        </div>
      )}
      <div className="shrink-0 border-t border-[var(--dcc-divider)] bg-[var(--dcc-pane)] p-3">
        <div className="flex min-w-0 items-center gap-2">
          <ShieldCheck size={15} aria-hidden className="shrink-0 text-[var(--dcc-connected)]" />
          <span className="min-w-0 flex-1 truncate font-medium">{t('displayMonitor.owners.' + frame.owner)}</span>
          <span className="shrink-0 whitespace-nowrap text-[11px] text-[var(--dcc-muted)]">{t('displayMonitor.isolated')}</span>
        </div>
        <div className="mt-1 truncate font-mono text-[10px] text-[var(--dcc-muted)]">
          DCC-CUA {frame.runtime} · {frame.display} · PID {frame.pid} · {frame.instance.slice(0, 8)}
        </div>
        <div className="dcc-scroll-thin mt-2 flex min-w-0 items-center gap-1 overflow-x-auto">
          {availableActions(frame).map((action) => {
            const Icon = commandIcon[action];
            return (
              <button key={action} type="button" onClick={() => void act(action)} disabled={!!pending}
                className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[11px] hover:bg-[var(--dcc-hover)] disabled:opacity-50">
                <Icon size={13} aria-hidden />{t('displayMonitor.actions.' + action)}
              </button>
            );
          })}
          {!availableActions(frame).length && <span className="text-[11px] text-[var(--dcc-muted)]">{t('displayMonitor.readOnly')}</span>}
        </div>
        {(warning || pending) && <p role="status" className="mt-1 text-[11px] text-[var(--dcc-secondary)]">
          {t(pending && !unconfirmed ? 'displayMonitor.pending' : 'displayMonitor.rejected')}
        </p>}
      </div>
    </>
  );
}

function Notice({ label }: { label: string }) {
  return <p role="status" className="m-auto max-w-[24rem] px-6 py-4 text-center text-[12px] leading-5 text-[var(--dcc-secondary)]">{label}</p>;
}

export function PrivateDisplayMonitor({ scope, localSwitch }: { scope: DisplayScope | null; localSwitch?: ReactNode }) {
  const { t } = useTranslation();
  const [channels, setChannels] = useState<DisplayInfo[]>([]);
  const [pinned, setPinned] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!scope) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        if (document.hidden || !scope) return;
        const channels = (await privateDisplay.list(scope)).filter((info) => currentDisplay(info));
        if (disposed) return;
        setFailed(false);
        setChannels((before) => channels.map((info) => before.find((prior) =>
          prior.instance === info.instance && prior.pid === info.pid && prior.hwnd === info.hwnd &&
          prior.display === info.display && prior.runtime === info.runtime && prior.application === info.application) ?? info));
        setPinned((prior) => prior ?? (channels.length === 1 ? channels[0].instance : undefined));
      } catch {
        if (!disposed) {
          setChannels([]);
          setFailed(true);
        }
      } finally {
        if (!disposed) timer = setTimeout(refresh, 950);
      }
    }
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [scope]);

  const selected = channels.find((item) => item.instance === pinned);
  return (
    <section data-testid="dcc-live-viewport-stage" data-monitor-source="virtual"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--dcc-canvas)] text-[12px] text-[var(--dcc-text)]">
      <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 py-2">
        <MonitorCheck size={15} aria-hidden className="shrink-0 text-[var(--dcc-secondary)]" />
        <span className="min-w-0 flex-1 truncate font-medium">{t('displayMonitor.virtual')}</span>
        {localSwitch}
      </div>
      {(channels.length > 1 || (channels.length > 0 && !selected)) && (
        <select aria-label={t('displayMonitor.select')} className="m-2 min-w-0 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-2"
          value={selected?.instance ?? ''} onChange={(e) => setPinned(e.currentTarget.value)}>
          {!selected && <option value="" disabled>{t('displayMonitor.select')}</option>}
          {channels.map((item) => (
            <option key={item.instance} value={item.instance}>{item.application} · {item.display} · {item.instance.slice(0, 8)}</option>
          ))}
        </select>
      )}
      {scope && selected ? <BoundView scope={scope} binding={selected} key={selected.instance} /> :
        <Notice label={t(!scope ? 'displayMonitor.noSession' : failed ? 'displayMonitor.unavailable' :
          pinned ? 'displayMonitor.disconnected' : channels.length ? 'displayMonitor.select' : 'displayMonitor.empty')} />}
    </section>
  );
}
