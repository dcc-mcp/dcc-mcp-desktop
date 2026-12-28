import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import React, { act } from 'react';
import renderer from 'react-test-renderer';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function renderTreeJson(element) {
  let tree;
  act(() => {
    tree = renderer.create(element);
  });
  const serialized = JSON.stringify(tree.toJSON());
  act(() => {
    tree.unmount();
  });
  return serialized;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

async function bundleVirtualEntry(stdinContents) {
  const result = await esbuild.build({
    stdin: {
      contents: stdinContents,
      resolveDir: repoRoot,
      loader: 'tsx',
    },
    bundle: true,
    loader: { '.css': 'empty' },
    jsx: 'automatic',
    format: 'esm',
    platform: 'node',
    write: false,
    plugins: [
      {
        name: 'resolve-node-modules-for-feed-tests',
        setup(build) {
          build.onResolve({ filter: /\.\.\/i18n$/ }, () => ({
            path: 'virtual-i18n',
            namespace: 'stub-i18n',
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub-i18n' }, () => ({
            contents:
              'export default { language: "zh-CN", t: (k) => k }; export const normalizeLocaleCode = (v) => v || "zh-CN"; export const setAppLocale = async () => {}; export const getLocaleMeta = () => ({ code: "zh-CN", nativeName: "简体中文" }); export const getAvailableLocales = () => [];',
            loader: 'js',
          }));
          build.onResolve({ filter: /^react-i18next$/ }, () => ({
            path: 'virtual-react-i18next',
            namespace: 'stub-react-i18next',
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub-react-i18next' }, () => ({
            contents:
              'export const useTranslation = () => ({ t: (k) => ({ "bots.platformFeishu": "飞书机器人", "bots.platformDingtalk": "钉钉机器人", "bots.platformWecom": "企微机器人", "bots.platformWechat": "微信通道", "bots.platformWebhook": "Webhook 桥接" }[k] || k) });',
            loader: 'js',
          }));
          build.onResolve({ filter: /^[^./]/ }, (args) => {
            if (
              args.kind === 'entry-point' ||
              path.isAbsolute(args.path) ||
              args.path.startsWith('@auroraview/agent-ui') ||
              args.path === '@dcc-mcp/live-call' ||
              args.path.startsWith('@dcc-mcp/live-call/')
            ) {
              return null;
            }
            return {
              path: pathToFileURL(require.resolve(args.path)).href,
              external: true,
            };
          });
        },
      },
    ],
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

const sharedFeedBundlePromise = bundleVirtualEntry(`
  export * as feedManager from './src/utils/feedManager.ts';
  export { cuemeshClient } from './src/api/cuemeshClient.ts';
  export { useWorkbenchStore } from './src/stores/useWorkbenchStore.ts';
  export { FeedView } from './src/windows/main/FeedView.tsx';
  export { FeedSubscriptionSettingsCard } from './src/windows/main/settings/FeedSubscriptionSettingsCard.tsx';
`);

function makeFeedItem(overrides = {}) {
  return {
    id: overrides.id || 'gh_100',
    sourceKind: overrides.sourceKind || 'github',
    topicTag: overrides.topicTag || 'DCC & 3D AI',
    title: overrides.title || 'OpenUSD Blender MCP Bridge',
    summaryBeforeLink: 'GitHub 热门更新 ',
    linkText: overrides.linkText || 'dcc-mcp/openusd-bridge',
    linkUrl: overrides.linkUrl || 'https://github.com/dcc-mcp/openusd-bridge',
    summaryAfterLink: overrides.summaryAfterLink || '（Python · ★ 420）：OpenUSD and Blender workflow',
    publishedAt: overrides.publishedAt || '2026-12-09T06:00:00Z',
    coverImageUrl: null,
    packageCard: null,
    metrics: { stars: 420, language: 'Python', source: 'GitHub' },
    actionKind: 'discuss',
    actionLabel: 'Discuss',
    chatPrompt: 'Analyze',
    liked: Boolean(overrides.liked),
  };
}

test('dynamic feed tags support add, rename, keyword edit, remove, and incremental cache merge without losing history', async () => {
  const { feedManager: fm } = await sharedFeedBundlePromise;

  const initialPrefs = fm.normalizeFeedPreferences({
    topics: ['DCC & 3D AI', 'MCP 生态'],
    likedIds: ['gh_old_1'],
  });
  assert.equal(initialPrefs.topicTags.length, 2);

  // Add a custom dynamic tag and rename an existing one
  let tags = fm.addDynamicFeedTag(initialPrefs.topicTags, {
    label: '3DGS 实时渲染',
    keywords: 'gaussian, splatting, 3dgs',
  });
  tags = fm.updateDynamicFeedTag(tags, 'DCC & 3D AI', {
    label: 'OpenUSD & 3D 管线',
    keywords: 'usd, blender, houdini, maya',
  });
  assert.ok(tags.some((t) => t.label === '3DGS 实时渲染'));
  assert.ok(tags.some((t) => t.id === 'DCC & 3D AI' && t.label === 'OpenUSD & 3D 管线'));

  const updatedPrefs = fm.normalizeFeedPreferences(initialPrefs, { topicTags: tags });

  const cachedHistory = [
    makeFeedItem({
      id: 'gh_old_1',
      title: 'Legacy Blender USD Exporter',
      topicTag: 'DCC & 3D AI',
      publishedAt: '2026-12-07T10:00:00Z',
    }),
  ];
  const freshIncoming = [
    makeFeedItem({
      id: 'gh_new_2',
      title: 'Real-Time Gaussian Splatting Engine',
      linkText: '3dgs/viewer',
      summaryAfterLink: '（Rust）：Fast 3DGS splatting renderer',
      topicTag: 'Agent & LLM',
      publishedAt: '2026-12-09T08:00:00Z',
    }),
  ];

  const merged = fm.mergeFeedItemsWithCache(cachedHistory, freshIncoming, updatedPrefs);
  assert.equal(merged.freshCount, 1);
  assert.equal(merged.items.length, 2, 'previously collected cached items must be preserved on refresh');
  assert.equal(merged.items[0].id, 'gh_new_2');
  assert.equal(
    merged.items[0].topicTag,
    '3DGS 实时渲染',
    'incoming item must auto-classify into custom dynamic tag',
  );
  assert.equal(merged.items[1].id, 'gh_old_1');
  assert.equal(merged.items[1].liked, true, 'liked flag must be preserved across merge');

  const gsFiltered = fm.filterFeedItemsByTopic(merged.items, '3DGS 实时渲染', updatedPrefs.topicTags);
  assert.equal(gsFiltered.length, 1);
  assert.equal(gsFiltered[0].id, 'gh_new_2');

  const reduced = fm.removeDynamicFeedTag(tags, 'MCP 生态');
  assert.equal(reduced.some((t) => t.id === 'MCP 生态'), false);
});

test('an empty feed settles after one automatic request and remains manually refreshable', async () => {
  const { FeedView, useWorkbenchStore } = await sharedFeedBundlePromise;
  const original = useWorkbenchStore.getState();
  const requests = [];
  const loadFeed = async force => {
    requests.push(force);
    useWorkbenchStore.setState({ feedLoading: true });
  };
  let tree;
  try {
    useWorkbenchStore.setState({ feedItems: [], feedLoading: false, loadFeed });
    act(() => {
      tree = renderer.create(React.createElement(React.StrictMode, null, React.createElement(FeedView)));
    });
    assert.deepEqual(requests, [false]);
    act(() => useWorkbenchStore.setState({ feedLoading: false, feedItems: [] }));
    assert.deepEqual(requests, [false]);
    const refresh = tree.root.findAllByType('button').find(button => button.props.title?.includes('Hacker News'));
    assert.ok(refresh && !refresh.props.disabled);
    act(() => { refresh.props.onClick(); });
    act(() => useWorkbenchStore.setState({ feedLoading: false }));
    assert.deepEqual(requests, [false, true]);
    act(() => { tree.unmount(); });
    act(() => { tree = renderer.create(React.createElement(FeedView)); });
    assert.deepEqual(requests, [false, true, false]);
  } finally {
    act(() => { tree?.unmount(); });
    useWorkbenchStore.setState(original, true);
  }
});

test('FeedView renders distinct theme-responsive palettes across dark and light modes with dynamic custom tags', async () => {
  const { FeedView, useWorkbenchStore } = await sharedFeedBundlePromise;

  const customTags = [
    { id: 'OpenUSD 管线', label: 'OpenUSD 管线', keywords: ['usd', 'blender'], enabled: true },
    { id: 'MCP 生态', label: 'MCP 生态', keywords: ['mcp'], enabled: true },
    { id: '3DGS 渲染', label: '3DGS 渲染', keywords: ['gaussian', '3dgs'], enabled: true },
  ];
  const sampleItems = [
    makeFeedItem({
      id: 'gh_theme_1',
      title: 'DCC-MCP 0.2 Adaptive Feed',
      topicTag: 'MCP 生态',
      liked: true,
    }),
  ];

  // 1. Dark theme verification
  act(() => {
    useWorkbenchStore.setState({
      theme: 'dark',
      feedItems: sampleItems,
      feedFetchedAt: '2026-12-09T08:05:00Z',
      feedFromCache: true,
      feedInheritedFromLegacy: true,
      feedFreshCount: 1,
      feedPreferences: {
        prompt: 'DCC-MCP & OpenUSD',
        topics: customTags.map((t) => t.id),
        topicTags: customTags,
        layout: 'x',
        likedIds: ['gh_theme_1'],
        subscriptions: {
          enabled: true,
          channelIds: ['bot_wecom_1'],
          topicIds: [],
          autoPushOnRefresh: true,
          maxItemsPerPush: 5,
          scheduleExpr: '0 9 * * 1-5',
        },
      },
    });
  });

  const darkTree = renderTreeJson(React.createElement(FeedView));
  assert.match(darkTree, /"data-feed-theme":"dark"/);
  assert.match(darkTree, /"data-feed-accent":"#38bdf8"/);
  assert.match(darkTree, /"colorScheme":"dark"/);
  assert.match(darkTree, /OpenUSD 管线/);
  assert.match(darkTree, /3DGS 渲染/);
  assert.match(darkTree, /管理标签/);
  assert.match(darkTree, /已继承历史/);
  assert.match(darkTree, /订阅 \(1\)/);

  // 2. Light theme verification (must produce distinct high-contrast light palette!)
  act(() => {
    useWorkbenchStore.setState({ theme: 'light' });
  });
  const lightTree = renderTreeJson(React.createElement(FeedView));
  assert.match(lightTree, /"data-feed-theme":"light"/);
  assert.match(lightTree, /"data-feed-accent":"#0f74d8"/);
  assert.match(lightTree, /"colorScheme":"light"/);
  assert.notEqual(darkTree, lightTree, 'dark and light themes must render distinct theme-synced output');
});

test('FeedSubscriptionSettingsCard reuses shared WeCom/WeChat/Feishu/DingTalk channels and live-refreshes + dispatches over loopback HTTP', async () => {
  const receivedDispatches = [];
  let refreshCount = 0;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      if (req.method === 'GET' && req.url?.startsWith('/api/feed')) {
        refreshCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            fetchedAt: '2026-12-09T08:15:00Z',
            preferences: {
              prompt: 'DCC-MCP',
              topics: ['DCC & 3D AI', 'MCP 生态'],
              layout: 'x',
              likedIds: [],
            },
            items: [
              makeFeedItem({
                id: `gh_live_${refreshCount}`,
                title: `Live Triggered Update #${refreshCount}`,
                topicTag: 'MCP 生态',
                publishedAt: '2026-12-09T08:15:00Z',
              }),
            ],
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url?.startsWith('/api/v1/channels/')) {
        receivedDispatches.push({
          path: req.url,
          body: rawBody ? JSON.parse(rawBody) : null,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'sent' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const { cuemeshClient, FeedSubscriptionSettingsCard, useWorkbenchStore } =
      await sharedFeedBundlePromise;

    // Point both studioBridgeUrl and CueMesh baseUrl to our local loopback test server
    cuemeshClient.setEndpoint(baseUrl);
    cuemeshClient.studioBridgeUrl = baseUrl;

    // 1. Trigger live refresh #1 & #2 and verify live pull executes
    const live1 = await cuemeshClient.getFeed(true);
    assert.equal(refreshCount, 1);
    assert.equal(live1.items[0].id, 'gh_live_1');

    // 2. Render Settings Subscription Card with all 4 shared channels (WeCom / WeChat / Feishu / DingTalk)
    const sharedBindings = [
      {
        id: 'ch_wecom_1',
        agentId: 'voxy-lead',
        platform: 'wecom',
        botName: '研发企微群机器人',
        cuemeshChannelId: 'ch_wecom_1',
        appId: '',
        webhookUrl: '',
        secretSign: '',
        verificationToken: '',
        enabled: true,
        autoReply: true,
        callbackUrl: `${baseUrl}/api/v1/channels/ch_wecom_1/ingress`,
        // CueMesh 0.14 requires the session of an active inbound WeCom reply.
        sessionId: 'ses_wecom_live_1',
        lastStatus: 'ready',
      },
      {
        id: 'ch_wechat_1',
        agentId: 'voxy-lead',
        platform: 'wechat',
        botName: '微信精选频道',
        cuemeshChannelId: 'ch_wechat_1',
        appId: '',
        webhookUrl: '',
        secretSign: '',
        verificationToken: '',
        enabled: true,
        autoReply: true,
        callbackUrl: `${baseUrl}/api/v1/channels/ch_wechat_1/ingress`,
        lastStatus: 'ready',
      },
      {
        id: 'ch_feishu_1',
        agentId: 'voxy-lead',
        platform: 'feishu',
        botName: '飞书 DCC 管线群',
        cuemeshChannelId: 'ch_feishu_1',
        appId: '',
        webhookUrl: '',
        secretSign: '',
        verificationToken: '',
        enabled: true,
        autoReply: true,
        callbackUrl: `${baseUrl}/api/v1/channels/ch_feishu_1/ingress`,
        lastStatus: 'ready',
      },
      {
        id: 'ch_ding_1',
        agentId: 'voxy-lead',
        platform: 'dingtalk',
        botName: '钉钉创作推送群',
        cuemeshChannelId: 'ch_ding_1',
        appId: '',
        webhookUrl: '',
        secretSign: '',
        verificationToken: '',
        enabled: true,
        autoReply: true,
        callbackUrl: `${baseUrl}/api/v1/channels/ch_ding_1/ingress`,
        lastStatus: 'ready',
      },
    ];

    act(() => {
      useWorkbenchStore.setState({
        theme: 'light',
        botBindings: sharedBindings,
        feedItems: live1.items,
        feedPreferences: {
          ...live1.preferences,
          subscriptions: {
            enabled: true,
            channelIds: ['ch_wecom_1', 'ch_wechat_1', 'ch_feishu_1', 'ch_ding_1'],
            topicIds: [],
            autoPushOnRefresh: true,
            maxItemsPerPush: 5,
            scheduleExpr: '0 9 * * 1-5',
          },
        },
      });
    });

    const cardTree = renderTreeJson(React.createElement(FeedSubscriptionSettingsCard));
    assert.match(cardTree, /"data-theme-mode":"light"/);
    assert.match(cardTree, /研发企微群机器人/);
    assert.match(cardTree, /微信精选频道/);
    assert.match(cardTree, /飞书 DCC 管线群/);
    assert.match(cardTree, /钉钉创作推送群/);
    assert.match(cardTree, /已订阅/);
    assert.match(cardTree, /4/);

    // 3. Dispatch real Feed digest through the shared CueMesh channels endpoint
    const report = await cuemeshClient.dispatchFeedDigestViaCueMeshChannels(
      live1.items,
      sharedBindings,
      5,
    );
    assert.equal(report.ok, true);
    assert.equal(report.results.length, 4);
    assert.ok(report.results.every((r) => r.delivered));
    assert.equal(receivedDispatches.length, 4);
    assert.ok(
      receivedDispatches.every((d) =>
        String(d.body?.text || '').includes('Live Triggered Update #1'),
      ),
    );
    const wecomDispatch = receivedDispatches.find((d) =>
      d.path === '/api/v1/channels/ch_wecom_1/messages',
    );
    assert.equal(wecomDispatch?.body?.session_id, 'ses_wecom_live_1');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Feed engine, shared IM channel reuse, and theme token contracts are wired across Rust and UI', async () => {
  const [feedRs, mainRs, tokensCss, railTsx, settingsTsx, modalsTsx] = await Promise.all([
    readFile(path.join(repoRoot, 'src-tauri/src/feed_engine.rs'), 'utf8'),
    readFile(path.join(repoRoot, 'src-tauri/src/main.rs'), 'utf8'),
    readFile(path.join(repoRoot, 'src/styles/tokens.css'), 'utf8'),
    readFile(path.join(repoRoot, 'src/windows/main/RailSecondaryViews.tsx'), 'utf8'),
    readFile(path.join(repoRoot, 'src/windows/main/settings/CodexSettingsWorkspace.tsx'), 'utf8'),
    readFile(path.join(repoRoot, 'src/windows/main/SpecialistAgentModals.tsx'), 'utf8'),
  ]);

  assert.match(feedRs, /inherit_legacy_file_if_missing/, 'Rust feed engine must inherit legacy cache files');
  assert.match(feedRs, /deliver_message_to_binding/, 'Shared Rust IM channel dispatcher must exist');
  assert.match(feedRs, /"wechat"/, 'Shared Rust IM channel dispatcher must support WeChat alongside WeCom/Feishu/DingTalk');
  assert.match(mainRs, /feed_engine::get_feed/, 'get_feed command must be registered');
  assert.match(mainRs, /feed_engine::dispatch_feed_to_channels/, 'dispatch_feed_to_channels must be registered');
  assert.match(railTsx, /<CodexSettingsWorkspace/, 'RailSecondaryViews must mount CodexSettingsWorkspace for settings');
  assert.match(settingsTsx, /<FeedSubscriptionSettingsCard/, 'Settings view must mount FeedSubscriptionSettingsCard');
  assert.match(modalsTsx, /SHARED_IM_CHANNEL_PLATFORMS/, 'Bot binding drawer must reuse SHARED_IM_CHANNEL_PLATFORMS');
  assert.match(tokensCss, /html\[data-theme="dark"\][\s\S]*--dcc-feed-accent:\s*#38bdf8/);
  assert.match(tokensCss, /html\[data-theme="light"\][\s\S]*--dcc-feed-accent:\s*#0f74d8/);
});

test('Feed HTTP mode bounds initial load to one request, preserves cache/timestamp on failure, and recovers on manual refresh', async () => {
  const { FeedView, cuemeshClient, feedManager: fm, useWorkbenchStore } = await sharedFeedBundlePromise;

  const storageMap = new Map();
  const prevWindow = globalThis.window;
  const prevStudioBridgeUrl = cuemeshClient.studioBridgeUrl;
  const prevFetch = globalThis.fetch;

  const mockWindow = {
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => {
        storageMap.set(k, String(v));
      },
      removeItem: (k) => {
        storageMap.delete(k);
      },
    },
  };
  globalThis.window = mockWindow;

  let mode = '404';
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url || '');
    if (mode === '404') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not Found' }));
      return;
    }
    if (mode === 'empty-200') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          fetchedAt: '2026-12-28T01:00:00Z',
          items: [],
        }),
      );
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        fetchedAt: '2026-12-28T02:00:00Z',
        items: [makeFeedItem({ id: 'gh_recovered_1', title: 'Recovered Feed Item' })],
      }),
    );
  });

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    cuemeshClient.studioBridgeUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Empty cache + 404: must return ok:false, unavailable:true, no fabricated timestamp
    storageMap.clear();
    const coldRes = await cuemeshClient.getFeed(false);
    assert.equal(coldRes.ok, false);
    assert.equal(coldRes.unavailable, true);
    assert.equal(coldRes.fetchedAt, '');
    assert.equal(coldRes.items.length, 0);
    assert.equal(storageMap.get(fm.FEED_CACHE_STORAGE_KEY) ?? null, null);

    // 2. Stale cache + 404: must preserve cached items & fetchedAt without overwriting cache
    const staleFetchedAt = '2026-12-20T10:30:00Z';
    const staleItem = makeFeedItem({ id: 'gh_stale_1', title: 'Cached Article' });
    storageMap.set(
      fm.FEED_CACHE_STORAGE_KEY,
      JSON.stringify({ fetchedAt: staleFetchedAt, items: [staleItem] }),
    );
    const staleRes = await cuemeshClient.getFeed(true);
    assert.equal(staleRes.ok, false);
    assert.equal(staleRes.unavailable, true);
    assert.equal(staleRes.fetchedAt, staleFetchedAt);
    assert.equal(staleRes.items.length, 1);
    assert.equal(staleRes.items[0].id, 'gh_stale_1');
    assert.equal(
      JSON.parse(storageMap.get(fm.FEED_CACHE_STORAGE_KEY)).fetchedAt,
      staleFetchedAt,
    );

    // 3. Stale cache + network error / timeout: must return ok:false and preserve cache
    globalThis.fetch = async () => {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      throw err;
    };
    const timeoutRes = await cuemeshClient.getFeed(true);
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.unavailable, false);
    assert.equal(timeoutRes.error, 'Feed request timed out');
    assert.equal(timeoutRes.fetchedAt, staleFetchedAt);
    assert.equal(timeoutRes.items.length, 1);
    globalThis.fetch = prevFetch;

    // 4. Valid empty response (200): ok:true, empty items, clears error/unavailable
    storageMap.clear();
    mode = 'empty-200';
    const emptyOk = await cuemeshClient.getFeed(false);
    assert.equal(emptyOk.ok, true);
    assert.equal(emptyOk.unavailable, false);
    assert.equal(emptyOk.items.length, 0);
    assert.equal(emptyOk.fetchedAt, '2026-12-28T01:00:00Z');

    // 4b. FeedView mount with valid empty 200 response: single request, no idle loop
    storageMap.clear();
    requests.length = 0;
    useWorkbenchStore.setState({
      feedItems: [],
      feedFetchedAt: null,
      feedLoading: false,
      feedFromCache: false,
      feedError: null,
      feedUnavailable: false,
    });
    let emptyTree;
    act(() => {
      emptyTree = renderer.create(React.createElement(FeedView));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 100));
    });
    const emptySerialized = JSON.stringify(emptyTree.toJSON());
    const emptyState = useWorkbenchStore.getState();
    assert.equal(
      requests.length,
      1,
      `FeedView must only issue one request on valid empty 200 (got ${requests.length}, loading=${emptyState.feedLoading}, error=${emptyState.feedError}, unavailable=${emptyState.feedUnavailable}, items=${emptyState.feedItems.length})`,
    );
    assert.equal(useWorkbenchStore.getState().feedLoading, false);
    assert.equal(useWorkbenchStore.getState().feedError, null);
    assert.equal(useWorkbenchStore.getState().feedUnavailable, false);
    assert.match(emptySerialized, /"data-feed-status":"empty"/);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });
    assert.equal(requests.length, 1, 'FeedView must not retry while idle after valid empty 200');
    act(() => {
      emptyTree.unmount();
    });

    // 5. FeedView mount with empty cache + 404: single request only, no idle loop, honest toast
    storageMap.clear();
    requests.length = 0;
    mode = '404';
    const toasts = [];
    const origShowToast = useWorkbenchStore.getState().showToast;
    useWorkbenchStore.setState({
      feedItems: [],
      feedFetchedAt: null,
      feedLoading: false,
      feedFromCache: false,
      feedError: null,
      feedUnavailable: false,
      showToast: (msg) => {
        toasts.push(String(msg));
      },
    });

    let tree;
    act(() => {
      tree = renderer.create(React.createElement(FeedView));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 100));
    });
    const serialized = JSON.stringify(tree.toJSON());
    assert.equal(requests.length, 1, 'FeedView must only issue one initial /api/feed request on 404');
    assert.equal(useWorkbenchStore.getState().feedLoading, false);
    assert.equal(useWorkbenchStore.getState().feedUnavailable, true);
    assert.equal(useWorkbenchStore.getState().feedFetchedAt, null);
    assert.match(serialized, /"data-feed-status":"unavailable"/);

    // Ensure idle time triggers zero additional requests
    await act(async () => {
      await new Promise((r) => setTimeout(r, 120));
    });
    assert.equal(requests.length, 1, 'FeedView must not retry /api/feed while idle');

    // Manual refresh while still 404 must not report success toast
    await act(async () => {
      await useWorkbenchStore.getState().loadFeed(true);
    });
    assert.equal(requests.length, 2);
    assert.equal(toasts.length, 1);
    assert.doesNotMatch(toasts[0], /已实时拉取|已完成实时检查/);

    // Manual refresh when server responds 200 recovers cleanly
    mode = 'ok-200';
    await act(async () => {
      await useWorkbenchStore.getState().loadFeed(true);
    });
    assert.equal(requests.length, 3);
    assert.equal(useWorkbenchStore.getState().feedUnavailable, false);
    assert.equal(useWorkbenchStore.getState().feedError, null);
    assert.equal(useWorkbenchStore.getState().feedItems.length, 1);
    assert.equal(useWorkbenchStore.getState().feedItems[0].id, 'gh_recovered_1');
    assert.equal(useWorkbenchStore.getState().feedFetchedAt, '2026-12-28T02:00:00Z');

    act(() => {
      tree.unmount();
    });

    // 6. Successful native fetch takes priority over HTTP and clears any prior unavailable/error state
    const prevRequestsCount = requests.length;
    useWorkbenchStore.setState({ feedError: 'HTTP 404', feedUnavailable: true });
    mockWindow.__TAURI_INTERNALS__ = {
      invoke: async (cmd) => {
        if (cmd === 'get_feed') {
          return {
            ok: true,
            fetchedAt: '2026-12-28T03:00:00Z',
            items: [makeFeedItem({ id: 'gh_native_1', title: 'Native Feed Item' })],
          };
        }
        return null;
      },
    };
    await act(async () => {
      await useWorkbenchStore.getState().loadFeed(false);
    });
    delete mockWindow.__TAURI_INTERNALS__;
    assert.equal(requests.length, prevRequestsCount, 'Native fetch must not hit HTTP /api/feed');
    assert.equal(useWorkbenchStore.getState().feedUnavailable, false);
    assert.equal(useWorkbenchStore.getState().feedError, null);
    assert.ok(useWorkbenchStore.getState().feedItems.some((it) => it.id === 'gh_native_1'));
    assert.equal(useWorkbenchStore.getState().feedFetchedAt, '2026-12-28T03:00:00Z');

    useWorkbenchStore.setState({ showToast: origShowToast });
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.window = prevWindow;
    cuemeshClient.studioBridgeUrl = prevStudioBridgeUrl;
    await new Promise((resolve) => server.close(resolve));
  }
});
