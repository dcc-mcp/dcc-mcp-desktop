import type { CueMeshClient } from '../../../api/cuemeshClient';
import { getBuiltInRuntimeOption } from '../../../lib/runtimeCatalog';
import type { CueMeshAgentProfile, CueMeshRuntimeEntry } from '../../../types/workbench';

export function runtimeAgentIds(engine: string): string[] {
  const option = getBuiltInRuntimeOption(engine);
  if (!option) return [];
  if (engine === 'claude-code') return [option.agentId, 'dcc-main', 'claude-code'];
  if (engine === 'workbuddy') return ['workbuddy', 'workbuddy-code', option.agentId];
  return [option.agentId];
}

export function checkingAgent(
  ids: string[], agents: readonly CueMeshAgentProfile[], runtimes: readonly CueMeshRuntimeEntry[],
) {
  return ids.some(id => {
    const profiles = agents.filter(row => row.id === id);
    const entries = runtimes.filter(row => row.agent_id === id);
    if (profiles.length !== 1 || profiles[0].enabled === false ||
        entries.length !== 1 || entries[0].access_mode === 'disabled') return false;
    return profiles[0].available_pending === true || entries[0].availability === 'checking';
  });
}

type Inventory = { runtimes: readonly CueMeshRuntimeEntry[] };
type Discovery<T extends Inventory> = Pick<CueMeshClient, 'listAgents'> & {
  listRuntimes(refresh: boolean): Promise<T>;
};

// A runtime probe can expire between opening the menu and pressing Confirm.
// Only re-read a pending target. Never retry a denial, a session creation or a configuration write.
export async function readRuntimeDirectory<T extends Inventory>(
  client: Discovery<T>, ids: string[], current: () => boolean, refresh = false,
) {
  if (refresh && current()) await client.listRuntimes(true);
  const deadline = Date.now() + 12_000;
  for (const pause of [0, 250, 500, 1000, 1500, 2000, 3000, 3500]) {
    if (pause) await new Promise(resolve => setTimeout(resolve, pause));
    if (!current() || Date.now() >= deadline) return;
    const [agents, inventory] = await Promise.all([
      client.listAgents(AbortSignal.timeout(5000)), client.listRuntimes(false),
    ]);
    if (!current()) return;
    if (!checkingAgent(ids, agents, inventory.runtimes)) return { agents, inventory };
  }
}
