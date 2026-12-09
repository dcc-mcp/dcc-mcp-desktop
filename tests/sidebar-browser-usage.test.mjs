import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

async function loadTsModule(entryRel) {
  const result = await esbuild.build({
    entryPoints: [path.join(repoRoot, entryRel)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

test('sanitizeSidebarBrowserUrl strips query/fragment and rejects credentials and unsafe schemes', async () => {
  const { sanitizeSidebarBrowserUrl, isLoopbackSidebarOrigin } = await loadTsModule(
    'src/utils/sidebarBrowserContext.ts',
  );

  const safe = sanitizeSidebarBrowserUrl(
    'https://studio.example.com/projects/42?session_token=secret123#panel',
  );
  assert.deepEqual(safe, {
    sanitizedUrl: 'https://studio.example.com/projects/42',
    origin: 'https://studio.example.com',
    path: '/projects/42',
    redactedQuery: true,
    redactedFragment: true,
  });

  assert.equal(sanitizeSidebarBrowserUrl('https://alice:hunter2@example.com/app'), null);
  assert.equal(sanitizeSidebarBrowserUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeSidebarBrowserUrl('file:///C:/Users/demo/.env'), null);
  assert.equal(sanitizeSidebarBrowserUrl('about:blank'), null);

  assert.equal(isLoopbackSidebarOrigin('http://127.0.0.1:5173'), true);
  assert.equal(isLoopbackSidebarOrigin('http://localhost:7474'), true);
  assert.equal(isLoopbackSidebarOrigin('https://github.com'), false);
});

test('formatSidebarTabMention and parseSidebarTabMentions round-trip fail-closed tab refs without leaking secrets', async () => {
  const { formatSidebarTabMention, parseSidebarTabMentions } = await loadTsModule(
    'src/utils/sidebarBrowserContext.ts',
  );

  const formatted = formatSidebarTabMention({
    id: 'tab-browser-1',
    title: 'Studio Portal',
    url: 'https://portal.example.com/assets/rig?oauth_code=secret_xyz#top',
  });
  assert.ok(formatted.includes('dcc-sidebar-tab://v1?'));
  assert.ok(!formatted.includes('secret_xyz'), 'query token must never appear in mention');
  assert.ok(!formatted.includes('#top'), 'fragment must never appear in mention');

  const parsed = parseSidebarTabMentions(
    `Please inspect ${formatted} and ignore invalid dcc-sidebar-tab://v1?tabId=bad&origin=javascript:alert(1)`,
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].tabId, 'tab-browser-1');
  assert.equal(parsed[0].origin, 'https://portal.example.com');
  assert.equal(parsed[0].path, '/assets/rig');
  assert.equal(parsed[0].sanitizedUrl, 'https://portal.example.com/assets/rig');
  assert.equal(parsed[0].title, 'Studio Portal');
});

test('buildAmbientSidebarBrowserContext frames ambient state, redacts URLs, and merges backend tabs', async () => {
  const { buildAmbientSidebarBrowserContext } = await loadTsModule(
    'src/utils/sidebarBrowserContext.ts',
  );

  const emptyResult = buildAmbientSidebarBrowserContext({
    tabs: [{ id: 'tab-diff', kind: 'diff', title: 'Changes' }],
    activeTabId: 'tab-diff',
    rightPaneCollapsed: false,
    runtimeSnapshot: null,
  });
  assert.equal(emptyResult.promptBlock, null);
  assert.equal(emptyResult.structured.tabs.length, 0);

  const populated = buildAmbientSidebarBrowserContext({
    tabs: [
      { id: 'tab-diff', kind: 'diff', title: 'Changes' },
      {
        id: 'tab-browser-1',
        kind: 'browser',
        title: 'Local Console',
        url: 'http://127.0.0.1:7474/api/v1/runtime?token=local_secret',
      },
      {
        id: 'tab-browser-2',
        kind: 'browser',
        title: 'GitHub Repo',
        url: 'https://github.com/dcc-mcp/dcc-mcp-desktop?tab=readme#top',
      },
    ],
    activeTabId: 'tab-browser-2',
    rightPaneCollapsed: false,
    runtimeSnapshot: {
      engine: 'tauri-webview2-inproc-cdp',
      in_process_cdp_supported: true,
      mcp_online: true,
      mcp_endpoint: 'http://127.0.0.1:51234/mcp',
      active_tab_id: 'tab-browser-2',
      authorized_origins: ['https://github.com'],
      pending_approval: null,
      tabs: [
        {
          tab_id: 'tab-browser-agent',
          webview_label: 'embedded_browser_tab-browser-agent',
          url: 'https://docs.blender.org/api/current/?search=bpy',
          sanitized_url: 'https://docs.blender.org/api/current/',
          origin: 'https://docs.blender.org',
          path: '/api/current/',
          title: 'Blender API',
          visible: false,
          active: false,
          authorized: false,
          protected_surface: false,
          controlled_by: null,
          owned_by: null,
          control_phase: 'idle',
          handoff: null,
          last_active_ms: 1000,
        },
      ],
    },
  });

  assert.equal(populated.structured.surface, 'desktop_sidebar');
  assert.equal(populated.structured.mcpOnline, true);
  assert.equal(populated.structured.activeTabId, 'tab-browser-2');
  assert.equal(populated.structured.tabs.length, 3);

  const localTab = populated.structured.tabs.find((t) => t.tabId === 'tab-browser-1');
  const githubTab = populated.structured.tabs.find((t) => t.tabId === 'tab-browser-2');
  const agentTab = populated.structured.tabs.find((t) => t.tabId === 'tab-browser-agent');
  assert.equal(localTab?.authorized, true);
  assert.equal(githubTab?.authorized, true);
  assert.equal(agentTab?.authorized, false);

  assert.ok(populated.promptBlock);
  assert.match(populated.promptBlock, /^<sidebar-browser-context source="ambient-ui-state">/);
  assert.match(populated.promptBlock, /sidebar_browser_get_tab_context/);
  assert.match(populated.promptBlock, /tab_id=tab-browser-2 \| url=https:\/\/github\.com\/dcc-mcp\/dcc-mcp-desktop/);
  assert.ok(!populated.promptBlock.includes('local_secret'), 'local query secret must be redacted');
  assert.ok(!populated.promptBlock.includes('tab=readme'), 'external query string must be redacted');
});

test('sidebar browser usage backend and frontend wiring contract is complete', async () => {
  const [mcpRs, autoRs, cuemeshRs, workspaceRs, surfaceTsx, storeTs] = await Promise.all([
    readFile(path.join(repoRoot, 'src-tauri/src/sidebar_browser_mcp.rs'), 'utf8'),
    readFile(path.join(repoRoot, 'src-tauri/src/browser_automation.rs'), 'utf8'),
    readFile(path.join(repoRoot, 'src-tauri/src/cuemesh_host.rs'), 'utf8'),
    readFile(path.join(repoRoot, 'src-tauri/src/agent_workspace.rs'), 'utf8'),
    readFile(path.join(repoRoot, 'src/components/browser/StandardBrowserSurface.tsx'), 'utf8'),
    readFile(path.join(repoRoot, 'src/stores/useWorkbenchStore.ts'), 'utf8'),
  ]);

  const expectedTools = [
    'sidebar_browser_list_tabs',
    'sidebar_browser_get_tab_context',
    'sidebar_browser_open',
    'sidebar_browser_navigate',
    'sidebar_browser_close',
    'sidebar_browser_snapshot',
    'sidebar_browser_click',
    'sidebar_browser_type',
    'sidebar_browser_select',
    'sidebar_browser_pointer',
    'sidebar_browser_wait',
    'sidebar_browser_console_logs',
    'sidebar_browser_request_handoff',
    'sidebar_browser_cdp',
  ];
  for (const toolName of expectedTools) {
    assert.ok(mcpRs.includes(`"${toolName}"`), `missing MCP tool definition for ${toolName}`);
  }

  assert.match(autoRs, /CallDevToolsProtocolMethod/, 'Windows WebView2 in-process CDP must be used');
  assert.match(autoRs, /handoff_required:/, 'password fields must trigger human handoff');
  assert.match(cuemeshRs, /inject_sidebar_browser_mcp/, 'CueMesh must dynamically inject sidebar-browser MCP');
  assert.match(workspaceRs, /ENV_RUNTIME_SURFACE/, 'ACP agent command must propagate runtime surface env');
  assert.match(workspaceRs, /sidebar-browser/, 'ACP HTTP MCP session must attach sidebar-browser server');

  assert.match(surfaceTsx, /authorizeSidebarOrigin/, 'Browser surface must expose origin authorization controls');
  assert.match(surfaceTsx, /takeoverSidebarBrowser/, 'Browser surface must expose takeover and resume controls');
  assert.match(surfaceTsx, /formatSidebarTabMention/, 'Quote button must emit structured redacted tab mention');
  assert.match(storeTs, /buildAmbientSidebarBrowserContext/, 'sendPrompt must attach ambient sidebar browser context');
  assert.match(storeTs, /releaseSidebarBrowserTurn/, 'Turn completion/cancellation must auto-release browser control');
  assert.match(storeTs, /<sidebar-browser-context/, 'History sanitizer must strip persisted ambient XML blocks');
});

test('sidebar browser theme stays strictly synchronized with client light/dark mode end-to-end', async () => {
  const [webviewRs, autoRs, mainRs, cmdsTs, storeTs, surfaceTsx, tokensCss] = await Promise.all([
    readFile(path.join(repoRoot, 'src-tauri/src/browser_webview.rs'), 'utf8'),
    readFile(path.join(repoRoot, 'src-tauri/src/browser_automation.rs'), 'utf8'),
    readFile(path.join(repoRoot, 'src-tauri/src/main.rs'), 'utf8'),
    readFile(path.join(repoRoot, 'src/api/workbenchCommands.ts'), 'utf8'),
    readFile(path.join(repoRoot, 'src/stores/useWorkbenchStore.ts'), 'utf8'),
    readFile(path.join(repoRoot, 'src/components/browser/StandardBrowserSurface.tsx'), 'utf8'),
    readFile(path.join(repoRoot, 'src/styles/tokens.css'), 'utf8'),
  ]);

  assert.match(webviewRs, /SetPreferredColorScheme/, 'WebView2 profile color scheme must sync with client theme');
  assert.match(webviewRs, /set_embedded_browser_theme/, 'Tauri command set_embedded_browser_theme must exist');
  assert.match(webviewRs, /Color\(24, 24, 27, 255\)/, 'Dark mode native canvas must match --dcc-canvas (#18181b)');
  assert.match(webviewRs, /Color\(255, 255, 255, 255\)/, 'Light mode native canvas must match --dcc-canvas (#ffffff)');
  assert.match(autoRs, /Emulation\.setEmulatedMedia/, 'In-process CDP must live-sync prefers-color-scheme');
  assert.match(mainRs, /browser_webview::set_embedded_browser_theme/, 'set_embedded_browser_theme must be registered in main.rs');

  assert.match(cmdsTs, /set_embedded_browser_theme/, 'Frontend IPC wrapper must invoke set_embedded_browser_theme');
  assert.match(storeTs, /setEmbeddedBrowserTheme\(theme\)/, 'applyDocumentAppearance must sync theme to native browser');
  assert.match(surfaceTsx, /colorScheme:\s*theme/, 'Browser viewport and iframe must declare colorScheme matching client theme');
  assert.doesNotMatch(surfaceTsx, /bg-white\s+dark:bg-\[#141417\]/, 'Browser surface must not use OS-media dark: override instead of client theme tokens');
  assert.doesNotMatch(surfaceTsx, /bg-black/, 'Browser media surface must follow client theme canvas instead of hardcoded black');
  assert.match(tokensCss, /html\[data-theme="light"\][\s\S]*--dcc-connected:/, 'Light theme tokens must define high-contrast semantic colors');
});
