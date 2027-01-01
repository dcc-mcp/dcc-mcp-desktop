export interface DccViewportInputAuthorization {
  provider: 'dcc-cua';
  runtimeVersion: string;
  taskId: string;
  processId: number;
  windowHandle: number;
  observationId: string;
  accessibilityStateId: string;
  /** DCC-CUA's native visibility proof. Physical input must fail closed when the target is covered. */
  desktopUnobscured: boolean;
}

export function isDccViewportInputAuthorized(
  binding: DccViewportInputAuthorization | null | undefined,
  targetPid: number | null | undefined,
): binding is DccViewportInputAuthorization {
  return Boolean(
    binding
      && binding.provider === 'dcc-cua'
      && /^\d+\.\d+\.\d+$/.test(binding.runtimeVersion)
      && binding.taskId.trim()
      && binding.observationId.trim()
      && binding.accessibilityStateId.trim()
      && binding.desktopUnobscured === true
      && Number.isSafeInteger(binding.processId)
      && binding.processId > 0
      && Number.isSafeInteger(binding.windowHandle)
      && binding.windowHandle > 0
      && targetPid === binding.processId,
  );
}

export const DCC_VIEWPORT_INPUT_UNAVAILABLE =
  'DCC-CUA exact-window task binding is required before direct viewport input can be enabled.';
