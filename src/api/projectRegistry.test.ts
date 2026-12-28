import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createProjectRegistry, projectPathKey, type RegisteredProject } from './projectRegistry';

const local = vi.hoisted(() => ({
  origin: 'http://127.0.0.1:7142', managed: true, host: vi.fn(), transport: vi.fn(),
}));
vi.mock('./tauriLoopbackFetch', () => ({ loopbackAwareFetch: local.transport }));
vi.mock('./workbenchCommands', () => ({ getCueMeshHostStatus: local.host }));
vi.mock('../platform/platformAdapter', async importOriginal => ({
  ...await importOriginal<typeof import('../platform/platformAdapter')>(),
  resolveCueMeshOrigin: () => local.origin,
  usesManagedCueMeshOrigin: () => local.managed,
}));

const scope = { leadId: 'lead + one', connectionRevision: 0 };
const route = '/api/v1/personal/lead%20%2B%20one/projects';
const project: RegisteredProject = {
  id: 'proj-key', path: '\\\\?\\R:\\Book\\Key', title: 'Key', created_at: '2026-01-01T01:02:03.456Z',
};
const legacy = { ...project, id: 'proj-light', path: '/fixture/Light', title: 'Light', created_at: null };
const page = { projects: [project], next_offset: null, can_create: true };
const receipt = { project, created: true, reused: false };

function fixture() {
  const request = vi.fn().mockResolvedValue({ data: page });
  const connection = {
    getBaseUrl: vi.fn(() => local.origin),
    getConnectionRevision: vi.fn(() => 0),
    getAuthHeaders: vi.fn((): Record<string, string> => ({})),
  };
  const registry = createProjectRegistry(connection, request);
  return { request, registry, connection };
}

beforeEach(() => {
  local.origin = 'http://127.0.0.1:7142';
  local.managed = true;
  local.transport.mockReset();
  local.host.mockReset().mockResolvedValue({ online: true, loopback_url: local.origin, port: 7142 });
});

describe('scoped project registry', () => {
  it('uses the existing client credential and fixed project routes with synthetic transport only', async () => {
    const { CueMeshClient } = await import('./cuemeshClient');
    const client = new CueMeshClient(local.origin, 'http://127.0.0.1:7199', 'fixture');
    local.transport.mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(Response.json(receipt, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ error: 'private context' }, { status: 409 }));
    expect(await client.projectRegistry.list(scope)).toEqual({ projects: [project], canCreate: true });
    expect(await client.projectRegistry.create(scope, 'Key')).toEqual(receipt);
    await expect(client.projectRegistry.create(scope, 'Other')).rejects.toMatchObject({ code: 'conflict', message: 'conflict' });
    const base = local.origin + route;
    expect(local.transport.mock.calls.map(([url]) => url)).toEqual([base + '?limit=50&offset=0', base, base]);
    for (const [, init] of local.transport.mock.calls) {
      expect(init).toMatchObject({ headers: { Authorization: 'Bearer fixture' }, redirect: 'error' });
    }
    expect(JSON.parse(local.transport.mock.calls[1][1].body)).toEqual({ name: 'Key' });
    client.setEndpoint(local.origin, 'second');
    await expect(client.projectRegistry.create(scope, 'Other')).rejects.toMatchObject({ code: 'stale' });
    expect(local.transport).toHaveBeenCalledTimes(3);
  });

  it('reads every offset, deduplicates overlap and retains the exact server path', async () => {
    const { registry, request } = fixture();
    request.mockResolvedValueOnce({ data: { ...page, next_offset: 43 } })
      .mockResolvedValueOnce({ data: { ...page, projects: [project, legacy], can_create: false } });
    expect(await registry.list(scope)).toEqual({ projects: [project, legacy], canCreate: false });
    expect(request.mock.calls).toEqual([0, 43].map(offset => [
      route + '?limit=50&offset=' + offset,
      { method: 'GET', signal: expect.any(AbortSignal), redirect: 'error' },
    ]));
    expect(projectPathKey(project.path)).toBe(projectPathKey('r:/book/key/'));
    expect(projectPathKey('/fixture/Light')).not.toBe(projectPathKey('/fixture/light'));
  });

  it.each([true, false])('submits just the trimmed name and accepts explicit created=%s', async created => {
    const { registry, request, connection } = fixture();
    local.managed = false;
    connection.getAuthHeaders.mockReturnValue({ Authorization: 'Bearer fixture' });
    const data = { ...receipt, created, reused: !created };
    request.mockResolvedValueOnce({ data });
    expect(await registry.create(scope, '  Key  ')).toEqual(data);
    expect(request.mock.calls).toEqual([[route, {
      method: 'POST', signal: expect.any(AbortSignal), redirect: 'error', jsonBody: { name: 'Key' },
    }]]);
    expect(local.host).not.toHaveBeenCalled();
  });

  it.each(['', ' ', 'a\nb', 'one\u0000two', 'a'.repeat(129), 'x\ud800', 'a/b', 'a\\b'])('rejects invalid names before dispatch', async name => {
    const { registry, request } = fixture();
    await expect(registry.create(scope, name)).rejects.toMatchObject({ code: 'invalidName' });
    expect(request).not.toHaveBeenCalled();
  });

  it('counts Unicode code points and retains the registered name', async () => {
    const { registry, request } = fixture();
    const name = '🌙'.repeat(128);
    request.mockResolvedValueOnce({ data: { ...receipt, project: { ...project, title: name } } });
    expect((await registry.create(scope, name)).project.title).toBe(name);
  });

  it.each(['', '..', '%2F', 'a/b', 'a\\b', 'agent?', 'lead#'])('refuses unsafe lead identifiers', async leadId => {
    const { registry, request } = fixture();
    await expect(registry.list({ ...scope, leadId })).rejects.toMatchObject({ code: 'denied' });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    'https://fixture.invalid', 'http://127.0.0.1:7142/path', 'http://other@127.0.0.1:7142',
    'http://127.0.0.1:7142?node', 'http://127.0.0.1:7142#secret', 'http://127.0.0.1:77777',
  ])('never sends project data to an untrusted origin', async origin => {
    const { registry, request } = fixture();
    local.origin = origin;
    await expect(registry.create(scope, 'Key')).rejects.toMatchObject({ code: 'denied' });
    expect(request).not.toHaveBeenCalled();
  });

  it('requires the selected listener and either its verified host or its explicit credential', async () => {
    const { registry, request, connection } = fixture();
    connection.getBaseUrl.mockReturnValueOnce('http://127.0.0.1:8000');
    await expect(registry.list(scope)).rejects.toMatchObject({ code: 'denied' });
    connection.getAuthHeaders.mockReturnValueOnce({ Authorization: 'Bearer   ' });
    await expect(registry.create(scope, 'Key')).rejects.toMatchObject({ code: 'denied' });
    local.host.mockResolvedValueOnce({ online: true, port: 7143, loopback_url: local.origin });
    await expect(registry.create(scope, 'Key')).rejects.toMatchObject({ code: 'denied' });
    local.managed = false;
    await expect(registry.list(scope)).rejects.toMatchObject({ code: 'denied' });
    expect(request).not.toHaveBeenCalled();
  });

  it('rechecks the revision around ownership proof, pagination and writes', async () => {
    const { registry, request, connection } = fixture();
    local.host.mockImplementationOnce(async () => {
      connection.getConnectionRevision.mockReturnValue(1);
      return { online: true, loopback_url: local.origin, port: 7142 };
    });
    await expect(registry.create(scope, 'Key')).rejects.toMatchObject({ code: 'stale' });
    expect(request).not.toHaveBeenCalled();
    request.mockImplementationOnce(async () => {
      connection.getConnectionRevision.mockReturnValue(2);
      return { data: { ...page, next_offset: 1 } };
    });
    await expect(registry.list({ ...scope, connectionRevision: 1 })).rejects.toMatchObject({ code: 'stale' });
    expect(request).toHaveBeenCalledOnce();
    request.mockImplementationOnce(async () => {
      connection.getConnectionRevision.mockReturnValue(3);
      return { data: receipt };
    });
    await expect(registry.create({ ...scope, connectionRevision: 2 }, 'Key')).rejects.toMatchObject({ code: 'stale' });
  });

  it('discards a native response arriving after cancellation', async () => {
    const { registry, request } = fixture();
    const controller = new AbortController();
    request.mockImplementationOnce(async () => { controller.abort(); return { data: receipt }; });
    await expect(registry.create(scope, 'Key', controller.signal)).rejects.toMatchObject({ code: 'stale' });
  });

  it.each([
    { next_offset: 0 }, { next_offset: 0.5 }, { next_offset: '2' }, { can_create: 1 },
    { projects: null }, { projects: [null] }, { projects: [project, { ...project, id: 'second' }] },
    { projects: [project, { ...project, path: '/fixture/Other' }] },
    { projects: [{ ...legacy, created_at: 'yesterday' }] },
  ])('rejects ambiguous or partial listings', async patch => {
    const { registry, request } = fixture();
    request.mockResolvedValueOnce({ data: { ...page, ...patch } });
    await expect(registry.list(scope)).rejects.toMatchObject({ code: 'invalidResponse' });
  });

  it.each([
    'relative', 'file:///fixture', 'R:relative', '/fixture/../other', 'R:\\one\\..\\two', ' ', '/bad\nname',
    '/', 'R:/', 'R:/stream:other', 'R:/a//b', 'R:/AUX.txt/other', 'R:/fixture./other', 'R:/fixture /other',
    '\\\\host\\share\\folder', '\\\\?\\UNC\\host\\share', '//host/share', '/a\\b', '/a//b',
  ])(
    'refuses a malformed returned path', async path => {
      const { registry, request } = fixture();
      request.mockResolvedValueOnce({ data: { ...receipt, project: { ...project, path } } });
      await expect(registry.create(scope, 'Key')).rejects.toMatchObject({ code: 'invalidResponse' });
    },
  );

  it.each([{ created: false }, { reused: true }, { project: null }])('requires an unambiguous receipt', async patch => {
    const { registry, request } = fixture();
    request.mockResolvedValueOnce({ data: { ...receipt, ...patch } });
    await expect(registry.create(scope, 'Key')).rejects.toMatchObject({ code: 'invalidResponse' });
  });

  it.each([
    [409, 'conflict'], [400, 'invalidName'], [422, 'invalidName'], [401, 'denied'], [403, 'denied'], [503, 'unavailable'],
  ])('redacts failure %i and never retries a write', async (status, code) => {
    const { registry, request } = fixture();
    request.mockRejectedValueOnce(new Error('CueMesh HTTP ' + status + ' (private path): private details'));
    await expect(registry.create(scope, 'Key')).rejects.toMatchObject({ code, message: code });
    expect(request).toHaveBeenCalledOnce();
  });
});
