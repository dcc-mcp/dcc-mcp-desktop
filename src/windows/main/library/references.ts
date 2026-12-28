import { cuemeshClient } from '../../../api/cuemeshClient';
import { libraryAccount, readLibraryItem } from '../../../api/libraryIndex';
import { stableId } from '../../../lib/assistantActions';
import type { WorkbenchThread } from '../../../types/workbench';
import { bindChildren, emptyLibrary } from './data';
import { libraryEntries, type LibraryEntry } from './projection';

// Keep only routing hints for issued references, never a copy of a publication or its credentials.
// An evicted ID can still be resolved by rebuilding the authorized list.
interface ReferenceHint {
  scope: string;
  locator?: string;
  threadId?: string;
  source: LibraryEntry['source'];
}
const locators = new Map<string, ReferenceHint>();
const capacity = 1024;

export function rememberLocator(id: string, scope: string, entry: LibraryEntry) {
  locators.delete(id);
  if (locators.size >= capacity) locators.delete(locators.keys().next().value);
  locators.set(id, { scope, locator: entry.locator, threadId: entry.thread?.id, source: entry.source });
}

export function knownLocator(id: string, scope: string) {
  const hint = locators.get(id);
  return hint?.scope === scope ? hint : undefined;
}

export function libraryReference(entry: LibraryEntry, scope: string) {
  const { location, thread, project, locator } = entry;
  const key = location.type === 'picture' ? location.read() : entry.key;
  // Never let a revoked server ID resolve to a chat copy with the same path.
  const identity = [key, project, thread?.cuemeshSessionId ?? null];
  if (locator) identity.push(locator, entry.projectId ?? null, entry.record.kind, entry.source,
    entry.record.session_id ?? null, entry.record.parent_session_id ?? null, entry.record.agent_id ?? null);
  return stableId(locator ? 'library_index' : 'library', scope, JSON.stringify(identity));
}

export async function resolveLibraryItem(
  locator: string, threads: WorkbenchThread[], agentId: string, current: () => boolean,
) {
  const account = await libraryAccount(current);
  const item = await readLibraryItem(locator, { agent_id: agentId });
  if (!current() || item.account_id !== account) throw 'denied';
  const data = await bindChildren({ ...emptyLibrary, items: [item] }, threads, current);
  if (!current()) throw 'denied';
  const entries = libraryEntries(data, threads, agentId, cuemeshClient.getStudioBridgeUrl(),
    cuemeshClient.getBaseUrl(), cuemeshClient.getConnectionRevision(), false);
  if (!entries.length) throw data.partial ? 'unavailable' : 'denied';
  return entries[0];
}
