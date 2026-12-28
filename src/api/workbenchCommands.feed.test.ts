import { afterEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import {
  invokeNativeDeleteBotBinding,
  invokeNativeDispatchFeedToChannels,
  invokeNativeGetFeed,
  invokeNativeListBotBindings,
  invokeNativeRefreshFeed,
  invokeNativeSaveBotBinding,
  invokeNativeToggleFeedLike,
  invokeNativeUpdateFeedPreferences,
} from './workbenchCommands';

afterEach(() => {
  invokeMock.mockReset();
  vi.unstubAllGlobals();
});

describe('native feed IPC wrappers', () => {
  it('returns null outside Tauri runtime', async () => {
    vi.stubGlobal('window', {});

    expect(await invokeNativeGetFeed(true)).toBeNull();
    expect(await invokeNativeRefreshFeed({ prompt: 'rigging' })).toBeNull();
    expect(await invokeNativeUpdateFeedPreferences({ prompt: 'maya' })).toBeNull();
    expect(await invokeNativeToggleFeedLike('item-1')).toBeNull();
    expect(await invokeNativeListBotBindings()).toBeNull();
    expect(await invokeNativeSaveBotBinding({ botName: 'Team Bot' })).toBeNull();
    expect(await invokeNativeDeleteBotBinding('bind-1')).toBeNull();
    expect(await invokeNativeDispatchFeedToChannels({ limit: 3 })).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('forwards feed calls to Tauri invoke with normalized arguments', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    const feed = { ok: true, items: [], fetchedAt: '2026-12-28T00:00:00Z' };
    invokeMock
      .mockResolvedValueOnce(feed)
      .mockResolvedValueOnce(feed)
      .mockResolvedValueOnce(feed)
      .mockResolvedValueOnce(feed)
      .mockResolvedValueOnce({ ok: true, id: 'item-1', liked: true, likedIds: ['item-1'] })
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'bind-1' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce({ ok: true, dispatchedAt: '2026-12-28T00:00:00Z', itemCount: 0, results: [] })
      .mockResolvedValueOnce({ ok: true, dispatchedAt: '2026-12-28T00:00:00Z', itemCount: 1, results: [] });

    expect(await invokeNativeGetFeed()).toEqual(feed);
    expect(await invokeNativeRefreshFeed()).toEqual(feed);
    expect(await invokeNativeRefreshFeed({ prompt: 'usd' })).toEqual(feed);
    expect(await invokeNativeUpdateFeedPreferences({ prompt: 'usd', refresh: true })).toEqual(feed);
    expect(await invokeNativeToggleFeedLike('item-1')).toEqual({
      ok: true,
      id: 'item-1',
      liked: true,
      likedIds: ['item-1'],
    });
    expect(await invokeNativeListBotBindings()).toEqual([]);
    expect(await invokeNativeSaveBotBinding({ id: 'bind-1' })).toEqual([{ id: 'bind-1' }]);
    expect(await invokeNativeDeleteBotBinding('bind-1')).toEqual([]);
    expect(await invokeNativeDispatchFeedToChannels()).toMatchObject({ ok: true, itemCount: 0 });
    expect(
      await invokeNativeDispatchFeedToChannels({ channelIds: ['c1'], topicFilter: 'dcc', limit: 2 }),
    ).toMatchObject({ ok: true, itemCount: 1 });

    expect(invokeMock.mock.calls).toEqual([
      ['get_feed', { force: false }],
      ['refresh_feed', { patch: null }],
      ['refresh_feed', { patch: { prompt: 'usd' } }],
      ['update_feed_preferences', { patch: { prompt: 'usd', refresh: true } }],
      ['toggle_feed_like', { id: 'item-1' }],
      ['list_bot_bindings'],
      ['save_bot_binding', { binding: { id: 'bind-1' } }],
      ['delete_bot_binding', { bindingId: 'bind-1' }],
      ['dispatch_feed_to_channels', { channelIds: null, topicFilter: null, limit: null }],
      ['dispatch_feed_to_channels', { channelIds: ['c1'], topicFilter: 'dcc', limit: 2 }],
    ]);
  });

  it('swallows Tauri invoke errors for safe fallback reads and updates', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    invokeMock.mockRejectedValue(new Error('ipc unavailable'));

    expect(await invokeNativeGetFeed(true)).toBeNull();
    expect(await invokeNativeRefreshFeed()).toBeNull();
    expect(await invokeNativeUpdateFeedPreferences({ prompt: 'blender' })).toBeNull();
    expect(await invokeNativeToggleFeedLike('item-2')).toBeNull();
    expect(await invokeNativeListBotBindings()).toBeNull();
  });
});
