import type { BuddyRole } from '../types/buddy';
import { exactDccKey } from '../config/dccCatalog';
import type { VoxySkin } from '../types/workbench';
import { emitBuddyDaemonEvent } from '../api/tauriCommands';
import { isTauriRuntime } from '../api/workbenchCommands';

export type BuddyToolKind = 'mcp' | 'cua';

export interface BuddyDispatchDescriptor {
  toolKind: BuddyToolKind;
  role: BuddyRole;
  dccApp: string | null;
  skin: VoxySkin;
  gesture: string;
  label: string;
}

export interface ActiveBuddyDispatch {
  sessionId: string;
  toolId: string;
  toolName: string;
  toolKind: BuddyToolKind;
  role: BuddyRole;
  dccApp: string | null;
  skin: VoxySkin;
  gesture: string;
  label: string;
  status: 'running' | 'done' | 'failed';
  progress?: number;
  focusX?: number;
  focusY?: number;
  lookAtX?: number;
  lookAtY?: number;
  impression?: string;
  modifier?: string;
  subdLevel?: number;
  wireframe?: boolean;
  clickRay?: boolean;
  thought?: string;
  startedAt: number;
  updatedAt: number;
}

export interface RawToolEventInput {
  tool_id?: string;
  tool_name?: string;
  title?: string;
  tool_transport?: string;
  kind?: string;
  status?: string;
  dcc_app?: string;
  progress?: number;
  focus_x?: number;
  focus_y?: number;
  look_at_x?: number;
  look_at_y?: number;
  impression?: string;
  modifier?: string;
  subd_level?: number;
  wireframe?: boolean;
  click_ray?: boolean;
  thought?: string;
}

const DCC_MATCHERS: Array<{ app: string; pattern: RegExp; defaultRole: BuddyRole; defaultSkin: VoxySkin }> = [
  { app: 'blender', pattern: /\bblender\b|bpy|sculpt|subdiv|mesh_build/i, defaultRole: 'model', defaultSkin: 'classic' },
  { app: 'maya', pattern: /\bmaya\b|rigging|skin_cluster|joint|keyframe|camera_anim/i, defaultRole: 'rig', defaultSkin: 'fold' },
  { app: 'houdini', pattern: /\bhoudini\b|voronoi|rbd|fracture|dopnet|sop_|vellum|pyro/i, defaultRole: 'param', defaultSkin: 'chick' },
  { app: 'unreal', pattern: /\bunreal\b|\bue5?\b|sequencer|chaos|blueprint|level_actor/i, defaultRole: 'lookdev', defaultSkin: 'fold' },
  { app: 'speedtree', pattern: /\bspeedtree\b|\.spm\b|foliage_tree/i, defaultRole: 'model', defaultSkin: 'classic' },
  { app: '3dsmax', pattern: /\b3dsmax\b|\bmaxscript\b/i, defaultRole: 'model', defaultSkin: 'classic' },
  { app: 'cinema4d', pattern: /\bcinema\s*4d\b|\bc4d\b/i, defaultRole: 'model', defaultSkin: 'classic' },
  { app: 'zbrush', pattern: /\bzbrush\b|zscript/i, defaultRole: 'model', defaultSkin: 'classic' },
  { app: 'substance-designer', pattern: /\bsubstance\s*(?:3d\s*)?designer\b/i, defaultRole: 'lookdev', defaultSkin: 'fold' },
  { app: 'substance-painter', pattern: /\bsubstance\s*(?:3d\s*)?painter\b/i, defaultRole: 'lookdev', defaultSkin: 'fold' },
  { app: 'gaea', pattern: /\b(?:gaea|gaeaea)\b/i, defaultRole: 'param', defaultSkin: 'chick' },
  { app: 'marmoset', pattern: /\b(?:marmoset|toolbag)\b/i, defaultRole: 'lookdev', defaultSkin: 'fold' },
  { app: 'lumion', pattern: /\blumion\b/i, defaultRole: 'lookdev', defaultSkin: 'fold' },
  { app: 'nuke', pattern: /\bnuke\b|compositing/i, defaultRole: 'lookdev', defaultSkin: 'fold' },
  { app: 'photoshop', pattern: /\bphotoshop\b/i, defaultRole: 'lookdev', defaultSkin: 'fold' },
  { app: 'godot', pattern: /\bgodot\b|gdscript/i, defaultRole: 'lookdev', defaultSkin: 'fold' },
  { app: 'unity', pattern: /\bunity\b/i, defaultRole: 'lookdev', defaultSkin: 'fold' },
  { app: 'mari', pattern: /\bmari\b/i, defaultRole: 'lookdev', defaultSkin: 'fold' },
  { app: 'katana', pattern: /\bkatana\b/i, defaultRole: 'lookdev', defaultSkin: 'fold' },
  { app: 'clarisse', pattern: /\bclarisse\b/i, defaultRole: 'lookdev', defaultSkin: 'fold' },
  { app: 'browser', pattern: /\bbrowser\b|embedded_browser|webpage|webview|navigate_url/i, defaultRole: 'lead', defaultSkin: 'fold' },
];

export function activityHost(value?: string | null): string {
  const key = value?.trim().toLowerCase() || '';
  return key === 'ue4' ? 'unreal' : exactDccKey(key) ?? key;
}

export function inferDccAppFromTool(toolName?: string, title?: string, explicitDcc?: string): string | null {
  if (explicitDcc?.trim()) return activityHost(explicitDcc);
  // A tool namespace is stronger evidence than a file or product named in its title.
  const tool = (toolName ?? '').trim().toLowerCase().replace(/^mcp__/, '').replace(/^dcc_?mcp_+/, '');
  const prefix = tool.split(/__|[.:/]/, 1)[0];
  const host = exactDccKey(prefix) ?? exactDccKey(prefix.replaceAll('_', '-'));
  if (host) return host;
  const words = tool.replace(/[_.:/-]+/g, ' ');
  const named = DCC_MATCHERS.find(entry => words.startsWith(entry.app + ' '));
  if (named) return named.app;
  const combined = `${toolName || ''} ${title || ''} ${words}`;
  for (const matcher of DCC_MATCHERS) {
    if (matcher.pattern.test(combined)) {
      return matcher.app;
    }
  }
  return null;
}

export function inferRoleAndSkin(
  dccApp: string | null,
  toolName: string,
  title: string,
  toolKind: BuddyToolKind,
): { role: BuddyRole; skin: VoxySkin; gesture: string } {
  const combined = `${toolName} ${title}`.toLowerCase();
  if (toolKind === 'cua') {
    if (/type|input|key|space|press/.test(combined)) {
      return { role: 'lead', skin: 'fold', gesture: 'click' };
    }
    return { role: 'lead', skin: 'fold', gesture: 'dash' };
  }
  if (/skin|weight|paint(?!er)/.test(combined)) {
    return { role: 'skin', skin: 'fold', gesture: 'tweak' };
  }
  if (/rig|joint|bone|skeleton|ik|fk/.test(combined)) {
    return { role: 'rig', skin: 'fold', gesture: 'build' };
  }
  if (/lookdev|shader|material|light|render|level_actor|assemble_level/.test(combined)) {
    return { role: 'lookdev', skin: 'fold', gesture: 'tweak' };
  }
  if (/anim|keyframe|camera|playblast|jump|sequencer/.test(combined)) {
    return { role: 'anim', skin: 'fold', gesture: 'keyframe' };
  }
  if (/fracture|shatter|voronoi|rbd|sim|houdini|chaos|vfx|fx/.test(combined)) {
    return { role: 'param', skin: 'chick', gesture: 'build' };
  }
  if (/unreal|ue5|level/.test(combined)) {
    return { role: 'lookdev', skin: 'fold', gesture: 'tweak' };
  }
  if (/model|mesh|bevel|extrude|blender|sculpt|floor|ground/.test(combined)) {
    return { role: 'model', skin: 'classic', gesture: 'build' };
  }
  const byDcc = dccApp ? DCC_MATCHERS.find((m) => m.app === dccApp) : undefined;
  if (byDcc) {
    return { role: byDcc.defaultRole, skin: byDcc.defaultSkin, gesture: 'build' };
  }
  return { role: 'lead', skin: 'fold', gesture: 'run' };
}

/**
 * Strictly classify whether a tool event represents an explicit MCP or CUA dispatch.
 * Ordinary chat, plain shell commands, and non-MCP file edits return null so the
 * companion pet never appears outside confirmed MCP/CUA dispatches.
 */
export function classifyBuddyToolDispatch(input: RawToolEventInput): BuddyDispatchDescriptor | null {
  const toolName = String(input.tool_name || '').trim();
  const title = String(input.title || toolName || '').trim();
  const kind = String(input.kind || '').trim().toLowerCase();
  const transport = String(input.tool_transport || '').trim().toLowerCase();

  let toolKind: BuddyToolKind | null = null;
  if (kind === 'cua' || kind === 'dcc-cua' || /^(cua_|dcc_cua|ui_control|ui-control)/i.test(toolName)) {
    toolKind = 'cua';
  } else if (
    transport === 'mcp' ||
    kind === 'mcp' ||
    kind === 'mcptoolcall' ||
    /^(mcp__|dcc_|dccmcp_|blender_|maya_|houdini_|unreal_|ue_|speedtree_|3dsmax_|c4d_|zbrush_|substance_|nuke_|photoshop_|godot_|unity_|browser_)/i.test(
      toolName,
    )
  ) {
    toolKind = 'mcp';
  }

  if (!toolKind) {
    return null;
  }

  const dccApp = inferDccAppFromTool(toolName, title, input.dcc_app);
  const { role, skin, gesture } = inferRoleAndSkin(dccApp, toolName, title, toolKind);

  return {
    toolKind,
    role,
    dccApp,
    skin,
    gesture,
    label: title || toolName,
  };
}

let bridgeEmitEndpoint: string | null = null;

export function configureBuddyBridgeEndpoint(studioBridgeUrl: string | null) {
  bridgeEmitEndpoint = studioBridgeUrl ? `${studioBridgeUrl.replace(/\/$/, '')}/api/buddy/emit` : null;
}

const activeDaemonSessions = new Set<string>();

async function sendDaemonEvent(event: Record<string, unknown>): Promise<void> {
  if (isTauriRuntime()) {
    await emitBuddyDaemonEvent(event).catch(() => false);
    return;
  }
  if (!bridgeEmitEndpoint || typeof fetch === 'undefined') return;
  try {
    await fetch(bridgeEmitEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event }),
      signal: AbortSignal.timeout(1200),
    });
  } catch {
    // Non-blocking: companion emission must never disrupt agent execution.
  }
}

export function emitBuddyToolStart(
  sessionKey: string,
  descriptor: BuddyDispatchDescriptor,
  parentSession?: string,
  progress?: number,
): void {
  const target = descriptor.dccApp ? { app: descriptor.dccApp, label: descriptor.label } : { label: descriptor.label };
  if (!activeDaemonSessions.has(sessionKey)) {
    activeDaemonSessions.add(sessionKey);
    void sendDaemonEvent({
      type: 'session_start',
      session: sessionKey,
      role: descriptor.role,
      ...(parentSession ? { parent: parentSession } : {}),
      label: descriptor.label,
      ...(descriptor.dccApp ? { dcc_type: descriptor.dccApp } : {}),
      target,
    });
  }
  void sendDaemonEvent({
    type: 'status',
    session: sessionKey,
    status: 'busy',
    detail: descriptor.label,
    ...(typeof progress === 'number' ? { progress: Math.max(0, Math.min(1, progress)) } : {}),
    target,
  });
  void sendDaemonEvent({
    type: 'orav',
    session: sessionKey,
    phase: 'act',
    detail: descriptor.label,
    target,
  });
  void sendDaemonEvent({
    type: 'express',
    session: sessionKey,
    gesture: descriptor.gesture,
    text: descriptor.label.slice(0, 64),
    ttl_ms: 2200,
    target,
  });
}

export function emitBuddyToolEnd(
  sessionKey: string,
  outcome: 'done' | 'failed' | 'cancelled',
  detail?: string,
  dccApp?: string | null,
): void {
  if (!activeDaemonSessions.has(sessionKey)) return;
  const target = dccApp ? { app: dccApp, label: detail } : undefined;
  if (outcome === 'done') {
    void sendDaemonEvent({
      type: 'orav',
      session: sessionKey,
      phase: 'verify',
      ok: true,
      detail,
      ...(target ? { target } : {}),
    });
    void sendDaemonEvent({
      type: 'status',
      session: sessionKey,
      status: 'done',
      detail,
      ...(target ? { target } : {}),
    });
    void sendDaemonEvent({
      type: 'express',
      session: sessionKey,
      gesture: 'cheer',
      text: detail ? detail.slice(0, 64) : undefined,
      ttl_ms: 1800,
      ...(target ? { target } : {}),
    });
  } else if (outcome === 'failed') {
    void sendDaemonEvent({
      type: 'status',
      session: sessionKey,
      status: 'failed',
      detail,
      ...(target ? { target } : {}),
    });
  }
  activeDaemonSessions.delete(sessionKey);
  void sendDaemonEvent({
    type: 'session_end',
    session: sessionKey,
  });
}

export function clearAllBuddyDaemonSessions(): void {
  for (const key of Array.from(activeDaemonSessions)) {
    activeDaemonSessions.delete(key);
    void sendDaemonEvent({ type: 'session_end', session: key });
  }
}
