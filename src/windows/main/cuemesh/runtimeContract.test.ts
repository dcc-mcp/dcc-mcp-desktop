import { describe, expect, it } from 'vitest';
import type { RuntimeProvider } from './client';
import { resolveRuntimeProvider } from './runtimeContract';

describe('resolveRuntimeProvider', () => {
  const legacy: RuntimeProvider = {
    id: 'legacy', kind: 'agent', registered: true,
    capabilities: { prompt: true, runtime_approvals: true },
  };

  it('respects a revoked contract without merging permissions from the legacy provider', () => {
    const contract: RuntimeProvider = {
      id: 'current', kind: 'agent', registered: false, capabilities: { prompt: false },
    };
    const resolved = resolveRuntimeProvider({ runtime_contract: contract, runtime_provider: legacy });
    expect(resolved).toStrictEqual(contract);
    expect(resolved?.capabilities.runtime_approvals).toBeUndefined();
  });

  it('does not combine native availability with a configured remote runtime that cannot submit', () => {
    const current: RuntimeProvider = {
      ...legacy, id: 'remote', execution: 'remote', availability: { configured: true, can_submit: false },
    };
    expect(resolveRuntimeProvider({
      runtime_contract: current,
      runtime_provider: { ...legacy, execution: 'native', availability: { command_available: true } },
    })).toStrictEqual(current);
  });

  it('falls back only for missing or null contracts and normalizes an absent provider', () => {
    expect(resolveRuntimeProvider({ runtime_provider: legacy })).toEqual(legacy);
    expect(resolveRuntimeProvider({ runtime_contract: null, runtime_provider: legacy })).toEqual(legacy);
    expect(resolveRuntimeProvider({ runtime_contract: null, runtime_provider: null })).toBeUndefined();
    expect(resolveRuntimeProvider(undefined)).toBeUndefined();
    expect(resolveRuntimeProvider(null)).toBeUndefined();
    expect(resolveRuntimeProvider({})).toBeUndefined();
  });
});
