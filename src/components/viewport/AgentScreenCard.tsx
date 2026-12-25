import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Hand, Maximize2, Pause, Play, Radio, Rotate3D, Scan, ShieldCheck } from 'lucide-react';
import {
  createAgentScreenController,
  normalizeScreenStage,
  type AgentScreenController,
  type AgentScreenSnapshot,
  type ScreenCommand,
  type ScreenScope,
  type ScreenTransport,
} from '@dcc-mcp/agent-screen';

const PRIMARY_ACTION_PRIORITY: ScreenCommand[] = ['take', 'resume', 'pause'];

const COMMAND_ICON: Record<ScreenCommand, typeof Pause> = {
  pause: Pause,
  take: Hand,
  resume: Play,
  front: Scan,
  side: Scan,
  perspective: Rotate3D,
};

export interface AgentScreenCardProps {
  scope?: ScreenScope | null;
  transport?: ScreenTransport;
  snapshot?: AgentScreenSnapshot;
  onSendControl?: (action: ScreenCommand) => void | Promise<unknown>;
  onOpenStage?: () => void;
  className?: string;
}

export function AgentScreenCard({
  scope = null,
  transport,
  snapshot: externalSnapshot,
  onSendControl,
  onOpenStage,
  className = '',
}: AgentScreenCardProps) {
  const { t } = useTranslation();
  const [internalSnapshot, setInternalSnapshot] = useState<AgentScreenSnapshot | null>(null);
  const [controller, setController] = useState<AgentScreenController | null>(null);
  const scopeRef = useRef<ScreenScope | null>(scope);
  scopeRef.current = scope;
  const controllerRef = useRef<AgentScreenController | null>(null);

  useEffect(() => {
    if (externalSnapshot || !transport) {
      controllerRef.current = null;
      setController(null);
      setInternalSnapshot(null);
      return;
    }
    const instance = createAgentScreenController({ transport, scope: scopeRef.current });
    controllerRef.current = instance;
    setController(instance);
    setInternalSnapshot(instance.getSnapshot());
    const unsubscribe = instance.subscribe(() => {
      setInternalSnapshot(instance.getSnapshot());
    });
    instance.start();
    return () => {
      unsubscribe();
      instance.dispose();
      if (controllerRef.current === instance) {
        controllerRef.current = null;
      }
    };
  }, [externalSnapshot, transport]);

  // Preserve the owned controller when a parent passes a new scope object with the same tuple.
  useEffect(() => {
    controllerRef.current?.setScope(scope);
  }, [scope]);

  const snapshot = externalSnapshot ?? internalSnapshot;
  if (!snapshot) return null;

  const frame = snapshot.displayedFrame ?? snapshot.liveFrame;
  const stage = frame ? normalizeScreenStage(frame.stage) : 'connecting';
  const attention = snapshot.needsHumanAttention;
  const primaryAction =
    PRIMARY_ACTION_PRIORITY.find((cmd) => snapshot.availableActions.includes(cmd)) ??
    snapshot.availableActions[0];
  const busy = snapshot.handoff.status !== 'idle' && snapshot.handoff.status !== 'rejected';
  const liveOwner = (snapshot.liveFrame ?? frame)?.owner;
  const canSendControl = Boolean(controller || onSendControl);
  const triggerControl = (action: ScreenCommand) => {
    if (controller) {
      void controller.sendControl(action);
      return;
    }
    void onSendControl?.(action);
  };

  return (
    <div
      data-testid="agent-screen-card"
      data-attention={attention ? 'true' : 'false'}
      className={`flex min-w-0 flex-col overflow-hidden rounded-[12px] border bg-[var(--dcc-card)] text-[var(--dcc-text)] ${
        attention ? 'border-[var(--dcc-warning)]' : 'border-[var(--dcc-card-border)]'
      } ${className}`}
    >
      <div className="flex min-w-0 items-center gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-2.5 py-1.5 text-[11px]">
        <span
          className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
            snapshot.isReplaying
              ? 'border-[var(--dcc-card-border)] bg-[var(--dcc-hover)] text-[var(--dcc-secondary)]'
              : frame?.jpeg
                ? 'border-[color-mix(in_srgb,var(--dcc-connected)_45%,transparent)] bg-[color-mix(in_srgb,var(--dcc-connected)_12%,transparent)] text-[var(--dcc-connected)]'
                : 'border-[var(--dcc-card-border)] bg-[var(--dcc-hover)] text-[var(--dcc-muted)]'
          }`}
        >
          <span
            aria-hidden
            className={`h-1.5 w-1.5 rounded-full ${
              snapshot.isReplaying
                ? 'bg-[var(--dcc-secondary)]'
                : frame?.jpeg
                  ? 'animate-pulse bg-[var(--dcc-connected)] motion-reduce:animate-none'
                  : 'bg-[var(--dcc-muted)]'
            }`}
          />
          {snapshot.isReplaying
            ? t('displayMonitor.replayBadge', { defaultValue: 'REPLAY' })
            : t('displayMonitor.liveBadge', { defaultValue: 'LIVE' })}
        </span>
        <strong className="min-w-0 truncate font-medium">
          {frame?.application ?? t('displayMonitor.virtual', { defaultValue: 'Virtual display' })}
        </strong>
        <span className="min-w-0 flex-1 truncate text-[var(--dcc-secondary)]">
          {frame ? t(`displayMonitor.states.${stage}`, { defaultValue: stage }) : t(`displayMonitor.empty`, { defaultValue: 'Waiting' })}
        </span>
        {onOpenStage && (
          <button
            type="button"
            data-testid="agent-screen-card-open"
            onClick={onOpenStage}
            title={t('displayMonitor.openScreen', { defaultValue: 'Open screen' })}
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[10.5px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <Maximize2 size={11} aria-hidden className="shrink-0" />
            <span>{t('displayMonitor.openScreen', { defaultValue: 'Open' })}</span>
          </button>
        )}
      </div>

      <div className="relative aspect-video w-full overflow-hidden bg-[var(--dcc-viewport-bg)]">
        {frame?.jpeg ? (
          <img
            src={`data:image/jpeg;base64,${frame.jpeg}`}
            alt={t('displayMonitor.preview', { app: frame.application, defaultValue: `${frame.application} screen` })}
            draggable={false}
            className="h-full w-full object-contain"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center gap-1.5 text-[11px] text-[var(--dcc-muted)]">
            <Radio size={13} aria-hidden className="shrink-0" />
            <span>{t('displayMonitor.waiting', { defaultValue: 'Waiting for live frame…' })}</span>
          </div>
        )}
      </div>

      {frame && (
        <div className="flex min-w-0 items-center gap-2 border-t border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-2.5 py-1.5 text-[11px]">
          <ShieldCheck
            size={13}
            aria-hidden
            className={`shrink-0 ${attention ? 'text-[var(--dcc-warning)]' : 'text-[var(--dcc-connected)]'}`}
          />
          <span className="min-w-0 flex-1 truncate text-[var(--dcc-secondary)]">
            {t(`displayMonitor.owners.${liveOwner ?? frame.owner}`, { defaultValue: liveOwner ?? frame.owner })}
          </span>
          {primaryAction && canSendControl && (() => {
            const Icon = COMMAND_ICON[primaryAction];
            return (
              <button
                type="button"
                data-testid="agent-screen-card-action"
                disabled={busy}
                onClick={() => triggerControl(primaryAction)}
                className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[10.5px] font-medium hover:bg-[var(--dcc-hover)] disabled:opacity-50"
              >
                <Icon size={11} aria-hidden className="shrink-0" />
                {t(`displayMonitor.actions.${primaryAction}`, { defaultValue: primaryAction })}
              </button>
            );
          })()}
        </div>
      )}
    </div>
  );
}
