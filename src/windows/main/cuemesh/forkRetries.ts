/** Reuse an idempotency key if a fork request has an uncertain outcome. */
export class ForkRetries {
  private keys = new Map<string, string>();

  key(scope: string, sourceSessionId: string, targetAgentId: string) {
    const operation = JSON.stringify([scope, sourceSessionId, targetAgentId]);
    let key = this.keys.get(operation);
    if (!key) {
      key = crypto.randomUUID();
      this.keys.set(operation, key);
    }
    return key;
  }

  complete(scope: string, sourceSessionId: string, targetAgentId: string) {
    this.keys.delete(JSON.stringify([scope, sourceSessionId, targetAgentId]));
  }
}
