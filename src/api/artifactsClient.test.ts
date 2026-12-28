import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as artifacts from './artifactsClient';
import { loopbackAwareFetch } from './tauriLoopbackFetch';

const { getBaseUrl, getAuthHeaders, hostStatus } = vi.hoisted(() => ({
  getBaseUrl: vi.fn<() => string>(),
  getAuthHeaders: vi.fn<() => Record<string, string>>(),
  hostStatus: vi.fn<() => Promise<{ sse_token: string } | null>>(),
}));
vi.mock('./cuemeshClient', () => ({ cuemeshClient: { getBaseUrl, getAuthHeaders } }));
vi.mock('./workbenchCommands', () => ({ getCueMeshHostStatus: hostStatus }));
vi.mock('./tauriLoopbackFetch', () => ({ loopbackAwareFetch: vi.fn() }));

const request = vi.mocked(loopbackAwareFetch);
const base = 'http://127.0.0.1:7485';
const api = base + '/api/v1';

function lastRequest() {
  const [url, init] = request.mock.lastCall!;
  return new Request(url, init);
}

beforeEach(() => {
  getBaseUrl.mockReturnValue(base);
  getAuthHeaders.mockReturnValue({});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('artifact and review reads', () => {
  it('keeps a failed Library listing distinct from an empty legacy artifact list', async () => {
    const signal = new AbortController().signal;
    request.mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({ artifacts: [] }));
    await expect(artifacts.listMagpieArtifacts({ requireList: true, signal })).rejects.toThrow('Invalid artifact list');
    expect(request.mock.lastCall?.[1]).toMatchObject({ redirect: 'error', cache: 'no-store', signal });
    await expect(artifacts.listMagpieArtifacts({ requireList: true })).resolves.toEqual([]);
  });

  it('keeps the title and project intact when response chunks split a UTF-8 character', async () => {
    const items = [{ id: 'render', title: 'Café', project_id: 'A & B', version: 3 }];
    const bytes = new TextEncoder().encode(JSON.stringify({ artifacts: items }));
    const split = bytes.findIndex((byte) => byte > 127) + 1;
    request.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, split));
        controller.enqueue(bytes.slice(split));
        controller.close();
      },
    })));
    await expect(artifacts.listMagpieArtifacts()).resolves.toEqual(items);
  });

  it('applies the current project grant to the request and drops it when withdrawn', async () => {
    getAuthHeaders.mockReturnValueOnce({ Authorization: 'Bearer project-grant' });
    request.mockResolvedValueOnce(Response.json({ artifacts: [] }));
    await expect(artifacts.listMagpieArtifacts({ project_id: 'A & B', limit: 2 })).resolves.toEqual([]);
    const read = lastRequest();
    expect(read.url).toBe(api + '/artifacts?project_id=A+%26+B&limit=2');
    expect(read.credentials).toBe('include');
    expect(read.headers.get('Authorization')).toBe('Bearer project-grant');
    expect(read.headers.get('Accept')).toBe('application/json');
    expect(read.headers.has('Content-Type')).toBe(false);

    request.mockResolvedValueOnce(Response.json({}));
    await expect(artifacts.listMagpieArtifacts()).resolves.toEqual([]);
    const unscoped = lastRequest();
    expect(unscoped.url).toBe(api + '/artifacts');
    expect(unscoped.headers.has('Authorization')).toBe(false);
  });

  it.each([
    [403, '{"error":"access denied","message":"fallback"}', 'access denied'],
    [404, '{"message":"project missing"}', 'project missing'],
    [503, 'proxy unavailable', 'HTTP 503'],
  ] as const)('keeps HTTP %i and its reason without an unscoped retry', async (status, body, message) => {
    request.mockResolvedValueOnce(new Response(body, { status }));
    await expect(artifacts.listMagpieArtifacts({ project_id: 'private' })).rejects.toMatchObject({ status, message });
    expect(request).toHaveBeenCalledOnce();
  });

  it('keeps gateway scope, pagination and unavailability distinct from an empty catalog', async () => {
    const page = { available: true, publications: [{ id: 'r&1' }], next_cursor: 4 };
    const offline = { available: false, publications: [], detail: 'disconnected' };
    request.mockResolvedValueOnce(Response.json(page)).mockResolvedValueOnce(Response.json(offline));
    await expect(artifacts.listGatewayReviews({
      project_id: 'p/1', job_id: 'job 2', id: 'r&1', limit: 4,
    })).resolves.toEqual(page);
    expect(lastRequest().url).toBe(api + '/gateway/reviews?project_id=p%2F1&job_id=job+2&id=r%261&limit=4');
    await expect(artifacts.listGatewayReviews()).resolves.toEqual(offline);
    expect(lastRequest().url).toBe(api + '/gateway/reviews');
  });

  it.each([
    ['artifacts', artifacts.readMagpieArtifact],
    ['gateway/reviews', artifacts.readGatewayReview],
  ] as const)('keeps a %s ID in one path segment for both latest and pinned versions', async (route, read) => {
    const latest = { id: 'shot/2#A', version: 3 };
    const pinned = { ...latest, version: 1 };
    request.mockResolvedValueOnce(Response.json(latest)).mockResolvedValueOnce(Response.json(pinned));
    await expect(read(latest.id)).resolves.toEqual(latest);
    expect(lastRequest().url).toBe(api + '/' + route + '/shot%2F2%23A');
    await expect(read(latest.id, 1)).resolves.toEqual(pinned);
    expect(lastRequest().url).toBe(api + '/' + route + '/shot%2F2%23A?version=1');
  });

  it.each([
    ['versions', artifacts.listMagpieArtifactVersions, 'versions'],
    ['comments', artifacts.listArtifactComments, 'comments'],
    ['documents', artifacts.listArtifactDataCollection, 'data?collection=default'],
  ] as const)('unwraps %s and treats an absent list as empty', async (key, list, suffix) => {
    const entries = [{ id: 'entry' }];
    request.mockResolvedValueOnce(Response.json({ [key]: entries })).mockResolvedValueOnce(Response.json({}));
    await expect(list('a/b')).resolves.toEqual(entries);
    expect(lastRequest().url).toBe(api + '/artifacts/a%2Fb/' + suffix);
    await expect(list('a/b')).resolves.toEqual([]);
  });

  it('keeps named collections under the current relay node when the base URL is unset', async () => {
    vi.stubGlobal('window', { location: new URL('https://relay.example/r/node-1/view') });
    getBaseUrl.mockReturnValue('');
    request.mockResolvedValueOnce(Response.json({ documents: [] }));
    await artifacts.listArtifactDataCollection('a', 'rig & light');
    expect(lastRequest().url).toBe('https://relay.example/r/node-1/api/v1/artifacts/a/data?collection=rig%20%26%20light');
  });
});

describe('artifact and review writes', () => {
  it('publishes only explicitly granted capabilities and keeps authorization out of the payload', async () => {
    const draft = { project_id: 'project', html: '<main>Review</main>', capabilities: { comments: {} } };
    const published = { ...draft, id: 'review', version: 1 };
    getAuthHeaders.mockReturnValue({ Authorization: 'Bearer publish-grant' });
    request.mockResolvedValueOnce(Response.json(published));
    await expect(artifacts.publishMagpieArtifact(draft)).resolves.toEqual(published);
    const post = lastRequest();
    expect(post.url).toBe(api + '/artifacts');
    expect(post.method).toBe('POST');
    expect(post.headers.get('Content-Type')).toBe('application/json');
    expect(post.headers.get('Authorization')).toBe('Bearer publish-grant');
    expect(await post.json()).toEqual(draft);
  });

  it.each([
    ['artifacts', artifacts.postArtifactComment],
    ['gateway/reviews', artifacts.postGatewayReviewComment],
  ] as const)('posts a versioned comment only to the selected %s target', async (route, postComment) => {
    const input = { body: 'Check frame 2', version: 4, status: 'changes_requested', surface: 'desktop' } as const;
    const receipt = { ...input, id: 'comment', target_id: 'shot/1' };
    request.mockResolvedValueOnce(Response.json(receipt));
    await expect(postComment('shot/1', input)).resolves.toEqual(receipt);
    const post = lastRequest();
    expect(post.url).toBe(api + '/' + route + '/shot%2F1/comments');
    expect(post.method).toBe('POST');
    expect(await post.json()).toEqual(input);
  });
});

describe('mobile access', () => {
  it('keeps network discovery read-only and sends the device label only when requesting a ticket', async () => {
    const network = { loopback_only: true, paired_sessions: [] };
    const ticket = { ticket: 'one-use', expires_in: 60, label: 'Review tablet',
      expires_at: Math.floor(Date.now() / 1000) + 60, lan_hosts: ['127.0.0.1'],
      redeem_urls: [api + '/web-auth/pair/redeem?ticket=one-use'] };
    request.mockResolvedValueOnce(Response.json(network)).mockResolvedValueOnce(Response.json(ticket));
    await expect(artifacts.getMobileNetworkStatus()).resolves.toEqual(network);
    expect(lastRequest()).toMatchObject({ url: api + '/web-auth/network', method: 'GET' });
    expect(request).toHaveBeenCalledOnce();

    await expect(artifacts.createMobilePairingTicket(ticket.label)).resolves.toEqual(ticket);
    const pair = lastRequest();
    expect(pair).toMatchObject({ url: api + '/web-auth/pair', method: 'POST' });
    expect(await pair.json()).toEqual({ label: ticket.label });
  });

  it('rejects incomplete, expired or unusable pairing responses without echoing the ticket', async () => {
    const response = { ticket: 'one-use', expires_at: Math.floor(Date.now() / 1000) + 60,
      redeem_urls: [], lan_hosts: [] };
    for (const invalid of [
      {}, { ...response, redeem_urls: undefined }, { ...response, lan_hosts: null },
      { ...response, expires_at: 0 }, { ...response, lan_hosts: [null] },
      { ...response, redeem_urls: [42] }, { ...response, relay_redeem_url: 'file:///one-use' },
    ]) {
      request.mockResolvedValueOnce(Response.json(invalid));
      await expect(artifacts.createMobilePairingTicket()).rejects.toThrow(/^Invalid pairing (response|link)$/);
    }
  });

  it('keeps relay configuration separate from a bodyless reconnect and returns the actual state', async () => {
    const offline = { enabled: true, connected: false };
    const online = { enabled: true, connected: true };
    const config = { relay_token: 'relay-fixture', node_label_override: 'Studio' };
    request.mockResolvedValueOnce(Response.json(offline))
      .mockResolvedValueOnce(Response.json(offline))
      .mockResolvedValueOnce(Response.json(online));
    await expect(artifacts.getCloudRelayStatus()).resolves.toEqual(offline);
    expect(lastRequest()).toMatchObject({ url: api + '/relay/status', method: 'GET' });
    await expect(artifacts.updateCloudRelayConfig(config)).resolves.toEqual(offline);
    const update = lastRequest();
    expect(update).toMatchObject({ url: api + '/relay/config', method: 'PUT' });
    expect(await update.json()).toEqual(config);

    await expect(artifacts.reconnectCloudRelay()).resolves.toEqual(online);
    const reconnect = lastRequest();
    expect(reconnect).toMatchObject({ url: api + '/relay/reconnect', method: 'POST', body: null });
    expect(reconnect.headers.has('Content-Type')).toBe(false);
  });
});

describe('artifact workspace events', () => {
  function stubEvents() {
    const source: { onmessage?: (event: { data: string }) => void; close: () => void } = { close: vi.fn() };
    const open = vi.fn(function () { return source; });
    vi.stubGlobal('EventSource', open);
    return { open, source };
  }

  it('uses browser credentials, ignores heartbeats and closes the stream on unsubscribe', () => {
    const { open, source } = stubEvents();
    vi.stubGlobal('window', { location: new URL('https://relay.example/r/node-1/view') });
    getBaseUrl.mockReturnValue('');
    const receive = vi.fn();
    const stop = artifacts.subscribeArtifactWorkspaceEvents(receive);
    expect(hostStatus).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith('https://relay.example/r/node-1/api/v1/artifacts/events', { withCredentials: true });
    const event = { kind: 'artifact_published', artifact_id: 'shot', version: 3 };
    source.onmessage!({ data: ': heartbeat' });
    source.onmessage!({ data: JSON.stringify(event) });
    expect(receive.mock.calls).toEqual([[event]]);
    stop();
    expect(source.close).toHaveBeenCalledOnce();
  });

  it('uses the dedicated host event grant without copying the HTTP bearer', async () => {
    const { open, source } = stubEvents();
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    getAuthHeaders.mockReturnValue({ Authorization: 'Bearer api-grant' });
    const status = Promise.resolve({ sse_token: 'stream+/&' });
    hostStatus.mockReturnValue(status);
    const stop = artifacts.subscribeArtifactWorkspaceEvents(vi.fn());
    expect(open).not.toHaveBeenCalled();
    await status;
    expect(open).toHaveBeenCalledWith(api + '/artifacts/events?access_token=stream%2B%2F%26', { withCredentials: true });
    stop();
    expect(source.close).toHaveBeenCalledOnce();
  });

  it('does not reopen after unsubscribe while the host grant is pending', async () => {
    const { open } = stubEvents();
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    const status = Promise.resolve({ sse_token: 'late' });
    hostStatus.mockReturnValue(status);
    const stop = artifacts.subscribeArtifactWorkspaceEvents(vi.fn());
    stop();
    await status;
    expect(hostStatus).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
  });

  it('allows cleanup without an event transport', () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.stubGlobal('EventSource', undefined);
    const stop = artifacts.subscribeArtifactWorkspaceEvents(vi.fn());
    expect(stop).not.toThrow();
    expect(hostStatus).not.toHaveBeenCalled();
  });
});
