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

import { CueMeshClient, mapCueMeshModelCatalog } from './cuemeshClient';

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
  it('bounds a stalled native catalog and ignores its late result without selecting a fake model', async () => {
    vi.useFakeTimers();
    try {
      let finish!: (catalog: unknown) => void;
      discoverHostModelsNative.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
      const pending = client.discoverModelCatalog('codex', 'original', 'codex');
      await vi.advanceTimersByTimeAsync(8000);
      const result = await pending;
      expect(result).toMatchObject({ models: [], currentModel: '', efforts: [] });
      finish({ backend: 'codex', models: [{ value: 'late', label: 'Late' }] });
      await vi.advanceTimersByTimeAsync(0);
      expect(result.models).toEqual([]);
      // Only the unified catalog probe ran; the stalled native step issued no fetch.
      expect(mockFetch.mock.calls.map(([url]) => String(url))).toEqual([
        'http://127.0.0.1:7474/api/v1/models/catalog?agent=codex',
      ]);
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

describe('CueMeshClient unified CueMesh model catalog', () => {
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('window', { localStorage: localStorageStub });
    mockFetch.mockReset();
    discoverHostModelsNative.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const unified = {
    agent: 'voxy-lead',
    default_model: 'claude-opus-4-6',
    models: [
      { value: 'claude-sonnet-4-6', label: 'Sonnet 4.6', provider: 'anthropic',
        source: 'run_options', vision: true, default: false },
      { value: 'claude-opus-4-6', label: 'Opus 4.6', provider: 'anthropic',
        source: 'host_config', vision: true, default: false },
      { value: 'local/qwen', label: 'Qwen', provider: 'ollama',
        source: 'local_service', vision: false, default: true },
    ],
    efforts: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }],
    tiers: ['standard', 'fast'],
    sources: ['run_options', 'host_config', 'local_service'],
    generated_at: '2026-12-25T00:00:00Z',
  };

  it('prefers the CueMesh catalog and skips every legacy source', async () => {
    const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
    mockFetch.mockImplementation((async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/v1/models/catalog?agent=voxy-lead')) return jsonResponse(unified);
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch);

    const catalog = await client.discoverModelCatalog('voxy-lead', 'ses-a', 'claude-code');
    expect(catalog.source).toBe('cuemesh_catalog');
    expect(catalog.models.map((m) => m.value)).toEqual([
      'claude-sonnet-4-6', 'claude-opus-4-6', 'local/qwen',
    ]);
    expect(catalog.models[0]).toMatchObject({ provider: 'anthropic', origin: 'run_options', vision: true });
    expect(catalog.models[2].vision).toBe(false);
    expect(catalog.currentModel).toBe('claude-opus-4-6');
    expect(catalog.efforts.map((e) => e.value)).toEqual(['low', 'high']);
    expect(catalog.currentEffort).toBe('low');
    expect(catalog.tiers).toEqual(['standard', 'fast']);
    expect(catalog.currentTier).toBe('standard');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(discoverHostModelsNative).not.toHaveBeenCalled();
  });

  it('uses the entry flagged default when default_model is missing or unknown', async () => {
    const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
    mockFetch.mockResolvedValueOnce(jsonResponse({ ...unified, default_model: 'retired-model' }));
    const catalog = await client.discoverModelCatalog('voxy-lead', 'ses-a', 'claude-code');
    expect(catalog.currentModel).toBe('local/qwen');
  });

  it('keeps a remembered choice ahead of the catalog default', async () => {
    const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
    store.set(
      prefKey(['local', 'http://127.0.0.1:7474', 'claude-code', 'voxy-lead', 'ses-a']),
      JSON.stringify({ model: 'claude-sonnet-4-6', effort: 'high', tier: 'fast', savedAt: Date.now() }),
    );
    mockFetch.mockResolvedValueOnce(jsonResponse(unified));
    const catalog = await client.discoverModelCatalog('voxy-lead', 'ses-a', 'claude-code');
    expect(catalog.source).toBe('cuemesh_catalog');
    expect(catalog.currentModel).toBe('claude-sonnet-4-6');
    expect(catalog.currentEffort).toBe('high');
    expect(catalog.currentTier).toBe('fast');
  });

  it('falls back to the existing chain when CueMesh answers 404', async () => {
    const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
    mockFetch.mockImplementation((async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/models/catalog')) {
        return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
      }
      if (url.includes('/api/v1/agents/voxy-lead/run-options')) {
        return jsonResponse({ models: ['claude-sonnet-4-6', 'sonnet'], efforts: ['medium'], tiers: ['standard'] });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch);

    const catalog = await client.discoverModelCatalog('voxy-lead', 'ses-a', 'claude-code');
    expect(catalog.source).toBe('run_options');
    expect(catalog.currentModel).toBe('claude-sonnet-4-6');
    expect(mockFetch.mock.calls.map(([url]) => String(url))[0]).toContain('/api/v1/models/catalog?agent=voxy-lead');
  });

  it('falls back to native discovery when the CueMesh catalog lists no models', async () => {
    const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
    mockFetch.mockImplementation((async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/models/catalog')) return jsonResponse({ ...unified, models: [] });
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch);
    discoverHostModelsNative.mockResolvedValueOnce({
      backend: 'codex', defaultModel: 'gpt-5',
      models: [{ value: 'gpt-5', label: 'GPT-5' }], efforts: [],
    });

    const catalog = await client.discoverModelCatalog('codex', 'ses-a', 'codex');
    expect(catalog.source).toBe('run_options');
    expect(catalog.currentModel).toBe('gpt-5');
    expect(discoverHostModelsNative).toHaveBeenCalled();
  });

  it('falls back when the CueMesh catalog does not answer within its short timeout', async () => {
    vi.useFakeTimers();
    try {
      const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:7474');
      mockFetch.mockImplementation(((_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })) as typeof fetch);
      discoverHostModelsNative.mockResolvedValueOnce({
        backend: 'codex', models: [{ value: 'gpt-5', label: 'GPT-5' }], efforts: [],
      });
      const pending = client.discoverModelCatalog('codex', 'ses-a', 'codex');
      await vi.advanceTimersByTimeAsync(2600);
      const catalog = await pending;
      expect(catalog.currentModel).toBe('gpt-5');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('mapCueMeshModelCatalog', () => {
  it('drops blank and duplicate entries and defaults efforts and tiers', () => {
    const mapped = mapCueMeshModelCatalog({
      default_model: null,
      models: [{ value: '' }, { value: 'a' }, { value: 'a', label: 'dup' }, { value: 'b', label: '' }],
    });
    expect(mapped?.models).toEqual([{ value: 'a', label: 'a' }, { value: 'b', label: 'b' }]);
    expect(mapped?.currentModel).toBe('a');
    expect(mapped?.efforts.map((e) => e.value)).toEqual(['low', 'medium', 'high']);
    expect(mapped?.currentEffort).toBe('medium');
    expect(mapped?.tiers).toEqual(['standard']);
    expect(mapCueMeshModelCatalog({ models: [] })).toBeNull();
    expect(mapCueMeshModelCatalog(null)).toBeNull();
  });
});
