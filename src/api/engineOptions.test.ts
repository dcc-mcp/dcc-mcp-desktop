import { afterEach, describe, expect, it, vi } from 'vitest';
import { CueMeshClient } from './cuemeshClient';
import { confirmDccRuntime, EngineSelectionError, startEngineRun, type EngineExecution, type EngineOptions } from './engineOptions';
import { clearTelemetryLogs, getTelemetryLogs } from '../lib/telemetryLogger';

const native = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', async load => ({
  ...await load<typeof import('@tauri-apps/api/core')>(), invoke: native,
}));

const origin = 'http://127.0.0.1:1';
const target = { app: 'maya', id: 'a94f3356-2d82-41cf-a165-591a0172bb32', pid: 129 };
const confirmation = { app: target.app, instance_id: target.id, host_pid: target.pid,
  protocol: 'codex-app-server', scope: 'bound-read', agent_id: 'codex' };

describe('bound runtime preflight', () => {
  it('checks the exact source without sending a request to a different origin or app', async () => {
    const { request, client } = fixture(() => Response.json(confirmation));
    expect(await confirmDccRuntime(client, 'codex', confirmation.protocol, target)).toBe(true);
    expect(request).toHaveBeenCalledWith(
      origin + '/api/v1/agents/codex/dcc-runtime?app=maya&instance_id=' + target.id + '&host_pid=129',
      expect.objectContaining({ method: 'GET', redirect: 'error', cache: 'no-store' }),
    );
  });
  it.each([{ instance_id: 'a94f3356' }, { app: 'unreal' }, { host_pid: 130 }, { protocol: 'acp' },
    { scope: 'text' }, { agent_id: 'voxy-lead' }])('rejects a different receipt %o', async patch => {
    const { client } = fixture(() => Response.json({ ...confirmation, ...patch }));
    expect(await confirmDccRuntime(client, 'codex', confirmation.protocol, target)).toBe(false);
  });
  it('cannot assume an older endpoint or a partial identity has the capability', async () => {
    const { request, client } = fixture(() => new Response(null, { status: 404 }));
    expect(await confirmDccRuntime(client, 'codex', confirmation.protocol, { ...target, pid: undefined })).toBe(false);
    expect(await confirmDccRuntime(client, 'codex', 'acp', target)).toBe(false);
    expect(request).not.toHaveBeenCalled();
    expect(await confirmDccRuntime(client, 'codex', confirmation.protocol, target)).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
  });
});
const agentId = 'reviewer';
const sessionId = 's1';
const model = 'model-one';
const catalog: EngineOptions = {
  agent_id: agentId, session_id: sessionId, current_engine: 'claude-code', execution_required: false,
  engines: [
    { engine_id: 'claude-code', available: false, fingerprint: '', revision: '', models: [], reason: 'not_configured' },
    { engine_id: 'codex', available: true, fingerprint: 'stable', revision: 'opaque', models: [{ value: model, label: 'Model one' }] },
  ],
};
const selected: EngineExecution = {
  engine_id: 'codex', agent_id: agentId, session_id: sessionId, revision: 'opaque', confirmed: true, context: 'none',
};
const receipt = { engine_id: 'codex', model, revision: 'opaque', context: 'none' };
const run = { id: 'run_one', status: 'queued', agent_id: agentId, session_id: sessionId, execution: receipt };
const params = { agentId, sessionId, content: 'synthetic message', options: { model, execution: selected } };

function fixture(reply: () => Response | Promise<Response>) {
  const request = vi.fn(async (_url: string, _init: RequestInit) => reply());
  vi.stubGlobal('fetch', request);
  return { client: new CueMeshClient(origin), request };
}

afterEach(() => {
  native.mockReset();
  clearTelemetryLogs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('read-only engine discovery', () => {
  it('keeps the authenticated native loopback command and never falls back to browser fetch', async () => {
    const { client, request } = fixture(() => Response.json(catalog));
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    client.setEndpoint(origin, 'fixture-only');
    native.mockResolvedValueOnce({ status: 200, body: JSON.stringify(catalog), headers: {} });
    await expect(client.getEngineOptions(agentId, sessionId)).resolves.toEqual(catalog);
    expect(native).toHaveBeenCalledOnce();
    const [command, input] = native.mock.calls[0];
    expect(command).toBe('cuemesh_workbench_fetch');
    expect(input.method).toBe('GET');
    expect(new Headers(input.headers).has('authorization')).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  it.each([false, true])('keeps echoed transport details out of HTTP telemetry (native=%s)', async useNative => {
    const marker = 'synthetic-echo-test';
    const { client, request } = fixture(() => { throw new Error(marker); });
    if (useNative) {
      vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
      native.mockRejectedValue(new Error(marker));
    }
    for (const invoke of [() => client.getEngineOptions(agentId), () => client.startSessionRun(params),
      () => client.startPersonalRun({ ...params, sessionId: 'personal_reviewer',
        options: { model, execution: { ...selected, session_id: 'personal_reviewer' } } })]) {
      const error = await invoke().catch(cause => cause);
      expect(error).toBeInstanceOf(EngineSelectionError);
      expect(error.message.includes(marker)).toBe(false);
    }
    expect(JSON.stringify(getTelemetryLogs({ category: 'http' })).includes(marker)).toBe(false);
    expect(request).toHaveBeenCalledTimes(useNative ? 0 : 3);
    expect(native).toHaveBeenCalledTimes(useNative ? 3 : 0);
  });

  it('uses the current authenticated connection and exposes only the catalog projection', async () => {
    const { request, client } = fixture(() => Response.json({
      ...catalog, args: ['private'], engines: catalog.engines.map(row => ({ ...row, runtime: 'private' })),
    }));
    client.setEndpoint(origin, 'fixture-only');
    const signal = new AbortController().signal;
    expect(await client.getEngineOptions(agentId, sessionId, signal)).toEqual(catalog);
    expect(request).toHaveBeenCalledOnce();
    const [url, init] = request.mock.calls[0];
    expect(url).toBe(origin + '/api/v1/agents/reviewer/engine-options?session_id=s1');
    expect(init).toMatchObject({ method: 'GET', credentials: 'include', cache: 'no-store', redirect: 'error', signal });
    expect(new Headers(init.headers).has('authorization')).toBe(true);
    expect(init.body).toBeUndefined();
  });

  it('keeps draft discovery sessionless and never materializes a session', async () => {
    const { client, request } = fixture(() => Response.json({ ...catalog, session_id: null }));
    const result = await client.getEngineOptions(agentId);
    expect(result?.session_id).toBeNull();
    expect(request.mock.calls.map(([url, init]) => [init.method, url])).toEqual([
      ['GET', origin + '/api/v1/agents/reviewer/engine-options'],
    ]);
  });

  it('returns null for a missing legacy route without a fallback probe', async () => {
    const { client, request } = fixture(() => new Response('missing', { status: 404 }));
    expect(await client.getEngineOptions(agentId)).toBeNull();
    expect(request).toHaveBeenCalledOnce();
  });

  it.each(['https://remote.invalid', origin + '/r/node', origin + '?other=1'])(
    'does not send discovery or an opted-in prompt outside the local service root (%#)', async base => {
      const { client, request } = fixture(() => Response.json(catalog));
      client.setEndpoint(base);
      await expect(client.getEngineOptions(agentId)).rejects.toMatchObject({ code: 'denied' });
      await expect(client.startSessionRun(params)).rejects.toMatchObject({ code: 'denied' });
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each([
    { agent_id: 'other' }, { session_id: 'other' }, { session_id: null },
    { current_engine: 'unlisted' }, { execution_required: 'false' }, { engines: {} },
    { engines: [catalog.engines[1], catalog.engines[1]] },
    { engines: [{ ...catalog.engines[1], revision: '' }] },
    { engines: [{ ...catalog.engines[1], fingerprint: '' }] },
    { engines: [{ ...catalog.engines[1], models: [] }] },
    { engines: [{ ...catalog.engines[1], models: [catalog.engines[1].models[0], catalog.engines[1].models[0]] }] },
    { engines: [{ ...catalog.engines[0], reason: 'private process command' }] },
  ])('does not present invalid or foreign discovery case %#', async change => {
    const { client } = fixture(() => Response.json({ ...catalog, ...change }));
    await expect(client.getEngineOptions(agentId, sessionId)).rejects.toBeInstanceOf(EngineSelectionError);
  });

  it.each(['', '..', '../runs', 'target?account_id=other', 'bad%2fpath', 'bad\nheader'])(
    'rejects invalid route input case %# before transport', async input => {
      const { request, client } = fixture(() => Response.json(catalog));
      await expect(client.getEngineOptions(input, sessionId)).rejects.toBeInstanceOf(EngineSelectionError);
      await expect(client.getEngineOptions(agentId, input)).rejects.toBeInstanceOf(EngineSelectionError);
      expect(request).not.toHaveBeenCalled();
    },
  );

  it('rejects aborted and late replies after a connection change, including a stale 404', async () => {
    const controller = new AbortController();
    controller.abort();
    const { client, request } = fixture(() => {
      client.setEndpoint('http://127.0.0.1:2');
      return new Response('', { status: 404 });
    });
    await expect(client.getEngineOptions(agentId, sessionId, controller.signal)).rejects.toMatchObject({ code: 'stale' });
    expect(request).not.toHaveBeenCalled();
    await expect(client.getEngineOptions(agentId, sessionId)).rejects.toMatchObject({ code: 'stale' });
    expect(request).toHaveBeenCalledOnce();
  });

  it('discards a late native response after cancellation without retrying', async () => {
    const { client, request } = fixture(() => Response.json(catalog));
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    const controller = new AbortController();
    native.mockImplementationOnce(async () => {
      controller.abort();
      return { status: 200, body: JSON.stringify(catalog), headers: {} };
    });
    await expect(client.getEngineOptions(agentId, sessionId, controller.signal)).rejects.toMatchObject({ code: 'stale' });
    expect(native).toHaveBeenCalledOnce();
    expect(request).not.toHaveBeenCalled();
  });
});

describe('explicit execution admission', () => {
  it('accepts only requested same-key, same-body and same-run recovery, without replaying on its own', async () => {
    const { client, request } = fixture(() => Response.json(run, { status: 202 }));
    const key = 'fixed-key';
    const submit = () => startEngineRun(client, 'session', params, params.options, key);
    await expect(submit()).resolves.toEqual(run);
    expect(request).toHaveBeenCalledOnce();
    request.mockResolvedValueOnce(Response.json({ ...run, status: 'completed' }));
    await expect(submit()).resolves.toMatchObject({ id: run.id, status: 'completed', execution: receipt });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][1].body).toEqual(request.mock.calls[1][1].body);
    for (const [, init] of request.mock.calls) expect(new Headers(init.headers).get('idempotency-key')).toBe(key);
    request.mockResolvedValueOnce(Response.json({ ...run, id: 'another-run' }));
    await expect(submit()).rejects.toMatchObject({ code: 'not-confirmed' });
    await expect(startEngineRun(client, 'session', params, params.options, 'new-key')).rejects.toMatchObject({
      code: 'not-confirmed',
    });
    await expect(client.getRun(run.id)).resolves.toEqual(run);
    expect(request.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(4);
  });

  it('rejects changed replay inputs before posting, including context and endpoint generation', async () => {
    const { client, request } = fixture(() => Response.json(run));
    const key = 'bound-key';
    await startEngineRun(client, 'session', params, params.options, key);
    for (const change of [{ content: 'another' }, { context: { kind: 'other', app: 'desktop' } }]) {
      await expect(startEngineRun(client, 'session', { ...params, ...change }, params.options, key)).rejects.toBeInstanceOf(EngineSelectionError);
    }
    for (const change of [{ context: 'recent' as const }, { revision: 'other' }, { engine_id: 'claude-code' as const }]) {
      const other = { model, execution: { ...selected, ...change } };
      await expect(startEngineRun(client, 'session', params, other, key)).rejects.toBeInstanceOf(EngineSelectionError);
    }
    await expect(startEngineRun(client, 'session', params, { ...params.options, model: 'other' }, key)).rejects.toBeInstanceOf(EngineSelectionError);
    client.setEndpoint('http://127.0.0.1:2');
    await expect(startEngineRun(client, 'session', params, params.options, key)).rejects.toMatchObject({ code: 'stale' });
    expect(request).toHaveBeenCalledOnce();
  });

  it('does not race an in-flight request or retry a failed key automatically', async () => {
    let done!: (response: Response) => void;
    const { client, request } = fixture(() => new Promise<Response>(resolve => { done = resolve; }));
    const submit = () => startEngineRun(client, 'session', params, params.options, 'pending-key');
    const pending = submit();
    await expect(submit()).rejects.toBeInstanceOf(EngineSelectionError);
    expect(request).toHaveBeenCalledOnce();
    done(Response.json(run));
    await expect(pending).resolves.toEqual(run);
    request.mockRejectedValueOnce(new Error('unknown transport outcome'));
    await expect(startEngineRun(client, 'session', params, params.options, 'uncertain')).rejects.toBeInstanceOf(EngineSelectionError);
    await expect(startEngineRun(client, 'session', { ...params, content: 'changed' }, params.options, 'uncertain')).rejects.toBeInstanceOf(EngineSelectionError);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('binds direct calls to a snapshot and refuses undeclared fields or malformed keys', async () => {
    const { client, request } = fixture(() => Response.json(run));
    const input = { model, execution: { ...selected } };
    const result = startEngineRun(client, 'session', params, input, 'snapshot');
    input.execution.revision = 'mutated';
    await expect(result).resolves.toEqual(run);
    await expect(client.getRun(run.id)).resolves.toEqual(run);
    for (const bad of ['', ' spaced', 'bad\nkey', 'x'.repeat(201)]) {
      await expect(startEngineRun(client, 'session', params, params.options, bad)).rejects.toBeInstanceOf(EngineSelectionError);
    }
    const altered = { ...params.options, permission_mode: 'auto' };
    await expect(startEngineRun(client, 'session', params, altered, 'edited')).rejects.toBeInstanceOf(EngineSelectionError);
    expect(request.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  });

  it('validates the one-attempt server contract on both POST and subsequent GET', async () => {
    const { client, request } = fixture(() => Response.json({ ...run, attempts: 0, max_attempts: 1 }));
    await expect(client.startSessionRun(params)).resolves.toMatchObject(run);
    for (const bad of [{ attempts: 2 }, { attempts: '1' }, { max_attempts: 2 },
      { status: 'completed', attempts: 0 }]) {
      request.mockResolvedValueOnce(Response.json({ ...run, ...bad }));
      await expect(client.getRun(run.id)).rejects.toMatchObject({ code: 'not-confirmed' });
    }
    request.mockResolvedValueOnce(Response.json({ ...run, status: 'completed', attempts: 1, max_attempts: 1 }));
    await expect(client.getRun(run.id)).resolves.toMatchObject({ status: 'completed' });
    request.mockResolvedValueOnce(Response.json({ ...run, id: 'another', attempts: 2 }));
    await expect(client.startSessionRun(params)).rejects.toMatchObject({ code: 'not-confirmed' });
  });

  it('refuses malformed driver IDs and revisions before POST, and never broadens context on replay', async () => {
    const { client, request } = fixture(() => Response.json(run));
    for (const bad of ['two words', '--config', 'auto', 'default', 'a=1']) {
      await expect(client.startSessionRun({ ...params, options: { ...params.options, model: bad } }))
        .rejects.toMatchObject({ code: 'not-confirmed' });
    }
    await expect(client.startSessionRun({ ...params, options: {
      model, execution: { ...selected, revision: 'x'.repeat(97) },
    } })).rejects.toMatchObject({ code: 'not-confirmed' });
    expect(request).not.toHaveBeenCalled();
    vi.stubGlobal('crypto', {});
    const submit = () => startEngineRun(client, 'session', params, params.options, 'no-digest');
    await expect(submit()).resolves.toEqual(run);
    await expect(submit()).rejects.toMatchObject({ code: 'not-confirmed' });
    expect(request).toHaveBeenCalledOnce();
  });

  it('sends exactly one native personal offer with its idempotency key and no implicit history', async () => {
    const { client, request } = fixture(() => Response.json(run));
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    const id = 'personal_reviewer';
    const options = { model, execution: { ...selected, session_id: id } };
    const accepted = { ...run, session_id: id, personal_session_id: id, lane_id: 'main' };
    native.mockResolvedValueOnce({ status: 202, body: JSON.stringify(accepted), headers: {} });
    await expect(client.startPersonalRun({ ...params, options, sessionId: id, lane: 'serial' }))
      .resolves.toEqual(accepted);
    expect(native).toHaveBeenCalledOnce();
    const [command, input] = native.mock.calls[0];
    expect(command).toBe('cuemesh_workbench_fetch');
    expect(input.url).toBe(origin + '/api/v1/personal/reviewer/runs');
    expect(input.method).toBe('POST');
    expect(new Headers(input.headers).has('idempotency-key')).toBe(true);
    expect(JSON.parse(input.body)).toEqual({
      content: params.content, options, source: 'desktop', lane: 'serial', context: { kind: 'other', app: 'desktop' },
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('discards a run list that completed after a connection change', async () => {
    const { client, request } = fixture(() => {
      client.setEndpoint('http://127.0.0.1:2');
      return Response.json({ runs: [run] });
    });
    await expect(client.listRuns()).rejects.toMatchObject({ code: 'stale' });
    expect(request).toHaveBeenCalledOnce();
  });

  it.each([{ kind: 'other', app: 'desktop' }, { kind: 'runtime', app: 'dcc-mcp-desktop' }])(
    'preserves a permitted plain-text envelope case %#', async context => {
      const { client, request } = fixture(() => Response.json(run));
      await client.startSessionRun({ ...params, context });
      expect(JSON.parse(String(request.mock.calls[0][1].body))).toEqual({
        content: params.content, options: params.options, context,
      });
    },
  );
  it.each([['session', 's1', 'none'], ['personal', 'personal_reviewer', 'recent']] as const)(
    'checks the public owner and exact selection on the %s route', async (route, id, context) => {
      const execution = { ...selected, session_id: id, context };
      const options = Object.freeze({ model, execution: Object.freeze(execution) });
      const accepted = { ...run, session_id: id, execution: { ...receipt, context },
        ...(route === 'personal' && { personal_session_id: id }) };
      const { client, request } = fixture(() => Response.json(accepted, { status: 202 }));
      const input = { ...params, sessionId: id, options };
      const result = route === 'personal' ? await client.startPersonalRun(input) : await client.startSessionRun(input);
      expect(result).toMatchObject(accepted);
      expect(request).toHaveBeenCalledOnce();
      const [url, init] = request.mock.calls[0];
      expect(url).toBe(origin + (route === 'personal' ? '/api/v1/personal/reviewer/runs' : '/api/v1/sessions/s1/runs'));
      expect(new Headers(init.headers).has('idempotency-key')).toBe(true);
      expect(init).toMatchObject({ method: 'POST', redirect: 'error', credentials: 'include' });
      const body = JSON.parse(String(init.body));
      expect(body.options).toEqual(options);
      expect(body).not.toHaveProperty('execution');
      expect(body.context ?? {}).not.toHaveProperty('execution');
    },
  );

  it.each([
    { id: '' }, { session_id: undefined }, { agent_id: undefined }, { session_id: 'other' }, { agent_id: 'other' },
    { execution: undefined }, { execution: null }, { execution: { ...receipt, model: 'other' } },
    { execution: { ...receipt, engine_id: 'claude-code' } }, { execution: { ...receipt, revision: 'other' } },
    { execution: { ...receipt, context: 'recent' } }, { options: { model: 'other' } },
  ])('refuses a contradictory or incomplete admission receipt case %#', async change => {
    const { client, request } = fixture(() => Response.json({ ...run, ...change }));
    await expect(client.startSessionRun(params)).rejects.toMatchObject({ code: 'not-confirmed' });
    expect(request).toHaveBeenCalledOnce();
  });

  it('does not accept conflicting personal owner metadata', async () => {
    const id = 'personal_reviewer';
    const { client } = fixture(() => Response.json({ ...run, session_id: id, personal_session_id: 'different' }));
    await expect(client.startPersonalRun({ ...params, sessionId: id,
      options: { model, execution: { ...selected, session_id: id } },
    })).rejects.toMatchObject({ code: 'not-confirmed' });
  });

  it('refuses foreign scope, attachments, DCC locks and steer without sending anything', async () => {
    const { client, request } = fixture(() => Response.json(run));
    for (const change of [
      { agentId: 'another' }, { sessionId: 'another' }, { context: { kind: 'dcc' } },
      { context: { kind: 'other', attrs: { desktop_image_ids: ['image'] } } },
      { context: { kind: 'other', attrs: { turn_context: 'private' } } },
      { context: { kind: 'other', app: 'desktop', attrs: {} } },
      { context: { kind: 'runtime', app: 'another' } },
    ]) {
      await expect(client.startSessionRun({ ...params, ...change })).rejects.toBeInstanceOf(EngineSelectionError);
    }
    await expect(client.startPersonalRun(params)).rejects.toBeInstanceOf(EngineSelectionError);
    const id = 'personal_reviewer';
    const personal = { ...params, sessionId: id, options: { model, execution: { ...selected, session_id: id } } };
    for (const change of [{ dccLock: 'target' }, { parentRunId: 'other' }, { source: 'mobile' },
      { lane: 'parallel' as const }, { sessionId: 'wrong' }]) {
      await expect(client.startPersonalRun({ ...personal, ...change })).rejects.toBeInstanceOf(EngineSelectionError);
    }
    await expect(client.steerPersonalRun({ runId: 'run', note: 'stop', options: params.options })).rejects.toBeInstanceOf(EngineSelectionError);
    expect(request).not.toHaveBeenCalled();
  });

  it.each([[401, 'denied'], [403, 'denied'], [409, 'stale'], [412, 'stale'], [422, 'not-confirmed'], [503, 'not-confirmed']] as const)(
    'reports safe errors and never resends on HTTP %i', async (status, code) => {
      const { client, request } = fixture(() => Response.json({ error: 'private process details' }, { status }));
      for (const action of [() => client.getEngineOptions(agentId, sessionId), () => client.startSessionRun(params)]) {
        const error = await action().catch(cause => cause);
        expect(error).toBeInstanceOf(EngineSelectionError);
        expect(error).toMatchObject({ status, code });
        expect(error.message).not.toMatch(/private|synthetic message|reviewer/);
      }
      expect(request).toHaveBeenCalledTimes(2);
    },
  );

  it('validates get-run identity and the execution shape without converting admission into native proof', async () => {
    const { client, request } = fixture(() => Response.json(run));
    expect((await client.getRun(run.id)).execution).toEqual(receipt);
    await expect(client.getRun('other')).rejects.toMatchObject({ code: 'not-confirmed' });
    request.mockResolvedValueOnce(Response.json({ ...run, execution: { ...receipt, context: 'all' } }));
    await expect(client.getRun(run.id)).rejects.toMatchObject({ code: 'not-confirmed' });
  });

  it('does not accept a missing or changed selection on subsequent reads of the admitted run', async () => {
    const { client, request } = fixture(() => Response.json(run));
    await client.startSessionRun(params);
    for (const changes of [{ execution: undefined }, { execution: { ...receipt, revision: 'changed' } },
      { session_id: 'other' }, { agent_id: 'other' }]) {
      request.mockResolvedValueOnce(Response.json({ ...run, ...changes }));
      await expect(client.getRun(run.id)).rejects.toMatchObject({ code: 'not-confirmed' });
    }
    expect(request.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  });

  it('rejects a different connection even when the late POST contains the expected receipt', async () => {
    const { client, request } = fixture(() => {
      client.setEndpoint(origin, 'changed-fixture');
      return Response.json(run);
    });
    await expect(client.startSessionRun(params)).rejects.toMatchObject({ code: 'stale' });
    expect(request).toHaveBeenCalledOnce();
  });

  it('never retries or exposes an ambiguous response and does not remember a failed receipt', async () => {
    const { client, request } = fixture(() => Response.json(run));
    request.mockRejectedValueOnce(new Error('private provider arguments'));
    const error = await client.startSessionRun(params).catch(cause => cause);
    expect(error).toBeInstanceOf(EngineSelectionError);
    expect(error.message).not.toMatch(/private|provider arguments|synthetic/);
    expect(request).toHaveBeenCalledOnce();
    request.mockResolvedValueOnce(Response.json({ ...run, execution: { ...receipt, context: 'recent' } }));
    await expect(client.startSessionRun(params)).rejects.toMatchObject({ code: 'not-confirmed' });
    expect(request).toHaveBeenCalledTimes(2);
    await expect(client.startSessionRun(params)).resolves.toMatchObject(run);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('sanitizes failed GETs of an opted-in run and keeps the binding across errors', async () => {
    const { client, request } = fixture(() => Response.json(run));
    await client.startSessionRun(params);
    request.mockResolvedValueOnce(Response.json({ error: 'private prompt detail' }, { status: 403 }));
    const error = await client.getRun(run.id).catch(cause => cause);
    expect(error).toBeInstanceOf(EngineSelectionError);
    expect(error).toMatchObject({ code: 'denied', status: 403 });
    expect(error.message).not.toContain('private');
    request.mockResolvedValueOnce(Response.json({ ...run, execution: null }));
    await expect(client.getRun(run.id)).rejects.toMatchObject({ code: 'not-confirmed' });
  });

  it('never silently admits an unsolicited execution or contradictory nested selection', async () => {
    const { client, request } = fixture(() => Response.json(run));
    await expect(client.startSessionRun({ agentId, sessionId, content: 'ordinary' }))
      .rejects.toMatchObject({ code: 'not-confirmed' });
    request.mockResolvedValueOnce(Response.json({ ...run, options: { model, execution: { ...selected, agent_id: 'other' } } }));
    await expect(client.startSessionRun(params)).rejects.toMatchObject({ code: 'not-confirmed' });
    request.mockResolvedValueOnce(Response.json({ ...run, execution: { ...receipt, session_id: 'foreign' } }));
    await expect(client.getRun(run.id)).rejects.toMatchObject({ code: 'not-confirmed' });
  });

  it('does not reuse admission evidence for another connection or retain caller-owned objects', async () => {
    const { client, request } = fixture(() => Response.json(run));
    const choice = { ...selected };
    const accepted = await client.startSessionRun({ ...params, options: { model, execution: choice } });
    choice.revision = 'changed';
    accepted.execution!.revision = 'another';
    await expect(client.getRun(run.id)).resolves.toMatchObject(run);
    client.setEndpoint('http://127.0.0.1:2');
    request.mockResolvedValueOnce(Response.json({ id: run.id, agent_id: 'other', status: 'completed' }));
    await expect(client.getRun(run.id)).resolves.toMatchObject({ agent_id: 'other' });
  });

  it('requires both public identities on an explicit send even when the route implies one', async () => {
    const { client, request } = fixture(() => Response.json(run));
    await expect(client.startSessionRun({ ...params, agentId: undefined })).rejects.toMatchObject({ code: 'stale' });
    await expect(client.startPersonalRun({ ...params, sessionId: undefined,
      options: { model, execution: { ...selected, session_id: 'personal_reviewer' } },
    })).rejects.toMatchObject({ code: 'stale' });
    expect(request).not.toHaveBeenCalled();
  });

  it('keeps provider diagnostics and extra envelope data out of selected run results', async () => {
    const { client } = fixture(() => Response.json({
      ...run, status: 'failed', args: ['private'], prompt: 'private', error: 'private provider diagnostics',
      execution: { ...receipt, raw: 'private' }, options: { model, headers: { other: 'private' } },
    }));
    const result = await client.startSessionRun(params);
    expect(result).toMatchObject({ id: run.id, execution: receipt, status: 'failed' });
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('rejects a malformed successful response without logging its body in the error', async () => {
    const { client, request } = fixture(() => new Response('private invalid response', { status: 200 }));
    const error = await client.getEngineOptions(agentId, sessionId).catch(cause => cause);
    expect(error).toMatchObject({ code: 'not-confirmed', status: 200 });
    expect(error.message).not.toContain('private');
    expect(request).toHaveBeenCalledOnce();
  });
});
