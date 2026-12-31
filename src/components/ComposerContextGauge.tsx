import { AgentUsageRing } from '@auroraview/agent-ui/usage-meter';
import { useTranslation } from 'react-i18next';
import { formatCompactTokens, type SessionUsageState } from '../api/contextBudgetClient';

interface ComposerContextGaugeProps {
  usage?: SessionUsageState;
  memoryLines?: number;
  memoryPct?: number;
  open: boolean;
  onToggle: () => void;
}

/** Keep the context button and /status on the same snapshot, including after compaction. */
export function ComposerContextGauge({
  usage, memoryLines = 0, memoryPct = 8, open, onToggle,
}: ComposerContextGaugeProps) {
  const { t } = useTranslation();
  const total = usage?.contextWindow ?? 0;
  const used = Math.max(0, usage?.contextUsed ?? 0);
  const hasBudget = Number.isFinite(total) && total > 0;
  const percentage = hasBudget ? usage?.usedPercent ?? (100 * used / total) : memoryPct;
  const pct = Number.isFinite(percentage) ? Math.round(Math.max(0, Math.min(100, percentage))) : 0;
  const color = pct >= 90 ? 'var(--dcc-danger)' : pct >= 80 ? 'var(--dcc-deferred)' : 'currentColor';
  const label = hasBudget
    ? `${t('contextBudget.title')}: ${formatCompactTokens(used)} / ${formatCompactTokens(total)} (${pct}%)`
    : `${t('contextBudget.memoryFallback')}: ${memoryLines}/200 (${pct}%)`;

  return (
    <button
      type="button"
      data-testid="composer-context-ring-btn"
      aria-pressed={open}
      aria-label={label}
      title={label}
      onClick={onToggle}
      className={`inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-1.5 text-[10.5px] transition-colors ${
        open ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
          : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
      }`}
    >
      <span aria-hidden="true" className="inline-flex">
        <AgentUsageRing size={18} strokeWidth={1.9}
          items={[{ id: 'context', label, percent: pct, color }]} />
      </span>
      {hasBudget && <span className="font-mono-tabular font-medium" style={{ color }}>{pct}%</span>}
    </button>
  );
}
