import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Loader2, Minimize2, Sparkles } from 'lucide-react';
import {
  compactSessionNow,
  fetchSessionUsage,
  formatCompactTokens,
  updateCompactionConfig,
  type SessionUsageResponse,
} from '../api/contextBudgetClient';
import { AnchoredPopover } from './ui/AnchoredPopover';

interface ContextBudgetPopoverProps {
  sessionId?: string | null;
  /** Fallback memory-line gauge when no session token data exists yet. */
  memoryLines?: number;
  memoryPct?: number;
  isRunning?: boolean;
  statusTrayOpen?: boolean;
  onToggleStatusTray?: () => void;
  onOpenMemory?: () => void;
  onCompacted?: (savedTokens: number) => void;
}

function toneClassFor(pct: number): { stroke: string; text: string } {
  if (pct >= 90) {
    return { stroke: '#ef4444', text: 'text-[#ef4444]' };
  }
  if (pct >= 80) {
    return { stroke: '#f59e0b', text: 'text-[#f59e0b]' };
  }
  return { stroke: 'currentColor', text: 'text-[var(--dcc-muted)]' };
}

/**
 * Circular context-window occupancy gauge + one-click Context Compaction &
 * Rate-Limits popover (inspired by Verre's ContextMeter + CueMesh's canonical
 * `/api/v1/sessions/{id}/usage` and `/compact` endpoints).
 */
export const ContextBudgetPopover = memo(function ContextBudgetPopover({
  sessionId,
  memoryLines = 0,
  memoryPct = 8,
  isRunning = false,
  statusTrayOpen = false,
  onToggleStatusTray,
  onOpenMemory,
  onCompacted,
}: ContextBudgetPopoverProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<SessionUsageResponse | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const refresh = useCallback(async () => {
    if (!sessionId) {
      setSnapshot(null);
      return;
    }
    const next = await fetchSessionUsage(sessionId);
    if (next) setSnapshot(next);
  }, [sessionId]);

  useEffect(() => {
    void refresh();
  }, [refresh, isRunning]);

  useEffect(() => {
    if (!open) return undefined;
    void refresh();
    return undefined;
  }, [open, refresh]);

  const usage = snapshot?.usage;
  const hasTokenBudget =
    typeof usage?.contextUsed === 'number' &&
    usage.contextUsed > 0 &&
    typeof usage?.contextWindow === 'number' &&
    usage.contextWindow > 0;

  const pct = hasTokenBudget
    ? Math.max(0, Math.min(100, usage?.usedPercent ?? Math.round((usage!.contextUsed! / usage!.contextWindow!) * 100)))
    : Math.max(0, Math.min(100, Math.round(memoryPct)));

  const tone = toneClassFor(pct);
  const r = 6.2;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - pct / 100);

  const handleCompact = async () => {
    if (!sessionId || compacting) return;
    setCompacting(true);
    setFeedback(null);
    try {
      const res = await compactSessionNow(sessionId, { mode: 'managed' });
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              usage: res.usage,
              compaction: res.compaction,
            }
          : prev,
      );
      setFeedback(
        t('contextBudget.compactedToast', {
          saved: formatCompactTokens(res.compaction.savedTokens),
          defaultValue: `Compacted · saved ${formatCompactTokens(res.compaction.savedTokens)} tokens`,
        }),
      );
      onCompacted?.(res.compaction.savedTokens);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setCompacting(false);
    }
  };

  const handleToggleAutoCompact = async () => {
    if (!sessionId || !snapshot) return;
    const nextEnabled = !snapshot.config.autoCompactEnabled;
    const updated = await updateCompactionConfig(sessionId, {
      autoCompactEnabled: nextEnabled,
    });
    if (updated) {
      setSnapshot((prev) => (prev ? { ...prev, config: updated } : prev));
    }
  };

  const limits = snapshot?.rateLimits?.limits ?? [];

  return (
    <div className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        data-testid="composer-context-ring-btn"
        aria-pressed={onToggleStatusTray ? statusTrayOpen : open}
        onClick={() => {
          if (onToggleStatusTray) {
            setOpen(false);
            onToggleStatusTray();
          } else {
            setOpen((v) => !v);
          }
        }}
        title={
          hasTokenBudget
            ? `${t('contextBudget.title', 'Context Window')}: ${formatCompactTokens(usage?.contextUsed)} / ${formatCompactTokens(usage?.contextWindow)} (${pct}%)`
            : `${t('contextBudget.memoryFallback', 'Shared Memory')}: ${memoryLines}/200 (${pct}%)`
        }
        className={`inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-1.5 text-[10.5px] transition-colors ${
          (onToggleStatusTray ? statusTrayOpen : open)
            ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
            : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
        }`}
      >
        <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true" className="shrink-0">
          <circle
            cx="9"
            cy="9"
            r={r}
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.22"
            strokeWidth="1.9"
          />
          <circle
            cx="9"
            cy="9"
            r={r}
            fill="none"
            stroke={tone.stroke}
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={offset}
            transform="rotate(-90 9 9)"
          />
        </svg>
        {hasTokenBudget && (
          <span className={`font-mono-tabular text-[10.5px] font-medium ${tone.text}`}>
            {pct}%
          </span>
        )}
      </button>

      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        side="top"
        align="end"
        estimatedWidth={280}
        estimatedHeight={220}
        className="w-[280px] overflow-y-auto rounded-[13px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-2.5 text-[11.5px] text-[var(--dcc-text)]"
      >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-semibold text-[var(--dcc-text)]">
              {t('contextBudget.title', 'Context Window')}
            </span>
            <span className={`font-mono-tabular text-[11px] font-semibold ${tone.text}`}>
              {hasTokenBudget
                ? `${formatCompactTokens(usage?.contextUsed)} / ${formatCompactTokens(usage?.contextWindow)} (${pct}%)`
                : `${memoryLines}/200 lines`}
            </span>
          </div>

          {/* Progress bar */}
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--dcc-hover)]">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${Math.max(2, pct)}%`,
                backgroundColor:
                  pct >= 90 ? '#ef4444' : pct >= 80 ? '#f59e0b' : 'var(--dcc-text)',
              }}
            />
          </div>

          {/* Token breakdown */}
          {hasTokenBudget && (
            <div className="mt-2 grid grid-cols-2 gap-1.5 rounded-[9px] bg-[var(--dcc-canvas)] px-2.5 py-2 text-[10.5px]">
              <div>
                <div className="text-[var(--dcc-muted)]">
                  {t('contextBudget.cacheHit', 'Cache Hit')}
                </div>
                <div className="font-mono-tabular font-medium text-[var(--dcc-text)]">
                  {usage?.cacheHitPercent != null ? `${usage.cacheHitPercent}%` : '—'}
                </div>
              </div>
              <div>
                <div className="text-[var(--dcc-muted)]">
                  {t('contextBudget.sessionTotal', 'Session Total')}
                </div>
                <div className="font-mono-tabular font-medium text-[var(--dcc-text)]">
                  {formatCompactTokens(
                    (usage?.total?.inputTokens ?? 0) + (usage?.total?.outputTokens ?? 0),
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Compaction status & controls */}
          {sessionId && (
            <div className="mt-2 space-y-1.5 border-t border-[var(--dcc-divider)] pt-2">
              {snapshot?.compaction && (
                <div className="flex items-center justify-between text-[10.5px] text-[var(--dcc-muted)]">
                  <span>
                    {t('contextBudget.compactedCount', {
                      count: snapshot.compaction.count,
                      defaultValue: `Compacted ${snapshot.compaction.count}×`,
                    })}
                  </span>
                  <span className="font-mono-tabular">
                    -{formatCompactTokens(snapshot.compaction.savedTokens)}
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={compacting}
                  onClick={() => void handleCompact()}
                  className="inline-flex h-[28px] flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] transition-colors hover:bg-[var(--dcc-hover)] disabled:opacity-50"
                >
                  {compacting ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Minimize2 size={12} />
                  )}
                  <span>{t('contextBudget.compactNow', 'Compact Context')}</span>
                </button>
                {onOpenMemory && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onOpenMemory();
                    }}
                    title="MEMORY.md"
                    className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[8px] px-2 text-[11px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                  >
                    <Sparkles size={11.5} />
                    <span>{t('contextBudget.memoryBtn', 'Memory')}</span>
                  </button>
                )}
              </div>

              {snapshot?.config && (
                <button
                  type="button"
                  onClick={() => void handleToggleAutoCompact()}
                  className="flex w-full items-center justify-between rounded-[8px] px-1.5 py-1 text-[10.5px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]"
                >
                  <span>
                    {t('contextBudget.autoCompact', {
                      pct: snapshot.config.autoCompactThreshold,
                      defaultValue: `Auto-compact at ${snapshot.config.autoCompactThreshold}%`,
                    })}
                  </span>
                  <span
                    className={`inline-flex h-4 w-4 items-center justify-center rounded ${
                      snapshot.config.autoCompactEnabled
                        ? 'bg-[#22c55e]/20 text-[#22c55e]'
                        : 'border border-[var(--dcc-border-strong)] text-transparent'
                    }`}
                  >
                    <Check size={10.5} />
                  </span>
                </button>
              )}

              {feedback && (
                <div className="rounded-[7px] bg-[var(--dcc-canvas)] px-2 py-1 text-[10.5px] text-[var(--dcc-secondary)]">
                  {feedback}
                </div>
              )}
            </div>
          )}

          {/* Optional Rate-Limit Quota Bars (native + external feed) */}
          {limits.length > 0 && (
            <div className="mt-2 space-y-1.5 border-t border-[var(--dcc-divider)] pt-2">
              <div className="text-[10px] font-medium uppercase tracking-wide text-[var(--dcc-muted)]">
                {t('contextBudget.rateLimits', 'Quota')}
              </div>
              {limits.slice(0, 3).map((lim) => {
                const used = Math.round(lim.usedPercent);
                return (
                  <div key={lim.label} className="space-y-0.5">
                    <div className="flex items-center justify-between text-[10.5px]">
                      <span className="truncate text-[var(--dcc-secondary)]">{lim.label}</span>
                      <span className="font-mono-tabular text-[var(--dcc-muted)]">{used}%</span>
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--dcc-hover)]">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.min(100, Math.max(2, used))}%`,
                          backgroundColor:
                            used >= 95 ? '#ef4444' : used >= 80 ? '#f59e0b' : 'var(--dcc-muted)',
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
      </AnchoredPopover>
    </div>
  );
});
