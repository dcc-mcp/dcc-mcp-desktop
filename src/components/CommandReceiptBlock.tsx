import { useState, type CSSProperties, type ReactNode } from 'react';
import {
  COMMAND_SUMMARY_MAX_CHARS,
  buildCommandDiagnosticPrompt,
  classifyCommandReceipt,
  foldCommandReceipts,
  formatCommandDuration,
  receiptKey,
  commandSummary,
  type CommandOutcome,
  type CommandReceipt,
  type ReceiptCapability,
  type ToolOutputRef,
} from '../lib/commandReceipts';

export interface CommandReceiptBlockProps {
  receipt: CommandReceipt;
  renderOutput?: (artifact: ToolOutputRef, receipt: CommandReceipt) => ReactNode;
  defaultExpanded?: boolean;
  onExpandLog?: (artifact: ToolOutputRef, receipt: CommandReceipt) => void;
  onDiagnose?: (receipt: CommandReceipt, prompt: string) => void;
  onRetry?: (receipt: CommandReceipt) => void;
}

export interface CommandReceiptListProps {
  receipts: readonly CommandReceipt[];
  retryAttempt?: number;
  renderOutput?: CommandReceiptBlockProps['renderOutput'];
  capability?: ReceiptCapability | null;
  onExpandLog?: (artifact: ToolOutputRef, receipt: CommandReceipt) => void;
  onDiagnose?: (receipt: CommandReceipt, prompt: string) => void;
  onRetry?: (receipt: CommandReceipt) => void;
}

function outcomeBadgeStyle(outcome: CommandOutcome): CSSProperties {
  switch (outcome) {
    case 'success':
      return {
        color: 'var(--dcc-pr-ready-fg)',
        backgroundColor: 'var(--dcc-pr-ready-bg)',
        borderColor: 'var(--dcc-pr-ready-border)',
      };
    case 'stderr_warning':
    case 'unknown':
      return {
        color: 'var(--dcc-pr-warn-fg)',
        backgroundColor: 'var(--dcc-pr-warn-bg)',
        borderColor: 'var(--dcc-pr-warn-border)',
      };
    case 'failed':
    case 'launch_failed':
    case 'timed_out':
      return {
        color: 'var(--dcc-pr-error-fg)',
        backgroundColor: 'var(--dcc-pr-error-bg)',
        borderColor: 'var(--dcc-pr-error-border)',
      };
    case 'running':
      return {
        color: 'var(--dcc-link)',
        backgroundColor: 'var(--dcc-hover)',
        borderColor: 'var(--dcc-border-strong)',
      };
    case 'queued':
    case 'cancelled':
    case 'unsupported':
      return {
        color: 'var(--dcc-muted)',
        backgroundColor: 'var(--dcc-elevated)',
        borderColor: 'var(--dcc-divider)',
      };
  }
}

export function CommandReceiptBlock({
  receipt,
  renderOutput,
  defaultExpanded = false,
  onExpandLog,
  onDiagnose,
  onRetry,
}: CommandReceiptBlockProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const classification = classifyCommandReceipt(receipt);
  const artifact = (onExpandLog || renderOutput) && !receipt.log_artifact_unavailable &&
    receipt.log_artifact?.run_id === receipt.run_id ? receipt.log_artifact : undefined;
  const summary = commandSummary(receipt.output_summary, receipt.log_artifact);
  const hasSummary = !!summary?.text;
  const hasDetails = hasSummary || Boolean(artifact) || receipt.log_artifact_unavailable === true;
  const canDiagnose = !!onDiagnose && classification.canDiagnose;
  const canRetry = !!onRetry && classification.canRetry && !classification.localFallback;

  const handleToggleExpand = () => {
    const next = !expanded;
    setExpanded(next);
    if (next && artifact && onExpandLog) {
      onExpandLog(artifact, receipt);
    }
  };

  const handleDiagnose = () => {
    if (!onDiagnose) return;
    onDiagnose(receipt, buildCommandDiagnosticPrompt(receipt));
  };

  const handleRetry = () => {
    if (!onRetry) return;
    onRetry(receipt);
  };

  return (
    <article
      data-testid="command-receipt-block"
      data-command-id={receipt.command_id}
      data-attempt={receipt.attempt}
      data-outcome={classification.outcome}
      className="min-w-0 rounded-lg border p-3 [overflow-wrap:anywhere]"
      style={{
        backgroundColor: 'var(--dcc-card)',
        borderColor: 'var(--dcc-card-border)',
        color: 'var(--dcc-text)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-auto items-center gap-2">
          <span
            className="min-w-0 truncate rounded border px-1.5 py-0.5 font-mono text-xs font-medium"
            title={classification.label}
            style={outcomeBadgeStyle(classification.outcome)}
          >
            {classification.label}
          </span>
          <span
            className="min-w-0 truncate font-mono text-[12px] font-medium"
            title={receipt.title || receipt.command_id}
          >
            {receipt.title || receipt.command_id}
          </span>
          {classification.localFallback && (
            <span
              data-testid="local-fallback-badge"
              className="shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 font-mono text-[10px]"
              style={{
                color: 'var(--dcc-pr-warn-fg)',
                backgroundColor: 'var(--dcc-pr-warn-bg)',
                borderColor: 'var(--dcc-pr-warn-border)',
              }}
            >
              local_fallback
            </span>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-2">
          {hasDetails && (
            <button
              type="button"
              onClick={handleToggleExpand}
              className="min-h-11 shrink-0 whitespace-nowrap rounded border px-2 py-1 text-xs font-medium"
              style={{
                backgroundColor: 'var(--dcc-elevated)',
                borderColor: 'var(--dcc-divider)',
                color: 'var(--dcc-secondary)',
              }}
              aria-expanded={expanded}
            >
              {expanded ? 'Hide log' : artifact ? 'Expand log' : 'Show output'}
            </button>
          )}
          {(canDiagnose || canRetry) && (
            <details>
              <summary aria-label="Command actions"
                className="flex min-h-11 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded border border-[var(--dcc-divider)] px-3 text-xs">
                Agent •••
              </summary>
              <div className="mt-1 flex min-w-0 flex-col gap-1">
                {canDiagnose && (
                  <button type="button" onClick={handleDiagnose}
                    className="min-h-11 shrink-0 whitespace-nowrap rounded border border-[var(--dcc-border-strong)] bg-[var(--dcc-elevated)] px-2 text-xs">
                    Ask Agent to Diagnose
                  </button>
                )}
                {canRetry && (
                  <button type="button" onClick={handleRetry}
                    className="min-h-11 shrink-0 whitespace-nowrap rounded border border-[var(--dcc-divider)] bg-[var(--dcc-elevated)] px-2 text-xs">
                    Retry
                  </button>
                )}
              </div>
            </details>
          )}
        </div>
      </div>

      <div
        className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10.5px]"
        style={{ color: 'var(--dcc-muted)' }}
      >
        <span className="min-w-0 truncate">run:{receipt.run_id}</span>
        {receipt.title && <span className="min-w-0 truncate">id:{receipt.command_id}</span>}
        <span className="shrink-0 whitespace-nowrap">attempt:{receipt.attempt}</span>
        <span className="min-w-0 truncate">node:{classification.nodeLabel}</span>
        <span className="min-w-0 truncate">runtime:{receipt.runtime}</span>
        <span className="shrink-0 whitespace-nowrap">exit:{receipt.exit_code ?? '—'}</span>
        <span className="shrink-0 whitespace-nowrap">
          elapsed:{formatCommandDuration(receipt.elapsed_ms)}
        </span>
        {receipt.signal && (
          <span className="min-w-0 truncate">signal:{receipt.signal}</span>
        )}
        {receipt.termination_reason && (
          <span className="shrink-0 whitespace-nowrap">
            reason:{receipt.termination_reason}
          </span>
        )}
      </div>

      {hasSummary && (
        <pre
          data-testid="command-receipt-summary"
          className={`mt-2 whitespace-pre-wrap break-words rounded-lg border p-2 font-mono text-xs ${expanded ? 'max-h-60 overflow-auto' : 'line-clamp-2'}`}
          style={{
            backgroundColor: 'var(--dcc-code-block)',
            borderColor: 'var(--dcc-divider)',
            color: 'var(--dcc-secondary)',
          }}
        >
          {summary.text}
        </pre>
      )}

      {expanded && (
        <div
          data-testid="command-receipt-log-panel"
          className="mt-2 rounded-[7px] border px-2.5 py-2 text-[11px]"
          style={{
            backgroundColor: 'var(--dcc-inset)',
            borderColor: 'var(--dcc-divider)',
            color: 'var(--dcc-secondary)',
          }}
        >
          {artifact ? (
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10.5px]">
              <span className="min-w-0 truncate">
                log artifact: {artifact.file} ({artifact.bytes} bytes)
              </span>
              <span
                className="shrink-0 whitespace-nowrap"
                style={{ color: 'var(--dcc-muted)' }}
              >
                token-scoped read
              </span>
            </div>
          ) : receipt.log_artifact_unavailable ? (
            <span style={{ color: 'var(--dcc-muted)' }}>
              Full log artifact unavailable for this command.
            </span>
          ) : (
            <span style={{ color: 'var(--dcc-muted)' }}>
              No external log artifact attached; showing bounded summary only.
            </span>
          )}
          {artifact && renderOutput?.(artifact, receipt)}
          {(receipt.output_bounded || summary?.truncated) && (
            <div className="mt-1 text-[10.5px]" style={{ color: 'var(--dcc-muted)' }}>
              Summary is bounded to {COMMAND_SUMMARY_MAX_CHARS} characters.
            </div>
          )}
        </div>
      )}
    </article>
  );
}

export function CommandReceiptList({
  receipts,
  retryAttempt,
  renderOutput,
  capability,
  onExpandLog,
  onDiagnose,
  onRetry,
}: CommandReceiptListProps) {
  const folded = foldCommandReceipts(receipts);

  return (
    <div
      data-testid="command-receipt-list"
      className="rounded-[10px] border p-4"
      style={{
        backgroundColor: 'var(--dcc-inset)',
        borderColor: 'var(--dcc-divider)',
        color: 'var(--dcc-text)',
      }}
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b pb-2.5"
        style={{ borderColor: 'var(--dcc-divider)' }}
      >
        <div className="min-w-0">
          <h3 className="text-[13px] font-medium" style={{ color: 'var(--dcc-text)' }}>
            Command Receipts
          </h3>
          <p className="mt-0.5 text-[11px]" style={{ color: 'var(--dcc-muted)' }}>
            Task-scoped structured command results. Opening a receipt never executes commands.
          </p>
        </div>
        <span
          className="shrink-0 whitespace-nowrap font-mono text-[10px]"
          style={{ color: 'var(--dcc-muted)' }}
        >
          {folded.length} command{folded.length === 1 ? '' : 's'}
          {capability ? ` · ${capability.status}` : ''}
        </span>
      </div>

      {capability?.status === 'partial' && capability.reason && (
        <p className="mt-2 text-xs text-[var(--dcc-secondary)]">{capability.reason}</p>
      )}
      {capability?.status === 'unsupported' && (
        <div
          data-testid="command-receipts-unsupported"
          className="mt-3 rounded-[7px] border px-3 py-2 text-[11px]"
          style={outcomeBadgeStyle('unsupported')}
        >
          <span className="font-medium">Command receipts unsupported</span>
          {capability.reason ? `: ${capability.reason}` : ''}
        </div>
      )}

      {folded.length > 0 ? (
        <div className="dcc-scroll-thin mt-3 max-h-[min(60vh,36rem)] min-w-0 space-y-2 overflow-y-auto overflow-x-hidden">
          {folded.map((receipt) => (
            <CommandReceiptBlock
              key={receiptKey(receipt)}
              receipt={receipt}
              renderOutput={renderOutput}
              onExpandLog={onExpandLog}
              onDiagnose={onDiagnose}
              onRetry={retryAttempt === undefined || receipt.attempt === retryAttempt ? onRetry : undefined}
            />
          ))}
        </div>
      ) : (
        capability?.status !== 'unsupported' && (
          <div className="mt-3 text-[11px]" style={{ color: 'var(--dcc-muted)' }}>
            No structured command receipts recorded for this run.
          </div>
        )
      )}
    </div>
  );
}
