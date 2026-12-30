import type { CueMeshHostStatus } from './workbenchCommands';

export type RunResume = {
  session?: { id?: string; agent_id?: string };
  needs_reconciliation?: boolean;
  unresolved_run_ids?: string[];
  active_tasks?: unknown[];
  pending_approval_ids?: string[];
  truncated?: { unresolved_run_ids?: boolean; active_tasks?: boolean; pending_approval_ids?: boolean };
};

export class RunReviewRequired extends Error {
  constructor() {
    super('needs_reconciliation');
    this.name = 'RunReviewRequired';
  }
}

/** The pinned persistence layer reports a conflict string. Newer routes also return typed flags. */
export function isRunReviewConflict(status: number, method: string | undefined, path: string, raw: unknown) {
  if (status !== 409 || method !== 'POST' || !/^\/api\/v1\/(?:personal|sessions)\/[^/]+\/runs$/.test(path)) return false;
  const body = raw as { needs_reconciliation?: boolean; reason?: string; error?: unknown } | null;
  return body?.needs_reconciliation === true || body?.reason === 'needs_reconciliation' ||
    (typeof body?.error === 'string' && body.error.includes('session has an unconfirmed prompt outcome'));
}

/** A partial page can still identify one review. Only a confirmed empty page releases the draft. */
export function reviewRunIds(snapshot: RunResume, sessionId: string, agentId: string) {
  const ids = snapshot?.unresolved_run_ids;
  if (!sessionId || !agentId || snapshot?.session?.id !== sessionId || snapshot.session.agent_id !== agentId ||
      !Array.isArray(ids) || snapshot.needs_reconciliation !== (ids.length > 0) ||
      (!ids.length && snapshot.truncated?.unresolved_run_ids) ||
      new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !/^[\w-]{1,160}$/.test(id))) {
    throw new Error('Unconfirmed session review');
  }
  return ids;
}

/** Only a verified in-process Desktop can offer its own local session recovery action. */
export function isLocalSessionReview(host: CueMeshHostStatus | null, base: string) {
  return !!host && host.online === true && host.mode === 'inproc' && host.token_required === false &&
    host.lan_enabled === false && Number.isInteger(host.port) && host.port > 0 && host.port <= 65535 &&
    host.loopback_url === base && base === 'http://127.0.0.1:' + host.port &&
    host.bind === '127.0.0.1:' + host.port;
}

/** Embedded hosts have no Tauri IPC. Require the page to be served by the
 * same loopback-only, owner-authenticated desktop process. */
export function isEmbeddedReviewHost(status: Record<string, unknown> | null, base: string) {
  return status?.product === 'CueMesh' && status.mode === 'local' && status.status === 'running' &&
    status.owner_authenticated === true && typeof status.pid === 'number' && Number.isSafeInteger(status.pid) &&
    status.pid > 0 && status.pid === status.owner_pid && typeof status.instance_id === 'string' &&
    !!status.instance_id.trim() && status.bind === new URL(base).host;
}

/** The Desktop session action covers all outstanding runs. Its scope must equal the prompt. */
export function singleReviewOnly(snapshot: RunResume) {
  return snapshot.unresolved_run_ids?.length === 1 && snapshot.truncated?.unresolved_run_ids === false &&
    Array.isArray(snapshot.active_tasks) && !snapshot.active_tasks.length && snapshot.truncated.active_tasks === false &&
    Array.isArray(snapshot.pending_approval_ids) && !snapshot.pending_approval_ids.length &&
    snapshot.truncated.pending_approval_ids === false;
}

export class SessionReviewBusy extends Error {}
