import type { Connection } from './client';
import { read } from './client';
import {
  effectiveModeMatchesDesired,
  isPermissionAcpOption,
  resolvePermissionModeNegotiation,
  selectNativePermissionMode,
  type ApprovalPermissionMode,
  type PermissionAcpOption,
  type PermissionModeNegotiation,
} from './permissionModes';

export interface PermissionModeSyncResult {
  negotiation: PermissionModeNegotiation;
  /** True when the runtime's native mode was changed during this sync. */
  changed: boolean;
}

/**
 * Negotiate the native ACP permission mode before a prompt is dispatched and
 * verify the mode the runtime reports back. The approval UI still owns every
 * explicit `session/request_permission`, so an unavailable Auto mode degrades
 * visibly instead of silently accepting permission requests.
 */
export async function syncPermissionMode(params: {
  connection: Connection;
  sessionId: string;
  desired: ApprovalPermissionMode;
  options?: PermissionAcpOption[];
}): Promise<PermissionModeSyncResult> {
  const initial = params.options ?? await read<{ configOptions: PermissionAcpOption[] }>(
    params.connection, { kind: 'session_acp_options', session_id: params.sessionId },
  ).then((payload) => payload.configOptions ?? []);
  const modeOption = initial.find(isPermissionAcpOption);
  if (!modeOption) {
    return {
      changed: false,
      negotiation: resolvePermissionModeNegotiation({
        desired: params.desired, options: initial, effectiveMode: null,
      }),
    };
  }
  const target = selectNativePermissionMode(modeOption, params.desired);
  let latest = initial;
  let changed = false;
  if (target && target !== modeOption.currentValue) {
    const updated = await read<{ configOptions: PermissionAcpOption[] }>(params.connection, {
      kind: 'set_session_acp_option',
      session_id: params.sessionId,
      config_id: modeOption.id,
      value: target,
    });
    latest = updated.configOptions ?? initial;
    changed = true;
  }
  const confirmedOption = latest.find(isPermissionAcpOption);
  const effectiveMode = confirmedOption?.currentValue ?? modeOption.currentValue ?? null;
  return {
    changed,
    negotiation: resolvePermissionModeNegotiation({
      desired: params.desired, options: latest, effectiveMode,
    }),
  };
}

export function permissionModeIsEffective(
  negotiation: PermissionModeNegotiation,
  desired: ApprovalPermissionMode,
): boolean {
  return effectiveModeMatchesDesired(negotiation.effectiveMode, desired);
}
