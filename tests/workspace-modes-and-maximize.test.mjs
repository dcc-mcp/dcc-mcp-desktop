import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import renderer from 'react-test-renderer';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

async function bundleTsModule(entryRel) {
  const result = await esbuild.build({
    entryPoints: [path.join(repoRoot, entryRel)],
    bundle: true,
    loader: { '.css': 'empty' },
    jsx: 'automatic',
    format: 'esm',
    platform: 'node',
    write: false,
    plugins: [
      {
        name: 'resolve-bare-node-modules',
        setup(build) {
          build.onResolve({ filter: /\.\.\/i18n$/ }, () => ({
            path: 'virtual-i18n',
            namespace: 'stub-i18n',
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub-i18n' }, () => ({
            contents:
              'export default { language: "zh-CN", t: (k) => k }; export const getLocaleMeta = () => ({ code: "zh-CN", nativeName: "简体中文" }); export const normalizeLocaleCode = (c) => c || "zh-CN"; export const setAppLocale = () => {};',
            loader: 'js',
          }));
          build.onResolve({ filter: /^[^./]/ }, (args) => {
            if (
              args.kind === 'entry-point' ||
              path.isAbsolute(args.path) ||
              args.path.startsWith('@auroraview/agent-ui')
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

test('workspaceModes defaults to muse and defines clean presets for muse and unified studio (migrating legacy grok-bots)', async () => {
  const mod = await bundleTsModule('src/config/workspaceModes.ts');

  assert.equal(mod.DEFAULT_WORKSPACE_MODE, 'muse');
  assert.deepEqual(
    mod.WORKSPACE_MODE_LIST.map((m) => m.id),
    ['muse', 'studio'],
  );
  assert.equal(mod.normalizeWorkspaceModeId('codex-dots'), 'studio');
  assert.equal(mod.normalizeWorkspaceModeId('grok-bots'), 'studio');
  assert.equal(mod.normalizeWorkspaceModeId('studio'), 'studio');

  // Muse default: calm single personal agent, Spaces + Side Chats, no icon rail
  const muse = mod.resolveEffectiveLayoutConfig('muse');
  assert.equal(muse.minimalPersonalHeader, true);
  assert.equal(muse.showSpacesShelf, true);
  assert.equal(muse.showSideChats, true);
  assert.equal(muse.showIconRail, false);
  assert.equal(muse.defaultRightPaneOpen, false);
  assert.equal(muse.recommendedChatSkin, 'muse-calm');

  // Legacy Grok Bots migrates cleanly into the unified Orca Studio workbench
  const grok = mod.resolveEffectiveLayoutConfig('grok-bots');
  assert.equal(grok.showIconRail, false);
  assert.equal(grok.minimalPersonalHeader, false);
  assert.equal(grok.showComposerContextGauge, true);

  // Studio Workbench: single unified sidebar (no redundant left icon rail), ongoing goal bar, context gauge, open right split
  const studio = mod.resolveEffectiveLayoutConfig('studio');
  assert.equal(studio.showIconRail, false);
  assert.equal(studio.defaultRightPaneOpen, true);
  assert.equal(studio.showOngoingGoalBar, true);
  assert.equal(studio.showComposerContextGauge, true);
  assert.equal(studio.recommendedChatSkin, 'codex-minimal');

  // User overrides layer cleanly over mode defaults and ignore undefined fields
  const custom = mod.resolveEffectiveLayoutConfig('muse', {
    showIconRail: true,
    showOngoingGoalBar: true,
    sidebarWidthPx: undefined,
  });
  assert.equal(custom.showIconRail, true);
  assert.equal(custom.showOngoingGoalBar, true);
  assert.equal(custom.sidebarWidthPx, muse.sidebarWidthPx);
});

test('bucketThreadsByRecency groups priority (running/pinned) and date buckets while excluding personal thread', async () => {
  const mod = await bundleTsModule('src/config/workspaceModes.ts');
  const now = new Date(2026, 11, 9, 14, 0, 0);
  const localIso = (year, monthIndex, day, hour = 12, minute = 0) =>
    new Date(year, monthIndex, day, hour, minute, 0).toISOString();

  const threads = [
    { id: 'personal_voxy-lead', title: 'Personal', updatedAt: localIso(2026, 11, 9, 13, 59) },
    { id: 't-run', title: 'Running Job', running: true, updatedAt: localIso(2026, 11, 1, 10, 0) },
    { id: 't-pin', title: 'Pinned Note', pinned: true, updatedAt: localIso(2026, 11, 1, 9, 0) },
    { id: 't-today', title: 'Today Thread', updatedAt: localIso(2026, 11, 9, 12, 0) },
    { id: 't-yest', title: 'Yesterday Thread', updatedAt: localIso(2026, 11, 8, 12, 0) },
    { id: 't-week', title: 'Week Thread', updatedAt: localIso(2026, 11, 5, 12, 0) },
    { id: 't-old', title: 'Older Thread', updatedAt: localIso(2026, 10, 10, 12, 0) },
  ];

  assert.equal(mod.resolvePersonalSessionId(threads, 'voxy-lead'), 'personal_voxy-lead');
  assert.equal(
    mod.resolvePersonalSessionId([{ id: 'personal_studio-lead' }], 'studio-lead'),
    'personal_studio-lead',
  );

  const groups = mod.bucketThreadsByRecency(threads, now, 'personal_voxy-lead');
  assert.deepEqual(
    groups.map((g) => g.key),
    ['priority', 'today', 'yesterday', 'week', 'earlier'],
  );
  assert.deepEqual(
    groups[0].threads.map((t) => t.id),
    ['t-run', 't-pin'],
  );
  assert.equal(
    groups.flatMap((g) => g.threads).some((t) => t.id === 'personal_voxy-lead'),
    false,
  );
});

test('BotGeometricAvatar renders deterministic matte SVG emblems and running indicator', async () => {
  const { BotGeometricAvatar, BotActivityDots } = await bundleTsModule(
    'src/components/BotGeometricAvatar.tsx',
  );

  for (const shape of ['circle', 'hexagon', 'diamond', 'triangle', 'rounded-square']) {
    const html = renderToStaticMarkup(
      React.createElement(BotGeometricAvatar, {
        agentId: `bot-${shape}`,
        name: 'Lighting TD',
        shape,
        running: shape === 'hexagon',
      }),
    );
    assert.match(html, /<svg/);
    assert.match(html, />L<\/text>/);
  }

  const dotsHtml = renderToStaticMarkup(React.createElement(BotActivityDots));
  assert.match(dotsHtml, /role="img" aria-label="运行中"/);
  assert.match(dotsHtml, /class="dc-activity-dots" data-size="regular" aria-hidden="true">(<span><\/span>){3}/);
});

test('WorkspaceModeSettingsCard renders unified 2 modes (muse + Orca Bots & Projects studio) and granular switches', async () => {
  const { WorkspaceModeSettingsCard } = await bundleTsModule(
    'src/windows/main/settings/WorkspaceModeSettingsCard.tsx',
  );
  const html = renderToStaticMarkup(React.createElement(WorkspaceModeSettingsCard));
  assert.match(html, /data-mode-card="muse"/);
  assert.doesNotMatch(html, /data-mode-card="grok-bots"/);
  assert.match(html, /data-mode-card="studio"/);
  assert.match(html, /极简个人助理/);
  assert.match(html, /Bots 与项目工作台/);
  assert.match(html, /role="switch"/);
  assert.match(html, /研发工作台输入框上方「进行中的目标」条/);
});

test('WorkspaceModeSidebar renders Companion and unified Orca Bots + Projects Studio layouts cleanly', async () => {
  // Bundle store + sidebar together so both share the same Zustand store instance
  const entryCode = `
    export { useWorkbenchStore } from './src/stores/useWorkbenchStore.ts';
    export { WorkspaceModeSidebar } from './src/windows/main/WorkspaceModeSidebar.tsx';
    export { MuseGoalsDrawer } from './src/windows/main/MuseGoalsDrawer.tsx';
  `;
  const result = await esbuild.build({
    stdin: { contents: entryCode, resolveDir: repoRoot, loader: 'ts' },
    bundle: true,
    loader: { '.css': 'empty' },
    jsx: 'automatic',
    format: 'esm',
    platform: 'node',
    write: false,
    plugins: [
      {
        name: 'resolve-bare',
        setup(build) {
          build.onResolve({ filter: /\.\.\/i18n$/ }, () => ({
            path: 'virtual-i18n',
            namespace: 'stub-i18n',
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub-i18n' }, () => ({
            contents:
              'export default { language: "zh-CN", t: (k) => k }; export const getLocaleMeta = () => ({ code: "zh-CN", nativeName: "简体中文" }); export const normalizeLocaleCode = (c) => c || "zh-CN"; export const setAppLocale = () => {};',
            loader: 'js',
          }));
          build.onResolve({ filter: /^[^./]/ }, (args) => {
            if (args.path === '@dcc-mcp/live-call') {
              return { path: path.join(repoRoot, 'packages/live-call/src/index.ts') };
            }
            if (args.path.startsWith('@dcc-mcp/live-call/')) {
              const sub = args.path.slice('@dcc-mcp/live-call/'.length);
              const file = sub === 'events' ? 'realtimeEvents.ts' : `${sub}.ts`;
              return { path: path.join(repoRoot, 'packages/live-call/src', file) };
            }
            if (args.path === '@dcc-mcp/agent-screen') {
              return { path: path.join(repoRoot, 'packages/agent-screen/src/index.ts') };
            }
            if (args.path.startsWith('@dcc-mcp/agent-screen/')) {
              const sub = args.path.slice('@dcc-mcp/agent-screen/'.length);
              return { path: path.join(repoRoot, 'packages/agent-screen/src', `${sub}.ts`) };
            }
            if (args.kind === 'entry-point' || path.isAbsolute(args.path) || args.path.startsWith('@auroraview/agent-ui')) {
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
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
  );

  const renderTreeJson = (element) => {
    let tr;
    act(() => {
      tr = renderer.create(element);
    });
    const out = JSON.stringify(tr.toJSON());
    act(() => {
      tr.unmount();
    });
    return out;
  };

  // 1. Default Muse sidebar
  act(() => {
    mod.useWorkbenchStore.setState({
      workspaceMode: 'muse',
      sidebarCollapsed: false,
      railView: 'home',
    });
  });
  const museTree = renderTreeJson(React.createElement(mod.WorkspaceModeSidebar));
  assert.match(museTree, /muse-sidebar/);
  assert.match(museTree, /主对话/);
  assert.match(museTree, /sidebar-spaces-trigger/);
  assert.match(museTree, /协作/);
  assert.match(museTree, /灵感发现/);
  assert.match(museTree, /支线对话/);

  // 2. Legacy `grok-bots` mode migrates seamlessly into unified Orca Studio sidebar (Bots above Projects)
  act(() => {
    mod.useWorkbenchStore.getState().setWorkspaceMode('grok-bots');
    mod.useWorkbenchStore.setState({ sidebarCollapsed: false, railView: 'home' });
  });
  assert.equal(mod.useWorkbenchStore.getState().workspaceMode, 'studio');
  const unifiedTree = renderTreeJson(React.createElement(mod.WorkspaceModeSidebar));
  assert.match(unifiedTree, /DCC Buddy Threads Sidebar/);
  assert.match(unifiedTree, /studio-orca-bots-section/);
  assert.match(unifiedTree, /项目/);

  // 3. Studio Workbench sidebar with priority thread
  act(() => {
    mod.useWorkbenchStore.getState().setWorkspaceMode('studio');
    mod.useWorkbenchStore.setState({
      sidebarCollapsed: false,
      railView: 'home',
      threads: [
        {
          id: 'personal_voxy-lead',
          agentId: 'voxy-lead',
          title: 'Personal',
          turns: [],
          running: false,
          updatedAt: new Date().toISOString(),
        },
        {
          id: 'th-1',
          agentId: 'voxy-lead',
          title: '修复 Windows 最大化边界溢出',
          turns: [],
          running: true,
          updatedAt: new Date().toISOString(),
        },
      ],
    });
  });
  const codexTree = renderTreeJson(React.createElement(mod.WorkspaceModeSidebar));
  assert.match(codexTree, /DCC Buddy Threads Sidebar/);
  assert.match(codexTree, /新聊天/);
  assert.doesNotMatch(codexTree, /Dots/);
  assert.match(codexTree, /data-dcc-status/);
  assert.match(codexTree, /优先事项/);
  assert.match(codexTree, /修复 Windows 最大化边界溢出/);

  // Keep the personal control mounted through foreground and side-thread transitions.
  const personal = 'personal_voxy-lead';
  const selected = [];
  const threads = mod.useWorkbenchStore.getState().threads.map(thread => ({
    ...thread, cuemeshSessionId: thread.id, running: true,
    turns: [{ runId: thread.id, streaming: true, agentId: 'voxy-lead' }],
  }));
  let mounted;
  act(() => {
    mod.useWorkbenchStore.setState({
      threads, activeThreadId: 'th-1', activeAgentId: 'voxy-lead', leadAgentId: 'voxy-lead',
      selectThread: id => selected.push(id),
      runActivity: new Map([
        ['th-1', { sessionId: 'th-1', state: 'cua' }],
        [personal, { sessionId: personal, state: 'thinking' }],
      ]),
    });
    mounted = renderer.create(React.createElement(mod.WorkspaceModeSidebar));
  });
  const status = () => mounted.root.find(node => !!node.props['data-dcc-status']);
  assert.equal(status().props['data-dcc-status'], 'thinking');
  assert.doesNotMatch(JSON.stringify(mounted.toJSON()), /work\.svg/);
  act(() => status().parent.parent.props.onClick());
  assert.deepEqual(selected, [personal]);
  act(() => mod.useWorkbenchStore.setState({
    activeThreadId: personal,
    runActivity: new Map([[personal, { sessionId: personal, state: 'mcp' }]]),
  }));
  assert.equal(status().props['data-dcc-status'], 'mcp');
  assert.match(JSON.stringify(mounted.toJSON()), /work\.svg/);
  act(() => mod.useWorkbenchStore.setState({ activeThreadId: 'th-1' }));
  assert.equal(status().props['data-dcc-status'], 'executing');
  assert.doesNotMatch(JSON.stringify(mounted.toJSON()), /work\.svg/);
  act(() => mounted.root.findByProps({ title: '查看进行中的目标' }).props.onClick());
  assert.equal(mod.useWorkbenchStore.getState().goalsPanelOpen, true);
  act(() => mounted.unmount());

  // 4. MuseGoalsDrawer opens with active goal
  act(() => {
    mod.useWorkbenchStore.setState({
      goalsPanelOpen: true,
      personalMemory: {
        autonomy_tasks: [
          {
            id: 'goal-1',
            title: '每日巡检在线 DCC 资产材质',
            goal: '检查所有在线场景并输出报告',
            status: 'active',
            trigger_kind: 'idle',
          },
        ],
      },
    });
  });
  const goalsTree = renderTreeJson(React.createElement(mod.MuseGoalsDrawer));
  assert.match(goalsTree, /目标与自主推进/);
  assert.match(goalsTree, /每日巡检在线 DCC 资产材质/);
});

test('Windows frameless maximize fix and Tauri window capabilities contract are wired end-to-end', () => {
  const windowFrameRs = fs.readFileSync(
    path.join(repoRoot, 'src-tauri/src/window_frame.rs'),
    'utf8',
  );
  assert.match(windowFrameRs, /WM_NCCALCSIZE/);
  assert.match(windowFrameRs, /WM_GETMINMAXINFO/);
  assert.match(windowFrameRs, /SetWindowSubclass/);
  assert.match(windowFrameRs, /clamp_maximized_client_rect/);
  assert.match(windowFrameRs, /compute_fitted_window_geometry/);

  const mainRs = fs.readFileSync(path.join(repoRoot, 'src-tauri/src/main.rs'), 'utf8');
  assert.match(mainRs, /mod window_frame;/);
  assert.match(mainRs, /window_frame::install_windows_maximize_fix\(&window\)/);
  assert.match(mainRs, /window_frame::fit_window_to_monitor\(&window\)/);
  assert.match(mainRs, /embedded_assistant::start\(app\.handle\(\), window_frame::fit_window_to_monitor\)/);
  assert.match(mainRs, /ScaleFactorChanged[\s\S]*?window_frame::fit_window_to_monitor\(&ww\)/);

  const caps = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'src-tauri/capabilities/default.json'), 'utf8'),
  );
  for (const perm of [
    'core:window:allow-is-maximized',
    'core:window:allow-maximize',
    'core:window:allow-unmaximize',
    'core:window:allow-toggle-maximize',
    'core:window:allow-set-size',
  ]) {
    assert.ok(caps.permissions.includes(perm), `Missing capability permission: ${perm}`);
  }

  const mainWorkbenchTsx = fs.readFileSync(
    path.join(repoRoot, 'src/windows/main/MainWorkbench.tsx'),
    'utf8',
  );
  assert.match(mainWorkbenchTsx, /flex h-full w-full flex-col overflow-hidden/);
  assert.doesNotMatch(mainWorkbenchTsx, /flex h-screen w-screen flex-col overflow-hidden/);

  const titlebarTsx = fs.readFileSync(
    path.join(repoRoot, 'src/windows/main/TitlebarAndRail.tsx'),
    'utf8',
  );
  assert.match(titlebarTsx, /subscribeWindowMaximized/);
  assert.match(titlebarTsx, /onDoubleClick/);
  assert.doesNotMatch(titlebarTsx, /switchWorkbenchMode/);
  assert.doesNotMatch(titlebarTsx, />网关中心</);

  // Headless Windows console guard prevents black cmd.exe / conhost popups for codex app-server
  assert.match(windowFrameRs, /ensure_windows_headless_console/);
  assert.match(windowFrameRs, /AllocConsoleWithOptions/);
  assert.match(windowFrameRs, /ALLOC_CONSOLE_MODE_NO_WINDOW/);
  assert.match(mainRs, /window_frame::ensure_windows_headless_console\(\)/);

  // Main chat composer and settings copy must not surface internal `并行车道` / `车道` jargon
  const composerTsx = fs.readFileSync(
    path.join(repoRoot, 'src/windows/main/HybridComposer.tsx'),
    'utf8',
  );
  assert.doesNotMatch(composerTsx, /并行车道/);
  const mobileCardTsx = fs.readFileSync(
    path.join(repoRoot, 'src/windows/main/settings/MobileHttpAccessCard.tsx'),
    'utf8',
  );
  assert.doesNotMatch(mobileCardTsx, /车道/);
});
