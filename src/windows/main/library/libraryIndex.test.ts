import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../../api/cuemeshClient';
import {
  libraryAccount, listLibraryItems, readLibraryItem, subscribeLibraryChanges, type LibraryItem, type LibraryItemPage,
} from '../../../api/libraryIndex';
import { registerOutputs } from '../../../api/registerOutputs';
import { loopbackAwareFetch } from '../../../api/tauriLoopbackFetch';
import * as platform from '../../../platform/platformAdapter';
import { captureRegistration, registrationScope, useLibraryRegistration } from '../../../stores/libraryRegistration';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type { WorkbenchThread } from '../../../types/workbench';
import type { DesktopReadScope } from '../assistant/scope';
import { runLibraryAction } from './actions';
import { loadLibraryData } from './data';
import { filterLibrary, libraryEntries } from './projection';

vi.mock('../../../api/tauriLoopbackFetch', () => ({ loopbackAwareFetch: vi.fn() }));
const inspect = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', async original => ({
  ...await original<typeof import('@tauri-apps/api/core')>(), invoke: inspect,
}));

const base = 'http://127.0.0.1:17450';
const studio = 'http://127.0.0.1:17451';
const project = 'C:/Work/My Film';
const route = '/api/v1/library/items';
const original = useWorkbenchStore.getState();
const previousEndpoint = cuemeshClient.getBaseUrl();
const previousStudio = cuemeshClient.getStudioBridgeUrl();
const at = '2026-01-06T08:00:00Z';
const thread: WorkbenchThread = {
  id: 'desk', cuemeshSessionId: 's1', agentId: 'lead', title: 'Private',
  worktreePath: project, projectDir: 'C:/Work', eventCursor: 0, running: false, turns: [], updatedAt: at,
};
const item: LibraryItem = {
  id: 'id/one?#two', account_id: 'owner', session_id: 's1', agent_id: 'lead', project,
  kind: 'document', title: 'Report', path: 'public/report.md', created_at: at, updated_at: at, source: 'output',
};
const space: LibraryItem = {
  id: 'space-id', account_id: 'owner', kind: 'space', title: 'Studio', artifact_id: 'studio',
  project_id: 'project-id', agent_id: 'lead', source: 'artifact', created_at: at, updated_at: at,
};
const transport = vi.mocked(loopbackAwareFetch);
let current: boolean;
let scope: DesktopReadScope;
let respond: (url: URL) => Response | Promise<Response>;

function page(items: LibraryItem[], patch: Partial<LibraryItemPage> = {}) {
  return Response.json({ items, count: items.length, has_more: false, next_offset: null,
    partial: false, truncated: false, ...patch });
}
function paths() {
  return transport.mock.calls.map(([url]) => new URL(url).pathname);
}
function open(id: string, target: 'origin' | 'preview' = 'preview') {
  return runLibraryAction({ action: 'open_library_item', params: { id, target } }, scope);
}
async function query(params = {}) {
  const result = await runLibraryAction({ action: 'query_library', params }, scope);
  if (!('items' in result)) throw new Error('Unexpected status ' + result.status);
  return result;
}
beforeEach(() => {
  current = true;
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: new URL(base), localStorage: { getItem: () => null },
    requestAnimationFrame: (fn: () => void) => fn(),
  }));
  vi.spyOn(platform, 'resolveCueMeshOrigin').mockReturnValue(base);
  cuemeshClient.setEndpoint(base, 'fixture', studio);
  vi.spyOn(cuemeshClient, 'postTraceLog').mockResolvedValue(undefined);
  scope = {
    key: 'owner-scope', agentId: 'lead', revision: cuemeshClient.getConnectionRevision(),
    current: () => current, roster: () => [thread],
  };
  useWorkbenchStore.setState({
    activeThreadId: thread.id, threads: [thread], leadAgentId: 'lead', activeAgentId: 'lead',
    liveRosterRevision: scope.revision, rightTabs: [], rightPaneCollapsed: true, railView: 'files',
    cuemeshOnline: true, bootstrapPhase: 'ready', showToast: vi.fn(),
  });
  respond = () => page([]);
  transport.mockImplementation(async input => {
    const url = new URL(input);
    if (url.origin === base && url.pathname === '/api/v1/accounts/me') return Response.json({ account_id: 'owner' });
    return respond(url);
  });
});
afterEach(() => {
  inspect.mockReset();
  useWorkbenchStore.setState(original, true);
  cuemeshClient.setEndpoint(previousEndpoint, '', previousStudio);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('authenticated Library index', () => {
  it('keeps valid siblings, drops malformed rows, and strips unrecognized server fields and diagnostics', async () => {
    const extra = { ...item, html: '<b>private</b>', snippet: 'private', preview_url: 'private', token: 'private' };
    respond = () => page([extra, null, { ...item, id: '..' }, { ...item, session_id: '' }]);
    const result = await listLibraryItems();
    expect(result).toMatchObject({ count: 1, partial: true });
    expect(result.items).toEqual([item]);
    respond = () => Response.json({ error: 'private failure' }, { status: 403 });
    await expect(readLibraryItem(item.id)).rejects.toMatchObject({ status: 403, message: 'Library read failed' });
    respond = () => page([], { next_offset: 7, has_more: false });
    await expect(listLibraryItems()).rejects.toThrow('Invalid library page');
  });

  it('encodes public filters and opaque IDs using the current API credential only', async () => {
    const filters = { agent_id: 'lead', session_id: 's1', project, project_id: 'one & two' };
    await listLibraryItems({ ...filters, q: 'A + B', kind: 'document', limit: 100, offset: 20 });
    const [input, init] = transport.mock.calls[0];
    expect(Object.fromEntries(new URL(input).searchParams)).toEqual({
      ...filters, q: 'A + B', kind: 'document', limit: '100', offset: '20',
    });
    expect(init).toMatchObject({ headers: { Authorization: 'Bearer fixture' }, redirect: 'error', credentials: 'omit' });
    expect(input).not.toContain('fixture');
    respond = () => Response.json({ item });
    expect(await readLibraryItem(item.id, filters)).toEqual(item);
    expect(paths().at(-1)).toBe(route + '/id%2Fone%3F%23two');
    for (const id of ['', '.', '..', 'bad\nid']) await expect(readLibraryItem(id)).rejects.toBe('denied');
    for (const options of [{ limit: 101 }, { limit: 0 }, { offset: -1 }, { offset: 1.5 }]) {
      await expect(listLibraryItems(options)).rejects.toThrow('Invalid library page');
    }
    cuemeshClient.setEndpoint(base, '', studio);
    await expect(listLibraryItems()).rejects.toBe('denied');
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('continues through empty and overlapping pages, then deduplicates before desktop offsets', async () => {
    const later = { ...item, id: 'second', path: 'public/report2.md', title: 'Report 2' };
    const observed: Record<string, string>[] = [];
    respond = url => {
      observed.push(Object.fromEntries(url.searchParams));
      switch (url.searchParams.get('offset')) {
        case '0': return page([item], { has_more: true, next_offset: 17 });
        case '17': return page([], { has_more: true, next_offset: 30, partial: true });
        default: return page([item, later], { truncated: true });
      }
    };
    const params = { threadId: thread.id, project, query: 'Report', kind: 'document', limit: 1 };
    const first = await query(params);
    expect(first).toMatchObject({ status: 'ok', total: 2, offset: 0, nextOffset: 1, partial: true, truncated: true });
    const expected = { q: 'Report', kind: 'document', session_id: 's1', project, agent_id: 'lead', limit: '100' };
    expect(observed).toEqual(['0', '17', '30'].map(offset => ({ ...expected, offset })));
    const second = await query({ ...params, offset: 1 });
    expect(second).toMatchObject({ total: 2, nextOffset: null, offset: 1 });
    expect(second.items[0].id).not.toBe(first.items[0].id);
    expect((await query({ ...params, offset: 2 })).status).toBe('empty');
    expect(JSON.stringify(first)).not.toMatch(/owner-scope|account_id|id\/one|report\.md|private|fixture/i);
  });

  it('drops foreign sessions, projects and accounts and validates actual subagent membership', async () => {
    const child = { ...item, id: 'child', title: 'Child', session_id: 'child', agent_id: 'worker',
      parent_session_id: 's1', path: 'output/child.pdf' };
    respond = url => url.pathname === route ? page([
      item, space, child, { ...child, agent_id: 'other', id: 'bad', path: 'bad.pdf' },
      { ...space, id: 'foreign-space', agent_id: 'other', artifact_id: 'other' },
      { ...item, id: 'forged', account_id: 'other', path: 'forged.pdf' },
      { ...item, id: 'also', session_id: 'other', path: 'other.pdf' },
      { ...item, id: 'wrong', project: thread.projectDir, path: 'elsewhere.pdf' },
      { ...item, id: 'loose', session_id: undefined, path: 'loose.pdf' },
      { ...item, id: 'cross', agent_id: 'other', path: 'other-agent.pdf' },
    ]) : Response.json({ children: [{ session_id: 'child', agent_id: 'worker' }] });
    const result = await query();
    expect(result.items.map(row => row.title).sort()).toEqual(['Child', 'Report', 'Studio']);
    expect(result.items.find(row => row.title === 'Studio')).toMatchObject({ originAvailable: false, threadId: null });
    expect(result.items.find(row => row.title === 'Child')).toMatchObject({ threadId: 'desk' });
    expect(paths()).toContain('/api/v1/sessions/s1/subagents');
    expect((await query({ threadId: thread.id })).items).toHaveLength(2);
    expect((await query({ project: space.project_id })).items).toHaveLength(1);
  });

  it('revalidates the exact issued path and owner before preview or origin without downgrade', async () => {
    const document = { ...item, path: 'exports/report.md' };
    respond = () => page([document]);
    const first = (await query()).items[0];
    expect(first.id).toMatch(/^library_index_[a-f0-9]{64}$/);
    expect((await query({ query: 'report', project })).items[0].id).toBe(first.id);
    transport.mockClear();
    for (const patch of [
      { account_id: 'foreign' }, { project: 'elsewhere' }, { path: 'exports/replacement.md' },
      { session_id: 'foreign' }, { agent_id: 'foreign' }, { id: 'different' },
    ]) {
      respond = () => Response.json({ item: { ...document, ...patch } });
      expect(await open(first.id, 'origin')).toEqual({ status: 'denied' });
    }
    for (const [status, expected] of [[404, 'missing_file'], [403, 'denied'], [503, 'disconnected']] as const) {
      respond = () => new Response('private diagnostic', { status });
      expect(await open(first.id)).toEqual({ status: expected });
    }
    expect(inspect).not.toHaveBeenCalled();
    expect(paths().every(path => path === route + '/' + encodeURIComponent(item.id))).toBe(true);
    expect(useWorkbenchStore.getState().rightTabs).toEqual([]);
    vi.spyOn(platform, 'isTauriShell').mockReturnValue(true);
    const path = project + '/exports/report.md';
    respond = url => url.pathname === '/api/workspace/file'
      ? Response.json({ path, name: 'report.md', ext: '.md', content: 'private document' }) : Response.json({ item: document });
    inspect.mockResolvedValueOnce(project + '/exports/another.md');
    expect(await open(first.id)).toEqual({ status: 'denied' });
    expect(paths()).not.toContain('/api/workspace/file');
    inspect.mockResolvedValueOnce(path);
    expect(await open(first.id)).toEqual({ status: 'ok', id: first.id, target: 'preview' });
    expect(inspect).toHaveBeenCalledWith('inspect_library_file', { projectRoot: project, path });
    expect(useWorkbenchStore.getState().rightTabs[0]).toMatchObject({ kind: 'editor', filePath: path });
  });

  it('prefers the linked Space origin and checks its exact registry and manifest again at open', async () => {
    const linked = { ...item, kind: 'space' as const, path: '/a/studio/', project_id: space.project_id };
    const manifest = { id: 'studio', author_agent: 'lead', project_id: 'project-id' };
    respond = url => {
      if (url.pathname === route) return page([space, linked]);
      if (url.pathname === route + '/' + encodeURIComponent(linked.id)) return Response.json({ item: linked });
      return Response.json(manifest);
    };
    const result = await query();
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ source: 'indexed', threadId: thread.id, originAvailable: true });
    const id = result.items[0].id;
    expect(await open(id)).toMatchObject({ status: 'ok' });
    expect(useWorkbenchStore.getState().rightTabs[0]).toMatchObject({ kind: 'artifact', artifactId: 'studio' });
    expect(paths().at(-1)).toBe('/api/v1/artifacts/studio');
    manifest.project_id = 'another-project';
    expect(await open(id)).toEqual({ status: 'denied' });
  });

  it.each([
    ['image', 'frame.png', 'image/png', 'media', 'image'],
    ['video', 'demo.mp4', 'video/mp4', 'media', 'video'],
    ['audio', 'voice.ogg', 'audio/ogg', 'asset', 'audio'],
    ['document', 'print.pdf', 'application/pdf', 'asset', 'pdf'],
    ['document', 'slides.pptx', 'application/octet-stream', 'presentation', 'presentation'],
    ['space', 'review.html', 'text/html', 'asset', 'html'],
    ['model3d', 'mesh.glb', 'model/gltf-binary', 'asset', 'model3d'],
    ['image', 'sky.exr', 'application/octet-stream', 'asset', 'hdr_image'],
    ['code', 'run.py', 'text/plain', 'code', undefined],
    ['document', 'data.csv', 'text/csv', 'code', undefined],
  ] as const)('routes a scoped %s publication (%s) into the existing right pane', async (kind, name, mime, tab, mediaKind) => {
    const asset = { ...item, kind, path: '/artifacts/' + name, title: name };
    respond = url => {
      if (url.pathname === route) return page([asset]);
      if (url.pathname === asset.path) return new Response('Private bytes', { headers: { 'content-type': mime } });
      return Response.json({ item: asset });
    };
    const { items: [row] } = await query();
    const opened = await open(row.id);
    expect(opened).toEqual({ status: 'ok', id: row.id, target: 'preview' });
    expect(transport.mock.lastCall![0]).toBe(studio + asset.path);
    expect(transport.mock.lastCall![1]?.headers).not.toHaveProperty('Authorization');
    const active = useWorkbenchStore.getState().rightTabs[0];
    expect(active).toMatchObject({ kind: tab, url: studio + asset.path });
    expect(active.mediaKind).toBe(mediaKind);
    if (tab === 'code') expect(useWorkbenchStore.getState().loadedFiles[active.filePath!]).toMatchObject({
      content: 'Private bytes', readOnly: true,
    });
  });

  it('refuses partial text and HTML error pages before changing panes', async () => {
    const asset = { ...item, path: '/artifacts/report.md' };
    let reply = new Response('half', { status: 206, headers: { 'content-range': 'bytes 0-3/10' } });
    respond = url => {
      if (url.pathname === route) return page([asset]);
      if (url.pathname === asset.path) return reply;
      return Response.json({ item: asset });
    };
    const { items: [row] } = await query();
    expect(await open(row.id)).toEqual({ status: 'unavailable' });
    reply = new Response('<html>denied</html>', { headers: { 'content-type': 'text/html' } });
    expect(await open(row.id)).toEqual({ status: 'unavailable' });
    expect(useWorkbenchStore.getState().rightTabs).toEqual([]);
    expect(useWorkbenchStore.getState().railView).toBe('files');
  });

  it('never treats a failure, a repeated cursor or a new account as a complete empty page', async () => {
    for (const [status, expected] of [[401, 'denied'], [403, 'denied'], [503, 'disconnected']] as const) {
      respond = () => new Response('Private', { status });
      expect(await runLibraryAction({ action: 'query_library', params: {} }, scope)).toEqual({ status: expected });
    }
    respond = url => url.searchParams.get('offset') === '0' ? page([item], { next_offset: 2, has_more: true })
      : page([], { next_offset: 2, has_more: true });
    expect(await query()).toMatchObject({ total: 1, partial: true });
    respond = url => url.searchParams.get('offset') === '0' ? page([item], { next_offset: 2, has_more: true })
      : new Response(null, { status: 403 });
    expect(await runLibraryAction({ action: 'query_library', params: {} }, scope)).toEqual({ status: 'denied' });
    respond = () => { current = false; return page([item], { next_offset: 3, has_more: true }); };
    expect(await runLibraryAction({ action: 'query_library', params: {} }, scope)).toEqual({ status: 'stale' });
    expect(paths().every(path => path === route || path === '/api/v1/accounts/me')).toBe(true);
  });

  it('falls back only on a missing list route and keeps independent legacy sources on transient failure', async () => {
    respond = url => {
      if (url.pathname === route) return new Response(null, { status: 404 });
      if (url.pathname === '/api/v1/artifacts') return new Response(null, { status: 503 });
      return Response.json({ items: [{ ...item, path: project + '/report.md', snippet: 'private', preview_url: 'private' }] });
    };
    expect(await query()).toMatchObject({ status: 'ok', total: 1, partial: true, truncated: false });
    expect(paths()).toContain('/api/v1/library/outputs');
    expect((await query({ query: 'private' })).total).toBe(0);
    respond = url => url.pathname === route ? new Response(null, { status: 404 })
      : url.pathname === '/api/v1/artifacts' ? Response.json({ artifacts: [{ id: 'book', title: 'Book', author_agent: 'lead' }] })
      : new Response(null, { status: 503 });
    expect(await query()).toMatchObject({ status: 'ok', total: 1, partial: true });
  });

  it('reopens a legacy thread hit outside the global page without retaining the search string', async () => {
    const output = { ...item, kind: 'video', path: '/artifacts/report.mp4' };
    respond = url => {
      if (url.pathname === route) return new Response(null, { status: 404 });
      if (url.pathname === '/api/v1/artifacts') return Response.json({ artifacts: [] });
      if (url.pathname === '/api/v1/sessions/s1/outputs') return Response.json({ session_id: 's1', items: [output] });
      if (url.pathname === output.path) return new Response(null, { status: 206 });
      return Response.json({ items: [] });
    };
    const { items: [hit] } = await query({ threadId: 'desk', query: 'Report' });
    transport.mockClear();
    expect(await open(hit.id)).toMatchObject({ status: 'ok' });
    expect(paths()).toContain('/api/v1/sessions/s1/outputs');
    expect(paths()).not.toContain('/api/v1/library/outputs');
    expect(transport.mock.calls.every(([input]) => !new URL(input).searchParams.has('q'))).toBe(true);
  });

  it('drops unsafe source labels and keeps sensitive text out of service search parameters', async () => {
    const paths = ['../report.md', 'C:/Work/My Film/public/report.md', '/tmp/report.md', 'file:///C:/secret.md',
      'https://example.invalid/report.md', '//remote/report.md', '/artifacts/%2e%2e/report.md', 'public/token=secret.md'];
    respond = () => page(paths.map((path, index) => ({ ...item, id: 'id-' + index, path })));
    const data = await loadLibraryData([thread], scope.current, 'lead', { query: 'Bearer secret' });
    expect(filterLibrary(libraryEntries(data, [thread], 'lead', studio, base), {})).toEqual([]);
    expect(new URL(transport.mock.lastCall![0]).searchParams.has('q')).toBe(false);
  });

  it('reopens verified local publications without exposing filenames outside the current project or data bytes', async () => {
    const picture = 'data:image/png;base64,iVBORw0KGgo=';
    const local = { ...thread, turns: [{
      id: 'turn', agentId: 'lead', timestamp: at, streaming: false, fileRefs: [], imageRefs: [],
      userText: 'private prompt', thoughtText: 'private reasoning', thoughtDurationSec: '',
      dccRefs: [], skillChips: [], steeredNotes: [], steps: [],
      replyMarkdown: '[Report](exports/final.pdf)', replyPictures: [{ id: 'pic', alt: 'image.png', src: picture }],
    }] };
    scope.roster = () => [local];
    useWorkbenchStore.setState({ threads: [local] });
    const { items: [photo] } = await query({ kind: 'image' });
    const { items: [file] } = await query({ kind: 'document' });
    expect(JSON.stringify([photo, file])).not.toMatch(/base64|iVBOR|private|exports|session_id/);
    expect(await open(photo.id)).toMatchObject({ status: 'ok', target: 'preview' });
    expect(useWorkbenchStore.getState().rightTabs[0].url).toBe(picture);
    expect(inspect).not.toHaveBeenCalled();
    vi.spyOn(platform, 'isTauriShell').mockReturnValue(true);
    const path = project + '/exports/final.pdf';
    inspect.mockResolvedValueOnce(path);
    respond = url => url.pathname === route ? page([]) :
      Response.json({ path, name: 'final.pdf', mediaKind: 'pdf', ext: '.pdf', content: '', exists: true });
    expect(await open(file.id)).toMatchObject({ status: 'ok', target: 'preview' });
    expect(inspect).toHaveBeenCalledWith('inspect_library_file', { projectRoot: project, path });
    expect(useWorkbenchStore.getState().rightTabs.at(-1)).toMatchObject({ kind: 'asset', mediaKind: 'pdf' });
    scope.roster = () => [thread];
    expect(await open(file.id)).toEqual({ status: 'denied' });
    expect(await open(photo.id)).toEqual({ status: 'denied' });
    expect(inspect).toHaveBeenCalledTimes(1);
  });
});

describe('private desktop Library transport', () => {
  const host = { instanceId: 'bound-instance', leadAgentId: null };
  const owned = { ...item, id: 'registered_output-1', account_id: 'default' };
  const filters = { project, project_id: 'studio-project', session_id: 's1', agent_id: 'lead' };
  const requests = () => inspect.mock.calls.map(([, args]) => args.request).filter(request => request.op !== 'inspect');
  const ok = (body: object) => ({ status: 200, body });
  const account = ok({ account_id: 'default', auth_method: 'static_token' });

  beforeEach(() => {
    cuemeshClient.setEndpoint(base, '', studio);
    vi.spyOn(platform, 'usesManagedCueMeshOrigin').mockReturnValue(true);
    scope.revision = cuemeshClient.getConnectionRevision();
    useWorkbenchStore.setState({ liveRosterRevision: scope.revision });
  });

  afterEach(() => {
    expect(transport).not.toHaveBeenCalled();
    for (const [command, args] of inspect.mock.calls) {
      expect(command).toBe('desktop_management');
      expect(args).toEqual({
        origin: base, instanceId: args.request.op === 'inspect' ? null : host.instanceId, request: args.request,
      });
      expect(JSON.stringify(args)).not.toMatch(/authorization|bearer|cookie|headers|cuemesh_token|https?:\/\/[^"]+\/api/i);
    }
  });

  it('uses the private account and bound list through empty pages, excluding other accounts', async () => {
    inspect.mockImplementation(async (_, { request }) => {
      if (request.op === 'inspect') return ok(host);
      if (request.op === 'accountMe') return account;
      const next = request.offset === 0;
      return ok(await page(next ? [] : [owned, { ...owned, account_id: 'other', id: 'foreign' }],
        { next_offset: next ? 24 : null, has_more: next }).json());
    });
    const data = await loadLibraryData([thread], scope.current, thread.agentId, {
      threadId: thread.id, project, query: 'Report', kind: 'document',
    });
    expect(data.items).toEqual([owned]);
    const listing = { op: 'listItems', project, agent_id: 'lead', session_id: 's1', q: 'Report', kind: 'document', limit: 100 };
    expect(requests()).toEqual([{ op: 'accountMe' }, { ...listing, offset: 0 }, { ...listing, offset: 24 }]);
  });

  it('preserves all scope fields on item readback and never retries a scoped miss', async () => {
    inspect.mockResolvedValueOnce(ok(host)).mockResolvedValueOnce(ok({ item: owned }))
      .mockResolvedValueOnce(ok(host)).mockResolvedValueOnce({ status: 404, body: { error: 'private details' } });
    await expect(readLibraryItem(owned.id, filters)).resolves.toEqual(owned);
    await expect(readLibraryItem(owned.id, filters)).rejects.toMatchObject({ status: 404, message: 'Library read failed' });
    const detail = { op: 'getItem', itemId: owned.id, ...filters };
    expect(requests()).toEqual([detail, detail]);
    await expect(readLibraryItem('../projects')).rejects.toMatchObject({ status: 403 });
    expect(requests()).toHaveLength(2);
  });

  it.each([401, 403, 404, 405, 501, 503])('keeps private list HTTP %i off the legacy public routes', async status => {
    inspect.mockResolvedValueOnce(ok(host)).mockResolvedValueOnce(account)
      .mockResolvedValueOnce(ok(host)).mockResolvedValueOnce({ status, body: { error: 'private details' } });
    const result = await loadLibraryData([thread], scope.current);
    expect(result.failure).toBe(status === 401 || status === 403 ? 'denied' : status === 503 ? 'disconnected' : 'unavailable');
    expect(result.items).toEqual([]);
    expect(requests().map(request => request.op)).toEqual(['accountMe', 'listItems']);
  });

  it('stops at a denied inspection or an instance change even with an unchanged endpoint', async () => {
    inspect.mockRejectedValueOnce(new Error('Unavailable'));
    await expect(libraryAccount(scope.current)).rejects.toMatchObject({ status: 503 });
    inspect.mockResolvedValueOnce(ok(host)).mockResolvedValueOnce(account)
      .mockResolvedValueOnce(ok({ ...host, instanceId: 'new-instance' }));
    await expect(libraryAccount(scope.current)).resolves.toBe('default');
    await expect(listLibraryItems()).rejects.toMatchObject({ status: 409 });
    expect(requests()).toEqual([{ op: 'accountMe' }]);
  });

  it('rejects anonymous account proofs and cancels a read before any native inspection', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(listLibraryItems({}, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(inspect).not.toHaveBeenCalled();
    for (const auth_method of ['loopback', 'cookie']) {
      inspect.mockResolvedValueOnce(ok(host)).mockResolvedValueOnce(ok({ account_id: 'default', auth_method }));
      await expect(libraryAccount(scope.current)).rejects.toBe('denied');
    }
    expect(requests()).toEqual([{ op: 'accountMe' }, { op: 'accountMe' }]);
  });

  it.each([200, 403, 503])('routes opt-in registration privately and only acknowledges success (HTTP %i)', async status => {
    const completed: WorkbenchThread = { ...thread, turns: [{
      id: 'turn', agentId: 'lead', runId: 'run', timestamp: at, streaming: false,
      userText: 'private prompt', thoughtText: 'private thoughts', thoughtDurationSec: '',
      fileRefs: [], imageRefs: [], dccRefs: [], skillChips: [], steeredNotes: [], replyMarkdown: '',
      steps: [{ id: 'write', status: 'done', text: 'private trace', toolName: 'write_file',
        file: { id: 'file', name: 'private name', path: project + '/published/shot.png', tag: 'M+' } }],
    }] };
    const selected = registrationScope(completed, scope.revision, thread.agentId);
    const registration = useLibraryRegistration.getState();
    registration.enable(selected, 'default');
    const changed = vi.fn();
    const unsubscribe = subscribeLibraryChanges(changed);
    try {
      inspect.mockResolvedValueOnce(ok(host)).mockResolvedValueOnce(account).mockResolvedValueOnce(ok(host))
        .mockResolvedValueOnce({ status, body: { session_id: 's1', run_id: 'run', registered: 1, skipped: 0 } });
      const write = registerOutputs(completed, 'run', captureRegistration(selected)!, scope.current);
      if (status === 200) {
        await expect(write).resolves.toBeUndefined();
        expect(changed).toHaveBeenCalledExactlyOnceWith(scope.revision, 's1');
      } else {
        await expect(write).rejects.toMatchObject({ status });
        expect(changed).not.toHaveBeenCalled();
      }
      expect(requests()).toEqual([{ op: 'accountMe' }, { op: 'registerItem', body: {
        session_id: 's1', agent_id: 'lead', run_id: 'run', project,
        outputs: [{ path: 'published/shot.png', kind: 'image' }],
      } }]);
    } finally {
      unsubscribe();
      registration.disable(selected);
    }
  });
});
