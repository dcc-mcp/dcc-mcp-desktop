import type { OutputAssetRecord } from '../../../api/cuemeshNextClient';
import type { LibraryItem } from '../../../api/libraryIndex';
import { libraryKinds, type LibraryFilter } from '../../../lib/assistantActions';
import type { WorkbenchThread } from '../../../types/workbench';
import { materialProject, materialThreads, scopedOutputs } from '../materialSearch';
import type { LibraryData } from './data';
import { generatedOutputs } from './generated';
import {
  locateOutput, normalized, outputName, publicTitle, validArtifactId, type LibraryLocation,
} from './locations';

export interface LibraryEntry {
  record: OutputAssetRecord;
  source: 'indexed' | 'magpie' | 'thread';
  project: string | null;
  thread: WorkbenchThread | null;
  timestamp: string | null;
  location: LibraryLocation;
  key: string;
  locator?: string;
  projectId?: string;
}

function timestamp(value?: string | number | null) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d/.test(value))) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function displayPath(location: LibraryLocation) {
  switch (location.type) {
    case 'artifact': return '/api/v1/artifacts/' + location.value;
    case 'file':
    case 'media': return location.value;
    default: return '';
  }
}

function entryKey(location: LibraryLocation) {
  return JSON.stringify([location.type, location.type === 'file' ? normalized(location.value) : location.value]);
}

function validProject(project?: string | null) {
  return project == null || (typeof project === 'string' && project.length <= 4096 &&
    !/[\x00-\x1f\x7f?#]|:\/\/|(?:token|password|secret|api[_-]?key)[=:]/i.test(project));
}

function indexedRecord(item: LibraryItem): OutputAssetRecord {
  return {
    id: item.id, kind: item.kind, path: item.path ?? '', title: item.title,
    session_id: item.session_id, parent_session_id: item.parent_session_id, agent_id: item.agent_id,
    message_id: item.message_id, turn_index: item.turn_index, size_bytes: item.size_bytes,
    duration_ms: item.duration_ms, created_at: item.source === 'artifact' ? item.updated_at || item.created_at : item.created_at,
    metadata: item.source === 'artifact' ? { artifact_id: item.artifact_id, version: item.version } : undefined,
  };
}

/** Resolve only labels from the scoped registry. A server path never selects its own local root. */
function indexLocation(item: LibraryItem, project: string | null, studio: string, origin: string) {
  if (item.source === 'artifact') {
    if (item.kind !== 'space' || !validArtifactId(item.artifact_id)) return;
    return { type: 'artifact', value: item.artifact_id } as const;
  }
  if (item.source !== 'output' || typeof item.path !== 'string' || !item.path || /[?#]/.test(item.path)) return;
  if (item.kind === 'space' && /^\/a\/[\w.-]+\/$/.test(item.path)) {
    return locateOutput(item.path, project, studio, origin);
  }
  if (/^(?:[\\/]|[a-z][\w+.-]*:)/i.test(item.path) && !item.path.startsWith('/artifacts/')) return;
  const location = locateOutput(item.path, project, studio, origin, true);
  if (location?.type === 'file' || location?.type === 'media') return location;
}

/** Apply the live roster before deduplication. A hidden copy cannot displace a visible origin. */
export function libraryEntries(
  data: LibraryData, threads: WorkbenchThread[], agentId: string, studio: string, origin: string, revision?: number,
  includeGenerated = true,
): LibraryEntry[] {
  const roster = materialThreads(threads, agentId, !!agentId);
  const bySession = new Map(roster.map(thread => [thread.cuemeshSessionId, thread]));
  const owner = (item: OutputAssetRecord) => bySession.get(item.session_id) ?? bySession.get(item.parent_session_id);
  const spaces = new Map(data.spaces.filter(space =>
    space && (!space.author_agent || space.author_agent === agentId) && validArtifactId(space.id) &&
    validProject(space.project_id)).map(space => [space.id, space]));
  const entries: LibraryEntry[] = [];
  const add = (
    record: OutputAssetRecord, source: LibraryEntry['source'], thread: WorkbenchThread | null,
    location: LibraryLocation, project: string | null, locator?: string, projectId?: string,
  ) => {
    if (!location || !validProject(project) || !libraryKinds.includes(record.kind) ||
        typeof record.id !== 'string' || !record.id || typeof record.title !== 'string') return;
    const fallback = location.type === 'picture' ? '' : publicTitle(outputName(location), '');
    const title = publicTitle(record.title, fallback);
    if (!title) return;
    // Project only fields used for display and navigation. Server snippets may include private messages.
    const safe: OutputAssetRecord = {
      id: record.id, kind: record.kind, title, path: displayPath(location),
      created_at: record.created_at, session_id: record.session_id, parent_session_id: record.parent_session_id,
      agent_id: record.agent_id, message_id: typeof record.message_id === 'string' ? record.message_id : undefined,
      turn_index: Number.isSafeInteger(record.turn_index) && record.turn_index >= 0 ? record.turn_index : undefined,
      issue_key: publicTitle(record.issue_key, '') || undefined,
      size_bytes: Number.isSafeInteger(record.size_bytes) && record.size_bytes >= 0 ? record.size_bytes : undefined,
      duration_ms: Number.isFinite(record.duration_ms) && record.duration_ms >= 0 ? record.duration_ms : undefined,
      metadata: location.type === 'artifact' ? { artifact_id: location.value,
        version: Number.isSafeInteger(record.metadata?.version) ? record.metadata.version : undefined } : undefined,
    };
    entries.push({
      record: safe, source, thread, project, location, locator, projectId,
      key: entryKey(location), timestamp: timestamp(record.created_at),
    });
  };

  const records = new Map(data.items.filter(Boolean).map(item => [indexedRecord(item), item]));
  const owned = new Set(scopedOutputs([...records.keys()], roster, data.children));
  for (const [record, item] of records) {
    if (!validProject(item.project) || !validProject(item.project_id)) continue;
    const thread = item.session_id ? owner(record) : null;
    if (item.session_id ? !owned.has(record) || !thread :
      item.source !== 'artifact' || item.parent_session_id || (item.agent_id && item.agent_id !== agentId)) continue;
    if (thread && item.project != null && item.project !== materialProject(thread)) continue;
    const project = thread ? materialProject(thread) || null : item.project || item.project_id || null;
    const location = indexLocation(item, project, studio, origin);
    if (location) add(record, item.source === 'artifact' ? 'magpie' : 'indexed', thread,
      location, project, item.id, item.project_id);
  }

  for (const item of scopedOutputs(data.indexed.filter(Boolean), roster, data.children)) {
    const thread = owner(item);
    const project = materialProject(thread) || null;
    const artifactId = item.metadata?.artifact_id;
    const location = validArtifactId(artifactId) ? { type: 'artifact' as const, value: artifactId }
      : locateOutput(item.path, project, studio, origin);
    if (!location) continue;
    const space = location.type === 'artifact' ? spaces.get(location.value) : undefined;
    if (location.type === 'artifact' && (!space || (project && space.project_id && project !== space.project_id))) continue;
    add(item, 'indexed', thread, location, project || space?.project_id || null, undefined, space?.project_id);
  }
  for (const space of spaces.values()) {
    add({
      id: 'space_' + space.id, kind: 'space', title: space.title || space.id, path: space.path,
      created_at: space.updated_at || space.created_at, metadata: { version: space.version },
    }, 'magpie', null, { type: 'artifact', value: space.id }, space.project_id || null, undefined, space.project_id);
  }
  if (!includeGenerated) return entries;
  for (const thread of roster) {
    const project = materialProject(thread) || null;
    for (const { location, kind, title, message, index, turn, sizeBytes } of generatedOutputs(thread, studio, origin, revision)) {
      // A pasted Space link is not evidence that this conversation published it.
      if (location.type === 'artifact') continue;
      add({
        id: 'local_' + JSON.stringify([thread.id, message, entryKey(location)]), kind, title,
        path: displayPath(location), session_id: thread.cuemeshSessionId, message_id: turn.runId || turn.id,
        turn_index: index, agent_id: thread.agentId, size_bytes: sizeBytes,
        created_at: timestamp(turn.startedAtMs) ?? timestamp(turn.timestamp) ?? '',
      }, 'thread', thread, location, project);
    }
  }
  return entries;
}

function recent(a: LibraryEntry, b: LibraryEntry) {
  return (b.timestamp ?? '').localeCompare(a.timestamp ?? '') || a.key.localeCompare(b.key) ||
    a.record.id.localeCompare(b.record.id) || (a.thread?.id ?? '').localeCompare(b.thread?.id ?? '');
}

function priority(entry: LibraryEntry) {
  if (entry.locator) return entry.thread ? 4 : 3;
  if (entry.source === 'indexed') return 2;
  return entry.thread ? 1 : 0;
}

export function filterLibrary(entries: LibraryEntry[], filter: LibraryFilter & { source?: string }) {
  const text = filter.query?.trim().toLocaleLowerCase();
  const results = new Map<string, LibraryEntry>();
  const pictures = new Map<string, number>();
  const from = filter.from ? Date.parse(filter.from) : -Infinity;
  const to = filter.to ? Date.parse(filter.to) : Infinity;
  for (const entry of entries) {
    const { record, thread, timestamp: date } = entry;
    if (filter.project && entry.project !== filter.project) continue;
    if (filter.threadId && thread?.id !== filter.threadId) continue;
    if (filter.source && entry.source !== filter.source) continue;
    if (filter.kind && record.kind !== filter.kind) continue;
    if ((filter.from || filter.to) && (!date || Date.parse(date) < from || Date.parse(date) >= to)) continue;
    if (text && ![record.title, record.issue_key, entry.location.type === 'picture' ? '' : outputName(entry.location)]
      .some(value => value?.toLocaleLowerCase().includes(text))) continue;
    let identity = entry.key;
    if (entry.location.type === 'picture') {
      // Compare the already-published bytes without copying them into records or searchable labels.
      const bytes = entry.location.read();
      if (!pictures.has(bytes)) pictures.set(bytes, pictures.size);
      identity = 'picture-' + pictures.get(bytes);
    }
    const key = entry.location.type === 'artifact' ? identity : JSON.stringify([entry.project, identity]);
    const previous = results.get(key);
    if (!previous || priority(entry) > priority(previous) ||
        (priority(entry) === priority(previous) && recent(entry, previous) < 0)) results.set(key, entry);
  }
  return Array.from(results.values()).sort(recent);
}
