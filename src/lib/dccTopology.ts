import type { BuddyInstance, DccInstanceType } from '../types/workbench';

export interface DccInstanceGroup {
  root: BuddyInstance;
  children: BuddyInstance[];
}

export function normalizeDccInstanceType(raw?: string | null): DccInstanceType {
  const lower = (raw || '').trim().toLowerCase();
  if (lower === 'standalone') return 'standalone';
  if (lower === 'headless' || lower === 'batch' || lower === 'cli') return 'headless';
  if (lower === 'worker' || lower === 'farm' || lower === 'render' || lower === 'pdg') {
    return 'worker';
  }
  return 'gui';
}

export function isHeadlessDccInstance(
  inst: Pick<BuddyInstance, 'instanceType' | 'role'> | null | undefined,
): boolean {
  if (!inst) return false;
  const kind = normalizeDccInstanceType(inst.instanceType);
  if (kind !== 'gui') return true;
  const role = (inst.role || '').toLowerCase();
  return (
    role.includes('standalone') ||
    role.includes('headless') ||
    role.includes('worker') ||
    role.includes('batch')
  );
}

export function formatInstanceTypeBadge(
  inst: Pick<BuddyInstance, 'instanceType' | 'role'>,
): string | null {
  const kind = normalizeDccInstanceType(inst.instanceType);
  if (kind === 'standalone') return 'Standalone';
  if (kind === 'headless') return 'Headless';
  if (kind === 'worker') return 'Worker';
  const role = (inst.role || '').toLowerCase();
  if (role.includes('standalone')) return 'Standalone';
  if (role.includes('headless')) return 'Headless';
  if (role.includes('worker') || role.includes('batch')) return 'Worker';
  return null;
}

export function resolveGuiWindowPid(
  inst: Pick<BuddyInstance, 'hostPid' | 'pid' | 'name'> | null | undefined,
): number | undefined {
  if (!inst) return undefined;
  if (typeof inst.hostPid === 'number' && inst.hostPid > 0) return inst.hostPid;
  if (typeof inst.pid === 'number' && inst.pid > 0) return inst.pid;
  const match = inst.name?.match(/\bpid\s+(\d+)\b/i);
  return match ? Number(match[1]) : undefined;
}

/**
 * Group DCC-MCP instances into a deterministic Host -> Spawned Standalone/Worker hierarchy.
 *
 * Uses RFC-0007 lineage fields emitted by `dcc-mcp-gateway` (`parentPid`, `hostPid`, `launchId`,
 * `instanceType`) with cycle prevention so a main GUI host spawning multiple standalone workers
 * renders cleanly as one collapsible/indented family instead of flat indistinguishable rows.
 */
export function groupDccInstancesByParent(instances: readonly BuddyInstance[]): DccInstanceGroup[] {
  if (instances.length === 0) return [];

  // Index candidate parent hosts by process PID and launchId (prefer GUI hosts as parents).
  const byPid = new Map<number, BuddyInstance>();
  const guiByLaunchId = new Map<string, BuddyInstance>();

  const sortedForParents = [...instances].sort(
    (a, b) => Number(isHeadlessDccInstance(a)) - Number(isHeadlessDccInstance(b)),
  );
  for (const inst of sortedForParents) {
    if (typeof inst.hostPid === 'number' && inst.hostPid > 0 && !byPid.has(inst.hostPid)) {
      byPid.set(inst.hostPid, inst);
    }
    if (typeof inst.pid === 'number' && inst.pid > 0 && !byPid.has(inst.pid)) {
      byPid.set(inst.pid, inst);
    }
    if (inst.launchId && !isHeadlessDccInstance(inst) && !guiByLaunchId.has(inst.launchId)) {
      guiByLaunchId.set(inst.launchId, inst);
    }
  }

  const parentById = new Map<string, string>();
  for (const inst of instances) {
    if (!isHeadlessDccInstance(inst)) continue;

    let parent: BuddyInstance | undefined;
    if (typeof inst.parentPid === 'number' && inst.parentPid > 0) {
      const candidate = byPid.get(inst.parentPid);
      if (candidate && candidate.id !== inst.id) {
        parent = candidate;
      }
    }
    if (!parent && inst.launchId) {
      const candidate = guiByLaunchId.get(inst.launchId);
      if (candidate && candidate.id !== inst.id) {
        parent = candidate;
      }
    }
    if (!parent && typeof inst.hostPid === 'number' && inst.hostPid > 0) {
      const candidate = byPid.get(inst.hostPid);
      if (candidate && candidate.id !== inst.id && !isHeadlessDccInstance(candidate)) {
        parent = candidate;
      }
    }

    if (parent) {
      // Guard against cycles
      let cursor: string | undefined = parent.id;
      let cyclic = false;
      const visited = new Set<string>([inst.id]);
      while (cursor) {
        if (visited.has(cursor)) {
          cyclic = true;
          break;
        }
        visited.add(cursor);
        cursor = parentById.get(cursor);
      }
      if (!cyclic) {
        parentById.set(inst.id, parent.id);
      }
    }
  }

  // Collapse multi-hop children onto their ultimate root so UI depth stays clean (max 2 levels).
  const rootIdFor = (id: string): string => {
    let cur = id;
    while (parentById.has(cur)) {
      cur = parentById.get(cur)!;
    }
    return cur;
  };

  const childrenMap = new Map<string, BuddyInstance[]>();
  const roots: BuddyInstance[] = [];

  for (const inst of instances) {
    if (parentById.has(inst.id)) {
      const rootId = rootIdFor(inst.id);
      const list = childrenMap.get(rootId) ?? [];
      list.push(inst);
      childrenMap.set(rootId, list);
    } else {
      roots.push(inst);
    }
  }

  return roots.map((root) => ({
    root,
    children: childrenMap.get(root.id) ?? [],
  }));
}
