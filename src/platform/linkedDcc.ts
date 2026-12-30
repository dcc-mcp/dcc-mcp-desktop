import type { DccInstanceBinding, LiveDccEndpoint } from '../types/workbench';

/** A panel target only narrows an existing session. The service owns authorization. */
export interface LinkedDcc extends DccInstanceBinding {
  pid: number;
  origin: string;
}

const supported = new Set(['maya', 'houdini', '3dsmax', 'blender', 'unreal']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const expected = ['dcc', 'dccPid', 'instanceId', 'surface', 'workbench'];

// A linked frame belongs to one editor for its lifetime. A history change
// cannot remove its constraints or move pending work to another editor.
const frames = new WeakMap<Window, LinkedDcc | null>();

function samePanel(expected: LinkedDcc, current?: LinkedDcc | null): boolean {
  return !!current && expected.origin === current.origin && expected.id === current.id &&
    expected.pid === current.pid && expected.app === current.app;
}

/** undefined means an ordinary desktop, mobile or unpinned web entry. null is invalid. */
export function linkedDcc(location?: Pick<Location, 'search' | 'origin'>): LinkedDcc | null | undefined {
  if (location) return parsePanel(location);
  if (typeof window === 'undefined') return;
  const current = window.location && parsePanel(window.location);
  const initial = frames.get(window);
  if (initial === undefined) {
    if (current !== undefined) frames.set(window, current && Object.freeze(current));
    return current;
  }
  return initial && samePanel(initial, current) ? initial : null;
}

function parsePanel(current: Pick<Location, 'search' | 'origin'>): LinkedDcc | null | undefined {
  const query = new URLSearchParams(current.search);
  if (!query.has('dccPid') && !(query.has('instanceId') &&
      query.get('workbench') === 'personal' && query.get('surface') === 'auroraview')) return;
  if (Array.from(query.keys()).sort().join(',') !== expected.join(',') ||
      query.get('surface') !== 'auroraview' || query.get('workbench') !== 'personal') return null;
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(current.origin) ||
      Number(current.origin.split(':').at(-1)) > 65535) return null;
  const app = query.get('dcc') ?? '';
  const id = query.get('instanceId') ?? '';
  const rawPid = query.get('dccPid') ?? '';
  if (!supported.has(app) || !uuid.test(id) || id === '00000000-0000-0000-0000-000000000000' ||
      !/^[1-9][0-9]{0,9}$/.test(rawPid) || Number(rawPid) > 0xffffffff) return null;
  return {app, id, pid:Number(rawPid), origin:current.origin};
}

export function currentLinkedDcc(panel: LinkedDcc, base: string): boolean {
  return panel.origin === base && samePanel(panel, linkedDcc());
}

function parsePanelInstances(data: unknown, target: LinkedDcc): LiveDccEndpoint[] | null {
  if (!data || typeof data !== 'object' || !('instances' in data) || !Array.isArray(data.instances) ||
      data.instances.length > 4096) return null;
  let row: Record<string, unknown> | undefined;
  for (const item of data.instances as unknown[]) {
    if (!item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string' ||
        !('app' in item) || typeof item.app !== 'string') return null;
    if (item.id !== target.id) continue;
    if (row) return []; // A duplicate UUID cannot identify a unique registration.
    row = item;
  }
  if (!row || row.app !== target.app || row.host_pid !== target.pid || row.access_mode !== 'allow' ||
      row.stale === true || row.revoked === true || row.online === false || row.dispatch_ready === false ||
      row.instance_type !== 'gui') return [];
  return [{
    id:target.id, dcc_app:target.app, host_pid:target.pid,
    ...(typeof row.launch_id === 'string' && row.launch_id && { launch_id: row.launch_id }),
    name:typeof row.label === 'string' ? row.label : target.app,
    version:typeof row.version === 'string' ? row.version : '',
    scene:typeof row.scene === 'string' ? row.scene : '',
    // The workbench uses the authenticated CueMesh gateway, never an arbitrary URL from a row.
    protocol:'mcp', transport:'mcp', endpoint_url:'', port:0, online:true, instance_type:'gui',
    source:'linked-desktop',
  }];
}

export function panelInstances(data: unknown, target: LinkedDcc): LiveDccEndpoint[] {
  return parsePanelInstances(data, target) ?? [];
}

/** null means the query failed. A valid inventory without an eligible host returns []. */
export async function queryLinkedInstances(
  target: LinkedDcc, fetcher: typeof fetch = fetch,
): Promise<LiveDccEndpoint[] | null> {
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(), 4500);
  try {
    const url = target.origin + '/api/v1/dcc/instances';
    const response = await fetcher(url, {
      method:'GET', mode:'same-origin', credentials:'same-origin', cache:'no-store',
      redirect:'error', headers:{Accept:'application/json'}, signal:control.signal,
    });
    if (!response.ok || response.redirected || (response.url && response.url !== url) ||
        response.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return null;
    const data: unknown = await response.json();
    return control.signal.aborted ? null : parsePanelInstances(data, target);
  } catch { return null; }
  finally { clearTimeout(timer); }
}

/** Array-only discovery consumers must never receive an unverified instance. */
export async function readLinkedInstances(target: LinkedDcc, fetcher: typeof fetch = fetch) {
  return await queryLinkedInstances(target, fetcher) ?? [];
}
