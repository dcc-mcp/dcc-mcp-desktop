import { memo, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy, Infinity as InfinityIcon, Loader2, Minimize2, Zap } from 'lucide-react';
import {
  compactSessionNow,
  fetchSessionUsage,
  formatCompactTokens,
  type RateLimitWindow,
  type SessionUsageResponse,
} from '../api/contextBudgetClient';
import { isDraftThreadId } from '../lib/threadLifecycle';

interface ComposerStatusTrayProps {
  open: boolean;
  sessionId?: string | null;
  memoryLines?: number;
  isRunning?: boolean;
  fastMode: boolean;
  persistentMode: boolean;
  persistentAvailable?: boolean;
  onClose: () => void;
  onToggleFast: () => void;
  onTogglePersistent: () => void;
  onCompacted?: (savedTokens: number) => void;
}

function formatResetTimestamp(epochSeconds: number | undefined, locale: string): string {
  if (!epochSeconds || !Number.isFinite(epochSeconds)) return '';
  const ms = epochSeconds > 1e12 ? epochSeconds : epochSeconds * 1000;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(locale || 'zh-CN', {
      month: 'short',
      day: 'numeric',
    }).format(date);
  } catch {
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }
}

function formatWindowUpper(count?: number | null): string {
  if (!count || count <= 0) return '200K';
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  return `${Math.round(count / 1_000)}K`;
}

/**
 * Docked inline Status Card rendered directly above the composer (toggled by `/status`
 * or the composer context ring). Displays live session ID, remaining context budget,
 * weekly / window rate-limit progress bars, and quick toggles for Fast & Persistent modes.
 */
export const ComposerStatusTray = memo(function ComposerStatusTray({
  open,
  sessionId,
  memoryLines = 0,
  isRunning = false,
  fastMode,
  persistentMode,
  persistentAvailable = false,
  onClose,
  onToggleFast,
  onTogglePersistent,
  onCompacted,
}: ComposerStatusTrayProps) {
  const { t, i18n } = useTranslation();
  const [snapshot, setSnapshot] = useState<SessionUsageResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [compacting, setCompacting] = useState(false);

  const isRealSession = Boolean(sessionId && !isDraftThreadId(sessionId));

  const refresh = useCallback(async () => {
    if (!sessionId || isDraftThreadId(sessionId)) {
      setSnapshot(null);
      return;
    }
    const next = await fetchSessionUsage(sessionId);
    if (next) setSnapshot(next);
  }, [sessionId]);

  useEffect(() => {
    if (!open) return undefined;
    void refresh();
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, refresh, onClose, isRunning]);

  if (!open) return null;

  const usage = snapshot?.usage;
  const hasRealBudget =
    typeof usage?.contextWindow === 'number' && usage.contextWindow > 0;
  const contextUsed = hasRealBudget ? Math.max(0, usage?.contextUsed ?? 0) : 0;
  const contextWindow = hasRealBudget ? usage!.contextWindow! : 0;
  const usedPct = hasRealBudget
    ? Math.max(
        0,
        Math.min(
          100,
          usage?.usedPercent ?? Math.round((contextUsed / Math.max(1, contextWindow)) * 100),
        ),
      )
    : 0;
  const remainingContextPct = Math.max(0, 100 - usedPct);

  const rawLimits: RateLimitWindow[] = snapshot?.rateLimits?.limits ?? [];

  const handleCopySessionId = async () => {
    if (!sessionId) return;
    await navigator.clipboard?.writeText(sessionId).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleCompact = async () => {
    if (!sessionId || !isRealSession || compacting) return;
    setCompacting(true);
    try {
      const res = await compactSessionNow(sessionId, { mode: 'managed' });
      setSnapshot((prev) =>
        prev ? { ...prev, usage: res.usage, compaction: res.compaction } : prev,
      );
      onCompacted?.(res.compaction.savedTokens);
    } catch {
      // Surface gracefully via toast in parent if needed.
    } finally {
      setCompacting(false);
    }
  };

  return (
    <section
      data-testid="composer-status-tray"
      aria-label={t('guidance.slash.statusCardTitle')}
      className="mx-2.5 -mb-2.5 rounded-t-[15px] border border-b-0 border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] px-4 pb-5 pt-3 text-[12.5px] text-[var(--dcc-text)]"
    >
      {/* Header Row */}
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-[var(--dcc-muted)]">
          {t('guidance.slash.statusCardTitle')}
        </span>
        <button
          type="button"
          data-testid="composer-status-close"
          onClick={onClose}
          className="rounded-md px-1.5 py-0.5 text-[12.5px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          {t('guidance.common.close')}
        </button>
      </div>

      {/* Key-Value Status Rows */}
      <div className="space-y-2.5">
        {/* Session / Chat ID */}
        <div className="grid grid-cols-[84px_minmax(0,1fr)] items-center gap-3">
          <span className="truncate text-[var(--dcc-muted)]">
            {t('guidance.slash.sessionLabel')}
          </span>
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              data-testid="composer-status-session-id"
              title={sessionId || ''}
              className="min-w-0 truncate font-mono-tabular text-[12.5px] font-medium text-[var(--dcc-text)]"
            >
              {isRealSession ? sessionId : t('guidance.slash.draftSession')}
            </span>
            {isRealSession && (
              <button
                type="button"
                onClick={() => void handleCopySessionId()}
                title={t('guidance.slash.copySessionId')}
                aria-label={t('guidance.slash.copySessionId')}
                className="grid h-5 w-5 shrink-0 place-items-center rounded text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                {copied ? (
                  <Check size={11.5} className="text-[var(--dcc-connected)]" />
                ) : (
                  <Copy size={11.5} />
                )}
              </button>
            )}
          </div>
        </div>

        {/* Context Budget */}
        <div className="grid grid-cols-[84px_minmax(0,1fr)] items-center gap-3">
          <span className="truncate text-[var(--dcc-muted)]">
            {t('guidance.slash.contextLabel')}
          </span>
          <div className="min-w-0 truncate font-mono-tabular text-[12.5px] text-[var(--dcc-text)]">
            {hasRealBudget
              ? t('guidance.slash.contextRemaining', {
                  pct: remainingContextPct,
                  used: contextUsed.toLocaleString(),
                  total: formatWindowUpper(contextWindow),
                })
              : t('guidance.slash.contextFallback', { lines: memoryLines })}
          </div>
        </div>

        {/* Rate Limit Windows (Weekly / 5h / Provider Quotas) */}
        {rawLimits.length > 0 ? (
          rawLimits.slice(0, 2).map((lim) => {
            const remPct = Math.max(0, Math.min(100, Math.round(100 - lim.usedPercent)));
            const resetStr = formatResetTimestamp(lim.resetsAt, i18n.language);
            return (
              <div
                key={lim.label}
                className="grid grid-cols-[84px_minmax(0,1fr)] items-start gap-3"
              >
                <span className="truncate pt-0.5 text-[var(--dcc-muted)]">{lim.label}:</span>
                <div className="min-w-0 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="truncate text-[var(--dcc-muted)]">
                      {resetStr
                        ? t('guidance.slash.resetAt', { date: resetStr })
                        : lim.detail || t('guidance.slash.quotaActiveWindow')}
                    </span>
                    <span className="shrink-0 font-mono-tabular text-[var(--dcc-secondary)]">
                      {t('guidance.slash.remainingPct', { pct: remPct })}
                    </span>
                  </div>
                  <div className="h-[6px] w-full overflow-hidden rounded-full bg-[var(--dcc-hover)]">
                    <div
                      className="h-full rounded-full bg-[var(--dcc-text)] transition-all duration-300"
                      style={{ width: `${Math.max(2, remPct)}%` }}
                    />
                  </div>
                </div>
              </div>
            );
          })
        ) : (
          <div className="grid grid-cols-[84px_minmax(0,1fr)] items-start gap-3">
            <span className="truncate pt-0.5 text-[var(--dcc-muted)]">
              {t('guidance.slash.weeklyLimitLabel')}
            </span>
            <div className="min-w-0 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="truncate text-[var(--dcc-muted)]">
                  {t('guidance.slash.rateLimitIdleHint')}
                </span>
                <span className="shrink-0 font-mono-tabular text-[var(--dcc-secondary)]">
                  {t('guidance.slash.remainingPct', { pct: 100 })}
                </span>
              </div>
              <div className="h-[6px] w-full overflow-hidden rounded-full bg-[var(--dcc-hover)]">
                <div
                  className="h-full rounded-full bg-[var(--dcc-text)] opacity-85 transition-all duration-300"
                  style={{ width: '100%' }}
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Compact Execution Mode & Compaction Strip */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--dcc-divider)] pt-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="status-tray-fast-toggle"
            aria-pressed={fastMode}
            onClick={onToggleFast}
            className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-[11px] font-medium transition-colors ${
              fastMode
                ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <Zap size={11} className={fastMode ? 'text-[var(--dcc-warning)]' : ''} />
            <span>
              {fastMode ? t('guidance.slash.fastActiveChip') : t('guidance.slash.fastTitle')}
            </span>
          </button>

          <button
            type="button"
            data-testid="status-tray-persistent-toggle"
            aria-pressed={persistentAvailable && persistentMode}
            disabled={!persistentAvailable && !persistentMode}
            onClick={onTogglePersistent}
            className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-[11px] font-medium transition-colors ${
              persistentMode
                ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <InfinityIcon size={12} className={persistentMode ? 'text-[var(--dcc-link)]' : ''} />
            <span>
              {persistentMode
                ? t('guidance.slash.persistentActiveChip')
                : t('guidance.slash.persistentTitle')}
            </span>
          </button>
        </div>

        {isRealSession && (
          <button
            type="button"
            disabled={compacting}
            onClick={() => void handleCompact()}
            className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2.5 text-[11px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] disabled:opacity-50"
          >
            {compacting ? <Loader2 size={11} className="animate-spin" /> : <Minimize2 size={11} />}
            <span>
              {snapshot?.compaction
                ? `${t('guidance.slash.compactTitle')} (-${formatCompactTokens(snapshot.compaction.savedTokens)})`
                : t('guidance.slash.compactTitle')}
            </span>
          </button>
        )}
      </div>
    </section>
  );
});
