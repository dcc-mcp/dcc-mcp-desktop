import { isLocalProjectDirectory, projectPathKey, type RegisteredProject } from '../../../api/projectRegistry';
import type { WorkspaceModeId } from '../../../config/workspaceModes';
import { isProactiveThread } from '../../../lib/autonomy';
import { defaultProjectLabel, normalizeProjectKey, type ProjectAliasMap } from '../../../lib/projectAliases';
import { isDraftThreadId, isOrphanEmptySideThread } from '../../../lib/threadLifecycle';
import type { CueMeshAgentProfile, WorkbenchThread } from '../../../types/workbench';

type Agent = Pick<CueMeshAgentProfile,
  'id' | 'role' | 'templateId' | 'can_chat' | 'available' | 'available_pending' | 'name'
> & { enabled?: boolean };

/** Only the base manifest lead owns the registry. A selected runtime can be a different agent. */
export function projectAgents(
  agents: readonly Agent[], mode: WorkspaceModeId, leadAgentId: string, activeAgentId: string,
) {
  const leads = agents.filter(agent => agent.role === 'lead' && !agent.templateId &&
    !agent.id.startsWith('custom-') && agent.enabled !== false);
  const candidate = leads.length === 1 ? leads[0] : leads.find(agent => agent.id === leadAgentId);
  const unique = (id?: string) => !!id && agents.filter(agent => agent.id === id).length === 1;
  const owner = unique(candidate?.id) ? candidate : undefined;
  const target = mode === 'muse' ? leadAgentId : activeAgentId;
  const chat = unique(target) ? agents.find(agent => agent.id === target && agent.can_chat === true &&
    agent.enabled !== false && agent.available !== false && !agent.available_pending) : undefined;
  return { owner, chat };
}

export function isProjectThread(
  thread: WorkbenchThread & { archived?: boolean }, personalSessionId: string, activeThreadId: string | null,
): boolean {
  const sessionId = thread.cuemeshSessionId || thread.id;
  return !thread.archived && thread.id !== personalSessionId && isLocalProjectDirectory(thread.projectDir) &&
    !sessionId.startsWith('personal_') && !isDraftThreadId(thread.id) && !isDraftThreadId(sessionId) &&
    !isOrphanEmptySideThread(thread, activeThreadId) && !isProactiveThread(thread);
}

export interface ProjectGroup {
  key: string;
  label: string;
  detail?: string;
  rawProjectDir: string;
  project?: RegisteredProject;
  threads: WorkbenchThread[];
  updated: number;
}

interface Projection {
  projects: readonly RegisteredProject[];
  threads: readonly WorkbenchThread[];
  personalSessionId: string;
  activeThreadId: string | null;
  aliases?: ProjectAliasMap;
  query?: string;
  sortBy?: 'updated' | 'title';
  locale?: string;
  revealId?: string;
  legacyGrouping?: boolean;
}

function timestamp(value?: string | null) {
  return Date.parse(value ?? '') || 0;
}

function disambiguate(groups: ProjectGroup[]) {
  const byLabel = new Map<string, ProjectGroup[]>();
  for (const group of groups) {
    const label = group.label.normalize().toLowerCase();
    const siblings = byLabel.get(label) ?? [];
    siblings.push(group);
    byLabel.set(label, siblings);
  }
  for (const siblings of byLabel.values()) {
    if (siblings.length < 2) continue;
    const parts = siblings.map(group => group.rawProjectDir.split(/[\\/]/u).filter(Boolean));
    // Show the shortest distinguishing suffix, even when two projects share the same folder name.
    for (let depth = 1; ; depth++) {
      const suffixes = parts.map(path => path.slice(-depth).join('/'));
      if (new Set(suffixes).size === siblings.length || parts.every(path => path.length <= depth)) {
        siblings.forEach((group, index) => { group.detail = suffixes[index] || group.rawProjectDir; });
        break;
      }
    }
  }
}

export function projectGroups({
  projects, threads, personalSessionId, activeThreadId, query, aliases, revealId, sortBy = 'updated', locale,
  legacyGrouping = false,
}: Projection): ProjectGroup[] {
  const registered = new Map(projects.map(project => [projectPathKey(project.path), project]));
  const groups = new Map<string, ProjectGroup>();
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });

  function groupFor(path: string) {
    const pathKey = projectPathKey(path);
    const project = registered.get(pathKey);
    const aliasKey = normalizeProjectKey(path);
    // Studio stores its old collapse preferences under case-folded directory keys.
    const key = project ? 'registered:' + project.id : 'proj:' + (legacyGrouping ? aliasKey : pathKey);
    let group = groups.get(key);
    if (!group) {
      const alias = aliases && Object.hasOwn(aliases, aliasKey) ? aliases[aliasKey]?.trim() : '';
      group = {
        key, project, rawProjectDir: project?.path ?? path,
        label: alias || project?.title || defaultProjectLabel(path) || path,
        threads: [], updated: timestamp(project?.created_at),
      };
      groups.set(key, group);
    }
    return group;
  }

  for (const project of projects) groupFor(project.path);
  const sessions = new Set<string>();
  for (const thread of threads) {
    if (!isProjectThread(thread, personalSessionId, activeThreadId)) continue;
    const session = thread.cuemeshSessionId || thread.id;
    if (sessions.has(session)) continue;
    sessions.add(session);
    const group = groupFor(thread.projectDir);
    group.threads.push(thread);
    group.updated = Math.max(group.updated, timestamp(thread.updatedAt));
  }

  const all = [...groups.values()];
  disambiguate(all);
  const search = query?.trim().toLowerCase();
  const matches = (text?: string) => text?.toLowerCase().includes(search);
  const result = all.filter(group => {
    if (search && !(revealId && group.project?.id === revealId) && !matches(group.label) &&
        !matches(group.project?.title) && !matches(group.rawProjectDir)) {
      group.threads = group.threads.filter(thread => matches(thread.title));
      if (!group.threads.length) return false;
    }
    group.threads.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) ||
      (sortBy === 'title' ? collator.compare(a.title, b.title) : timestamp(b.updatedAt) - timestamp(a.updatedAt)));
    return true;
  });
  return result.sort((a, b) => (sortBy === 'updated' ? b.updated - a.updated : 0) ||
    collator.compare(a.label, b.label) || collator.compare(a.rawProjectDir, b.rawProjectDir));
}
