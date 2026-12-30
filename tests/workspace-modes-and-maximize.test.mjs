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

const tsconfig = path.join(repoRoot, 'tsconfig.json');
const aliases = Object.keys(JSON.parse(fs.readFileSync(tsconfig, 'utf8')).compilerOptions.paths);
const catalogs = Object.fromEntries(['zh-CN', 'en-US', 'ja-JP'].map(locale => [
  locale, JSON.parse(fs.readFileSync(path.join(repoRoot, 'src/locales', locale + '.json'), 'utf8')),
]));

test.beforeEach(t => {
  const data = new Map([['dcc_buddy_locale_v1', 'zh-CN']]);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, String(value)),
      removeItem: key => data.delete(key),
    },
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Offline workspace fixture'); });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
    assert.equal(fetch.mock.callCount(), 0);
  });
});

async function bundleTsModule(...entries) {
  const result = await esbuild.build({
    stdin: {
      contents: entries.map(file => "export * from './" + file + "';").join('\n'),
      resolveDir: repoRoot,
      loader: 'ts',
    },
    tsconfig,
    bundle: true,
    loader: { '.css': 'empty' },
    jsx: 'automatic',
    format: 'esm',
    platform: 'node',
    write: false,
    plugins: [{
      name: 'workspace-node-fixture',
      setup(build) {
        // Replace just Vite's eager glob. Both useTranslation and direct i18n calls run the app's initializer.
        build.onLoad({ filter: /[\\/]src[\\/]i18n[\\/]index\.ts$/ }, ({ path: file }) => {
          const source = fs.readFileSync(file, 'utf8');
          const modules = Object.fromEntries(Object.entries(catalogs).map(([code, catalog]) => [
            '../locales/' + code + '.json', { default: catalog },
          ]));
          const glob = /import\.meta\.glob(?:<[^>]+>)?\(\s*['"]\.\.\/locales\/\*\.json['"][^)]*\)/;
          assert.match(source, glob);
          return { contents: source.replace(glob, () => JSON.stringify(modules)), loader: 'ts' };
        });
        build.onResolve({ filter: /^[^./]/ }, args => {
          // Let esbuild apply tsconfig's exact and wildcard mappings, including live-call/events.
          const workspaceModule = aliases.some(alias => alias.endsWith('/*')
            ? args.path.startsWith(alias.slice(0, -1)) : alias === args.path);
          if (args.kind === 'entry-point' || path.isAbsolute(args.path) || workspaceModule ||
              args.path.startsWith('@auroraview/agent-ui') || args.path.endsWith('.css')) return null;
          return { path: pathToFileURL(require.resolve(args.path)).href, external: true };
        });
      },
    }],
  });
  const code = result.outputFiles[0].text;
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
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
  assert.match(dotsHtml, /class="av-agent-dots" data-variant="regular" aria-hidden="true"/);
});

function visibleText(node) {
  if (typeof node === 'string') return node;
  if (node.props.hidden || node.props['aria-hidden']) return '';
  return node.children.map(visibleText).join('');
}

function assertKeyboardButton(button) {
  assert.equal(button.type, 'button');
  assert.equal(button.props.type, 'button');
  assert.notEqual(button.props.disabled, true);
  assert.notEqual(button.props.tabIndex, -1);
}

test('WorkspaceModeSettingsCard shows the active layout, localized mode choices and independent switches', async t => {
  const { WorkspaceModeSettingsCard, useWorkbenchStore, resolveEffectiveLayoutConfig, setAppLocale } =
    await bundleTsModule(
      'src/windows/main/settings/WorkspaceModeSettingsCard.tsx',
      'src/stores/useWorkbenchStore.ts',
      'src/config/workspaceModes.ts',
      'src/i18n/index.ts',
    );
  const settings = React.createElement(WorkspaceModeSettingsCard);
  let view;
  act(() => {
    useWorkbenchStore.setState({ workspaceMode: 'muse', layoutOverrides: {} });
    view = renderer.create(settings);
  });
  t.after(() => act(() => view.unmount()));

  const root = view.root.findByProps({ 'data-testid': 'workspace-mode-settings-card' });
  const cards = root.findAllByType('button').filter(button => button.props['data-mode-card']);
  assert.deepEqual(cards.map(card => card.props['data-mode-card']), ['muse', 'studio']);
  const switches = root.findAllByProps({ role: 'switch' });
  const keys = [
    'showIconRail', 'defaultSidebarOpen', 'defaultRightPaneOpen', 'minimalPersonalHeader',
    'showSpacesShelf', 'showExternalSessions', 'showCodeReview', 'showSideChats',
    'showOngoingGoalBar', 'showComposerContextGauge', 'showDccGatewayStrip', 'showBotGeometricAvatars',
  ];
  assert.deepEqual(switches.map(button => button.props['data-layout-key']).sort(), [...keys].sort());
  const checked = () => Object.fromEntries(switches.map(button =>
    [button.props['data-layout-key'], button.props['aria-checked']]));
  const defaults = mode => {
    const layout = resolveEffectiveLayoutConfig(mode);
    return Object.fromEntries(keys.map(key => [key, layout[key]]));
  };
  const assertMode = mode => {
    assert.equal(useWorkbenchStore.getState().workspaceMode, mode);
    assert.deepEqual(cards.map(card => card.props['aria-pressed']), [mode === 'muse', mode === 'studio']);
    assert.deepEqual(checked(), defaults(mode));
  };

  assertMode('muse');
  for (const [locale, { workspaceLayout: labels }] of Object.entries(catalogs)) {
    await act(async () => { await setAppLocale(locale); });
    assert.equal(visibleText(root.findByType('h2')), labels.title);
    for (const [index, label] of [labels.personal, labels.studio].entries()) {
      const card = cards[index];
      assertKeyboardButton(card);
      assert.equal(card.props['aria-label'], label);
      assert.ok(visibleText(card).includes(label));
      assert.equal(visibleText(card.findByProps({ id: card.props['aria-describedby'] })),
        index === 0 ? labels.personalHint : labels.studioHint);
    }
    for (const button of switches) {
      assertKeyboardButton(button);
      assert.equal(visibleText(button), labels[button.props['data-layout-key']]);
    }
  }
  await act(async () => { await setAppLocale('zh-CN'); });
  for (const button of switches) {
    const key = button.props['data-layout-key'];
    const before = checked();
    act(() => button.props.onClick());
    assert.deepEqual(checked(), { ...before, [key]: !before[key] });
    assert.equal(useWorkbenchStore.getState().layoutOverrides[key], !before[key]);
  }
  act(() => cards[1].props.onClick());
  assertMode('studio');
  assert.deepEqual(useWorkbenchStore.getState().layoutOverrides, {});
  const width = root.findByProps({ 'data-sidebar-width': 288 });
  assertKeyboardButton(width);
  act(() => width.props.onClick());
  assert.equal(width.props['aria-pressed'], true);
  assert.equal(useWorkbenchStore.getState().layoutOverrides.sidebarWidthPx, 288);
  act(() => root.findByProps({ 'data-testid': 'workspace-layout-reset' }).props.onClick());
  assertMode('studio');
  assert.deepEqual(useWorkbenchStore.getState().layoutOverrides, {});
  act(() => cards[0].props.onClick());
  assertMode('muse');
});

test('WorkspaceModeSidebar renders personal and unified studio layouts with accessible project navigation', async t => {
  const mod = await bundleTsModule(
    'src/stores/useWorkbenchStore.ts',
    'src/windows/main/WorkspaceModeSidebar.tsx',
    'src/windows/main/MuseGoalsDrawer.tsx',
  );

  const renderTreeJson = (element, inspect) => {
    let tr;
    act(() => { tr = renderer.create(element); });
    try {
      inspect?.(tr.root);
      return JSON.stringify(tr.toJSON());
    } finally {
      act(() => { tr.unmount(); });
    }
  };

  const labels = catalogs['zh-CN'];
  const assertProjects = root => {
    const sections = root.findAllByProps({ 'data-testid': 'sidebar-projects' });
    assert.equal(sections.length, 1);
    const [section] = sections;
    assert.equal(section.props['aria-label'], labels.sidebarProjects.title);
    assert.ok(!section.props.hidden && !section.props['aria-hidden']);
    const header = section.findByProps({ title: labels.sidebarProjects.title });
    assertKeyboardButton(header);
    assert.ok(visibleText(header).includes(labels.sidebarProjects.title));
    assert.equal(header.props['aria-expanded'], true);
    const content = section.findByProps({ id: header.props['aria-controls'] });
    assert.equal(content.props.hidden, false);
    act(() => header.props.onClick());
    assert.equal(header.props['aria-expanded'], false);
    assert.equal(content.props.hidden, true);
    act(() => header.props.onClick());
    assert.equal(content.props.hidden, false);
    const add = section.findByProps({ 'data-project-add': true }).findByType('button');
    assert.equal(add.props['aria-label'], labels.sidebarProjects.add);
    assert.equal(add.props.disabled, true, 'An offline sidebar cannot create a project');
  };

  // 1. Default Muse sidebar
  act(() => {
    mod.useWorkbenchStore.setState({
      workspaceMode: 'muse',
      sidebarCollapsed: false,
      railView: 'home',
      bootstrapPhase: 'ready',
      cuemeshOnline: false,
      layoutOverrides: {},
    });
  });
  const museTree = renderTreeJson(React.createElement(mod.WorkspaceModeSidebar), root => {
    assertProjects(root);
    const more = root.findByProps({ 'data-testid': 'sidebar-more-trigger' });
    assertKeyboardButton(more);
    assert.equal(more.props['aria-expanded'], false);
    let prevented = false;
    act(() => more.props.onKeyDown({ key: 'ArrowDown', preventDefault: () => { prevented = true; } }));
    assert.equal(prevented, true);
    assert.equal(more.props['aria-expanded'], true);
    const menu = root.findByProps({ 'data-testid': 'sidebar-more-popover' });
    assert.equal(menu.props.role, 'menu');
    assert.equal(mod.useWorkbenchStore.getState().overlayOcclusionCount, 1);
    assert.equal(menu.props.id, more.props['aria-controls']);
    assert.ok(menu.findAllByProps({ role: 'menuitem' }).length > 0);
    prevented = false;
    act(() => menu.props.onKeyDown({
      key: 'Escape', nativeEvent: { isComposing: false },
      preventDefault: () => { prevented = true; }, stopPropagation() {},
    }));
    assert.equal(prevented, true);
    assert.equal(more.props['aria-expanded'], false);
    assert.equal(root.findAllByProps({ 'data-testid': 'sidebar-more-popover' }).length, 0);
    assert.equal(mod.useWorkbenchStore.getState().overlayOcclusionCount, 0);
  });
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
  const unifiedTree = renderTreeJson(React.createElement(mod.WorkspaceModeSidebar), root => {
    assertProjects(root);
    const sections = root.findByProps({ 'data-testid': 'studio-projects' })
      .findAll(node => ['studio-orca-bots-section', 'sidebar-projects'].includes(node.props['data-testid']));
    assert.deepEqual(sections.map(section => section.props['data-testid']), [
      'studio-orca-bots-section', 'sidebar-projects',
    ]);
  });
  assert.match(unifiedTree, /DCC Buddy Threads Sidebar/);

  // 3. Studio Workbench sidebar with priority thread
  act(() => {
    mod.useWorkbenchStore.getState().setWorkspaceMode('studio');
    mod.useWorkbenchStore.setState({
      sidebarCollapsed: false,
      railView: 'home',
      threads: [
        {
          id: 'personal_voxy-lead',
          cuemeshSessionId: 'personal_voxy-lead',
          agentId: 'voxy-lead',
          title: 'Personal',
          turns: [],
          running: false,
          updatedAt: new Date().toISOString(),
        },
        {
          id: 'th-1',
          cuemeshSessionId: 'th-1',
          agentId: 'voxy-lead',
          title: '修复 Windows 最大化边界溢出',
          turns: [],
          running: true,
          updatedAt: new Date().toISOString(),
        },
        {
          id: 'th-pinned', cuemeshSessionId: 'th-pinned', agentId: 'voxy-lead',
          title: 'Pinned example', turns: [], pinned: true, running: false, updatedAt: new Date().toISOString(),
        },
        {
          id: 'th-idle', cuemeshSessionId: 'th-idle', agentId: 'voxy-lead',
          title: 'Ordinary example', turns: [], running: false, updatedAt: new Date().toISOString(),
        },
      ],
    });
  });
  const studioTree = renderTreeJson(React.createElement(mod.WorkspaceModeSidebar), root => {
    const newChat = root.findByProps({ 'data-tour-anchor': 'new' });
    assertKeyboardButton(newChat);
    assert.equal(visibleText(newChat), labels.sidebar.newConversation);
    const priority = root.findByProps({ 'data-testid': 'studio-priority-toggle' });
    assertKeyboardButton(priority);
    const rows = () => root.findAll(node => node.props['data-testid']?.startsWith('thread-row-'))
      .map(node => node.props['data-testid']);
    assert.deepEqual(rows().sort(), ['thread-row-th-1', 'thread-row-th-idle', 'thread-row-th-pinned']);
    assert.equal(priority.props['aria-pressed'], false);
    act(() => priority.props.onClick());
    assert.equal(priority.props['aria-pressed'], true);
    assert.deepEqual(rows(), ['thread-row-th-pinned', 'thread-row-th-1']);
    act(() => priority.props.onClick());
    assert.equal(rows().length, 3);
  });
  assert.match(studioTree, /DCC Buddy Threads Sidebar/);
  assert.doesNotMatch(studioTree, /Dots/);
  assert.match(studioTree, /data-dcc-status/);
  assert.match(studioTree, /修复 Windows 最大化边界溢出/);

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
  t.after(() => { if (mounted) act(() => mounted.unmount()); });
  const status = () => mounted.root.find(node => !!node.props['data-dcc-status']);
  const personalButton = mounted.root.find(node => node.type === 'button' &&
    node.findAllByProps({ role: 'status' }).some(child => child.props['data-dcc-status']));
  assertKeyboardButton(personalButton);
  assert.equal(status().props['data-dcc-status'], 'thinking');
  assert.doesNotMatch(JSON.stringify(mounted.toJSON()), /work\.svg/);
  act(() => personalButton.props.onClick());
  assert.deepEqual(selected, [personal]);
  act(() => mod.useWorkbenchStore.setState({
    activeThreadId: personal,
    runActivity: new Map([[personal, { sessionId: personal, state: 'mcp' }]]),
  }));
  assert.equal(status().props['data-dcc-status'], 'mcp');
  assert.equal(personalButton.props['aria-current'], 'page');
  assert.match(JSON.stringify(mounted.toJSON()), /work\.svg/);
  act(() => mod.useWorkbenchStore.setState({ activeThreadId: 'th-1' }));
  assert.equal(status().props['data-dcc-status'], 'executing');
  assert.equal(personalButton.props['aria-current'], undefined);
  assert.doesNotMatch(JSON.stringify(mounted.toJSON()), /work\.svg/);
  act(() => mounted.root.findByProps({ title: '查看进行中的目标' }).props.onClick());
  assert.equal(mod.useWorkbenchStore.getState().goalsPanelOpen, true);
  act(() => mounted.unmount());
  mounted = null;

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
  assert.match(mainRs, /embedded_assistant::start\(\s*app\.handle\(\),\s*window_frame::fit_window_to_monitor,\s*move \|\|/);
  assert.match(mainRs, /status\.web_bundle_hosted[\s\S]*?!status\.lan_enabled[\s\S]*?then_some\(status\.port\)/);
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
