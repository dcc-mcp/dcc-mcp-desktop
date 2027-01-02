import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';

const invokeMock = vi.fn();
const proofMock = vi.fn();
const proof = ({ request }: { request: { origin: string; operation: string } }) =>
  Promise.resolve({ ...request, verified: true });

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (command: string, ...args: unknown[]) => command === 'verify_dcc_setup_host'
    ? proofMock(...args) : invokeMock(command, ...args),
}));

vi.mock('./tauriLoopbackFetch', () => ({
  loopbackAwareFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

import { CueMeshClient } from './cuemeshClient';
import * as commands from './workbenchCommands';

const origin = 'http://127.0.0.1:7474';
const host = {
  online: true, mode: 'inproc', bind: '127.0.0.1:7474', loopback_url: origin, port: 7474,
  lan_enabled: false, token_required: false, web_bundle_hosted: true, version: '0.17.0', home_dir: '',
};
const local = () => new CueMeshClient(origin, origin);
const studio = () => new CueMeshClient(origin, 'http://127.0.0.1:17475');

describe('personal schedule revisions', () => {
  const schedule = {
    id: 'daily', name: 'Daily report', prompt: 'Review render receipts', target_dcc: 'fixture',
    schedule_expr: '0 9 * * *', enabled: true, revision: 3,
  };
  const result = {
    ok: true, session_id: 'personal_artist', run_id: 'render-run',
    schedules: [{ ...schedule, last_run_id: 'render-run' }],
  };
  const mock = (row: object = schedule) => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ schedules: [row] }));
    vi.stubGlobal('fetch', request);
    return request;
  };
  afterEach(() => vi.unstubAllGlobals());

  it.each([schedule, { ...schedule, prompt: '[Target DCC: fixture]\nDraft', target_dcc: null }])(
    'preserves the wire prompt and target while pausing and resuming $prompt', async row => {
      const request = mock(row);
      const client = studio();
      const [job] = await client.listAutomations('artist');
      expect(job.source).toMatchObject({ kind: 'cuemesh', revision: 3 });
      request.mockResolvedValueOnce(Response.json({ ok: true, schedules: [{ ...row, enabled: false, revision: 4 }] }))
        .mockResolvedValueOnce(Response.json({ ok: true, schedules: [{ ...row, revision: 5 }] }));
      const [paused] = await client.toggleAutomation(job, false);
      const [resumed] = await client.toggleAutomation(paused, true);
      expect(resumed.source).toMatchObject({ revision: 5 });
      expect(request.mock.calls.slice(1).map(([, init]) => JSON.parse(String(init?.body)))).toEqual(
        [false, true].map((enabled, index) => ({
          id: row.id, name: row.name, prompt: row.prompt, schedule_expr: row.schedule_expr,
          target_dcc: row.target_dcc, expected_revision: 3 + index, enabled,
        })),
      );
    },
  );

  it('accepts only the session and run from the requested schedule revision', async () => {
    const request = mock();
    const client = studio();
    const [job] = await client.listAutomations('artist');
    request.mockResolvedValueOnce(Response.json(result));
    expect((await client.runAutomationNow(job)).triggered).toEqual({
      automationId: 'daily', sessionId: 'personal_artist', runId: 'render-run',
    });
    expect(request).toHaveBeenLastCalledWith(origin + '/api/v1/personal/artist/schedules/daily/run',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ expected_revision: 3 }) }));
  });

  it.each([undefined, null, 0, -1, '3', 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'refuses an unverified revision %s without writing', async revision => {
      const request = mock({ ...schedule, revision });
      const client = studio();
      const [job] = await client.listAutomations('artist');
      await expect(client.runAutomationNow(job)).rejects.toThrow('Unverified schedule');
      await expect(client.toggleAutomation(job, false)).rejects.toThrow('Unverified schedule');
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it.each([401, 403, 404, 409, 500])('never retries a bound action through Studio on HTTP %i', async status => {
    const request = mock();
    const client = studio();
    const [job] = await client.listAutomations('artist');
    request.mockImplementation(async () => Response.json({ revision: 4 }, { status }));
    await expect(client.runAutomationNow(job)).rejects.toThrow(`CueMesh HTTP ${status}`);
    await expect(client.toggleAutomation(job, false)).rejects.toThrow(`CueMesh HTTP ${status}`);
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls.every(([url]) => String(url).startsWith(origin + '/api/v1/personal/artist/'))).toBe(true);
  });

  it.each([
    { session_id: 'personal_other' }, { run_id: '' }, { schedules: [] },
    { schedules: [{ ...result.schedules[0], revision: 4 }] },
    { schedules: [{ ...result.schedules[0], last_run_id: 'other' }] },
  ])('leaves mismatched admission evidence unconfirmed (%j)', async patch => {
    const request = mock();
    const client = local();
    const [job] = await client.listAutomations('artist');
    request.mockResolvedValueOnce(Response.json({ ...result, ...patch }));
    await expect(client.runAutomationNow(job)).rejects.toThrow('not confirmed');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('rejects a late response and the previous connection even if the job ID is identical', async () => {
    const request = mock();
    const client = studio();
    const [job] = await client.listAutomations('artist');
    request.mockResolvedValueOnce(Response.json(result));
    const pending = client.runAutomationNow(job);
    client.setEndpoint(origin, 'fixture-account');
    await expect(pending).rejects.toThrow('Schedule connection changed');
    await expect(client.toggleAutomation(job, false)).rejects.toThrow('Unverified schedule');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([[schedule, schedule], [{ ...schedule, agent_id: 'another' }], [{ ...schedule, id: '..' }]].map(
    schedules => ({ schedules }),
  ))('rejects ambiguous or out-of-scope rows (%j)', async data => {
    const request = vi.fn(async () => Response.json(data));
    vi.stubGlobal('fetch', request);
    await expect(studio().listAutomations('artist')).rejects.toThrow('Unverified schedule list');
    expect(request).toHaveBeenCalledOnce();
  });

  it('does not convert a denial into a Studio connection', async () => {
    const request = vi.fn(async () => Response.json({ error: 'CueMesh HTTP 404' }, { status: 403 }));
    vi.stubGlobal('fetch', request);
    await expect(studio().listAutomations('artist')).rejects.toThrow('CueMesh HTTP 403');
    expect(request).toHaveBeenCalledOnce();
  });

  it('keeps legacy Studio actions on the bridge that listed the job', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ automations: [{ id: 'legacy', agentId: 'artist' }] }))
      .mockResolvedValueOnce(Response.json({ automations: [] }));
    vi.stubGlobal('fetch', request);
    const client = studio();
    const [job] = await client.listAutomations('artist');
    await expect(client.toggleAutomation(job, false)).resolves.toEqual([]);
    expect(request.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/api/v1/personal/artist/schedules', '/api/automations', '/api/automations/legacy/toggle',
    ]);
    client.setEndpoint(origin, undefined, origin);
    await expect(client.runAutomationNow(job)).rejects.toThrow('Unverified schedule');
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('does not confirm or resubmit a pause that changed the target', async () => {
    const request = mock();
    const client = studio();
    const [job] = await client.listAutomations('artist');
    request.mockResolvedValueOnce(Response.json({
      ok: true, schedules: [{ ...schedule, enabled: false, revision: 4, target_dcc: null }],
    }));
    await expect(client.toggleAutomation(job, false)).rejects.toThrow('not confirmed');
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe('CueMeshClient DCC setup fallback', () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as Record<string, unknown>).window;

  beforeEach(() => {
    invokeMock.mockReset();
    proofMock.mockReset().mockImplementation(proof);
    vi.spyOn(commands, 'getCueMeshHostStatus').mockResolvedValue(host);
    (globalThis as Record<string, unknown>).window = {
      __TAURI_INTERNALS__: {}, location: { search: '' }, localStorage: { getItem: () => null },
    };
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    (globalThis as Record<string, unknown>).window = originalWindow;
  });

  it('uses read-only native inspection without contacting a missing Studio service', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    invokeMock.mockResolvedValue({ ok: true, dccId: 'blender' });

    await expect(local().getDccSetupStatus('blender'))
      .resolves.toMatchObject({ dccId: 'blender' });
    expect(fetch).not.toHaveBeenCalled();
    expect(invokeMock).toHaveBeenCalledExactlyOnceWith('inspect_dcc_setup', { dcc: 'blender' });
    await expect(studio().getDccSetupStatus('blender')).rejects.toThrow(i18n.t('dccSetupTransport.unavailable'));
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it('keeps HTTP business errors on the HTTP path instead of invoking native fallback', async () => {
    globalThis.fetch = vi.fn(async () => (
      new Response('bridge rejected request', { status: 500 })
    )) as unknown as typeof fetch;

    await expect(new CueMeshClient('http://gateway', 'http://bridge').getDccSetupStatus('blender'))
      .rejects.toThrow(i18n.t('dccSetupTransport.statusFailed', { status: 500 }));
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('does not use an external loopback transport error to authorize native inspection', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw 'Loopback HTTP request failed: connection refused';
    }) as unknown as typeof fetch;
    await expect(studio().getDccSetupStatus('blender')).rejects.toThrow(i18n.t('dccSetupTransport.unavailable'));
    expect(proofMock).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it.each([true, false, undefined])('avoids the embedded POST and sends exactly one native request with execute=%s', async (execute) => {
    const request = { dcc: 'blender', dccPath: 'C:/Fixture Host/host.exe', ...(execute === undefined ? {} : { execute }) };
    const result = { ok: true, dccId: 'blender', executed: execute === true, command: 'synthetic plan' };
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } }));
    invokeMock.mockResolvedValue(result);

    await expect(local().installDccAdapter(request)).resolves.toEqual(result);
    expect(fetch).not.toHaveBeenCalled();
    expect(proofMock).toHaveBeenCalledExactlyOnceWith({
      request: { origin, operation: 'install-adapter' },
    });
    expect(invokeMock).toHaveBeenCalledExactlyOnceWith('install_dcc_adapter', { request });
  });

  it.each(['install', 'configure'])('never repeats the %s write when delivery is uncertain', async (action) => {
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'));
    const client = studio();
    const write = action === 'install'
      ? client.installDccAdapter({ dcc: 'blender', execute: true })
      : client.configureDccApp({ dcc: 'blender', executablePath: 'fixture.exe' });
    await expect(write).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('does not turn a structured HTTP 404 into a local change', async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json({ error: 'denied' }, { status: 404 }));
    await expect(studio().installDccAdapter({ dcc: 'blender', execute: true })).rejects.toThrow();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('inspects without saving configuration and keeps the exact configure and install inputs', async () => {
    const client = local();
    const dcc = '3dsmax';
    const setup = { ok: true, dccId: dcc };
    const request = {
      dcc, executablePath: 'C:\\Synthetic Host\\host.exe', customEndpointUrl: '', transport: 'ue_http' as const,
    };
    const install = { dcc, dccPath: 'C:\\Synthetic Host\\host.exe', execute: false };
    vi.mocked(fetch).mockImplementation(async () => new Response('', { status: 404 }));
    invokeMock.mockResolvedValueOnce(setup).mockResolvedValueOnce(setup)
      .mockResolvedValueOnce({ ...setup, executed: false, command: 'synthetic plan' });

    await expect(client.getDccSetupStatus(dcc)).resolves.toEqual(setup);
    expect(invokeMock).toHaveBeenCalledExactlyOnceWith('inspect_dcc_setup', { dcc });
    expect(proofMock).toHaveBeenCalledExactlyOnceWith({
      request: { origin, operation: 'setup-status' },
    });
    const configure = client.configureDccApp(request);
    const unchanged = { ...request };
    request.dcc = 'another-host';
    request.customEndpointUrl = 'changed';
    await expect(configure).resolves.toEqual(setup);
    expect(invokeMock).toHaveBeenNthCalledWith(2, 'configure_dcc_setup', { request: unchanged });
    const plan = client.installDccAdapter(install);
    install.execute = true;
    install.dccPath = 'changed';
    await expect(plan).resolves.toMatchObject({ executed: false });
    expect(invokeMock).toHaveBeenNthCalledWith(3, 'install_dcc_adapter', {
      request: { dcc, dccPath: unchanged.executablePath, execute: false },
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(proofMock).toHaveBeenNthCalledWith(2, {
      request: { origin, operation: 'configure-app' },
    });
    expect(invokeMock).toHaveBeenCalledTimes(3);
  });

  it('uses an external Studio API for all three operations without HEAD probes or native commands', async () => {
    vi.mocked(commands.getCueMeshHostStatus).mockResolvedValue({ ...host, mode: 'external' });
    const client = local();
    const setup = { ok: true, dccId: 'blender', configuredExecutablePath: null };
    const result = { ...setup, executed: true, outputSummary: 'complete', command: 'synthetic' };
    const request = { dcc: 'blender', customEndpointUrl: 'https://studio.invalid/fixture', transport: 'mcp' as const };
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(setup)).mockResolvedValueOnce(Response.json(setup))
      .mockResolvedValueOnce(Response.json(result));
    await expect(client.getDccSetupStatus('blender')).resolves.toEqual(setup);
    await expect(client.configureDccApp(request)).resolves.toEqual(setup);
    await expect(client.installDccAdapter({ dcc: 'blender', execute: true })).resolves.toEqual(result);
    expect(vi.mocked(fetch).mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
      [origin + '/api/dcc/setup-status?dcc=blender', 'GET', undefined],
      [origin + '/api/dcc/configure-app', 'POST', JSON.stringify(request)],
      [origin + '/api/dcc/install-adapter', 'POST', '{"dcc":"blender","execute":true}'],
    ]);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 405, 500, 502])('never converts a JSON denial (%s) into another operation', async status => {
    vi.mocked(fetch).mockImplementation(async () => Response.json({ error: 'private-rejection' }, { status }));
    const client = studio();
    for (const run of [
      () => client.getDccSetupStatus('blender'),
      () => client.configureDccApp({ dcc: 'blender', executablePath: '' }),
      () => client.installDccAdapter({ dcc: 'blender', execute: true }),
    ]) {
      await expect(run()).rejects.toThrow(expect.not.stringContaining('private-rejection'));
    }
    expect(invokeMock).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('refuses redirects, ambiguous HTTP responses and HEAD-only evidence', async () => {
    const denied = [
      new Response(null, { status: 404 }),
      new Response(null, { status: 405 }),
      new Response('denied', { status: 405 }),
      new Response(' ', { status: 404 }),
      new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST' } }),
      new Response(null, { status: 404, headers: { 'Content-Type': 'application/json' } }),
      new Response('', { status: 405, headers: { 'Content-Type': 'application/problem+json' } }),
      new Response(null, { status: 404, headers: { 'WWW-Authenticate': 'Bearer' } }),
      new Response(null, { status: 405, headers: { Location: '/signin' } }),
      new Response(null, { status: 405, headers: { 'Content-Length': '23' } }),
      new Response(null, { status: 405, headers: { 'Content-Range': 'bytes 0-0/1' } }),
      new Response(null, { status: 405, headers: { 'Retry-After': '1' } }),
      Object.defineProperty(new Response(null, { status: 405 }), 'redirected', { value: true }),
      Object.defineProperty(new Response(null, { status: 404 }), 'url', { value: 'https://other.invalid/path' }),
      new Response(null, { status: 204 }),
      new Response('not JSON', { status: 200 }),
      Response.json({ ok: false, error: 'policy denied' }),
      Response.json({ ok: true, dccId: 'blender', executed: false }),
    ];
    for (const response of denied) {
      vi.mocked(fetch).mockResolvedValueOnce(response);
      await expect(studio().installDccAdapter({ dcc: 'blender', execute: true })).rejects.toThrow();
    }
    expect(fetch).toHaveBeenCalledTimes(denied.length);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('does not replay a timed-out POST or a malformed native receipt', async () => {
    const client = local();
    for (const error of [
      'Loopback HTTP request failed: timed out',
      new DOMException('timeout', 'TimeoutError'),
      new DOMException('aborted', 'AbortError'),
      new Error('private-response'),
    ]) {
      vi.mocked(fetch).mockRejectedValueOnce(error);
      await expect(studio().installDccAdapter({ dcc: 'blender', execute: true })).rejects.toThrow(i18n.t('dccSetupTransport.unconfirmed'));
    }
    expect(invokeMock).not.toHaveBeenCalled();
    vi.mocked(fetch).mockImplementation(async () => new Response(null, { status: 405 }));
    invokeMock.mockRejectedValueOnce('private-response').mockResolvedValueOnce({ ok: true, dccId: 'blender', executed: true });
    await expect(client.installDccAdapter({ dcc: 'blender', execute: true })).rejects.toThrow(i18n.t('dccSetupTransport.unconfirmed'));
    await expect(client.installDccAdapter({ dcc: 'blender', execute: false })).rejects.toThrow(i18n.t('dccSetupTransport.planFailed'));
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('keeps browser, remote, authenticated, relay, explicit and separate bridge requests on HTTP', async () => {
    const remote = 'https://remote.invalid';
    const bridge = 'http://127.0.0.1:17475';
    const result = { ok: true, dccId: 'blender', executed: false };
    for (const client of [
      new CueMeshClient(remote, remote),
      new CueMeshClient(remote + '/r/node', remote + '/r/node'),
      new CueMeshClient(origin, bridge),
      new CueMeshClient(remote, origin),
      new CueMeshClient(origin, origin, 'synthetic-account'),
      new CueMeshClient(bridge, bridge),
    ]) {
      vi.mocked(fetch).mockResolvedValueOnce(Response.json(result)).mockResolvedValueOnce(new Response(null, { status: 405 }))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await expect(client.installDccAdapter({ dcc: 'blender' })).resolves.toEqual(result);
      expect(fetch).toHaveBeenLastCalledWith(client.getStudioBridgeUrl() + '/api/dcc/install-adapter',
        expect.objectContaining({ method: 'POST', headers: { 'Content-Type': 'application/json' } }));
      await expect(client.configureDccApp({ dcc: 'blender' })).rejects.toThrow();
      await expect(client.getDccSetupStatus('blender')).rejects.toThrow();
    }
    vi.mocked(fetch).mockImplementation(async () => new Response(null, { status: 404 }));
    window.location.search = '?cuemesh=' + encodeURIComponent(origin);
    await expect(local().installDccAdapter({ dcc: 'blender', execute: true })).rejects.toThrow();
    (globalThis as Record<string, unknown>).window = { location: { search: '' } };
    await expect(local().installDccAdapter({ dcc: 'blender', execute: true })).rejects.toThrow();
    expect(commands.getCueMeshHostStatus).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('cannot grant a local write from an unverified, external or stale listener', async () => {
    vi.mocked(fetch).mockImplementation(async () => new Response(null, { status: 405 }));
    for (const status of [
      null, { ...host, online: false }, { ...host, mode: 'external' }, { ...host, lan_enabled: true },
      { ...host, token_required: true }, { ...host, port: 9898 }, { ...host, bind: '0.0.0.0:7474' },
      { ...host, loopback_url: 'http://127.0.0.1:9898' },
    ]) {
      vi.mocked(commands.getCueMeshHostStatus).mockResolvedValue(status);
      await expect(local().installDccAdapter({ dcc: 'blender', execute: true })).rejects.toThrow();
    }
    vi.mocked(commands.getCueMeshHostStatus).mockResolvedValueOnce(host)
      .mockResolvedValueOnce({ ...host, mode: 'external' });
    await expect(local().configureDccApp({ dcc: 'blender', executablePath: '' })).rejects.toThrow();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it.each(['bridge', 'base', 'account', 'managed'])('stops if the %s changes during ownership verification', async change => {
    const client = local();
    proofMock.mockImplementationOnce(async args => {
      if (change === 'bridge') client.setEndpoint(origin, undefined, 'http://127.0.0.1:17475');
      if (change === 'account') client.setEndpoint(origin, 'synthetic-account');
      if (change === 'managed') window.location.search = '?cuemesh=' + encodeURIComponent(origin);
      if (change === 'base') {
        client.setEndpoint('https://other.invalid');
        client.setEndpoint(origin);
      }
      return proof(args);
    });
    await expect(client.installDccAdapter({ dcc: 'blender', execute: true })).rejects.toThrow(i18n.t('dccSetupTransport.changed'));
    expect(fetch).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('checks the endpoint before POST, before invoking native and after completion', async () => {
    const client = local();
    const hostCheck = vi.mocked(commands.getCueMeshHostStatus);
    const changed = async () => {
      client.setEndpoint('https://other.invalid');
      return host;
    };
    const write = () => client.configureDccApp({ dcc: 'blender', customEndpointUrl: '' });
    hostCheck.mockImplementationOnce(changed);
    await expect(write()).rejects.toThrow(i18n.t('dccSetupTransport.changed'));
    expect(fetch).not.toHaveBeenCalled();
    client.setEndpoint(origin);
    vi.mocked(fetch).mockImplementation(async () => new Response(null, { status: 405 }));
    hostCheck.mockResolvedValueOnce(host).mockImplementationOnce(changed);
    await expect(write()).rejects.toThrow(i18n.t('dccSetupTransport.changed'));
    expect(invokeMock).not.toHaveBeenCalled();
    client.setEndpoint(origin);
    invokeMock.mockImplementationOnce(async () => {
      await changed();
      return { ok: true, dccId: 'blender' };
    });
    await expect(write()).rejects.toThrow(i18n.t('dccSetupTransport.changed'));
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it('does not post to an unconfirmed or stale managed port', async () => {
    for (const snapshot of [null, { ...host, port: 9743 }, { ...host, online: false }]) {
      vi.mocked(commands.getCueMeshHostStatus).mockResolvedValueOnce(snapshot);
      await expect(local().installDccAdapter({ dcc: 'blender', execute: true })).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('never defaults a missing DCC or coerces an invalid execution flag', async () => {
    const client = local();
    await expect(client.installDccAdapter({ dcc: ' ', execute: true })).rejects.toThrow();
    await expect(client.configureDccApp({ dcc: '', customEndpointUrl: '' })).rejects.toThrow();
    await expect(client.installDccAdapter({ dcc: 'blender', execute: 'true' as unknown as boolean })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('preserves a negative Studio receipt without authorizing native execution', async () => {
    const refused = { ok: false, dccId: 'blender', executed: false, error: 'declined', outputSummary: 'declined' };
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(refused));
    await expect(studio().installDccAdapter({ dcc: 'blender', execute: true })).resolves.toMatchObject({
      ok: false, dccId: 'blender', executed: false,
    });
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

describe('CueMeshClient getSessionMeta deadline', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
  });

  it('rejects after timeoutMs even if the transport ignores AbortSignal', async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;

    const client = local();
    const pending = client.getSessionMeta('session-stalled', AbortSignal.timeout(10_000), 25);
    const assertion = expect(pending).rejects.toThrow(/timed out after 25ms/);
    await vi.advanceTimersByTimeAsync(25);
    await assertion;
  });

  it('rejects when signal aborts even if the transport ignores AbortSignal and swallows late rejection', async () => {
    let rejectTransport!: (reason?: unknown) => void;
    globalThis.fetch = vi.fn(
      () => new Promise<Response>((_, reject) => { rejectTransport = reject; }),
    ) as unknown as typeof fetch;

    const controller = new AbortController();
    const client = local();
    const pending = client.getSessionMeta('session-abort', controller.signal, 10_000);
    controller.abort(new Error('caller cancelled'));
    await expect(pending).rejects.toThrow('caller cancelled');
    // Late rejection from an uncancelled native transport must not become unhandled.
    rejectTransport(new Error('late transport failure'));
    await Promise.resolve();
  });

  it('resolves cleanly before the deadline', async () => {
    globalThis.fetch = vi.fn(async () => Response.json({
      id: 'session-ok', agent_id: 'voxy-lead', title: 'OK',
      project_dir: 'P:/ws', worktree_path: null, updated_at: '',
    })) as unknown as typeof fetch;

    await expect(local().getSessionMeta('session-ok')).resolves.toMatchObject({
      id: 'session-ok', project_dir: 'P:/ws',
    });
  });
});
