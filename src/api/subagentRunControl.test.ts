import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindSubagentConnection, cancelSubagentRun, inspectSubagent, listSessionSubagents, sendSubagentFollowup } from './cuemeshNextClient';

const send = vi.hoisted(() => vi.fn());
vi.mock('./tauriLoopbackFetch', () => ({ loopbackAwareFetch: send }));

const origin = 'http://127.0.0.1:19420';
const parent = 'parent';
const child = { agent_id: 'camera', session_id: 'camera-session', run_id: 'camera-run' };
const record = { id: child.run_id, session_id: child.session_id, agent_id: child.agent_id, source: 'subagent' };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

let endpoint: string;
let bearer: string;
beforeEach(() => {
  endpoint = origin;
  bearer = 'fixture-one';
  vi.stubGlobal('window', {
    location: new URL(origin),
    localStorage: { getItem: (key: string) =>
      key === 'cuemesh_base_url' ? endpoint : key === 'cuemesh_token' ? bearer : null },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  send.mockReset();
});

describe('split-pane task cancellation', () => {
  it('keeps roster loading asynchronous when the workbench origin is unavailable', async () => {
    vi.stubGlobal('window', {});
    await expect(listSessionSubagents(parent)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it('stops exactly the displayed run and preserves an asynchronous receipt', async () => {
    send.mockResolvedValueOnce(reply({ ...record, status: 'running' }))
      .mockResolvedValueOnce(reply({ ...record, status: 'cancel_requested' }));
    const receipt = await cancelSubagentRun(child, bindSubagentConnection());
    expect(receipt.status).toBe('cancel_requested');
    expect(send.mock.calls.map(([url, options]) =>
      [url, options.method || 'GET', options.redirect, options.headers.Authorization],
    )).toEqual([
      [origin + '/api/v1/runs/camera-run', 'GET', 'error', 'Bearer fixture-one'],
      [origin + '/api/v1/runs/camera-run/cancel', 'POST', 'error', 'Bearer fixture-one'],
    ]);
  });

  it('confirms cancellation of a queued turn without cancelling its session', async () => {
    send.mockResolvedValueOnce(reply({ ...record, status: 'queued' }))
      .mockResolvedValueOnce(reply({ ...record, status: 'cancelled' }));
    const result = await cancelSubagentRun(child, bindSubagentConnection());
    expect(result.status).toBe('cancelled');
    expect(send).toHaveBeenLastCalledWith(
      origin + '/api/v1/runs/camera-run/cancel', expect.objectContaining({ method: 'POST' }),
    );
  });

  it.each(['completed', 'cancelled', 'failed', 'cancel_requested'])(
    'never posts to a run already marked %s', async (status) => {
      send.mockResolvedValueOnce(reply({ ...record, status }));
      expect((await cancelSubagentRun(child, bindSubagentConnection())).status).toBe(status);
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { id: 'replacement' }, { id: null }, { session_id: 'sibling' },
    { session_id: undefined }, { agent_id: 'mesh' }, { status: 'mystery' }, { source: 'voice' },
  ])('refuses mismatched or incomplete run evidence %o before writing', async (change) => {
    send.mockResolvedValueOnce(reply({ ...record, status: 'running', ...change }));
    await expect(cancelSubagentRun(child, bindSubagentConnection())).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each(['', ' ', '.', '..'])('rejects an unsafe run identity %j locally', async (run_id) => {
    await expect(cancelSubagentRun({ ...child, run_id }, bindSubagentConnection())).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['endpoint', 'account'])('rejects an old pane after changing %s', async (change) => {
    const current = bindSubagentConnection();
    if (change === 'endpoint') endpoint += '/r/other';
    else bearer = 'fixture-two';
    await expect(cancelSubagentRun(child, current)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects an account change while reading the target', async () => {
    send.mockImplementationOnce(async () => {
      bearer = 'fixture-two';
      return reply({ ...record, status: 'running' });
    });
    await expect(cancelSubagentRun(child, bindSubagentConnection())).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not convert a queue withdrawal into a running task stop', async () => {
    send.mockResolvedValueOnce(reply({ ...record, status: 'running' }));
    await expect(cancelSubagentRun({ ...child, status: 'queued' }, bindSubagentConnection())).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('recognizes the child nested in the managed follow-up receipt', async () => {
    send.mockResolvedValueOnce(reply({ parent_session_id: parent, subagent: child, run_id: child.run_id }));
    expect(await sendSubagentFollowup(parent, child.session_id, { message: 'check camera' }))
      .toMatchObject({ session_id: child.session_id, run_id: child.run_id });
  });

  it('rejects a mismatched follow-up without sending another prompt', async () => {
    send.mockResolvedValueOnce(reply({ parent_session_id: parent, subagent: child, run_id: 'wrong' }));
    await expect(sendSubagentFollowup(parent, child.session_id, { message: 'check camera' })).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ...record, status: 'running' }, { ...record, id: 'newer', status: 'cancelled' },
    { ...record, session_id: 'sibling', status: 'cancelled' },
    { cancelled: true, status: 'cancelled' }, null,
  ])('does not retry an ambiguous cancellation receipt %o', async (bad) => {
    send.mockResolvedValueOnce(reply({ ...record, status: 'running' })).mockResolvedValueOnce(reply(bad));
    await expect(cancelSubagentRun(child, bindSubagentConnection())).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('never falls back to stopping the whole child when the response is lost', async () => {
    send.mockResolvedValueOnce(reply({ ...record, status: 'running' }))
      .mockRejectedValueOnce(new Error('connection lost'));
    await expect(cancelSubagentRun(child, bindSubagentConnection())).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.every(([url]) => !url.includes('/subagents/'))).toBe(true);
  });

  it.each([
    { parent_session_id: 'other', subagent: child },
    { parent_session_id: parent, subagent: { ...child, session_id: 'other' } },
  ])('rejects an inspection from a different session', async (wrong) => {
    send.mockResolvedValueOnce(reply({ ...wrong, messages: [] }));
    await expect(inspectSubagent(parent, child.session_id)).rejects.toThrow();
  });
});
