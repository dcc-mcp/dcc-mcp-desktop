import type { SessionSnapshot } from '../types/buddy';
import type { VoxySkin } from '../types/workbench';
import { activityHost, type ActiveBuddyDispatch } from './buddyDispatchBridge';

function resolveSkinForRole(role?: string, dccApp?: string): VoxySkin {
  if (dccApp === 'blender' || role === 'model') return 'classic';
  if (dccApp === 'houdini' || role === 'param') return 'fold';
  return 'fold';
}

function sessionDispatch(sess: SessionSnapshot, host: string): ActiveBuddyDispatch {
  return {
    sessionId: sess.session,
    toolId: sess.session,
    toolName: sess.label || sess.session,
    toolKind: sess.active_interaction ? 'cua' : 'mcp',
    role: sess.role,
    dccApp: host || null,
    skin: resolveSkinForRole(sess.role, host),
    gesture: 'run',
    label: sess.detail || sess.label || sess.session,
    status: sess.status === 'done' ? 'done' : sess.status === 'failed' ? 'failed' : 'running',
    startedAt: sess.spawned_at_ms || Date.now(),
    updatedAt: sess.updated_at_ms || Date.now(),
  };
}

// An app-only event cannot distinguish between multiple processes.
export function sharedActivityHosts(rows: readonly { dccApp: string; online: boolean; pid?: number }[]) {
  const first = new Map<string, number | undefined>();
  const shared = new Set<string>();
  for (const row of rows) {
    if (!row.online) continue;
    const host = activityHost(row.dccApp);
    if (first.has(host) && (!row.pid || row.pid !== first.get(host))) shared.add(host);
    first.set(host, row.pid);
  }
  return shared;
}

export function resolveBuddyDispatchForDcc(
  dccApp: string | null | undefined,
  desktopDispatches: Record<string, ActiveBuddyDispatch>,
  daemonSessions: readonly SessionSnapshot[],
  allowGenericFallback: boolean,
  pid?: number | null,
  sharedHosts?: ReadonlySet<string>,
): ActiveBuddyDispatch | null {
  const host = activityHost(dccApp);
  if (!host) return null;
  const local = Object.values(desktopDispatches).sort((a, b) => b.updatedAt - a.updatedAt);
  const specific = local.find(d => activityHost(d.dccApp) === host);
  let appSession: SessionSnapshot | undefined;
  let generic: SessionSnapshot | undefined;
  for (const session of daemonSessions) {
    if (session.status === 'idle') continue;
    const declared = activityHost(session.dcc_type);
    const target = activityHost(session.target?.app);
    if (target && declared && target !== declared) continue;
    const app = target || declared;
    const process = session.target?.pid;
    if (process != null) {
      if (process !== pid || !Number.isSafeInteger(process) || process < 1) continue;
      if (app === host || !app) return sessionDispatch(session, host);
    } else if (app === host) {
      appSession ??= session;
    } else if (!app) {
      generic ??= session;
    }
  }
  if (sharedHosts?.has(host)) return null;
  if (specific) return specific;
  if (appSession) return sessionDispatch(appSession, host);
  if (!allowGenericFallback) return null;
  const loose = local.find(d => !d.dccApp && d.status === 'running') ?? local.find(d => !d.dccApp);
  return loose ?? (generic ? sessionDispatch(generic, host) : null);
}

