import { describe, expect, it } from 'vitest';
import {
  isIncompatibleModelBackendPair,
  isWrapperAgentId,
  pickCompatibleModel,
  resolveExecutionBackend,
} from './modelCompatibility';

describe('model/backend compatibility', () => {
  it('blocks Anthropic models on the Codex backend', () => {
    expect(isIncompatibleModelBackendPair('sonnet', 'codex')).toBe(true);
    expect(isIncompatibleModelBackendPair('claude-sonnet-4-6', 'codex')).toBe(true);
    expect(isIncompatibleModelBackendPair('anthropic/claude-opus', 'codex')).toBe(true);
  });

  it('keeps compatible Codex models and Claude backend models available', () => {
    expect(isIncompatibleModelBackendPair('gpt-6.1-codex', 'codex')).toBe(false);
    expect(isIncompatibleModelBackendPair('sonnet', 'claude-code')).toBe(false);
    expect(isIncompatibleModelBackendPair('default', 'codex')).toBe(false);
    expect(isIncompatibleModelBackendPair('', 'codex')).toBe(false);
  });

  it('prefers concrete compatible models over default when picking a fallback', () => {
    expect(
      pickCompatibleModel(
        [
          { value: 'default' },
          { value: 'sonnet' },
          { value: 'gpt-6.1-codex' },
        ],
        'codex',
      ),
    ).toBe('gpt-6.1-codex');
    expect(pickCompatibleModel([{ value: 'default' }, { value: 'sonnet' }], 'codex')).toBe('default');
    expect(pickCompatibleModel([{ value: 'sonnet' }], 'codex')).toBe('');
  });

  it('resolves authoritative execution backend from runtime protocol and agent identity', () => {
    expect(isWrapperAgentId('voxy-lead')).toBe(true);
    expect(isWrapperAgentId('dcc-main')).toBe(true);
    expect(isWrapperAgentId('claude-lead')).toBe(false);

    // Runtime protocol overrides stale catalog and wrapper config values.
    expect(
      resolveExecutionBackend({
        agentId: 'voxy-lead',
        runtimes: [
          {
            agent_id: 'voxy-lead',
            entrypoints: {
              acp: { available: true, configured: true, protocol: 'claude-cli' },
            },
          },
        ],
        catalogBackend: 'codex',
        runtimeConfigBackend: 'codex',
      }),
    ).toBe('claude-code');

    expect(
      resolveExecutionBackend({
        agentId: 'voxy-lead',
        runtimes: [
          {
            agent_id: 'voxy-lead',
            entrypoints: {
              acp: { available: false, configured: false, protocol: 'claude-cli' },
              model: { available: true, configured: true, protocol: 'codex-app-server' },
            },
          },
        ],
        catalogBackend: 'claude-code',
        runtimeConfigBackend: 'claude-code',
      }),
    ).toBe('codex');

    // Non-wrapper agents never inherit the personal wrapper's runtimeConfig.backend.
    expect(
      resolveExecutionBackend({
        agentId: 'claude-lead',
        runtimeConfigBackend: 'codex',
      }),
    ).toBe('claude-code');
    expect(
      resolveExecutionBackend({
        agentId: 'codex-specialist',
        runtimeConfigBackend: 'claude-code',
      }),
    ).toBe('codex');
    expect(
      resolveExecutionBackend({
        agentId: 'custom-specialist',
        runtimeConfigBackend: 'codex',
      }),
    ).toBeUndefined();

    // Wrapper agents fall back to catalogBackend then runtimeConfigBackend when no runtime exists.
    expect(
      resolveExecutionBackend({
        agentId: 'voxy-lead',
        runtimeConfigBackend: 'codex',
      }),
    ).toBe('codex');
  });
});
