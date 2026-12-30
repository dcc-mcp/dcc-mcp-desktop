import type { WorkbenchState } from '../../stores/useWorkbenchStore';
import { isDeciding } from '../approvalDecision';
import type { WorkbenchThread } from '../../types/workbench';
import { normalizeProjectKey } from '../projectAliases';
import type { SidebarTrigger } from './contract';
import type { SidebarTab } from './registry';

export type SidebarActivity = Pick<WorkbenchState,
  'threads' | 'activeThreadId' | 'pendingApprovalsBySession' | 'resolvingApprovalIds' | 'lastResult'>;

export function projectKey(path: string | undefined): string | null {
  if (!path || typeof path !== 'string') return null;
  const trimmed = path.trim();
  if (/^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(trimmed)) return normalizeProjectKey(trimmed) || null;
  // POSIX projects can be case-sensitive. Do not merge distinct roots or infer a workspace.
  return trimmed.startsWith('/') ? trimmed.replace(/\/+$/, '') || '/' : null;
}

export function activeProject(state: SidebarActivity) {
  const thread = state.threads.find(item => item.id === state.activeThreadId);
  return thread && !thread.isDraft ? projectKey(thread.projectDir) : null;
}

function inScope(thread: WorkbenchThread, tab: SidebarTab, project: string | null) {
  return !thread.isDraft && !!thread.cuemeshSessionId &&
    (tab.scope === 'profile' || (!!project && projectKey(thread.projectDir) === project));
}

function actionable(state: SidebarActivity, session: string, now: number) {
  const pending = state.pendingApprovalsBySession[session];
  return Array.isArray(pending) ? pending.filter(item =>
    item?.session_id === session && !!item.approval_id && !isDeciding(state.resolvingApprovalIds, item)
    && (!item.expires_at || Date.parse(item.expires_at) > now)) : [];
}

export interface SidebarRow {
  threadId: string;
  title: string;
  status: 'approval' | 'running' | 'finished' | 'failed';
  approvalId?: string;
  expires?: number;
}

/** This projection remains local. No prompt, reply, approval payload, or path crosses the action bridge. */
export function sidebarRows(tab: SidebarTab, state: SidebarActivity, now: number): SidebarRow[] {
  if (!tab.enabled || !tab.manifest) return [];
  const { dataSources, view } = tab.manifest;
  const approvals: SidebarRow[] = [];
  const runs: SidebarRow[] = [];
  const project = activeProject(state);
  for (const thread of state.threads) {
    if (!inScope(thread, tab, project)) continue;
    const session = thread.cuemeshSessionId;
    if (dataSources.includes('approvals')) {
      for (const approval of actionable(state, session, now)) {
        approvals.push({
          threadId: thread.id, status: 'approval', title: approval.title || thread.title,
          approvalId: approval.approval_id, expires: Date.parse(approval.expires_at ?? ''),
        });
      }
    }
    if (dataSources.includes('runs')) {
      const turn = thread.turns.at(-1);
      const result = state.lastResult?.sessionId === session ? state.lastResult : null;
      if (thread.running || result || (turn?.runId && !turn.streaming)) {
        const failed = result ? result.state === 'failed' : !!turn?.errorText;
        runs.push({ threadId: thread.id, title: thread.title, status: thread.running ? 'running' : failed ? 'failed' : 'finished' });
      }
    }
  }
  return view === 'review' ? [...approvals, ...runs] : [...runs, ...approvals];
}

const seenLimit = 128;

interface Registration {
  tab: SidebarTab;
  events: SidebarTrigger[];
  seen: Set<string>;
  unread: number;
}

function eventKeys(registration: Registration, state: SidebarActivity, now: number) {
  const { tab, events } = registration;
  const project = activeProject(state);
  const keys: string[] = [];
  for (const thread of state.threads) {
    if (!inScope(thread, tab, project)) continue;
    const session = thread.cuemeshSessionId;
    if (events.includes('approval_requested')) {
      for (const approval of actionable(state, session, now)) {
        keys.push(JSON.stringify(['approval', session, approval.approval_id]));
      }
    }
    if (events.includes('run_finished') && state.lastResult?.sessionId === session && state.lastResult.runId) {
      keys.push(JSON.stringify(['result', session, state.lastResult.runId]));
    }
  }
  return keys;
}

/** One shared workbench subscription, one registration per effective tab, no background timers or commands. */
export class SidebarBadges {
  private registrations = new Map<string, Registration>();

  reconcile(tabs: SidebarTab[], state: SidebarActivity, reset = false) {
    const next = new Map<string, Registration>();
    for (const tab of tabs) {
      const events = tab.manifest?.triggers;
      if (!tab.enabled || !events?.length || next.has(tab.id)) continue;
      const prior = reset ? undefined : this.registrations.get(tab.id);
      const registration: Registration = { tab, events, seen: new Set(), unread: 0 };
      if (prior && prior.tab.scope === tab.scope && prior.events.length === events.length && events.every(event => prior.events.includes(event))) {
        next.set(tab.id, prior);
      } else {
        // Never replay a pending request or old run just because a tab was installed or reopened.
        registration.seen = new Set(eventKeys(registration, state, Date.now()).slice(-seenLimit));
        next.set(tab.id, registration);
      }
    }
    this.registrations = next;
  }

  observe(state: SidebarActivity, previous: SidebarActivity): boolean {
    const approvals = state.pendingApprovalsBySession !== previous.pendingApprovalsBySession;
    const result = state.lastResult !== previous.lastResult;
    if (!approvals && !result) return false;
    let changed = false;
    for (const registration of this.registrations.values()) {
      const { events, seen } = registration;
      if (!(approvals && events.includes('approval_requested')) && !(result && events.includes('run_finished'))) continue;
      const now = Date.now();
      const previousKeys = new Set(eventKeys(registration, previous, now));
      for (const key of eventKeys(registration, state, now)) {
        if (seen.has(key) || previousKeys.has(key)) continue;
        seen.add(key);
        if (seen.size > seenLimit) seen.delete(seen.values().next().value);
        registration.unread = Math.min(registration.unread + 1, 99);
        changed = true;
      }
    }
    return changed;
  }

  acknowledge(id: string) {
    const registration = this.registrations.get(id);
    if (registration) registration.unread = 0;
  }

  snapshot() {
    return Array.from(this.registrations, ([id, { events, unread }]) => ({ id, events: [...events], unread }));
  }
}
