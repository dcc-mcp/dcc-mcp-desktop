import { parseLoopbackOriginPort, resolveCueMeshOrigin, usesManagedCueMeshOrigin } from '../platform/platformAdapter';
import type { CueMeshClient } from './cuemeshClient';
import { getCueMeshHostStatus } from './workbenchCommands';

export interface RegisteredProject {
  id: string;
  title: string;
  path: string;
  created_at: string | null;
}

export interface ProjectScope {
  leadId: string;
  connectionRevision: number;
}

export interface ProjectListing {
  projects: RegisteredProject[];
  canCreate: boolean;
}

export interface ProjectReceipt {
  project: RegisteredProject;
  created: boolean;
  reused: boolean;
}

export type ProjectFailure = 'stale' | 'denied' | 'invalidName' | 'conflict' | 'invalidResponse' | 'unavailable';

export class ProjectRegistryError extends Error {
  constructor(readonly code: ProjectFailure) {
    super(code);
    this.name = 'ProjectRegistryError';
  }
}

type Connection = Pick<CueMeshClient, 'getBaseUrl' | 'getConnectionRevision' | 'getAuthHeaders'>;
type RequestJson = (path: string, init: RequestInit & { jsonBody?: { name: string } }) => Promise<{ data: unknown }>;

export interface ProjectRegistry {
  getConnectionRevision(): number;
  verify(scope: ProjectScope, signal?: AbortSignal): Promise<void>;
  list(scope: ProjectScope, signal?: AbortSignal): Promise<ProjectListing>;
  create(scope: ProjectScope, name: string, signal?: AbortSignal): Promise<ProjectReceipt>;
}

const changes = new Set<(revision: number) => void>();

/** A successful Agent write invalidates a list. Tool output is never project metadata. */
export function notifyProjectRegistryChanged(connectionRevision: number) {
  for (const listener of changes) listener(connectionRevision);
}

export function subscribeProjectRegistry(listener: (revision: number) => void) {
  changes.add(listener);
  return () => { changes.delete(listener); };
}

function printable(value: unknown): value is string {
  return typeof value === 'string' && !!value && value === value.trim() &&
    !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
}

export function validProjectName(name: string): boolean {
  return printable(name) && !/[\\/]/u.test(name) && Array.from(name).length <= 128;
}

/** Identity for comparison only. Preserve the server spelling when opening a chat. */
export function projectPathKey(raw?: string | null): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const path = raw.trim().replace(/^\\\\\?\\UNC\\/iu, '\\\\').replace(/^\\\\\?\\/u, '');
  if (/^(?:[a-z]:[\\/]|[\\/]{2})/iu.test(path)) {
    return path.replace(/\\/gu, '/').replace(/\/+$/u, '').toLowerCase();
  }
  return path.replace(/\/+$/u, '') || '/';
}

/** Only an absolute local directory can own a project chat. Reject shares, devices and path traversal. */
export function isLocalProjectDirectory(path: unknown): path is string {
  if (!printable(path)) return false;
  const local = path.replace(/^\\\\\?\\/u, '');
  const windows = /^[a-z]:[\\/]/iu.test(local);
  if (!windows && (!path.startsWith('/') || path.includes('\\'))) return false;
  const parts = local.slice(windows ? 3 : 1).replace(/[\\/]$/u, '').split(/[\\/]/u);
  return parts.every(part => {
    if (!part || part === '.' || part === '..') return false;
    if (!windows) return true;
    return !/[<>:"|?*]|[. ]$/u.test(part) && !/^(?:aux|nul|con|prn|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part);
  });
}

function requireResponse(value: unknown): asserts value {
  if (!value) throw new ProjectRegistryError('invalidResponse');
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseProject(value: unknown): RegisteredProject {
  requireResponse(object(value));
  const { id, title, path, created_at } = value;
  requireResponse(printable(id) && printable(title) && isLocalProjectDirectory(path));
  requireResponse(created_at === null || (typeof created_at === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/iu.test(created_at) &&
    Number.isFinite(Date.parse(created_at))));
  return { id, title, path, created_at: typeof created_at === 'string' ? created_at : null };
}

/** Overlapping pages can repeat a row. Never resolve conflicting identities by arrival order. */
export function uniqueProjects(rows: readonly RegisteredProject[]): RegisteredProject[] {
  const byId = new Map<string, RegisteredProject>();
  const byPath = new Map<string, string>();
  for (const project of rows) {
    const key = projectPathKey(project.path);
    const other = byId.get(project.id);
    requireResponse(!other || (projectPathKey(other.path) === key && other.title === project.title));
    requireResponse(!byPath.has(key) || byPath.get(key) === project.id);
    byId.set(project.id, project);
    byPath.set(key, project.id);
  }
  return [...byId.values()];
}

function failure(error: unknown) {
  if (error instanceof ProjectRegistryError) return error;
  // requestJson includes private server details after the status. Never forward them to the view.
  const status = error instanceof Error ? /^CueMesh HTTP (\d{3})\b/u.exec(error.message)?.[1] : '';
  if (status === '409') return new ProjectRegistryError('conflict');
  if (status === '400' || status === '422') return new ProjectRegistryError('invalidName');
  if (status === '401' || status === '403') return new ProjectRegistryError('denied');
  return new ProjectRegistryError('unavailable');
}

function route(scope: ProjectScope) {
  const { leadId } = scope;
  if (!printable(leadId) || leadId === '.' || leadId === '..' || /[\\/%?#]/u.test(leadId)) {
    throw new ProjectRegistryError('denied');
  }
  return '/api/v1/personal/' + encodeURIComponent(leadId) + '/projects';
}

export function createProjectRegistry(client: Connection, requestJson: RequestJson): ProjectRegistry {
  function current(scope: ProjectScope, signal?: AbortSignal) {
    if (signal?.aborted || !Number.isSafeInteger(scope.connectionRevision) || scope.connectionRevision < 0 ||
        scope.connectionRevision !== client.getConnectionRevision()) throw new ProjectRegistryError('stale');
    const base = client.getBaseUrl();
    if (parseLoopbackOriginPort(base) === null || base !== resolveCueMeshOrigin()) {
      throw new ProjectRegistryError('denied');
    }
    return base;
  }

  async function verify(scope: ProjectScope, signal?: AbortSignal) {
    const base = current(scope, signal);
    // A managed Desktop supplies its instance credential inside the native loopback bridge.
    const authorization = client.getAuthHeaders().Authorization;
    if (authorization !== undefined) {
      if (!/^Bearer \S+$/u.test(authorization)) throw new ProjectRegistryError('denied');
      return;
    }
    if (!usesManagedCueMeshOrigin(base)) throw new ProjectRegistryError('denied');
    const host = await getCueMeshHostStatus();
    if (current(scope, signal) !== base || !usesManagedCueMeshOrigin(base) || host?.online !== true ||
        host.loopback_url !== base || host.port !== parseLoopbackOriginPort(base)) {
      throw new ProjectRegistryError('denied');
    }
  }

  async function request(scope: ProjectScope, suffix: string, signal?: AbortSignal, name?: string) {
    const path = route(scope) + suffix;
    const timeout = AbortSignal.timeout(12000);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const base = current(scope, signal);
    try {
      await verify(scope, requestSignal);
      if (base !== current(scope, requestSignal)) throw new ProjectRegistryError('stale');
      const { data } = await requestJson(path, {
        ...(name === undefined ? { method: 'GET' } : { method: 'POST', jsonBody: { name } }),
        signal: requestSignal, redirect: 'error',
      });
      if (base !== current(scope, requestSignal)) throw new ProjectRegistryError('stale');
      return data;
    } catch (error) {
      current(scope, signal);
      if (timeout.aborted) throw new ProjectRegistryError('unavailable');
      throw failure(error);
    }
  }

  return {
    getConnectionRevision: () => client.getConnectionRevision(),
    verify,
    async list(scope, signal) {
      const projects: RegisteredProject[] = [];
      let canCreate = true;
      let offset = 0;
      for (;;) {
        const page = await request(scope, '?limit=50&offset=' + offset, signal);
        requireResponse(object(page) && Array.isArray(page.projects) && page.projects.length <= 50 &&
          typeof page.can_create === 'boolean');
        canCreate &&= page.can_create;
        projects.push(...page.projects.map(parseProject));
        const next = page.next_offset;
        if (next === null) return { projects: uniqueProjects(projects), canCreate };
        requireResponse(typeof next === 'number' && Number.isSafeInteger(next) && next > offset);
        offset = next;
      }
    },
    async create(scope, rawName, signal) {
      const name = rawName.trim();
      if (!validProjectName(name)) throw new ProjectRegistryError('invalidName');
      const data = await request(scope, '', signal, name);
      requireResponse(object(data) && typeof data.created === 'boolean' &&
        typeof data.reused === 'boolean' && data.reused !== data.created);
      return { project: parseProject(data.project), created: data.created, reused: data.reused };
    },
  };
}
