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

export interface RunningDccWindowLike {
  dccApp: string;
  pid: number;
  title: string;
}

export interface SpacesDccChildItem {
  id: string;
  dccApp: string;
  label: string;
  subtitle?: string;
  connected: boolean;
  pid?: number;
  port?: number;
  badge?: string | null;
  rawName: string;
  scene?: string;
}

export interface SpacesDccAppGroup {
  dccApp: string;
  displayName: string;
  hasConnected: boolean;
  items: SpacesDccChildItem[];
}

const DCC_DISPLAY_NAMES: Record<string, string> = Object.assign(Object.create(null), {
  speedtree: 'SpeedTree',
  maya: 'Maya',
  blender: 'Blender',
  houdini: 'Houdini',
  '3dsmax': '3ds Max',
  unreal: 'Unreal Engine',
  unity: 'Unity',
  photoshop: 'Photoshop',
  nuke: 'Nuke',
  cinema4d: 'Cinema 4D',
  zbrush: 'ZBrush',
  krita: 'Krita',
  substance3dpainter: 'Substance Painter',
  substance3ddesigner: 'Substance Designer',
  marmoset: 'Marmoset',
  godot: 'Godot',
  katana: 'Katana',
  mari: 'Mari',
});

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function formatDccAppDisplayName(dccApp: string): string {
  const key = dccApp.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (Object.prototype.hasOwnProperty.call(DCC_DISPLAY_NAMES, key)) {
    return DCC_DISPLAY_NAMES[key];
  }
  const lower = dccApp.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(DCC_DISPLAY_NAMES, lower)) {
    return DCC_DISPLAY_NAMES[lower];
  }
  if (!lower) return 'DCC';
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function cleanSceneBasename(raw?: string | null): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed || /^connected$/i.test(trimmed) || /^untitled$/i.test(trimmed)) return '';
  const base = trimmed.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || trimmed;
  return base;
}

/**
 * Derive a distinct, human-readable instance label for a DCC entry inside a grouped Spaces row
 * so multiple windows of the same DCC (e.g. 4 SpeedTree processes) never display identical names.
 */
export function resolveDistinctDccInstanceLabel(
  entry: {
    dccApp: string;
    name?: string | null;
    scene?: string | null;
    port?: number;
    pid?: number;
  },
  index: number,
): string {
  const sceneBase = cleanSceneBasename(entry.scene);
  if (sceneBase) return sceneBase;

  const appDisplay = formatDccAppDisplayName(entry.dccApp).toLowerCase();
  const appKey = entry.dccApp.trim().toLowerCase();
  const cleanedName = (entry.name || '').trim();
  if (
    cleanedName &&
    cleanedName.toLowerCase() !== appKey &&
    cleanedName.toLowerCase() !== appDisplay
  ) {
    // Strip redundant leading app name prefix like "SpeedTree - oak.spm" -> "oak.spm"
    const prefixRe = appKey ? new RegExp(`^${escapeRegExp(appKey)}\\s*[-–—:|·]\\s*`, 'i') : null;
    const stripped = (prefixRe ? cleanedName.replace(prefixRe, '') : cleanedName).trim();
    if (stripped && stripped.toLowerCase() !== appKey && stripped.toLowerCase() !== appDisplay) {
      return stripped;
    }
  }

  if (typeof entry.port === 'number' && entry.port > 0) {
    return `Instance #${index + 1} · :${entry.port}`;
  }
  if (typeof entry.pid === 'number' && entry.pid > 0) {
    return `Instance #${index + 1} · PID ${entry.pid}`;
  }
  return `Instance #${index + 1}`;
}

/**
 * Aggregate both gateway-connected DCC instances and detected local running DCC windows
 * by normalized DCC application name (Task-Manager collapsible group style).
 */
export function groupSpacesDccEntries(
  instances: readonly BuddyInstance[],
  runningDccWindows: readonly RunningDccWindowLike[] = [],
): SpacesDccAppGroup[] {
  const groups = new Map<string, SpacesDccAppGroup>();

  const ensureGroup = (dccApp: string): SpacesDccAppGroup => {
    const key = dccApp.trim().toLowerCase() || 'dcc';
    let group = groups.get(key);
    if (!group) {
      group = {
        dccApp: key,
        displayName: formatDccAppDisplayName(dccApp),
        hasConnected: false,
        items: [],
      };
      groups.set(key, group);
    }
    return group;
  };

  for (const inst of instances) {
    const group = ensureGroup(inst.dccApp);
    if (inst.online !== false) {
      group.hasConnected = true;
    }
    const guiPid = resolveGuiWindowPid(inst);
    const parsedPort = Number.parseInt(String(inst.port ?? ''), 10);
    const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : undefined;
    const badge = formatInstanceTypeBadge(inst);
    const label = resolveDistinctDccInstanceLabel(
      { dccApp: inst.dccApp, name: inst.name, scene: inst.scene, port, pid: guiPid },
      group.items.length,
    );
    const rawSubtitle = port ? `:${port}` : guiPid ? `PID ${guiPid}` : undefined;
    group.items.push({
      id: inst.id,
      dccApp: group.dccApp,
      label,
      subtitle: rawSubtitle && !label.includes(rawSubtitle) ? rawSubtitle : undefined,
      connected: inst.online !== false,
      pid: guiPid,
      port,
      badge,
      rawName: inst.name,
      scene: inst.scene,
    });
  }

  for (const win of runningDccWindows) {
    const key = win.dccApp.trim().toLowerCase();
    const alreadyCovered = instances.some((inst) => {
      if (inst.dccApp.trim().toLowerCase() !== key) return false;
      const guiPid = resolveGuiWindowPid(inst);
      return guiPid == null || guiPid === win.pid;
    });
    if (alreadyCovered) continue;

    const group = ensureGroup(win.dccApp);
    const label = resolveDistinctDccInstanceLabel(
      { dccApp: win.dccApp, name: win.title, pid: win.pid },
      group.items.length,
    );
    const winSubtitle = `PID ${win.pid}`;
    group.items.push({
      id: `local-${key}-${win.pid}`,
      dccApp: key,
      label,
      subtitle: !label.includes(winSubtitle) ? winSubtitle : undefined,
      connected: false,
      pid: win.pid,
      badge: null,
      rawName: win.title || group.displayName,
    });
  }

  return Array.from(groups.values()).sort(
    (a, b) =>
      Number(b.hasConnected) - Number(a.hasConnected) ||
      b.items.length - a.items.length ||
      a.displayName.localeCompare(b.displayName),
  );
}
