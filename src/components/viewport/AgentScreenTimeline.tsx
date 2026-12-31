import type { FormEvent, PointerEvent } from 'react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { LiveStreamIcon } from '@auroraview/icons/ui/live-stream';
import type { ScreenReplayEntry } from '@dcc-mcp/agent-screen/types';

export interface AgentScreenTimelineProps {
  entries: ScreenReplayEntry[];
  replayIndex: number | null;
  isReplaying: boolean;
  onScrub: (index: number) => void;
  onJumpToLive: () => void;
  stageLabel: (stage: string) => string;
}

function parseStepIndex(raw: string, maxIndex: number): number | null {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.min(maxIndex, Math.round(parsed)));
}

function computeIndexFromPointer(
  clientX: number,
  rect: Pick<DOMRect, 'left' | 'width'>,
  maxIndex: number,
): number {
  if (rect.width <= 0 || maxIndex <= 0) return 0;
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  return Math.round(ratio * maxIndex);
}

export function AgentScreenTimeline({
  entries,
  replayIndex,
  isReplaying,
  onScrub,
  onJumpToLive,
  stageLabel,
}: AgentScreenTimelineProps) {
  const { t } = useTranslation();
  const draggingRef = useRef(false);
  const trackRef = useRef<HTMLDivElement | null>(null);

  if (entries.length <= 1) return null;

  const maxIndex = entries.length - 1;
  const activeIndex = replayIndex === null ? maxIndex : Math.max(0, Math.min(maxIndex, replayIndex));
  const activeEntry = entries[activeIndex] ?? entries[maxIndex];
  const fillPercent = maxIndex > 0 ? Math.round((activeIndex / maxIndex) * 100) : 100;

  const handleRangeUpdate = (event: FormEvent<HTMLInputElement>) => {
    const next = parseStepIndex(event.currentTarget.value, maxIndex);
    if (next !== null) onScrub(next);
  };

  const stepFromPointer = (clientX: number, currentTarget: HTMLDivElement) => {
    const targetEl = trackRef.current ?? currentTarget;
    if (!targetEl || typeof targetEl.getBoundingClientRect !== 'function') return;
    const rect = targetEl.getBoundingClientRect();
    onScrub(computeIndexFromPointer(clientX, rect, maxIndex));
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    draggingRef.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    stepFromPointer(event.clientX, event.currentTarget);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current && (event.buttons & 1) === 0) return;
    stepFromPointer(event.clientX, event.currentTarget);
  };

  const handlePointerUp = () => {
    draggingRef.current = false;
  };

  return (
    <div
      data-testid="agent-screen-timeline"
      className="shrink-0 border-t border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 py-2"
    >
      <div className="flex min-w-0 items-center gap-2 text-[10.5px]">
        <span className="min-w-0 flex-1 truncate text-[var(--dcc-secondary)]">
          {stageLabel(activeEntry.stage)}
        </span>
        <span className="shrink-0 font-mono-tabular whitespace-nowrap text-[var(--dcc-muted)]">
          {t('displayMonitor.stepCounter', {
            current: activeIndex + 1,
            total: entries.length,
            defaultValue: `${activeIndex + 1} / ${entries.length}`,
          })}
        </span>
        {isReplaying && (
          <button
            type="button"
            data-testid="agent-screen-jump-live"
            onClick={onJumpToLive}
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[color-mix(in_srgb,var(--dcc-connected)_50%,transparent)] bg-[color-mix(in_srgb,var(--dcc-connected)_12%,transparent)] px-2 text-[10px] font-medium text-[var(--dcc-connected)] hover:bg-[color-mix(in_srgb,var(--dcc-connected)_20%,transparent)]"
          >
            <LiveStreamIcon decorative size={11} className="shrink-0" />
            {t('displayMonitor.jumpToLive', { defaultValue: 'LIVE' })}
          </button>
        )}
      </div>

      <div
        ref={trackRef}
        data-testid="agent-screen-timeline-track"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="relative mt-1.5 flex h-5 touch-none items-center select-none"
      >
        <div className="pointer-events-none h-1.5 w-full overflow-hidden rounded-full bg-[var(--dcc-hover)]">
          <div
            data-testid="agent-screen-timeline-fill"
            className="h-full rounded-full bg-[var(--dcc-connected)] transition-[width] duration-75"
            style={{ width: `${fillPercent}%` }}
          />
        </div>
        <input
          type="range"
          min={0}
          max={maxIndex}
          step={1}
          value={activeIndex}
          aria-label={t('displayMonitor.timelineLabel', { defaultValue: 'Screen step history' })}
          aria-valuemin={1}
          aria-valuemax={entries.length}
          aria-valuenow={activeIndex + 1}
          onInput={handleRangeUpdate}
          onChange={handleRangeUpdate}
          className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
        <span
          aria-hidden
          className="pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-text)] shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--dcc-connected)] peer-focus-visible:ring-offset-1 peer-focus-visible:ring-offset-[var(--dcc-pane)]"
          style={{ left: `${fillPercent}%` }}
        />
      </div>
    </div>
  );
}
