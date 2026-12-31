import type { AgentInstallPlan, AgentInstallResult, AgentInstallResultStatus } from '../api/agentInstall';
import type { DetectedAgent } from '../types/agent';
import { getAgentInstallPlan } from './agentInstallPlan';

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
  evidence: ReturnType<typeof installEvidence>['kind'];
  configured: boolean;
  status: 'installable' | 'not-installed' | 'installed' | 'install-failed' | 'invalid-config' | 'conflict' | 'unavailable';
  statusDetail?: string;
  errorDetail?: string;
  installCommand?: string;
  command?: string;
  officialDownloadLabel?: string;
  runtime?: {
    selectedSource?: 'native' | 'vx' | null;
    options: Array<{ source: 'native' | 'vx'; state: 'detected' | 'available' | 'unavailable' | 'conflict'; configuration?: 'preserved'; authentication: 'unknown' }>;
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

// The installation catalogue and the CLI bridge use different identifiers.
// WorkBuddy Desktop and CodeBuddy CLI deliberately remain separate products.
export const toolAliases: ReadonlyMap<string, string> = new Map([
  ['claude', 'claude-code'], ['gemini', 'gemini-cli'], ['copilot', 'github-copilot'],
  ['gh-copilot', 'github-copilot'], ['cursor-agent', 'cursor'], ['cursor-cli', 'cursor'],
  ['workbuddy-code', 'codebuddy'], ['codebuddy-code', 'codebuddy'], ['agy', 'antigravity'],
  ['qwen', 'qwen-code'], ['kimi', 'kimi-cli'], ['hermes', 'hermes-agent'],
]);

export function installToolId(id: string) {
  const key = id.trim().toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '');
  return toolAliases.get(key) ?? key;
}

function managedCommand(agent?: DetectedAgent) {
  const verified = agent?.detected_from?.includes('VX managed') || agent?.version === 'VX managed';
  return agent?.managed_executable?.trim() || (verified ? agent?.preferred_executable?.trim() : undefined);
}

function detectedCommand(agent: DetectedAgent) {
  return agent.executable?.trim() || managedCommand(agent) ||
    agent.detected_from?.some(hint => hint === 'local executable' || hint === 'desktop app');
}

// The browser bridge reports installation without publishing command paths.
// Native discovery also sets installed for configuration-only records.
function reportedInstall(agent?: DetectedAgent) {
  return agent?.installed && !/^(?:config detected|not[ _-](?:installed|detected))$/i.test(agent.version?.trim()) &&
    !agent.detected_from?.some(source => source === 'config' || source === 'not_executable');
}

/** A file outside the active search path establishes presence, never permission to run it. */
export function hasLocalProgram(agent?: DetectedAgent): boolean {
  return !!agent && !!(detectedCommand(agent) || agent.preferred_executable?.trim());
}

export function findDetectedAgent(agents: readonly DetectedAgent[], toolId: string) {
  const id = installToolId(toolId);
  const matches = agents.filter(agent => installToolId(agent.id) === id);
  return matches.find(agent => agent.executable?.trim()) ?? matches.find(detectedCommand) ??
    matches.find(reportedInstall) ?? matches.find(agent => agent.installed || agent.connected) ?? matches[0];
}

function sameCommand(native: string, managed: string) {
  const normalize = (path: string) => /^[a-z]:[\\/]/i.test(path)
    ? path.replaceAll('\\', '/').toLowerCase() : path;
  return normalize(native) === normalize(managed);
}

type ToolPlan = Pick<AgentInstallPlan, 'id' | 'displayName'> & Partial<AgentInstallPlan>;

function installEvidence(plan: ToolPlan, agent?: DetectedAgent, result?: AgentInstallResult) {
  const hints = agent?.detected_from ?? [];
  const native = agent?.executable?.trim();
  const managed = managedCommand(agent) || plan.managedExecutable?.trim();
  const verified = result?.agentId === plan.id && result.status === 'completed' && result.verifiedByVx;
  if (native) return { kind: 'native', command: native, conflict: !!managed && !sameCommand(native, managed) } as const;
  if (managed || verified) return { kind: 'managed', command: managed } as const;
  if (plan.id === 'node' && plan.nativePrerequisiteDetected) return { kind: 'prerequisite' } as const;
  if (hints.includes('local executable')) return { kind: 'local' } as const;
  if (hints.includes('desktop app')) return { kind: 'application' } as const;
  if (hints.includes('not_executable')) return { kind: 'blocked' } as const;
  if (reportedInstall(agent)) return { kind: 'reported' } as const;
  if (agent?.connected || hints.includes('config') || agent?.version === 'config detected') {
    return { kind: 'configuration' } as const;
  }
  if (agent?.preferred_executable?.trim()) return { kind: 'limited' } as const;
  if (plan.searchLimited || hints.includes('limited search')) return { kind: 'limited' } as const;
  return { kind: 'absent' } as const;
}

export function buildAgentInstallTool(
  plan: ToolPlan,
  detected?: DetectedAgent,
  lastResult?: AgentInstallResult,
): AgentInstallToolModel {
  const evidence = installEvidence(plan, detected, lastResult);
  const conflict = evidence.kind === 'native' && evidence.conflict;
  const command = 'command' in evidence ? evidence.command : undefined;
  const native = evidence.kind === 'native' || evidence.kind === 'local' || evidence.kind === 'prerequisite';
  const managed = evidence.kind === 'managed' || conflict;
  const absent = evidence.kind === 'absent';
  const failed = absent && lastResult?.agentId === plan.id && INSTALL_FAILURE_STATUSES.has(lastResult.status);
  const permitted = absent && plan.support === 'vx' && plan.executionAllowed === true;
  const official = absent && plan.support === 'official' && !!plan.officialUrl;
  const installCommand = absent ? plan.displayCommand ?? undefined : undefined;
  let status: AgentInstallToolModel['status'] = 'unavailable';
  if (conflict) status = 'conflict';
  else if (native || managed || evidence.kind === 'reported' || evidence.kind === 'application') status = 'installed';
  else if (failed) status = 'install-failed';
  else if (permitted) status = 'installable';
  else if (official) status = 'not-installed';
  return {
    id: plan.id,
    name: plan.displayName,
    evidence: evidence.kind,
    configured: detected?.connected === true,
    status,
    errorDetail: failed ? ERROR_DETAIL_BY_STATUS[lastResult.status] : undefined,
    installCommand,
    command,
    officialDownloadLabel: official ? 'Official download' : undefined,
    runtime: {
      selectedSource: command ? (native ? 'native' : 'vx') : null,
      options: [
        { source: 'native', state: native ? 'detected' : 'unavailable',
          configuration: detected?.connected ? 'preserved' : undefined, authentication: 'unknown' },
        { source: 'vx', state: managed ? (conflict ? 'conflict' : 'detected') : permitted ? 'available' : 'unavailable',
          authentication: 'unknown' },
      ],
    },
    capabilities: {
      canInstall: status === 'installable',
      canRetry: failed && permitted,
      canRecheck: !failed || !permitted,
      canCopyInstallCommand: !!installCommand,
      canCopyCommand: !!(installCommand || command),
      canOpenOfficialDownload: official,
      canReportFeedback: false,
      canSelectRuntime: false,
    },
  };
}

/** Additional detected tools are informational. They never create an installation recipe. */
export function installationRows(plans: readonly AgentInstallPlan[], agents: readonly DetectedAgent[]) {
  const rows: ToolPlan[] = [...plans];
  const seen = new Set(plans.map(plan => installToolId(plan.id)));
  for (const agent of agents) {
    const id = installToolId(agent.id);
    if (!id || seen.has(id)) continue;
    const known = getAgentInstallPlan(id);
    // A supported candidate can be listed without a recipe or any proof of installation.
    // Never give an unreported command the install permissions of the bundled catalog.
    if (!detectedCommand(agent) && !reportedInstall(agent) && id !== 'antigravity') continue;
    seen.add(id);
    rows.push({ id, displayName: known?.displayName || agent.display_name || id });
  }
  return rows;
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
    const plan = plans.find(item => item.id === id);
    const kind = plan && installEvidence(plan, findDetectedAgent(agents, id)).kind;
    if (!kind || result.agentId !== id || (result.verifiedByVx ? kind !== 'managed' : kind !== 'absent')) {
      changed = true;
      continue;
    }
    next[id] = result;
  }
  return changed ? next : current;
}
