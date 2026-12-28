import { cuemeshClient } from '../../../api/cuemeshClient';
import { pageOf, readFailure, type AssistantRequest } from '../../../lib/assistantActions';
import type { DesktopReadScope } from '../assistant/scope';
import { materialProject } from '../materialSearch';
import { loadLibraryData, type LibraryData } from './data';
import { openLibraryEntry } from './open';
import { filterLibrary, libraryEntries, type LibraryEntry } from './projection';
import { knownLocator, libraryReference, rememberLocator, resolveLibraryItem } from './references';

type LibraryRequest = Extract<AssistantRequest, { action: 'query_library' | 'open_library_item' }>;
const denied = { status: 'denied' } as const;
const stale = { status: 'stale' } as const;

function entriesFor(data: LibraryData, scope: DesktopReadScope, includeGenerated = true) {
  return libraryEntries(data, scope.roster(), scope.agentId, cuemeshClient.getStudioBridgeUrl(),
    cuemeshClient.getBaseUrl(), scope.revision, includeGenerated);
}

async function openReference(
  id: string, target: 'preview' | 'origin', scope: DesktopReadScope,
) {
  if (!/^library_(?:index_)?[a-f0-9]{64}$/.test(id)) return denied;
  const fromIndex = id.startsWith('library_index_');
  const hint = knownLocator(id, scope.key);
  let locator = hint?.locator;
  let entry: LibraryEntry | undefined;
  if (!locator) {
    // A legacy hit may be older than the global page. Recheck only its bound conversation.
    const filter = hint?.source === 'indexed' ? { threadId: hint.threadId } : {};
    const data = await loadLibraryData(scope.roster(), scope.current, scope.agentId, filter, fromIndex);
    if (!scope.current()) return stale;
    if (data.failure) return { status: data.failure };
    const entries = entriesFor(data, scope, !fromIndex && (!hint || hint.source === 'thread'))
      .filter(item => !hint || (item.source === hint.source && item.thread?.id === hint.threadId));
    const candidates: LibraryEntry[] = [];
    for (const item of entries) {
      if (await libraryReference(item, scope.key) === id) candidates.push(item);
    }
    if (!scope.current()) return stale;
    entry = filterLibrary(candidates, {})[0];
    if (!entry) return data.partial ? { status: 'unavailable' } as const : denied;
    locator = entry.locator;
  }
  if (locator) {
    try {
      entry = await resolveLibraryItem(locator, scope.roster(), scope.agentId, scope.current);
      if (await libraryReference(entry, scope.key) !== id) return denied;
    } catch (error) {
      return scope.current() ? readFailure(error) : stale;
    }
  }
  if (!scope.current()) return stale;
  if (!entry) return denied;
  const result = await openLibraryEntry(entry, target, scope.current);
  return result.status === 'ok' ? { ...result, id, target } : result;
}

export async function runLibraryAction(request: LibraryRequest, scope: DesktopReadScope) {
  if (!scope.current()) return stale;
  if (request.action === 'open_library_item') {
    return openReference(request.params.id, request.params.target ?? 'preview', scope);
  }

  const { threadId, project } = request.params;
  const roster = scope.roster();
  if (threadId && !roster.some(thread => thread.id === threadId)) return denied;
  const data = await loadLibraryData(roster, scope.current, scope.agentId, request.params);
  if (!scope.current()) return stale;
  if (data.failure) return { status: data.failure };
  const entries = entriesFor(data, scope);
  if (project && !roster.some(thread => materialProject(thread) === project) &&
      !entries.some(entry => entry.project === project)) return denied;
  const page = pageOf(filterLibrary(entries, request.params), request.params);
  const items = await Promise.all(page.items.map(async entry => ({
    id: await libraryReference(entry, scope.key), title: entry.record.title,
    source: entry.source, kind: entry.record.kind, timestamp: entry.timestamp,
    project: entry.project, threadId: entry.thread?.id ?? null,
    originAvailable: !!entry.thread,
  })));
  if (!scope.current()) return stale;
  items.forEach((item, i) => rememberLocator(item.id, scope.key, page.items[i]));
  return {
    status: items.length ? 'ok' : 'empty', ...page, items,
    fetchedAt: data.fetchedAt, truncated: data.truncated, partial: data.partial,
  } as const;
}
