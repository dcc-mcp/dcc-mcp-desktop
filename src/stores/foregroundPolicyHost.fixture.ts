import { isDeepStrictEqual } from 'node:util';
import { vi } from 'vitest';
import type { CueMeshClient } from '../api/cuemeshClient';
import { foregroundPolicyClient } from '../api/foregroundPolicyClient';
import type { CueMeshHostStatus } from '../api/workbenchCommands';
import { isLocalSessionReview } from '../api/runReview';
import * as api from '../api/sessionPolicy';
import type { SessionFullAccess, SessionPolicy, SessionPolicyScope } from '../api/sessionPolicy';

interface ReviewSession {
  id: string;
  agent_id: string;
  status: string;
  archived?: boolean;
  external_id?: string;
  forked_from?: string;
}

interface HostFixture {
  scope: SessionPolicyScope;
  provider: string;
  endpoint: string;
  shell(): boolean;
  managed(): boolean;
  host(): Promise<CueMeshHostStatus | null>;
  owner(): { subject_id: string; account_id: string; auth_method: string; roles: string[]; scopes: string[] };
  sessions(): ReviewSession[];
  resume(): {
    session: ReviewSession;
    active_tasks: unknown[];
    pending_approval_ids: string[];
    unresolved_run_ids: string[];
    needs_reconciliation: boolean;
    truncated: Record<string, boolean>;
  };
  inspect(): Promise<Response> | Response;
  configure?(body: {
    session_id: string; account_id: string; expected_revision: number; permission_mode: string;
  }): Promise<Response> | Response;
  // Only the provider-neutral store contract suite models a future Claude registration.
  simulateClaudeReview?: boolean;
}

function requireProof(ok: unknown): asserts ok {
  if (!ok) throw new api.SessionPolicyError('unverified');
}

function idle(snapshot: ReturnType<HostFixture['resume']>, scope: SessionPolicyScope) {
  const session = snapshot.session;
  return session.id === scope.sessionId && session.agent_id === scope.agentId && session.status === 'open' &&
    snapshot.needs_reconciliation === false &&
    (['active_tasks', 'unresolved_run_ids', 'pending_approval_ids'] as const).every(key =>
      snapshot.truncated[key] === false && Array.isArray(snapshot[key]) && snapshot[key].length === 0);
}

function transition(row: SessionPolicy, host: HostFixture) {
  if (row.capabilities.full_access_per_run !== true || row.revoked || row.provider !== host.provider ||
      row.capabilities.provider !== row.provider || !api.policyChoices(row).length) return null;
  if (row.provider === 'codex-app-server') return api.fullAccessTransition(row);
  if (!host.simulateClaudeReview || row.provider !== 'claude-cli' ||
      !row.capabilities.supported_permission_modes.includes('bypassPermissions') ||
      row.capabilities.can_apply_sandbox || row.capabilities.can_apply_approval_policy ||
      row.sync_state !== 'configured' || row.effective || row.proven_callable) return null;
  if (isDeepStrictEqual(row.desired, { permission_mode: 'plan' }) &&
      isDeepStrictEqual(row.configured, row.desired)) return 'select';
  return isDeepStrictEqual(row.desired, { permission_mode: 'bypassPermissions' }) &&
    isDeepStrictEqual(row.configured, row.desired) ? 'reconfirm' : null;
}

function comparable(policy: SessionPolicy) {
  return {
    ...policy, can_write: true, last_source: policy.last_source ?? undefined,
    capabilities: { ...policy.capabilities, full_access_per_run: undefined },
  };
}

/** Test-only adapter for the store's private review boundary. Public transport never confers a grant. */
export function installReviewHost(client: CueMeshClient, host: HostFixture) {
  if (!foregroundPolicyClient || !vi.isMockFunction(foregroundPolicyClient.prepare)) {
    throw new Error('This fixture needs a test-only private host');
  }
  const bridge = foregroundPolicyClient;
  const scope = Object.freeze({ ...host.scope });
  const issued = new WeakSet<SessionPolicy>();
  const publicRead = client.getSessionPolicy.bind(client);
  vi.spyOn(client, 'getSessionPolicy').mockImplementation(async selected => {
    const policy = await publicRead(selected);
    if (isDeepStrictEqual(scope, selected) && policy.can_write === true) issued.add(policy);
    return policy;
  });

  const registration = { active: true };
  const connected = () => registration.active && host.shell() && host.managed() &&
    client.getConnectionRevision() === scope.connectionRevision && client.getBaseUrl() === host.endpoint &&
    !Object.keys(client.getAuthHeaders()).length;
  async function inspect(stillCurrent: () => boolean) {
    requireProof(connected() && stillCurrent() && isLocalSessionReview(await host.host(), host.endpoint));
    const response = await host.inspect();
    requireProof(response.status === 200);
    const row: SessionPolicy = await response.json();
    const owner = host.owner();
    const sessions = host.sessions().filter(item => item.id === scope.sessionId);
    const session = sessions[0];
    requireProof(connected() && stillCurrent() && owner.subject_id === 'local-owner' &&
      owner.account_id === 'default' && owner.auth_method === 'loopback' &&
      owner.roles.includes('owner') && owner.scopes.includes('*') &&
      sessions.length === 1 && session.agent_id === scope.agentId && session.status === 'open' &&
      !session.archived && !session.external_id && !session.forked_from &&
      !/^(?:draft:|personal_)/.test(scope.sessionId) &&
      row.account_id === owner.account_id && row.session_id === scope.sessionId && transition(row, host));
    return row;
  }

  // Route the test store's inspection into the private double, retaining the owner identity.
  vi.spyOn(api, 'prepareSessionFullAccess').mockImplementation(async (source, selected, policy) =>
    source === client ? bridge.prepare(selected, policy, {
      origin: host.endpoint, current: connected, read: () => client.getSessionPolicy(selected),
    }) : null);
  vi.mocked(bridge.prepare).mockImplementation(async (selected, policy) => {
    if (!issued.has(policy) || !isDeepStrictEqual(scope, selected)) return null;
    const original = await inspect(() => true).catch(() => null);
    if (!original || !isDeepStrictEqual(comparable(original), comparable(policy))) return null;
    // Only the independently checked private projection can supply this bit.
    policy.capabilities.full_access_per_run = original.capabilities.full_access_per_run;
    const expected = structuredClone(policy);
    const current = (candidate: SessionPolicyScope) =>
      connected() && isDeepStrictEqual(candidate, scope) && isDeepStrictEqual(policy, expected);
    const fresh = async (stillCurrent: () => boolean) => {
      const active = () => current(scope) && stillCurrent();
      const row = await inspect(active);
      requireProof(active() && isDeepStrictEqual(row, original) && idle(host.resume(), scope));
      return row;
    };
    let used = false;
    const review: SessionFullAccess = {
      policy, current,
      async confirm(stillCurrent) {
        requireProof(!used);
        used = true;
        const row = await fresh(stillCurrent);
        requireProof(stillCurrent() && current(scope));
        if (transition(row, host) === 'reconfirm') return policy;
        requireProof(host.configure);
        const mode = row.provider === 'codex-app-server' ? 'danger-full-access' : 'bypassPermissions';
        const reply = await host.configure({
          session_id: scope.sessionId, account_id: row.account_id, expected_revision: row.revision, permission_mode: mode,
        });
        requireProof(reply.status === 200 && stillCurrent() && current(scope));
        const receipt: SessionPolicy = await reply.json();
        requireProof(receipt.revision === row.revision + 1 && receipt.sync_state === 'configured' &&
          receipt.desired?.permission_mode === mode && !receipt.effective && !receipt.proven_callable &&
          isDeepStrictEqual(receipt.capabilities, row.capabilities) && transition(receipt, host) === 'reconfirm');
        const saved = await inspect(stillCurrent);
        requireProof(stillCurrent() && current(scope) && idle(host.resume(), scope) &&
          isDeepStrictEqual(saved, { ...receipt, last_source: 'http' }));
        // Retain the ordinary client's independent owner binding for later bounded reductions.
        const display = await client.getSessionPolicy(scope);
        requireProof(stillCurrent() && current(scope) && isDeepStrictEqual(comparable(saved), comparable(display)));
        return display;
      },
      async verify(stillCurrent) {
        requireProof(transition(await fresh(stillCurrent), host) === 'reconfirm' && stillCurrent());
      },
    };
    return review;
  });
  return registration;
}
