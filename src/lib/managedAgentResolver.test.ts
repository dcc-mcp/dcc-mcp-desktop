import { describe, expect, it } from 'vitest';
import { resolveAgentCommand } from './managedAgentResolver';

describe('managed agent command resolution', () => {
  it('prefers an existing native command over a VX fallback', () => {
    const result = resolveAgentCommand({
      executable: 'C:\\Tools\\codex.exe',
      managed_executable: 'C:\\Users\\me\\.vx\\bin\\codex.exe',
      preferred_executable: null,
      default_args: ['--acp'],
    });
    expect(result).toMatchObject({ command: 'C:\\Tools\\codex.exe', source: 'native', conflict: true });
  });

  it('uses an absolute VX entrypoint when no native command exists', () => {
    const result = resolveAgentCommand({
      executable: null,
      managed_executable: 'C:\\Users\\me\\.vx\\bin\\claude.exe',
      preferred_executable: 'C:\\Users\\me\\.vx\\bin\\claude.exe',
      default_args: [],
    });
    expect(result).toMatchObject({ command: 'C:\\Users\\me\\.vx\\bin\\claude.exe', source: 'vx_managed', conflict: false });
  });

  it('does not guess a same-name agent.exe', () => {
    const result = resolveAgentCommand({ executable: null, managed_executable: null, preferred_executable: null, default_args: [] });
    expect(result).toMatchObject({ command: null, source: 'unavailable' });
  });
});
