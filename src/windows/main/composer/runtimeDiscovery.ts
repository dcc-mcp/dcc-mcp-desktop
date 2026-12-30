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

const TIMEOUT = Symbol('runtime-discovery-timeout');

async function withDeadline<R>(promise: Promise<R>, deadline: number): Promise<R | typeof TIMEOUT> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    promise.catch(() => {});
    return TIMEOUT;
  }
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guarded: Promise<R | typeof TIMEOUT> = promise.catch((err): typeof TIMEOUT => {
    if (timedOut) return TIMEOUT;
    throw err;
  });
  try {
    return await Promise.race([
      guarded,
      new Promise<typeof TIMEOUT>(resolve => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve(TIMEOUT);
        }, remaining);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// A runtime probe can expire between opening the menu and pressing Confirm.
// Only re-read a pending target. Never retry a denial, a session creation or a configuration write.
export async function readRuntimeDirectory<T extends Inventory>(
  client: Discovery<T>, ids: string[], current: () => boolean, refresh = false,
) {
  const deadline = Date.now() + 12_000;
  if (refresh && current()) {
    const refreshed = await withDeadline(client.listRuntimes(true), deadline);
    if (refreshed === TIMEOUT) return;
  }
  for (const pause of [0, 250, 500, 1000, 1500, 2000, 3000, 3500]) {
    if (pause) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return;
      await new Promise(resolve => setTimeout(resolve, Math.min(pause, remaining)));
    }
    if (!current() || Date.now() >= deadline) return;
    const result = await withDeadline(
      Promise.all([client.listAgents(AbortSignal.timeout(5000)), client.listRuntimes(false)]),
      deadline,
    );
    if (result === TIMEOUT || !current()) return;
    const [agents, inventory] = result;
    if (!checkingAgent(ids, agents, inventory.runtimes)) return { agents, inventory };
  }
}
