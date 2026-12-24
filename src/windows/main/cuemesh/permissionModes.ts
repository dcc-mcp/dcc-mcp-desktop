import type { Agent, AgentRuntime } from './client';

export type ApprovalPermissionMode = 'auto' | 'approval';

/** Native ACP mode identifiers ordered by how closely they match desktop Auto. */
export const AUTO_PERMISSION_MODE_CANDIDATES = Object.freeze([
  'auto',
  'bypassPermissions',
  'danger-full-access',
  'acceptEdits',
  'workspace-write',
]);
export const APPROVAL_PERMISSION_MODE_CANDIDATES = Object.freeze([
  'default',
  'plan',
  'read-only',
]);

export type PermissionOptionCategory = 'mode' | 'model' | 'thought_level';

export interface PermissionAcpOption {
  id: string;
  name?: string;
  category?: PermissionOptionCategory | string;
  type?: string;
  currentValue?: string | null;
  options: Array<
    | { value: string; name?: string }
    | { group?: string; name?: string; options: Array<{ value: string; name?: string }> }
  >;
}

export interface PermissionModeNegotiation {
  selected: ApprovalPermissionMode;
  /** Native ACP mode that will actually be requested, when the runtime exposes one. */
  targetMode: string | null;
  /** Native ACP mode confirmed by the runtime, or the observed fallback. */
  effectiveMode: string | null;
  /** True when the effective mode does not match the requested desktop mode. */
  fallback: boolean;
  /** User-visible explanation when Auto is unavailable or the effective mode is unknown. */
  notice: string | null;
}

export function isPermissionAcpOption(option: PermissionAcpOption): boolean {
  return (option.id === 'mode' || option.category === 'mode')
    && (option.type === undefined || option.type === 'select');
}

export function flattenPermissionOptionValues(option: PermissionAcpOption): string[] {
  return option.options.flatMap((entry) => 'options' in entry
    ? entry.options.map((item) => item.value)
    : [entry.value]);
}

export function selectNativePermissionMode(
  option: PermissionAcpOption,
  desired: ApprovalPermissionMode,
): string | null {
  const choices = flattenPermissionOptionValues(option);
  const candidates = desired === 'auto'
    ? AUTO_PERMISSION_MODE_CANDIDATES
    : APPROVAL_PERMISSION_MODE_CANDIDATES;
  if (desired === 'approval' && typeof option.currentValue === 'string'
    && choices.includes(option.currentValue)
    && !AUTO_PERMISSION_MODE_CANDIDATES.includes(option.currentValue)) {
    return option.currentValue;
  }
  return candidates.find((candidate) => choices.includes(candidate)) ?? null;
}

export function effectiveModeMatchesDesired(
  effectiveMode: string | null | undefined,
  desired: ApprovalPermissionMode,
): boolean {
  if (!effectiveMode) return false;
  const candidates = desired === 'auto'
    ? AUTO_PERMISSION_MODE_CANDIDATES
    : APPROVAL_PERMISSION_MODE_CANDIDATES;
  return candidates.includes(effectiveMode);
}

export function describePermissionModeFallback(targetMode: string | null, effectiveMode: string | null): string {
  if (targetMode && targetMode !== 'auto') {
    const suffix = effectiveMode && effectiveMode !== targetMode ? `（当前 ${effectiveMode}）` : '';
    return `当前运行时仅支持 ${targetMode}${suffix}，Auto 不可用；权限请求仍会进入审批流程，不会自动放行。`;
  }
  if (targetMode === 'auto') {
    const suffix = effectiveMode && effectiveMode !== targetMode ? `（当前 ${effectiveMode}）` : '';
    return `原生 Auto 模式未生效${suffix}，无法确认 Auto 已生效；权限请求仍会进入审批流程，不会自动放行。`;
  }
  const suffix = effectiveMode ? `（当前 ${effectiveMode}）` : '';
  return `当前运行时未公开原生权限模式${suffix}，无法确认 Auto 已生效；权限请求仍会进入审批流程，不会自动放行。`;
}

/**
 * Runtime capability for negotiating the native ACP permission mode through
 * `GET/PUT /api/v1/sessions/{id}/acp-options`. Only CodeBuddy's workbuddy ACP
 * entrypoint opts in; generic ACP runtimes retain the existing approval flow.
 */
export function supportsNativePermissionMode(agent?: Agent, runtime?: AgentRuntime): boolean {
  if (!agent || agent.type !== 'workbuddy') return false;
  const entrypoint = runtime?.entrypoints?.acp;
  if (!entrypoint || entrypoint.available === false) return false;
  if (entrypoint.transport === 'workbuddy-http-acp'
    || entrypoint.transport === 'workbuddy-enterprise-acp'
    || entrypoint.transport === 'workbuddy-local-assistant') return false;
  if ((runtime?.runtime_provider?.availability?.login as string | undefined) === 'required') return false;
  return true;
}

export function resolvePermissionModeNegotiation(params: {
  desired: ApprovalPermissionMode;
  options: PermissionAcpOption[];
  effectiveMode?: string | null;
}): PermissionModeNegotiation {
  const option = params.options.find(isPermissionAcpOption);
  const targetMode = option ? selectNativePermissionMode(option, params.desired) : null;
  const effectiveMode = params.effectiveMode ?? option?.currentValue ?? null;
  const matched = effectiveModeMatchesDesired(effectiveMode, params.desired);
  const fallback = !matched;
  return {
    selected: params.desired,
    targetMode,
    effectiveMode,
    fallback,
    notice: fallback ? describePermissionModeFallback(targetMode, effectiveMode) : null,
  };
}
