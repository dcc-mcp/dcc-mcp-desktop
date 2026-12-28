import { invoke } from '@tauri-apps/api/core';
import { resolveCueMeshOrigin, usesManagedCueMeshOrigin } from '../platform/platformAdapter';
import { cuemeshClient } from './cuemeshClient';

interface Host {
  instanceId: string;
  leadAgentId: string | null;
}

type Operation =
  | { op: 'accountMe' }
  | { op: 'listProjects'; offset: number; limit: number }
  | { op: 'addProject'; body: { name: string } }
  | { op: 'listItems' | 'getItem'; itemId?: string }
  | { op: 'registerItem'; body: object }
  | { op: 'sessionRun' | 'personalRun'; body: object; idempotencyKey: string };

interface Reply { status: number; body: unknown }
interface ActiveConnection {
  getConnectionRevision(): number;
  getBaseUrl(): string;
  getAuthHeaders(): Record<string, string>;
}
type Active = () => boolean;

/** The general HTTP transport never handles private desktop requests. */
export function desktopManaged(client: ActiveConnection = cuemeshClient) {
  const origin = client.getBaseUrl();
  return /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && origin === resolveCueMeshOrigin() &&
    usesManagedCueMeshOrigin(origin) && Object.keys(client.getAuthHeaders()).length === 0;
}

function deny(status = 403) {
  return Object.assign(new Error('Management operation unavailable'), { status });
}

function response<T>(reply: Reply): T {
  if (!reply || !Number.isInteger(reply.status)) throw deny(502);
  if (reply.status < 200 || reply.status >= 300) throw deny(reply.status);
  if (!reply.body || typeof reply.body !== 'object' || Array.isArray(reply.body)) throw deny(502);
  return reply.body as T;
}

const owners = new WeakMap<ActiveConnection, { revision: number; origin: string; instance: string }>();

async function inspect(client: ActiveConnection, current: Active) {
  if (!desktopManaged(client) || !current()) throw deny();
  const origin = client.getBaseUrl();
  const revision = client.getConnectionRevision();
  const active = () => current() && revision === client.getConnectionRevision() &&
    origin === client.getBaseUrl() && desktopManaged(client);
  const host = response<Host>(await invoke<Reply>('desktop_management', {
    origin, instanceId: null, request: { op: 'inspect' },
  }).catch(() => { throw deny(503); }));
  if (!active() || typeof host.instanceId !== 'string' || !host.instanceId.trim() ||
      ![null, 'voxy-lead'].includes(host.leadAgentId)) throw deny();
  const previous = owners.get(client);
  if (previous?.revision === revision && (previous.origin !== origin || previous.instance !== host.instanceId)) {
    throw deny(409);
  }
  owners.set(client, { revision, origin, instance: host.instanceId });
  return { ...host, origin, active };
}

async function send<T>(host: Awaited<ReturnType<typeof inspect>>, request: Operation): Promise<T> {
  if (!host.active()) throw deny(409);
  const reply = await invoke<Reply>('desktop_management', {
    origin: host.origin, instanceId: host.instanceId, request,
  }).catch(() => { throw deny(503); });
  if (!host.active()) throw deny(409);
  return response<T>(reply);
}

export async function desktopProjects(
  client: ActiveConnection, agentId: string, offset: number, name: string | undefined, signal: AbortSignal,
): Promise<unknown> {
  if (!Number.isSafeInteger(offset) || offset < 0 || agentId !== 'voxy-lead') throw deny();
  const host = await inspect(client, () => !signal.aborted);
  if (host.leadAgentId !== agentId) throw deny();
  if (name === undefined) return send(host, { op: 'listProjects', limit: 50, offset });
  if (!name || name !== name.trim() || /[\\/\u0000-\u001f\u007f]/.test(name) || [...name].length > 128) throw deny(400);
  return send(host, { op: 'addProject', body: { name } });
}

const prefix = '/api/v1/library/items';
const fields = new Set(['project', 'project_id', 'session_id', 'agent_id']);

/** Only the four library operations are translated. No caller-controlled native URL or headers. */
function libraryOperation(path: string, init: RequestInit): Operation {
  const method = (init.method || 'GET').toUpperCase();
  if (path === '/api/v1/accounts/me' && method === 'GET' && !init.body) return { op: 'accountMe' };
  if (path === prefix && method === 'POST' && typeof init.body === 'string') {
    const body = JSON.parse(init.body);
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).some(key => !['run_id', 'agent_id', 'session_id', 'project', 'outputs'].includes(key)) ||
        !Array.isArray(body.outputs) || body.outputs.length < 1 || body.outputs.length > 64 ||
        new TextEncoder().encode(init.body).byteLength > 65536) throw deny(400);
    return { op: 'registerItem', body };
  }
  if (method !== 'GET' || init.body != null || path.includes('#') || !path.startsWith(prefix)) throw deny();
  const [route, query, extra] = path.split('?');
  if (extra !== undefined) throw deny(400);
  const details = route !== prefix;
  const filter: Record<string, string | number> = {};
  for (const [key, value] of new URLSearchParams(query)) {
    if (Object.prototype.hasOwnProperty.call(filter, key) || !value) throw deny(400);
    if (fields.has(key) || (!details && (key === 'q' || key === 'kind'))) filter[key] = value;
    else if (!details && (key === 'offset' || key === 'limit')) {
      const number = Number(value);
      if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(number) ||
          (key === 'limit' && (number < 1 || number > 100))) throw deny(400);
      filter[key] = number;
    } else throw deny(400);
  }
  if (!details) return { op: 'listItems', ...filter };
  if (!route.startsWith(prefix + '/')) throw deny();
  const itemId = decodeURIComponent(route.slice(prefix.length + 1));
  if (!/^[a-zA-Z0-9_-]{1,1024}$/.test(itemId)) throw deny();
  return { op: 'getItem', itemId, ...filter };
}

export async function desktopLibrary<T>(path: string, init: RequestInit = {}): Promise<T> {
  const operation = libraryOperation(path, init);
  const host = await inspect(cuemeshClient, () => !init.signal?.aborted);
  return send<T>(host, operation);
}

// Only a successful inspection for the same production host may select this path.
// A route denial after selection is terminal. It must never be replayed as an ordinary turn.
export async function desktopPrimaryRun<T>(
  client: ActiveConnection,
  input: { agentId: string; content: string; source?: string; lane?: string; context?: Record<string, unknown> },
  options: Readonly<Record<string, unknown>>,
  idempotencyKey: string,
  current: Active,
): Promise<T | null> {
  if (!desktopManaged(client) || input.agentId !== 'voxy-lead' || input.source !== 'desktop' ||
      input.lane !== 'auto' || !input.content.trim() || !current() ||
      Object.keys(options).some(key => !['model', 'tier', 'effort', 'permission_mode'].includes(key))) return null;
  const mode = options.permission_mode;
  if (mode !== undefined && !['approval', 'default', 'workspace-write', 'acceptEdits', 'plan', 'read-only'].includes(String(mode))) return null;
  const context = input.context;
  if (!context || context.kind !== 'other' || context.app !== 'desktop' || context.origin_source !== 'desktop' ||
      Object.keys(context).some(key => !['kind', 'app', 'attrs', 'origin_source'].includes(key)) ||
      !context.attrs || typeof context.attrs !== 'object' || Array.isArray(context.attrs) ||
      Object.keys(context.attrs).length !== 0) return null;
  const { getCueMeshHostStatus } = await import('./workbenchCommands');
  const { parseLoopbackOriginPort } = await import('../platform/platformAdapter');
  const base = client.getBaseUrl();
  const status = await getCueMeshHostStatus().catch(() => null);
  if (!current() || !desktopManaged(client) || client.getBaseUrl() !== base) throw deny(409);
  if (!status?.online || status.loopback_url !== base || status.port !== parseLoopbackOriginPort(base) ||
      !('management_available' in status) || status.management_available !== true) return null;
  const host = await inspect(client, current);
  if (host.leadAgentId !== input.agentId) throw deny();
  const body = { content: input.content, source: 'desktop', lane: 'serial', options,
    context: { ...context, attrs: { input_modality: 'text' } } };
  return send<T>(host, { op: 'personalRun', body, idempotencyKey });
}
