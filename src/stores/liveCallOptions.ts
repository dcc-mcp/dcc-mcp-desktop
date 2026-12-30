import {
  CueMeshLiveError,
  liveModelEvidence,
  withLiveDeadline,
  type CueMeshLiveModelReceipt,
  type CueMeshLiveEvent,
  type CueMeshLiveOptionsReceipt,
} from '../api/liveCallClient';
import type { LiveDccTarget } from '@dcc-mcp/live-call/types';
import type { LiveAcpModel } from './liveAcpModel';
import type { LivePermission } from '../api/liveCallPolicy';
import { SessionPolicyError } from '../api/sessionPolicy';

export interface LiveCallPermission {
  readonly mode: LivePermission;
  current(): boolean;
  selected(): boolean;
  verify(admittedSession: string): Promise<void>;
  watch(stop: () => void): () => void;
}

export interface LiveCallRunOptionsSync {
  /** With no model this attaches a read-only observer. Only a local selection carries both. */
  execution?: LiveAcpModel | null;
  expectedModelRevision?: number;
  sessionId?: string | null;
  model?: string | null;
  modelLabel?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
}

export type ModelFeedback = 'checking' | 'rejected' | 'denied' | 'unconfirmed' | 'unsupported';

export interface LiveOptionState {
  liveModelRevision: number | null;
  activeModel: string | null;
  activeModelLabel: string | null;
  activeEffort: string | null;
  activePermissionMode: string | null;
  pendingModel: string | null;
  pendingModelLabel: string | null;
  modelFeedback: ModelFeedback | null;
}

export const emptyLiveOptions: LiveOptionState = {
  liveModelRevision: null,
  activeModel: null,
  activeModelLabel: null,
  activeEffort: null,
  activePermissionMode: null,
  pendingModel: null,
  pendingModelLabel: null,
  modelFeedback: null,
};

interface OptionSyncDeps {
  callId: string;
  sessionId: string;
  modelRevision?: number;
  agentId?: string;
  target?: LiveDccTarget;
  signal: AbortSignal;
  permission?: LivePermission;
  current: () => boolean;
  state: () => LiveOptionState;
  publish: (state: Partial<LiveOptionState>) => void;
  patch: (params: LiveCallRunOptionsSync) => Promise<CueMeshLiveOptionsReceipt | null>;
  read: () => Promise<CueMeshLiveOptionsReceipt>;
  terminal: (cause: unknown) => boolean;
}

export function sameLiveTarget(expected?: LiveDccTarget | null, actual?: unknown) {
  if (expected === undefined || expected === null) return actual === undefined || actual === null;
  return typeof actual === 'object' && actual !== null &&
    'app' in actual && actual.app === expected.app &&
    'instanceId' in actual && actual.instanceId === expected.instanceId &&
    'pid' in actual && actual.pid === expected.pid;
}

function failureFeedback(cause: unknown): ModelFeedback {
  const status = cause instanceof CueMeshLiveError ? cause.status : 0;
  if (status === 401 || status === 403) return 'denied';
  if (status === 404 || status === 405 || status === 501) return 'unsupported';
  if (!status || status === 408 || status === 504) return 'unconfirmed';
  return 'rejected';
}

function matchesSelection(model: string | null | undefined, effective: string | null | undefined) {
  return !model || model === 'default' || model === effective;
}

const optionTimeout = 8000;
// A model change may first need a cold catalog read on the server (up to
// 15 seconds). Keep ordinary controls and the readback on the shorter limit.
const modelChangeTimeout = 20000;
const clearPending = { pendingModel: null, pendingModelLabel: null };
const validCounter = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/**
 * One writer per admitted conversation. SSE can arrive before a PATCH returns.
 * modelRevision identifies the call-scoped contract, including revision zero.
 * Only legacy calls need to confirm a separate ACP session selection.
 */
export function createLiveOptionSync(deps: OptionSyncDeps, initialRevision?: number) {
  let revision = deps.modelRevision ?? initialRevision;
  let callScoped = deps.modelRevision !== undefined;
  let lastSeq = 0;
  let confirmations = 0;
  let readGeneration = 0;
  let writing = false;
  let queued: LiveCallRunOptionsSync | undefined;
  let execution: LiveAcpModel | undefined;
  let endpointRevision: number | undefined;
  let executionRead: symbol | undefined;
  let liveModel: string | null | undefined;

  // An options receipt describes the live service. ACP can still be executing a different model.
  async function confirmExecution(scope: LiveAcpModel, feedback: ModelFeedback | null = null) {
    const token = Symbol();
    executionRead = token;
    let model: string | undefined;
    try {
      model = await withLiveDeadline(scope.read(), optionTimeout, deps.signal);
    } catch (cause) {
      feedback ??= failureFeedback(cause);
    }
    if (!deps.current() || callScoped || token !== executionRead || execution !== scope) return;
    executionRead = undefined;
    if (!scope.current() || !model) {
      deps.publish({ ...clearPending, modelFeedback: feedback ?? 'unconfirmed' });
      return;
    }
    const state = deps.state();
    const label = model === state.pendingModel ? state.pendingModelLabel
      : model === state.activeModel ? state.activeModelLabel : null;
    deps.publish({
      ...clearPending, activeModel: model, activeModelLabel: label || model,
      modelFeedback: feedback ?? (model === liveModel || liveModel === null ? null : 'unconfirmed'),
    });
  }

  function runFeedback(evidence: CueMeshLiveModelReceipt): ModelFeedback | null | undefined {
    const selected = liveModel === undefined ? deps.state().activeModel : liveModel;
    if (evidence.callId !== deps.callId || evidence.sourceCallId !== deps.callId ||
        evidence.sessionId !== deps.sessionId || evidence.modelRevision !== revision ||
        evidence.model !== selected) return undefined;
    if (evidence.status === 'rejected') return 'rejected';
    if (evidence.status !== 'verified' || !selected || evidence.reportedModel !== selected) return 'unconfirmed';
    // Success on the unchanged model cannot grant a previously denied switch.
    return deps.state().modelFeedback === 'denied' ? 'denied' : null;
  }

  function accept(receipt: CueMeshLiveOptionsReceipt | null, requested?: LiveCallRunOptionsSync) {
    if (!deps.current() || !receipt || receipt.callId !== deps.callId || receipt.sessionId !== deps.sessionId ||
        (deps.agentId && receipt.agentId !== undefined && receipt.agentId !== deps.agentId) ||
        (receipt.dccTarget !== undefined && !sameLiveTarget(deps.target, receipt.dccTarget))) return false;
    if (receipt.lastSeq !== undefined && (!validCounter(receipt.lastSeq) || receipt.lastSeq < lastSeq)) return false;
    // Permission-only updates do not advance modelRevision on the pinned service.
    if (deps.permission && receipt.permissionMode !== deps.permission) {
      deps.terminal(new SessionPolicyError('unverified'));
      return false;
    }
    if ((receipt.effort !== undefined && receipt.effort !== null && typeof receipt.effort !== 'string') ||
        (receipt.permissionMode != null && !['read-only', 'workspace-write'].includes(receipt.permissionMode)) ||
        (receipt.model !== null && (typeof receipt.model !== 'string' || !receipt.model.trim()))) return false;
    const current = deps.state();
    const model = receipt.model?.trim() || null;
    const previous = liveModel === undefined ? current.activeModel : liveModel;
    if (execution && lastSeq > 0 && receipt.lastSeq === lastSeq && model !== previous) return false;
    if ((callScoped || receipt.modelRevision !== undefined) && !validCounter(receipt.modelRevision)) return false;
    const incoming = receipt.modelRevision ?? receipt.revision;
    if (incoming !== undefined) {
      if (!validCounter(incoming) || (revision !== undefined &&
          (incoming < revision || (incoming === revision && model !== previous)))) return false;
      revision = incoming;
    } else if (revision !== undefined && previous !== model) {
      return false;
    }
    lastSeq = receipt.lastSeq ?? lastSeq;
    confirmations++;
    readGeneration++;
    liveModel = model;
    if (receipt.modelRevision !== undefined) {
      callScoped = true;
      executionRead = undefined;
    }
    const extra = {
      ...(callScoped && { liveModelRevision: revision }),
      ...(receipt.effort !== undefined && { activeEffort: receipt.effort }),
      ...(receipt.permissionMode !== undefined && { activePermissionMode: receipt.permissionMode }),
    };
    if (execution && !callScoped) {
      deps.publish(extra);
      if (!writing || executionRead) void confirmExecution(execution);
      return true;
    }
    const feedback = receipt.lastModelReceipt ? runFeedback(receipt.lastModelReceipt) : null;
    const matches = matchesSelection(current.pendingModel, model);
    let modelLabel = model;
    if (model === current.activeModel) modelLabel = current.activeModelLabel;
    else if (model === current.pendingModel) modelLabel = current.pendingModelLabel;
    else if (model === requested?.model) modelLabel = requested.modelLabel ?? model;
    deps.publish({
      activeModel: model,
      activeModelLabel: modelLabel || model,
      ...extra,
      ...(matches && { ...clearPending, modelFeedback: feedback === undefined ? current.modelFeedback : feedback }),
    });
    return true;
  }

  function event({ seq, data, event: kind }: CueMeshLiveEvent) {
    if (!deps.current() || !validCounter(seq) || seq <= lastSeq) return;
    if (kind === 'live.run.model' || kind === 'live.options.rejected') {
      const selected = liveModel === undefined ? deps.state().activeModel : liveModel;
      if (!callScoped || data.callId !== deps.callId || data.sessionId !== deps.sessionId ||
          (data.agentId !== undefined && deps.agentId && data.agentId !== deps.agentId) ||
          data.modelRevision !== revision || data.model !== selected) return;
      let feedback: ModelFeedback | null | undefined;
      if (kind === 'live.run.model') {
        const evidence = liveModelEvidence(data);
        if (!evidence) return;
        feedback = runFeedback(evidence);
        if (feedback === undefined) return;
      } else {
        feedback = data.code === 'forbidden' ? 'denied' : 'rejected';
      }
      lastSeq = seq;
      readGeneration++;
      deps.publish({ modelFeedback: feedback });
      // A matching second transcript rejection belongs to this model command only.
      if (kind === 'live.options.rejected' && feedback === 'denied' && typeof data.utteranceId === 'string') {
        return data.utteranceId;
      }
      return;
    }
    if (kind !== 'live.options.updated') return;
    // The subscription belongs to this call. Explicit foreign identities always lose.
    accept({ callId: deps.callId, sessionId: deps.sessionId, ...data, lastSeq: seq });
  }

  async function refresh(requirePermission = false) {
    const before = ++readGeneration;
    try {
      const snapshot = await withLiveDeadline(deps.read(), optionTimeout, deps.signal);
      if (!deps.current() || before !== readGeneration) return false;
      if (requirePermission && deps.permission && (snapshot?.callId !== deps.callId ||
          snapshot.sessionId !== deps.sessionId || snapshot.agentId !== deps.agentId ||
          snapshot.permissionMode !== deps.permission || !sameLiveTarget(deps.target, snapshot.dccTarget))) {
        throw new SessionPolicyError('unverified');
      }
      if (!sameLiveTarget(deps.target, snapshot.dccTarget)) return false;
      return accept(snapshot);
    } catch (cause) {
      if (!deps.current() || before !== readGeneration || deps.terminal(cause)) return false;
      if (requirePermission && deps.permission) deps.terminal(new SessionPolicyError('unverified'));
      return false;
    }
  }

  async function writeExecution(scope: LiveAcpModel, changes: LiveCallRunOptionsSync) {
    const { model, effort } = changes;
    const previous = deps.state().activeModel;
    const initial = liveModel;
    const current = () => deps.current() && execution === scope && scope.current() && !queued?.model;
    const wait = <T>(operation: Promise<T>) => withLiveDeadline(operation, optionTimeout, deps.signal);

    // Both reads use the admitted dial's original endpoint and account. A stale GET
    // cannot grant permission to write after another client selected a different model.
    async function readLive() {
      const before = confirmations;
      const snapshot = await wait(deps.read());
      return current() && snapshot?.agentId === scope.agentId &&
        sameLiveTarget(deps.target, snapshot.dccTarget) &&
        (before === confirmations || liveModel === snapshot.model) && accept(snapshot);
    }

    let feedback: ModelFeedback | null = 'unconfirmed';
    try {
      if (!model || !current() || !(await readLive()) || callScoped) return;
      const baseline = await wait(scope.read(model));
      if (!current() || (baseline !== model && (changes.execution !== scope || baseline !== previous)) ||
          (liveModel !== initial && liveModel !== model)) return;
      const before = confirmations;
      try {
        const ack = await wait(deps.patch({ model, effort }));
        if (!current()) return;
        if (before === confirmations || ack?.revision !== undefined) {
          if (!accept(ack, changes) || liveModel !== model) return;
        }
      } catch (cause) {
        if (!current() || deps.terminal(cause)) return;
        feedback = failureFeedback(cause);
        if (feedback !== 'unconfirmed') return;
        deps.publish({ modelFeedback: 'checking' });
      }
      if (!current() || (before !== confirmations && liveModel !== model) ||
          !(await readLive()) || liveModel !== model) return;
      feedback = null;
      if (callScoped || baseline === model) return;
      const observed = confirmations;
      const effective = await wait(scope.read(model));
      if (!current() || callScoped || effective === model) return;
      if (effective !== baseline || liveModel !== model || observed !== confirmations) {
        feedback = 'unconfirmed';
        return;
      }
      // Only an explicit local choice can change ACP. Never replay or roll back a PUT.
      await wait(scope.select(model));
    } catch (cause) {
      if (!deps.current() || deps.terminal(cause)) return;
      feedback = failureFeedback(cause);
    } finally {
      if (deps.current() && execution === scope && !queued?.model) {
        if (callScoped) deps.publish({ ...clearPending, modelFeedback: feedback });
        else await confirmExecution(scope, feedback);
      }
    }
  }

  async function write(changes: LiveCallRunOptionsSync) {
    if (changes.execution && changes.execution !== execution) return;
    if (execution && changes.model) {
      if (!callScoped) return writeExecution(execution, changes);
      if (changes.execution !== execution || !execution.current()) {
        deps.publish({ ...clearPending, modelFeedback: 'unconfirmed' });
        return;
      }
    }
    const before = confirmations;
    let feedback: ModelFeedback | null = null;
    try {
      const { model, effort } = changes;
      const ack = await withLiveDeadline(deps.patch({
        model, effort,
        ...(callScoped && model && { expectedModelRevision: revision }),
      }), model ? modelChangeTimeout : optionTimeout, deps.signal);
      if (!deps.current()) return;
      // A later sequenced event outranks an unordered or older acknowledgement.
      const acknowledged = ack?.modelRevision ?? ack?.revision;
      if (before !== confirmations && (acknowledged === undefined ||
          (revision !== undefined && acknowledged <= revision))) {
        if (!deps.state().pendingModel) return;
        if (changes.model) feedback = 'unconfirmed';
      } else if (!matchesSelection(changes.model, ack?.model) || !accept(ack, changes)) {
        // A 200 without the requested effective model is not a confirmation.
        feedback = 'unconfirmed';
      }
    } catch (cause) {
      if (!deps.current() || deps.terminal(cause)) return;
      if (before !== confirmations && !deps.state().pendingModel) return;
      feedback = cause instanceof CueMeshLiveError && cause.code === 'model_revision_conflict'
        ? 'unconfirmed' : failureFeedback(cause);
    }

    if (feedback === 'unconfirmed' && !queued) {
      deps.publish({ modelFeedback: 'checking' });
      const confirmed = await refresh();
      if (!deps.current()) return;
      if (confirmed || (before !== confirmations && !deps.state().pendingModel)) {
        const state = deps.state();
        feedback = matchesSelection(changes.model, state.activeModel) ? state.modelFeedback : 'rejected';
      }
    }
    if (deps.current() && !queued) {
      if (execution && !callScoped && liveModel !== deps.state().activeModel) await confirmExecution(execution, feedback);
      else deps.publish({ ...clearPending, modelFeedback: feedback });
    }
  }

  async function sync(options: LiveCallRunOptionsSync) {
    if (!deps.current() || options.sessionId !== deps.sessionId) return;
    // Permission changes require a newly verified dial, never a model PATCH.
    if (options.permissionMode !== undefined && options.permissionMode !== deps.state().activePermissionMode) {
      deps.terminal(new SessionPolicyError('unverified'));
      return;
    }
    const scope = options.execution;
    if (scope === null) {
      execution = undefined;
      executionRead = undefined;
      deps.publish({ ...clearPending, modelFeedback: null });
      return;
    }
    if (scope) {
      if (scope.sessionId !== deps.sessionId || scope.agentId !== deps.agentId || !scope.current()) return;
      endpointRevision ??= scope.revision;
      if (scope.revision !== endpointRevision) {
        deps.publish({ ...clearPending, modelFeedback: 'unconfirmed' });
        return;
      }
      if (liveModel === undefined) liveModel = deps.state().activeModel;
      if (!options.model) {
        const first = !execution;
        execution = scope;
        if (callScoped) return;
        deps.publish({
          ...(first && { activeModel: scope.initialModel, activeModelLabel: scope.initialModel }),
          modelFeedback: 'checking',
        });
        await confirmExecution(scope);
        return;
      }
    }
    const { activeModel, pendingModel, activeEffort } = deps.state();
    const model = options.model?.trim();
    const changes: LiveCallRunOptionsSync = {};
    if (model && model !== (pendingModel ?? activeModel)) {
      changes.model = model;
      // A late modelRevision can upgrade a call after the session picker
      // attached. A new call-only choice must never consult or write that picker.
      if (callScoped && !scope) execution = undefined;
      if (scope) {
        execution = scope;
        changes.execution = scope;
      }
      changes.modelLabel = options.modelLabel?.trim() || model;
    }
    if (options.effort && options.effort !== activeEffort) changes.effort = options.effort;
    if (!Object.keys(changes).length) return;
    readGeneration++;
    executionRead = undefined;
    if (changes.model && queued) delete queued.execution;
    queued = { ...queued, ...changes };
    deps.publish({
      ...(changes.model && { pendingModel: changes.model, pendingModelLabel: changes.modelLabel }),
      modelFeedback: null,
    });
    if (writing) return;
    writing = true;
    try {
      while (queued && deps.current()) {
        const next = queued;
        queued = undefined;
        await write(next);
      }
    } finally {
      writing = false;
    }
  }

  return { sync, event, refresh };
}
