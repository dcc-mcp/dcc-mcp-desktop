import { captureDccRun, resolveDccRun } from './dccRunTarget';

/** Scoped chips are local turn metadata. They are not grants or bearer tokens. */
export interface ScopedSkill {
  id: string;
  kind: 'guidance' | 'instance';
  agentId: string;
  revision: number;
  app?: string;
  instanceId?: string;
  pid?: number;
}

type Selection = Parameters<typeof captureDccRun>[0];
type Route = ReturnType<typeof resolveDccRun>;
const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function captureSkill(id: string, kind: ScopedSkill['kind'], agentId: string,
  revision: number, state: Selection, surface: string): ScopedSkill | undefined {
  if (!agentId || !skillName.test(id) || id.length > 64) return;
  const route = resolveDccRun(captureDccRun(state, surface), state.instances);
  if (route.kind === 'unavailable' || (kind === 'instance' && route.kind !== 'online')) return;
  return {
    id, kind, agentId, revision,
    ...(route.kind === 'online' && { app: route.binding.app, instanceId: route.instance.id, pid: route.pid }),
  };
}

/** Never let a queued, retried or restored selection fall through to a different skill source. */
export function resolveSkills(ids: readonly string[], selected: readonly ScopedSkill[] | undefined, agentId: string,
  revision: number, route: Route) {
  const scoped = new Map((selected ?? []).map(item => [item.id, item]));
  if (scoped.size !== (selected?.length ?? 0) || new Set(ids).size !== ids.length) return;
  const guidance: string[] = [];
  const instance: string[] = [];
  const local: string[] = [];
  for (const id of ids) {
    const item = scoped.get(id);
    if (!item) { local.push(id); continue; }
    if (!skillName.test(id) || id.length > 64 || item.agentId !== agentId || item.revision !== revision ||
        route.kind === 'unavailable') return;
    if (item.kind === 'instance' || item.instanceId !== undefined) {
      if (route.kind !== 'online' || item.instanceId !== route.instance.id ||
          item.pid !== route.pid || item.app !== route.binding.app) return;
    } else if (route.kind !== 'unbound' || item.app !== undefined || item.pid !== undefined) return;
    if (item.kind === 'guidance') guidance.push(id);
    else if (item.kind === 'instance') instance.push(id);
    else return;
    scoped.delete(id);
  }
  if (scoped.size || guidance.length > 16) return;
  return { guidance, instance, local };
}
