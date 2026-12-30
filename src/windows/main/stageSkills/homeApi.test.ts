import { afterEach, expect, it, vi } from 'vitest';
import {
  agentGuidance, completeTarget, homeSkillApi, instanceSkills, supportsHomeConnection, type SkillTarget,
} from '../../../api/homeSkillPreferences.js';

const base = 'https://fixture.invalid';
const target: SkillTarget = { id: '05f43cbf-0b9f-48a9-b006-7f70eb5d5fde', app: 'maya', pid: 321 };
const live = { id: target.id, app: 'maya', host_pid: 321, access_mode: 'allow', instance_type: 'gui' };
const loaded = { name: 'turntable', loaded: true, available: true, status: 'loaded', tool_count: 1 };
const connection = {
  getConnectionRevision: () => 12,
  getBaseUrl: () => base,
  getAuthHeaders: () => ({ Authorization: 'Bearer fixture' }),
};
const me = () => Response.json({ account_id: 'art', subject_id: 'account:art' });
const path = '/api/v1/dcc/instances';
const catalog = () => Response.json({ instance_id: target.id, skills: [loaded] });

afterEach(() => vi.unstubAllGlobals());

it('only advertises unambiguous declared, enabled, drift-free guidance from the requested agent', () => {
  const row = { name: 'Mesh review', description: 'Review\n'.repeat(60), source: 'declared',
    drift: false, enabled: true, invocable: false, instructions: 'never project me' };
  const items = [
    { ...row, id: 'ok' }, { ...row, id: 'off', enabled: false }, { ...row, id: 'drift', drift: true },
    { ...row, id: 'unknown', drift: undefined }, { ...row, id: 'truthy', enabled: 'true' },
    { ...row, id: 'installed', source: 'installed' }, { ...row, id: 'other' },
    { ...row, id: 'ambiguous' }, { ...row, id: 'ambiguous', enabled: false },
  ];
  const placement = { skillId: 'ok', host: 'maya', phase: 'modeling', group: 'gallery' };
  const data = {
    agent_id: 'art', skills: { status: 'supported', items }, prompt_guidance: items.map(item => item.id).filter(id => id !== 'other'),
    home_shortcuts: [placement, { ...placement, script: 'run' }, { ...placement, draft: 'text' },
      { ...placement, skillId: 'off' }, { ...placement, skillId: 'other' }],
  };
  const result = agentGuidance(data, 'art');
  expect([...result.items.keys()]).toEqual(['ok']);
  expect(result.items.get('ok')?.description.length).toBeLessThanOrEqual(160);
  expect(Object.keys(result.items.get('ok'))).toEqual(['id', 'name', 'description']);
  expect(result.shortcuts).toEqual([placement]);
  expect(agentGuidance({ ...data, home_shortcuts: undefined }, 'art').shortcuts).toEqual([]);
  expect(() => agentGuidance(data, 'another')).toThrow();
  expect(() => agentGuidance({ ...data, skills: { status: 'unsupported', items } }, 'art')).toThrow();
  expect(() => agentGuidance({ ...data, prompt_guidance: null }, 'art')).toThrow();
});

it('rejects foreign origins and path-like agent IDs before issuing any discovery request', async () => {
  vi.stubGlobal('window', { location: { origin: 'https://different.invalid', search: '' } });
  const transport = vi.fn(async () => me());
  const api = homeSkillApi(connection, 12, new AbortController().signal, transport);
  await expect(api.guidance('owner', 'art')).rejects.toMatchObject({ code: 'invalid' });
  Object.assign(window.location, { origin: base });
  await expect(api.guidance('owner', '../unrelated')).rejects.toMatchObject({ code: 'invalid' });
  expect(transport).not.toHaveBeenCalled();
});

it('reads with legacy AbortController and no Object.hasOwn support, and cancels outstanding reads', async () => {
  const controller = new AbortController();
  // Node's Response.json factory itself calls Object.hasOwn. Model the older
  // browser's response directly while that static method is absent.
  const api = homeSkillApi(connection, 12, controller.signal, async url => ({
    ok: true, status: 200, url, headers: { get: (key: string) => key === 'content-type' ? 'application/json' : null },
    json: async () => url.endsWith('/me') ? { account_id: 'art' } : { theme: 'dark' },
  } as Response));
  vi.stubGlobal('AbortSignal', class {});
  const native = Object.hasOwn;
  let result: unknown;
  try {
    Object.hasOwn = undefined;
    result = await api.settings(await api.account());
  } finally { Object.hasOwn = native; }
  expect(result).toBeNull();
  let requestSignal: AbortSignal;
  const waiting = homeSkillApi(connection, 12, controller.signal, (_url, init) => new Promise(resolve => {
    requestSignal = init.signal;
    requestSignal.addEventListener('abort', () => resolve(me()));
  }));
  const pending = waiting.account();
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: 'stale' });
  expect(requestSignal.aborted).toBe(true);
});

it('requires an exact connection, full UUID, nonzero PID and consistent, unique catalog rows', () => {
  expect(supportsHomeConnection({ ...connection, getBaseUrl: () => base + '/other' })).toBe(false);
  expect(supportsHomeConnection({ ...connection, getBaseUrl: () => 'http://fixture.invalid' })).toBe(false);
  for (const patch of [{ id: '05f43cbf' }, { id: '00000000-0000-0000-0000-000000000000' },
    { pid: 0 }, { pid: -1 }, { pid: 0x100000000 }, { pid: 1.2 }]) {
    expect(completeTarget({ ...target, ...patch })).toBe(false);
  }
  expect(() => instanceSkills({ instance_id: 'other', skills: [loaded] }, target)).toThrow();
  for (const skills of [[loaded, loaded], new Array(1601), [null], [{ name: ' trailing' }]]) {
    expect(() => instanceSkills({ instance_id: target.id, skills }, target)).toThrow();
  }
  expect([...instanceSkills({ instance_id: target.id, skills: [
    loaded, { ...loaded, name: 'blocked', available: false },
    { ...loaded, name: 'pending', loaded: false, status: 'discovered' },
    { ...loaded, name: 'inconsistent', loaded: false }, { ...loaded, name: 'ambiguous', status: undefined },
  ] }, target)]).toEqual([
    ['turntable', 'available'], ['blocked', 'disabled'], ['pending', 'discovered'],
    ['inconsistent', 'disabled'], ['ambiguous', 'disabled'],
  ]);
});

it('checks the exact authenticated instance before and after the catalog without ever posting', async () => {
  const transport = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.headers).toMatchObject(connection.getAuthHeaders());
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', cache: 'no-store' });
    if (url === base + '/api/v1/accounts/me') return me();
    if (url === base + path) return Response.json({ instances: [live] });
    if (url === base + path + '/' + target.id + '/skills') return catalog();
    throw new Error('Unexpected route');
  });
  const api = homeSkillApi(connection, 12, new AbortController().signal, transport);
  const owner = await api.account();
  expect((await api.skills(owner, target)).get('turntable')).toBe('available');
  expect(transport.mock.calls.filter(([url]) => url === base + path)).toHaveLength(2);
});

it('rejects mismatched, stale, ambiguous or unpermitted inventory before querying skills', async () => {
  for (const instances of [[], [live, live], [{ ...live, app: 'blender' }], [{ ...live, host_pid: 222 }],
    [{ ...live, access_mode: 'read_only' }], [{ ...live, dispatch_ready: false }], [{ ...live, revoked: true }],
    [{ ...live, stale: true }]]) {
    const transport = vi.fn(async (url: string) => url.endsWith('/me') ? me() : Response.json({ instances }));
    const api = homeSkillApi(connection, 12, new AbortController().signal, transport);
    await expect(api.skills(await api.account(), target)).rejects.toMatchObject({ code: 'invalid' });
    expect(transport.mock.calls.some(([url]) => url.endsWith('/skills'))).toBe(false);
  }
});

it('discards a response if the selected process changes while its catalog is read', async () => {
  let pid = target.pid;
  const transport = async (url: string) => {
    if (url.endsWith('/me')) return me();
    if (url.endsWith('/skills')) { pid++; return catalog(); }
    return Response.json({ instances: [{ ...live, host_pid: pid }] });
  };
  const api = homeSkillApi(connection, 12, new AbortController().signal, transport);
  await expect(api.skills(await api.account(), target)).rejects.toMatchObject({ code: 'invalid' });
});

it('stops before requesting a catalog when the user changes the selection during inventory', async () => {
  let selected = true;
  const transport = vi.fn(async (url: string) => {
    if (url.endsWith('/me')) return me();
    selected = false;
    return Response.json({ instances: [live] });
  });
  const api = homeSkillApi(connection, 12, new AbortController().signal, transport);
  await expect(api.skills(await api.account(), target, () => selected)).rejects.toMatchObject({ code: 'stale' });
  expect(transport.mock.calls.some(([url]) => url.endsWith('/skills'))).toBe(false);
});

it('distinguishes an unsupported preference API from denial and never probes with a write', async () => {
  let status = 404;
  const transport = vi.fn(async (url: string, init: RequestInit) =>
    url.endsWith('/me') ? me() : new Response(null, { status }));
  const api = homeSkillApi(connection, 12, new AbortController().signal, transport);
  const owner = await api.account();
  expect(await api.settings(owner)).toBeNull();
  status = 403;
  await expect(api.settings(owner)).rejects.toMatchObject({ code: 'unavailable' });
  expect(transport.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
});

it('does not authorize writes with weak or missing revisions, changed accounts or stale connections', async () => {
  let revision = 12;
  let account = 'art';
  let tag = 'W/"2"';
  const transport = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/me')) return Response.json({ account_id: account });
    return Response.json({ assistant_home: null }, { headers: tag ? { ETag: tag } : {} });
  });
  const api = homeSkillApi({ ...connection, getConnectionRevision: () => revision }, 12, new AbortController().signal, transport);
  const owner = await api.account();
  for (const invalid of ['W/"2"', '"01"', '2', '']) {
    tag = invalid;
    await expect(api.settings(owner)).rejects.toMatchObject({ code: 'invalid' });
  }
  account = 'reviewer';
  await expect(api.settings(owner, { etag: '"0"', home: null })).rejects.toMatchObject({ code: 'stale' });
  revision++;
  await expect(api.settings(owner)).rejects.toMatchObject({ code: 'stale' });
  expect(transport.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
});
