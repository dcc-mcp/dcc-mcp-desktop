import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Loader2, ShieldAlert, X } from 'lucide-react';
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
    <section
      data-testid="inline-approval-card"
      data-approval-id={approval.approval_id}
      className="space-y-3 rounded-[14px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-4"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 grid h-[28px] w-[28px] shrink-0 place-items-center rounded-[8px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]">
          <ShieldAlert size={14} />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="min-w-0 truncate text-[13px] font-semibold text-[var(--dcc-text)]">
              {t('approval.title', 'Permission Required')}
            </h3>
            <span className="shrink-0 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
              {t('approval.pendingBadge', 'Needs approval')}
            </span>
          </div>
          <p className="text-[12px] text-[var(--dcc-muted)]">
            {t(
              'approval.subtitle',
              'The agent paused to ask for your confirmation before continuing.',
            )}
          </p>
        </div>
      </div>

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

      <div className="flex flex-wrap items-center justify-between gap-2">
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
    </section>
  );
});
