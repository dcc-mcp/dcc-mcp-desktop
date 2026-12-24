import { afterEach, describe, expect, it, vi } from 'vitest';

const mockFetch = vi.fn();
const { status, startService } = vi.hoisted(() => ({ status: vi.fn(), startService: vi.fn() }));
vi.mock('./workbenchCommands', async (load) => ({
  ...await load<typeof import('./workbenchCommands')>(),
  getCueMeshHostStatus: status,
  startEcosystemService: startService,
}));

vi.mock('./tauriLoopbackFetch', () => ({
  loopbackAwareFetch: (...args: unknown[]) => mockFetch(...args),
}));

import { setDesktopCueMeshOrigin } from '../platform/platformAdapter';
import { cuemeshClient } from './cuemeshClient';
import {
  deleteCueMeshLiveSession,
  getCueMeshLiveConfig,
  interruptCueMeshLiveSession,
  patchCueMeshLiveConfig,
  postCueMeshLiveUtterance,
  startCueMeshLiveSession,
  subscribeCueMeshLiveEvents,
  updateCueMeshLiveSession,
} from './liveCallClient';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Live voice config and inline approval API clients', () => {
  afterEach(() => {
    mockFetch.mockReset();
    status.mockReset();
    startService.mockReset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setDesktopCueMeshOrigin('http://127.0.0.1:7474');
  });

  it('uses the Desktop listener when storage still contains the old loopback default', async () => {
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {},
      location: { search: '' },
      localStorage: { getItem: (key: string) => key === 'cuemesh_base_url' ? 'http://127.0.0.1:7474' : null },
    });
    setDesktopCueMeshOrigin('http://127.0.0.1:19787');
    mockFetch.mockResolvedValueOnce(jsonResponse({}));

    await getCueMeshLiveConfig();

    expect(mockFetch.mock.calls[0]?.[0]).toBe('http://127.0.0.1:19787/api/v1/live/config');
  });

  function desktopWindow(search = '') {
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {},
      location: { search },
      localStorage: { getItem: () => null },
    });
  }

  it('negotiates only explicit DCC calls on the dedicated route', async () => {
    desktopWindow('?cuemesh=https://voice.example.invalid');
    const dccTarget = { app: 'maya', instanceId: 'second', pid: 202 };
    const receipt = { callId: 'call_a', sessionId: 'one', sdp: 'answer' };
    mockFetch.mockResolvedValueOnce(jsonResponse(receipt))
      .mockResolvedValueOnce(jsonResponse({ ...receipt, dccTarget }));
    await startCueMeshLiveSession({ sdp: 'plain' });
    await startCueMeshLiveSession({ sdp: 'bound', sessionId: 'one', dccTarget });
    const [plain, bound] = mockFetch.mock.calls;
    expect(plain[0]).toBe('https://voice.example.invalid/api/v1/live/sessions');
    expect(JSON.parse(plain[1].body)).not.toHaveProperty('dccTarget');
    expect(bound[0]).toBe('https://voice.example.invalid/api/v1/live/dcc-sessions');
    expect(JSON.parse(bound[1].body).dccTarget).toEqual(dccTarget);
  });

  it('never retries a pinned offer on a legacy route or accepts an unconfirmed answer', async () => {
    desktopWindow('?cuemesh=https://voice.example.invalid');
    const dccTarget = { app: 'maya', instanceId: 'second', pid: 202 };
    const params = { sdp: 'offer', sessionId: 'one', dccTarget };
    mockFetch.mockResolvedValueOnce(jsonResponse({}, 404));
    await expect(startCueMeshLiveSession(params)).rejects.toMatchObject({ code: 'dcc_live_unsupported' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    for (const actual of [undefined, { ...dccTarget, app: 'blender' },
      { ...dccTarget, instanceId: 'first' }, { ...dccTarget, pid: 203 }]) {
      mockFetch.mockClear();
      mockFetch.mockResolvedValueOnce(jsonResponse({
        callId: 'call_a', sessionId: 'one', sdp: 'answer', dccTarget: actual,
      })).mockResolvedValueOnce(jsonResponse({}));
      await expect(startCueMeshLiveSession(params)).rejects.toMatchObject({ code: 'dcc_target_unconfirmed' });
      expect(mockFetch.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
        ['https://voice.example.invalid/api/v1/live/dcc-sessions', 'POST'],
        ['https://voice.example.invalid/api/v1/live/sessions/call_a', 'DELETE'],
      ]);
    }
  });

  it('rejects malformed process identities before preparing any listener', async () => {
    desktopWindow();
    for (const pid of [0, -1, 1.5, 0x1_0000_0000, Number.NaN]) {
      await expect(startCueMeshLiveSession({
        sdp: 'offer', dccTarget: { app: 'blender', instanceId: 'chosen', pid },
      })).rejects.toMatchObject({ code: 'dcc_target_invalid' });
    }
    expect(mockFetch).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
  });

  it('never closes another conversation when an offer returns a foreign receipt', async () => {
    desktopWindow('?cuemesh=https://voice.example.invalid');
    const dccTarget = { app: 'blender', instanceId: 'chosen', pid: 123 };
    for (const change of [{ sessionId: 'other' }, { agentId: 'other' }, { callId: '../foreign' }]) {
      mockFetch.mockClear();
      mockFetch.mockResolvedValueOnce(jsonResponse({
        dccTarget, agentId: 'agent', callId: 'call_f', sessionId: 'mine', sdp: 'answer', ...change,
      }));
      await expect(startCueMeshLiveSession({
        sessionId: 'mine', agentId: 'agent', sdp: 'offer', dccTarget,
      })).rejects.toMatchObject({ code: 'dcc_target_unconfirmed' });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    }
  });

  it('snapshots the chosen host and excludes stale application summaries from a bound offer', async () => {
    desktopWindow('?cuemesh=https://voice.example.invalid');
    const target = { app: 'blender', instanceId: 'chosen', pid: 123, source: 'internal' };
    const original = { app: 'blender', instanceId: 'chosen', pid: 123 };
    mockFetch.mockResolvedValueOnce(jsonResponse({
      dccTarget: original, callId: 'call_b', sessionId: 'room', sdp: 'answer',
    }));
    const start = startCueMeshLiveSession({ sdp: 'offer', sessionId: 'room', dccTarget: target, context: 'stale' });
    target.instanceId = 'replacement';
    await start;
    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.dccTarget).toEqual(original);
    expect(body).not.toHaveProperty('context');
  });

  it('prepares an IPv6 loopback listener without falling back to the default address', async () => {
    desktopWindow();
    status.mockResolvedValueOnce({
      online: true, port: 19787, loopback_url: 'http://[::1]:19787',
    });
    mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'v6' }));
    await startCueMeshLiveSession({ sdp: 'offer' });
    expect(mockFetch.mock.calls[0]?.[0]).toBe('http://[::1]:19787/api/v1/live/sessions');
  });

  it('waits for a cold Desktop listener and sends one offer to its actual port', async () => {
    desktopWindow();
    status.mockResolvedValueOnce({ online: false }).mockResolvedValueOnce({
      online: true, port: 19787, loopback_url: 'http://127.0.0.1:19787',
    });
    mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'one' }));
    await startCueMeshLiveSession({ sdp: 'offer' });
    expect(startService).toHaveBeenCalledWith('cuemesh');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0]?.[0]).toBe('http://127.0.0.1:19787/api/v1/live/sessions');
    mockFetch.mockResolvedValueOnce(jsonResponse({}));
    await getCueMeshLiveConfig();
    expect(mockFetch.mock.calls[1]?.[0]).toBe('http://127.0.0.1:19787/api/v1/live/config');
  });

  it('shares a pending service start without sharing independent SDP offers', async () => {
    desktopWindow();
    status.mockResolvedValueOnce({ online: false }).mockResolvedValueOnce({
      online: true, port: 19787, loopback_url: 'http://127.0.0.1:19787',
    });
    let ready!: () => void;
    startService.mockReturnValueOnce(new Promise<void>((resolve) => { ready = resolve; }));
    mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'one' }));
    mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'two' }));
    const calls = ['offer-a', 'offer-b'].map((sdp) => startCueMeshLiveSession({ sdp }));
    await vi.waitFor(() => expect(startService).toHaveBeenCalledTimes(1));
    expect(mockFetch).not.toHaveBeenCalled();
    ready();
    await Promise.all(calls);
    expect(mockFetch.mock.calls.map(([, init]) => JSON.parse(init.body).sdp)).toEqual([
      'offer-a', 'offer-b',
    ]);
    expect(startService).toHaveBeenCalledTimes(1);
  });

  it('never replays a live session POST when the response is lost', async () => {
    desktopWindow();
    status.mockResolvedValue({ online: true, port: 7474, loopback_url: 'http://127.0.0.1:7474' });
    mockFetch.mockRejectedValueOnce(new Error('lost response'));
    await expect(startCueMeshLiveSession({ sdp: 'offer' })).rejects.toMatchObject({
      code: 'runtime_unreachable',
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(startService).not.toHaveBeenCalled();
  });

  it('does not send credentials or an offer to a changed or unready service', async () => {
    desktopWindow();
    for (const host of [
      { online: false, port: 7474, loopback_url: 'http://127.0.0.1:7474' },
      { online: true, port: 7474, loopback_url: 'http://elsewhere.invalid:7474' },
      { online: true, port: 99999, loopback_url: 'http://127.0.0.1:99999' },
    ]) {
      status.mockResolvedValue(host);
      await expect(startCueMeshLiveSession({ sdp: 'offer' })).rejects.toMatchObject({
        code: 'runtime_unreachable',
      });
    }
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('preserves a deliberately selected remote voice service', async () => {
    desktopWindow('?cuemesh=https://voice.example.invalid');
    mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'remote' }));
    await startCueMeshLiveSession({ sdp: 'offer' });
    expect(status).not.toHaveBeenCalled();
    expect(mockFetch.mock.calls[0]?.[0]).toBe('https://voice.example.invalid/api/v1/live/sessions');
  });

  it('cancels local launch when the selected connection changes in flight', async () => {
    desktopWindow();
    status.mockImplementationOnce(async () => {
      desktopWindow('?cuemesh=https://other.example.invalid');
      return { online: true, port: 7474, loopback_url: 'http://127.0.0.1:7474' };
    });
    await expect(startCueMeshLiveSession({ sdp: 'offer' })).rejects.toMatchObject({
      code: 'runtime_changed',
    });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each([['run_a', true], [null, false]] as const)('posts once to the bound call and validates run %s', async (runId, interrupted) => {
    desktopWindow();
    setDesktopCueMeshOrigin('http://127.0.0.1:19787');
    const reply = { accepted: true, interrupted, runId, transport: 'client_managed' };
    mockFetch.mockResolvedValueOnce(jsonResponse(reply, 202));
    await expect(interruptCueMeshLiveSession('call/a')).resolves.toEqual(reply);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledWith('http://127.0.0.1:19787/api/v1/live/sessions/call%2Fa/interrupt',
      { method: 'POST', headers: {}, redirect: 'error' });
    expect(status).not.toHaveBeenCalled();
    expect(startService).not.toHaveBeenCalled();
  });

  it.each([
    [404, null, 'interrupt_unsupported'], [405, null, 'interrupt_unsupported'],
    [404, { code: 'not_found' }, 'not_found'], [403, { code: 'forbidden' }, 'forbidden'],
    [500, null, 'http_500'],
  ] as const)('distinguishes unavailable routes from call and service errors (%s, %s)', async (httpStatus, body, code) => {
    mockFetch.mockResolvedValueOnce(body ? jsonResponse(body, httpStatus) : new Response('', { status: httpStatus }));
    await expect(interruptCueMeshLiveSession('call_a')).rejects.toMatchObject({ code, status: httpStatus });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('does not redirect, replay, hang up or assume success after an ambiguous interrupt', async () => {
    const ack = { accepted: true, interrupted: true, runId: 'run_a', transport: 'client_managed' };
    mockFetch.mockRejectedValueOnce(new Error('lost response'));
    const invalid = [
      jsonResponse(ack, 200), new Response('malformed', { status: 202 }),
      jsonResponse({ ...ack, runId: null }, 202), jsonResponse({ ...ack, interrupted: false }, 202),
      jsonResponse({ ...ack, accepted: false }, 202), jsonResponse({ ...ack, transport: 'closed' }, 202),
    ];
    for (const reply of invalid) mockFetch.mockResolvedValueOnce(reply);
    for (let i = 0; i <= invalid.length; i++) {
      await expect(interruptCueMeshLiveSession('call_a')).rejects.toMatchObject({ code: 'interrupt_unconfirmed' });
      expect(mockFetch).toHaveBeenCalledTimes(i + 1);
    }
    expect(mockFetch.mock.calls.every(([url, init]) => url.endsWith('/call_a/interrupt') && init.method === 'POST')).toBe(true);
  });

  it('refuses to interrupt through a different service after a connection switch', async () => {
    desktopWindow('?cuemesh=https://voice.example.invalid');
    mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'call_a', origin: 'https://other.example.invalid' }));
    const started = await startCueMeshLiveSession({ sdp: 'offer' });
    expect(started.origin).toBe('https://voice.example.invalid');
    mockFetch.mockClear();
    desktopWindow('?cuemesh=https://other.example.invalid');
    await expect(interruptCueMeshLiveSession(started.callId, started.origin)).rejects.toMatchObject({
      code: 'runtime_changed',
    });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('sends one scoped stop, never upgrading a read-only events token to a write credential', async () => {
    desktopWindow();
    status.mockResolvedValue({ port: 7474, sse_token: 'fixture-read-only' });
    mockFetch.mockResolvedValueOnce(jsonResponse({ accepted: true }, 202));
    await expect(interruptCueMeshLiveSession('call')).rejects.toMatchObject({ code: 'interrupt_unconfirmed' });
    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/call\/interrupt$/),
      { method: 'POST', redirect: 'error', headers: {} });
    expect(status).not.toHaveBeenCalled();
  });

  it('binds spoken stops to the negotiated service and refuses redirects or restarts', async () => {
    desktopWindow('?cuemesh=https://voice.example.invalid');
    const body = { text: 'stop', utteranceId: 'fixture' };
    mockFetch.mockResolvedValue(jsonResponse({ accepted: true, interrupted: false, cancelledRunId: null }, 202));
    await postCueMeshLiveUtterance('call', body, 'https://voice.example.invalid');
    await expect(postCueMeshLiveUtterance('call', body, 'https://other.example.invalid'))
      .rejects.toMatchObject({ code: 'runtime_changed' });
    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/call\/utterances$/),
      expect.objectContaining({ method: 'POST', redirect: 'error' }));
    expect(startService).not.toHaveBeenCalled();
  });

  it('resumes only the event GET after EOF, using the SSE id even when a payload has its own seq', async () => {
    vi.useFakeTimers();
    desktopWindow();
    status.mockResolvedValue({ port: 7474, sse_token: 'fixture-read-only' });
    const first = 'id: 4\nevent: live.approval.requested\ndata: {"seq":90}\n\n';
    const stop = 'id: 5\r\nevent: live.interrupted\r\ndata: {"runId":"a"}\r\n\r\n';
    const close = 'id: 6\nevent: live.closed\ndata: {}\n\n';
    const events = vi.fn().mockResolvedValueOnce(new Response(first + stop.slice(0, -1)))
      .mockResolvedValueOnce(new Response(first + stop + close + 'id: 7\nevent: live.reply.delta\ndata: {}\n\n'));
    vi.stubGlobal('fetch', events);
    const received = vi.fn();
    const unsubscribe = subscribeCueMeshLiveEvents('call/a', received, { after: 3 });
    await vi.advanceTimersByTimeAsync(10000);
    unsubscribe();
    expect(events.mock.calls.map(([url]) => url.split('/sessions/')[1])).toEqual([
      'call%2Fa/events?after=3', 'call%2Fa/events?after=4',
    ]);
    for (const [, init] of events.mock.calls) {
      expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer fixture-read-only' } });
    }
    expect(received.mock.calls.map(([ev]) => [ev.seq, ev.event])).toEqual([
      [4, 'live.approval.requested'], [5, 'live.interrupted'], [6, 'live.closed'],
    ]);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 410])('stops recovery on HTTP %s and reports it once', async (httpStatus) => {
    vi.useFakeTimers();
    const events = vi.fn().mockRejectedValueOnce(new Error('stream lost'))
      .mockResolvedValueOnce(jsonResponse({ code: 'not_found' }, httpStatus));
    vi.stubGlobal('fetch', events);
    const onError = vi.fn();
    const unsubscribe = subscribeCueMeshLiveEvents('call', vi.fn(), { onError });
    await vi.advanceTimersByTimeAsync(30000);
    unsubscribe();
    expect(events).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: httpStatus }));
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('does not start or resume an event stream after cancellation or a service switch', async () => {
    vi.useFakeTimers();
    desktopWindow();
    status.mockResolvedValue(null);
    const events = vi.fn().mockResolvedValue(new Response(''));
    vi.stubGlobal('fetch', events);
    subscribeCueMeshLiveEvents('call', vi.fn())();
    await vi.advanceTimersByTimeAsync(0);
    expect(events).not.toHaveBeenCalled();
    const onError = vi.fn();
    const unsubscribe = subscribeCueMeshLiveEvents('call', vi.fn(), { onError });
    await vi.advanceTimersByTimeAsync(0);
    desktopWindow('?cuemesh=https://other.example.invalid');
    await vi.advanceTimersByTimeAsync(10000);
    unsubscribe();
    expect(events).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'runtime_changed' }));
  });

  it('bounds stream retries and cancels scheduled reads on unsubscribe', async () => {
    vi.useFakeTimers();
    const events = vi.fn().mockRejectedValue(new Error('lost'));
    vi.stubGlobal('fetch', events);
    const onError = vi.fn();
    const unsubscribe = subscribeCueMeshLiveEvents('call', vi.fn(), { onError });
    await vi.advanceTimersByTimeAsync(0);
    unsubscribe();
    await vi.advanceTimersByTimeAsync(30000);
    expect(events).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    events.mockClear();
    const stop = subscribeCueMeshLiveEvents('other', vi.fn(), { onError });
    await vi.advanceTimersByTimeAsync(30000);
    stop();
    expect(events).toHaveBeenCalledTimes(4);
    expect(onError).toHaveBeenCalledOnce();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('does not send old call actions or accept a late stop after an account change', async () => {
    let account = 'fixture-a';
    vi.stubGlobal('window', {
      location: { search: '?cuemesh=https://voice.example.invalid' },
      localStorage: { getItem: () => account },
    });
    mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'call', connection: 'untrusted' }));
    const started = await startCueMeshLiveSession({ sdp: 'offer' });
    const connection = started.connection;
    expect(JSON.stringify(started)).not.toContain(account);
    mockFetch.mockImplementationOnce(async () => {
      account = 'fixture-b';
      return jsonResponse({ accepted: true, interrupted: true, runId: 'a', transport: 'client_managed' }, 202);
    });
    await expect(interruptCueMeshLiveSession('call', connection)).rejects.toMatchObject({ code: 'runtime_changed' });
    mockFetch.mockClear();
    await expect(interruptCueMeshLiveSession('call', connection)).rejects.toMatchObject({ code: 'runtime_changed' });
    await expect(postCueMeshLiveUtterance('call', { text: 'hello', utteranceId: 'u' }, connection))
      .rejects.toMatchObject({ code: 'runtime_changed' });
    await expect(updateCueMeshLiveSession('call', { sessionId: 'other' }, connection))
      .rejects.toMatchObject({ code: 'runtime_changed' });
    await deleteCueMeshLiveSession('call', connection);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('drops unread live events after an account switch on an open stream', async () => {
    let account = 'fixture-a';
    vi.stubGlobal('window', {
      location: { search: '?cuemesh=https://voice.example.invalid' },
      localStorage: { getItem: () => account },
    });
    let push!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start(controller) { push = controller; } });
    const events = vi.fn().mockResolvedValue(new Response(stream));
    vi.stubGlobal('fetch', events);
    const received = vi.fn();
    const onError = vi.fn();
    const stop = subscribeCueMeshLiveEvents('call', received, { onError });
    try {
      await vi.waitFor(() => expect(events).toHaveBeenCalledOnce());
      account = 'fixture-b';
      push.enqueue(new TextEncoder().encode('id: 1\nevent: live.closed\ndata: {}\n\n'));
      await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
      expect(received).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'runtime_changed' }));
    } finally {
      stop();
    }
  });

  it('never resumes the old call under a new bearer at the same origin', async () => {
    vi.useFakeTimers();
    let account = 'fixture-a';
    vi.stubGlobal('window', {
      location: { search: '?cuemesh=https://voice.example.invalid' },
      localStorage: { getItem: (key: string) => key === 'cuemesh_token' ? account : null },
    });
    const events = vi.fn().mockRejectedValue(new Error('lost'));
    vi.stubGlobal('fetch', events);
    const onError = vi.fn();
    const stop = subscribeCueMeshLiveEvents('call', vi.fn(), { onError });
    await vi.advanceTimersByTimeAsync(0);
    account = 'fixture-b';
    await vi.advanceTimersByTimeAsync(10000);
    stop();
    expect(events).toHaveBeenCalledExactlyOnceWith(expect.any(String),
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer fixture-a' }) }));
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'runtime_changed' }));
  });

  it('reads and updates separate voice and execution models via /api/v1/live/config', async () => {
    const configPayload = {
      approval: { mode: 'voice' as const, voice_max_risk: 'write' as const, always_ui: ['delete'] },
      voice_model: 'gpt-realtime',
      voice: 'coral',
      execution_model: 'gpt-5.4',
      execution_effort: 'high',
    };

    mockFetch.mockResolvedValueOnce(jsonResponse(configPayload));
    const fetched = await getCueMeshLiveConfig();
    expect(fetched).toEqual(configPayload);
    expect(String(mockFetch.mock.calls[0]![0])).toMatch(/\/api\/v1\/live\/config$/);

    mockFetch.mockResolvedValueOnce(jsonResponse(configPayload));
    const saved = await patchCueMeshLiveConfig(configPayload);
    expect(saved.voice_model).toBe('gpt-realtime');
    expect(saved.execution_model).toBe('gpt-5.4');
    const [patchUrl, patchInit] = mockFetch.mock.calls[1]!;
    expect(String(patchUrl)).toMatch(/\/api\/v1\/live\/config$/);
    expect((patchInit as RequestInit).method).toBe('PATCH');
    expect(JSON.parse(String((patchInit as RequestInit).body))).toEqual(configPayload);
  });

  it('forwards voiceModel and execution model options on startCueMeshLiveSession', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        callId: 'call_1',
        sessionId: 'ses_1',
        agentId: 'voxy-lead',
        provider: 'codex',
        voice: 'juniper',
        voiceModel: 'gpt-realtime',
        model: 'gpt-5.4',
        effort: 'high',
        sdp: 'v=0\r\nanswer',
        eventsUrl: '/api/v1/live/sessions/call_1/events',
      }),
    );

    const started = await startCueMeshLiveSession({
      sdp: 'v=0\r\noffer',
      sessionId: 'ses_1',
      agentId: 'voxy-lead',
      voice: 'juniper',
      voiceModel: 'gpt-realtime',
      model: 'gpt-5.4',
      effort: 'high',
      permissionMode: 'approval',
    });

    expect(started.voiceModel).toBe('gpt-realtime');
    expect(started.model).toBe('gpt-5.4');
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toMatch(/\/api\/v1\/live\/sessions$/);
    expect(JSON.parse(String((init as RequestInit).body))).toMatchObject({
      voice: 'juniper',
      voiceModel: 'gpt-realtime',
      model: 'gpt-5.4',
      effort: 'high',
      permissionMode: 'approval',
    });
  });

  it('lists pending session approvals and submits approval decisions', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        session_id: 'ses_1',
        approvals: [
          {
            approval_id: 'appr_1',
            session_id: 'ses_1',
            run_id: 'run_1',
            title: 'Run command: ls -la',
            detail: 'Inspect workspace directory',
            options: [
              { id: 'accept', label: 'Allow once', kind: 'allow_once' },
              { id: 'decline', label: 'Decline', kind: 'reject_once' },
            ],
          },
        ],
      }),
    );

    const pending = await cuemeshClient.listSessionApprovals('ses_1');
    expect(pending).toHaveLength(1);
    expect(pending[0]?.approval_id).toBe('appr_1');
    expect(pending[0]?.options[0]?.id).toBe('accept');
    expect(String(mockFetch.mock.calls[0]![0])).toMatch(/\/api\/v1\/sessions\/ses_1\/approvals$/);

    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        run_id: 'run_1',
        approval_id: 'appr_1',
        option_id: 'accept',
        status: 'resolved',
      }),
    );

    const decision = await cuemeshClient.decideRunApproval('run_1', 'appr_1', 'accept');
    expect(decision.status).toBe('resolved');
    const [decideUrl, decideInit] = mockFetch.mock.calls[1]!;
    expect(String(decideUrl)).toMatch(/\/api\/v1\/runs\/run_1\/approvals\/appr_1$/);
    expect((decideInit as RequestInit).method).toBe('POST');
    expect(JSON.parse(String((decideInit as RequestInit).body))).toEqual({ option_id: 'accept' });
  });
});
