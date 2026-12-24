import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CueMeshClient, cuemeshClient } from '../api/cuemeshClient';
import { useWorkbenchStore } from './useWorkbenchStore';
import { discoverHostModelsNative } from '../api/workbenchCommands';

vi.mock('../api/workbenchCommands', async (load) => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  discoverHostModelsNative: vi.fn(),
}));

const url = 'http://127.0.0.1:7474';
const hy = 'hy-eval/hy4-flash';
const initial = useWorkbenchStore.getState();
const cache = new Map<string, string>();
const freshClient = () => new CueMeshClient(url, url);
const runtime = {
  backend: 'claude-code' as const,
  models: [{ value: 'sonnet', label: 'Sonnet' }, { value: hy, label: 'HY Eval' }],
  efforts: [{ value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }],
  defaultModel: 'sonnet',
};

beforeEach(() => {
  cache.clear();
  // A running local service must not replace the catalog supplied by this fixture.
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ models: [] })));

  vi.stubGlobal('window', {
    localStorage: {
      getItem: (name: string) => cache.get(name) ?? null,
      setItem: (key: string, val: string) => { cache.set(key, val); },
      removeItem: (key: string) => cache.delete(key),
    },
  });
  vi.mocked(discoverHostModelsNative).mockResolvedValue(runtime);
  cuemeshClient.setEndpoint(url);
});

afterEach(() => {
  useWorkbenchStore.setState(initial, true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('model selections across a real store write and new CueMesh client', () => {
  it('discards settings from a catalog belonging to a previous endpoint', async () => {
    const patch = vi.spyOn(cuemeshClient, 'setAgentModel').mockResolvedValue(undefined);
    const catalog = await cuemeshClient.discoverModelCatalog('dcc-main', undefined, 'claude-code');
    useWorkbenchStore.setState({
      activeAgentId: 'dcc-main', activeThreadId: null, threads: [], modelCatalog: catalog,
    });
    cuemeshClient.setEndpoint('http://127.0.0.1:19787');
    await useWorkbenchStore.getState().selectModelOption(hy);
    await useWorkbenchStore.getState().selectEffortOption('high');
    expect(patch).not.toHaveBeenCalled();
    expect(cache.size).toBe(0);
    expect(useWorkbenchStore.getState().modelCatalog).toBe(catalog);
  });

  it('restores a valid HY Eval model and effort without mixing runtime identities', async () => {
    const patch = vi.spyOn(cuemeshClient, 'setAgentModel').mockResolvedValue(undefined);
    const catalog = await cuemeshClient.discoverModelCatalog('dcc-main', undefined, 'claude-code');
    useWorkbenchStore.setState({
      activeAgentId: 'dcc-main', activeThreadId: null, threads: [], modelCatalog: catalog,
    });
    const before = useWorkbenchStore.getState().modelCatalogRequestId;
    await useWorkbenchStore.getState().selectModelOption(hy);
    await useWorkbenchStore.getState().selectEffortOption('high');
    expect(patch).toHaveBeenCalledWith('dcc-main', hy);
    expect(useWorkbenchStore.getState().modelCatalogRequestId).toBeGreaterThan(before);
    const reloaded = await freshClient().discoverModelCatalog('dcc-main', 'fresh-session', 'claude-code');
    expect(reloaded).toMatchObject({currentModel:hy,currentEffort:'high',currentTier:'standard'});
    const other = await freshClient().discoverModelCatalog('other', 'fresh-session', 'claude-code');
    expect(other.currentModel).toBe('sonnet');
    const different = await freshClient().discoverModelCatalog('dcc-main', 'fresh-session', 'codex');
    expect(different.currentModel).toBe('sonnet');
  });

  it('remembers each session separately, including when a newer session changes its default', async () => {
    const c = freshClient();
    const first = await c.discoverModelCatalog('dcc-main', 's1', 'claude-code');
    c.rememberModelSelection({...first,currentModel:hy},'dcc-main','s1');
    const other = await c.discoverModelCatalog('dcc-main', 's2', 'claude-code');
    c.rememberModelSelection({...other,currentModel:'sonnet'},'dcc-main','s2');
    expect((await freshClient().discoverModelCatalog('dcc-main','s1','claude-code')).currentModel).toEqual(hy);
    expect((await freshClient().discoverModelCatalog('dcc-main','s2','claude-code')).currentModel).toEqual('sonnet');
  });

  it('discards a model removed from the current catalog', async () => {
    const client = freshClient();
    const options = await client.discoverModelCatalog('dcc-main', 's1','claude-code');
    client.rememberModelSelection({...options,currentModel:hy},'dcc-main','s1');
    vi.mocked(discoverHostModelsNative).mockResolvedValue({...runtime,models:[runtime.models[0]]});
    expect((await freshClient().discoverModelCatalog('dcc-main','s1','claude-code')).currentModel).toEqual('sonnet');
  });

  it('keeps a successful ACP session switch when profile persistence is unsupported', async () => {
    const sessionPatch = vi.spyOn(cuemeshClient, 'setSessionAcpOption').mockResolvedValue(undefined);
    const profilePatch = vi.spyOn(cuemeshClient, 'setAgentModel').mockRejectedValue(new Error('HTTP 405'));
    vi.spyOn(cuemeshClient, 'isCurrentModelCatalog').mockReturnValue(true);
    const baseThread = useWorkbenchStore.getState().threads[0];
    const catalog = {
      source: 'acp_options' as const,
      models: [{ value: 'sonnet', label: 'Sonnet' }, { value: hy, label: 'HY Eval' }],
      currentModel: 'sonnet',
      efforts: [{ value: 'medium', label: 'Medium' }],
      currentEffort: 'medium',
      tiers: ['standard'],
      currentTier: 'standard',
      modelConfigId: 'model',
      effortConfigId: 'reasoning_effort',
    };
    useWorkbenchStore.setState({
      activeAgentId: 'dcc-main',
      activeThreadId: 's1',
      threads: [{ ...baseThread, id: 's1', cuemeshSessionId: 's1', agentId: 'dcc-main' }],
      modelCatalog: catalog,
    });

    await useWorkbenchStore.getState().selectModelOption(hy);

    expect(sessionPatch).toHaveBeenCalledWith('s1', 'model', hy);
    expect(profilePatch).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe(hy);
  });
});
