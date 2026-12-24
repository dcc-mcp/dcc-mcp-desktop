import {
  effectiveModeMatchesDesired,
  isPermissionAcpOption,
  isUnrestrictedPermissionMode,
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
  // Preserve the last known mode so callers can distinguish "GET 404 / timeout on
  // a legacy runtime" from "PUT failed while the runtime was confirmed in Auto".
  // A GET response also advances the last known mode when no options were cached.
  let knownOptions = params.options ?? [];
  let knownMode = knownOptions.find(isPermissionAcpOption)?.currentValue ?? null;
  const failedResult = (): PermissionModeSyncResult => ({
    changed: false,
    failed: true,
    negotiation: resolvePermissionModeNegotiation({
      desired: params.desired, options: knownOptions, effectiveMode: knownMode,
    }),
  });
  if (!readOptions) return failedResult();
  try {
    const initial = knownOptions.length > 0
      ? knownOptions
      : await readOptions<{ configOptions: PermissionAcpOption[] }>(
        params.connection, { kind: 'session_acp_options', session_id: params.sessionId },
      ).then((payload) => payload.configOptions ?? []);
    if (initial !== knownOptions) {
      knownOptions = initial;
      knownMode = initial.find(isPermissionAcpOption)?.currentValue ?? null;
    }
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

export function permissionModeSyncBlocksDispatch(
  result: PermissionModeSyncResult,
  desired: ApprovalPermissionMode,
): boolean {
  // Only block approval mode when the runtime was explicitly observed in a mode
  // that bypasses approval (Auto or unrestricted) and we could not switch it back.
  // Unknown/legacy runtimes keep the approval flow; an unverified mode is always
  // visibly reported via the fallback notice.
  if (desired !== 'approval') return false;
  const effectiveMode = result.negotiation.effectiveMode;
  return effectiveModeMatchesDesired(effectiveMode, 'auto')
    || isUnrestrictedPermissionMode(effectiveMode);
}

export function permissionModeIsEffective(
  negotiation: PermissionModeNegotiation,
  desired: ApprovalPermissionMode,
): boolean {
  return effectiveModeMatchesDesired(negotiation.effectiveMode, desired);
}
