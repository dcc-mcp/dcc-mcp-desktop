import { memo, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Loader2, X } from 'lucide-react';
import type { CueMeshApprovalOption, CueMeshPendingApproval } from '../../api/cuemeshClient';
import {
  isNativeCommandApprovalContext,
  isPersistentGrantOption,
  isRejectApprovalOption,
  approvalDirectoryLabel,
  nativeSessionOption,
  oneTimeApprovalLabel,
  resolveApprovalDescription,
} from '../../lib/approvalDescription';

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
  if (opt.id === 'allowCommandForSession') return t('approval.allowCommandSession', 'Allow this command for this session');
  if (id === 'accept' || opt.kind === 'allow_once') {
    return oneTimeApprovalLabel(opt, t) || t('approval.allowOnce', 'Allow once');
  }
  if (id === 'acceptforsession' || id === 'session' || opt.kind === 'allow_always') {
    if (id === 'acceptforsession') return t('approval.allowSession', 'Allow for session');
    return opt.label || t('approval.allowSession', 'Allow for session');
  }
  if (id === 'decline' || id === 'cancel' || opt.kind === 'reject_once') {
    return oneTimeApprovalLabel(opt, t) || t('approval.decline', 'Decline');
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
  const titleId = useId();
  const descriptionId = useId();
  const isNativeCommand = isNativeCommandApprovalContext({
    title: approval.title,
    detail: approval.detail,
    approvalKind: approval.approval_kind,
    commandExecution: approval.command_execution,
    t,
  });
  const description = resolveApprovalDescription({
    title: approval.title,
    detail: approval.detail,
    callId: approval.call_id,
    runId: approval.run_id,
    sessionId: approval.session_id,
    nativeCommandIdentified: approval.native_command_identified,
    approvalKind: approval.approval_kind,
    commandExecution: approval.command_execution,
    t,
  }, approval.options);
  const options = !description.identified && isNativeCommand
    ? approval.options.filter(isRejectApprovalOption)
    : description.identified && !isNativeCommand
      ? approval.options
      : approval.options.filter((opt) => !isPersistentGrantOption(opt) ||
        nativeSessionOption(approval.command_execution, description.identified, opt));

  const offersSession = isNativeCommand && options.some(opt =>
    nativeSessionOption(approval.command_execution, description.identified, opt));
  const directory = offersSession && approval.command_execution?.session_scope === 'cuemesh_command'
    ? approvalDirectoryLabel(approval.command_execution.cwd) : undefined;

  return (
    <article
      data-testid="inline-approval-card"
      data-approval-id={approval.approval_id}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-busy={resolving}
      className="space-y-3 rounded-[14px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-4"
    >
      <header className="flex items-center justify-between gap-2">
        <h3 id={titleId} className="min-w-0 break-words text-[13px] font-medium text-[var(--dcc-text)]">
          {t('approval.title', 'Permission Required')}
        </h3>
        <span role="status" className="shrink-0 text-[11px] text-[var(--dcc-muted)]">
          {t(resolving ? 'approval.submitting' : 'approval.pendingBadge', resolving ? 'Submitting…' : 'Needs approval')}
        </span>
      </header>
      <p id={descriptionId} className="text-[11.5px] text-[var(--dcc-secondary)]">
        {t('approval.subtitle', 'The agent paused to ask for your confirmation before continuing.')}
      </p>
      <div className="space-y-1.5 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2.5">
        <div className="break-words font-mono-tabular text-[12px] font-medium text-[var(--dcc-text)]">
          {description.title}
        </div>
        {description.detail && (
          <div className="whitespace-pre-line break-words font-mono-tabular text-[11.5px] leading-[1.45] text-[var(--dcc-secondary)]">
            {description.detail}
          </div>
        )}
        {directory && <div data-testid="approval-directory" className="break-words text-[11.5px] text-[var(--dcc-secondary)]">
          {t('approval.directory', 'Working directory')} · <bdi>{directory}</bdi>
        </div>}
        {!description.identified && (
          <div data-testid="approval-unidentified-hint" className="text-[11.5px] leading-[1.45] text-[var(--dcc-muted)]">
            {t('approval.unidentifiedHint', 'The runtime did not identify the requested operation or arguments. Review the runtime trace before allowing.')}
          </div>
        )}
      </div>
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 text-[11px] text-[var(--dcc-muted)]">
          {isNativeCommand
            ? offersSession
              ? approval.command_execution?.session_scope === 'cuemesh_command'
                ? t('approval.commandSessionHint', 'Only this exact command in this directory is remembered until permissions change or the engine reconnects.')
                : t('approval.sessionHint', 'Session approval expires when the engine reconnects or permissions change.')
              : t('approval.commandHint', 'Choose an option here, or stop the task.')
            : t('approval.voiceHint', 'Click an option below or confirm by voice.')}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {options.map((opt, idx) => {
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
    </article>
  );
});
