import { extractCloudRelayNodePrefix, isLoopbackHostname, isTauriShell, usesManagedCueMeshOrigin } from '../platform/platformAdapter.js';
import { linkedDcc, panelInstances } from '../platform/linkedDcc.js';
import type { CueMeshClient } from './cuemeshClient.js';
import { loopbackAwareFetch } from './tauriLoopbackFetch.js';

type Client = Pick<CueMeshClient, 'getBaseUrl' | 'getConnectionRevision' | 'getAuthHeaders'>;
export interface SkillTarget { id: string; app: string; pid: number }
export type InstanceSkillState = 'available' | 'discovered' | 'disabled';
export type InstanceSkills = ReadonlyMap<string, InstanceSkillState>;
export type HomeRecord = { etag: string; home: unknown };
export interface GuidanceLabel { id: string; name: string; description: string }
export interface AgentGuidance {
  agentId: string;
  items: ReadonlyMap<string, GuidanceLabel>;
  shortcuts: readonly { skillId: string; host: string; phase: string; group: string }[];
}
export class HomeRequestError extends Error {
  constructor(readonly code: 'stale' | 'conflict' | 'invalid' | 'unavailable') {
    super(code);
  }
}

const preferences = '/api/v1/settings/preferences';
const inventory = '/api/v1/dcc/instances';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export function completeTarget(target: SkillTarget) {
  return uuid.test(target.id) && target.id !== '00000000-0000-0000-0000-000000000000' &&
    !!target.app && Number.isSafeInteger(target.pid) && target.pid > 0 && target.pid <= 0xffffffff;
}

function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new HomeRequestError('invalid');
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function displayText(value: unknown, limit: number) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
}

/** Only catalog labels and structured placements cross the API boundary. */
export function agentGuidance(data: unknown, agentId: string): AgentGuidance {
  requireValid(record(data) && data.agent_id === agentId && record(data.skills) &&
    data.skills.status === 'supported' && Array.isArray(data.skills.items) && data.skills.items.length <= 4096 &&
    Array.isArray(data.prompt_guidance) && data.prompt_guidance.length <= 4096);
  const allowed = new Set(data.prompt_guidance);
  const seen = new Set<string>();
  const items = new Map<string, GuidanceLabel>();
  for (const row of data.skills.items) {
    if (!record(row) || typeof row.id !== 'string' || !allowed.has(row.id)) continue;
    if (seen.has(row.id)) {
      items.delete(row.id);
      continue;
    }
    seen.add(row.id);
    const name = displayText(row.name, 80);
    if (name && row.enabled === true && row.drift === false && row.source === 'declared') {
      items.set(row.id, { id: row.id, name, description: displayText(row.description, 160) });
    }
  }
  const shortcuts = [];
  if (Array.isArray(data.home_shortcuts) && data.home_shortcuts.length <= 256) {
    for (const row of data.home_shortcuts) {
      if (!record(row) || Object.keys(row).length !== 4) continue;
      const { skillId, host, phase, group } = row;
      if (typeof skillId === 'string' && items.has(skillId) && typeof host === 'string' &&
          typeof phase === 'string' && typeof group === 'string') shortcuts.push({ skillId, host, phase, group });
    }
  }
  return { agentId, items, shortcuts };
}

export function instanceSkills(value: unknown, target: SkillTarget): InstanceSkills {
  requireValid(completeTarget(target) && record(value) && value.instance_id === target.id &&
    Array.isArray(value.skills) && value.skills.length <= 1600);
  const skills = new Map<string, InstanceSkillState>();
  for (const row of value.skills) {
    requireValid(record(row) && typeof row.name === 'string' && row.name.length <= 128 &&
      !!row.name && row.name.trim() === row.name && !/[\x00-\x1f\x7f]/.test(row.name) && !skills.has(row.name));
    const status = row.available !== true ? 'disabled' :
      row.status === 'loaded' && row.loaded === true ? 'available' :
      row.status === 'discovered' && row.loaded === false ? 'discovered' : 'disabled';
    skills.set(row.name, status);
  }
  return skills;
}

/** Only use the workbench's current authenticated transport, including a same-origin linked panel. */
export function supportsHomeConnection(client: Client) {
  try {
    const base = client.getBaseUrl();
    const url = new URL(base);
    const linked = linkedDcc();
    if (linked === null || (linked && linked.origin !== base)) return false;
    const sameOrigin = typeof window !== 'undefined' && url.origin === window.location?.origin;
    const relay = sameOrigin && extractCloudRelayNodePrefix(window.location.pathname || '');
    if (base !== url.origin && !(relay && base === url.origin + relay)) return false;
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && (isLoopbackHostname(url.hostname) || sameOrigin))) return false;
    return sameOrigin || usesManagedCueMeshOrigin(base) || !!client.getAuthHeaders().Authorization;
  } catch { return false; }
}

export function homeSkillApi(client: Client, revision: number, signal: AbortSignal,
  transport = loopbackAwareFetch) {
  const base = client.getBaseUrl();
  function check() {
    if (signal.aborted || revision !== client.getConnectionRevision() || base !== client.getBaseUrl() ||
        !supportsHomeConnection(client)) throw new HomeRequestError('stale');
  }

  async function request(path: string, patch?: HomeRecord) {
    check();
    const url = base + path;
    const auth = client.getAuthHeaders();
    // Older embedded Chromium builds only implement AbortController.
    const control = new AbortController();
    const abort = () => control.abort();
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 8000);
    try {
      const response = await transport(url, {
        method: patch ? 'PATCH' : 'GET', cache: 'no-store', redirect: 'error', signal: control.signal,
        credentials: auth.Authorization ? 'omit' : 'include',
        headers: { Accept: 'application/json', ...auth,
          ...(patch && { 'Content-Type': 'application/json', 'If-Match': patch.etag }) },
        ...(patch && { body: JSON.stringify({ assistant_home: patch.home }) }),
      });
      check();
      if (control.signal.aborted) throw new HomeRequestError('unavailable');
      requireValid(!response.redirected && (!response.url || response.url === url));
      if (patch && [409, 412].includes(response.status)) throw new HomeRequestError('conflict');
      if (!patch && path === preferences && [404, 405, 501].includes(response.status)) {
        return { data: {} as Record<string, unknown>, etag: null };
      }
      if (!response.ok) throw new HomeRequestError('unavailable');
      requireValid(response.headers.get('content-type')?.split(';')[0].trim() === 'application/json');
      const data: unknown = await response.json();
      check();
      if (control.signal.aborted) throw new HomeRequestError('unavailable');
      requireValid(record(data));
      return { data, etag: response.headers.get('etag') };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }

  // A loopback URL can carry a device cookie. Resolve the principal on the same
  // transport as the actual request, even when the endpoint revision is unchanged.
  async function account() {
    const { data } = await request('/api/v1/accounts/me');
    requireValid(typeof data.account_id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(data.account_id));
    requireValid(data.subject_id === undefined || (typeof data.subject_id === 'string' && !!data.subject_id));
    return JSON.stringify([base, data.account_id, data.subject_id]);
  }

  async function verify(owner: string) {
    if (owner !== await account()) throw new HomeRequestError('stale');
  }

  async function settings(owner: string, patch?: HomeRecord): Promise<HomeRecord | null> {
    if (patch) {
      requireValid(/^"(0|[1-9]\d*)"$/.test(patch.etag));
      await verify(owner);
    }
    const { data, etag } = await request(preferences, patch);
    await verify(owner);
    const supported = Object.prototype.hasOwnProperty.call(data, 'assistant_home');
    if (!patch && !supported) return null;
    requireValid(supported && etag && /^"(0|[1-9]\d*)"$/.test(etag) &&
      Number.isSafeInteger(Number(etag.slice(1, -1))) &&
      (!patch || Number(etag.slice(1, -1)) > Number(patch.etag.slice(1, -1))));
    return { etag, home: data.assistant_home };
  }

  async function skills(owner: string, target: SkillTarget, current = () => true): Promise<InstanceSkills> {
    requireValid(completeTarget(target));
    const panel = linkedDcc();
    requireValid(!panel || (panel.id === target.id && panel.app === target.app && panel.pid === target.pid));
    const requireSelection = () => {
      if (!current()) throw new HomeRequestError('stale');
    };
    const verifyTarget = async () => {
      requireSelection();
      const { data } = await request(inventory);
      requireSelection();
      if (panel) {
        requireValid(panelInstances(data, panel).length === 1);
        return;
      }
      // Ordinary Desktop registrations may have no lifecycle type. The linked
      // panel above additionally requires an explicit GUI registration.
      requireValid(Array.isArray(data.instances) && data.instances.length <= 4096);
      const rows = data.instances.filter(row => row?.id === target.id);
      const [row] = rows;
      requireValid(rows.length === 1 && row.app === target.app && row.host_pid === target.pid &&
        row.access_mode === 'allow' && row.online !== false && !row.stale && !row.revoked && row.dispatch_ready !== false);
    };
    requireSelection();
    await verify(owner);
    await verifyTarget();
    const reply = await request(inventory + '/' + target.id + '/skills');
    const result = instanceSkills(reply.data, target);
    await verifyTarget();
    await verify(owner);
    requireSelection();
    return result;
  }

  async function guidance(owner: string, agentId: string, current = () => true): Promise<AgentGuidance> {
    requireValid(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(agentId) && !agentId.includes('..'));
    requireValid(typeof window === 'undefined' || isTauriShell() || window.location?.origin === new URL(base).origin);
    if (!current()) throw new HomeRequestError('stale');
    await verify(owner);
    if (!current()) throw new HomeRequestError('stale');
    const { data } = await request('/api/v1/agents/' + encodeURIComponent(agentId) + '/skills');
    const result = agentGuidance(data, agentId);
    if (!current()) throw new HomeRequestError('stale');
    await verify(owner);
    if (!current()) throw new HomeRequestError('stale');
    return result;
  }

  return { account, settings, skills, guidance, check };
}

export type HomeSkillApi = ReturnType<typeof homeSkillApi>;
