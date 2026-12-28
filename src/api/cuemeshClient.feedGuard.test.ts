import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CueMeshClient } from './cuemeshClient';
import { FEED_CACHE_STORAGE_KEY, FEED_PREFS_STORAGE_KEY } from '../utils/feedManager';

const origin = 'http://127.0.0.1:18600';
const bridge = 'http://127.0.0.1:18601';
const stamp = '2026-12-04T09:12:00Z';
const item = { id: 'qa-a', title: 'QA article', publishedAt: stamp, topicTag: 'DCC & 3D AI',
  linkText: 'example.invalid', linkUrl: 'https://example.invalid/article', sourceKind: 'hn', metrics: {} };
const saved = { ok: true, fetchedAt: stamp, items: [item], preferences: { prompt: 'qa-private' } };
const request = vi.fn();
const storage = new Map<string, string>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('window', {
    location: new URL(origin + '/?mobile=1'),
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  request.mockReset();
  storage.clear();
});

describe('curated HTTP feed guardrails', () => {
  it('keeps the last good snapshot on unsupported, network and declined refreshes', async () => {
    const client = new CueMeshClient(origin, origin);
    request.mockResolvedValueOnce(Response.json(saved))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ ok: false, items: [], fetchedAt: '2026-12-05T00:00:00Z' }));
    await client.getFeed();
    for (const load of [() => client.getFeed(true), () => client.refreshFeed({ prompt: 'draft' }),
      () => client.updateFeedPreferences({ refresh: true })]) {
      expect(await load()).toMatchObject({ ok: false, fromCache: true, freshCount: 0, fetchedAt: stamp, items: [item] });
    }
    expect(client.readLocalFeedCache()).toMatchObject({ fetchedAt: stamp, items: [item] });
    expect(request.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/api/feed', '/api/feed', '/api/feed/refresh', '/api/feed/preferences',
    ]);
  });

  it.each([
    ['collaboration', { items: [], next_after: 1 }],
    ['missing items', { ok: true, fetchedAt: stamp }],
    ['contradictory status', { ...saved, unavailable: true }],
    ['missing date', { ok: true, items: [] }],
    ['invalid date', { ok: true, items: [], fetchedAt: 'invalid' }],
    ['wrong source', { ...saved, items: [{ ...item, sourceKind: 'collaboration' }] }],
    ['missing topicTag', { ...saved, items: [{ ...item, topicTag: undefined }] }],
    ['non-string linkText', { ...saved, items: [{ ...item, linkText: 42 }] }],
  ])('rejects %s in an HTTP 200 without manufacturing a new snapshot', async (_, body) => {
    const client = new CueMeshClient(origin, origin);
    request.mockResolvedValueOnce(Response.json(body));
    expect(await client.getFeed()).toMatchObject({ ok: false, items: [], fetchedAt: '' });
    expect(client.readLocalFeedCache()).toEqual({ items: [], fetchedAt: null });
  });

  it.each(['fetch', 'json'])('bounds a stalled %s even when abort is ignored and discards late success', async stage => {
    const client = new CueMeshClient(origin, origin);
    let release!: () => void;
    const stalled = new Promise<void>(resolve => { release = resolve; });
    request.mockImplementationOnce(async () => {
      if (stage === 'fetch') await stalled;
      return { ok: true, status: 200, json: async () => { await stalled; return saved; } };
    });
    const done = vi.fn();
    const pending = client.getFeed(true).then(done);
    await vi.advanceTimersByTimeAsync(10_000);
    const settled = done.mock.calls[0]?.[0];
    release();
    await pending;
    expect(settled).toMatchObject({ ok: false, error: 'Feed request timed out', fetchedAt: '' });
    expect(request.mock.calls[0][1].signal.aborted).toBe(true);
    expect(client.readLocalFeedCache().items).toEqual([]);
  });

  it('authenticates only the selected service and never forwards its bearer to a separate bridge', async () => {
    const client = new CueMeshClient(origin, origin, 'qa-a');
    request.mockImplementation(async () => new Response(null, { status: 404 }));
    await client.getFeed();
    await client.refreshFeed({ prompt: 'qa' });
    await client.updateFeedPreferences({ refresh: true });
    for (const [, init] of request.mock.calls) {
      expect(init).toMatchObject({ credentials: 'include', redirect: 'error', cache: 'no-store',
        headers: { Authorization: 'Bearer qa-a' } });
    }
    client.setEndpoint(origin, undefined, bridge);
    await client.getFeed();
    expect(request.mock.lastCall?.[0]).toBe(bridge + '/api/feed');
    expect(request.mock.lastCall?.[1]).toMatchObject({ credentials: 'omit', redirect: 'error' });
    expect(JSON.stringify(request.mock.lastCall)).not.toContain('qa-a');
  });

  it.each(['account', 'endpoint', 'bridge'])('isolates the cache and late results on a change of %s', async change => {
    const client = new CueMeshClient(origin, origin, 'qa-a');
    let release!: (response: Response) => void;
    request.mockResolvedValueOnce(Response.json(saved))
      .mockReturnValueOnce(new Promise<Response>(resolve => { release = resolve; }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    await client.getFeed();
    const pending = client.refreshFeed({ prompt: 'qa-a-draft' });
    if (change === 'account') client.setEndpoint(origin, 'qa-b');
    if (change === 'endpoint') client.setEndpoint(bridge, 'qa-a');
    if (change === 'bridge') client.setEndpoint(origin, undefined, bridge);
    release(Response.json(saved));
    const late = await pending;
    expect(await client.getFeed()).toMatchObject({ ok: false, items: [], fetchedAt: '' });
    expect(late).toMatchObject({ ok: false, items: [] });
    expect(client.readLocalFeedPrefs().prompt).not.toMatch(/qa-/);
    expect(JSON.stringify([...storage])).not.toMatch(/qa-private|qa-a|QA article/);
  });

  it('ignores unowned storage in cookie-authenticated Mobile HTTP mode', async () => {
    storage.set(FEED_CACHE_STORAGE_KEY, JSON.stringify(saved));
    storage.set(FEED_PREFS_STORAGE_KEY, JSON.stringify(saved.preferences));
    request.mockResolvedValueOnce(new Response(null, { status: 404 }));
    const result = await new CueMeshClient().getFeed();
    expect(request).toHaveBeenCalledExactlyOnceWith(origin + '/api/feed', expect.objectContaining({ credentials: 'include' }));
    expect(result).toMatchObject({ ok: false, unavailable: true, items: [], fetchedAt: '' });
    expect(result.preferences.prompt).not.toBe('qa-private');
  });

  it('requires a real receipt on prompt and tag refresh without saving drafts or raw errors', async () => {
    const client = new CueMeshClient(origin, origin, 'qa-a');
    request.mockResolvedValueOnce(Response.json(saved))
      .mockResolvedValueOnce(Response.json({ ok: true, items: [] }))
      .mockResolvedValueOnce(Response.json({ ok: true, fetchedAt: stamp }))
      .mockResolvedValueOnce(Response.json({ ok: false, error: 'qa-internal', preferences: { prompt: 'poisoned' } }));
    await client.getFeed();
    const results = [await client.refreshFeed({ prompt: 'qa-draft' }),
      await client.updateFeedPreferences({ refresh: true }), await client.getFeed(true)];
    for (const result of results) {
      expect(result).toMatchObject({ ok: false, fetchedAt: stamp, items: [item], preferences: saved.preferences });
      expect(result.error).not.toContain('qa-internal');
    }
    expect(client.readLocalFeedPrefs().prompt).toBe(saved.preferences.prompt);
  });

  it('keeps the fetch date independent of a settings-only save or an offline favorite', async () => {
    const client = new CueMeshClient(origin, origin);
    request.mockResolvedValueOnce(Response.json(saved))
      .mockResolvedValueOnce(Response.json({ ...saved, fetchedAt: '2026-12-28T03:00:00Z' }))
      .mockRejectedValueOnce(new Error('offline'));
    await client.getFeed();
    await client.updateFeedPreferences({ layout: 'x', refresh: false });
    expect(client.readLocalFeedCache().fetchedAt).toBe(stamp);
    storage.set(FEED_CACHE_STORAGE_KEY, JSON.stringify({ items: [item] }));
    const local = new CueMeshClient(origin, bridge);
    await local.toggleFeedLike(item.id);
    expect(local.readLocalFeedCache().fetchedAt).toBeNull();
  });

  it('does not count articles restored by a cached-only response as live additions', async () => {
    request.mockResolvedValueOnce(Response.json({ ...saved, fromCache: true, freshCount: 0 }));
    const result = await new CueMeshClient(origin, origin).getFeed(true);
    expect(result).toMatchObject({ ok: true, fromCache: true, freshCount: 0, fetchedAt: stamp, items: [item] });
  });

  it('keeps a managed desktop snapshot separate from a newly selected local bridge', async () => {
    const desktop = 'http://127.0.0.1:7474';
    vi.stubGlobal('window', { ...window, location: new URL(desktop), __TAURI_INTERNALS__: {} });
    const client = new CueMeshClient(desktop, desktop);
    client.writeLocalFeedCache({
      fetchedAt: stamp, preferences: client.readLocalFeedPrefs(), items: [],
    });
    expect(client.readLocalFeedCache().fetchedAt).toBe(stamp);
    client.setEndpoint(desktop, '', bridge);
    expect(client.readLocalFeedCache().fetchedAt).toBeNull();
  });

  it('migrates unscoped browser preferences for a distinct local bridge while isolating Tauri', () => {
    const legacyPrefs = { prompt: 'legacy-browser-prompt', layout: 'xiaohongshu' };
    storage.set(FEED_PREFS_STORAGE_KEY, JSON.stringify(legacyPrefs));
    const browserClient = new CueMeshClient(origin, bridge);
    expect(browserClient.readLocalFeedPrefs().prompt).toBe('legacy-browser-prompt');
    expect(JSON.parse(storage.get(`${FEED_PREFS_STORAGE_KEY}:${origin}:${bridge}`)!)).toMatchObject({
      prompt: 'legacy-browser-prompt',
    });

    // Already-scoped preferences win over unscoped legacy values.
    storage.set(`${FEED_PREFS_STORAGE_KEY}:${origin}:${bridge}`, JSON.stringify({ prompt: 'scoped-prompt' }));
    expect(browserClient.readLocalFeedPrefs().prompt).toBe('scoped-prompt');

    // Alternate Tauri bridges must never read the managed desktop's unscoped key.
    const desktop = 'http://127.0.0.1:7474';
    vi.stubGlobal('window', { ...window, location: new URL(desktop), __TAURI_INTERNALS__: {} });
    const tauriAlt = new CueMeshClient(desktop, bridge);
    expect(tauriAlt.readLocalFeedPrefs().prompt).not.toBe('legacy-browser-prompt');
  });
});
