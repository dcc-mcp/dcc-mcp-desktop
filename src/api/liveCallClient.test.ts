import { afterEach, describe, expect, it, vi } from 'vitest';

const mockFetch = vi.fn();
const checkTarget = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', async load => ({
  ...await load<typeof import('@tauri-apps/api/core')>(), invoke: checkTarget,
}));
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
  controlCueMeshLiveVideo,
  getCueMeshLiveConfig,
  getCueMeshLiveSession,
  isLiveConnectionCurrent,
  LiveStartRecovery,
  interruptCueMeshLiveSession,
  patchCueMeshLiveConfig,
  postCueMeshLiveUtterance,
  prewarmCueMeshLiveSession,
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
    checkTarget.mockReset();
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

  it('gates only a native DCC offer on the linked adapter before negotiating', async () => {
    desktopWindow();
    const origin = 'http://127.0.0.1:7474';
    status.mockResolvedValue({ online: true, port: 7474, loopback_url: origin });
    const dccTarget = { app: 'maya', instanceId: '142aeb98-1111-4111-8111-111111111111', pid: 123 };
    const params = { sessionId: 'chat', dccTarget, sdp: 'fixture-sdp' };
    for (const code of ['dcc_live_unsupported', 'dcc_target_changed', 'timeout', 'runtime_changed']) {
      checkTarget.mockRejectedValueOnce(code);
      await expect(startCueMeshLiveSession(params)).rejects.toMatchObject({ code });
    }
    expect(mockFetch).not.toHaveBeenCalled();
    checkTarget.mockResolvedValueOnce(undefined);
    mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'bound', sessionId: 'chat', sdp: 'answer', dccTarget }));
    await startCueMeshLiveSession(params);
    expect(checkTarget).toHaveBeenLastCalledWith('verify_live_call_target', { origin, target: dccTarget });
    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(origin + '/api/v1/live/dcc-sessions',
      expect.objectContaining({ method: 'POST' }));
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

  it('pins an ambiguous offer before and after managed listener preparation', async () => {
    desktopWindow();
    const recovery = new LiveStartRecovery();
    const host = (port: number) => ({ online: true, port, loopback_url: 'http://127.0.0.1:' + port });
    const offer = { sessionId: 'chat', agentId: 'agent', sdp: 'first', recovery };
    status.mockResolvedValueOnce(host(7474)).mockResolvedValueOnce(host(19787)).mockResolvedValueOnce(host(7474));
    mockFetch.mockRejectedValueOnce(new Error('lost answer'));
    await expect(startCueMeshLiveSession(offer)).rejects.toMatchObject({ code: 'runtime_unreachable' });
    const first = JSON.parse(mockFetch.mock.calls[0][1].body).startProof;
    expect(/^[0-9a-f]{64}$/.test(first)).toBe(true);
    expect(JSON.stringify(recovery)).toBe('{}');
    const retry = { ...offer, sdp: 'second' };
    await expect(startCueMeshLiveSession(retry)).rejects.toMatchObject({ code: 'runtime_changed' });
    expect(mockFetch).toHaveBeenCalledOnce();
    mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'next', sessionId: 'chat', agentId: 'agent', sdp: 'answer' }));
    await startCueMeshLiveSession({ ...retry, sdp: 'third' });
    const last = JSON.parse(mockFetch.mock.lastCall![1].body);
    expect(last.previousStartProof === first && last.startProof !== first).toBe(true);
    expect(last.replaceExisting).toBe(false);
    expect(recovery.connection).toBeUndefined();
  });

  it('rejects a changed account during DCC verification and never reflects a proof from a conflict', async () => {
    let account = 'fixture-a';
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {}, location: { search: '' }, localStorage: {
      getItem: (key: string) => key === 'cuemesh_token' ? account : null,
    } });
    const recovery = new LiveStartRecovery();
    const offer = { sessionId: 'chat', agentId: 'agent', sdp: 'first', recovery,
      dccTarget: { app: 'fixture', instanceId: 'host', pid: 42 } };
    status.mockResolvedValue({ online: true, port: 7474, loopback_url: 'http://127.0.0.1:7474' });
    checkTarget.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => { account = 'fixture-b'; })
      .mockResolvedValueOnce(undefined);
    mockFetch.mockRejectedValueOnce(new Error('lost answer'));
    await expect(startCueMeshLiveSession(offer)).rejects.toMatchObject({ code: 'runtime_unreachable' });
    await expect(startCueMeshLiveSession({ ...offer, sdp: 'next' })).rejects.toMatchObject({ code: 'runtime_changed' });
    expect(mockFetch).toHaveBeenCalledOnce();
    account = 'fixture-a';
    mockFetch.mockImplementationOnce(async (_url, init) => {
      const body = JSON.parse(init.body);
      return jsonResponse({ code: 'call_in_progress', error: body.previousStartProof + ' ' + body.startProof }, 409);
    });
    await expect(startCueMeshLiveSession({ ...offer, sdp: 'third' })).rejects.toMatchObject({
      code: 'call_in_progress', message: 'Voice request failed.', status: 409,
    });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    recovery.discard();
  });

  it('strips offer-only fields without hiding a provider termination event', async () => {
    vi.useFakeTimers();
    const data = { callId: 'owned', sessionId: 'chat', reason: 'session_expired' };
    const payload = { ...data, startProof: 'discard', extra: { previousStartProof: 'discard' } };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      'id: 1\nevent: live.closed\ndata: ' + JSON.stringify(payload) + '\n\n',
    )));
    const receive = vi.fn();
    const off = subscribeCueMeshLiveEvents('owned', receive);
    await vi.advanceTimersByTimeAsync(0);
    off();
    expect(receive).toHaveBeenCalledExactlyOnceWith({ event: 'live.closed', seq: 1, data: { ...data, extra: {} } });
  });

  it('never transfers a verified replacement to a different managed listener', async () => {
    desktopWindow();
    const origin = 'http://127.0.0.1:7474';
    const receipt = { callId: 'call_original', sessionId: 'chat', agentId: 'agent' };
    mockFetch.mockResolvedValueOnce(jsonResponse(receipt))
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse({ ...receipt, callId: 'call_new', sdp: 'answer' }));
    await getCueMeshLiveSession(receipt.callId, origin);
    status.mockResolvedValueOnce({ online: true, port: 19787, loopback_url: 'http://127.0.0.1:19787' });
    const offer = {
      sdp: 'offer', sessionId: 'chat', agentId: 'agent', replaceExisting: true, previousCallId: receipt.callId,
    };
    await expect(startCueMeshLiveSession(offer)).rejects.toMatchObject({ code: 'runtime_changed' });
    expect(mockFetch).toHaveBeenCalledOnce();

    status.mockResolvedValueOnce({ online: true, port: 7474, loopback_url: origin });
    await startCueMeshLiveSession(offer);
    expect(mockFetch.mock.calls.map(([url, init]) => [init.method, url])).toEqual([
      ['GET', origin + '/api/v1/live/sessions/call_original'],
      ['DELETE', origin + '/api/v1/live/sessions/call_original'],
      ['POST', origin + '/api/v1/live/sessions'],
    ]);
    const payload = JSON.parse(mockFetch.mock.lastCall![1].body);
    expect(payload.replaceExisting).toBe(false);
    expect(payload).not.toHaveProperty('previousCallId');
  });

  it('leaves a competing call alone when it wins the slot after the ownership check', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ code: 'not_found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ code: 'call_in_progress', error: 'Active call' }, 409));
    await expect(startCueMeshLiveSession({
      sdp: 'offer', sessionId: 'chat', replaceExisting: true, previousCallId: 'call_old',
    })).rejects.toMatchObject({ code: 'call_in_progress' });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch).toHaveBeenNthCalledWith(1, expect.stringMatching(/\/sessions\/call_old$/),
      expect.objectContaining({ method: 'DELETE' }));
    expect(JSON.parse(mockFetch.mock.lastCall![1].body).replaceExisting).toBe(false);
  });

  it('requires a specific call for recovery and bounds a second stalled cleanup without forcing a start', async () => {
    const offer = { sdp: 'offer', sessionId: 'chat', replaceExisting: true };
    await expect(startCueMeshLiveSession(offer)).rejects.toMatchObject({ code: 'session_unconfirmed' });
    expect(mockFetch).not.toHaveBeenCalled();
    vi.useFakeTimers();
    mockFetch.mockReturnValueOnce(new Promise(() => {}));
    const waiting = expect(startCueMeshLiveSession({ ...offer, previousCallId: 'call_old' }))
      .rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(2501);
    await waiting;
    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/sessions\/call_old$/),
      expect.objectContaining({ method: 'DELETE' }));
  });

  it('never posts an offer after cancellation during scoped cleanup', async () => {
    const controller = new AbortController();
    let complete!: () => void;
    mockFetch.mockReturnValueOnce(new Promise<Response>((resolve) => {
      complete = () => resolve(jsonResponse({}));
    }));
    const pending = startCueMeshLiveSession({
      sdp: 'offer', sessionId: 'chat', replaceExisting: true, previousCallId: 'call_old', signal: controller.signal,
    });
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledOnce());
    controller.abort();
    complete();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/sessions\/call_old$/),
      expect.objectContaining({ method: 'DELETE' }));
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

  it('releases a stalled listener lookup so a new user request can start exactly once', async () => {
    vi.useFakeTimers();
    desktopWindow();
    status.mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce({
      online: true, port: 7474, loopback_url: 'http://127.0.0.1:7474',
    });
    const timeout = expect(startCueMeshLiveSession({ sdp: 'abandoned' }))
      .rejects.toMatchObject({ code: 'runtime_unreachable' });
    await vi.advanceTimersByTimeAsync(5100);
    await timeout;
    mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'new' }));
    await startCueMeshLiveSession({ sdp: 'new' });
    expect(mockFetch).toHaveBeenCalledOnce();
    expect(JSON.parse(mockFetch.mock.calls[0][1].body).sdp).toBe('new');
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

  it('reads only execution options and the stream watermark from an authenticated call snapshot', async () => {
    desktopWindow('?cuemesh=https://voice.example.invalid');
    const origin = 'https://voice.example.invalid';
    const connection = { origin, sameAccount: () => true };
    const state = { callId: 'a/b', sessionId: 'one', model: 'model', permissionMode: 'approval', lastSeq: 13, revision: 4 };
    mockFetch.mockResolvedValueOnce(jsonResponse({ ...state, utterances: ['private'], promptPreview: 'private', recentEvents: [] }));
    expect(await getCueMeshLiveSession('a/b', connection)).toEqual(state);
    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(origin + '/api/v1/live/sessions/a%2Fb',
      expect.objectContaining({ method: 'GET', cache: 'no-store', redirect: 'error' }));
    mockFetch.mockResolvedValueOnce(jsonResponse({ ...state, callId: 'other' }));
    await expect(getCueMeshLiveSession('a/b', connection)).rejects.toMatchObject({ code: 'session_unconfirmed' });
    mockFetch.mockResolvedValueOnce(jsonResponse({ code: 'not_found' }, 404));
    await expect(getCueMeshLiveSession('a/b', connection)).rejects.toMatchObject({ status: 404 });
    expect(isLiveConnectionCurrent(connection)).toBe(true);
    connection.sameAccount = () => false;
    expect(isLiveConnectionCurrent(connection)).toBe(false);
    await expect(getCueMeshLiveSession('a/b', connection)).rejects.toMatchObject({ code: 'runtime_changed' });
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('preserves revision zero and projects only the model receipt on authenticated calls', async () => {
    const origin = 'https://voice.example.invalid';
    vi.stubGlobal('window', {
      location: { search: '?cuemesh=' + origin },
      localStorage: { getItem: (key: string) => key === 'cuemesh_token' ? 'qa-account' : null },
    });
    const owner = { callId: 'call', sessionId: 'chat', agentId: 'agent' };
    const evidence = {
      callId: owner.callId, sourceCallId: owner.callId, sessionId: owner.sessionId,
      runId: 'run', model: 'large', modelRevision: 1, reportedModel: 'large', status: 'verified',
    };
    const extra = { promptPreview: 'private', utterances: ['private'], recentEvents: ['private'],
      recovery: { text: 'private' }, token: 'private', authorization: 'private' };
    const selected = { ...owner, model: 'large', modelRevision: 1 };
    mockFetch.mockResolvedValueOnce(jsonResponse({ ...owner, ...extra, model: 'small', modelRevision: 0, sdp: 'answer' }))
      .mockResolvedValueOnce(jsonResponse({ ...selected, ...extra }))
      .mockResolvedValueOnce(jsonResponse({ ...selected, ...extra, lastSeq: 9,
        lastModelReceipt: { ...evidence, ...extra, error: 'private' } }));
    const started = await startCueMeshLiveSession({ sdp: 'offer', sessionId: 'chat', agentId: 'agent' });
    expect(started.modelRevision).toBe(0);
    const updated = await updateCueMeshLiveSession('call', { model: 'large', expectedModelRevision: 0 }, started.connection);
    const read = await getCueMeshLiveSession('call', started.connection);
    expect(updated).toEqual(selected);
    expect(read).toEqual({ ...selected, lastSeq: 9, lastModelReceipt: evidence });
    expect(JSON.stringify([started, updated, read])).not.toMatch(/private|qa-account/);
    expect(mockFetch.mock.calls.map(([, init]) => init.method)).toEqual(['POST', 'PATCH', 'GET']);
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual({ model: 'large', expectedModelRevision: 0 });
    for (const [url, init] of mockFetch.mock.calls.slice(1)) {
      expect(url).toBe(origin + '/api/v1/live/sessions/call');
      expect(init.redirect).toBe('error');
      expect(init.headers.Authorization).toBe('Bearer qa-account');
    }
  });

  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1])('rejects invalid model revision %s before PATCH', async revision => {
    await expect(updateCueMeshLiveSession('call', { model: 'large', expectedModelRevision: revision }))
      .rejects.toMatchObject({ code: 'invalid_model_revision' });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('never treats malformed revisions or foreign run receipts as legacy', async () => {
    const owner = { callId: 'a', sessionId: 's', model: 'large', modelRevision: 1 };
    const evidence = {
      ...owner, sourceCallId: 'a', runId: 'r', reportedModel: 'large', status: 'verified',
    };
    for (const override of [
      { modelRevision: '1' }, { modelRevision: null }, { modelRevision: -1 },
      { lastModelReceipt: { ...evidence, sessionId: 'other' } },
      { lastModelReceipt: { ...evidence, modelRevision: 0 } },
      { lastModelReceipt: { ...evidence, reportedModel: { token: 'private' } } },
    ]) {
      mockFetch.mockResolvedValueOnce(jsonResponse({ ...owner, ...override }));
      await expect(getCueMeshLiveSession('a')).rejects.toMatchObject({ code: 'model_unconfirmed' });
    }
  });

  it('strips unrelated fields from runtime evidence on the admitted event stream', async () => {
    vi.useFakeTimers();
    const receipt = {
      callId: 'call', sessionId: 'session', runId: 'run', sourceCallId: 'call', model: 'large',
      reportedModel: 'small', modelRevision: 2, status: 'mismatch',
    };
    const stream = 'id: 1\nevent: live.run.model\ndata: ' +
      JSON.stringify({ ...receipt, token: 'private', error: 'private', promptPreview: 'private' }) +
      '\n\nid: 2\nevent: live.closed\ndata: {}\n\n';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(stream)));
    const receive = vi.fn();
    const unsubscribe = subscribeCueMeshLiveEvents('call', receive);
    await vi.advanceTimersByTimeAsync(0);
    unsubscribe();
    expect(receive.mock.calls[0][0]).toEqual({ seq: 1, event: 'live.run.model', data: receipt });
    expect(JSON.stringify(receive.mock.calls)).not.toContain('private');
  });

  it('rejects foreign ordinary conversation receipts without hanging up their owner', async () => {
    desktopWindow('?cuemesh=https://voice.example.invalid');
    for (const change of [{ callId: '../other' }, { sessionId: 'other' }, { agentId: 'other' }, { sdp: '' }, { dccTarget: {} }]) {
      mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'call', sessionId: 's', agentId: 'a', sdp: 'answer', ...change }));
      await expect(startCueMeshLiveSession({ sessionId: 's', agentId: 'a', sdp: 'offer' }))
        .rejects.toMatchObject({ code: 'session_unconfirmed' });
    }
    expect(mockFetch).toHaveBeenCalledTimes(5);
  });

  it('cancels an offer still preparing the local listener before POST', async () => {
    desktopWindow();
    const controller = new AbortController();
    status.mockImplementationOnce(async () => {
      controller.abort();
      return { online: true, port: 7474, loopback_url: 'http://127.0.0.1:7474' };
    });
    await expect(startCueMeshLiveSession({ sdp: 'offer', signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('sends only the changed model and refuses another call’s PATCH receipt', async () => {
    const state = { callId: 'call', sessionId: 'session', model: 'fresh' };
    mockFetch.mockResolvedValueOnce(jsonResponse(state))
      .mockResolvedValueOnce(jsonResponse({ ...state, callId: 'other' }));
    await expect(updateCueMeshLiveSession('call', { model: 'fresh' })).resolves.toEqual(state);
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ model: 'fresh' });
    await expect(updateCueMeshLiveSession('call', { model: 'fresh' })).rejects.toMatchObject({ code: 'session_unconfirmed' });
  });

  it('does not confuse a failed cleanup with an expired session', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({}, 410)).mockResolvedValueOnce(jsonResponse({}, 503));
    await expect(deleteCueMeshLiveSession('owned')).resolves.toBeUndefined();
    await expect(deleteCueMeshLiveSession('owned')).rejects.toMatchObject({ status: 503 });
  });

  it('refreshes on stream resume, rejects a foreign closure and expires a silent stream', async () => {
    vi.useFakeTimers();
    const onError = vi.fn(), onResume = vi.fn(), received = vi.fn();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const wire = vi.fn().mockResolvedValueOnce(new Response(''))
      .mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { stream = controller; } })));
    vi.stubGlobal('fetch', wire);
    const unsubscribe = subscribeCueMeshLiveEvents('mine', received, { onError, onResume });
    await vi.advanceTimersByTimeAsync(1000);
    expect(onResume).toHaveBeenCalledOnce();
    stream.enqueue(new TextEncoder().encode('id: 1\nevent: live.closed\ndata: {"callId":"other"}\n\n'));
    await vi.advanceTimersByTimeAsync(30000);
    stream.enqueue(new TextEncoder().encode(': keep-alive\n\n'));
    await vi.advanceTimersByTimeAsync(30000);
    expect(onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(16000);
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'stream_timeout' }));
    expect(received).not.toHaveBeenCalled();
    expect(wire.mock.lastCall?.[1].signal.aborted).toBe(true);
    stream.close();
    unsubscribe();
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

  it.each([['auto', 'workspace-write'], ['plan', 'read-only'], [undefined, 'read-only']])(
    'sends an explicit bounded voice permission for %s', async (permissionMode, expected) => {
      mockFetch.mockResolvedValueOnce(jsonResponse({ callId: 'voice' }));
      await startCueMeshLiveSession({ sdp: 'offer', permissionMode });
      const body = JSON.parse(mockFetch.mock.lastCall![1].body);
      expect(body.permissionMode).toBe(expected);
      expect(body).not.toHaveProperty('approval');
      expect(body).not.toHaveProperty('voice_max_risk');
    },
  );

  it.each(['approval', 'default', 'danger-full-access', 'bypassPermissions', 'unknown', ''])(
    'rejects ambiguous or unsafe %s on every live write', async permissionMode => {
      const code = permissionMode === 'approval' || permissionMode === 'default' ? 'unsupported' : 'unsafe';
      await expect(startCueMeshLiveSession({ sdp: 'offer', permissionMode })).rejects.toMatchObject({ code });
      await expect(updateCueMeshLiveSession('call', { permissionMode })).rejects.toMatchObject({ code: 'unsafe' });
      await expect(postCueMeshLiveUtterance('call', {
        text: 'fixture', utteranceId: 'one', permissionMode,
      })).rejects.toMatchObject({ code: 'unsafe' });
      expect(mockFetch).not.toHaveBeenCalled();
    },
  );

  it.each(['auto', 'workspace-write', null])('blocks a live reset or unverified widening (%s)', async permissionMode => {
    await expect(updateCueMeshLiveSession('call', { permissionMode })).rejects.toMatchObject({ code: 'unsafe' });
    await expect(postCueMeshLiveUtterance('call', {
      text: 'fixture', utteranceId: 'one', permissionMode,
    })).rejects.toMatchObject({ code: 'unsafe' });
    expect(mockFetch).not.toHaveBeenCalled();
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
      permissionMode: 'workspace-write',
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
      permissionMode: 'workspace-write',
    });
  });

  it.each([
    [true, true],
    [false, false],
    [undefined, undefined],
    ['true', false],
  ])('preserves strict boolean voiceModelVerified=%j from start receipt as %j', async (raw, expected) => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        callId: 'call_v',
        sessionId: 'ses_v',
        agentId: 'voxy-lead',
        provider: 'openai',
        voice: 'coral',
        voiceModel: 'gpt-realtime-mini',
        ...(raw !== undefined && { voiceModelVerified: raw }),
        sdp: 'v=0\r\nanswer',
        eventsUrl: '/api/v1/live/sessions/call_v/events',
      }),
    );

    const started = await startCueMeshLiveSession({
      sdp: 'v=0\r\noffer',
      sessionId: 'ses_v',
      agentId: 'voxy-lead',
      voice: 'coral',
      voiceModel: 'gpt-realtime-mini',
      permissionMode: 'read-only',
    });

    expect(started.voiceModelVerified).toBe(expected);
  });

  it('forwards an explicit liveVideo binding without inferring capability', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({
      callId: 'call_video',
      sessionId: 'ses_video',
      provider: 'local-webrtc',
      voice: 'juniper',
      sdp: 'v=0\r\nanswer',
      eventsUrl: '/api/v1/live/sessions/call_video/events',
      liveVideo: {
        version: 1,
        mode: 'webrtc_video',
        codec: 'H264',
        shareId: 'share_window_1',
        generation: 1,
        callId: 'call_video',
        provider: 'local-webrtc',
        transport: 'webrtc',
        state: 'active',
        direction: 'recvonly',
      },
    }));

    await startCueMeshLiveSession({
      sdp: 'v=0\r\noffer',
      provider: 'local-webrtc',
      voiceModel: 'controlled-v1',
      liveVideo: {
        version: 1,
        mode: 'webrtc_video',
        codec: 'H264',
        shareId: 'share_window_1',
        generation: 1,
      },
    });

    const [, init] = mockFetch.mock.calls[0]!;
    expect(JSON.parse(String((init as RequestInit).body))).toMatchObject({
      provider: 'local-webrtc',
      voiceModel: 'controlled-v1',
      liveVideo: {
        version: 1,
        mode: 'webrtc_video',
        codec: 'H264',
        shareId: 'share_window_1',
        generation: 1,
      },
    });
  });

  it('sends stop and revoke controls through the live session PATCH route', async () => {
    desktopWindow('?cuemesh=https://voice.example.invalid');
    const controlResult = {
      callId: 'call_video',
      sessionId: 'ses_video',
      accepted: true,
      acknowledged: true,
      duplicate: false,
      generationInvalidated: true,
      ackMode: 'peer_ack',
      state: 'stopped',
      shareId: 'share_window_1',
      generation: 1,
    };
    mockFetch.mockResolvedValueOnce(jsonResponse({ liveVideo: controlResult }));

    const result = await controlCueMeshLiveVideo('call_video', {
      version: 1,
      action: 'revoke',
      shareId: 'share_window_1',
      generation: 1,
      reason: 'consent_revoked',
    }, 'https://voice.example.invalid');

    expect(result).toEqual(controlResult);
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(url).toBe('https://voice.example.invalid/api/v1/live/sessions/call_video');
    expect((init as RequestInit).method).toBe('PATCH');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      liveVideo: {
        version: 1,
        action: 'revoke',
        shareId: 'share_window_1',
        generation: 1,
        reason: 'consent_revoked',
      },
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

  it('passes sessionId into listSessionApprovals, strips forged flags, and resolves command_execution identity', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        session_id: 'ses_cmd',
        approvals: [
          {
            approval_id: 'appr_forged',
            session_id: 'ses_cmd',
            run_id: 'run_cmd',
            call_id: 'item_forged',
            title: 'Run command: echo forged',
            detail: 'cwd: /private/path',
            native_command_identified: true,
            options: [
              { id: 'accept', label: 'Allow once', kind: 'allow_once' },
              { id: 'decline', label: 'Decline', kind: 'reject_once' },
            ],
          },
          {
            approval_id: 'outer_appr_2',
            session_id: 'ses_cmd',
            run_id: 'run_cmd',
            call_id: 'item_2',
            approval_kind: 'command_execution',
            command_execution: {
              thread_id: 'thr_1',
              turn_id: 'turn_1',
              item_id: 'item_2',
              approval_id: 'retry_appr_2',
              command: 'rg TODO src/',
              identity_source: 'correlated_item',
            },
            title: 'Approve command execution',
            detail: 'cwd: /private/path',
            options: [
              { id: 'accept', label: 'Allow once', kind: 'allow_once' },
              { id: 'acceptForSession', label: 'Allow for session', kind: 'allow_always' },
              { id: 'decline', label: 'Decline', kind: 'reject_once' },
            ],
          },
        ],
      }),
    );

    const pending = await cuemeshClient.listSessionApprovals('ses_cmd');
    expect(pending[0]?.native_command_identified).toBeUndefined();
    expect(['Unidentified runtime action', '无法识别的操作']).toContain(pending[0]?.title);
    expect(pending[0]?.detail).not.toContain('/private/path');
    expect(pending[1]?.approval_id).toBe('outer_appr_2');
    expect(pending[1]?.command_execution?.approval_id).toBe('retry_appr_2');
    expect(pending[1]?.native_command_identified).toBe(true);
    expect(pending[1]?.title).toBe('Run command: rg TODO src/');
  });

  it('retries start and model PATCH once without effort on 422 unsupported_effort and prewarms best-effort', async () => {
    desktopWindow('?cuemesh=https://voice.example.invalid');
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ code: 'unsupported_effort', error: 'unsupported effort' }, 422))
      .mockResolvedValueOnce(jsonResponse({ callId: 'call_retry', sessionId: 'one', sdp: 'answer', model: 'acme/fast', effort: null }));
    const started = await startCueMeshLiveSession({
      sdp: 'offer',
      sessionId: 'one',
      model: 'acme/fast',
      effort: 'low',
    });
    expect(started.callId).toBe('call_retry');
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toMatchObject({ model: 'acme/fast', effort: 'low' });
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).not.toHaveProperty('effort');

    mockFetch.mockReset();
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ code: 'unsupported_effort', error: 'unsupported effort' }, 422))
      .mockResolvedValueOnce(jsonResponse({ callId: 'call_retry', sessionId: 'one', model: 'acme/fast', effort: null, modelRevision: 2 }));
    const patched = await updateCueMeshLiveSession('call_retry', {
      model: 'acme/fast',
      effort: 'low',
      expectedModelRevision: 1,
    });
    expect(patched?.model).toBe('acme/fast');
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).not.toHaveProperty('effort');

    // Effort-only PATCH without a model change must never silently drop the requested effort.
    mockFetch.mockReset();
    mockFetch.mockResolvedValueOnce(jsonResponse({ code: 'unsupported_effort', error: 'unsupported effort' }, 422));
    await expect(updateCueMeshLiveSession('call_retry', { effort: 'ultra' })).rejects.toMatchObject({
      code: 'unsupported_effort',
      status: 422,
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Prewarm returns true on 200 and silently degrades to false on older servers.
    mockFetch.mockReset();
    mockFetch.mockResolvedValueOnce(jsonResponse({ warmed: true }, 200));
    expect(await prewarmCueMeshLiveSession({ agentId: 'agent-1' })).toBe(true);
    mockFetch.mockResolvedValueOnce(jsonResponse({}, 404));
    expect(await prewarmCueMeshLiveSession({ agentId: 'agent-1' })).toBe(false);
  });
});
