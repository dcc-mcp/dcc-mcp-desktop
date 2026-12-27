import { useState, type CSSProperties } from 'react';
import {
  COMMAND_SUMMARY_MAX_CHARS,
  buildCommandDiagnosticPrompt,
  classifyCommandReceipt,
  foldCommandReceipts,
  formatCommandDuration,
  type CommandOutcome,
  type CommandReceipt,
  type ReceiptCapability,
  type ToolOutputRef,
} from '../lib/commandReceipts';

export interface CommandReceiptBlockProps {
  receipt: CommandReceipt;
  defaultExpanded?: boolean;
  onExpandLog?: (artifact: ToolOutputRef, receipt: CommandReceipt) => void;
  onDiagnose?: (receipt: CommandReceipt, prompt: string) => void;
  onRetry?: (receipt: CommandReceipt) => void;
}

export interface CommandReceiptListProps {
  receipts: readonly CommandReceipt[];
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
  defaultExpanded = false,
  onExpandLog,
  onDiagnose,
  onRetry,
}: CommandReceiptBlockProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const classification = classifyCommandReceipt(receipt);
  const artifact = receipt.log_artifact;
  const hasSummary = Boolean(receipt.output_summary && receipt.output_summary.length > 0);
  const hasDetails = hasSummary || Boolean(artifact) || receipt.log_artifact_unavailable === true;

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
      className="rounded-[10px] border p-3"
      style={{
        backgroundColor: 'var(--dcc-card)',
        borderColor: 'var(--dcc-card-border)',
        color: 'var(--dcc-text)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className="shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium"
            style={outcomeBadgeStyle(classification.outcome)}
          >
            {classification.label}
          </span>
          <span
            className="min-w-0 truncate font-mono text-[12px] font-medium"
            title={receipt.command_id}
          >
            {receipt.command_id}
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

        <div className="flex shrink-0 items-center gap-1.5">
          {hasDetails && (
            <button
              type="button"
              onClick={handleToggleExpand}
              className="shrink-0 whitespace-nowrap rounded border px-2 py-1 text-[11px] font-medium"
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
          {onDiagnose && classification.canDiagnose && (
            <button
              type="button"
              onClick={handleDiagnose}
              className="shrink-0 whitespace-nowrap rounded border px-2 py-1 text-[11px] font-medium"
              style={{
                backgroundColor: 'var(--dcc-elevated)',
                borderColor: 'var(--dcc-border-strong)',
                color: 'var(--dcc-text)',
              }}
            >
              Ask Agent to Diagnose
            </button>
          )}
          {onRetry && classification.canRetry && (
            <button
              type="button"
              onClick={handleRetry}
              className="shrink-0 whitespace-nowrap rounded border px-2 py-1 text-[11px] font-medium"
              style={{
                backgroundColor: 'var(--dcc-elevated)',
                borderColor: 'var(--dcc-divider)',
                color: 'var(--dcc-text)',
              }}
            >
              Retry
            </button>
          )}
        </div>
      </div>

      <div
        className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10.5px]"
        style={{ color: 'var(--dcc-muted)' }}
      >
        <span className="min-w-0 truncate">run:{receipt.run_id}</span>
        <span className="shrink-0 whitespace-nowrap">attempt:{receipt.attempt}</span>
        <span className="min-w-0 truncate">node:{classification.nodeLabel}</span>
        <span className="min-w-0 truncate">runtime:{receipt.runtime}</span>
        <span className="shrink-0 whitespace-nowrap">
          elapsed:{formatCommandDuration(receipt.elapsed_ms)}
        </span>
        {receipt.signal && (
          <span className="shrink-0 whitespace-nowrap">signal:{receipt.signal}</span>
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
          className="mt-2.5 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-[7px] border p-2 font-mono text-[11px]"
          style={{
            backgroundColor: 'var(--dcc-code-block)',
            borderColor: 'var(--dcc-divider)',
            color: 'var(--dcc-secondary)',
          }}
        >
          {receipt.output_summary}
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
          {receipt.output_bounded && (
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
        <div className="mt-3 space-y-2">
          {folded.map((receipt) => (
            <CommandReceiptBlock
              key={`${receipt.attempt}\0${receipt.command_id}`}
              receipt={receipt}
              onExpandLog={onExpandLog}
              onDiagnose={onDiagnose}
              onRetry={onRetry}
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
