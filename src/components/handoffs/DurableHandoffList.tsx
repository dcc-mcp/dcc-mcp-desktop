/**
 * Durable Handoff State strip for main conversation and subagent activity views (#105).
 *
 * Shows delegated work and read-only cross-host assistant handoffs with target, explicit
 * lifecycle status (`delivered_to_inbox` vs `completed` vs `expired`/`revoked`), result
 * reference, and expandable transition audit trail.
 */

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { QuestionSparkGlyph } from '../ui/choiceIcons';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Inbox,
  Loader2,
  Lock,
  RefreshCw,
  ShieldOff,
  XCircle,
} from 'lucide-react';
import {
  fetchDurableHandoffs,
  isHandoffDeliveredOnly,
  isHandoffGrantInvalid,
  type DurableHandoffRecord,
  type HandoffStatus,
} from '../../api/handoffClient';

interface DurableHandoffListProps {
  sessionId?: string | null;
  includeCrossHost?: boolean;
  compact?: boolean;
  onOpenSubagentResult?: (record: DurableHandoffRecord) => void;
  onCopySnapshotDigest?: (digest: string) => void;
}

function statusMeta(
  status: HandoffStatus,
  t: (key: string, fallback: string) => string,
): { label: string; colorClass: string; Icon: typeof Inbox } {
  switch (status) {
    case 'delivered_to_inbox':
      return {
        label: t('handoffs.status.deliveredToInbox', 'Delivered to inbox · awaiting target'),
        colorClass: 'text-[var(--dcc-deferred)]',
        Icon: Inbox,
      };
    case 'queued':
      return {
        label: t('handoffs.status.queued', 'Queued'),
        colorClass: 'text-[var(--dcc-muted)]',
        Icon: Clock,
      };
    case 'running':
      return {
        label: t('handoffs.status.running', 'Running'),
        colorClass: 'text-[var(--dcc-running)]',
        Icon: Loader2,
      };
    case 'waiting_for_input':
      return {
        label: t('handoffs.status.waitingForInput', 'Waiting for input'),
        colorClass: 'text-[var(--dcc-deferred)]',
        Icon: QuestionSparkGlyph,
      };
    case 'completed':
      return {
        label: t('handoffs.status.completed', 'Completed by target'),
        colorClass: 'text-[var(--dcc-connected)]',
        Icon: CheckCircle2,
      };
    case 'expired':
      return {
        label: t('handoffs.status.expired', 'Grant expired'),
        colorClass: 'text-[var(--dcc-failed)]',
        Icon: AlertTriangle,
      };
    case 'revoked':
      return {
        label: t('handoffs.status.revoked', 'Grant revoked'),
        colorClass: 'text-[var(--dcc-failed)]',
        Icon: ShieldOff,
      };
    case 'cancelled':
      return {
        label: t('handoffs.status.cancelled', 'Cancelled'),
        colorClass: 'text-[var(--dcc-muted)]',
        Icon: Ban,
      };
    case 'failed':
    default:
      return {
        label: t('handoffs.status.failed', 'Failed'),
        colorClass: 'text-[var(--dcc-failed)]',
        Icon: XCircle,
      };
  }
}

export function DurableHandoffList({
  sessionId,
  includeCrossHost = true,
  compact = false,
  onOpenSubagentResult,
  onCopySnapshotDigest,
}: DurableHandoffListProps) {
  const { t } = useTranslation();
  const [records, setRecords] = useState<DurableHandoffRecord[]>([]);
  const [expanded, setExpanded] = useState(!compact);
  const [openAuditId, setOpenAuditId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const items = await fetchDurableHandoffs(sessionId, { includeCrossHost, limit: 20 });
        setRecords((prev) => (prev.length === 0 && items.length === 0 ? prev : items));
      } finally {
        if (!silent) setRefreshing(false);
      }
    },
    [includeCrossHost, sessionId],
  );

  useEffect(() => {
    let active = true;
    const sync = async () => {
      const items = await fetchDurableHandoffs(sessionId, { includeCrossHost, limit: 20 });
      if (!active) return;
      setRecords((prev) => (prev.length === 0 && items.length === 0 ? prev : items));
    };
    void sync();
    const id = window.setInterval(() => {
      void sync();
    }, 6000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [includeCrossHost, sessionId]);

  if (records.length === 0) return null;

  const activeCount = records.filter(
    (r) =>
      r.status === 'queued' ||
      r.status === 'delivered_to_inbox' ||
      r.status === 'running' ||
      r.status === 'waiting_for_input',
  ).length;

  return (
    <section
      data-testid="durable-handoff-strip"
      aria-label={t('handoffs.sectionAria', 'Delegated and cross-host handoff status')}
      className="rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2 text-[12px]"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex min-w-0 items-center gap-1.5 text-left font-medium text-[var(--dcc-text)] hover:text-[var(--dcc-link)]"
        >
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <span className="truncate">
            {t('handoffs.heading', 'Handoffs & Delegated Work')}
          </span>
          <span className="rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-1.5 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
            {records.length}
          </span>
          {activeCount > 0 && (
            <span className="rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-elevated)] px-1.5 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-running)]">
              {t('handoffs.activeCount', '{{count}} active', { count: activeCount })}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => void load(false)}
          aria-label={t('handoffs.refresh', 'Refresh handoff status')}
          title={t('handoffs.refresh', 'Refresh handoff status')}
          className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[7px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
        </button>
      </div>

      {expanded && (
        <ul className="mt-2 space-y-1.5 border-t border-[var(--dcc-divider)] pt-2">
          {records.map((rec) => {
            const meta = statusMeta(rec.status, t);
            const StatusIcon = meta.Icon;
            const auditOpen = openAuditId === rec.handoffId;
            const deliveredOnly = isHandoffDeliveredOnly(rec);
            const grantInvalid = isHandoffGrantInvalid(rec);

            return (
              <li
                key={rec.handoffId}
                data-testid={`handoff-row-${rec.handoffId}`}
                data-handoff-status={rec.status}
                className="rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <StatusIcon
                      size={13}
                      className={`shrink-0 ${meta.colorClass} ${rec.status === 'running' ? 'animate-spin' : ''}`}
                    />
                    <span className="truncate font-medium text-[var(--dcc-text)]">
                      {rec.targetLabel}
                    </span>
                    {rec.kind === 'cross_host' && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-1.5 py-0.5 text-[10px] text-[var(--dcc-secondary)]">
                        <Lock size={9.5} />
                        {t('handoffs.readOnlyRef', 'Read-only ref')}
                      </span>
                    )}
                    <span className={`shrink-0 text-[11px] font-medium ${meta.colorClass}`}>
                      {meta.label}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {rec.resultRef?.kind === 'subagent_session' &&
                      rec.resultRef.sessionId &&
                      onOpenSubagentResult && (
                        <button
                          type="button"
                          onClick={() => onOpenSubagentResult(rec)}
                          className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[11px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                        >
                          <ExternalLink size={11} />
                          {t('handoffs.openResult', 'Result')}
                        </button>
                      )}
                    {rec.resultRef?.kind === 'handoff_snapshot' && rec.sha256 && (
                      <button
                        type="button"
                        onClick={() => onCopySnapshotDigest?.(rec.sha256!)}
                        title={t('handoffs.copyDigestTitle', 'Copy read-only snapshot SHA-256')}
                        className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                      >
                        sha256:{rec.sha256.slice(0, 8)}
                      </button>
                    )}
                    {rec.auditTrail.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setOpenAuditId((prev) => (prev === rec.handoffId ? null : rec.handoffId))
                        }
                        className="rounded-[7px] px-1.5 py-0.5 text-[10.5px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                      >
                        {auditOpen
                          ? t('handoffs.hideHistory', 'Hide trace')
                          : t('handoffs.showHistory', 'Trace ({{count}})', {
                              count: rec.auditTrail.length,
                            })}
                      </button>
                    )}
                  </div>
                </div>

                {(rec.summary || rec.detail) && (
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--dcc-secondary)]">
                    {rec.sourceLabel && (
                      <span className="inline-flex items-center gap-1 text-[var(--dcc-muted)]">
                        <span>{rec.sourceLabel}</span>
                        <ArrowRight size={10} />
                      </span>
                    )}
                    <span className="truncate">{rec.summary || rec.detail}</span>
                  </div>
                )}

                {deliveredOnly && (
                  <p className="mt-1 text-[10.5px] text-[var(--dcc-muted)]">
                    {t(
                      'handoffs.deliveredNotExecutedHint',
                      'Inbox delivery receipt only — target host has not executed or modified its scene.',
                    )}
                  </p>
                )}

                {grantInvalid && (
                  <p className="mt-1 text-[10.5px] text-[var(--dcc-failed)]">
                    {t(
                      'handoffs.grantInvalidHint',
                      'Backing instance grant expired or was revoked before target completion.',
                    )}
                  </p>
                )}

                {auditOpen && rec.auditTrail.length > 0 && (
                  <ol className="mt-2 space-y-1 border-t border-[var(--dcc-divider)] pt-1.5 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                    {rec.auditTrail.map((entry, idx) => (
                      <li key={`${entry.at}-${idx}`} className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[var(--dcc-secondary)]">
                          {entry.fromStatus ? `${entry.fromStatus} -> ${entry.toStatus}` : entry.toStatus}
                        </span>
                        <span>· {entry.reason}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
