import { describe, expect, it } from 'vitest';
import type { AgentRuntime, RuntimeEntrypoint } from './client';
import { managedWorkBuddyRuntime } from './managedWorkBuddyRuntime';

const agentId = 'workbuddy-a';

function runtime(acp: RuntimeEntrypoint & { managed_runtime?: boolean }, managed?: boolean): AgentRuntime {
  const availability = { can_submit: true, managed_runtime: managed };
  return {
    agent_id: agentId,
    entrypoints: { acp: { transport: 'workbuddy-http-acp', ...acp } },
    runtime_contract: managed === undefined ? null : {
      id: 'http', kind: 'agent', registered: true, capabilities: { prompt: true }, availability,
    },
  };
}

describe('managedWorkBuddyRuntime', () => {
  it('cannot infer ownership from a different agent, missing discovery or a bare HTTP endpoint', () => {
    const other = { ...runtime({ managed_runtime: true }), agent_id: 'workbuddy-b' };
    expect(managedWorkBuddyRuntime(undefined, agentId)).toBeUndefined();
    expect(managedWorkBuddyRuntime([other], agentId)).toBeUndefined();
    expect(managedWorkBuddyRuntime([{ agent_id: agentId, entrypoints: {} }], agentId)).toBeUndefined();
    expect(managedWorkBuddyRuntime([other, runtime({ available: true })], agentId)).toBeUndefined();
    expect(managedWorkBuddyRuntime([runtime({ runtime_configurable: true })], agentId)).toBeUndefined();
  });

  it('does not treat an adjacent ready agent or submission permission as ownership of this HTTP runtime', () => {
    const other = { ...runtime({ runtime_configurable: true, stage: 'initialized' }), agent_id: 'workbuddy-b' };
    const unowned = runtime({ available: true }, false);
    expect(managedWorkBuddyRuntime([other, unowned], agentId)).toBe(false);
    expect(managedWorkBuddyRuntime([unowned, other], other.agent_id)).toBe(true);
    const http = runtime({ available: true }, true);
    const external: AgentRuntime = { ...http, runtime_contract: { ...http.runtime_contract!, availability: { can_submit: true } } };
    expect(managedWorkBuddyRuntime([other, external], agentId)).toBeUndefined();
  });

  it('ignores management claims on non-HTTP and non-configurable endpoints', () => {
    expect(managedWorkBuddyRuntime([runtime({ transport: 'workbuddy-local-assistant' }, true)], agentId))
      .toBeUndefined();
    expect(managedWorkBuddyRuntime([runtime({ runtime_configurable: false, stage: 'initialized' }, true)], agentId))
      .toBeUndefined();
  });

  it.each(['stopped', 'initialized'] as const)('recognizes a configurable %s runtime without ownership flags', stage => {
    expect(managedWorkBuddyRuntime([runtime({ runtime_configurable: true, stage })], agentId)).toBe(true);
  });

  it.each([true, false])('honors explicit managed_runtime=%s on the entrypoint or the contract', managed => {
    expect(managedWorkBuddyRuntime([runtime({ managed_runtime: managed })], agentId)).toBe(managed);
    expect(managedWorkBuddyRuntime([runtime({}, managed)], agentId)).toBe(managed);
  });
});
