import { hasLocalProgram, installToolId } from './agentInstallViewModel';
import type { DetectedAgent } from '../types/agent';
import type { AgentPlatformId } from '../types/guidance';
import type { CueMeshAgentProfile, CueMeshRuntimeEntry } from '../types/workbench';

const probeStates = [
  'available', 'checking', 'needs_login', 'needs_configuration',
  'needs_verification', 'unavailable', 'missing',
] as const;
type ProbeState = typeof probeStates[number];
export type Readiness = ProbeState | 'not_executable' | 'offline';

export interface AssistantInventory {
  probes: Array<{ id: string; availability: ProbeState }>;
  installed: string[];
  pending: boolean;
  serviceDefault?: string;
}

export function readInventory(data: {
  local_discovery?: { runtimes?: Array<{ id?: unknown; availability?: unknown }> } | null;
  discovery_pending?: unknown;
  default_agent_id?: unknown;
  installed_commands?: Array<{ id: string }>;
}): AssistantInventory {
  const rows = data.local_discovery?.runtimes;
  return {
    probes: Array.isArray(rows) ? rows.flatMap(row =>
      typeof row?.id === 'string' && probeStates.includes(row.availability as ProbeState)
        ? [{ id: row.id, availability: row.availability as ProbeState }] : []) : [],
    installed: Array.isArray(data.installed_commands)
      ? data.installed_commands.flatMap(item => typeof item?.id === 'string' ? [item.id] : []) : [],
    pending: data.discovery_pending === true,
    serviceDefault: typeof data.default_agent_id === 'string' ? data.default_agent_id : undefined,
  };
}

// Only canonical runtime identifiers and known command aliases. Model names,
// marketing labels and config folders are never evidence of chat admission.
const aliases: Record<string, string> = {
  'codebuddy': 'workbuddy', 'workbuddy-code': 'workbuddy', 'codebuddy-code': 'workbuddy',
  'claude': 'claude-code', 'claude-lead': 'claude-code',
  'grok-bot': 'grok', 'grokbot': 'grok', 'github-copilot': 'copilot',
  'gh-copilot': 'copilot', 'agy': 'antigravity', 'dsh': 'deepseek',
};

function canonical(id: string) {
  const key = id.toLowerCase();
  return Object.hasOwn(aliases, key) ? aliases[key] : key;
}

interface Environment {
  agents: readonly CueMeshAgentProfile[];
  runtimes: readonly CueMeshRuntimeEntry[];
  detected: readonly DetectedAgent[];
  inventory?: AssistantInventory;
  online: boolean;
  preferredId?: string;
}

export function assistantReadiness(env: Environment) {
  const { agents, runtimes, inventory, detected, online, preferredId } = env;
  const localState = (id: string): Readiness => {
    const same = (key: string) => canonical(key) === id;
    const probes = inventory?.probes.filter(item => same(item.id)) ?? [];
    const probe = probes[0];
    if (online && id === 'antigravity' && probes.some(item => item.availability !== probe.availability)) {
      return 'needs_verification';
    }
    if (online && probe && probe.availability !== 'missing') return probe.availability;
    // File extensions identify installed programs, never service identities or admission probes.
    const sameProgram = (key: string) => same(key) || (id === 'antigravity' && installToolId(key) === id);
    const candidates = detected.filter(item => sameProgram(item.id));
    if (candidates.some(hasLocalProgram) || (online && inventory?.installed.some(sameProgram))) {
      return online ? 'needs_verification' : 'offline';
    }
    if (candidates.some(item => item.detected_from?.includes('not_executable'))) return 'not_executable';
    if (candidates.some(item => item.installed)) return 'needs_configuration';
    return 'missing';
  };
  const choices = online ? agents.flatMap(agent => {
    if (!agent.id || agent.available_pending || agent.available === false ||
      !(agent.can_chat ?? (agent.capabilities?.acp === 'supported'))) return [];
    const runtime = runtimes.find(row => row.agent_id === agent.id);
    const entry = [runtime?.entrypoints?.acp, runtime?.entrypoints?.model]
      .find(row => row?.available === true && row.configured === true);
    if (!entry) return [];
    // Desktop wrappers have no probe ID of their own. Match their declared
    // runtime protocol, which follows the actual manifest even after edits.
    const wrapper = ['voxy-lead', 'dcc-main'].includes(agent.id);
    const platform = wrapper && entry.transport === 'command'
      ? ({ 'codex-app-server': 'codex', 'claude-cli': 'claude-code' }[entry.protocol ?? ''] ?? canonical(agent.id))
      : canonical(agent.id);
    if (entry.transport === 'command') {
      // For commands the legacy service can return available from PATH alone.
      if (localState(platform) !== 'available') return [];
      return [{ agent, platform, local: true }];
    }
    if (!['endpoint', 'model-api', 'workbuddy-enterprise-acp'].includes(entry.transport ?? '') ||
      agent.available !== true) return [];
    return [{ agent, platform, local: false }];
  }) : [];
  const local = choices.filter(item => item.local);
  const remote = choices.filter(item => !item.local);
  const preferred = preferredId && choices.find(item => item.agent.id === preferredId);
  const recommendation = preferredId ? preferred || undefined :
    local.find(item => item.platform === 'workbuddy') ?? local[0] ??
    remote.find(item => item.platform === 'magpie') ?? remote[0];

  function status(id: AgentPlatformId): Readiness {
    if (id === 'cuemesh') {
      if (!online) return 'offline';
      return choices.length ? 'available' : 'needs_configuration';
    }
    if (choices.some(choice => choice.platform === id)) return 'available';
    const state = localState(id);
    if (state === 'available') return 'needs_configuration';
    if (state === 'missing' && !inventory?.probes.some(row => canonical(row.id) === id) &&
        runtimes.some(row => canonical(row.agent_id) === id)) {
      return online ? 'needs_configuration' : 'offline';
    }
    return state;
  }
  return { status, choices, recommendation, hasLocal: local.length > 0 };
}

export function startupAgents(
  agents: readonly Pick<CueMeshAgentProfile, 'id' | 'can_chat' | 'capabilities'>[],
  prefs: { leadAgentId?: string; activeAgentId?: string },
) {
  const exists = (id?: string) => agents.find(agent => agent.id === id)?.id;
  const lead = exists(prefs.leadAgentId) ?? exists('voxy-lead') ??
    agents.find(agent => agent.can_chat ?? (agent.capabilities?.acp === 'supported'))?.id ??
    agents[0]?.id ?? 'voxy-lead';
  return { lead, active: exists(prefs.activeAgentId) ?? lead };
}
