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
    expect(view.capabilities.canCopyCommand).toBe(true);
    expect(view.capabilities.canSelectRuntime).toBe(false);
    expect(view.capabilities.canReportFeedback).toBe(false);
  });

  it('maps prerequisite and copy failures to install-failed', () => {
    for (const status of [
      'dependency_install_failed',
      'vx_missing',
      'vx_source_untrusted',
      'managed_copy_failed',
      'managed_copy_unverified',
      'managed_path_unavailable',
      'managed_install_blocked',
    ] as const) {
      const view = buildAgentInstallTool(plan, undefined, {
        agentId: 'codex',
        status,
        scope: 'vx_managed',
        command: 'vx install codex',
        verifiedByVx: false,
        currentProcessAvailable: false,
        managedEntrypointAvailable: false,
        exitCode: 1,
      });
      expect(view.status).toBe('install-failed');
      expect(view.errorDetail).toBeTruthy();
      expect(view.capabilities.canRetry).toBe(true);
      expect(view.capabilities.canReportFeedback).toBe(false);
    }
  });

  it('keeps completed but unverified installs distinct from failures', () => {
    const view = buildAgentInstallTool(plan, undefined, {
      agentId: 'codex',
      status: 'completed',
      scope: 'vx_managed',
      command: 'vx install codex',
      verifiedByVx: false,
      currentProcessAvailable: false,
      managedEntrypointAvailable: false,
      exitCode: 0,
    });
    expect(view.status).toBe('installable');
    expect(view.errorDetail).toBeUndefined();
  });

  it('does not let a retained failure override a newly detected native install', () => {
    const view = buildAgentInstallTool(
      plan,
      {
        id: 'codex',
        display_name: 'Codex',
        version: '1',
        installed: true,
        connected: false,
        config_path: null,
        supported_ingress: ['cli'],
        executable: 'C:\\Tools\\codex.exe',
      },
      {
        agentId: 'codex',
        status: 'dependency_install_failed',
        scope: 'vx_managed',
        command: 'vx install codex',
        verifiedByVx: false,
        currentProcessAvailable: false,
        managedEntrypointAvailable: false,
        exitCode: 1,
      },
    );
    expect(view.status).toBe('installed');
    expect(view.errorDetail).toBeUndefined();
  });
});
