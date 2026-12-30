import type { CueMeshClient } from './cuemeshClient';
import { agentSession, SessionOperationError } from './agentSession';
import { samePolicyPrincipal, SessionPolicyError, type SessionPolicy, type SessionPolicyScope } from './sessionPolicy';
import { SessionSwitchQueue, type SessionSwitch } from './sessionSwitchQueue';
import type { SessionSelection } from './sessionModelChoice';
import { usesSessionModels } from '../lib/sessionModels';

const validId = (value: string) => /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(value);
const unique = <T>(rows: T[]) => rows.length === 1 ? rows[0] : undefined;

/** Use the caller's authenticated view. Never return local paths, conversation text or agent instructions. */
export async function agentDirectory(client: CueMeshClient) {
  const generation = client.getConnectionRevision();
  const account = await client.getDisplayAccountScope();
  if (!account || account.revision !== generation) throw new SessionPolicyError('stale');
  const [agents, inventory, sessions] = await Promise.all([
    client.listAgents(AbortSignal.timeout(5000)), client.listRuntimes(), client.listSessions(),
  ]);
  const verified = await client.getDisplayAccountScope();
  if (!verified || generation !== client.getConnectionRevision() || account.account !== verified.account) {
    throw new SessionPolicyError('stale');
  }
  return agents.flatMap(profile => {
    if (!validId(profile.id) || !unique(agents.filter(row => row.id === profile.id))) return [];
    const runtime = unique(inventory.runtimes.filter(row => row.agent_id === profile.id));
    const entry = runtime?.entrypoints?.acp;
    const available = profile.enabled !== false && profile.available === true && profile.can_chat === true &&
      !profile.available_pending && !!runtime && runtime.access_mode !== 'disabled' && runtime.available !== false &&
      (!runtime.availability || runtime.availability === 'available') &&
      entry?.available === true && entry.configured === true;
    const ids = sessions.filter(row => row.agent_id === profile.id && row.status === 'open' && !row.archived &&
      !row.external_id && !row.source && !row.has_voice && (!row.thread_kind || row.thread_kind === 'chat') &&
      (!('account_id' in row) || row.account_id == null || account.userId === 'account-' + row.account_id) &&
      validId(row.id) && unique(sessions.filter(other => other.id === row.id)));
    return [{ agentId: profile.id, available, checking: !!profile.available_pending || runtime?.availability === 'checking',
      protocol: entry?.protocol && validId(entry.protocol) ? entry.protocol : null,
      sessionModels: available && usesSessionModels(profile.id, runtime), sessionIds: ids.map(row => row.id) }];
  });
}

/** One revocable change per authenticated, in-memory client. Nothing is persisted to disk. */
export class AgentControl {
  private readonly queue = new SessionSwitchQueue();
  private readonly connection: number;
  private scope: SessionPolicyScope;
  private pending?: { item: SessionSwitch; policy: SessionPolicy };
  private applying = false;

  constructor(private readonly client: CueMeshClient, agentId: string, sessionId: string, private readonly instance: string) {
    this.connection = client.getConnectionRevision();
    this.scope = { agentId, sessionId, connectionRevision: this.connection };
  }

  owns(agent: string, session: string) {
    return this.current(this.scope) && agent === this.scope.agentId && session === this.scope.sessionId;
  }

  hasPending() { return !!this.pending || this.applying; }

  get session() { return agentSession(this.client, this.scope, this.instance); }

  private current(scope: SessionPolicyScope) {
    return scope === this.scope && this.connection === this.client.getConnectionRevision();
  }

  async inspect() {
    const scope = this.scope;
    const snapshot = await this.session.inspect();
    if (!this.current(scope)) throw new SessionPolicyError('stale');
    return { ...snapshot, pending: this.queue.get(scope) ?? null, applying: this.applying };
  }

  /** Rebind this controller to a named, existing session only. Never move drafts, approvals or history. */
  async switchTo(agentId: string, sessionId: string) {
    const owner = this.scope;
    if (!this.current(owner)) throw new SessionPolicyError('stale');
    if (this.pending || this.applying) throw new SessionOperationError('select', 'busy');
    const directory = await agentDirectory(this.client);
    const target = directory.find(row => row.agentId === agentId && row.available && row.sessionIds.includes(sessionId));
    if (!target) throw new SessionPolicyError('forbidden');
    const next = { agentId, sessionId, connectionRevision: this.connection };
    const view = await agentSession(this.client, next, this.instance).inspect();
    if (!this.current(owner) || this.pending || this.applying) throw new SessionPolicyError('stale');
    this.scope = next;
    return view;
  }

  async select(change: SessionSelection, afterRunId?: string) {
    const owner = this.scope;
    if (!this.current(owner)) throw new SessionPolicyError('stale');
    if (this.applying || this.pending) throw new SessionOperationError('select', 'busy');
    if (afterRunId === undefined) {
      this.applying = true;
      try { return await this.session.select(change, () => this.current(owner)); }
      finally { this.applying = false; }
    }
    const state = await this.inspect();
    if (!state.model || state.activity !== 'busy' || !afterRunId || state.activeRunId !== afterRunId ||
        state.approvals.length) throw new SessionOperationError('select', 'busy');
    if (!['model', 'effort'].includes(change.kind) || !state.controls[change.kind] ||
        !(change.kind === 'model' ? state.models : state.levels).includes(change.value)) {
      throw new SessionPolicyError('unsupported');
    }
    const policy = await this.client.getSessionPolicy(owner);
    if (!this.current(owner) || this.applying || this.pending) throw new SessionPolicyError('stale');
    if (state.model !== change.expectedModel || state.effort !== change.expectedEffort ||
        state.policy.revision !== change.expectedRevision || policy.revision !== change.expectedRevision) {
      throw new SessionPolicyError('conflict');
    }
    if (!policy.can_write || policy.revoked) throw new SessionPolicyError('forbidden');
    const item = this.queue.stage(owner, afterRunId, change.kind, change.value, state.model, state.effort);
    this.pending = { item, policy };
    return { status: 'waiting_for_run' as const, pending: item };
  }

  cancel(id: string) {
    if (!this.current(this.scope) || !this.pending || this.pending.item.id !== id ||
        !this.queue.cancel(this.scope, id)) throw new SessionPolicyError('stale');
    this.pending = undefined;
    return { status: 'cancelled', id };
  }

  /** A pull-based controller cannot perform unattended work after its caller disconnects. */
  async reconcile(id: string) {
    const request = this.pending;
    const scope = this.scope;
    if (!this.current(scope) || !request || request.item.id !== id) throw new SessionPolicyError('stale');
    const { item, policy } = request;
    const run = await this.client.getRun(item.runId);
    if (!this.current(scope) || this.pending !== request || run.session_id !== scope.sessionId ||
        run.agent_id !== scope.agentId || run.id !== item.runId) throw new SessionPolicyError('stale');
    if (run.status === 'running' || run.status === 'queued') return { status: 'waiting_for_run', pending: item };
    if (run.status !== 'completed') return this.cancel(id);
    const current = await this.client.getSessionPolicy(scope);
    if (!this.current(scope) || this.pending !== request) throw new SessionPolicyError('stale');
    if (!samePolicyPrincipal(policy, current) || policy.provider !== current.provider ||
        policy.revoked || current.revoked || !current.can_write ||
        (policy.revision !== current.revision && (current.last_source !== 'native_readback' ||
          current.sync_state !== 'effective' || current.revision < policy.revision ||
          JSON.stringify(policy.configured) !== JSON.stringify(current.configured) ||
          JSON.stringify(policy.desired) !== JSON.stringify(current.desired)))) {
      this.cancel(id);
      throw new SessionPolicyError('conflict');
    }
    if (!this.queue.take(scope, item.runId)) throw new SessionPolicyError('stale');
    this.pending = undefined;
    return this.select({ ...item, expectedRevision: current.revision });
  }
}
