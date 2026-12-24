import type { CueMcpAppDescriptor } from './types';

export type PanelToolDenialReason =
  | 'read_only_panel'
  | 'no_capabilities_declared'
  | 'invalid_tool_name'
  | 'tool_not_granted';

export interface PanelToolAuthorizationResult {
  allowed: boolean;
  reason?: PanelToolDenialReason;
  message?: string;
}

export type PanelCapabilityDescriptor = Pick<
  CueMcpAppDescriptor,
  'app_id' | 'allowed_tools' | 'read_only'
>;

/**
 * Evaluate whether a sandboxed extension panel is authorized to invoke `requestedToolName`.
 *
 * Strictly fail-closed:
 * - Read-only panels can never invoke tools.
 * - A missing, empty, or wildcard-only capability list never grants permission.
 * - Only explicitly declared tool names in `allowed_tools` are permitted.
 */
export function evaluatePanelToolCall(
  descriptor: PanelCapabilityDescriptor | null | undefined,
  requestedToolName: string,
): PanelToolAuthorizationResult {
  const tool = (requestedToolName ?? '').trim();
  if (!tool || tool === '*' || tool.includes('*')) {
    return {
      allowed: false,
      reason: 'invalid_tool_name',
      message: `Tool name "${requestedToolName}" is invalid or wildcarded and cannot be invoked by a sandboxed panel.`,
    };
  }

  if (!descriptor) {
    return {
      allowed: false,
      reason: 'no_capabilities_declared',
      message: `Tool "${tool}" denied: panel has no declared capability grant.`,
    };
  }

  if (descriptor.read_only) {
    return {
      allowed: false,
      reason: 'read_only_panel',
      message: `Tool "${tool}" denied: panel "${descriptor.app_id}" is read-only.`,
    };
  }

  const declared = Array.isArray(descriptor.allowed_tools)
    ? descriptor.allowed_tools
        .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
        .filter((entry) => entry.length > 0 && !entry.includes('*'))
    : [];

  if (declared.length === 0) {
    return {
      allowed: false,
      reason: 'no_capabilities_declared',
      message: `Tool "${tool}" denied: panel "${descriptor.app_id}" declares no granted tools.`,
    };
  }

  if (!declared.includes(tool)) {
    return {
      allowed: false,
      reason: 'tool_not_granted',
      message: `Tool "${tool}" is outside the capabilities granted to panel "${descriptor.app_id}" (${declared.join(', ')}).`,
    };
  }

  return { allowed: true };
}

export function describePanelCapabilityScope(
  descriptor: PanelCapabilityDescriptor | null | undefined,
): string {
  if (!descriptor || descriptor.read_only) return 'Read-only';
  const granted = Array.isArray(descriptor.allowed_tools)
    ? descriptor.allowed_tools.filter((t) => typeof t === 'string' && t.trim() && !t.includes('*'))
    : [];
  if (granted.length === 0) return 'No tools granted';
  return granted.length === 1 ? `1 tool granted` : `${granted.length} tools granted`;
}
