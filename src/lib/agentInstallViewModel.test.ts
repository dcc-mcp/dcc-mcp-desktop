import { describe, expect, it } from 'vitest';
import { buildAgentInstallTool } from './agentInstallViewModel';
import type { AgentInstallPlan } from '../api/agentInstall';

const plan: AgentInstallPlan = {
  id: 'codex', displayName: 'Codex', support: 'vx', officialUrl: 'https://openai.com/codex',
  vxTool: 'codex', displayCommand: 'vx install codex', scope: 'vx_managed', managedEntrypointAvailable: true,
  executionAllowed: true,
};

describe('agent install panel view model', () => {
  it('keeps native installation ahead of managed fallback', () => {
    const view = buildAgentInstallTool(plan, {
      id: 'codex', display_name: 'Codex', version: '1', installed: true, connected: true,
      config_path: null, supported_ingress: ['cli'], executable: 'C:\\Tools\\codex.exe',
      managed_executable: 'C:\\Dcc Buddy\\managed\\codex.exe',
    });
    expect(view.status).toBe('conflict');
    expect(view.runtime?.selectedSource).toBe('native');
    expect(view.capabilities.canInstall).toBe(false);
  });

  it('shows a verified managed install as installed with an absolute command', () => {
    const view = buildAgentInstallTool(plan, {
      id: 'codex', display_name: 'Codex', version: 'VX managed', installed: true, connected: false,
      config_path: null, supported_ingress: ['cli'], managed_executable: 'C:\\Dcc Buddy\\managed\\codex.exe',
    });
    expect(view.status).toBe('installed');
    expect(view.command).toContain('Dcc Buddy');
  });

  it('does not enable install when VX is blocked', () => {
    const view = buildAgentInstallTool({ ...plan, executionAllowed: false }, undefined);
    expect(view.status).toBe('unavailable');
    expect(view.capabilities.canInstall).toBe(false);
    expect(view.capabilities.canCopyInstallCommand).toBe(true);
  });
});
