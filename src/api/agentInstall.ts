import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from './workbenchCommands';
import { invalidateAgentScan } from './tauriCommands';

export type AgentInstallSupport = 'vx' | 'official';
export type AgentInstallResultStatus =
  | 'completed'
  | 'failed'
  | 'timed_out_or_failed'
  | 'vx_missing'
  | 'vx_source_untrusted'
  | 'managed_copy_failed'
  | 'managed_copy_unverified'
  | 'managed_path_unavailable'
  | 'managed_install_blocked'
  | 'dependency_install_failed'
  | 'official_only'
  | 'unsupported';

export interface AgentInstallPlan {
  id: string;
  displayName: string;
  support: AgentInstallSupport;
  officialUrl: string;
  vxTool: string | null;
  displayCommand: string | null;
  scope: 'vx_managed' | 'official';
  managedEntrypointAvailable: boolean;
  managedExecutable?: string | null;
  nativePrerequisiteDetected?: boolean;
  searchLimited?: boolean;
  executionAllowed?: boolean;
  blockedReason?: string | null;
}

export interface AgentInstallResult {
  agentId: string;
  status: AgentInstallResultStatus;
  scope: 'vx_managed' | 'official' | 'none';
  command: string | null;
  verifiedByVx: boolean;
  currentProcessAvailable: boolean;
  managedEntrypointAvailable: boolean;
  exitCode: number | null;
}

export async function listAgentInstallPlans(): Promise<AgentInstallPlan[]> {
  if (!isTauriRuntime()) return [];
  return invoke<AgentInstallPlan[]>('list_agent_install_plans');
}

export async function installAgentViaVx(agentId: string): Promise<AgentInstallResult> {
  if (!isTauriRuntime()) {
    return {
      agentId,
      status: 'unsupported',
      scope: 'none',
      command: null,
      verifiedByVx: false,
      currentProcessAvailable: false,
      managedEntrypointAvailable: false,
      exitCode: null,
    };
  }
  return invoke<AgentInstallResult>('install_agent_via_vx', { agentId })
    .finally(() => invalidateAgentScan());
}
