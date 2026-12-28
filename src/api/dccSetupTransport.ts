export const dccSetupRoutes = {
  inspect_dcc_setup: 'setup-status',
  configure_dcc_setup: 'configure-app',
  install_dcc_adapter: 'install-adapter',
} as const;

type DccSetupCommand = keyof typeof dccSetupRoutes;

// Ownership receipts are local IPC values scoped to one operation and origin.
// No HTTP status, headers or response body participate in this decision.
export function dccSetupCheck(origin: string, command: DccSetupCommand) {
  return { origin, operation: dccSetupRoutes[command] };
}

export function confirmsNativeDccSetup(value: unknown, request: ReturnType<typeof dccSetupCheck>): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proof = value as Record<string, unknown>;
  const fields = ['origin', 'operation', 'verified'];
  return Object.keys(proof).length === fields.length && fields.every(key => Object.hasOwn(proof, key)) &&
    proof.verified === true && proof.origin === request.origin && proof.operation === request.operation;
}
