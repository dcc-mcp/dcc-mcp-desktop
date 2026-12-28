import type { SessionFullAccess, SessionPolicy, SessionPolicyScope } from './sessionPolicy';

/** Only an independently authenticated native review can implement this boundary. */
interface ForegroundPolicyClient {
  prepare(scope: SessionPolicyScope, policy: SessionPolicy): Promise<SessionFullAccess | null>;
}

// This host has no private foreground review bridge. Public IPC, focus and policy
// JSON cannot attest an operator gesture. No runtime setter or HTTP fallback.
export const foregroundPolicyClient: ForegroundPolicyClient | null = null;
