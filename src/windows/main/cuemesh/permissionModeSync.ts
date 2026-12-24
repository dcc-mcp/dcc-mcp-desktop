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
  /** True when a transport error prevented verifying the effective mode. */
  failed: boolean;
}

export type AcpOptionsReader = <T>(
  connection: { baseUrl: string; token: string },
  operation:
    | { kind: 'session_acp_options'; session_id: string }
    | { kind: 'set_session_acp_option'; session_id: string; config_id: string; value: string },
) => Promise<T>;

/**
 * Negotiate the native ACP permission mode before a prompt is dispatched and
 * verify the mode the runtime reports back. The approval UI still owns every
 * explicit `session/request_permission`, so an unavailable Auto mode degrades
 * visibly instead of silently accepting permission requests.
 * Transport failures never widen permissions; callers keep the approval flow.
 */
export async function syncPermissionMode(params: {
  connection: { baseUrl: string; token: string };
  sessionId: string;
  desired: ApprovalPermissionMode;
  /** Cached options; pass only when a completed GET loaded them (never an empty placeholder). */
  options?: PermissionAcpOption[];
  readOptions?: AcpOptionsReader;
}): Promise<PermissionModeSyncResult> {
  const readOptions = params.readOptions;
  const failedResult = (): PermissionModeSyncResult => ({
    changed: false,
    failed: true,
    negotiation: resolvePermissionModeNegotiation({
      desired: params.desired, options: params.options ?? [], effectiveMode: null,
    }),
  });
  if (!readOptions) return failedResult();
  try {
    const initial = params.options && params.options.length > 0
      ? params.options
      : await readOptions<{ configOptions: PermissionAcpOption[] }>(
        params.connection, { kind: 'session_acp_options', session_id: params.sessionId },
      ).then((payload) => payload.configOptions ?? []);
    const modeOption = initial.find(isPermissionAcpOption);
    if (!modeOption) {
      return {
        changed: false,
        failed: false,
        negotiation: resolvePermissionModeNegotiation({
          desired: params.desired, options: initial, effectiveMode: null,
        }),
      };
    }
    const target = selectNativePermissionMode(modeOption, params.desired);
    let latest = initial;
    let changed = false;
    if (target && target !== modeOption.currentValue) {
      const updated = await readOptions<{ configOptions: PermissionAcpOption[] }>(params.connection, {
        kind: 'set_session_acp_option',
        session_id: params.sessionId,
        config_id: modeOption.id,
        value: target,
      });
      latest = updated.configOptions ?? initial;
      changed = true;
    }
    const confirmedOption = latest.find(isPermissionAcpOption);
    // A missing confirmed value must be treated as unknown, never as the pre-switch value.
    const effectiveMode = confirmedOption?.currentValue ?? null;
    return {
      changed,
      failed: false,
      negotiation: resolvePermissionModeNegotiation({
        desired: params.desired, options: latest, effectiveMode,
      }),
    };
  } catch {
    return failedResult();
  }
}

export function permissionModeIsEffective(
  negotiation: PermissionModeNegotiation,
  desired: ApprovalPermissionMode,
): boolean {
  return effectiveModeMatchesDesired(negotiation.effectiveMode, desired);
}
