import { afterEach, describe, expect, it, vi } from 'vitest';
import { CueMeshClient } from './cuemeshClient';
import { isLocalSessionReview, isRunReviewConflict, reviewRunIds, RunReviewRequired, SessionReviewBusy } from './runReview';
import * as host from './workbenchCommands';

const session = { id: 'qa-session', agent_id: 'lead' };
const snapshot = (ids: string[]) => ({ session, unresolved_run_ids: ids, needs_reconciliation: ids.length > 0 });
const endpoint = 'http://127.0.0.1:7474';
const base = endpoint + '/api/v1/sessions/' + session.id;
const client = () => new CueMeshClient(endpoint, endpoint);
const confirm = (api: CueMeshClient, current = () => true) =>
  api.confirmRunReview(session.id, session.agent_id, 'run-one', current);
const ack = { session_id: session.id, run_id: 'run-one', resolution: 'verified_safe_to_continue' };
const managed = {
  mode: 'inproc', online: true, token_required: false, lan_enabled: false, web_bundle_hosted: true,
  port: 7474, bind: '127.0.0.1:7474', loopback_url: endpoint, version: '0.17.0', home_dir: '',
};
const interrupted = {
  ...snapshot(['run-one']), active_tasks: [], pending_approval_ids: [],
  truncated: { active_tasks: false, pending_approval_ids: false, unresolved_run_ids: false },
};
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('interrupted session review', () => {
  const owner = {
    product: 'CueMesh', status: 'running', mode: 'local', pid: 41, owner_pid: 41,
    instance_id: 'desktop', owner_authenticated: true, bind: '127.0.0.1:7474',
  };
  const localAck = { ok: true, session_id: session.id, run_id: 'run-one', acknowledged_runs: 1 };

  it('reviews the displayed interruption from the embedded desktop page without Tauri IPC', async () => {
    vi.spyOn(host, 'getCueMeshHostStatus').mockResolvedValue(null);
    vi.stubGlobal('window', { location: { origin: endpoint } });
    const request = vi.fn().mockResolvedValueOnce(Response.json(owner))
      .mockResolvedValueOnce(Response.json(interrupted)).mockResolvedValueOnce(Response.json(localAck))
      .mockResolvedValueOnce(Response.json(snapshot([])));
    vi.stubGlobal('fetch', request);
    expect(await confirm(client())).toEqual([]);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      endpoint + '/api/v1/daemon/status', base + '/resume', base + '/reconcile', base + '/resume',
    ]);
    expect(JSON.parse(request.mock.calls[2][1].body).run_id).toBe('run-one');
  });

  it('never treats a remote listener or a different owner as the embedded desktop', async () => {
    vi.spyOn(host, 'getCueMeshHostStatus').mockResolvedValue(null);
    vi.stubGlobal('window', { location: { origin: endpoint } });
    for (const patch of [{ bind: '0.0.0.0:7474' }, { mode: 'remote' }, { owner_authenticated: false },
      { owner_pid: 40 }, { instance_id: '' }, { status: 'draining' }]) {
      const request = vi.fn().mockResolvedValueOnce(Response.json({ ...owner, ...patch }))
        .mockResolvedValueOnce(Response.json(interrupted)).mockResolvedValueOnce(Response.json({}, { status: 401 }));
      vi.stubGlobal('fetch', request);
      await expect(confirm(client())).rejects.toThrow();
      expect(request.mock.calls.map(([url]) => url)).toEqual([
        endpoint + '/api/v1/daemon/status', base + '/resume', base + '/reconciliations/run-one',
      ]);
    }
  });

  it('rejects a local receipt naming another run and never sends a second write', async () => {
    vi.spyOn(host, 'getCueMeshHostStatus').mockResolvedValue(managed);
    const request = vi.fn().mockResolvedValueOnce(Response.json(interrupted))
      .mockResolvedValueOnce(Response.json({ ...localAck, run_id: 'other' }));
    vi.stubGlobal('fetch', request);
    await expect(confirm(client())).rejects.toThrow('Unconfirmed review receipt');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('scopes the Desktop recovery operation to its own in-process listener', () => {
    expect(isLocalSessionReview(managed, endpoint)).toBe(true);
    expect(isLocalSessionReview(managed, 'http://localhost:7474')).toBe(false);
    expect(isLocalSessionReview(null, endpoint)).toBe(false);
    for (const patch of [{ mode: 'external' }, { lan_enabled: true }, { token_required: true },
      { online: false }, { port: 0 }, { port: 65536 }, { port: 7475 }, { bind: '0.0.0.0:7474' }]) {
      expect(isLocalSessionReview({ ...managed, ...patch }, endpoint)).toBe(false);
    }
  });

  it('confirms a single interrupted local run only when the entire session scope agrees', async () => {
    vi.spyOn(host, 'getCueMeshHostStatus').mockResolvedValue(managed);
    const request = vi.fn().mockResolvedValueOnce(Response.json(interrupted))
      .mockResolvedValueOnce(Response.json({ session_id: session.id, ok: true, acknowledged_runs: 1 }))
      .mockResolvedValueOnce(Response.json(snapshot([])));
    vi.stubGlobal('fetch', request);
    expect(await confirm(client())).toEqual([]);
    expect(request.mock.calls.map(([url, options]) => [options.method, url])).toEqual([
      ['GET', base + '/resume'], ['POST', base + '/reconcile'], ['GET', base + '/resume'],
    ]);
    expect(request.mock.calls.every(([, options]) => options.redirect === 'error')).toBe(true);
  });

  it('refuses a local session-wide acknowledgement for a partial, busy or multiple-run snapshot', async () => {
    vi.spyOn(host, 'getCueMeshHostStatus').mockResolvedValue(managed);
    for (const patch of [{ active_tasks: [{}] }, { pending_approval_ids: ['other'] }, { active_tasks: null },
      { unresolved_run_ids: ['run-one', 'run-two'] }, { truncated: { unresolved_run_ids: true } },
      { truncated: { ...interrupted.truncated, pending_approval_ids: true } },
      { truncated: { ...interrupted.truncated, active_tasks: true } }]) {
      const request = vi.fn().mockResolvedValueOnce(Response.json({ ...interrupted, ...patch }));
      vi.stubGlobal('fetch', request);
      await expect(confirm(client())).rejects.toBeInstanceOf(SessionReviewBusy);
      expect(request).toHaveBeenCalledOnce();
    }
  });

  it('never falls back across authorization boundaries or accepts an incorrect session count', async () => {
    const state = vi.spyOn(host, 'getCueMeshHostStatus');
    for (const candidate of [managed, null]) {
      state.mockResolvedValue(candidate);
      const request = vi.fn().mockResolvedValueOnce(Response.json(interrupted))
        .mockResolvedValueOnce(Response.json({ error: 'no' }, { status: 401 }));
      vi.stubGlobal('fetch', request);
      await expect(confirm(client())).rejects.toThrow('HTTP 401');
      expect(request).toHaveBeenCalledTimes(2);
    }
    state.mockResolvedValue(managed);
    const request = vi.fn().mockResolvedValueOnce(Response.json(interrupted))
      .mockResolvedValueOnce(Response.json({ session_id: session.id, ok: true, acknowledged_runs: 2 }));
    vi.stubGlobal('fetch', request);
    await expect(confirm(client())).rejects.toThrow('Unconfirmed review');
  });

  it('uses only run admission conflicts, never unrelated response text', async () => {
    const route = '/api/v1/personal/lead/runs';
    const err = { error: 'conflict: session has an unconfirmed prompt outcome; reconcile before submitting new work' };
    for (const payload of [err, { needs_reconciliation: true }, { reason: 'needs_reconciliation' }]) {
      expect(isRunReviewConflict(409, 'POST', route, payload)).toBe(true);
    }
    for (const [status, method, path] of [[403, 'POST', route], [409, 'GET', route],
      [409, 'POST', route + '/other']] as const) expect(isRunReviewConflict(status, method, path, err)).toBe(false);
    expect(isRunReviewConflict(409, 'POST', route, null)).toBe(false);
    expect(isRunReviewConflict(409, 'POST', route, { error: 'another conflict' })).toBe(false);
    const request = vi.fn().mockResolvedValueOnce(Response.json(err, { status: 409 }));
    vi.stubGlobal('fetch', request);
    await expect(client().startPersonalRun({ agentId: 'lead', content: 'QA' })).rejects.toBeInstanceOf(RunReviewRequired);
    expect(request).toHaveBeenCalledOnce();
  });

  it('requires a reply for the same session, agent and actual outstanding IDs', () => {
    const read = (value: unknown) => reviewRunIds(value as ReturnType<typeof snapshot>, session.id, session.agent_id);
    expect(read(snapshot([]))).toEqual([]);
    expect(read(snapshot(['x', 'y']))).toEqual(['x', 'y']);
    for (const bad of [null, {}, { ...snapshot([]), session: { ...session, id: 'other' } },
      { ...snapshot([]), session: { ...session, agent_id: 'other' } },
      { ...snapshot([]), truncated: { unresolved_run_ids: true } },
      { ...snapshot([]), needs_reconciliation: true }, { session, unresolved_run_ids: null },
      snapshot(['x', 'x']), snapshot(['../x']), snapshot(['']), snapshot(['x'.repeat(161)])]) {
      expect(() => read(bad)).toThrow('Unconfirmed session review');
    }
  });

  it('acknowledges exactly the reviewed run and verifies the remaining list', async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json(snapshot(['run-one', 'run-two'])))
      .mockResolvedValueOnce(Response.json(ack)).mockResolvedValueOnce(Response.json(snapshot(['run-two'])));
    vi.stubGlobal('fetch', request);
    expect(await confirm(client())).toEqual(['run-two']);
    expect(request.mock.calls.map(([url, options]) => [options.method, url])).toEqual([
      ['GET', base + '/resume'], ['POST', base + '/reconciliations/run-one'], ['GET', base + '/resume'],
    ]);
    expect(JSON.parse(request.mock.calls[1][1].body)).toMatchObject({ resolution: ack.resolution });
  });

  it('refuses to write after a different client has reviewed this run or the owner changes', async () => {
    const api = client();
    const request = vi.fn().mockResolvedValueOnce(Response.json(snapshot(['other'])))
      .mockImplementationOnce(async () => {
        api.setEndpoint('http://localhost:7400');
        return Response.json(snapshot(['run-one']));
      });
    vi.stubGlobal('fetch', request);
    await expect(confirm(api, () => false)).rejects.toThrow('Session changed');
    expect(await confirm(api)).toEqual(['other']);
    await expect(confirm(api)).rejects.toThrow('Session changed');
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.every(([, options]) => options.method === 'GET')).toBe(true);
  });

  it('does not accept an unrelated receipt, a missing acknowledgement or a stale readback', async () => {
    for (const receipt of [null, { ...ack, session_id: 'other' }, { ...ack, run_id: 'other' },
      { ...ack, resolution: 'other' }, ack]) {
      const request = vi.fn().mockResolvedValueOnce(Response.json(snapshot(['run-one'])))
        .mockResolvedValueOnce(Response.json(receipt)).mockResolvedValueOnce(Response.json(snapshot(['run-one'])));
      vi.stubGlobal('fetch', request);
      await expect(confirm(client())).rejects.toThrow('Unconfirmed review');
      expect(request.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
    }
  });
});
