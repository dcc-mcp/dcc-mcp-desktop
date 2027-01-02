import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockFetch = vi.fn();
const store = new Map<string, string>();
const localStorageStub = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, value); },
  removeItem: (key: string) => { store.delete(key); },
};
const { discoverHostModelsNative } = vi.hoisted(() => ({
  discoverHostModelsNative: vi.fn(),
}));

vi.mock('./tauriLoopbackFetch', () => ({
  loopbackAwareFetch: (...args: unknown[]) => mockFetch(...args),
}));

vi.mock('./workbenchCommands', async (load) => ({
  ...await load<typeof import('./workbenchCommands')>(),
  discoverHostModelsNative,
}));

import { CueMeshClient } from './cuemeshClient';

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function prefKey(scope: string[]): string {
  return ['dcc_buddy_model_pref_v1', ...scope].join('::');
}

function sessionPref(model: string): string {
  return prefKey([
    'local',
    'http://127.0.0.1:7474',
    'claude-code',
    'agent-a',
    'ses-a',
  ]);
}

describe('CueMeshClient model catalog recovery', () => {
  const options = (currentValue: string) => ({ configOptions: [
    { category: 'model', id: 'model', currentValue: 'art', options: [{ value: 'art' }] },
    { category: 'thought_level', id: 'level', currentValue, options: [{ value: 'high' }, { value: 'enabled' }] },
  ] });

  it('bounds a stalled native catalog read and permits a new refresh even when abort is ignored', async () => {
    vi.useFakeTimers();
    try {
      const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
      let late!: (response: Response) => void;
      mockFetch.mockImplementationOnce(() => new Promise(resolve => { late = resolve; }))
        .mockResolvedValueOnce(jsonResponse({ models: ['new'] }));
      const failed = expect(client.browseModels('codex', true)).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(20_000);
      await failed;
      expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
      await expect(client.browseModels('codex', true)).resolves.toEqual({ models: ['new'] });
      late(jsonResponse({ models: ['old'] }));
      expect(mockFetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shares concurrent lookups only until the next connection or native write', async () => {
    const base = 'http://127.0.0.1:7474';
    const client = new CueMeshClient(base, base);
    const release: Array<() => void> = [];
    mockFetch.mockImplementation(async (_url: string, init: RequestInit) => {
      if (init.method === 'PUT') return jsonResponse(options('high'));
      await new Promise<void>(resolve => release.push(resolve));
      return jsonResponse(options('high'));
    });
    const read = () => client.discoverModelCatalog('codebuddy', 's1');
    const before = [read(), read()];
    await vi.waitFor(() => expect(release).toHaveLength(1));
    await client.setSessionAcpOption('s1', 'level', 'high');
    const after = [read(), read()];
    await vi.waitFor(() => expect(release).toHaveLength(2));
    release[0]();
    await Promise.all(before);
    after.push(read());
    release[1]();
    await Promise.all(after);
    expect(release).toHaveLength(2);
    const obsolete = read().catch(() => null);
    await vi.waitFor(() => expect(release).toHaveLength(3));
    client.setEndpoint('http://127.0.0.1:7475');
    const fresh = read();
    await vi.waitFor(() => expect(release).toHaveLength(4));
    release.slice(2).forEach(resolve => resolve());
    expect(await obsolete).toBeNull();
    expect((await fresh).currentModel).toBe('art');
  });

  it('checks just the selected registration even on hosts returning a full directory', async () => {
    const origin = 'http://127.0.0.1:7474';
    const client = new CueMeshClient(origin, origin);
    const agent = 'local+assistant';
    mockFetch.mockImplementation(async (url: string) => {
      if (url === origin + '/api/v1/agents?agent_id=local%2Bassistant') {
        return jsonResponse({ agents: [{ id: 'peer' }, { id: agent }] });
      }
      if (url === origin + '/api/v1/runtimes?agent_id=local%2Bassistant') {
        return jsonResponse({ runtimes: [{ agent_id: agent }, { agent_id: 'peer' }] });
      }
      throw new Error('Unexpected roster lookup');
    });
    expect((await client.listAgents(undefined, agent)).map(row => row.id)).toEqual([agent]);
    expect((await client.listRuntimes(false, undefined, agent)).runtimes).toEqual([{ agent_id: agent }]);
  });

  it('keeps a session catalog private to its connection, account, agent and thread', async () => {
    const origin = 'http://127.0.0.1:7474';
    const client = new CueMeshClient(origin, origin);
    client.setEndpoint(origin, 'first');
    mockFetch.mockImplementation(async (input: string) => {
      if (input.endsWith('/accounts/me')) return jsonResponse({ account_id: 'first' });
      if (input.endsWith('/runtimes')) return jsonResponse({ runtimes: [
        { agent_id: 'custom', entrypoints: { acp: { controls: { model: 'session_options', effort: 'session_options' } } } },
      ] });
      if (input.endsWith('/sessions/s1/acp-options')) return jsonResponse(options('high'));
      throw new Error('Unexpected route');
    });
    await client.listRuntimes();
    const catalog = await client.discoverModelCatalog('custom', 's1');
    expect(catalog.currentModel).toBe('art');
    expect(client.isCurrentModelCatalog(catalog, 'custom', 's1')).toBe(true);
    expect(client.isCurrentModelCatalog(catalog, 'other', 's1')).toBe(false);
    expect(client.isCurrentModelCatalog(catalog, 'custom', 's2')).toBe(false);
    expect(client.isCurrentModelCatalog({ ...catalog, preferenceScope: undefined }, 'custom', 's1')).toBe(false);
    client.setEndpoint(origin, 'second');
    expect(client.isCurrentModelCatalog(catalog, 'custom', 's1')).toBe(false);
    expect(discoverHostModelsNative).not.toHaveBeenCalled();
  });

  it.each(['reply', 'lost', 'refused', 'malformed', 'changed'])(
    'does not replay an option change or infer an effective default from a stale read (%s)', async status => {
      const url = 'http://127.0.0.1:7474';
      const client = new CueMeshClient(url, url);
      const calls: string[] = [];
      mockFetch.mockImplementation(async (input: string, init: RequestInit) => {
        if (!input.endsWith('/sessions/s1/acp-options')) throw new Error('Unexpected route');
        calls.push(init.method!);
        if (init.method === 'PUT') {
          if (status === 'changed') client.setEndpoint(url, 'changed');
          if (status === 'lost') throw new Error('No receipt');
          if (status === 'refused') return new Response(null, { status: 403 });
          if (status === 'malformed') return jsonResponse({ ...options('high'), sessionId: 's2' });
        }
        return jsonResponse(options('high'));
      });
      const change = client.changeSessionChoice('codebuddy', 's1', 'level', 'enabled');
      if (status === 'reply' || status === 'lost') {
        await expect(change).resolves.toMatchObject({
          catalog: { currentEffort: 'high' }, resolvedDefault: status === 'reply',
        });
      } else {
        await expect(change).rejects.toThrow();
      }
      expect(calls).toEqual(status === 'lost' ? ['PUT', 'GET'] : ['PUT']);
    },
  );

  it('never uses machine discovery for a missing, disabled or denied session', async () => {
    const origin = 'http://127.0.0.1:7474';
    const client = new CueMeshClient(origin, origin);
    mockFetch.mockResolvedValueOnce(jsonResponse({ runtimes: [
      { agent_id: 'workbuddy', access_mode: 'disabled', entrypoints: { acp: { protocol: 'acp' } } },
    ] })).mockResolvedValue(new Response(null, { status: 403 }));
    await client.listRuntimes();
    for (const [agent, session] of [['workbuddy', 's1'], ['codex', 'draft:a'], ['codex', 's2']]) {
      await expect(client.discoverModelCatalog(agent, session)).resolves.toMatchObject({
        sessionManaged: true, unconfirmed: true, models: [], efforts: [],
      });
    }
    await expect(client.changeSessionChoice('workbuddy', 's1', 'level', 'high')).rejects.toThrow();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(discoverHostModelsNative).not.toHaveBeenCalled();
  });

  it('upgrades a concurrent background catalog read when the user requests a forced refresh', async () => {
    const origin = 'http://127.0.0.1:7474';
    const client = new CueMeshClient(origin, origin);
    client.setEndpoint(origin, 'fixture-account');
    const release: Array<() => void> = [];
    mockFetch.mockImplementation(async (input: string) => {
      if (input.endsWith('/accounts/me')) return jsonResponse({ account_id: 'fixture-account' });
      if (input.endsWith('/runtimes')) return jsonResponse({ runtimes: [
        { agent_id: 'codebuddy', entrypoints: { acp: { protocol: 'acp', controls: { model: 'session_options' } } } },
      ] });
      if (input.includes('/acp-options')) {
        await new Promise<void>(resolve => release.push(resolve));
        return jsonResponse(options('high'));
      }
      throw new Error('Unexpected route');
    });
    await client.listRuntimes();
    const background = client.discoverModelCatalog('codebuddy', 's1');
    const redundant = client.discoverModelCatalog('codebuddy', 's1');
    await vi.waitFor(() => expect(release).toHaveLength(1));
    const forced = client.discoverModelCatalog('codebuddy', 's1', undefined, true);
    const duplicate = client.discoverModelCatalog('codebuddy', 's1', undefined, true);
    await vi.waitFor(() => expect(release).toHaveLength(2));
    const forcedUrls = mockFetch.mock.calls.filter(([url]) => String(url).includes('/acp-options')).map(([url]) => String(url));
    expect(forcedUrls).toHaveLength(2);
    expect(forcedUrls[0]).toContain('/sessions/s1/acp-options');
    expect(forcedUrls[0]).not.toContain('refresh=true');
    expect(forcedUrls[1]).toContain('/sessions/s1/acp-options?refresh=true');
    release.forEach(resolve => resolve());
    await Promise.all([background, redundant, forced, duplicate]);
    const later = client.discoverModelCatalog('codebuddy', 's1', undefined, true);
    await vi.waitFor(() => expect(release).toHaveLength(3));
    release[2]();
    await later;
    expect(release).toHaveLength(3);
  });

  it('bounds a stalled native catalog and ignores its late result without selecting a fake model', async () => {
    vi.useFakeTimers();
    try {
      let finish!: (catalog: unknown) => void;
      discoverHostModelsNative.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
      const pending = client.discoverModelCatalog('claude-code', 'original', 'claude-code');
      await vi.advanceTimersByTimeAsync(8000);
      const result = await pending;
      expect(result).toMatchObject({ models: [], currentModel: '', efforts: [] });
      finish({ backend: 'claude-code', models: [{ value: 'late', label: 'Late' }] });
      await vi.advanceTimersByTimeAsync(0);
      expect(result.models).toEqual([]);
      expect(mockFetch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds slow Codex session discovery without consulting the ambient host or another provider', async () => {
    vi.useFakeTimers();
    try {
      const origin = 'http://127.0.0.1:7474';
      const client = new CueMeshClient(origin, origin);
      let finish!: (value: Response) => void;
      mockFetch.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
      const pending = client.discoverModelCatalog('codex', 'original', 'codex');
      await vi.advanceTimersByTimeAsync(20000);
      const result = await pending;
      expect(result).toMatchObject({ models: [], currentModel: '', efforts: [], unconfirmed: true });
      expect(mockFetch).toHaveBeenCalledExactlyOnceWith(origin + '/api/v1/sessions/original/acp-options',
        expect.objectContaining({ method: 'GET', redirect: 'error' }));
      finish(jsonResponse({ configOptions: [] }));
      await vi.advanceTimersByTimeAsync(0);
      expect(result.models).toEqual([]);
      expect(discoverHostModelsNative).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores an old catalog after switching away and back to the same endpoint', async () => {
    const url = 'http://127.0.0.1:7474';
    const client = new CueMeshClient(url, url);
    discoverHostModelsNative.mockResolvedValue({
      backend: 'claude-code', models: [{value: 'sonnet', label: 'Sonnet'}], efforts: [],
    });
    const old = await client.discoverModelCatalog('dcc-main', 'one', 'claude-code');
    expect(old.preferenceScope).toBeDefined();
    client.rememberModelSelection(old, 'dcc-main', 'two');
    expect(store.size).toBe(0);
    client.setEndpoint('http://127.0.0.1:19787');
    client.setEndpoint(url);
    client.rememberModelSelection(old, 'dcc-main', 'one');
    expect(store.size).toBe(0);
    const fresh = await client.discoverModelCatalog('dcc-main', 'one', 'claude-code');
    client.rememberModelSelection(fresh, 'dcc-main', 'one');
    expect(store.size).toBeGreaterThan(0);
  });

  it('keeps credentials only when a status refresh confirms the same endpoint', async () => {
    const origin = 'http://127.0.0.1:7474';
    const client = new CueMeshClient(origin, origin, 'fixture-token-a');
    client.setEndpoint(origin + '/');
    mockFetch.mockResolvedValueOnce(jsonResponse({agents: []}));
    await client.listAgents();
    expect(new Headers(mockFetch.mock.calls[0][1].headers).get('authorization')).toBe('Bearer fixture-token-a');
    client.setEndpoint('http://127.0.0.1:17999');
    mockFetch.mockResolvedValueOnce(jsonResponse({agents: []}));
    await client.listAgents();
    expect(new Headers(mockFetch.mock.calls[1][1].headers).has('authorization')).toBe(false);
  });

  beforeEach(() => {
    store.clear();
    vi.stubGlobal('window', { localStorage: localStorageStub });
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('uses the saved agent profile when a new device has no browser preference', async () => {
    const c = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
    mockFetch.mockResolvedValueOnce(jsonResponse({agents: [{id: 'dcc-main', model: 'hy-eval/hy4-flash'}]}));
    await c.listAgents();
    discoverHostModelsNative.mockResolvedValueOnce({
      backend: 'claude-code', defaultModel: 'sonnet',
      models: [{value: 'sonnet', label: 'Sonnet'}, {value: 'hy-eval/hy4-flash', label: 'Flash'}],
    });
    const catalog = await c.discoverModelCatalog('dcc-main', 'new', 'claude-code');
    expect(catalog.currentModel).toBe('hy-eval/hy4-flash');
  });

  it('does not let an older agent list replace a confirmed model write', async () => {
    const origin = 'http://127.0.0.1:7474';
    const client = new CueMeshClient(origin, origin);
    const id = 'voxy-lead';
    const before = 'hy-eval/hy4';
    const after = 'hy-eval/hy4-flash';
    let finish!: (value: Response) => void;
    mockFetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(Response.json({ id, model: before }, { headers: { ETag: '"1"' } }))
      .mockResolvedValueOnce(Response.json({ id, model: after }, { headers: { ETag: '"2"' } }))
      .mockResolvedValueOnce(Response.json({ models: [before, after] }));
    const listing = client.listAgents();
    await client.setAgentModel(id, after);
    finish(Response.json({ agents: [{ id, model: before }] }));
    expect((await listing)[0].model).toBe(after);
    expect((await client.discoverModelCatalog(id, 'new', 'claude-code')).currentModel).toBe(after);
  });

  it('does not copy choices or credential material between accounts on one endpoint', async () => {
    const url = 'https://example.invalid';
    const client = new CueMeshClient(url, url, 'first-private-test-credential');
    const options = { backend: 'claude-code', defaultModel: 'sonnet',
      models: [{value: 'sonnet', label: 'Sonnet'}, {value: 'hy-eval/hy4-flash', label: 'Flash'}] };
    discoverHostModelsNative.mockResolvedValue(options);
    mockFetch.mockResolvedValueOnce(jsonResponse({account_id:'alice'}));
    const first = await client.discoverModelCatalog('dcc-main','s1','claude-code');
    client.rememberModelSelection({...first,currentModel:'hy-eval/hy4-flash'}, 'dcc-main','s1');
    client.setEndpoint(url,'second-private-test-credential');
    mockFetch.mockResolvedValueOnce(jsonResponse({account_id:'bob'}));
    const second = await client.discoverModelCatalog('dcc-main','s1','claude-code');
    expect(second.currentModel).toBe('sonnet');
    expect(JSON.stringify([...store])).not.toContain('private-test-credential');
    expect(store.size).toBeGreaterThan(0);
  });

  it('uses the current session ACP value before a stale local preference', async () => {
    const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
    store.set(
      sessionPref('stale'),
      JSON.stringify({ model: 'retired', effort: 'extreme', tier: 'turbo', savedAt: Date.now() }),
    );
    discoverHostModelsNative.mockResolvedValueOnce(null);
    mockFetch.mockImplementation((async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/acp-options')) {
        return jsonResponse({
          configOptions: [
            {
              id: 'model',
              category: 'model',
              currentValue: 'hy-eval/hy4-flash',
              options: [{ value: 'hy-eval/hy4-flash', name: 'HY4 Flash' }],
            },
            {
              id: 'thought_level',
              category: 'thought_level',
              currentValue: 'high',
              options: [{ value: 'high', name: 'High' }],
            },
          ],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch);

    const catalog = await client.discoverModelCatalog('agent-a', 'ses-a', 'claude-code');
    expect(mockFetch.mock.calls.some(([url]) => String(url).includes('/acp-options'))).toBe(true);
    expect(catalog.source).toBe('acp_options');
    expect(catalog.currentModel).toBe('hy-eval/hy4-flash');
    expect(catalog.currentEffort).toBe('high');
  });

  it('rejects invalid old values and keeps a different agent preference separate', async () => {
    const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
    store.set(
      prefKey(['local', 'http://127.0.0.1:7474', 'codex', 'agent-a', 'ses-a']),
      JSON.stringify({ model: 'retired', effort: 'extreme', tier: 'turbo', savedAt: Date.now() }),
    );
    store.set(
      prefKey(['local', 'http://127.0.0.1:7474', 'codex', 'agent-b', 'ses-a']),
      JSON.stringify({ model: 'hy-eval/hy4-flash', effort: 'high', tier: 'standard', savedAt: Date.now() }),
    );
    discoverHostModelsNative.mockResolvedValueOnce({
      backend: 'codex',
      models: [{ value: 'gpt-5', label: 'GPT-5' }, { value: 'hy-eval/hy4-flash', label: 'HY4 Flash' }],
      efforts: [{ value: 'high', label: 'High' }],
    });
    const stale = await client.discoverModelCatalog('agent-a', 'ses-a', 'codex');
    expect(stale.currentModel).toBe('gpt-5');
    expect(stale.currentEffort).toBe('high');

    discoverHostModelsNative.mockResolvedValueOnce({
      backend: 'codex',
      models: [{ value: 'gpt-5', label: 'GPT-5' }, { value: 'hy-eval/hy4-flash', label: 'HY4 Flash' }],
      efforts: [{ value: 'high', label: 'High' }],
    });
    const fresh = await client.discoverModelCatalog('agent-b', 'ses-a', 'codex');
    expect(fresh.currentModel).toBe('hy-eval/hy4-flash');
  });

  it('restores a saved choice from native discovery when the agent advertises no run-options', async () => {
    const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
    store.set(
      prefKey(['local', 'http://127.0.0.1:7474', 'codex', 'agent-a', 'ses-a']),
      JSON.stringify({
        model: 'hy-eval/hy4-flash',
        effort: 'high',
        tier: 'standard',
        savedAt: Date.now(),
      }),
    );
    store.set('dcc_selected_model_codex', 'old-codex-model');
    // The agent is consulted first, but advertises no options; native discovery
    // is the fallback that restores the saved choice.
    mockFetch.mockImplementation((async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/run-options')) return jsonResponse({ models: [] });
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch);
    discoverHostModelsNative.mockResolvedValueOnce({
      backend: 'codex',
      defaultModel: 'gpt-5',
      models: [{ value: 'gpt-5', label: 'GPT-5' }, { value: 'hy-eval/hy4-flash', label: 'HY4 Flash' }],
      efforts: [{ value: 'high', label: 'High' }],
    });

    const catalog = await client.discoverModelCatalog('agent-a', 'ses-a', 'codex');
    expect(catalog.currentModel).toBe('hy-eval/hy4-flash');
    expect(catalog.currentEffort).toBe('high');
    expect(discoverHostModelsNative).toHaveBeenCalled();
  });

  it('uses the Claude-CLI agent run-options despite a stale Codex backend override', async () => {
    const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
    // Reproduces the reported state: a saved local Codex model and an invalid
    // "fast" tier, while the agent's ACP runtime only advertises Claude options.
    store.set(
      prefKey(['local', 'http://127.0.0.1:7474', 'codex', 'voxy-lead', 'personal_voxy-lead']),
      JSON.stringify({
        model: 'tencent/deepseek-v4.1-flash',
        effort: 'medium',
        tier: 'fast',
        savedAt: Date.now(),
      }),
    );
    // The host registry would otherwise present the unavailable local model.
    discoverHostModelsNative.mockResolvedValueOnce({
      backend: 'codex',
      models: [{ value: 'tencent/deepseek-v4.1-flash', label: 'DeepSeek' }],
      efforts: [{ value: 'medium', label: 'Medium' }],
    });
    mockFetch.mockImplementation((async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/agents/voxy-lead/run-options')) {
        return jsonResponse({
          models: ['claude-sonnet-4-6', 'claude-opus-4-6', 'sonnet'],
          model_labels: { 'claude-sonnet-4-6': 'Sonnet 4.6' },
          efforts: ['low', 'medium', 'high'],
          tiers: ['standard'],
          fast_models: [],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch);

    const catalog = await client.discoverModelCatalog(
      'voxy-lead', 'personal_voxy-lead', 'codex',
    );

    expect(catalog.source).toBe('run_options');
    expect(catalog.models.map((m) => m.value)).toEqual([
      'claude-sonnet-4-6', 'claude-opus-4-6', 'sonnet',
    ]);
    // The stale local model and unsupported tier are both filtered out.
    expect(catalog.currentModel).toBe('claude-sonnet-4-6');
    expect(catalog.currentTier).toBe('standard');
    expect(catalog.preferenceScope?.backend).toBe('claude-code');
    // The authoritative agent options short-circuit host discovery.
    expect(discoverHostModelsNative).not.toHaveBeenCalled();
  });

  it('infers claude-code backend when pure Anthropic options include default', async () => {
    const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
    mockFetch.mockImplementation((async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/agents/voxy-lead/run-options')) {
        return jsonResponse({
          models: ['default', 'claude-sonnet-4-6', 'sonnet'],
          efforts: ['medium', 'high'],
          tiers: ['standard'],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch);

    const catalog = await client.discoverModelCatalog(
      'voxy-lead', 'personal_voxy-lead', 'codex',
    );

    expect(catalog.preferenceScope?.backend).toBe('claude-code');
  });

  it('keeps codex backend when options only contain default', async () => {
    const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
    mockFetch.mockImplementation((async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/agents/voxy-lead/run-options')) {
        return jsonResponse({
          models: ['default'],
          efforts: ['medium'],
          tiers: ['standard'],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch);

    const catalog = await client.discoverModelCatalog(
      'voxy-lead', 'personal_voxy-lead', 'codex',
    );

    expect(catalog.preferenceScope?.backend).toBe('codex');
  });

  it('filters stale sonnet preference and profile model on a confirmed Codex catalog', async () => {
    const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
    // Stale legacy key shared across backends plus a stale agent profile model.
    store.set('dcc_selected_model_voxy-lead', 'sonnet');
    mockFetch.mockImplementation((async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/agents') && !url.includes('/run-options')) {
        return jsonResponse({ agents: [{ id: 'voxy-lead', model: 'sonnet' }] });
      }
      if (url.includes('/api/v1/agents/voxy-lead/run-options')) {
        return jsonResponse({
          models: ['default', 'sonnet', 'gpt-6.1-codex'],
          efforts: ['medium', 'high'],
          tiers: ['standard'],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch);

    await client.listAgents();
    const catalog = await client.discoverModelCatalog(
      'voxy-lead', 'personal_voxy-lead', 'codex',
    );

    expect(catalog.currentModel).toBe('gpt-6.1-codex');
    expect(catalog.preferenceScope?.backend).toBe('codex');
  });

  it('filters stale sonnet preference stored under a scoped Codex key', async () => {
    const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
    store.set(
      prefKey(['local', 'http://127.0.0.1:7474', 'codex', 'voxy-lead', 'personal_voxy-lead']),
      JSON.stringify({
        model: 'sonnet',
        effort: 'medium',
        tier: 'standard',
        savedAt: Date.now(),
      }),
    );
    mockFetch.mockImplementation((async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/agents/voxy-lead/run-options')) {
        return jsonResponse({
          models: ['default', 'sonnet', 'gpt-6.1-codex'],
          efforts: ['medium'],
          tiers: ['standard'],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch);

    const catalog = await client.discoverModelCatalog(
      'voxy-lead', 'personal_voxy-lead', 'codex',
    );

    expect(catalog.currentModel).toBe('gpt-6.1-codex');
  });

  it('restores model, effort, and tier from the bridge catalog', async () => {
    const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
    store.set(
      prefKey(['local', 'http://127.0.0.1:7474', 'codex', 'agent-a', 'ses-a']),
      JSON.stringify({
        model: 'hy-eval/hy4-flash',
        effort: 'high',
        tier: 'standard',
        savedAt: Date.now(),
      }),
    );
    discoverHostModelsNative.mockResolvedValueOnce(null);
    mockFetch.mockImplementation((async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/models/catalog')) {
        return jsonResponse({
          backend: 'codex',
          defaultModel: 'gpt-5',
          models: [{ value: 'gpt-5', label: 'GPT-5' }, { value: 'hy-eval/hy4-flash', label: 'HY4 Flash' }],
          efforts: [{ value: 'high', label: 'High' }],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch);

    const catalog = await client.discoverModelCatalog('agent-a', 'ses-a', 'codex');
    expect(catalog.currentModel).toBe('hy-eval/hy4-flash');
    expect(catalog.currentEffort).toBe('high');
  });
});
