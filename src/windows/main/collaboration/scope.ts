import type { WorkItem, WorkItemPrRow, WorkNeedsYouItem, WorkProjectSummary } from '@auroraview/agent-ui/work-tracker';
import type { IssueProjectSummary } from '../../../api/cuemeshNextClient';

export function scopeItems(items: readonly WorkItem[], source: string) {
  return items.filter((item) => {
    if (source === 'all') return true;
    if (source === 'local') return !item.externalBindings?.length;
    return item.externalBindings?.some((binding) => binding.trackerId === source);
  });
}

/** Match the shared workspace's project picker, including projects only present in loaded issues. */
export function projectCounts(
  items: readonly WorkItem[],
  catalog: readonly IssueProjectSummary[] = [],
): WorkProjectSummary[] {
  const projects = new Map<string, WorkProjectSummary>();
  for (const summary of catalog) {
    const name = summary.name?.trim() || summary.id?.trim();
    if (!name) continue;
    projects.set(name, {
      id: name, name, count: summary.count ?? summary.issue_count ?? 0,
      openCount: summary.open_count,
    });
  }
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.project) counts.set(item.project, (counts.get(item.project) ?? 0) + 1);
  }
  for (const [name, count] of counts) projects.set(name, { id: name, name, count });
  return [...projects.values()];
}

export function scopeRelations(
  items: readonly WorkItem[], prs: readonly WorkItemPrRow[],
  inbox: readonly WorkNeedsYouItem[], source: string, project: string,
) {
  const matching = project === 'all' ? items : items.filter((item) => item.project === project);
  const ids = new Set(matching.map((item) => item.id));
  const sessions = new Set(matching.flatMap((item) => item.boundSessions?.map((s) => s.sessionId) ?? []));
  const unfiltered = source === 'all' && project === 'all';
  return {
    items: matching,
    prs: unfiltered ? prs : prs.filter((pr) => ids.has(pr.issueId)),
    inbox: inbox.filter((entry) => {
      if (unfiltered) return true;
      if (entry.trackerId && source !== 'all' && source !== entry.trackerId) return false;
      if (project !== 'all') return !!entry.sessionId && sessions.has(entry.sessionId);
      return entry.trackerId ? source === entry.trackerId : source === 'local';
    }),
  };
}
