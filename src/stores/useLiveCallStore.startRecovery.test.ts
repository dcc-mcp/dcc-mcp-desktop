import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PeerConnectionLike } from '@dcc-mcp/live-call/peer';
import {
  LiveStartRecovery, startCueMeshLiveSession, type subscribeCueMeshLiveEvents,
} from '../api/liveCallClient';
import { clearTelemetryLogs, getTelemetryLogs } from '../lib/telemetryLogger';
import { configureLiveCallTransportForTest, useLiveCallStore } from './useLiveCallStore';

const state = useLiveCallStore.getState;
const sessionId = 'qa-session';
const agentId = 'qa-agent';
const target = { app: 'fixture', instanceId: 'fixture-host', pid: 42 };
const dial = { sessionId, agentId };
const bound = { ...dial, binding: { dccTarget: target, stillCurrent: () => true, targetAvailable: () => true } };
const answer = (callId: string, extra = {}) => Response.json({ ...dial, callId, sdp: 'answer', ...extra });
const lost = () => Promise.reject(new Error('connection closed'));
const conflict = () => Response.json({ code: 'call_in_progress', error: 'Existing call (other-id)' }, { status: 409 });

function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(...replies: Array<() => Response | Promise<Response>>) {
  const current = { origin: 'http://127.0.0.1:14701', account: 'fixture-a' };
  const storage = vi.fn();
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: { get search() { return '?cuemesh=' + current.origin; } },
    localStorage: { getItem: (key: string) => key === 'cuemesh_token' ? current.account : 'off', setItem: storage },
    setInterval, clearInterval,
  }));
  const proofs: string[] = [];
  const starts: { prior: number; sdp: string; bound: boolean; fresh: boolean; forced: boolean }[] = [];
  const deletes: string[] = [];
  const tracks: ReturnType<typeof vi.fn>[] = [];
  const closes: ReturnType<typeof vi.fn>[] = [];
  const unexpected: string[] = [];
  // Record offer numbers only. Neither test diagnostics nor mock call history needs proof values.
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (init.method === 'DELETE') {
      deletes.push(path.split('/').at(-1)!);
      return Response.json({});
    }
    if (init.method !== 'POST' || !/^\/api\/v1\/live\/(dcc-)?sessions$/.test(path)) {
      unexpected.push('route');
      return conflict();
    }
    const body = JSON.parse(String(init.body));
    const { startProof, previousStartProof } = body;
    if (new URL(url).origin !== 'http://127.0.0.1:14701' || new Headers(init.headers).get('Authorization') !== 'Bearer fixture-a'
      || init.redirect !== 'error' || /[a-f0-9]{64}/.test(url + JSON.stringify(init.headers))) unexpected.push('scope');
    const fresh = typeof startProof === 'string' && /^[0-9a-f]{64}$/.test(startProof) && !proofs.includes(startProof);
    const prior = previousStartProof === undefined ? 0 : proofs.indexOf(previousStartProof) + 1 || -1;
    if (fresh) proofs.push(startProof);
    starts.push({ prior, sdp: body.sdp, bound: path.endsWith('/dcc-sessions'), fresh,
      forced: body.replaceExisting !== false || 'previousCallId' in body });
    return replies.shift()?.() ?? conflict();
  });
  const config = vi.fn(async () => null);
  const events = vi.fn<typeof subscribeCueMeshLiveEvents>(() => vi.fn());
  configureLiveCallTransportForTest({
    getLiveConfig: config,
    subscribeLiveEvents: events,
    voiceDeps: {
      getUserMedia: async () => {
        const stop = vi.fn();
        tracks.push(stop);
        return { getAudioTracks: () => [{ enabled: true, stop }] };
      },
      createPeerConnection: (): PeerConnectionLike => {
        const close = vi.fn();
        closes.push(close);
        const sdp = 'fresh-' + closes.length;
        return {
          connectionState: 'connected', iceGatheringState: 'complete', localDescription: null,
          createOffer: async () => ({ sdp }), setLocalDescription: async () => {}, setRemoteDescription: async () => {},
          createDataChannel: () => ({ readyState: 'open', send() {}, close() {}, onopen: null, onmessage: null }),
          addTrack: vi.fn(), close,
        };
      },
    },
  });
  function verify() {
    expect(unexpected).toEqual([]);
    expect(storage).not.toHaveBeenCalled();
    expect(starts.every(s => !s.forced)).toBe(true);
    const exposed = JSON.stringify([state(), getTelemetryLogs(), deletes, events.mock.calls]);
    expect(proofs.some(value => exposed.includes(value))).toBe(false);
    for (const release of [...tracks, ...closes]) expect(release).toHaveBeenCalledOnce();
  }
  return { current, starts, deletes, events, tracks, config, verify };
}

beforeEach(() => {
  vi.useFakeTimers();
  clearTelemetryLogs();
});
afterEach(async () => {
  await state().hangUp();
  useLiveCallStore.setState(useLiveCallStore.getInitialState(), true);
  configureLiveCallTransportForTest(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('recovering an ambiguous offer', () => {
  it('uses a new peer and proof on one explicit retry and forgets both candidates after admission', async () => {
    const f = fixture(lost, () => answer('second', { dccTarget: target }), () => answer('third', { dccTarget: target }));
    await state().toggleCall(bound);
    expect(state()).toMatchObject({ phase: 'error', retrySessionId: sessionId, audioStream: null });
    await Promise.all([state().retryCall(), state().retryCall(), state().toggleCall(bound)]);
    expect(state().phase).toBe('live');
    const old = f.events.mock.calls[0][1];
    old({ seq: 2, event: 'live.closed', data: { sessionId, callId: 'second', reason: 'provider_disconnected' } });
    expect(state()).toMatchObject({ phase: 'ended', retrySessionId: sessionId, audioStream: null });
    expect(getTelemetryLogs({ category: 'live-call' }).find(e => e.action === 'live.disconnect')?.meta?.reason).toBe('transport');
    await state().retryCall();
    old({ seq: 3, event: 'live.closed', data: { sessionId, callId: 'second', reason: 'replaced' } });
    expect(state().phase).toBe('live');
    expect(f.starts.map(s => s.prior)).toEqual([0, 1, 0]);
    expect(f.starts.map(s => s.sdp)).toEqual(['fresh-1', 'fresh-2', 'fresh-3']);
    expect(f.starts.every(s => s.fresh && s.bound)).toBe(true);
    await state().hangUp();
    expect(f.deletes).toEqual(['third']);
    f.verify();
  });

  it('keeps the original through offline preparation, a cleanup deadline and a legacy conflict', async () => {
    const f = fixture(lost, () => Response.json({}, { status: 503 }), conflict, () => answer('restored'));
    await state().toggleCall(dial);
    f.config.mockRejectedValueOnce(new Error('offline'));
    await state().retryCall();
    expect(f.starts).toHaveLength(1);
    for (let i = 0; i < 3; i++) await state().retryCall();
    expect(state().phase).toBe('live');
    expect(f.starts.map(s => s.prior)).toEqual([0, 1, 1, 1]);
    expect(f.deletes).toEqual([]);
    await state().hangUp();
    f.verify();
  });

  it('prefers the most recent ambiguous offer and tries an earlier candidate only after another click', async () => {
    const f = fixture(lost, lost, conflict, () => answer('recovered'));
    await state().toggleCall(dial);
    await state().retryCall();
    await state().retryCall();
    expect(f.starts.map(s => s.prior)).toEqual([0, 1, 2]);
    expect(f.deletes).toEqual([]);
    await state().retryCall();
    expect(f.starts.at(-1)?.prior).toBe(1);
    expect(f.starts.every(s => s.fresh)).toBe(true);
    await state().hangUp();
    f.verify();
  });

  it.each(['account', 'host', 'agent', 'session', 'app', 'instance', 'pid', 'route'])(
    'refuses to carry an unresolved proof across a changed %s', async change => {
      const f = fixture(lost);
      await state().toggleCall(bound);
      const next = { ...target };
      if (change === 'account') f.current.account = 'fixture-b';
      if (change === 'host') f.current.origin = 'http://127.0.0.1:14702';
      if (change === 'app') next.app = 'other';
      if (change === 'instance') next.instanceId = 'other';
      if (change === 'pid') next.pid++;
      if (change === 'session') await state().retryCall({ sessionId: 'other' });
      else if (change === 'route') await state().toggleCall(dial);
      else await state().toggleCall({ ...bound, agentId: change === 'agent' ? 'other' : agentId,
        binding: { ...bound.binding, dccTarget: next } });
      expect(f.starts).toHaveLength(1);
      expect(f.tracks).toHaveLength(1);
      expect(f.deletes).toEqual([]);
      f.verify();
    },
  );

  it.each(['hangup', 'dismiss'])('drops the pending capability after %s', async action => {
    const f = fixture(lost, conflict);
    await state().toggleCall(dial);
    if (action === 'hangup') await state().hangUp();
    else state().dismissDisconnect();
    await state().toggleCall(dial);
    expect(f.starts.map(s => s.prior)).toEqual([0, 0]);
    expect(f.deletes).toEqual([]);
    f.verify();
  });

  it.each(['old', 'active', 'foreign'])('ignores a late %s receipt without retiring the new call', async late => {
    const delayed = deferred();
    const f = fixture(() => delayed.promise, () => answer('active'));
    const first = state().toggleCall(dial);
    await vi.advanceTimersByTimeAsync(45010);
    await first;
    await state().retryCall();
    expect(f.starts.map(s => s.prior)).toEqual([0, 1]);
    delayed.resolve(answer(late, late === 'foreign' ? { sessionId: 'other' } : {}));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.deletes).toEqual(late === 'old' ? ['old'] : []);
    expect(state().phase).toBe('live');
    expect(f.tracks[1]).not.toHaveBeenCalled();
    await state().hangUp();
    f.verify();
  });

  it('ignores a late 409 after a second lost answer', async () => {
    const delayed = deferred();
    const f = fixture(() => delayed.promise, lost, () => answer('current'));
    const first = state().toggleCall(dial);
    await vi.advanceTimersByTimeAsync(45010);
    await first;
    await state().retryCall();
    delayed.resolve(conflict());
    await vi.advanceTimersByTimeAsync(0);
    await state().retryCall();
    expect(f.starts.map(s => s.prior)).toEqual([0, 1, 2]);
    expect(state().phase).toBe('live');
    await state().hangUp();
    f.verify();
  });

  it('forgets a cancelled start and disposes only its late call ID', async () => {
    const delayed = deferred();
    const f = fixture(() => delayed.promise, () => answer('current'));
    const first = state().toggleCall(dial);
    await vi.advanceTimersByTimeAsync(0);
    await state().hangUp();
    await first;
    await state().toggleCall(dial);
    delayed.resolve(answer('abandoned'));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.starts.map(s => s.prior)).toEqual([0, 0]);
    expect(f.deletes).toEqual(['abandoned']);
    expect(state().phase).toBe('live');
    await state().hangUp();
    f.verify();
  });

  it.each([
    ['provider_disconnected', 'transport'], ['provider_closed', 'remote'], ['session_expired', 'expired'],
    ['replaced', 'replaced'], ['client_hangup', 'remote'],
  ])('handles only the current provider closure %s and releases media once', async (reason, expected) => {
    const f = fixture(() => answer('current'));
    await state().toggleCall(dial);
    const notify = f.events.mock.calls[0][1];
    notify({ event: 'live.closed', seq: 1, data: { callId: 'foreign', sessionId, reason } });
    notify({ event: 'live.closed', seq: 2, data: { callId: 'current', sessionId: 'elsewhere', reason } });
    expect(state().phase).toBe('live');
    notify({ event: 'live.closed', seq: 3, data: { callId: 'current', sessionId, reason } });
    expect(state()).toMatchObject({ phase: 'ended', audioStream: null, activeSessionId: null });
    const end = getTelemetryLogs({ category: 'live-call' }).filter(e => e.action === 'live.disconnect');
    expect(end.map(e => e.meta?.reason)).toEqual([expected]);
    expect(f.deletes).toHaveLength(0);
    f.verify();
  });

  it('keeps implicit conversation creation free of both fields', async () => {
    const f = fixture(() => answer('implicit'));
    await startCueMeshLiveSession({ sdp: 'new', recovery: new LiveStartRecovery() });
    expect(f.starts).toEqual([{ sdp: 'new', prior: 0, fresh: false, forced: false, bound: false }]);
    f.verify();
  });

  it('keeps an explicit null effort receipt on POST fallback without restoring the rejected effort', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      if (bodies.length === 1) {
        return Response.json({ code: 'unsupported_effort', error: 'unsupported effort' }, { status: 422 });
      }
      return Response.json({ ...dial, callId: 'accepted-null', sdp: 'answer', model: body.model, effort: null });
    });
    vi.stubGlobal('fetch', fetchMock);
    const config = vi.fn(async () => ({
      approval: { mode: 'ui' as const, voice_max_risk: 'none' as const, always_ui: [] },
      execution_model: 'acme/fast',
      execution_effort: 'xhigh',
    }));
    const events = vi.fn<typeof subscribeCueMeshLiveEvents>(() => vi.fn());
    const stop = vi.fn(), close = vi.fn();
    configureLiveCallTransportForTest({
      getLiveConfig: config,
      subscribeLiveEvents: events,
      voiceDeps: {
        getUserMedia: async () => ({ getAudioTracks: () => [{ enabled: true, stop }] }),
        createPeerConnection: (): PeerConnectionLike => ({
          connectionState: 'connected', iceGatheringState: 'complete', localDescription: null,
          createOffer: async () => ({ sdp: 'offer' }), setLocalDescription: async () => {},
          setRemoteDescription: async () => {},
          createDataChannel: () => ({ readyState: 'open', send() {}, close() {}, onopen: null, onmessage: null }),
          addTrack: vi.fn(), close,
        }),
      },
    });
    await state().toggleCall({ ...dial, model: 'acme/fast', effort: 'xhigh' });
    expect(state()).toMatchObject({
      phase: 'live', activeModel: 'acme/fast', activeEffort: null,
    });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ model: 'acme/fast', effort: 'xhigh' });
    expect(bodies[1]).not.toHaveProperty('effort');
    await state().hangUp();
    expect(fetchMock.mock.calls.some(call => call[1].method === 'DELETE')).toBe(true);
    expect(stop).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });
});
