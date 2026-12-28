import { listMagpieArtifacts } from '../../../api/artifactsClient';
import { cuemeshClient } from '../../../api/cuemeshClient';
import {
  listLibraryOutputs, listSessionOutputs, listSessionSubagents, type OutputAssetRecord,
} from '../../../api/cuemeshNextClient';
import { hasLibraryCredential, libraryAccount, listLibraryItems, type LibraryItem, type LibraryItemQuery } from '../../../api/libraryIndex';
import { readFailure, type LibraryFilter } from '../../../lib/assistantActions';
import { isTauriShell, resolveCueMeshOrigin } from '../../../platform/platformAdapter';
import type { MagpieArtifactSummary } from '../../../types/artifacts';
import type { WorkbenchThread } from '../../../types/workbench';
import { canSearchLocal, materialProject } from '../materialSearch';
import { safeSearchTerm } from './locations';

export interface LibraryData {
  indexed: OutputAssetRecord[];
  spaces: MagpieArtifactSummary[];
  items: LibraryItem[];
  children: Map<string, { parent: string; agentId: string }>;
  fetchedAt: string;
  truncated: boolean;
  partial: boolean;
  failure?: 'denied' | 'disconnected' | 'unavailable';
}

export const emptyLibrary: LibraryData = {
  indexed: [], spaces: [], items: [], children: new Map(), fetchedAt: '', truncated: false, partial: false,
};

export function localLibrarySearch() {
  return canSearchLocal(cuemeshClient.getBaseUrl(), resolveCueMeshOrigin(), isTauriShell(),
    typeof window !== 'undefined' ? window.location?.origin : undefined);
}

function failed(error: unknown): LibraryData {
  const { status } = readFailure(error);
  return { ...emptyLibrary, partial: true, failure: status === 'missing_file' ? 'unavailable' : status };
}

function missingRoute(error: unknown) {
  return typeof error === 'object' && error && 'status' in error && [404, 405, 501].includes(Number(error.status));
}

async function readIndex(query: LibraryItemQuery, current: () => boolean): Promise<LibraryData | undefined> {
  const account = await libraryAccount(current);
  const data = { ...emptyLibrary, items: [] as LibraryItem[] };
  const signal = AbortSignal.timeout(15000);
  let offset = 0;
  while (current()) {
    try {
      signal.throwIfAborted();
      const page = await listLibraryItems({ ...query, limit: 100, offset }, signal);
      if (!current()) return emptyLibrary;
      for (const item of page.items) {
        if (!item?.account_id || item.account_id !== account) {
          data.partial = true;
          continue;
        }
        data.items.push(item);
      }
      data.partial ||= page.partial;
      data.truncated ||= page.truncated;
      if (page.next_offset === null) break;
      offset = page.next_offset;
    } catch (error) {
      // Only the first list request can establish that this server lacks the route.
      if (!offset && missingRoute(error)) return;
      if (!offset || readFailure(error).status === 'denied') return failed(error);
      data.partial = true;
      break;
    }
  }
  return data;
}

async function legacyData(query: LibraryItemQuery, current: () => boolean): Promise<LibraryData> {
  const { q, kind, session_id, project_id } = query;
  const [outputs, spaces] = await Promise.allSettled([
    session_id
      ? listSessionOutputs(session_id, { q, kind, include_subagents: true, limit: 300 })
      : listLibraryOutputs({ q, kind, limit: 300 }),
    listMagpieArtifacts({ project_id, limit: 200, requireList: true, signal: AbortSignal.timeout(8000) }),
  ]);
  if (!current()) return emptyLibrary;
  for (const result of [outputs, spaces]) {
    if (result.status === 'rejected' && readFailure(result.reason).status === 'denied') return failed(result.reason);
  }
  let response = outputs.status === 'fulfilled' ? outputs.value : undefined;
  // Some legacy servers only implement the global listing.
  if (session_id && outputs.status === 'rejected' && missingRoute(outputs.reason)) {
    response = await listLibraryOutputs({ q, kind, session_id, limit: 300 });
  }
  const valid = Array.isArray(response?.items) && (!response.session_id || response.session_id === session_id);
  if (!valid && spaces.status === 'rejected') return failed(spaces.reason);
  const indexed = valid ? response.items : [];
  const artifacts = spaces.status === 'fulfilled' && Array.isArray(spaces.value) ? spaces.value : [];
  return {
    ...emptyLibrary, indexed, spaces: artifacts, partial: !valid || spaces.status === 'rejected',
    truncated: indexed.length >= 300 || response?.count > indexed.length || artifacts.length >= 200,
  };
}

/** A record's parent_session_id alone cannot establish a delegated thread grant. */
export async function bindChildren(data: LibraryData, threads: WorkbenchThread[], current: () => boolean) {
  const sessions = new Set(threads.map(thread => thread.cuemeshSessionId));
  const parents = new Set<string>();
  for (const item of [...data.indexed, ...data.items]) {
    if (item?.session_id && !sessions.has(item.session_id) && item.parent_session_id &&
        sessions.has(item.parent_session_id)) parents.add(item.parent_session_id);
  }
  const children: LibraryData['children'] = new Map();
  const ambiguous = new Set<string>();
  let partial = data.partial;
  for (const parent of parents) {
    if (!current()) return emptyLibrary;
    try {
      const result = await listSessionSubagents(parent, current);
      if (!Array.isArray(result?.children)) throw new Error('Invalid child list');
      for (const child of result.children) {
        if (!child?.session_id || !child.agent_id || sessions.has(child.session_id)) continue;
        const previous = children.get(child.session_id);
        if (previous && (previous.parent !== parent || previous.agentId !== child.agent_id)) ambiguous.add(child.session_id);
        children.set(child.session_id, { parent, agentId: child.agent_id });
      }
    } catch {
      partial = true;
    }
  }
  for (const id of ambiguous) children.delete(id);
  return { ...data, children, partial, fetchedAt: new Date().toISOString() };
}

export async function loadLibraryData(
  threads: WorkbenchThread[], current: () => boolean, agentId = threads[0]?.agentId, filter: LibraryFilter = {},
  requireIndex = false,
): Promise<LibraryData> {
  if (!current() || !agentId) return emptyLibrary;
  const thread = filter.threadId ? threads.find(item => item.id === filter.threadId) : undefined;
  if (filter.threadId && !thread) return failed('denied');
  const project = filter.project || undefined;
  const known = project && threads.some(item => materialProject(item) === project);
  const text = filter.query?.trim();
  const query: LibraryItemQuery = {
    agent_id: agentId, session_id: thread?.cuemeshSessionId,
    project: known ? project : undefined, project_id: !known && project && safeSearchTerm(project) ? project : undefined,
    kind: filter.kind, q: text && safeSearchTerm(text) && localLibrarySearch() ? text : undefined,
  };
  try {
    if (cuemeshClient.getBaseUrl() !== resolveCueMeshOrigin()) return failed('denied');
    const credential = hasLibraryCredential();
    if (!credential && (!localLibrarySearch() || cuemeshClient.getAuthHeaders().Authorization)) return failed('denied');
    const index = credential ? await readIndex(query, current) : undefined;
    if (!current()) return emptyLibrary;
    if (requireIndex && !index) return failed('denied');
    const data = index ?? await legacyData(query, current);
    if (!current()) return emptyLibrary;
    // Legacy global discovery scans at most the 40 latest sessions.
    const limited = !index && !thread && threads.length > 40;
    return await bindChildren(limited ? { ...data, truncated: true } : data, threads, current);
  } catch (error) {
    return failed(error);
  }
}
