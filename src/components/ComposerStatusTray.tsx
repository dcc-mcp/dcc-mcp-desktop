import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { AgentComposerStatusTray } from '@auroraview/agent-ui/composer-status-tray';
import type { ComposerBudget } from '../hooks/useComposerBudget';

interface ComposerStatusTrayProps {
  open: boolean;
  budget: ComposerBudget;
  memoryLines?: number;
  fastMode: boolean;
  persistentMode: boolean;
  persistentAvailable?: boolean;
  onClose: () => void;
  onToggleFast: () => void;
  onTogglePersistent: () => void;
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

export const ComposerStatusTray = memo(function ComposerStatusTray({
  open, budget, memoryLines = 0, fastMode, persistentMode, persistentAvailable,
  onClose, onToggleFast, onTogglePersistent,
}: ComposerStatusTrayProps) {
  const { t, i18n } = useTranslation();
  if (!open) return null;
  const { sessionId: id, snapshot, compacting, compact } = budget;
  const usage = snapshot?.usage;
  return <AgentComposerStatusTray
    key={budget.scope} open sessionId={id} isDraftSession={!id}
    contextUsed={usage?.contextUsed} contextWindow={usage?.contextWindow}
    contextUsedPercent={usage?.usedPercent} savedTokens={snapshot?.compaction?.savedTokens}
    rateLimits={snapshot?.rateLimits?.limits?.map(limit => {
      const date = formatResetTimestamp(limit.resetsAt, i18n.language);
      return {
        label: limit.label, usedPercent: limit.usedPercent,
        resetLabel: date ? t('guidance.slash.resetAt', { date }) : undefined,
        detail: limit.detail || t('guidance.slash.quotaActiveWindow'),
      };
    })}
    fastMode={fastMode} persistentMode={persistentMode} compacting={compacting}
    onClose={onClose} onToggleFast={onToggleFast}
    onTogglePersistent={persistentAvailable || persistentMode ? onTogglePersistent : undefined}
    onCompact={compact}
    labels={{
      title: t('guidance.slash.statusCardTitle'), close: t('guidance.common.close'),
      sessionLabel: t('guidance.slash.sessionLabel'), draftSession: t('guidance.slash.draftSession'),
      copySessionId: t('guidance.slash.copySessionId'), copiedSessionId: t('guidance.common.copied'),
      contextLabel: t('guidance.slash.contextLabel'),
      formatContextRemaining: (pct, used, total) => t('guidance.slash.contextRemaining', { pct, used, total }),
      contextFallback: t('guidance.slash.contextFallback', { lines: memoryLines }),
      weeklyLimitLabel: t('guidance.slash.weeklyLimitLabel'),
      rateLimitIdleHint: t('guidance.slash.rateLimitIdleHint'),
      formatRemainingPct: pct => t('guidance.slash.remainingPct', { pct }),
      fastLabel: t('guidance.slash.fastTitle'), fastActiveLabel: t('guidance.slash.fastActiveChip'),
      persistentLabel: t('guidance.slash.persistentTitle'),
      persistentActiveLabel: t('guidance.slash.persistentActiveChip'),
      compactLabel: t('guidance.slash.compactTitle'),
    }}
  />;
});
