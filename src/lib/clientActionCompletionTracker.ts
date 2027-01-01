import type { ClientActionCompletionEvent } from '../api/surfaceBridgeClient';

export type UnknownCompletionFactory = (actionId: string, reason: string) => ClientActionCompletionEvent;

interface PendingCompletion {
  resolve: (event: ClientActionCompletionEvent) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Keeps accepted actions pending until CueMesh emits their authoritative terminal event. */
export class ClientActionCompletionTracker {
  private readonly pending = new Map<string, PendingCompletion>();

  constructor(private readonly timeoutMs = 20_000) {}

  wait(actionId: string, unknown: UnknownCompletionFactory): {
    promise: Promise<ClientActionCompletionEvent>;
    cancel: () => void;
  } {
    this.cancel(actionId);
    let resolvePromise!: (event: ClientActionCompletionEvent) => void;
    const promise = new Promise<ClientActionCompletionEvent>(resolve => { resolvePromise = resolve; });
    const timer = setTimeout(() => {
      const current = this.pending.get(actionId);
      if (!current || current.resolve !== resolvePromise) return;
      this.pending.delete(actionId);
      resolvePromise(unknown(actionId, 'completion_timeout'));
    }, this.timeoutMs);
    this.pending.set(actionId, { resolve: resolvePromise, timer });
    return {
      promise,
      cancel: () => this.cancel(actionId, resolvePromise),
    };
  }

  resolve(event: ClientActionCompletionEvent): boolean {
    const current = this.pending.get(event.actionId);
    if (!current) return false;
    this.pending.delete(event.actionId);
    clearTimeout(current.timer);
    current.resolve(event);
    return true;
  }

  resolveUnknown(unknown: UnknownCompletionFactory, reason: string): void {
    for (const [actionId, current] of this.pending) {
      this.pending.delete(actionId);
      clearTimeout(current.timer);
      current.resolve(unknown(actionId, reason));
    }
  }

  cancel(actionId: string, expected?: PendingCompletion['resolve']): void {
    const current = this.pending.get(actionId);
    if (!current || (expected && current.resolve !== expected)) return;
    this.pending.delete(actionId);
    clearTimeout(current.timer);
  }

  get size(): number {
    return this.pending.size;
  }
}
