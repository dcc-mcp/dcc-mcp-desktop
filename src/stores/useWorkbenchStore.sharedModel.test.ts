import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CueMeshClient, cuemeshClient as client } from '../api/cuemeshClient';
import { policyFixtureResponse } from './sessionPolicy.fixture';
import { useWorkbenchStore as store } from './useWorkbenchStore';

vi.mock('../api/workbenchCommands', async load => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  discoverHostModelsNative: vi.fn(async () => null),
  emitBuddyEvent: vi.fn(async () => true),
  listRunningDccWindows: vi.fn(async () => []),
}));

const endpoint = 'http://127.0.0.1:17474';
const agent = 'voxy-lead';
const personal = 'personal_' + agent;
const profile = endpoint + '/api/v1/agents/' + agent;
const host = 'a0000001-0000-4000-8000-000000000001';
const hy = 'hy-eval/hy4';
const flash = 'hy-eval/hy4-flash';
const models = ['sonnet', hy, flash, ...Array.from({ length: 42 }, (_, i) => 'fixture-' + i)];
const state = store.getState;
const initial = state();
const originalOrigin = client.getBaseUrl();
const originalBridge = client.getStudioBridgeUrl();
const submitted = vi.fn();
const reads = vi.fn<() => Response | Promise<Response>>();
const patches = vi.fn<(model: string) => Response | Promise<Response>>();
let model: string;
let revision: number;

function frame(linked: boolean) {
  const entries = new Map<string, string>();
  return {
    location: new URL(linked
      ? endpoint + '/?surface=auroraview&workbench=personal&dcc=maya&instanceId=' + host + '&dccPid=101'
      : 'http://tauri.localhost/'),
    localStorage: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
    },
  };
}

function response(value = model, version = revision) {
  return Response.json({ id: agent, model: value }, { headers: { ETag: '"' + version + '"' } });
}

async function open(linked: boolean, session = linked ? personal : 'work') {
  vi.stubGlobal('window', frame(linked));
  const roster = await client.listAgents();
  const catalog = await client.discoverModelCatalog(agent, session, 'claude-code');
  store.setState({
    cuemeshOnline: true, liveRosterRevision: client.getConnectionRevision(),
    cuemeshAgents: roster, leadAgentId: agent, activeAgentId: agent, activeThreadId: session,
    threads: [{ id: session, cuemeshSessionId: session, agentId: agent, title: 'Fixture',
      turns: [], updatedAt: '', running: false, eventCursor: 0 }],
    modelCatalog: catalog, composerText: 'Fixture', showToast: vi.fn(), autoFollowDccViewport: false,
    refreshActiveLanes: vi.fn(async () => {}), refreshLiveDccsAndFiles: vi.fn(async () => {}),
    refreshPersonalMemory: vi.fn(async () => {}), refreshRuntimeConfig: vi.fn(async () => {}),
    refreshTraceLogs: vi.fn(async () => {}),
  });
}

async function chooseElsewhere(linked: boolean, next: string) {
  const previous = window;
  vi.stubGlobal('window', frame(linked));
  try {
    const peer = new CueMeshClient(endpoint, endpoint);
    const session = linked ? personal : 'other';
    const catalog = await peer.discoverModelCatalog(agent, session, 'claude-code');
    await peer.setAgentModel(agent, next);
    peer.rememberModelSelection({ ...catalog, currentModel: next }, agent, session);
  } finally {
    vi.stubGlobal('window', previous);
  }
}

beforeEach(() => {
  model = 'sonnet';
  revision = 0;
  submitted.mockReset();
  reads.mockReset().mockImplementation(() => response());
  patches.mockReset().mockImplementation(next => {
    model = next;
    return response(model, ++revision);
  });
  client.setEndpoint(endpoint, '', endpoint);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === endpoint + '/api/v1/agents') return Response.json({ agents: [{ id: agent, model }] });
    if (url === profile + '/run-options') return Response.json({ models, efforts: ['medium', 'high'] });
    if (url === profile && init?.method === 'GET') return reads();
    if (url === profile && init?.method === 'PATCH') {
      if (new Headers(init.headers).get('If-Match') !== '"' + revision + '"') return new Response(null, { status: 409 });
      return patches(JSON.parse(String(init.body)).model);
    }
    if (url === endpoint + '/api/v1/dcc/instances') {
      return Response.json({ instances: [{ id: host, app: 'maya', instance_type: 'gui', host_pid: 101, access_mode: 'allow' }] });
    }
    if (url.endsWith('/runs') && init?.method === 'POST') {
      submitted(JSON.parse(String(init.body)));
      return new Response(null, { status: 422 });
    }
    return policyFixtureResponse(url, init) ?? new Response(null, { status: 404 });
  }));
  vi.spyOn(client, 'getPersonalTimeline').mockRejectedValue(new Error('Timeline unavailable'));
  vi.spyOn(client, 'listPersonalLanes').mockResolvedValue({ active: [], recent: [] });
  vi.spyOn(client, 'getUnresolvedRuns').mockResolvedValue([]);
  vi.spyOn(client, 'postTraceLog').mockResolvedValue(undefined);
});

afterEach(() => {
  store.setState(initial, true);
  client.setEndpoint(originalOrigin, '', originalBridge);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ordinary chat model selection across workbenches', () => {
  it('does not promote session ACP choices to the default for a different chat', async () => {
    await open(false);
    const catalog = { ...state().modelCatalog, source: 'acp_options' as const, modelConfigId: 'model' };
    store.setState({ modelCatalog: catalog });
    const put = vi.spyOn(client, 'setSessionAcpOption').mockResolvedValue(undefined);
    await state().selectModelOption(hy);
    expect(put).toHaveBeenCalledExactlyOnceWith('work', 'model', hy);
    expect(state().modelCatalog.currentModel).toBe(hy);
    expect(patches).not.toHaveBeenCalled();
    const next = new CueMeshClient(endpoint, endpoint);
    expect((await next.discoverModelCatalog(agent, 'other', 'claude-code')).currentModel).toBe('sonnet');
  });

  it('reports a remote change as catalog discovery, without repeating the write or replacing an unchanged catalog', async () => {
    await open(false);
    const original = state().modelCatalog;
    await chooseElsewhere(true, flash);
    const refresh = vi.spyOn(client, 'refreshAgentModel');
    await state().syncPersonalTimeline();
    await refresh.mock.results[0].value;
    const refreshed = state().modelCatalog;
    expect(refreshed.currentModel).toBe(flash);
    // Consumers distinguish a catalog refresh from a local picker click by the options reference.
    expect(refreshed.models).not.toBe(original.models);
    expect(refreshed.models).toEqual(original.models);
    await state().syncPersonalTimeline();
    await refresh.mock.results[1].value;
    expect(state().modelCatalog).toBe(refreshed);
    expect(patches).toHaveBeenCalledTimes(1);
    expect(submitted).not.toHaveBeenCalled();
  });

  it.each(['GET', 'PATCH'])('releases the picker if a native %s ignores abort and never applies a late response', async method => {
    await open(false);
    vi.useFakeTimers();
    let finish!: (value: Response) => void;
    const blocked = new Promise<Response>(resolve => { finish = resolve; });
    if (method === 'GET') reads.mockReturnValueOnce(blocked);
    else patches.mockReturnValueOnce(blocked);
    const writing = state().selectModelOption(flash);
    try {
      await vi.advanceTimersByTimeAsync(8100);
      expect(state().pendingModelWrite).toBeNull();
      expect(state().showToast).toHaveBeenCalledOnce();
    } finally {
      finish(method === 'GET' ? response() : response(flash, 1));
      await writing;
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
    }
    expect(patches).toHaveBeenCalledTimes(method === 'GET' ? 0 : 1);
    expect(state().modelCatalog.currentModel).toBe('sonnet');
    expect((await client.discoverModelCatalog(agent, 'next', 'claude-code')).currentModel).toBe('sonnet');
    expect(submitted).not.toHaveBeenCalled();
  });

  it('keeps a newer user selection when an older refresh returns late and coalesces pending reads', async () => {
    await open(false);
    let finish!: (value: Response) => void;
    reads.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const refresh = vi.spyOn(client, 'refreshAgentModel');
    await state().syncPersonalTimeline();
    await state().syncPersonalTimeline();
    expect(reads).toHaveBeenCalledTimes(1);
    await state().selectModelOption(flash);
    finish(response(hy, 0));
    await refresh.mock.results[0].value.catch(() => null);
    expect(state().modelCatalog.currentModel).toBe(flash);
    expect(state().cuemeshAgents[0].model).toBe(flash);
    expect((await client.discoverModelCatalog(agent, 'next', 'claude-code')).currentModel).toBe(flash);
    expect(patches).toHaveBeenCalledTimes(1);
  });

  it.each(['endpoint', 'session', 'binding', 'catalog'])('discards a profile read across a change of %s', async change => {
    await open(true);
    let finish!: (value: Response) => void;
    reads.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const refresh = vi.spyOn(client, 'refreshAgentModel');
    await state().syncPersonalTimeline();
    if (change === 'endpoint') {
      client.setEndpoint(originalOrigin);
      client.setEndpoint(endpoint);
    } else if (change === 'session') {
      store.setState({ threads: [{ ...state().threads[0], cuemeshSessionId: 'different' }] });
    } else if (change === 'binding') {
      window.location.search = window.location.search.replace('101', '202');
    } else {
      store.setState({ modelCatalogRequestId: state().modelCatalogRequestId + 1 });
    }
    finish(response(flash, 2));
    await refresh.mock.results[0].value.catch(() => null);
    expect(state().modelCatalog.currentModel).toBe('sonnet');
    expect(state().cuemeshAgents[0].model).toBe('sonnet');
    expect(patches).not.toHaveBeenCalled();
  });

  it('ignores unsupported models, unverified responses and older versions without a background write', async () => {
    await open(false);
    await state().selectModelOption(hy);
    const refresh = vi.spyOn(client, 'refreshAgentModel');
    const catalog = state().modelCatalog;
    for (const reply of [
      response(flash, 0), response(flash, 1), Response.json({ id: agent, model: flash }),
      Response.json({ id: 'other', model: flash }, { headers: { ETag: '"2"' } }),
      new Response(null, { status: 503 }), response('unavailable', 2),
    ]) {
      reads.mockResolvedValueOnce(reply);
      await state().syncPersonalTimeline();
      await refresh.mock.results.at(-1)!.value.catch(() => null);
      expect(state().modelCatalog).toBe(catalog);
      expect(state().cuemeshAgents[0].model).toBe(hy);
    }
    expect(patches).toHaveBeenCalledTimes(1);
  });

  it('does not treat an ACP selection without a writable session option as a successful change', async () => {
    await open(false);
    const catalog = { ...state().modelCatalog, source: 'acp_options' as const };
    store.setState({ modelCatalog: catalog });
    await state().selectModelOption(flash);
    await state().syncPersonalTimeline();
    expect(state().modelCatalog).toBe(catalog);
    expect(state().showToast).toHaveBeenCalledOnce();
    expect(reads).not.toHaveBeenCalled();
    expect(patches).not.toHaveBeenCalled();
  });

  it('can select a model after polling a profile that omits its optional model', async () => {
    await open(false);
    const refresh = vi.spyOn(client, 'refreshAgentModel');
    reads.mockImplementation(() => Response.json({ id: agent }, { headers: { ETag: '"0"' } }));
    await state().syncPersonalTimeline();
    await refresh.mock.results[0].value;
    await state().selectModelOption(flash);
    expect(patches).toHaveBeenCalledExactlyOnceWith(flash);
    expect(state().modelCatalog.currentModel).toBe(flash);
  });

  it.each([false, true])('uses the other window’s confirmed model in the open chat and its next run (linked=%s)', async linked => {
    await open(linked);
    expect(state().modelCatalog.models).toHaveLength(45);
    await state().selectModelOption(hy);
    await state().selectEffortOption('high');
    expect(state().modelCatalog.currentModel).toBe(hy);
    await chooseElsewhere(!linked, flash);
    await state().syncPersonalTimeline();
    await vi.waitFor(() => expect(state().modelCatalog.currentModel).toBe(flash));
    expect(state().cuemeshAgents[0].model).toBe(flash);
    expect(state().modelCatalog.currentEffort).toBe('high');
    expect(patches.mock.calls).toEqual([[hy], [flash]]);
    await state().sendPrompt();
    expect(submitted).toHaveBeenCalledTimes(1);
    expect(submitted.mock.calls[0][0].options).toMatchObject({ model: flash, effort: 'high' });
    if (linked) expect(submitted.mock.calls[0][0].context.attrs).toMatchObject({ instance_id: host, pid: 101 });
  });

  it('uses the confirmed agent model ahead of stale session and device defaults after reload', async () => {
    await open(false);
    await state().selectModelOption(hy);
    await state().selectEffortOption('high');
    await chooseElsewhere(true, flash);
    const reloaded = new CueMeshClient(endpoint, endpoint);
    await reloaded.listAgents();
    for (const session of ['work', 'new']) {
      const catalog = await reloaded.discoverModelCatalog(agent, session, 'claude-code');
      expect(catalog).toMatchObject({ currentModel: flash, currentEffort: 'high' });
    }
  });

  it('publishes the confirmed choice to the local agent record as well as the catalog', async () => {
    await open(true);
    await state().selectModelOption(hy);
    await state().selectModelOption(flash);
    expect(state().modelCatalog.currentModel).toBe(flash);
    expect(state().cuemeshAgents[0].model).toBe(flash);
    expect(state().pendingModelWrite).toBeNull();
  });

  it('keeps the confirmed selection on a failed PATCH without replaying it or sending the draft', async () => {
    await open(false);
    await state().selectModelOption(hy);
    patches.mockResolvedValueOnce(new Response(null, { status: 409 }));
    await state().selectModelOption(flash);
    expect(model).toBe(hy);
    expect(state().modelCatalog.currentModel).toBe(hy);
    expect(state().pendingModelWrite).toBeNull();
    expect(state().composerText).toBe('Fixture');
    expect(state().showToast).toHaveBeenCalledOnce();
    expect(patches.mock.calls).toEqual([[hy], [flash]]);
    expect(submitted).not.toHaveBeenCalled();
  });
});
