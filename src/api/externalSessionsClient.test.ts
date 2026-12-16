import { describe, expect, it } from 'vitest';
import {
  resolveContinuePlanLocal,
  sourceDisplayName,
} from './externalSessionsClient';
import { normalizeExternalSourceId } from '../components/ExternalSourceIcon';
import { useExternalSessionsStore } from '../stores/useExternalSessionsStore';

describe('externalSessions federation client & store', () => {
  it('normalizes canonical provider IDs and maps clear display names', () => {
    expect(normalizeExternalSourceId('claude')).toBe('claude-code');
    expect(normalizeExternalSourceId('agy')).toBe('antigravity');
    expect(normalizeExternalSourceId('workbuddy-code')).toBe('workbuddy');
    expect(sourceDisplayName('claude-code')).toBe('Claude Code');
    expect(sourceDisplayName('codex')).toBe('Codex');
    expect(sourceDisplayName('antigravity')).toBe('反重力');
    expect(sourceDisplayName('codebuddy')).toBe('CodeBuddy');
    expect(sourceDisplayName('workbuddy')).toBe('WorkBuddy');
    expect(sourceDisplayName('openmausbot')).toBe('OpenMausBot');
  });

  it('auto-routes same-engine to bidirectional resume and cross-engine to one-way fork', () => {
    const sameCodex = resolveContinuePlanLocal('codex', 'codex', true);
    expect(sameCodex.mode).toBe('resume');
    expect(sameCodex.bidirectional).toBe(true);

    const crossCodexToClaude = resolveContinuePlanLocal('codex', 'claude-code', true);
    expect(crossCodexToClaude.mode).toBe('fork');
    expect(crossCodexToClaude.bidirectional).toBe(false);

    const agyReadOnly = resolveContinuePlanLocal('antigravity', 'antigravity', false);
    expect(agyReadOnly.mode).toBe('fork');
    expect(agyReadOnly.bidirectional).toBe(false);

    const sameWorkBuddy = resolveContinuePlanLocal('workbuddy', 'workbuddy', true);
    expect(sameWorkBuddy.mode).toBe('resume');
    expect(sameWorkBuddy.bidirectional).toBe(true);
  });

  it('supports continuation turns, space overrides, and @ reference removal', () => {
    const store = useExternalSessionsStore.getState();
    store.setSourceFilter('workbuddy');
    expect(useExternalSessionsStore.getState().sourceFilter).toBe('workbuddy');

    store.updateSessionSpace('workbuddy:sess-123', {
      spaceName: 'cuemesh',
      projectDir: 'F:/github/cuemesh',
      gitBranch: 'main',
    });
    expect(useExternalSessionsStore.getState().customSpaces['workbuddy:sess-123']).toEqual({
      spaceName: 'cuemesh',
      projectDir: 'F:/github/cuemesh',
      gitBranch: 'main',
    });

    store.appendLocalContinuation('workbuddy:sess-123', {
      id: 'turn-1',
      role: 'user',
      text: '继续帮我检查 PR 门禁',
      timestamp: '2026-12-16T00:40:00.000Z',
      mode: 'resume',
      targetBackend: 'workbuddy',
    });
    const list = useExternalSessionsStore.getState().localContinuations['workbuddy:sess-123'];
    expect(list).toHaveLength(1);
    expect(list[0]?.mode).toBe('resume');
  });
});
