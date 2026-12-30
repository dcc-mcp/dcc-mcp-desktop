import type { CueMeshClient } from './cuemeshClient';
import { samePolicyPrincipal, SessionPolicyError, type SessionPolicy, type SessionPolicyScope } from './sessionPolicy';
import {
  boundedAcpPermission, confirmWorkBuddyMode, flattenPermissionOptionValues, isLocalWorkBuddy, isPermissionAcpOption,
  type PermissionAcpOption,
} from '../windows/main/cuemesh/permissionModes';

type NativeMode = {
  source: 'acp-options';
  current: string;
  choices: string[];
  restriction: 'plan' | 'read-only' | null;
  canRestrict: boolean;
  allowsApprovalFlow: boolean;
};

function nativeSelector(data: unknown, writable: boolean): NativeMode | null {
  const options = (data as { configOptions?: PermissionAcpOption[] } | null)?.configOptions;
  if (!Array.isArray(options)) throw new SessionPolicyError('unverified');
  const modes = options.filter(item => item?.id === 'mode' || item?.category === 'mode');
  if (!modes.length) return null;
  const [selector] = modes;
  if (modes.length !== 1 || selector.id !== 'mode' || selector.category !== 'mode' ||
      !isPermissionAcpOption(selector) || !Array.isArray(selector.options)) throw new SessionPolicyError('unverified');
  const current = selector.currentValue;
  // A provider can inherit a permissive default. It may be observed and narrowed, never requested.
  const observable = ['auto', 'bypassPermissions', 'dontAsk', 'fullAccess', 'danger-full-access'];
  if (!current || !(boundedAcpPermission(current) || observable.includes(current))) throw new SessionPolicyError('unsafe');
  try {
    const values = flattenPermissionOptionValues(selector);
    if (!values.includes(current) || new Set(values).size !== values.length) throw new SessionPolicyError('unverified');
    const choices = values.filter(boundedAcpPermission);
    const restriction = current === 'read-only' || current === 'plan' ? current :
      choices.includes('plan') ? 'plan' : choices.includes('read-only') ? 'read-only' : null;
    const canRestrict = writable && !!restriction && selector.readOnly !== true && selector.disabled !== true;
    return { source: 'acp-options', current, choices, restriction, canRestrict,
      allowsApprovalFlow: ['default', 'plan', 'read-only'].includes(current) };
  } catch {
    throw new SessionPolicyError('unverified');
  }
}

/** ACP mode selection and service sandbox enforcement have different evidence. */
export function nativeSessionMode(client: CueMeshClient, scope: SessionPolicyScope) {
  const { sessionId, agentId, connectionRevision } = scope;
  function current() {
    if (client.getConnectionRevision() !== connectionRevision) throw new SessionPolicyError('stale');
  }
  async function read(policy: SessionPolicy) {
    current();
    if (policy.provider !== 'generic-acp' || policy.sync_state !== 'unsupported' || policy.revoked ||
        policy.configured || policy.desired || policy.effective) return null;
    const [agents, registry] = await Promise.all([
      client.listAgents(AbortSignal.timeout(5000)), client.listRuntimes(),
    ]);
    current();
    const profiles = agents.filter(agent => agent.id === agentId);
    const candidates = registry.runtimes.filter(runtime => runtime.agent_id === agentId);
    if (profiles.length !== 1 || candidates.length !== 1 || !isLocalWorkBuddy(profiles[0], candidates[0])) return null;
    const data = await client.requestAcpOptions({ kind: 'session_acp_options', session_id: sessionId });
    current();
    return nativeSelector(data, policy.can_write === true);
  }

  async function verifyPrincipal(before: SessionPolicy) {
    current();
    const fresh = await client.getSessionPolicy(scope);
    current();
    if (!samePolicyPrincipal(before, fresh) || before.provider !== fresh.provider ||
        fresh.sync_state !== 'unsupported' || fresh.configured || fresh.desired || fresh.effective) {
      throw new SessionPolicyError('stale');
    }
    if (fresh.revoked) throw new SessionPolicyError('revoked');
    if (!fresh.can_write) throw new SessionPolicyError('forbidden');
    if (before.revision !== fresh.revision) throw new SessionPolicyError('conflict');
    return fresh;
  }

  async function restrict(before: SessionPolicy, expected?: string) {
    if (!before.can_write) throw new SessionPolicyError('forbidden');
    const selection = await read(before);
    if (!selection?.restriction || !selection.canRestrict) throw new SessionPolicyError('unsupported');
    if (!expected || expected !== selection.current) throw new SessionPolicyError('conflict');
    const target = selection.restriction;
    const checked = await verifyPrincipal(before);
    if (selection.current === target) return selection;
    // The ACP route has no compare-and-set. Recheck the selected value immediately before writing.
    const data = await client.requestAcpOptions({ kind: 'session_acp_options', session_id: sessionId });
    current();
    const latest = nativeSelector(data, checked.can_write === true);
    if (latest?.current !== expected || !latest.canRestrict || latest.restriction !== target) {
      throw new SessionPolicyError('conflict');
    }
    try {
      const receipt = await client.setSessionAcpOption(sessionId, 'mode', target);
      current();
      confirmWorkBuddyMode(receipt, target);
    } catch (error) {
      current();
      if (error instanceof Error && /^CueMesh HTTP (401|403)\b/.test(error.message)) throw new SessionPolicyError('forbidden');
      throw new SessionPolicyError('unverified');
    }
    const observed = await read(await verifyPrincipal(before));
    if (observed?.current !== target) throw new SessionPolicyError('unverified');
    return observed;
  }
  return { read, restrict };
}
