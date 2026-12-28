import type { TFunction } from 'i18next';
import { Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isTauriRuntime } from '../../api/workbenchCommands';
import {
  buildEcosystemRefreshDiagnostic,
  type EcosystemRefreshDiagnostic,
  type EcosystemComponentFailure,
} from '../../lib/ecosystemDiagnostics';
import type { EcosystemComponentCard } from '../../types/ecosystem';

export function checkReceipt(t: TFunction, input: {
  components?: EcosystemComponentCard[];
  checkErrors?: Record<string, string>;
  operation?: 'check_updates' | 'fetch_components' | 'update_policy';
  cause?: unknown;
}) {
  const policy = input.operation === 'update_policy';
  return buildEcosystemRefreshDiagnostic({
    ...input,
    isTauri: isTauriRuntime(),
    fallbackSummary: policy ? t('desktopUpdate.ecosystemError') : t('desktopUpdate.componentCheck.incomplete'),
    recoveryAction: policy ? '' : t('desktopUpdate.componentCheck.retryHint'),
    networkRecoveryAction: policy ? undefined : t('desktopUpdate.componentCheck.networkHint'),
  });
}

export function CheckReasonLabel({ failure }: { failure: EcosystemComponentFailure }) {
  const { t } = useTranslation();
  return (
    <span data-error-code={failure.error} className="min-w-0 text-right text-[12px] leading-4 text-[var(--dcc-secondary)] [overflow-wrap:anywhere]">
      {t('desktopUpdate.componentCheck.' + failure.reason)}
    </span>
  );
}

/** Settings already lists installed components. Only show additional failures there. */
export function EcosystemCheckNotice({ diagnostic, listedIds }: {
  diagnostic: EcosystemRefreshDiagnostic;
  listedIds?: ReadonlySet<string>;
}) {
  const { t } = useTranslation();
  const rows = diagnostic.failedComponents.filter(item => !listedIds?.has(item.id));
  const codes = new Set([diagnostic.causeCode, ...diagnostic.failedComponents.map(item => item.error)].filter(Boolean));
  return (
    <div data-testid="ecosystem-error-diagnostic" data-error-recovery={diagnostic.recoveryKey} className="min-w-0 space-y-2">
      <div role="status" className="flex items-start gap-2">
        <Info aria-hidden size={16} className="mt-0.5 shrink-0 text-[var(--dcc-deferred)]" />
        <div className="min-w-0">
          <p className="text-[14px] font-semibold leading-5 text-[var(--dcc-text)]">{diagnostic.summary}</p>
          {diagnostic.recoveryAction && (
            <p className="mt-1 text-[13px] leading-5 text-[var(--dcc-secondary)]">{diagnostic.recoveryAction}</p>
          )}
        </div>
      </div>
      {rows.length > 0 && (
        <ul className="divide-y divide-[var(--dcc-divider)] rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3">
          {rows.map(item => (
            <li key={item.id} data-testid="ecosystem-check-row" data-component-id={item.id}
              className="grid min-h-9 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-2 py-2">
              <span className="min-w-0 truncate text-[13px] font-medium leading-5 text-[var(--dcc-text)]" title={item.name}>
                {item.name}
              </span>
              <CheckReasonLabel failure={item} />
            </li>
          ))}
        </ul>
      )}
      <details className="min-w-0 text-[12px] leading-4 text-[var(--dcc-secondary)]">
        <summary className="w-fit cursor-pointer rounded py-2 hover:text-[var(--dcc-text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-link)] [@media(pointer:coarse)]:min-h-11">
          {t('desktopUpdate.componentCheck.details')}
        </summary>
        <div className="space-y-1 rounded-lg bg-[var(--dcc-inset)] p-2 font-mono-tabular [overflow-wrap:anywhere]">
          <code className="block">{diagnostic.route}</code>
          {codes.size > 0 && <code className="block">{Array.from(codes).join(' · ')}</code>}
        </div>
      </details>
    </div>
  );
}
