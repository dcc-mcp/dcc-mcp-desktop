import type { ChoiceKind } from './sessionModelChoice';
import type { SessionPolicyScope } from './sessionPolicy';

export interface SessionSwitch extends SessionPolicyScope {
  readonly id: string;
  readonly runId: string;
  readonly kind: ChoiceKind;
  readonly value: string;
  readonly expectedModel: string;
  readonly expectedEffort: string | null;
}

export function sameSwitchOwner(item: SessionSwitch, scope: SessionPolicyScope) {
  return item.sessionId === scope.sessionId && item.agentId === scope.agentId &&
    item.connectionRevision === scope.connectionRevision;
}

/** A pending change is a revocable intent. It grants no permission to submit a message. */
export class SessionSwitchQueue {
  private readonly items = new Map<string, SessionSwitch>();
  private readonly subscribers = new Set<() => void>();

  subscribe = (notify: () => void) => {
    this.subscribers.add(notify);
    return () => { this.subscribers.delete(notify); };
  };

  get(scope: SessionPolicyScope) {
    const item = this.items.get(scope.sessionId);
    return item && sameSwitchOwner(item, scope) ? item : undefined;
  }

  stage(scope: SessionPolicyScope, runId: string, kind: ChoiceKind, value: string,
    expectedModel: string, expectedEffort: string | null) {
    const previous = this.get(scope);
    if (previous && previous.runId === runId && previous.kind === kind && previous.value === value &&
        previous.expectedModel === expectedModel && previous.expectedEffort === expectedEffort) return previous;
    if (!previous && this.items.size >= 32) throw new Error('Too many pending changes');
    const intent = Object.freeze({ agentId: scope.agentId, sessionId: scope.sessionId,
      connectionRevision: scope.connectionRevision, id: crypto.randomUUID(), runId,
      kind, value, expectedModel, expectedEffort });
    this.items.set(scope.sessionId, intent);
    for (const notify of this.subscribers) notify();
    return intent;
  }

  cancel(scope: SessionPolicyScope, id: string) {
    if (!id || this.get(scope)?.id !== id) return false;
    this.items.delete(scope.sessionId);
    for (const notify of this.subscribers) notify();
    return true;
  }

  take(scope: SessionPolicyScope, runId: string) {
    const item = this.get(scope);
    if (item && runId === item.runId && this.cancel(scope, item.id)) return item;
  }

  clear() {
    if (!this.items.size) return;
    this.items.clear();
    for (const notify of this.subscribers) notify();
  }
}
