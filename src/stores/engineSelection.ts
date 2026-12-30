import { create } from 'zustand';
import type { EngineExecution, EngineId, EngineOptions } from '../api/engineOptions';
import { isDraftThreadId } from '../lib/threadLifecycle';
import type { ModelOptionItem, WorkbenchThread } from '../types/workbench';

export type EngineContext = EngineExecution['context'];

export interface EngineOwner {
  readonly agentId: string;
  readonly threadId: string;
  readonly sessionId: string | null;
  readonly connection: number;
}

export interface EngineSelection {
  readonly owner: EngineOwner;
  readonly engine: EngineId;
  readonly model: string;
  readonly label: string;
  readonly fingerprint: string;
  readonly revision: string;
  readonly context: EngineContext;
  readonly status: 'selected' | 'admitted' | 'confirmed' | 'unverified';
}

type ThreadIdentity = Pick<WorkbenchThread, 'id' | 'cuemeshSessionId' | 'agentId' | 'isDraft'>;

export function engineOwner(thread: ThreadIdentity | undefined, agentId: string, connection: number): EngineOwner {
  return {
    agentId: thread?.agentId || agentId,
    threadId: thread?.id || '',
    sessionId: !thread?.cuemeshSessionId || thread.isDraft || isDraftThreadId(thread.cuemeshSessionId)
      ? null : thread.cuemeshSessionId,
    connection,
  };
}

export function ownerKey(owner: EngineOwner) {
  return JSON.stringify([owner.connection, owner.agentId, owner.threadId, owner.sessionId]);
}

/** A label for the pending UI only. It cannot authorize a model or a run. */
export interface PendingModel {
  owner: string;
  model: ModelOptionItem;
}

export function pendingFor(pending: PendingModel | undefined, owner: EngineOwner) {
  return pending?.owner === ownerKey(owner) ? pending.model : undefined;
}

export function confirmedChoice(
  owner: EngineOwner, catalog: EngineOptions, target: EngineId, value: string, context: EngineContext,
): EngineSelection | null {
  if (!owner.agentId || owner.agentId !== catalog.agent_id || owner.sessionId !== catalog.session_id ||
      (context !== 'none' && (context !== 'recent' || !owner.sessionId))) return null;
  const rows = catalog.engines.filter(row => row.engine_id === target);
  if (rows.length !== 1 || !rows[0].available || !rows[0].revision || !rows[0].fingerprint) return null;
  const models = rows[0].models.filter(model => model.value === value);
  if (models.length !== 1 || !value) return null;
  return {
    owner: Object.freeze({ ...owner }), engine: target, model: value, label: models[0].label || value,
    fingerprint: rows[0].fingerprint, revision: rows[0].revision, context, status: 'selected',
  };
}

type EngineState = {
  plans: ReadonlyMap<string, EngineSelection>;
  select: (choice: EngineSelection) => void;
  replace: (prior: EngineSelection, next?: EngineSelection) => boolean;
};

// An opaque link from the actual create request to its selected draft. A matching
// agent, or simply navigating to a different open thread, cannot establish it.
const draftTargets = new WeakMap<EngineSelection, string | null>();
type CreatedSession = { id: string; agent_id: string; status?: string; external_id?: string | null };

/** Capture before createSession. Only its successful, still-current response can complete this once. */
export function beginEngineDraftHandoff(owner: EngineOwner) {
  const plan = planFor(owner);
  if (!plan || owner.sessionId !== null) return;
  if (plan.status !== 'selected' || plan.context !== 'none' || draftTargets.has(plan)) return () => false;
  draftTargets.set(plan, null);
  let consumed = false;
  return (created: CreatedSession, connection: number): boolean => {
    if (consumed) return false;
    consumed = true;
    const source = plan.owner;
    if (planFor(source) !== plan || source.connection !== connection ||
        created?.agent_id !== source.agentId || created.status !== 'open' || created.external_id != null ||
        typeof created.id !== 'string' || !created.id || created.id.trim() !== created.id || created.id === '.' || created.id === '..' ||
        created.id.length > 256 || /[\x00-\x1f\x7f/\\?#%]/.test(created.id) ||
        isDraftThreadId(created.id) || created.id.startsWith('personal_')) return false;
    const target = { ...source, threadId: created.id, sessionId: created.id };
    if (planFor(target)) return false;
    draftTargets.set(plan, ownerKey(target));
    return true;
  };
}

export function ownsEngineTarget(plan: EngineSelection, owner: EngineOwner) {
  if (!owner.sessionId || isDraftThreadId(owner.sessionId)) return false;
  if (plan.owner.sessionId !== null) return ownerKey(plan.owner) === ownerKey(owner);
  return plan.status === 'selected' && plan.context === 'none' && draftTargets.get(plan) === ownerKey(owner) &&
    planFor(plan.owner) === plan && !planFor(owner);
}

/** Intent is private to the connection and the thread. Never persist context consent. */
export const useEngineSelections = create<EngineState>((set, get) => ({
  plans: new Map(),
  select(choice) {
    const key = ownerKey(choice.owner);
    if (choice.status !== 'selected' || (choice.owner.sessionId === null && choice.context !== 'none')) return;
    const plans = new Map(get().plans);
    plans.delete(key);
    plans.set(key, choice);
    if (plans.size > 64) plans.delete(plans.keys().next().value!);
    set({ plans });
  },
  replace(prior, next) {
    const key = ownerKey(prior.owner);
    if (get().plans.get(key) !== prior) return false;
    const plans = new Map(get().plans);
    if (next && (next.engine !== prior.engine || next.model !== prior.model || next.fingerprint !== prior.fingerprint ||
      (prior.context === 'none' && next.context !== 'none') ||
      (ownerKey(next.owner) !== key && !ownsEngineTarget(prior, next.owner)))) return false;
    draftTargets.delete(prior);
    plans.delete(key);
    if (next) plans.set(ownerKey(next.owner), next);
    set({ plans });
    return true;
  },
}));

export function planFor(owner: EngineOwner) {
  return useEngineSelections.getState().plans.get(ownerKey(owner));
}

export function nextEngineRequest(
  selection: EngineSelection, owner: EngineOwner, confirmed: EngineOptions | null,
): EngineExecution | null {
  if (!owner.sessionId || !confirmed || !ownsEngineTarget(selection, owner)) return null;
  if (selection.status !== 'selected' && selection.status !== 'confirmed') return null;
  const checked = confirmedChoice(owner, confirmed, selection.engine, selection.model, selection.context);
  if (!checked || checked.fingerprint !== selection.fingerprint) return null;
  if (selection.owner.sessionId === null && (confirmed.execution_required || checked.revision === selection.revision)) return null;
  if (selection.status === 'confirmed' && (!confirmed.execution_required || confirmed.current_engine !== selection.engine ||
      selection.context !== 'none')) return null;
  // The opt-in covers the history at confirmation time, not messages added by another client.
  const revision = selection.context === 'recent' ? selection.revision : checked.revision;
  return {
    engine_id: checked.engine, agent_id: owner.agentId, session_id: owner.sessionId,
    revision, confirmed: true, context: checked.context,
  };
}

interface NativeConfirmation {
  seq?: number;
  session_id?: unknown;
  event_type?: string;
  data?: { run_id?: unknown; session_id?: unknown; agent_id?: unknown; revision?: unknown;
    provider?: unknown; model?: unknown; engine_id?: unknown; attempt?: unknown };
}

/** An HTTP admission doesn't attest to the provider that processed the turn. */
export function nativeEngineMatch(plan: EngineSelection, run: string, event: NativeConfirmation) {
  if (!run || !event.data || event.data.run_id !== run) return null;
  if (event.event_type === 'prompt.options.rejected') return false;
  if (event.event_type !== 'prompt.options.accepted') return null;
  const { session_id: session, provider, model } = event.data;
  const protocol = plan.engine === 'codex' ? 'codex-app-server' : 'claude-cli';
  return !!plan.owner.sessionId && session === plan.owner.sessionId &&
    (event.session_id === undefined || event.session_id === session) &&
    event.data.agent_id === plan.owner.agentId && event.data.revision === plan.revision &&
    event.data.attempt === 1 && event.data.engine_id === plan.engine && provider === protocol && model === plan.model;
}
