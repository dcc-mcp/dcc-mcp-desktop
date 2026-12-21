import type { EcosystemComponentCard } from '../types/ecosystem';

export type EcosystemDiagnosticOperation =
  | 'check_updates'
  | 'fetch_components'
  | 'update_policy'
  | 'upgrade_component';

export interface EcosystemComponentFailure {
  id: string;
  name: string;
  error: string;
}

export interface EcosystemRefreshDiagnostic {
  operation: EcosystemDiagnosticOperation;
  route: string;
  summary: string;
  failedComponents: EcosystemComponentFailure[];
  recoveryKey: 'retry_check' | 'check_runtime';
  recoveryAction: string;
}

/**
 * Resolve the transport route used for an ecosystem update operation.
 */
export function resolveEcosystemRoute(
  operation: EcosystemDiagnosticOperation,
  isTauri: boolean,
): string {
  switch (operation) {
    case 'check_updates':
      return isTauri ? 'tauri://check_ecosystem_updates' : '/api/v1/ecosystem/check-updates';
    case 'fetch_components':
      return isTauri ? 'tauri://get_component_versions' : '/api/v1/ecosystem/components';
    case 'update_policy':
      return '/api/v1/ecosystem/update-policy';
    case 'upgrade_component':
      return isTauri ? 'tauri://upgrade_ecosystem_component' : '/api/v1/ecosystem/upgrade';
  }
}

/**
 * Build a structured diagnostic for a failed ecosystem refresh or update check
 * so UI surfaces always expose the exact route, failing components, and a
 * concrete recovery action instead of an opaque generic banner.
 */
export function buildEcosystemRefreshDiagnostic(input: {
  operation?: EcosystemDiagnosticOperation;
  isTauri: boolean;
  components?: EcosystemComponentCard[];
  cause?: unknown;
  fallbackSummary: string;
  recoveryAction: string;
}): EcosystemRefreshDiagnostic {
  const operation = input.operation ?? 'check_updates';
  const route = resolveEcosystemRoute(operation, input.isTauri);
  const failedComponents: EcosystemComponentFailure[] = (input.components ?? [])
    .filter((component) => Boolean(component.check_error?.trim()))
    .map((component) => ({
      id: component.id,
      name: component.name || component.id,
      error: component.check_error!.trim(),
    }));

  const causeText =
    input.cause instanceof Error
      ? input.cause.message.trim()
      : typeof input.cause === 'string'
        ? input.cause.trim()
        : '';

  const summary =
    causeText ||
    (failedComponents.length > 0
      ? failedComponents.map((item) => `${item.name}: ${item.error}`).join('; ')
      : input.fallbackSummary);

  return {
    operation,
    route,
    summary,
    failedComponents,
    recoveryKey: operation === 'check_updates' ? 'retry_check' : 'check_runtime',
    recoveryAction: input.recoveryAction,
  };
}

/**
 * Format a compact single-line diagnostic for toast notifications.
 */
export function formatEcosystemDiagnosticToast(
  diagnostic: EcosystemRefreshDiagnostic,
): string {
  return `${diagnostic.summary} [${diagnostic.route}] — ${diagnostic.recoveryAction}`;
}
