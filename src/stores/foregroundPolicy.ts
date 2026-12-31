import { isLiveCallActive } from '@dcc-mcp/live-call/types';
import { cuemeshClient, type CueMeshRunRecord } from '../api/cuemeshClient';
import { foregroundPolicyClient, hasPrivateRegistration } from '../api/foregroundPolicyClient';
import type { CueMeshRunCapabilities } from '../api/runAdmission';
import { describeReview, type AccessReviewBlock, type AccessReviewStatus } from '../api/accessReview';
import { reviewPrerequisite } from '../api/sessionPolicy';
import { fullAccessTransition, policyRequiresElevation, SessionPolicyError, type SessionPolicy, type SessionPolicyScope } from '../api/sessionPolicy';
import i18n from '../i18n';
import { isDraftThreadId } from '../lib/threadLifecycle';
import { isTauriShell, usesManagedCueMeshOrigin } from '../platform/platformAdapter';
import type { WorkbenchThread } from '../types/workbench';
import type { Agent, AgentRuntime } from '../windows/main/cuemesh/client';
import { runtimeProviderSupportsChat } from '../windows/main/cuemesh/chatRequests';
import { resolveRuntimeProvider } from '../windows/main/cuemesh/runtimeContract';
import { selectedEngine } from './engineTurn';
import { submitDirectText } from './directText';
import {
  fullAccessConfirmed, resolveSessionPolicyForDispatch, sameSessionPolicyScope, supportsFullAccess,
  useSessionPolicyStore, verifyFullAccessForDispatch,
} from './sessionPolicy';
import { useLiveCallStore } from './useLiveCallStore';
import { resolveCurrentSurfaceSource, useWorkbenchStore, type WorkbenchState } from './useWorkbenchStore';

const synthetic = /(?:^|[^a-z0-9])(?:offline|qa|fixture|synthetic|mock|test)(?:$|[^a-z0-9])/i;

interface ForegroundRequest {
  sessionId: string;
  agentId: string;
  content: string;
  context: Record<string, unknown>;
  options: Record<string, unknown>;
  capabilities: CueMeshRunCapabilities;
  stillCurrent(): boolean;
}

interface ConfirmedRequest extends ForegroundRequest {
  origin: string;
  fullAccess: {
    session_id: string;
    agent_id: string;
    account_id: string;
    provider: 'codex-app-server' | 'claude-cli' | 'antigravity-acp' | 'workbuddy-code';
    expected_revision: number;
  };
}

// Older clients strip unknown fields on standard runs. They cannot dispatch a confirmed turn.
function confirmedTransport() {
  return (cuemeshClient as typeof cuemeshClient & {
    startConfirmedSessionRun?: (params: ConfirmedRequest) => Promise<CueMeshRunRecord>;
  }).startConfirmedSessionRun ?? foregroundPolicyClient?.submit;
}

export function includesFullAccess(policy?: SessionPolicy | null): boolean {
  return !!policy && policyRequiresElevation(policy);
}

export function displayedFullAccess(sessionId: string) {
  const { state } = useSessionPolicyStore.getState();
  return state.scope?.sessionId === sessionId && includesFullAccess(state.policy);
}

export function blockedFullAccessMessage() {
  return i18n.t('executionPolicy.status.fullAccessBlocked', { defaultValue: i18n.t('executionPolicy.status.unsafe') });
}

function nativeRuntime(state: WorkbenchState, scope: SessionPolicyScope, policy: SessionPolicy) {
  const agents = state.cuemeshAgents.filter(row => row.id === scope.agentId);
  const runtimes = state.cuemeshRuntimes.filter(row => row.agent_id === scope.agentId);
  if (agents.length !== 1 || runtimes.length !== 1) return false;
  const agent = agents[0];
  const runtime = runtimes[0];
  const entry = runtime.entrypoints?.acp;
  const provider = resolveRuntimeProvider(runtime as AgentRuntime);
  const privateCommand = !provider && entry?.transport === 'command' && hasPrivateRegistration(policy);
  if (!entry || (entry.permission_provider ?? entry.protocol) !== policy.provider || entry.available !== true || entry.configured === false ||
      runtime.available === false || (runtime.availability && runtime.availability !== 'available') ||
      agent.can_chat === false || agent.available === false || agent.available_pending ||
      (!privateCommand && (agent.can_chat !== true || provider?.execution !== 'native' || provider.kind !== 'agent' ||
      runtimeProviderSupportsChat(runtime as AgentRuntime, agent as Agent) !== true))) return false;
  // Offline fixtures must not acquire a real grant even if they report a native-shaped roster.
  const labels = [agent.id, agent.name, agent.profile, agent.provider, agent.model, agent.type, ...(agent.tags ?? []),
    runtime.name, runtime.provider, runtime.type, provider?.id, entry.transport, state.runtimeConfig?.agentName,
    state.modelCatalog.currentModel, scope.sessionId];
  return !labels.some(value => value && synthetic.test(value));
}

function busy(state: WorkbenchState, thread: WorkbenchThread, admittingTurn?: string) {
  const streaming = thread.turns.filter(turn => turn.streaming);
  // The store paints one provisional user turn before the final server checks.
  if (admittingTurn) {
    if (!thread.running || streaming.length !== 1 || streaming[0].id !== admittingTurn || streaming[0].runId) return true;
  } else if (thread.running || streaming.length) return true;
  const memory = state.personalMemory;
  return !!thread.activeRunId || !!thread.runReview || state.pendingApprovalsBySession[thread.cuemeshSessionId]?.length > 0 ||
    state.queuedPrompts.some(item => !item.threadId || item.threadId === thread.id ||
      item.inputOwner?.sessionId === thread.cuemeshSessionId) ||
    state.activeLanes.some(lane => !['completed', 'cancelled', 'failed'].includes(lane.status)) ||
    state.automations.some(job => job.agentId === thread.agentId &&
      (job.enabled || ['queued', 'running', 'retry_wait', 'cancel_requested'].includes(job.lastStatus))) ||
    (memory?.agent_id === thread.agentId && (memory.proactive?.enabled ||
      memory.schedules?.some(schedule => schedule.enabled) ||
      memory.autonomy_tasks?.some(task => task.status !== 'completed') ||
      (memory.sensor_state?.pending_autonomy_tasks ?? 0) > 0));
}

/** Shared workbench-state blocker checks, independent of private consent or policy selection. */
export function workbenchAccessBlock(scope: SessionPolicyScope, admittingTurn?: string): AccessReviewBlock | null {
  const state = useWorkbenchStore.getState();
  if (state.railView !== 'home' || !state.cuemeshOnline || state.bootstrapPhase !== 'ready' ||
      state.liveRosterRevision !== scope.connectionRevision || state.activeAgentId !== scope.agentId) return 'stale';
  if (state.persistentMode) return 'continuous';
  if (state.pendingModelWrite || state.runtimeChangePending) return 'pending';
  if (state.voiceListening || state.composerVoiceMeta || isLiveCallActive(useLiveCallStore.getState().phase)) return 'inCall';
  if (selectedEngine(state, scope.connectionRevision)) return 'engineOverride';
  const matches = state.threads.filter(t => t.cuemeshSessionId === scope.sessionId);
  const thread = matches[0];
  if (matches.length !== 1 || thread.id !== state.activeThreadId || thread.agentId !== scope.agentId) return 'stale';
  if (thread.isDraft || isDraftThreadId(thread.id) || thread.scheduledJobId || thread.createdByPersonal ||
      thread.dispatchedFromThreadId || thread.sourceChannel || thread.threadKind === 'voice') return 'localChat';
  if (busy(state, thread, admittingTurn)) return 'busy';
  return null;
}

function foregroundBlock(scope: SessionPolicyScope | null, policy: SessionPolicy | null | undefined,
  admittingTurn?: string): AccessReviewBlock | null {
  if (!scope || !policy || policy.session_id !== scope.sessionId ||
      scope.connectionRevision !== cuemeshClient.getConnectionRevision()) return 'stale';
  if (isDraftThreadId(scope.sessionId)) return 'draft';
  if (scope.sessionId.startsWith('personal_')) return 'localChat';
  if (policy.revoked || policy.can_write !== true || !fullAccessTransition(policy)) return 'unverified';
  if (typeof confirmedTransport() !== 'function' || !isTauriShell() ||
      resolveCurrentSurfaceSource() !== 'desktop') return 'hostRequired';
  if (!usesManagedCueMeshOrigin(cuemeshClient.getBaseUrl())) return 'localConnection';
  const block = workbenchAccessBlock(scope, admittingTurn);
  if (block) return block;
  return nativeRuntime(useWorkbenchStore.getState(), scope, policy) ? null : 'runtime';
}

function eligible(scope: SessionPolicyScope | null, policy: SessionPolicy | null | undefined, admittingTurn?: string) {
  return foregroundBlock(scope, policy, admittingTurn) === null;
}

/** Read-only projection for the permission picker, automation and diagnostics. */
export function accessReviewStatus(scope: SessionPolicyScope | null, busy = false, live = false): AccessReviewStatus {
  if (live) return describeReview('inCall');
  if (busy) return describeReview('busy');
  if (!scope) return describeReview('draft');
  const { state } = useSessionPolicyStore.getState();
  if (!sameSessionPolicyScope(scope, state.scope) ||
      state.status === 'idle' || state.status === 'loading' || state.status === 'saving') return describeReview('checking');
  if (state.status === 'revoked') return describeReview('revoked');
  if (state.status === 'stale' || state.status === 'conflict') return describeReview('stale');
  if (state.status === 'unsupported') return describeReview('provider');
  if (state.error === 'forbidden') return describeReview('readOnly');
  if (!state.policy || state.status !== 'ready') return describeReview('readFailed');
  const reason = reviewPrerequisite(state.policy);
  if (reason) return describeReview(reason);
  if (!supportsFullAccess(state.policy)) return describeReview('unverified');
  return describeReview(foregroundBlock(scope, state.policy), fullAccessConfirmed(scope, state.policy));
}

/** Eligibility is independent of the policy store's ready/saving transition. */
export function canConfirmFullAccess(scope: SessionPolicyScope | null, policy: SessionPolicy | null | undefined): boolean {
  return eligible(scope, policy);
}

// A dialog can outlive an away-and-back navigation without observing the intermediate state.
let navigation = 0;
export function invalidateForegroundPolicy() {
  navigation++;
  useSessionPolicyStore.getState().clear();
}

function captureGuard(scope: SessionPolicyScope, policy: SessionPolicy) {
  const generation = navigation;
  const initial = useWorkbenchStore.getState();
  const threadId = initial.activeThreadId;
  const agent = initial.cuemeshAgents.find(item => item.id === scope.agentId);
  const runtime = initial.cuemeshRuntimes.find(item => item.agent_id === scope.agentId);
  const original = { ...scope };
  let valid = eligible(original, policy);
  return (turnId?: string) => {
    const now = useWorkbenchStore.getState();
    valid = valid && generation === navigation && now.activeThreadId === threadId &&
      now.cuemeshAgents.find(item => item.id === original.agentId) === agent &&
      now.cuemeshRuntimes.find(item => item.agent_id === original.agentId) === runtime &&
      now.modelCatalog === initial.modelCatalog && eligible(original, policy, turnId);
    return valid;
  };
}

export function captureFullAccessGuard(scope: SessionPolicyScope, policy: SessionPolicy): () => boolean {
  const current = captureGuard(scope, policy);
  return () => current();
}

interface ForegroundSend {
  current(turnId?: string): boolean;
  verify(turnId: string, current: () => boolean): Promise<void>;
  start(turnId: string, request: ForegroundRequest): Promise<CueMeshRunRecord>;
}

// Only the direct composer gesture can issue this marker. No serializable option can re-create it.
const gestures = new WeakMap<object, ForegroundSend>();

export async function sendForegroundPrompt(): Promise<void> {
  const state = useWorkbenchStore.getState();
  const { scope, policy } = useSessionPolicyStore.getState().state;
  if (!scope || !policy || !fullAccessConfirmed(scope, policy)) return submitDirectText(state.sendPrompt);
  const guard = captureGuard(scope, policy);
  const current = (turnId?: string) => fullAccessConfirmed(scope, policy) && guard(turnId);
  const start = confirmedTransport();
  const provider = policy.provider;
  if (!current() || !start || (provider !== 'codex-app-server' && provider !== 'claude-cli' &&
      provider !== 'antigravity-acp' && provider !== 'workbuddy-code')) {
    state.showToast(blockedFullAccessMessage());
    return;
  }
  const marker = {};
  let consumed = false;
  gestures.set(marker, {
    current,
    verify: (turnId, active) => verifyFullAccessForDispatch(scope, policy, () => current(turnId) && active()),
    async start(turnId, request) {
      const stillCurrent = () => current(turnId) && request.stillCurrent() && confirmedTransport() === start;
      if (consumed || !stillCurrent() || request.sessionId !== scope.sessionId || request.agentId !== scope.agentId ||
          'execution' in request.options || 'permission_mode' in request.options || 'persistent' in request.options) {
        throw new SessionPolicyError('unsafe');
      }
      consumed = true;
      try {
        const run = await start.call(cuemeshClient, {
          ...request, origin: cuemeshClient.getBaseUrl(), stillCurrent, fullAccess: {
            session_id: scope.sessionId, agent_id: scope.agentId, account_id: policy.account_id,
            provider, expected_revision: policy.revision,
          },
        });
        if (typeof run?.id !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,199}$/.test(run.id) ||
            run.session_id !== scope.sessionId || run.agent_id !== scope.agentId || run.execution ||
            scope.connectionRevision !== cuemeshClient.getConnectionRevision()) {
          throw new SessionPolicyError('unverified');
        }
        return run;
      } catch (error) {
        const selected = useSessionPolicyStore.getState();
        if (selected.state.policy === policy) selected.clear();
        throw error instanceof SessionPolicyError ? error : new SessionPolicyError('unverified');
      }
    },
  });
  try {
    await state.sendPrompt(undefined, undefined, marker);
  } finally {
    gestures.delete(marker);
  }
}

export function takeForegroundSend(options?: object): ForegroundSend | undefined {
  if (!options) return;
  const gesture = gestures.get(options);
  gestures.delete(options);
  return gesture;
}

/** Personal schedules, pulses and tasks run in their owner's canonical session, regardless of the selected chat. */
export async function withBoundedPersonalPolicy<T>(agentId: string, submit: () => Promise<T>): Promise<T> {
  const revision = cuemeshClient.getConnectionRevision();
  const sessionId = 'personal_' + agentId;
  const isCurrent = () => revision === cuemeshClient.getConnectionRevision() && !displayedFullAccess(sessionId);
  try {
    const result = await resolveSessionPolicyForDispatch({
      client: cuemeshClient, agentId, sessionId, permissionMode: 'approval', isCurrent,
    });
    if (!isCurrent() || result.source === 'legacy' || includesFullAccess(result.policy)) throw new SessionPolicyError('unsafe');
  } catch (error) {
    if (error instanceof SessionPolicyError && error.code === 'unsafe') throw new Error(blockedFullAccessMessage());
    throw new Error(i18n.t('executionPolicy.status.unverified'));
  }
  return submit();
}
