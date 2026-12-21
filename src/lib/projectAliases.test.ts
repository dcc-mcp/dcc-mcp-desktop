import { describe, expect, it } from 'vitest';
import {
  defaultProjectLabel,
  normalizeProjectKey,
  resolveProjectDisplayName,
  resolveThreadPlatformBadge,
  saveProjectAlias,
} from './projectAliases';

describe('projectAliases', () => {
  it('normalizes Windows and POSIX paths consistently', () => {
    expect(normalizeProjectKey('G:\\PycharmProjects\\github\\stagecut\\')).toBe(
      'g:/pycharmprojects/github/stagecut',
    );
    expect(normalizeProjectKey('\\\\?\\F:\\github\\dcc-mcp-monica/')).toBe(
      'f:/github/dcc-mcp-monica',
    );
    expect(defaultProjectLabel('G:\\PycharmProjects\\github\\maya-assistant\\')).toBe(
      'maya-assistant',
    );
    expect(defaultProjectLabel('')).toBe('General');
  });

  it('saves and resolves custom display aliases without altering disk paths', () => {
    let map = saveProjectAlias('G:\\PycharmProjects\\github\\stagecut', 'StageCut Video', {});
    expect(resolveProjectDisplayName('g:/PycharmProjects/github/stagecut/', map)).toBe(
      'StageCut Video',
    );

    // Reverting to default folder name removes the override cleanly
    map = saveProjectAlias('G:\\PycharmProjects\\github\\stagecut', 'stagecut', map);
    expect(resolveProjectDisplayName('G:\\PycharmProjects\\github\\stagecut', map)).toBe(
      'stagecut',
    );
  });

  it('resolves per-thread owning agent platform badges cleanly', () => {
    const agents = [
      { id: 'agy-1', name: 'Antigravity', provider: 'antigravity', type: 'external' },
      { id: 'codex-1', name: 'Codex', provider: 'openai-codex', type: 'external' },
      { id: 'claude-1', name: 'Claude Code', provider: 'anthropic', type: 'external' },
      { id: 'voxy-lead', name: 'DCC Buddy', provider: 'cuemesh', type: 'lead' },
    ];

    expect(
      resolveThreadPlatformBadge({ agentId: 'agy-1', title: 'UI Polish' }, agents).id,
    ).toBe('antigravity');
    expect(
      resolveThreadPlatformBadge({ agentId: 'codex-1', title: 'Refactor' }, agents).id,
    ).toBe('codex');
    expect(
      resolveThreadPlatformBadge({ agentId: 'claude-1', title: 'Review' }, agents).id,
    ).toBe('claude');
    expect(
      resolveThreadPlatformBadge(
        { agentId: 'unknown', importSource: 'openclaw', title: 'Imported' },
        agents,
      ).id,
    ).toBe('openclaw');
    expect(
      resolveThreadPlatformBadge({ agentId: 'voxy-lead', title: 'Main' }, agents).id,
    ).toBe('cuemesh');
  });
});
