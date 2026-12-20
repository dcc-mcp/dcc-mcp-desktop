import { describe, expect, it } from 'vitest';
import { isIncompatibleModelBackendPair } from './modelCompatibility';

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
});
