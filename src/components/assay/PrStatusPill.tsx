import {
  AlertTriangle,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Loader2,
  MessageSquareWarning,
  XCircle,
} from 'lucide-react';
import type { AssayPrState } from '../../types/assay';

export interface PrStateVisualSpec {
  label: string;
  shortLabel: string;
  badgeClass: string;
  dotClass: string;
}

export function getPrStateVisual(
  state: AssayPrState,
  unresolvedThreads = 0,
): PrStateVisualSpec {
  switch (state) {
    case 'open_ready':
      return {
        label: 'Open · Ready',
        shortLabel: 'Ready',
        badgeClass:
          'border-[var(--dcc-pr-ready-border)] bg-[var(--dcc-pr-ready-bg)] text-[var(--dcc-pr-ready-fg)]',
        dotClass: 'bg-[var(--dcc-pr-ready)]',
      };
    case 'merged':
      return {
        label: 'Merged',
        shortLabel: 'Merged',
        badgeClass:
          'border-[var(--dcc-pr-merged-border)] bg-[var(--dcc-pr-merged-bg)] text-[var(--dcc-pr-merged-fg)]',
        dotClass: 'bg-[var(--dcc-pr-merged)]',
      };
    case 'ci_running':
      return {
        label: 'CI Running',
        shortLabel: 'CI',
        badgeClass:
          'border-[var(--dcc-pr-warn-border)] bg-[var(--dcc-pr-warn-bg)] text-[var(--dcc-pr-warn-fg)]',
        dotClass: 'bg-[var(--dcc-pr-warn)]',
      };
    case 'ci_failed':
      return {
        label: 'CI Failed',
        shortLabel: 'Failed',
        badgeClass:
          'border-[var(--dcc-pr-error-border)] bg-[var(--dcc-pr-error-bg)] text-[var(--dcc-pr-error-fg)]',
        dotClass: 'bg-[var(--dcc-pr-error)]',
      };
    case 'conflicting':
      return {
        label: 'Conflict',
        shortLabel: 'Conflict',
        badgeClass:
          'border-[var(--dcc-pr-error-border)] bg-[var(--dcc-pr-error-bg)] text-[var(--dcc-pr-error-fg)]',
        dotClass: 'bg-[var(--dcc-pr-error)]',
      };
    case 'needs_thread_fix':
      return {
        label: unresolvedThreads > 0 ? `Threads (${unresolvedThreads})` : 'Needs Review Fix',
        shortLabel: unresolvedThreads > 0 ? `${unresolvedThreads} Thd` : 'Threads',
        badgeClass:
          'border-[var(--dcc-pr-thread-border)] bg-[var(--dcc-pr-thread-bg)] text-[var(--dcc-pr-thread-fg)]',
        dotClass: 'bg-[var(--dcc-pr-thread)]',
      };
    case 'draft':
      return {
        label: 'Draft',
        shortLabel: 'Draft',
        badgeClass:
          'border-[var(--dcc-divider)] bg-[var(--dcc-hover)] text-[var(--dcc-muted)]',
        dotClass: 'bg-[var(--dcc-muted)]',
      };
    case 'closed':
    default:
      return {
        label: 'Closed',
        shortLabel: 'Closed',
        badgeClass:
          'border-[var(--dcc-divider)] bg-[var(--dcc-hover)] text-[var(--dcc-muted)]',
        dotClass: 'bg-[var(--dcc-muted)]',
      };
  }
}

export function PrStatusIcon({
  state,
  size = 13,
}: {
  state: AssayPrState;
  size?: number;
}) {
  switch (state) {
    case 'open_ready':
      return <GitPullRequest size={size} className="shrink-0" />;
    case 'merged':
      return <GitMerge size={size} className="shrink-0" />;
    case 'ci_running':
      return <Loader2 size={size} className="shrink-0 animate-spin" />;
    case 'ci_failed':
      return <XCircle size={size} className="shrink-0" />;
    case 'conflicting':
      return <AlertTriangle size={size} className="shrink-0" />;
    case 'needs_thread_fix':
      return <MessageSquareWarning size={size} className="shrink-0" />;
    case 'draft':
      return <GitPullRequestDraft size={size} className="shrink-0" />;
    case 'closed':
    default:
      return <GitPullRequestClosed size={size} className="shrink-0" />;
  }
}

export function PrStatusPill({
  state,
  unresolvedThreads = 0,
  compact = false,
  justMerged = false,
  className = '',
}: {
  state: AssayPrState;
  unresolvedThreads?: number;
  compact?: boolean;
  justMerged?: boolean;
  className?: string;
}) {
  const spec = getPrStateVisual(state, unresolvedThreads);
  return (
    <span
      data-pr-state={state}
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border font-medium transition-all duration-500 ${
        compact ? 'px-2 py-[1px] text-[10.5px]' : 'px-2.5 py-[2.5px] text-[11px]'
      } ${spec.badgeClass} ${justMerged ? 'dcc-pr-merge-burst' : ''} ${className}`}
    >
      <PrStatusIcon state={state} size={compact ? 11 : 12.5} />
      <span>{compact ? spec.shortLabel : spec.label}</span>
    </span>
  );
}
