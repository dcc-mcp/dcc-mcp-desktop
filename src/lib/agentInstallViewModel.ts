import type { AgentInstallPlan, AgentInstallResult, AgentInstallResultStatus } from '../api/agentInstall';
import type { DetectedAgent } from '../types/agent';

const INSTALL_FAILURE_STATUSES = new Set<AgentInstallResultStatus>([
  'failed',
  'timed_out_or_failed',
  'vx_missing',
  'vx_source_untrusted',
  'managed_copy_failed',
  'managed_copy_unverified',
  'managed_path_unavailable',
  'managed_install_blocked',
  'dependency_install_failed',
]);

const ERROR_DETAIL_BY_STATUS: Partial<Record<AgentInstallResultStatus, string>> = {
  failed: 'Installation failed. Check the runtime environment and retry.',
  timed_out_or_failed: 'Installation timed out or failed before verification completed.',
  vx_missing: 'A trusted VX binary was not found on this machine.',
  vx_source_untrusted: 'The detected VX binary does not match the pinned release digest.',
  managed_copy_failed: 'Failed to copy the pinned VX binary into the managed store.',
  managed_copy_unverified: 'The managed VX copy failed digest verification.',
  managed_path_unavailable: 'The managed VX directory is unavailable.',
  managed_install_blocked: 'The installed VX version would create shims outside the managed store.',
  dependency_install_failed: 'Installing a required prerequisite runtime failed.',
};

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
    canReportFeedback: boolean;
    canSelectRuntime: boolean;
  };
}

export function buildAgentInstallTool(
  plan: AgentInstallPlan,
  detected?: DetectedAgent,
  lastResult?: AgentInstallResult,
): AgentInstallToolModel {
  const native = detected?.executable ?? null;
  const managed = detected?.managed_executable ?? detected?.preferred_executable ?? plan.managedExecutable ?? null;
  const verifiedManaged = Boolean(lastResult?.verifiedByVx || managed);
  const conflict = Boolean(native && managed && native !== managed);
  const installable = plan.support === 'vx' && plan.executionAllowed === true && !native && !verifiedManaged;
  const installFailed = Boolean(
    !native && lastResult && INSTALL_FAILURE_STATUSES.has(lastResult.status),
  );
  const status = installFailed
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
    errorDetail: installFailed && lastResult ? ERROR_DETAIL_BY_STATUS[lastResult.status] : undefined,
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
      canInstall: status === 'installable',
      canRetry: status === 'install-failed',
      canRecheck: status !== 'install-failed',
      canCopyInstallCommand: Boolean(plan.displayCommand),
      canCopyCommand: Boolean(plan.displayCommand || native || managed),
      canOpenOfficialDownload: plan.support === 'official',
      canReportFeedback: false,
      canSelectRuntime: false,
    },
  };
}

export function withInstallingState<
  T extends {
    status: string;
    capabilities?: {
      canInstall?: boolean;
      canRetry?: boolean;
      canRecheck?: boolean;
    };
  },
>(tool: T): Omit<T, 'status'> & { status: 'installing' } {
  return {
    ...tool,
    status: 'installing',
    capabilities: {
      ...tool.capabilities,
      canInstall: false,
      canRetry: false,
      canRecheck: false,
    },
  };
}

export function reconcileAgentInstallResults(
  current: Record<string, AgentInstallResult>,
  agents: readonly DetectedAgent[],
  plans: readonly AgentInstallPlan[],
  clearToolId?: string,
): Record<string, AgentInstallResult> {
  let changed = false;
  const next: Record<string, AgentInstallResult> = {};
  for (const [id, result] of Object.entries(current)) {
    if (clearToolId && id === clearToolId) {
      changed = true;
      continue;
    }
    const detected = agents.find((agent) => agent.id === id);
    const plan = plans.find((item) => item.id === id);
    const hasNative = Boolean(detected?.executable);
    const hasManaged = Boolean(
      detected?.managed_executable || detected?.preferred_executable || plan?.managedExecutable,
    );
    if (hasNative || (result.verifiedByVx && !hasManaged)) {
      changed = true;
      continue;
    }
    next[id] = result;
  }
  return changed ? next : current;
}
