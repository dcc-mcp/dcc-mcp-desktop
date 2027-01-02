import { create } from 'zustand';
import { cuemeshClient } from '../api/cuemeshClient';
import {
  initializeNewChatPolicy, isManagedPolicy, nativePolicyIssue, policyChoices, resolveBoundSessionPolicy, SessionPolicyError,
  prepareSessionFullAccess, samePolicyPrincipal, type SessionFullAccess,
  type SessionPolicy, type SessionPolicyChoice, type SessionPolicyErrorCode,
  type SessionPolicyDispatch, type ResolvedSessionPolicy, type SessionPolicyScope,
} from '../api/sessionPolicy';
import { isDraftThreadId } from '../lib/threadLifecycle';

export type { PolicyProvider, SessionPolicy, SessionPolicyChoice, SessionPolicyScope } from '../api/sessionPolicy';

export interface SessionPolicyState {
  scope: SessionPolicyScope | null;
  status: 'idle' | 'loading' | 'ready' | 'saving' | 'unsupported' | 'unavailable' | 'conflict' | 'revoked' | 'stale';
  policy: SessionPolicy | null;
  choices: readonly SessionPolicyChoice[];
  canSave: boolean;
  error: SessionPolicyErrorCode | null;
}

export function sessionPolicyScope(
  sessionId?: string | null, agentId?: string | null,
): SessionPolicyScope | null {
  if (!sessionId || !agentId || isDraftThreadId(sessionId)) return null;
  return { sessionId, agentId, connectionRevision: cuemeshClient.getConnectionRevision() };
}

export function sameSessionPolicyScope(a: SessionPolicyScope | null, b: SessionPolicyScope | null): boolean {
  return !!a && !!b && a.connectionRevision === b.connectionRevision && a.agentId === b.agentId && a.sessionId === b.sessionId;
}

/** Stable DOM and component identity for a permission card bound to one session. */
export function sessionPolicyBindingKey(scope: SessionPolicyScope | null): string {
  return scope ? `${scope.connectionRevision}:${scope.agentId}:${scope.sessionId}` : 'draft';
}

function empty(scope: SessionPolicyScope | null, status: SessionPolicyState['status'], error: SessionPolicyErrorCode | null = null): SessionPolicyState {
  return { scope, status, policy: null, choices: [], canSave: false, error };
}

function snapshot(scope: SessionPolicyScope, policy: SessionPolicy): SessionPolicyState {
  if (policy.revoked || policy.sync_state === 'revoked') return { ...empty(scope, 'revoked', 'revoked'), policy };
  if (!isManagedPolicy(policy)) return { ...empty(scope, 'unsupported', 'unsupported'), policy };
  if (policy.rejection_reason) return { ...empty(scope, 'ready', 'unverified'), policy };
  const choices = policyChoices(policy);
  const canSave = policy.can_write === true && choices.length > 0;
  const issue = nativePolicyIssue(policy);
  const error = issue === 'unsafe' ? issue : policy.can_write === false ? 'forbidden' : null;
  return { scope, policy, status: 'ready', choices, canSave, error };
}

function failure(scope: SessionPolicyScope, cause: unknown): SessionPolicyState {
  const code = cause instanceof SessionPolicyError ? cause.code : 'unavailable';
  if (code === 'legacy' || code === 'unsupported') return empty(scope, 'unsupported', code);
  if (code === 'stale' || code === 'conflict' || code === 'revoked') return empty(scope, code, code);
  return empty(scope, 'unavailable', code);
}

interface SessionPolicyStore {
  state: SessionPolicyState;
  reviewRequest: SessionPolicyScope | null;
  requestReview(scope: SessionPolicyScope): void;
  dismissReview(request: SessionPolicyScope): void;
  load(scope: SessionPolicyScope | null): Promise<SessionPolicyState>;
  initialize(scope: SessionPolicyScope, provider: SessionPolicy['provider'], choice: 'inherit' | 'workspace-write' | 'approval',
    stillCurrent: () => boolean): Promise<SessionPolicyState>;
  save(scope: SessionPolicyScope, choice: SessionPolicyChoice, expectedRevision: number): Promise<SessionPolicyState>;
  confirmFullAccess(scope: SessionPolicyScope, policy: SessionPolicy, stillCurrent: () => boolean): Promise<SessionPolicyState>;
  clear(): void;
}

// The public state is serializable. Neither a restored snapshot nor a copied policy carries consent.
let selection: { state: SessionPolicyState; access: SessionFullAccess; confirmed: boolean } | undefined;
// Track per-session policy mutations so navigation clears and read-only shield
// loads for other sessions never invalidate an in-flight dispatch on this session.
const sessionWriteGeneration = new Map<string, number>();

function touchSessionWrite(scope: SessionPolicyScope): void {
  sessionWriteGeneration.set(scope.sessionId, (sessionWriteGeneration.get(scope.sessionId) ?? 0) + 1);
}

/** Mark one session's cached policy invalidated for any in-flight dispatches. */
export function invalidateSessionPolicy(sessionId: string): void {
  sessionWriteGeneration.set(sessionId, (sessionWriteGeneration.get(sessionId) ?? 0) + 1);
}

/** Keep an in-flight dispatch valid across navigation clears and read-only
 * shield loads for other sessions, while failing closed on same-session changes. */
export function captureSessionPolicyGuard(scope: SessionPolicyScope): () => boolean {
  const initialState = useSessionPolicyStore.getState().state;
  const initialWriteGen = sessionWriteGeneration.get(scope.sessionId) ?? 0;
  const initialSerialized = initialState.policy ? JSON.stringify(initialState.policy) : null;
  return () => {
    const current = useSessionPolicyStore.getState().state;
    if (current === initialState) return true;
    if ((sessionWriteGeneration.get(scope.sessionId) ?? 0) !== initialWriteGen) return false;
    if (!current.scope || current.scope.sessionId !== scope.sessionId) return true;
    if (!sameSessionPolicyScope(current.scope, scope) || current.status !== initialState.status) {
      return false;
    }
    if (!initialState.policy && !current.policy) return current.error === initialState.error;
    return Boolean(
      initialState.policy &&
      current.policy &&
      samePolicyPrincipal(initialState.policy, current.policy) &&
      JSON.stringify(current.policy) === initialSerialized,
    );
  };
}

function activeSelection(check: () => boolean): boolean {
  try { return check() === true; } catch { return false; }
}

export function supportsFullAccess(policy: SessionPolicy | null | undefined): boolean {
  return !!policy && !!selection && selection.state === useSessionPolicyStore.getState().state &&
    selection.state.status === 'ready' && selection.state.policy === policy && selection.access.policy === policy &&
    selection.access.current(selection.state.scope);
}

export function fullAccessConfirmed(
  scope: SessionPolicyScope | null, policy: SessionPolicy | null | undefined,
): boolean {
  return selection?.confirmed === true && sameSessionPolicyScope(scope, selection.state.scope) && supportsFullAccess(policy);
}

export const useSessionPolicyStore = create<SessionPolicyStore>((set, get) => {
  const clear = () => {
    selection = undefined;
    set({ state: empty(null, 'idle'), reviewRequest: null });
  };
  async function perform(
    scope: SessionPolicyScope, pending: SessionPolicyState, action: (current: () => boolean) => Promise<SessionPolicy>,
    consent?: { refresh: SessionFullAccess } | { stillCurrent: () => boolean },
    mutatesScope = true,
  ) {
    const bound = { ...scope };
    const confirming = consent && 'stillCurrent' in consent ? consent.stillCurrent : null;
    const current = () => (!confirming || activeSelection(confirming)) && get().state === pending &&
      sameSessionPolicyScope(scope, bound) && bound.connectionRevision === cuemeshClient.getConnectionRevision();
    selection = undefined;
    if (mutatesScope) touchSessionWrite(scope);
    set({ state: pending });
    let state: SessionPolicyState;
    let access: SessionFullAccess | null = null;
    let confirmed = false;
    try {
      const policy = await action(current);
      state = snapshot(scope, policy);
      if (current() && state.status === 'ready' && state.canSave) {
        access = await prepareSessionFullAccess(cuemeshClient, scope, policy);
      }
      if (confirming && !access) throw new SessionPolicyError('unverified');
      if (access && consent) {
        confirmed = 'stillCurrent' in consent || (consent.refresh.current(scope) &&
          samePolicyPrincipal(consent.refresh.policy, policy) &&
          JSON.stringify(consent.refresh.policy) === JSON.stringify(policy));
        if (confirmed) state.error = null;
      }
    } catch (error) {
      access = null;
      state = failure(scope, error);
    }
    if (get().state !== pending) return empty(scope, 'stale', 'stale');
    if (!current()) state = empty(scope, 'stale', 'stale');
    if (access && state.status === 'ready') selection = { state, access, confirmed };
    if (mutatesScope || (state.status !== 'ready' && state.status !== 'unsupported') ||
        state.error === 'unsafe' || state.error === 'unverified') {
      touchSessionWrite(scope);
    }
    set({ state });
    return state;
  }
  return {
    state: empty(null, 'idle'),
    reviewRequest: null,
    requestReview(scope) {
      if (scope.connectionRevision === cuemeshClient.getConnectionRevision()) set({ reviewRequest: { ...scope } });
    },
    dismissReview(request) {
      if (get().reviewRequest === request) set({ reviewRequest: null });
    },
    clear,
    async initialize(scope, provider, choice, stillCurrent) {
      return perform(scope, empty(scope, 'saving'), current =>
        initializeNewChatPolicy(cuemeshClient, scope, provider, choice, () => current() && stillCurrent()));
    },
    async load(scope) {
      if (!scope) {
        clear();
        return get().state;
      }
      const previous = get().state;
      if (previous.status === 'saving' && sameSessionPolicyScope(previous.scope, scope)) return previous;
      const consent = fullAccessConfirmed(scope, previous.policy) ? { refresh: selection.access } : undefined;
      return perform(scope, empty(scope, 'loading'), () => cuemeshClient.getSessionPolicy(scope), consent, false);
    },
    async confirmFullAccess(scope, policy, stillCurrent) {
      const previous = get().state;
      if (!sameSessionPolicyScope(scope, previous.scope) || !policy || policy !== previous.policy ||
          previous.status !== 'ready' || selection?.confirmed || !activeSelection(stillCurrent)) {
        return empty(scope, 'stale', 'stale');
      }
      if (!supportsFullAccess(policy)) return empty(scope, 'unavailable', 'forbidden');
      const { access } = selection;
      const result = await perform(scope, { ...previous, status: 'saving', canSave: false },
        current => access.confirm(current), { stillCurrent });
      if (result.error === 'cancelled' && get().state === result) await get().load(scope);
      return result;
    },
    async save(scope, choice, expectedRevision) {
      const previous = get().state;
      if (!sameSessionPolicyScope(scope, previous.scope) || scope.connectionRevision !== cuemeshClient.getConnectionRevision()) {
        return empty(scope, 'stale', 'stale');
      }
      const policy = previous.policy;
      if (!policy || previous.status !== 'ready' || !previous.canSave) return previous;
      if (expectedRevision !== policy.revision) return empty(scope, 'conflict', 'conflict');
      if (!previous.choices.includes(choice)) return empty(scope, 'unsupported', 'unsupported');
      return perform(scope, { ...previous, status: 'saving', canSave: false },
        current => cuemeshClient.updateSessionPolicy(scope, choice, policy, current));
    },
  };
});

/** Only the affirmative action in the separate risk dialog calls this entry point. */
export function confirmFullAccess(
  scope: SessionPolicyScope, policy: SessionPolicy, stillCurrent: () => boolean,
): Promise<SessionPolicyState> {
  return useSessionPolicyStore.getState().confirmFullAccess(scope, policy, stillCurrent);
}

/** Foreground-only preflight. The normal dispatch and voice paths never consume this confirmation. */
export async function verifyFullAccessForDispatch(
  scope: SessionPolicyScope, policy: SessionPolicy, stillCurrent: () => boolean,
): Promise<void> {
  const before = selection;
  if (!before || !fullAccessConfirmed(scope, policy)) throw new SessionPolicyError('unsafe');
  const current = () => activeSelection(stillCurrent) && selection === before && fullAccessConfirmed(scope, policy);
  try {
    await before.access.verify(current);
    if (!current()) throw new SessionPolicyError('stale');
  } catch (error) {
    if (selection === before && useSessionPolicyStore.getState().state === before.state) {
      selection = undefined;
      touchSessionWrite(scope);
      useSessionPolicyStore.setState({ state: failure(scope, error) });
    }
    throw error instanceof SessionPolicyError ? error : new SessionPolicyError('unverified');
  }
}

export type { SessionPolicyDispatch, ResolvedSessionPolicy } from '../api/sessionPolicy';

/** Publish failures only to the workbench selection that requested this check. */
export async function resolveSessionPolicyForDispatch(params: SessionPolicyDispatch): Promise<ResolvedSessionPolicy> {
  const { client, agentId, sessionId } = params;
  const scope = sessionPolicyScope(sessionId, agentId);
  if (client !== cuemeshClient || !scope) return resolveBoundSessionPolicy(params);
  const before = useSessionPolicyStore.getState().state;
  if (before.scope?.sessionId !== sessionId) return resolveBoundSessionPolicy(params);
  if (!sameSessionPolicyScope(before.scope, scope)) throw new SessionPolicyError('stale');
  if (before.status !== 'ready' && before.status !== 'unsupported') {
    throw new SessionPolicyError(before.error ?? 'unverified', before.policy?.rejection_reason);
  }
  const scopeGuard = captureSessionPolicyGuard(scope);
  const isCurrent = () => params.isCurrent() && scope.connectionRevision === client.getConnectionRevision() &&
    scopeGuard();
  try {
    return await resolveBoundSessionPolicy({ ...params, observed: before.policy ?? params.observed, isCurrent });
  } catch (error) {
    if (isCurrent() && useSessionPolicyStore.getState().state === before &&
        error instanceof SessionPolicyError && error.code !== 'unsafe' && error.code !== 'unverified') {
      touchSessionWrite(scope);
      useSessionPolicyStore.setState({ state: failure(scope, error) });
    }
    throw error;
  }
}
