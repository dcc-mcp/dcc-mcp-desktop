import { normalizeEcosystemComponentId } from '../api/ecosystemClient';
import type { EcosystemComponentCard } from '../types/ecosystem';

export type EcosystemDiagnosticOperation =
  | 'check_updates'
  | 'fetch_components'
  | 'update_policy'
  | 'upgrade_component';

export type CheckReason = 'localTimeout' | 'timeout' | 'release' | 'access' | 'unavailable';

export interface EcosystemComponentFailure {
  id: string;
  name: string;
  reason: CheckReason;
  error: string;
}

export interface EcosystemRefreshDiagnostic {
  operation: EcosystemDiagnosticOperation;
  route: string;
  summary: string;
  causeCode?: string;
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

const componentLabels = new Map([
  ['dcc-mcp', 'DCC-MCP CLI'], ['dcc-cua', 'DCC-CUA'], ['agent-buddy', 'Agent Buddy'],
  ['cuemesh', 'CueMesh Kernel'], ['stagecut-skills', 'StageCut & Skills'], ['dcc-mcp-desktop', 'DCC Buddy'],
]);

export function ecosystemComponentName({ id, name }: Pick<EcosystemComponentCard, 'id' | 'name'>) {
  const canonical = normalizeEcosystemComponentId(id);
  if (canonical === 'cuemesh' && name === 'CueMesh') return name;
  return componentLabels.get(canonical) ?? safeLabel(name) ?? safeLabel(canonical) ?? '—';
}

function safeLabel(value?: string) {
  return value && /^[\p{L}\d][\p{L}\d &._+-]{0,47}$/u.test(value) &&
    !/(?:bearer|password|token|secret|gh[pousr]_|github_pat_|sk-)/i.test(value) ? value : undefined;
}

// Installation details are useful for distinguishing a bundled binary from an external
// one. Show only simple labels and known executable names, never a filesystem location.
export function installationDetails(component: EcosystemComponentCard) {
  const path = component.installed_path?.split(/[/\\]/).at(-1);
  const binary = path && /^(?:dccmcp|dcc-mcp|dcc-cua|agent-buddy(?:-daemon)?|dcc-buddy(?:-daemon)?|cuemesh)(?:\.exe)?$/i.test(path)
    ? path : undefined;
  const method = component.upgrade_method?.split(' / ').map(safeLabel).filter(Boolean).join(' · ');
  return [safeLabel(component.managed_by), binary, method].filter(Boolean).join(' · ');
}

// Project untrusted native errors onto bounded codes. Never copy arbitrary messages, paths
// or URLs into a tooltip, a toast or even the collapsed technical receipt.
function failureCode(message: string) {
  const text = message.slice(0, 2048);
  const http = /\bHTTP(?:\/[\d.]+)?\s+([45]\d\d)\b/i.exec(text)?.[1];
  const reason: CheckReason = /local version probe.*timed out/i.test(text) ? 'localTimeout'
    : /^(401|403|429)$/.test(http ?? '') || /access denied|rate limited/i.test(text) ? 'access'
    : /time[ _-]?out|timed[ _-]?out|超时|タイムアウト/i.test(text) ? 'timeout'
    : /release list|version source|network|offline|connection refused/i.test(text) ? 'release'
    : 'unavailable';
  return { reason, error: http ? 'HTTP ' + http : reason };
}

function checkError(component: EcosystemComponentCard) {
  return component.check_error?.trim() ||
    (/^(?:check_failed|failed|error|unavailable|(?:check[_-])?timed?[_ -]?out)$/i.test(component.status) ? component.status : '');
}

export function isConfirmedCurrent(component: EcosystemComponentCard) {
  return component.status === 'up_to_date' && Boolean(component.installed_version && component.latest_version) &&
    !component.update_available && !checkError(component) && !component.restart_required && !component.publication_note;
}

export function buildEcosystemRefreshDiagnostic(input: {
  operation?: EcosystemDiagnosticOperation;
  isTauri: boolean;
  components?: EcosystemComponentCard[];
  checkErrors?: Record<string, string>;
  cause?: unknown;
  fallbackSummary: string;
  recoveryAction: string;
  networkRecoveryAction?: string;
}): EcosystemRefreshDiagnostic {
  const operation = input.operation ?? 'check_updates';
  const errors = new Map<string, string>();
  const names = new Map<string, string>();
  for (const component of input.components ?? []) {
    const id = normalizeEcosystemComponentId(component.id);
    names.set(id, ecosystemComponentName(component));
    const message = checkError(component);
    if (message) errors.set(id, message);
  }
  for (const [key, message] of Object.entries(input.checkErrors ?? {})) {
    const id = normalizeEcosystemComponentId(key);
    if (message?.trim() || !errors.has(id)) errors.set(id, message?.trim() || 'unavailable');
  }
  const failedComponents = Array.from(errors, ([id, message], index) => ({
    id: safeLabel(id) ?? 'component-' + index,
    name: names.get(id) ?? ecosystemComponentName({ id, name: '' }),
    ...failureCode(message),
  }));
  const cause = input.cause instanceof Error ? input.cause.message : input.cause;
  const detail = cause == null ? undefined : failureCode(typeof cause === 'string' ? cause : '');
  const network = detail?.reason === 'release' || failedComponents.some(item => item.reason === 'release');
  return {
    operation,
    route: resolveEcosystemRoute(operation, input.isTauri),
    summary: input.fallbackSummary,
    causeCode: detail?.error,
    failedComponents,
    recoveryKey: operation === 'check_updates' ? 'retry_check' : 'check_runtime',
    recoveryAction: network && input.networkRecoveryAction ? input.networkRecoveryAction : input.recoveryAction,
  };
}

export function formatEcosystemDiagnosticToast(diagnostic: EcosystemRefreshDiagnostic): string {
  return [diagnostic.summary, diagnostic.recoveryAction].filter(Boolean).join(' ');
}
