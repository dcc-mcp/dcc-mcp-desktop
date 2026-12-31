import type { CueMeshClient, CueMeshRawMessage, CueMeshRunRecord } from './cuemeshClient';
import {
  nativePolicyIssue, reviewPrerequisite, policyChoices, resolveBoundSessionPolicy, samePolicyPrincipal, SessionPolicyError,
  type SessionPolicy, type SessionPolicyErrorCode, type SessionPolicyScope,
} from './sessionPolicy';
import { nativeSessionMode } from './nativeSessionMode';
import { describeReview } from './accessReview';
import { logTelemetry } from '../lib/telemetryLogger';
import { confirmsSessionChoice, validateSelection, type SessionSelection } from './sessionModelChoice';

export type SessionOperation = 'inspect' | 'restrict' | 'preflight' | 'submit' | 'observe' | 'select';
type Failure = SessionPolicyErrorCode | 'scheduler_unavailable' | 'busy' | 'unknown_delivery' |
  'needs_reconciliation' | 'awaiting_approval' | 'selection_changed';

interface SubmissionCheck {
  expectedModel: string;
  expectedEffort: string | null;
  expectedRevision: number;
  expectedMode?: string;
}
export class SessionOperationError extends Error {
  constructor(readonly operation: SessionOperation, readonly code: Failure) {
    super(code);
  }
}

function projectPolicy(policy: SessionPolicy) {
  const issue = nativePolicyIssue(policy);
  return {
    provider: policy.provider, revision: policy.revision, state: policy.sync_state,
    fullAccess: describeReview(reviewPrerequisite(policy) ?? 'hostRequired'),
    executionClass: policy.execution_class ?? null,
    desired: policy.desired?.permission_mode ?? null,
    configured: policy.configured?.sandbox ?? policy.configured?.permission_mode ?? null,
    effective: policy.effective?.sandbox ?? policy.effective?.permission_mode ?? null,
    verified: !policy.revoked && !issue && policy.sync_state === 'effective' &&
      policy.proven_callable && policy.last_source === 'native_readback',
    canRestrict: !policy.revoked && policy.can_write === true && policyChoices(policy).includes('plan'),
  };
}

const identifier = (id: unknown): id is string =>
  typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(id);

/** Never forward raw provider errors: they can include credentials, command text and file paths. */
function providerFailure(run: CueMeshRunRecord) {
  if (run.status === 'cancelled') return 'cancelled';
  if (run.status !== 'failed') return null;
  const error = typeof run.error === 'string' ? run.error : '';
  if (/unauthenticated|login required|not logged in|401/i.test(error)) return 'login_required';
  if (/approval|permission|forbidden|403/i.test(error)) return 'permission_denied';
  if (/quota|rate.limit|429/i.test(error)) return 'rate_limited';
  if (/timed out|timeout|needs_reconciliation/i.test(error)) return 'outcome_unconfirmed';
  if (/model.*(?:unavailable|unsupported|invalid|not found)/i.test(error)) return 'model_unavailable';
  return 'provider_failed';
}

/** CueMesh stores normal assistant replies under a run-derived message ID.
 * Reject conflicting explicit links even if the reply text happens to match. */
export function replyForRun(row: CueMeshRawMessage, sessionId: string, runId: string) {
  if (!identifier(runId) || !identifier(sessionId) || row.role !== 'assistant' || row.session_id !== sessionId) return false;
  if (row.run_id != null && row.run_id !== runId) return false;
  return row.id === 'msg_' + runId + '_assistant';
}

function exactRun(scope: SessionPolicyScope, run: CueMeshRunRecord, expected?: string) {
  return identifier(run?.id) && (!expected || run.id === expected) &&
    run.session_id === scope.sessionId && run.agent_id === scope.agentId;
}

/** A daemon declaring a scheduler is insufficient: observe two ticks on the same instance. */
export async function checkScheduler(client: CueMeshClient, expectedInstance?: string) {
  const revision = client.getConnectionRevision();
  const controller = new AbortController();
  const unhealthy = () => new SessionOperationError('inspect', 'scheduler_unavailable');
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function poll() {
    let first: number | undefined;
    let instance = expectedInstance;
    while (!controller.signal.aborted) {
      const health = await client.schedulerHealth(controller.signal);
      if (controller.signal.aborted || revision !== client.getConnectionRevision() ||
          (instance && health.instance !== instance)) throw new SessionOperationError('inspect', 'stale');
      instance = health.instance;
      if (health.status === 'degraded') throw unhealthy();
      if (health.status === 'running' && health.tick != null) {
        if (first !== undefined && health.tick > first) return { instance, state: 'advancing' as const };
        first ??= health.tick;
      }
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    throw unhealthy();
  }
  try {
    return await Promise.race([poll(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(unhealthy()), 6000);
    })]);
  } catch (error) {
    if (error instanceof SessionOperationError) throw error;
    throw unhealthy();
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/** Bind operations to one authenticated session. This interface has no approval or full-access action. */
export function agentSession(client: CueMeshClient, binding: SessionPolicyScope, instanceId?: string) {
  const scope = Object.freeze({ ...binding });
  const { sessionId, agentId, connectionRevision } = scope;
  const current = () => connectionRevision === client.getConnectionRevision();
  const native = nativeSessionMode(client, scope);
  async function requireIdle(operation: 'restrict' | 'preflight' | 'submit' | 'select') {
    const activity = await client.sessionActivityState(sessionId, agentId);
    if (!current()) throw new SessionPolicyError('stale');
    if (activity === 'needs_reconciliation' || activity === 'awaiting_approval') {
      throw new SessionOperationError(operation, activity);
    }
    if (activity === 'unverified') throw new SessionPolicyError('unverified');
    if (activity !== 'idle') throw new SessionOperationError(operation, 'busy');
  }
  async function perform<T>(operation: SessionOperation, run: () => Promise<T>) {
    try {
      if (!identifier(sessionId) || !identifier(agentId)) throw new SessionOperationError(operation, 'invalid');
      if (!current()) throw new SessionOperationError(operation, 'stale');
      const outcome = await run();
      if (!current()) throw new SessionOperationError(operation, 'stale');
      logTelemetry({ category: 'thread', action: 'agent.' + operation, ok: true });
      return outcome;
    } catch (error) {
      const code = error instanceof SessionOperationError || error instanceof SessionPolicyError
        ? error.code : 'unavailable';
      logTelemetry({ category: 'thread', action: 'agent.' + operation, ok: false, meta: { code } });
      throw new SessionOperationError(operation, code);
    }
  }

  async function policy() {
    const session = await client.getSessionMeta(sessionId);
    if (!current() || session.id !== sessionId || session.agent_id !== agentId ||
        session.status !== 'open' || session.archived) throw new SessionPolicyError('stale');
    return client.getSessionPolicy(scope);
  }

  // This check never posts a run or changes an option. A later submission must run it again.
  async function checkSubmission(operation: 'preflight' | 'submit',
    { expectedModel, expectedEffort, expectedRevision, expectedMode }: Omit<SubmissionCheck, 'expectedEffort'> & {
      expectedEffort?: string | null;
    }) {
    if (!expectedModel || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
        (operation === 'preflight' && expectedEffort === undefined)) throw new SessionPolicyError('invalid');
    const scheduler = await checkScheduler(client, instanceId);
    if (!current()) throw new SessionPolicyError('stale');
    const before = await policy();
    if (before.revoked || before.sync_state === 'revoked') throw new SessionPolicyError('revoked');
    if (before.revision !== expectedRevision) throw new SessionPolicyError('conflict');
    const [catalog, pending, mode, agents] = await Promise.all([
      client.discoverModelCatalog(agentId, sessionId), client.listSessionApprovals(sessionId), native.read(before),
      client.listAgents(AbortSignal.timeout(5000), agentId),
    ]);
    if (!current()) throw new SessionPolicyError('stale');
    const matches = agents.filter(agent => agent.id === agentId);
    if (matches.length !== 1) throw new SessionPolicyError('stale');
    if (matches[0].enabled === false || matches[0].can_chat !== true) throw new SessionPolicyError('forbidden');
    if (matches[0].available !== true || matches[0].available_pending) throw new SessionPolicyError('unavailable');
    if (pending.length) throw new SessionOperationError(operation, 'awaiting_approval');
    await requireIdle(operation);
    if (!catalog.sessionManaged || catalog.unconfirmed ||
        !client.isCurrentModelCatalog(catalog, agentId, sessionId) ||
        !catalog.models.some(m => m.value === catalog.currentModel && !m.disabled)) throw new SessionPolicyError('unverified');
    const effort = catalog.currentEffort || null;
    if (catalog.currentModel !== expectedModel || (expectedEffort !== undefined && effort !== expectedEffort)) {
      throw new SessionOperationError(operation, 'selection_changed');
    }
    const checked = await resolveBoundSessionPolicy({
      client, sessionId, agentId, permissionMode: 'approval', observed: before, isCurrent: current,
    });
    if (checked.source === 'unsupported') {
      if (!mode) throw new SessionPolicyError('unsupported');
      if (mode.current !== expectedMode) throw new SessionPolicyError('conflict');
      if (!mode.allowsApprovalFlow) throw new SessionPolicyError('unsafe');
    } else if (checked.source !== 'session' || expectedMode !== undefined) {
      throw new SessionPolicyError('unsupported');
    } else if (checked.policy?.provider === 'workbuddy-code' || checked.policy?.provider === 'antigravity-acp') {
      // The managed ACP route must preserve the legacy client's approval
      // boundary during both the read-only check and actual submission.
      const permission = checked.policy.configured?.permission_mode;
      if (permission !== 'plan' && permission !== 'default') throw new SessionPolicyError('unsafe');
    }
    if (!current() || !checked.policy) throw new SessionPolicyError('stale');
    return {
      sessionId, agentId, model: catalog.currentModel, effort, scheduler: scheduler.state,
      policy: projectPolicy(checked.policy), nativeMode: mode?.current ?? null, submitted: false as const,
    };
  }

  return {
    preflight: (input: SubmissionCheck) => perform('preflight', () => checkSubmission('preflight', input)),
    inspect: () => perform('inspect', async () => {
      const before = await policy();
      const [catalog, approvals, nativeMode, activity] = await Promise.all([
        client.discoverModelCatalog(agentId, sessionId), client.listSessionApprovals(sessionId),
        native.read(before), client.sessionActivity(sessionId, agentId),
      ]);
      const latest = await policy();
      if (!samePolicyPrincipal(before, latest) || latest.provider !== before.provider ||
          latest.can_write !== before.can_write || latest.revoked !== before.revoked) throw new SessionPolicyError('stale');
      if (latest.revision !== before.revision) throw new SessionPolicyError('conflict');
      const ready = !catalog.unconfirmed && catalog.source !== 'default' &&
        client.isCurrentModelCatalog(catalog, agentId, sessionId) &&
        catalog.models.some(row => row.value === catalog.currentModel && !row.disabled);
      return {
        sessionId, agentId, model: ready ? catalog.currentModel : null,
        models: ready ? catalog.models.filter(row => !row.disabled).map(row => row.value) : [],
        effort: ready ? catalog.currentEffort || null : null,
        levels: ready ? catalog.efforts.filter(row => !row.disabled).map(row => row.value) : [],
        activity: activity.state, activeRunId: activity.runId, nativeMode, policy: projectPolicy(latest),
        controls: {
          model: !!(ready && latest.can_write && !latest.revoked && catalog.sessionManaged &&
            catalog.modelConfigId && !catalog.modelReadOnly),
          effort: !!(ready && latest.can_write && !latest.revoked && catalog.sessionManaged &&
            catalog.effortConfigId && !catalog.effortReadOnly),
        },
        approvals: approvals.filter(a => a.session_id === sessionId).map(a => ({
          runId: a.run_id, approvalId: a.approval_id,
        })),
      };
    }),
    select: (selection: SessionSelection, allow = () => true) => perform('select', async () => {
      const before = await policy();
      if (!before.can_write) throw new SessionPolicyError('forbidden');
      if (before.revoked || before.sync_state === 'revoked') throw new SessionPolicyError('revoked');
      if (selection?.expectedRevision !== before.revision) throw new SessionPolicyError('conflict');
      const [catalog, approvals] = await Promise.all([
        client.discoverModelCatalog(agentId, sessionId), client.listSessionApprovals(sessionId),
      ]);
      if (approvals.length) throw new SessionOperationError('select', 'busy');
      const configId = validateSelection(client, agentId, sessionId, catalog, selection);
      const fresh = await policy();
      if (!samePolicyPrincipal(before, fresh) || before.provider !== fresh.provider) throw new SessionPolicyError('stale');
      if (before.revision !== fresh.revision) throw new SessionPolicyError('conflict');
      if (fresh.revoked || !fresh.can_write) throw new SessionPolicyError('forbidden');
      await requireIdle('select');
      if (!current() || !allow()) throw new SessionPolicyError('stale');
      const { kind, value } = selection;
      const changed = (kind === 'model' ? catalog.currentModel : catalog.currentEffort) !== value;
      let confirmed = catalog;
      if (changed) {
        const update = await client.changeSessionChoice(agentId, sessionId, configId, value);
        if (!current() || !confirmsSessionChoice(catalog, update.catalog, kind, configId, value, update.resolvedDefault)) {
          throw new SessionPolicyError('unverified');
        }
        confirmed = await client.discoverModelCatalog(agentId, sessionId);
        const actual = kind === 'effort' ? update.catalog.currentEffort : value;
        if (!client.isCurrentModelCatalog(confirmed, agentId, sessionId) ||
            !confirmsSessionChoice(catalog, confirmed, kind, configId, actual, false)) {
          throw new SessionPolicyError('unverified');
        }
      }
      const after = await policy();
      if (!samePolicyPrincipal(before, after) || after.revoked || after.provider !== before.provider) {
        throw new SessionPolicyError('stale');
      }
      return { sessionId, agentId, changed, status: 'confirmed' as const, model: confirmed.currentModel,
        effort: confirmed.currentEffort || null, levels: confirmed.efforts.filter(row => !row.disabled).map(row => row.value),
        revision: after.revision };
    }),
    restrict: (revision: number, expectedMode?: string) => perform('restrict', async () => {
      const before = await policy();
      if (before.revoked || before.sync_state === 'revoked') throw new SessionPolicyError('revoked');
      if (before.revision !== revision) throw new SessionPolicyError('conflict');
      await requireIdle('restrict');
      if (before.provider === 'generic-acp') {
        const nativeMode = await native.restrict(before, expectedMode);
        return { ...projectPolicy(before), nativeMode };
      }
      if (expectedMode !== undefined) throw new SessionPolicyError('conflict');
      const saved = await client.updateSessionPolicy(scope, 'plan', before, current);
      const readback = await policy();
      if (!samePolicyPrincipal(readback, saved) || readback.provider !== saved.provider || readback.revoked ||
          readback.revision !== saved.revision || readback.desired?.permission_mode !== 'plan' ||
          nativePolicyIssue(readback)) throw new SessionPolicyError('unverified');
      return { ...projectPolicy(readback), nativeMode: null };
    }),
    submit: (text: string, requestId: string, expectedModel: string, revision: number,
      expectedMode?: string, expectedEffort?: string | null) =>
      perform('submit', async () => {
        if (!text?.trim() || text.length > 16_384 || !/^[a-zA-Z0-9_-]{16,96}$/.test(requestId)) {
          throw new SessionOperationError('submit', 'invalid');
        }
        await checkSubmission('submit', { expectedModel, expectedEffort, expectedMode, expectedRevision: revision });
        if (!current()) throw new SessionPolicyError('stale');
        try {
          const run = await client.startSessionRun({ sessionId, agentId, content: text, requestId });
          if (!exactRun(scope, run)) throw new SessionOperationError('submit', 'unknown_delivery');
          return { requestId, runId: run.id, status: run.status };
        } catch (error) {
          // Lost acknowledgement is not a license to dispatch the same message to a new run.
          const status = error instanceof Error ? /^CueMesh HTTP (\d+)/.exec(error.message)?.[1] : '';
          throw new SessionOperationError('submit', status === '403' || status === '401'
            ? 'forbidden' : status === '409' ? 'conflict' : 'unknown_delivery');
        }
      }),
    observe: (runId: string) => perform('observe', async () => {
      if (!identifier(runId)) throw new SessionOperationError('observe', 'invalid');
      const snapshot = await policy();
      const [run, approvals] = await Promise.all([client.getRun(runId), client.listSessionApprovals(sessionId)]);
      if (!current() || !exactRun(scope, run, runId)) throw new SessionPolicyError('stale');
      const pending = approvals.filter(item => item.session_id === sessionId && item.run_id === runId);
      const terminal = ['completed', 'failed', 'cancelled'].includes(run.status);
      const proof = terminal ? await policy() : snapshot;
      if (!samePolicyPrincipal(proof, snapshot) || proof.provider !== snapshot.provider) {
        throw new SessionPolicyError('stale');
      }
      let confirmedInHistory = false;
      if (run.status === 'completed' && typeof run.output === 'string') {
        const history = await client.getSessionMessages(sessionId);
        const replies = history.messages.filter(row => replyForRun(row, sessionId, runId));
        confirmedInHistory = replies.length === 1 && replies[0].content === run.output;
      }
      return {
        runId, status: run.status, terminal, confirmedInHistory,
        awaitingApproval: !terminal && pending.length > 0,
        approvals: terminal ? [] : pending.map(item => item.approval_id),
        reply: run.status === 'completed' ? run.output ?? null : null,
        failure: providerFailure(run),
        policy: projectPolicy(proof),
      };
    }),
  };
}
