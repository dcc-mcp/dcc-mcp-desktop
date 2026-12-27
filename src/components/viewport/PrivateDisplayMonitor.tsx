import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AppWindow,
  Hand,
  Maximize2,
  Minimize2,
  MonitorCheck,
  Pause,
  Play,
  Rotate3D,
  Scan,
  ShieldCheck,
} from 'lucide-react';
import {
  createAgentScreenController,
  normalizeScreenStage,
  type AgentScreenController,
  type AgentScreenSnapshot,
  type ScreenCommand,
  type ScreenFrame,
  type ScreenTransport,
} from '@dcc-mcp/agent-screen';
import { privateDisplay, type DisplayScope } from '../../api/privateDisplay';
import { AgentScreenTimeline } from './AgentScreenTimeline';

const ACTIVE_DISPLAY_POLL_MS = 25;
const SNAPSHOT_COMMIT_INTERVAL_MS = 200;
// Bound transient network/auth failures before failing closed. A binding/epoch
// change is reported by advanceScreenFrame on the next successful response, so
// a short tolerance here only absorbs jitter, not a genuinely stale channel.
const MAX_CONSECUTIVE_POLL_FAILURES = 3;

const commandIcon: Record<ScreenCommand, typeof Pause> = {
  pause: Pause,
  take: Hand,
  resume: Play,
  front: Scan,
  side: Scan,
  perspective: Rotate3D,
};

function recordX11Frame(seq: number) {
  if (typeof window === 'undefined' || new URLSearchParams(window.location.search).get('dcc_buddy_x11') !== '1') return;
  const host = window as Window & {
    __DCC_BUDDY_X11_FRAME_METRICS__?: {
      received: number;
      changed: number;
      lastSeq: number;
      samples: Array<{ seq: number; at: number }>;
    };
  };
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

function Notice({ label }: { label: string }) {
  return (
    <p
      role="status"
      className="m-auto max-w-[24rem] px-6 py-4 text-center text-[12px] leading-5 text-[var(--dcc-secondary)]"
    >
      {label}
    </p>
  );
}

export interface PrivateDisplayMonitorProps {
  scope: DisplayScope | null;
  localSwitch?: ReactNode;
  transport?: ScreenTransport;
  expanded?: boolean;
  onToggleExpand?: () => void;
}

function sameActions(a: readonly ScreenCommand[], b: readonly ScreenCommand[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function metadataChanged(prev: ScreenFrame | null, next: ScreenFrame | null): boolean {
  if (!prev || !next) return prev !== next;
  return (
    prev.epoch !== next.epoch ||
    prev.stage !== next.stage ||
    prev.progress !== next.progress ||
    prev.owner !== next.owner ||
    prev.ack !== next.ack ||
    prev.controls !== next.controls ||
    prev.recording !== next.recording ||
    prev.application !== next.application
  );
}

function shouldCommitSnapshot(
  prev: AgentScreenSnapshot | null,
  next: AgentScreenSnapshot,
  committedAtMs: number,
  nowMs: number,
): boolean {
  if (!prev || !prev.displayedFrame || !next.displayedFrame) return true;
  if (
    prev.scope !== next.scope ||
    prev.channels !== next.channels ||
    prev.pinnedInstance !== next.pinnedInstance ||
    prev.selectedChannel !== next.selectedChannel ||
    prev.connectionStatus !== next.connectionStatus ||
    prev.listFailed !== next.listFailed ||
    prev.needsHumanAttention !== next.needsHumanAttention ||
    prev.isReplaying !== next.isReplaying ||
    prev.replayIndex !== next.replayIndex ||
    prev.windows !== next.windows ||
    prev.handoff !== next.handoff ||
    (prev.replayFrames.length >= 2) !== (next.replayFrames.length >= 2) ||
    !sameActions(prev.availableActions, next.availableActions) ||
    metadataChanged(prev.liveFrame, next.liveFrame) ||
    metadataChanged(prev.displayedFrame, next.displayedFrame)
  ) {
    return true;
  }
  return nowMs - committedAtMs >= SNAPSHOT_COMMIT_INTERVAL_MS;
}

function createDynamicDefaultTransport(): ScreenTransport {
  return {
    list: (s) => privateDisplay.list(s),
    frame: (s, instance, after) => privateDisplay.frame(s, instance, after),
    control: (s, instance, epoch, action) => privateDisplay.control(s, instance, epoch, action),
  };
}

export function PrivateDisplayMonitor({
  scope,
  localSwitch,
  transport,
  expanded = false,
  onToggleExpand,
}: PrivateDisplayMonitorProps) {
  const { t } = useTranslation();
  const activeTransport = useMemo(
    () => transport ?? createDynamicDefaultTransport(),
    [transport],
  );
  const [controller, setController] = useState<AgentScreenController | null>(null);
  const [snapshot, setSnapshot] = useState<AgentScreenSnapshot | null>(null);
  const scopeRef = useRef<DisplayScope | null>(scope);
  scopeRef.current = scope;
  const controllerRef = useRef<AgentScreenController | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const pendingImageRef = useRef<ScreenFrame | null>(null);
  const lastPaintedKeyRef = useRef<string | null>(null);

  function showImage(frameToShow: ScreenFrame) {
    if (!frameToShow.jpeg) return;
    if (!imageRef.current) {
      pendingImageRef.current = frameToShow;
      return;
    }
    // A direct paint is authoritative. Clear any deferred frame first so a
    // delayed [frame] effect cannot roll the preview back to an older JPEG.
    pendingImageRef.current = null;
    imageRef.current.src = 'data:image/jpeg;base64,' + frameToShow.jpeg;
  }

  useEffect(() => {
    const syncFrame = (next: AgentScreenSnapshot) => {
      const target = next.displayedFrame;
      if (!target?.jpeg) {
        pendingImageRef.current = null;
        lastPaintedKeyRef.current = null;
        imageRef.current?.removeAttribute('src');
        return;
      }
      const key = `${next.isReplaying ? 'r' : 'l'}:${target.seq}:${target.jpeg.length}`;
      if (key === lastPaintedKeyRef.current) return;
      lastPaintedKeyRef.current = key;
      if (!next.isReplaying) {
        recordX11Frame(target.seq);
      }
      showImage(target);
    };

    const instance = createAgentScreenController({
      transport: activeTransport,
      scope: scopeRef.current,
      activePollMs: ACTIVE_DISPLAY_POLL_MS,
      maxPollFailures: MAX_CONSECUTIVE_POLL_FAILURES,
    });
    controllerRef.current = instance;
    setController(instance);
    let committed: AgentScreenSnapshot | null = null;
    let committedAtMs = 0;
    const commitIfNeeded = (next: AgentScreenSnapshot) => {
      if (!next.displayedFrame) {
        committed = next;
        committedAtMs = 0;
        setSnapshot(next);
        return;
      }
      const nowMs = performance.now();
      if (!shouldCommitSnapshot(committed, next, committedAtMs, nowMs)) return;
      committed = next;
      committedAtMs = nowMs;
      setSnapshot(next);
    };
    const initial = instance.getSnapshot();
    syncFrame(initial);
    commitIfNeeded(initial);
    const unsubscribe = instance.subscribe(() => {
      const next = instance.getSnapshot();
      syncFrame(next);
      commitIfNeeded(next);
    });
    instance.start();
    return () => {
      unsubscribe();
      instance.dispose();
      if (controllerRef.current === instance) {
        controllerRef.current = null;
      }
    };
  }, [activeTransport]);

  // Preserve the owned controller (and its ack lock, replay buffer, and channel
  // selection) when a parent supplies a new scope object with identical tuple values.
  useEffect(() => {
    controllerRef.current?.setScope(scope);
  }, [scope]);

  const channels = snapshot?.channels ?? [];
  const selected = snapshot?.selectedChannel ?? null;
  const frame = snapshot?.displayedFrame ?? null;
  const liveFrame = snapshot?.liveFrame ?? null;
  const actions = snapshot?.availableActions ?? [];
  const handoff = snapshot?.handoff ?? { status: 'idle' as const };
  const windows = snapshot?.windows ?? [];
  const isReplaying = snapshot?.isReplaying ?? false;
  const needsAttention = snapshot?.needsHumanAttention ?? false;
  const locked = handoff.status === 'sending' || handoff.status === 'pending' || handoff.status === 'unconfirmed';
  const showStatus = handoff.status !== 'idle';
  const stage = frame ? normalizeScreenStage(frame.stage) : 'running';

  useEffect(() => {
    if (!frame?.jpeg) return;
    // Only apply frames deferred while the <img> was unmounted.
    const pending = pendingImageRef.current;
    if (!pending) return;
    pendingImageRef.current = null;
    showImage(pending);
  }, [frame]);

  const statusLabel = (() => {
    if (!scope) return t('displayMonitor.noSession');
    if (snapshot?.listFailed) return t('displayMonitor.unavailable');
    if (snapshot?.pinnedInstance && !selected) return t('displayMonitor.disconnected');
    if (channels.length > 0 && !selected) return t('displayMonitor.select');
    return t('displayMonitor.empty');
  })();

  return (
    <section
      data-testid="dcc-live-viewport-stage"
      data-monitor-source="virtual"
      data-replaying={isReplaying ? 'true' : 'false'}
      data-attention={needsAttention ? 'true' : 'false'}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--dcc-canvas)] text-[12px] text-[var(--dcc-text)]"
    >
      <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 py-2">
        <MonitorCheck size={15} aria-hidden className="shrink-0 text-[var(--dcc-secondary)]" />
        <span className="min-w-0 flex-1 truncate font-medium">{t('displayMonitor.virtual')}</span>
        {onToggleExpand && (
          <button
            type="button"
            data-testid="private-display-expand"
            onClick={onToggleExpand}
            aria-label={t(expanded ? 'displayMonitor.collapseStage' : 'displayMonitor.expandStage', {
              defaultValue: expanded ? 'Collapse' : 'Expand',
            })}
            title={t(expanded ? 'displayMonitor.collapseStage' : 'displayMonitor.expandStage', {
              defaultValue: expanded ? 'Collapse' : 'Expand',
            })}
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            {expanded ? <Minimize2 size={13} aria-hidden /> : <Maximize2 size={13} aria-hidden />}
          </button>
        )}
        {localSwitch}
      </div>

      {(channels.length > 1 || (channels.length > 0 && !selected)) && (
        <select
          aria-label={t('displayMonitor.select')}
          className="m-2 min-w-0 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-2"
          value={selected?.instance ?? ''}
          onChange={(e) => controller?.selectChannel(e.currentTarget.value || undefined)}
        >
          {!selected && <option value="" disabled>{t('displayMonitor.select')}</option>}
          {channels.map((item) => (
            <option key={item.instance} value={item.instance}>
              {item.application} · {item.display} · {item.instance.slice(0, 8)}
            </option>
          ))}
        </select>
      )}

      {scope && selected ? (
        !frame?.jpeg ? (
          <Notice label={t('displayMonitor.waiting')} />
        ) : (
          <>
            <div className="flex shrink-0 items-center gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 py-2 text-[11px]">
              <span
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                  isReplaying
                    ? 'border-[var(--dcc-card-border)] bg-[var(--dcc-hover)] text-[var(--dcc-secondary)]'
                    : 'border-[color-mix(in_srgb,var(--dcc-connected)_45%,transparent)] bg-[color-mix(in_srgb,var(--dcc-connected)_12%,transparent)] text-[var(--dcc-connected)]'
                }`}
              >
                <span
                  aria-hidden
                  className={`h-1.5 w-1.5 rounded-full ${
                    isReplaying
                      ? 'bg-[var(--dcc-secondary)]'
                      : 'animate-pulse bg-[var(--dcc-connected)] motion-reduce:animate-none'
                  }`}
                />
                {isReplaying
                  ? t('displayMonitor.replayBadge', { defaultValue: 'REPLAY' })
                  : t('displayMonitor.liveBadge', { defaultValue: 'LIVE' })}
              </span>
              <strong className="min-w-0 truncate font-medium">{frame.application}</strong>
              <span className="min-w-0 flex-1 truncate text-[var(--dcc-secondary)]">
                {t('displayMonitor.states.' + stage)}
              </span>
              {frame.recording && (
                <span className="shrink-0 whitespace-nowrap text-[var(--dcc-warning)]">
                  {t('displayMonitor.recording')}
                </span>
              )}
            </div>

            <div className="relative grid min-h-0 flex-1 place-items-center overflow-hidden bg-[var(--dcc-viewport-bg)]">
              <img
                ref={imageRef}
                className="absolute inset-0 h-full w-full object-contain"
                draggable={false}
                alt={t('displayMonitor.preview', { app: frame.application })}
              />
            </div>

            {(frame.stage === 'building' || (frame.stage === 'running' && frame.progress > 0)) && (
              <div
                className="h-1 shrink-0 bg-[var(--dcc-hover)]"
                role="progressbar"
                aria-label={t('displayMonitor.states.' + stage)}
                aria-valuenow={frame.progress}
              >
                <div className="h-full bg-[var(--dcc-connected)]" style={{ width: frame.progress + '%' }} />
              </div>
            )}

            <AgentScreenTimeline
              entries={snapshot?.replayFrames ?? []}
              replayIndex={snapshot?.replayIndex ?? null}
              isReplaying={isReplaying}
              onScrub={(idx) => controller?.scrubTo(idx)}
              onJumpToLive={() => controller?.jumpToLive()}
              stageLabel={(value) => t('displayMonitor.states.' + normalizeScreenStage(value))}
            />

            {windows.length > 0 && (
              <div
                data-testid="private-display-windows"
                className="dcc-scroll-thin flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 py-1.5 text-[10.5px]"
              >
                <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[var(--dcc-muted)]">
                  <AppWindow size={12} aria-hidden />
                  {t('displayMonitor.openedWindows', { defaultValue: 'Windows' })}
                </span>
                {windows.map((win) => (
                  <span
                    key={win.id}
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 ${
                      win.focused
                        ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] text-[var(--dcc-text)]'
                        : 'border-[var(--dcc-divider)] bg-[var(--dcc-hover)] text-[var(--dcc-secondary)]'
                    }`}
                  >
                    <span className="max-w-[140px] truncate">{win.title || win.application}</span>
                    {win.lent && activeTransport.takeBackWindow && (
                      <button
                        type="button"
                        data-testid={`take-back-${win.id}`}
                        onClick={() => void controller?.takeBackWindow(win.id)}
                        className="ml-1 shrink-0 whitespace-nowrap rounded px-1 text-[10px] font-medium text-[var(--dcc-warning)] hover:bg-[var(--dcc-active)]"
                      >
                        {t('displayMonitor.takeBack', { defaultValue: 'Take back' })}
                      </button>
                    )}
                  </span>
                ))}
              </div>
            )}

            <div className="shrink-0 border-t border-[var(--dcc-divider)] bg-[var(--dcc-pane)] p-3">
              <div className="flex min-w-0 items-center gap-2">
                <ShieldCheck
                  size={15}
                  aria-hidden
                  className={`shrink-0 ${needsAttention ? 'text-[var(--dcc-warning)]' : 'text-[var(--dcc-connected)]'}`}
                />
                <span className="min-w-0 flex-1 truncate font-medium">
                  {t('displayMonitor.owners.' + (liveFrame ?? frame).owner)}
                </span>
                <span className="shrink-0 whitespace-nowrap text-[11px] text-[var(--dcc-muted)]">
                  {t('displayMonitor.isolated')}
                </span>
              </div>
              <div className="mt-1 truncate font-mono text-[10px] text-[var(--dcc-muted)]">
                DCC-CUA {frame.runtime} · {frame.display} · PID {frame.pid} · {frame.instance.slice(0, 8)}
              </div>
              {(liveFrame?.owner === 'human' || liveFrame?.stage === 'clarify') && (
                <p
                  data-testid="private-display-handoff-prompt"
                  className="mt-1.5 rounded-md border border-[color-mix(in_srgb,var(--dcc-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--dcc-warning)_10%,transparent)] px-2 py-1 text-[10.5px] text-[var(--dcc-text)]"
                >
                  {t('displayMonitor.handoffPrompt', {
                    defaultValue: 'Complete the step on the isolated screen, then return control to the assistant.',
                  })}
                </p>
              )}
              <div className="dcc-scroll-thin mt-2 flex min-w-0 items-center gap-1 overflow-x-auto">
                {actions.map((action) => {
                  const Icon = commandIcon[action];
                  return (
                    <button
                      key={action}
                      type="button"
                      onClick={() => void controller?.sendControl(action)}
                      disabled={locked}
                      className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[11px] hover:bg-[var(--dcc-hover)] disabled:opacity-50"
                    >
                      <Icon size={13} aria-hidden />
                      {t('displayMonitor.actions.' + action)}
                    </button>
                  );
                })}
                {!actions.length && (
                  <span className="text-[11px] text-[var(--dcc-muted)]">{t('displayMonitor.readOnly')}</span>
                )}
              </div>
              {showStatus && (
                <p role="status" className="mt-1 text-[11px] text-[var(--dcc-secondary)]">
                  {t(
                    handoff.status === 'sending' || handoff.status === 'pending'
                      ? 'displayMonitor.pending'
                      : 'displayMonitor.rejected',
                  )}
                </p>
              )}
            </div>
          </>
        )
      ) : (
        <Notice label={statusLabel} />
      )}
    </section>
  );
}
