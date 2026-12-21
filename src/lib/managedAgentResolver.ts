import type { DetectedAgent } from '../types/agent';

export type AgentCommandSource = 'native' | 'vx_managed' | 'unavailable';

export interface ResolvedAgentCommand {
  command: string | null;
  args: string[];
  source: AgentCommandSource;
  conflict: boolean;
}

/** Native installations win by default. VX is an explicit fallback with an absolute entrypoint. */
export function resolveAgentCommand(agent: Pick<DetectedAgent, 'executable' | 'preferred_executable' | 'managed_executable' | 'default_args'>): ResolvedAgentCommand {
  if (agent.executable) {
    return { command: agent.executable, args: agent.default_args ?? [], source: 'native', conflict: Boolean(agent.managed_executable && agent.managed_executable !== agent.executable) };
  }
  if (agent.preferred_executable ?? agent.managed_executable) {
    return { command: agent.preferred_executable ?? agent.managed_executable ?? null, args: agent.default_args ?? [], source: 'vx_managed', conflict: false };
  }
  return { command: null, args: agent.default_args ?? [], source: 'unavailable', conflict: false };
}
