export function pinMainAgentFirst<T extends { id: string }>(agents: readonly T[], mainAgentId?: string): T[] {
  const mainAgent = mainAgentId ? agents.find(({ id }) => id === mainAgentId) : undefined;
  if (!mainAgent) return [...agents];
  return [mainAgent, ...agents.filter((agent) => agent !== mainAgent)];
}
