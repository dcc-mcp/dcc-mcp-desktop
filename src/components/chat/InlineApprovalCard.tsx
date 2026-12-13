import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { AgentApprovalCard } from '@auroraview/agent-ui';
import { Check, Loader2, X } from 'lucide-react';
import type { CueMeshApprovalOption, CueMeshPendingApproval } from '../../api/cuemeshClient';

export interface InlineApprovalCardProps {
  approval: CueMeshPendingApproval;
  resolving?: boolean;
  onDecide: (runId: string, approvalId: string, optionId: string) => void;
}

function resolveOptionLabel(
  opt: CueMeshApprovalOption,
  t: (key: string, fallback: string) => string,
): string {
  const id = opt.id.toLowerCase();
  if (id === 'accept' || opt.kind === 'allow_once') {
    return opt.label || t('approval.allowOnce', 'Allow once');
  }
  if (id === 'acceptforsession' || id === 'session' || opt.kind === 'allow_always') {
    return opt.label || t('approval.allowSession', 'Allow for session');
  }
  if (id === 'decline' || id === 'cancel' || opt.kind === 'reject_once') {
    return opt.label || t('approval.decline', 'Decline');
  }
  return opt.label;
}

function isDenyOption(opt: CueMeshApprovalOption): boolean {
  const id = opt.id.toLowerCase();
  return id === 'decline' || id === 'cancel' || id === 'deny' || opt.kind === 'reject_once';
}

function isPrimaryAllowOption(opt: CueMeshApprovalOption, index: number): boolean {
  if (isDenyOption(opt)) return false;
  const id = opt.id.toLowerCase();
  return id === 'accept' || id === 'turn' || opt.kind === 'allow_once' || index === 0;
}

export const InlineApprovalCard = memo(function InlineApprovalCard({
  approval,
  resolving = false,
  onDecide,
}: InlineApprovalCardProps) {
  const { t } = useTranslation();

  return (
    <div data-testid="inline-approval-card" data-approval-id={approval.approval_id}>
      <AgentApprovalCard
        approval={{
          id: approval.approval_id,
          title: t('approval.title', 'Permission Required'),
          description: t(
            'approval.subtitle',
            'The agent paused to ask for your confirmation before continuing.',
          ),
          status: 'pending',
        }}
        submitting={resolving}
        labels={{
          pending: t('approval.pendingBadge', 'Needs approval'),
          submitting: t('approval.submitting', 'Submitting…'),
        }}
        className="space-y-3 rounded-[14px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-4"
        actions={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 text-[11px] text-[var(--dcc-muted)]">
              {t('approval.voiceHint', 'Click an option below or confirm by voice.')}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {approval.options.map((opt, idx) => {
                const deny = isDenyOption(opt);
                const primary = isPrimaryAllowOption(opt, idx);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={resolving}
                    data-testid={`approval-option-${opt.id}`}
                    onClick={() => onDecide(approval.run_id, approval.approval_id, opt.id)}
                    className={`inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium transition-opacity disabled:opacity-50 ${
                      primary
                        ? 'bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)] hover:opacity-90'
                        : deny
                          ? 'border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]'
                          : 'border border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)] hover:opacity-90'
                    }`}
                  >
                    {resolving ? (
                      <Loader2 size={12} className="shrink-0 animate-spin" />
                    ) : deny ? (
                      <X size={12} className="shrink-0" />
                    ) : (
                      <Check size={12} className="shrink-0" />
                    )}
                    <span>{resolveOptionLabel(opt, t)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        }
      >
        <div className="space-y-1.5 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2.5">
          <div className="break-words font-mono-tabular text-[12px] font-medium text-[var(--dcc-text)]">
            {approval.title}
          </div>
          {approval.detail && (
            <div className="break-words font-mono-tabular text-[11.5px] leading-[1.45] text-[var(--dcc-secondary)]">
              {approval.detail}
            </div>
          )}
        </div>
      </AgentApprovalCard>
    </div>
  );
});
