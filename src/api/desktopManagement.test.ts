import { beforeEach, expect, it, vi } from 'vitest';
import { desktopLibrary, desktopManaged, desktopProjects } from './desktopManagement';

const bridge = vi.hoisted(() => ({
  invoke: vi.fn(), local: true, origin: 'http://127.0.0.1:19312', revision: 3,
  headers: {} as Record<string, string>,
  current: { getBaseUrl: () => bridge.origin, getConnectionRevision: () => bridge.revision,
    getAuthHeaders: () => bridge.headers },
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: bridge.invoke }));
vi.mock('./cuemeshClient', () => ({ cuemeshClient: bridge.current }));
vi.mock('../platform/platformAdapter', () => ({
  resolveCueMeshOrigin: () => bridge.origin, usesManagedCueMeshOrigin: () => bridge.local,
}));

const identity = { status: 200, body: { instanceId: 'one', leadAgentId: 'voxy-lead' } };
const ok = { status: 200, body: { count: 1 } };
const items = '/api/v1/library/items';
const project = new AbortController().signal;
beforeEach(() => {
  bridge.local = true;
  bridge.headers = {};
  bridge.revision++;
  bridge.invoke.mockReset().mockImplementation(async (_name, { request }) =>
    request.op === 'inspect' ? identity : ok);
});

it('inspects the bound instance and forwards exact scoped library filters without client credentials', async () => {
  expect(await desktopLibrary(items + '?q=chair&limit=50&offset=0&project=work%2Fshot&agent_id=lead')).toEqual(ok.body);
  expect(bridge.invoke).toHaveBeenCalledTimes(2);
  expect(bridge.invoke).toHaveBeenLastCalledWith('desktop_management', {
    instanceId: 'one', origin: bridge.origin,
    request: { op: 'listItems', q: 'chair', limit: 50, offset: 0, project: 'work/shot', agent_id: 'lead' },
  });
  await desktopLibrary(items + '/o_xyz?session_id=room&project_id=proj-a');
  expect(bridge.invoke.mock.calls.at(-1)?.[1].request).toEqual({
    op: 'getItem', itemId: 'o_xyz', session_id: 'room', project_id: 'proj-a',
  });
  await desktopLibrary('/api/v1/accounts/me');
  expect(bridge.invoke.mock.calls.at(-1)?.[1].request).toEqual({ op: 'accountMe' });
});

it('registers only structured metadata and preserves registration refusal status', async () => {
  const body = { session_id: 's', run_id: 'r', agent_id: 'a', outputs: [{ path: 'file.md', kind: 'document' }] };
  bridge.invoke.mockResolvedValueOnce(identity).mockResolvedValueOnce({ status: 409, body: { error: 'private' } });
  await expect(desktopLibrary(items, { method: 'POST', body: JSON.stringify(body) }))
    .rejects.toMatchObject({ status: 409, message: 'Management operation unavailable' });
  expect(bridge.invoke.mock.calls.at(-1)?.[1].request).toEqual({ op: 'registerItem', body });
  expect(bridge.invoke).toHaveBeenCalledTimes(2);
});

it.each(['?limit=101', '?offset=-1', '?offset=0&offset=2', '?q=one&q=two', '?token=private',
  '/a/../b', '//a', '/%2e%2e', '/a?limit=1', '/item#detail', '/../agent', '/item?scope=other'])(
  'never forwards an unscoped read %s', async suffix => {
    await expect(desktopLibrary(items + suffix)).rejects.toThrow();
    expect(bridge.invoke).not.toHaveBeenCalled();
  });

it.each(['http://example.invalid/', 'https://example.invalid/', '/api/v1/agents', '/api/v1/library/outputs'])(
  'never turns an unrelated route into native authority %s', async path => {
    await expect(desktopLibrary(path)).rejects.toThrow();
    expect(bridge.invoke).not.toHaveBeenCalled();
  });

it('does not retry an uncertain mutation, a changed instance or a stale endpoint', async () => {
  bridge.invoke.mockResolvedValueOnce(identity).mockRejectedValueOnce(new Error('ambiguous'));
  await expect(desktopProjects(bridge.current, 'voxy-lead', 0, 'Lighting', project)).rejects.toMatchObject({ status: 503 });
  expect(bridge.invoke).toHaveBeenCalledTimes(2);
  bridge.invoke.mockResolvedValueOnce({ status: 200, body: { ...identity.body, instanceId: 'two' } });
  await expect(desktopProjects(bridge.current, 'voxy-lead', 0, undefined, project)).rejects.toMatchObject({ status: 409 });
  expect(bridge.invoke).toHaveBeenCalledTimes(3);
  bridge.invoke.mockImplementationOnce(async () => { bridge.revision++; return identity; });
  await expect(desktopLibrary(items)).rejects.toThrow();
  expect(bridge.invoke).toHaveBeenCalledTimes(4);
});

it('uses only the verified primary and an active native owner', async () => {
  await desktopProjects(bridge.current, 'voxy-lead', 50, undefined, project);
  expect(bridge.invoke.mock.calls.at(-1)?.[1].request).toEqual({ op: 'listProjects', offset: 50, limit: 50 });
  await desktopProjects(bridge.current, 'voxy-lead', 0, 'Lighting', project);
  expect(bridge.invoke.mock.calls.at(-1)?.[1].request).toEqual({ op: 'addProject', body: { name: 'Lighting' } });
  await expect(desktopProjects(bridge.current, 'other', 0, 'Lighting', project)).rejects.toThrow();
  bridge.headers = { Authorization: 'fixture' };
  expect(desktopManaged()).toBe(false);
  await expect(desktopLibrary(items)).rejects.toThrow();
  bridge.headers = {};
  bridge.local = false;
  await expect(desktopLibrary(items)).rejects.toThrow();
  expect(bridge.invoke).toHaveBeenCalledTimes(4);
});

it('rejects an abort before invoking and during inspection', async () => {
  const control = new AbortController();
  bridge.invoke.mockImplementationOnce(async () => { control.abort(); return identity; });
  await expect(desktopProjects(bridge.current, 'voxy-lead', 0, 'Lighting', control.signal)).rejects.toThrow();
  await expect(desktopLibrary(items, { signal: control.signal })).rejects.toThrow();
  expect(bridge.invoke).toHaveBeenCalledOnce();
});
