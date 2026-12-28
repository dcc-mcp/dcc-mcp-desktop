import { invoke } from '@tauri-apps/api/core';
import { createElement as h, StrictMode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import i18n from '../../i18n';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { FeedView } from './FeedView';

vi.mock('@tauri-apps/api/core', async load => ({
  ...await load<typeof import('@tauri-apps/api/core')>(), invoke: vi.fn(),
}));
vi.mock('@auroraview/agent-ui/feed', () => ({
  AgentDecodedImageCache: {}, AgentFeedViewCache: new Map(),
  AgentProgressiveFeed: ({ items }: { items: { title: string }[] }) => items.map(item => item.title).join(' '),
}));
vi.mock('../../components/RichMarkdown', () => ({ FloatingLinkContextMenu: () => null }));
vi.mock('../../components/WorkbenchAvatar', () => ({ WorkbenchAvatar: () => null }));

const origin = 'http://127.0.0.1:18600';
const desktop = 'http://127.0.0.1:7474';
const fetchedAt = '2026-12-02T08:00:00Z';
const empty = { ok: true, fetchedAt, items: [] };
const article = { id: 'qa-only', title: 'Private article', sourceKind: 'hn', topicTag: 'DCC & 3D AI',
  linkText: 'example.invalid', publishedAt: fetchedAt, linkUrl: 'https://example.invalid/a', metrics: {} };
const full = { ...empty, items: [article] };
const state = useWorkbenchStore.getState;
const initial = state();
const request = vi.fn();
const showToast = vi.fn();
let panel: ReactTestRenderer | undefined;

function native() {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {}, location: new URL(desktop) });
  cuemeshClient.setEndpoint(desktop, '', desktop);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', request);
  useWorkbenchStore.setState({ ...initial, showToast }, true);
  cuemeshClient.setEndpoint(origin, 'qa-a', origin);
});
afterEach(async () => {
  await act(async () => { panel?.unmount(); });
  panel = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetAllMocks();
  cuemeshClient.setEndpoint(desktop, '', 'http://127.0.0.1:17475');
  useWorkbenchStore.setState(initial, true);
});

describe('feed guard at the workbench boundary', () => {
  it.each(['empty', 'unavailable', 'error'])('settles %s once while idle and permits one manual retry', async mode => {
    request.mockImplementationOnce(async () => {
      if (mode === 'error') throw new Error('offline');
      return mode === 'empty' ? Response.json(empty) : new Response(null, { status: 404 });
    }).mockResolvedValueOnce(Response.json(full));
    await act(async () => { panel = create(h(StrictMode, null, h(FeedView))); });
    const topic = panel!.root.findByType('nav').findAllByType('button')
      .find(button => button.findAllByType('span')[0].children[0] === 'DCC & 3D AI');
    await act(async () => { topic!.props.onClick(); await vi.advanceTimersByTimeAsync(120_000); });
    expect(request).toHaveBeenCalledOnce();
    expect(state().feedFetchedAt).toBe(mode === 'empty' ? fetchedAt : null);
    const retry = panel!.root.findByProps({ 'data-feed-status': mode }).findByType('button');
    expect(retry.props.disabled).toBe(false);
    await act(async () => { retry.props.onClick(); await vi.advanceTimersByTimeAsync(120_000); });
    expect(request.mock.calls.map(([url]) => url)).toEqual([origin + '/api/feed', origin + '/api/feed?refresh=1']);
    expect(state()).toMatchObject({ feedLoading: false, feedError: null, feedUnavailable: false,
      feedFetchedAt: fetchedAt, feedItems: [article] });
  });

  it('bounds overlapping bootstrap, panel and refresh callers to one in-flight check', async () => {
    request.mockImplementation(async () => Response.json(empty));
    await Promise.all([state().loadFeed(), state().loadFeed(), state().loadFeed(true)]);
    expect(request).toHaveBeenCalledOnce();
    expect(state().feedLoading).toBe(false);
    await state().loadFeed(true);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('does not check again when the panel mounts after a fresh empty bootstrap', async () => {
    const freshEmpty = { ok: true, fetchedAt: new Date().toISOString(), items: [] };
    request.mockImplementation(async () => Response.json(freshEmpty));
    await state().loadFeed(false);
    await act(async () => { panel = create(h(FeedView)); });
    expect(request).toHaveBeenCalledOnce();
  });

  it('reloads on mount when the last empty fetch is stale', async () => {
    request.mockImplementationOnce(async () => Response.json(empty))
      .mockImplementationOnce(async () => Response.json(full));
    await state().loadFeed(false);
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000 + 1);
    await act(async () => { panel = create(h(FeedView)); });
    expect(request).toHaveBeenCalledTimes(2);
    expect(state().feedItems).toMatchObject([article]);
  });

  it('does not let an in-flight loadFeed overwrite preferences saved concurrently', async () => {
    native();
    let release!: (value: unknown) => void;
    vi.mocked(invoke).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    const pending = state().loadFeed(true);
    const savedPrefs = { ...state().feedPreferences, prompt: 'edited-in-flight' };
    useWorkbenchStore.setState({ feedPreferences: savedPrefs });
    release({ ...full, preferences: { prompt: 'stale-disk-prompt' } });
    await pending;
    expect(state().feedPreferences.prompt).toBe('edited-in-flight');
  });

  it('times out native IPC, retries natively and ignores a late first result', async () => {
    native();
    let release!: (value: unknown) => void;
    vi.mocked(invoke).mockReturnValueOnce(new Promise(resolve => { release = resolve; }))
      .mockResolvedValueOnce(full);
    const pending = state().loadFeed();
    await vi.advanceTimersByTimeAsync(30_000);
    const first = state();
    await state().loadFeed(true);
    release({ ...empty, fetchedAt: '2022-01-01T00:00:00Z' });
    await pending;
    expect(first.feedLoading).toBe(false);
    expect(first.feedError).toBeTruthy();
    expect(invoke).toHaveBeenNthCalledWith(2, 'get_feed', { force: true });
    expect(request).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ feedFetchedAt: fetchedAt, feedError: null, feedItems: [article] });
  });

  it('retains a native cached snapshot on cold startup without claiming a successful check', async () => {
    native();
    vi.mocked(invoke).mockResolvedValueOnce({
      ...full, ok: false, unavailable: false, fromCache: true, freshCount: 0, error: 'All curated feed requests failed',
    });
    await state().loadFeed();
    expect(state()).toMatchObject({
      feedLoading: false, feedUnavailable: false, feedFromCache: true, feedFetchedAt: fetchedAt,
      feedItems: [article], feedError: 'All curated feed requests failed', feedFreshCount: 0,
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('distinguishes disabled native sources from an unsupported HTTP feed', async () => {
    native();
    vi.mocked(invoke).mockResolvedValueOnce({
      ok: false, unavailable: true, fromCache: false, fetchedAt: '', items: [], freshCount: 0,
      error: 'No curated feed sources configured',
    });
    await state().loadFeed(true);
    expect(state()).toMatchObject({
      feedLoading: false, feedUnavailable: true, feedItems: [], feedFetchedAt: null, feedError: 'feed_sources_disabled',
    });
    expect(showToast).toHaveBeenLastCalledWith(i18n.t('feed.sourcesDisabled'));
    expect(request).not.toHaveBeenCalled();
  });

  it('retains the good native snapshot when a refresh lacks a valid timestamp', async () => {
    native();
    vi.mocked(invoke).mockResolvedValueOnce(full).mockResolvedValueOnce({ ok: true, items: [] });
    await state().loadFeed();
    await state().loadFeed(true);
    expect(state()).toMatchObject({ feedLoading: false, feedFetchedAt: fetchedAt, feedItems: [article] });
    expect(state().feedError).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });

  it('clears items and unsaved drafts on account switch and drops outstanding results', async () => {
    let release!: (response: Response) => void;
    request.mockResolvedValueOnce(Response.json(full))
      .mockReturnValueOnce(new Promise<Response>(resolve => { release = resolve; }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    await act(async () => { panel = create(h(FeedView)); });
    await act(async () => { panel!.root.findByProps({ title: '自定义热点算法提示词' }).props.onClick(); });
    await act(async () => { panel!.root.findByType('textarea').props.onChange({ target: { value: 'qa-private-draft' } }); });
    let pending!: Promise<void>;
    await act(async () => { pending = state().loadFeed(true); });
    await act(async () => { cuemeshClient.setEndpoint(origin, 'qa-b'); });
    await act(async () => { release(Response.json(full)); await pending; });
    expect(state()).toMatchObject({ feedItems: [], feedFetchedAt: null, feedLoading: false, feedUnavailable: true });
    expect(request).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(panel?.toJSON()).includes('qa-private-draft')).toBe(false);
    expect(showToast).not.toHaveBeenCalled();
  });

  it('never borrows native owner content for an authenticated connection in the desktop shell', async () => {
    native();
    cuemeshClient.setEndpoint(desktop, 'qa-other');
    vi.mocked(invoke).mockImplementation(async cmd => cmd === 'get_feed' ? full :
      { status: 403, headers: {}, body: '' });
    await state().loadFeed();
    expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).toEqual(['cuemesh_workbench_fetch']);
    expect(state().feedItems).toEqual([]);
    expect(state().feedError).toBeTruthy();
  });

  it('drops a late preference update and a pending favorite before changing accounts', async () => {
    native();
    let release!: (value: unknown) => void;
    vi.mocked(invoke).mockResolvedValueOnce(full)
      .mockReturnValueOnce(new Promise(resolve => { release = resolve; }))
      .mockResolvedValueOnce(null);
    await state().loadFeed();
    const save = state().setFeedLayout('xiaohongshu');
    const like = state().toggleLikeFeedItem(state().feedItems[0]);
    cuemeshClient.setEndpoint(origin, 'qa-other', origin);
    release({ ...full, preferences: { prompt: 'previous-account' } });
    await Promise.all([save, like]);
    expect(request).not.toHaveBeenCalled();
    expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).toEqual([
      'get_feed', 'update_feed_preferences', 'toggle_feed_like',
    ]);
    expect(state().feedPreferences.prompt).not.toBe('previous-account');
    expect(state().feedItems).toEqual([]);
  });

  it('never announces a live refresh or new articles for a cached-only native reply', async () => {
    native();
    vi.mocked(invoke).mockResolvedValue({ ...full, fromCache: true, freshCount: 0 });
    await state().loadFeed(true);
    await state().refreshFeedWithPrompt('qa');
    await state().saveFeedTopicTags(state().feedPreferences.topicTags!, { refresh: true });
    expect(state()).toMatchObject({ feedFetchedAt: fetchedAt, feedFromCache: true, feedFreshCount: 0 });
    expect(JSON.stringify(showToast.mock.calls)).not.toMatch(/已实时拉取|已完成实时检查|实时刷新|实时拉取/);
    expect(request).not.toHaveBeenCalled();
  });

  it('releases a timed-out manual refresh with the cached article and original date still visible', async () => {
    request.mockResolvedValueOnce(Response.json(full)).mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValueOnce(Response.json({ ...empty, fetchedAt: '2026-12-03T08:00:00Z' }));
    await act(async () => { panel = create(h(FeedView)); });
    let pending!: Promise<void>;
    await act(async () => { pending = state().loadFeed(true); });
    expect(state().feedLoading).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(state()).toMatchObject({ feedLoading: false, feedFromCache: true, feedFetchedAt: fetchedAt,
      feedItems: [article], feedFreshCount: 0 });
    await pending;
    expect(JSON.stringify(panel?.toJSON())).toContain(article.title);
    const retry = panel!.root.findByProps({ 'data-feed-status': 'error' }).findByType('button');
    expect(retry.props.disabled).toBe(false);
    await act(async () => { retry.props.onClick(); await vi.advanceTimersByTimeAsync(120_000); });
    expect(request).toHaveBeenCalledTimes(3);
    expect(state()).toMatchObject({ feedError: null, feedFetchedAt: '2026-12-03T08:00:00Z', feedItems: [article] });
  });
});
