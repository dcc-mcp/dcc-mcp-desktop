import { calendarDay, localDay } from './occasion/calendar';
import type { CueMeshPendingApproval } from '../../api/cuemeshClient';
import type { DetectedDcc } from '../../types/dcc';
import type { WorkbenchThread } from '../../types/workbench';
import { isProactiveThread } from '../../lib/autonomy';
import { isDeciding } from '../../lib/approvalDecision';
import { normalizeProjectKey } from '../../lib/projectAliases';
import { linkedDcc } from '../../platform/linkedDcc.js';
import { applyPromptCardIntent } from '../../lib/promptCardIntent';

export type HomeAction =
  | { kind: 'setup'; id: string; name: string }
  | { kind: 'connection' | 'plan' | 'review' | 'inspect' }
  | { kind: 'continue' | 'approval'; threadId: string; title: string; expires?: number };

interface Input {
  current?: WorkbenchThread | null;
  threads: WorkbenchThread[];
  lead: string;
  online: boolean;
  firstLaunch: boolean;
  detected: DetectedDcc[];
  connected: string[];
  approvals: Record<string, CueMeshPendingApproval[]>;
  resolving: Record<string, boolean>;
  now: number;
}

// Only project the current live CueMesh roster. A cached title does not establish access.
export function homeSuggestions(input: Input): { first: boolean; actions: HomeAction[] } {
  const { current, lead, online, now } = input;
  const actions: HomeAction[] = [];
  const scope = (thread?: WorkbenchThread | null) =>
    normalizeProjectKey(thread?.worktreePath || thread?.projectDir || '');
  const roster = online && current?.agentId === lead ? input.threads.filter((thread) =>
    thread.agentId === lead && !thread.isDraft && !!thread.cuemeshSessionId &&
    !thread.importSource && !thread.sourceChannel && !isProactiveThread(thread) &&
    scope(thread) === scope(current),
  ) : [];
  const first = input.firstLaunch && !!current && !current.isDraft && current.agentId === lead &&
    current.id.startsWith('personal_') && !roster.some((thread) => thread.turns.length || thread.id !== current.id);
  const seen = new Set<string>();
  for (const thread of roster) {
    if (thread.id === current?.id) continue;
    const pending = input.approvals[thread.cuemeshSessionId]?.find((entry) =>
      entry.session_id === thread.cuemeshSessionId && entry.approval_id && !isDeciding(input.resolving, entry) &&
      (!entry.expires_at || Date.parse(entry.expires_at) > now));
    if (pending && pending.title.trim()) {
      actions.push({ kind: 'approval', threadId: thread.id, title: pending.title.trim(),
        expires: pending.expires_at ? Date.parse(pending.expires_at) : undefined });
      seen.add(thread.cuemeshSessionId);
      break;
    }
  }
  const titles = new Set<string>();
  for (const thread of [...roster].sort((a,b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))) {
    const age = now - Date.parse(thread.updatedAt);
    const title = thread.title?.trim();
    if (actions.length >= 3) break;
    if (thread.id === current?.id || thread.running || !title || thread.rawTitleWasSessionId ||
      !Number.isFinite(age) || age < 0 || age > 7 * 86400000 ||
      seen.has(thread.cuemeshSessionId) || titles.has(title.toLocaleLowerCase())) continue;
    seen.add(thread.cuemeshSessionId);
    titles.add(title.toLocaleLowerCase());
    actions.push({kind: 'continue', threadId: thread.id, title});
  }
  if (!actions.length) {
    const candidate = first && input.detected.find((app) => app.installed && app.bridge_supported &&
      !app.bridge_installed && !input.connected.includes(app.id));
    if (candidate) actions.push({ kind: 'setup', id: candidate.id, name: candidate.app_name || candidate.id });
    if (input.connected.length) actions.push({ kind: 'inspect' });
    else if (input.detected.some((app) => app.installed && app.bridge_installed)) actions.push({ kind: 'connection' });
    actions.push({kind: 'plan'});
    if (actions.length < 2) actions.push({kind: 'review'});
  }
  return {first, actions};
}

/** Only the draft changes. The run still resolves the exact live target at submission. */
export function homeDraftKey(action: string, boundId?: string | null) {
  if (action === 'inspect' && (boundId || linkedDcc())) return 'homeIdeas.inspectBoundDraft';
  return 'homeIdeas.' + action + 'Draft';
}

export function withSuggestion(draft: string, question: string) {
  return applyPromptCardIntent(draft, { edit: 'append', text: question });
}

export function inSnowSeason(date: Date) {
  return calendarDay(localDay(date)) === 'winter';
}
