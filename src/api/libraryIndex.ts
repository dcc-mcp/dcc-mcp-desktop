import { libraryKinds } from '../lib/assistantActions';
import { isLoopbackHostname, resolveCueMeshOrigin } from '../platform/platformAdapter';
import { cuemeshClient } from './cuemeshClient';
import { requestJson, type OutputAssetKind } from './cuemeshNextClient';
import { desktopLibrary, desktopManaged } from './desktopManagement';

export interface LibraryItem {
  id: string;
  source: 'artifact' | 'output';
  account_id: string;
  kind: OutputAssetKind;
  title: string;
  created_at: string;
  updated_at: string;
  project?: string;
  project_id?: string;
  session_id?: string;
  parent_session_id?: string;
  agent_id?: string;
  message_id?: string;
  turn_index?: number;
  artifact_id?: string;
  version?: number;
  path?: string;
  size_bytes?: number;
  duration_ms?: number;
}

export interface LibraryItemScope {
  project?: string;
  project_id?: string;
  session_id?: string;
  agent_id?: string;
}

export interface LibraryItemQuery extends LibraryItemScope {
  q?: string;
  kind?: OutputAssetKind | 'all';
  limit?: number;
  offset?: number;
}

export interface LibraryItemPage {
  items: LibraryItem[];
  count: number;
  has_more: boolean;
  next_offset: number | null;
  partial: boolean;
  truncated: boolean;
}

const route = '/api/v1/library/items';
type LibraryListener = (connectionRevision: number, sessionId?: string) => void;
const listeners = new Set<LibraryListener>();

/** A successful registration invalidates the list. The receipt itself never grants access. */
export function notifyLibraryChanged(connectionRevision: number, sessionId?: string) {
  for (const listener of listeners) listener(connectionRevision, sessionId);
}

export function subscribeLibraryChanges(listener: LibraryListener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function hasLibraryCredential() {
  return desktopManaged() || /^Bearer \S+$/.test(cuemeshClient.getAuthHeaders().Authorization ?? '');
}

function scopeParams(scope: LibraryItemScope) {
  const params = new URLSearchParams();
  for (const field of ['project', 'project_id', 'session_id', 'agent_id'] as const) {
    if (scope[field]) params.set(field, scope[field]);
  }
  return params;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 && value === value.trim() &&
    value !== '.' && value !== '..' && !/[\x00-\x1f\x7f]/.test(value);
}

/** Do not retain extra server fields such as snippets, HTML, preview URLs or context. */
function publication(raw: LibraryItem): LibraryItem | undefined {
  if (!identifier(raw?.id) || !identifier(raw.account_id) || !libraryKinds.includes(raw.kind) ||
      typeof raw.title !== 'string' || typeof raw.created_at !== 'string' || typeof raw.updated_at !== 'string' ||
      (raw.source !== 'output' && raw.source !== 'artifact')) return;
  const item: LibraryItem = {
    id: raw.id, account_id: raw.account_id, source: raw.source, kind: raw.kind, title: raw.title,
    created_at: raw.created_at, updated_at: raw.updated_at,
  };
  for (const field of ['session_id', 'parent_session_id', 'agent_id', 'message_id', 'artifact_id'] as const) {
    if (raw[field] == null) continue;
    if (!identifier(raw[field])) return;
    item[field] = raw[field];
  }
  for (const field of ['project', 'project_id', 'path'] as const) {
    if (raw[field] == null) continue;
    if (typeof raw[field] !== 'string' || raw[field].length > 4096) return;
    item[field] = raw[field];
  }
  for (const field of ['turn_index', 'version', 'size_bytes', 'duration_ms'] as const) {
    if (Number.isSafeInteger(raw[field]) && raw[field] >= 0) item[field] = raw[field];
  }
  if (item.source === 'artifact' ? !item.artifact_id || item.kind !== 'space' : !item.session_id || !item.path) return;
  return item;
}

async function read<T>(path: string, signal?: AbortSignal) {
  const revision = cuemeshClient.getConnectionRevision();
  const base = cuemeshClient.getBaseUrl();
  const endpoint = new URL(base);
  const managed = desktopManaged();
  if (base !== resolveCueMeshOrigin() || base !== endpoint.origin ||
      (endpoint.protocol !== 'https:' && (endpoint.protocol !== 'http:' || !isLoopbackHostname(endpoint.hostname))) ||
      !hasLibraryCredential()) throw 'denied';
  const timeout = signal ?? AbortSignal.timeout(8000);
  timeout.throwIfAborted();
  let result: T;
  try {
    result = managed
      ? await desktopLibrary<T>(path, { signal: timeout })
      : await requestJson<T>(path, {
        headers: cuemeshClient.getAuthHeaders(), credentials: 'omit', redirect: 'error', cache: 'no-store', signal: timeout,
      });
  } catch (error) {
    if (error === 'denied' || error === 'unavailable') throw error;
    const status = typeof error === 'object' && error && 'status' in error ? error.status : undefined;
    // Only a standalone server can signal the absence of the modern listing route.
    if (managed && path.startsWith(route + '?') && [404, 405, 501].includes(Number(status))) throw 'unavailable';
    throw Object.assign(new Error('Library read failed'), { status });
  }
  timeout.throwIfAborted();
  if (managed !== desktopManaged() || revision !== cuemeshClient.getConnectionRevision() ||
      base !== resolveCueMeshOrigin() || base !== cuemeshClient.getBaseUrl()) throw 'denied';
  return result;
}

/** A private account read is bound to the same managed host as the following library operation. */
export async function libraryAccount(current: () => boolean) {
  const revision = cuemeshClient.getConnectionRevision();
  if (!current() || !hasLibraryCredential()) throw 'denied';
  if (desktopManaged()) {
    const me = await read<{ account_id?: string; auth_method?: string }>('/api/v1/accounts/me');
    if (!current() || !desktopManaged() || revision !== cuemeshClient.getConnectionRevision() || !identifier(me?.account_id) ||
        me.auth_method === 'loopback' || me.auth_method === 'cookie') throw 'denied';
    return me.account_id;
  }
  const scope = await cuemeshClient.getDisplayAccountScope();
  if (!current() || desktopManaged() || scope?.revision !== revision || !scope.userId?.startsWith('account-') ||
      scope.userId.length === 'account-'.length) throw 'denied';
  return scope.userId.slice('account-'.length);
}

export async function listLibraryItems(query: LibraryItemQuery = {}, signal?: AbortSignal): Promise<LibraryItemPage> {
  const { limit = 50, offset = 0 } = query;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) {
    throw new RangeError('Invalid library page');
  }
  const params = scopeParams(query);
  if (query.q?.trim()) params.set('q', query.q.trim());
  if (query.kind && query.kind !== 'all') params.set('kind', query.kind);
  params.set('limit', String(limit));
  params.set('offset', String(offset));
  const page = await read<LibraryItemPage>(route + '?' + params, signal);
  if (!Array.isArray(page?.items) || page.items.length > limit || page.count !== page.items.length ||
      typeof page.partial !== 'boolean' || typeof page.truncated !== 'boolean' ||
      page.has_more !== (page.next_offset !== null) ||
      (page.has_more && (!Number.isSafeInteger(page.next_offset) || page.next_offset <= offset))) {
    throw new Error('Invalid library page');
  }
  const items = page.items.map(publication).filter((item): item is LibraryItem => !!item);
  return {
    items, count: items.length, next_offset: page.next_offset, has_more: page.has_more,
    partial: page.partial || items.length !== page.count, truncated: page.truncated,
  };
}

export async function readLibraryItem(id: string, scope: LibraryItemScope = {}, signal?: AbortSignal): Promise<LibraryItem> {
  if (!identifier(id)) throw 'denied';
  const params = scopeParams(scope).toString();
  const result = await read<{ item: LibraryItem }>(route + '/' + encodeURIComponent(id) + (params ? '?' + params : ''), signal);
  const item = publication(result?.item);
  if (item?.id !== id) throw 'denied';
  return item;
}
