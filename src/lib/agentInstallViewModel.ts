import type { AgentInstallPlan, AgentInstallResult } from '../api/agentInstall';
import type { DetectedAgent } from '../types/agent';

export interface AgentInstallToolModel {
  id: string;
  name: string;
  status: 'installable' | 'not-installed' | 'installed' | 'install-failed' | 'invalid-config' | 'conflict' | 'unavailable';
  statusDetail?: string;
  errorDetail?: string;
  installCommand?: string;
  command?: string;
  officialDownloadLabel?: string;
  runtime?: {
    selectedSource?: 'native' | 'vx' | null;
    options: Array<{ source: 'native' | 'vx'; state: 'detected' | 'available' | 'unavailable' | 'conflict'; detail?: string; configuration: 'preserved' | 'missing' | 'conflict' | 'not-applicable' }>;
  };
  capabilities: {
    canInstall: boolean;
    canRetry: boolean;
    canRecheck: boolean;
    canCopyInstallCommand: boolean;
    canCopyCommand: boolean;
    canOpenOfficialDownload: boolean;
    canSelectRuntime: boolean;
  };
}

export function buildAgentInstallTool(
  plan: AgentInstallPlan,
  detected?: DetectedAgent,
  lastResult?: AgentInstallResult,
): AgentInstallToolModel {
  const native = detected?.executable ?? null;
  const managed = detected?.managed_executable ?? detected?.preferred_executable ?? null;
  const verifiedManaged = Boolean(lastResult?.verifiedByVx || managed);
  const conflict = Boolean(native && managed && native !== managed);
  const installable = plan.support === 'vx' && plan.executionAllowed === true && !native;
  const status = lastResult?.status === 'failed' || lastResult?.status === 'timed_out_or_failed'
    ? 'install-failed'
    : conflict
      ? 'conflict'
      : native || verifiedManaged
        ? 'installed'
        : installable
          ? 'installable'
          : plan.support === 'official'
            ? 'not-installed'
            : 'unavailable';
  const source = native ? 'native' : verifiedManaged ? 'vx' : null;
  return {
    id: plan.id,
    name: plan.displayName,
    status,
    statusDetail: conflict ? 'A native command is preserved. Select the managed entrypoint explicitly if needed.' : undefined,
    errorDetail: lastResult?.status === 'managed_install_blocked' ? 'The installed VX version would create shims outside the managed store.' : undefined,
    installCommand: plan.displayCommand ?? undefined,
    command: native ?? managed ?? undefined,
    officialDownloadLabel: plan.support === 'official' ? 'Official download' : undefined,
    runtime: {
      selectedSource: source,
      options: [
        { source: 'native', state: native ? 'detected' : 'unavailable', configuration: detected?.connected ? 'preserved' : 'not-applicable' },
        { source: 'vx', state: verifiedManaged ? (conflict ? 'conflict' : 'detected') : plan.executionAllowed ? 'available' : 'unavailable', configuration: 'not-applicable' },
      ],
    },
    capabilities: {
      canInstall: installable,
      canRetry: status === 'install-failed',
      canRecheck: status !== 'install-failed',
      canCopyInstallCommand: Boolean(plan.displayCommand),
      canCopyCommand: Boolean(native || managed),
      canOpenOfficialDownload: plan.support === 'official',
      canSelectRuntime: Boolean(native && verifiedManaged),
    },
  };
}
