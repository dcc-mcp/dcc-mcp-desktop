import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const root = process.cwd();
const require = createRequire(import.meta.url);

async function bundleVirtualModule(contents) {
  const result = await build({
    stdin: {
      contents,
      resolveDir: root,
      loader: 'tsx',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    logLevel: 'silent',
    jsx: 'automatic',
    banner: { js: 'const __viteGlobStub = () => ({});' },
    define: { 'import.meta.glob': '__viteGlobStub' },
    plugins: [
      {
        name: 'stub-tauri-i18n-and-css',
        setup(b) {
          b.onResolve({ filter: /\.css$/ }, (args) => ({
            path: args.path,
            namespace: 'empty-css',
          }));
          b.onLoad({ filter: /.*/, namespace: 'empty-css' }, () => ({
            contents: '',
            loader: 'js',
          }));
          b.onResolve({ filter: /\.\.\/i18n$/ }, () => ({
            path: 'virtual-i18n',
            namespace: 'stub-i18n',
          }));
          b.onLoad({ filter: /.*/, namespace: 'stub-i18n' }, () => ({
            contents:
              'export default { language: "zh-CN", t: (k) => k }; export const normalizeLocaleCode = (v) => v || "zh-CN"; export const setAppLocale = async () => {}; export const getLocaleMeta = () => ({ code: "zh-CN", nativeName: "简体中文" }); export const getAvailableLocales = () => [];',
            loader: 'js',
          }));
          b.onResolve({ filter: /^react-i18next$/ }, () => ({
            path: 'virtual-react-i18next',
            namespace: 'stub-react-i18next',
          }));
          b.onLoad({ filter: /.*/, namespace: 'stub-react-i18next' }, () => ({
            contents: 'export const useTranslation = () => ({ t: (k) => k });',
            loader: 'js',
          }));
          b.onResolve({ filter: /DccBrandLogo$/ }, () => ({
            path: 'DccBrandLogo',
            namespace: 'brand-logo-stub',
          }));
          b.onLoad({ filter: /.*/, namespace: 'brand-logo-stub' }, () => ({
            contents: `
              export function DccBrandLogo() { return null; }
              export function normalizeDccKey(s) { return String(s || '').toLowerCase(); }
              export function resolveDccReferenceMeta(ref) { return { online: false, dccId: ref, displayName: ref }; }
            `,
            loader: 'js',
          }));
          b.onResolve({ filter: /^@tauri-apps\// }, (args) => ({
            path: args.path,
            namespace: 'tauri-stub',
          }));
          b.onLoad({ filter: /.*/, namespace: 'tauri-stub' }, () => ({
            contents: `
              export async function invoke() { return null; }
              export async function listen() { return () => {}; }
              export function getCurrentWindow() {
                return {
                  minimize() {},
                  toggleMaximize() {},
                  isMaximized: async () => false,
                  onResized: async () => () => {},
                  hide() {},
                  close() {},
                  setTitle() {},
                };
              }
            `,
            loader: 'js',
          }));
          b.onResolve({ filter: /^[^./]/ }, (args) => {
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
  return import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
  );
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
    clear: () => map.clear(),
  };
}

function collectText(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  if (typeof node === 'object' && node.children) {
    return node.children.map(collectText).join('');
  }
  return '';
}

test('buddyIdentity defaults to DCC Buddy, migrates legacy untouched names, and safely rewrites prose', async () => {
  const mod = await bundleVirtualModule(`
    export * from './src/utils/buddyIdentity.ts';
  `);

  assert.equal(mod.DEFAULT_BUDDY_NAME, 'DCC Buddy');
  assert.equal(mod.normalizeBuddyName('Voxy', false), 'DCC Buddy');
  assert.equal(mod.normalizeBuddyName('Voxy Lead', false), 'DCC Buddy');
  assert.equal(mod.normalizeBuddyName('光仔', false), 'DCC Buddy');
  assert.equal(mod.normalizeBuddyName('', false), 'DCC Buddy');
  assert.equal(mod.normalizeBuddyName('Studio Buddy', true), 'Studio Buddy');
  assert.equal(mod.normalizeBuddyName('星辰伙伴', true), '星辰伙伴');

  assert.equal(
    mod.parseIdentityMdName('# IDENTITY.md\n\n- **Name**: Studio Buddy\n- **Role**: Agent\n'),
    'Studio Buddy',
  );
  assert.equal(mod.normalizeFeedProposalSource('Voxy Proposal', 'Studio Buddy'), 'Studio Buddy Proposal');
  assert.equal(mod.normalizeFeedProposalSource('DCC Buddy Proposal', '星辰伙伴'), '星辰伙伴 Proposal');
  assert.equal(mod.formatBuddyWindowTitle('DCC Buddy'), 'DCC Buddy');
  assert.equal(mod.formatBuddyWindowTitle('Studio Buddy'), 'Studio Buddy · DCC Buddy');

  const prose = [
    'Voxy manages Maya scenes and 光仔 writes reports.',
    'Keep `voxy-lead`, `personal_voxy-lead`, and https://github.com/dcc-mcp/dcc-buddy intact.',
    '```ts',
    "const id = 'voxy-lead'; // Voxy literal inside fence",
    '```',
  ].join('\n');

  const rewritten = mod.rewriteSelfNameInProse(prose, ['Voxy', '光仔'], 'Nebula Buddy');
  assert.ok(rewritten.includes('Nebula Buddy manages Maya scenes and Nebula Buddy writes reports.'));
  assert.ok(rewritten.includes('`voxy-lead`'));
  assert.ok(rewritten.includes('`personal_voxy-lead`'));
  assert.ok(rewritten.includes('https://github.com/dcc-mcp/dcc-buddy'));
  assert.ok(rewritten.includes("// Voxy literal inside fence"));
});

test('global Zustand Buddy identity cascades rename across Settings card, Memory view, Feed proposals, and resets cleanly', async () => {
  const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const storage = createMemoryStorage();
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;

  const mockDocument = {
    title: 'DCC Buddy',
    documentElement: {
      dataset: {},
      style: { setProperty() {} },
      setAttribute() {},
      removeAttribute() {},
      classList: { toggle() {}, add() {}, remove() {} },
    },
  };
  globalThis.window = {
    innerWidth: 1440,
    innerHeight: 900,
    localStorage: storage,
    location: {
      href: 'http://127.0.0.1:5173/',
      origin: 'http://127.0.0.1:5173',
      hostname: '127.0.0.1',
      port: '5173',
      search: '',
      protocol: 'http:',
    },
    addEventListener() {},
    removeEventListener() {},
    setTimeout: () => 0,
    clearTimeout: () => {},
  };
  globalThis.localStorage = storage;
  globalThis.document = mockDocument;

  let persistedIdentityName = 'DCC Buddy';
  let persistedSoulMd = '# SOUL.md\n\nDCC Buddy always verifies live state.\n';
  let persistedMemoryMd = '# MEMORY.md\n\n## Facts\n- 2026-12-09 · [identity] 全局智能体名称统一为「DCC Buddy」\n';
  let patchedProfileBody = null;
  let putIdentityBody = null;

  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    const method = (init.method || 'GET').toUpperCase();
    if (href.includes('/api/v1/personal/voxy-lead/identity') && method === 'PUT') {
      putIdentityBody = JSON.parse(String(init.body || '{}'));
      persistedIdentityName = putIdentityBody.name || persistedIdentityName;
      persistedSoulMd = `# SOUL.md\n\n${persistedIdentityName} always verifies live state.\n`;
      persistedMemoryMd = `# MEMORY.md\n\n## Facts\n- 2026-12-09 · [identity] 全局智能体名称统一为「${persistedIdentityName}」\n`;
      return new Response(
        JSON.stringify({ ok: true, identity_name: persistedIdentityName }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (href.includes('/api/v1/agents/voxy-lead') && method === 'GET') {
      return new Response(
        JSON.stringify({
          id: 'voxy-lead',
          name: persistedIdentityName,
          description: `${persistedIdentityName} lead agent`,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"1"' } },
      );
    }
    if (href.includes('/api/v1/agents/voxy-lead') && method === 'PATCH') {
      patchedProfileBody = JSON.parse(String(init.body || '{}'));
      return new Response(
        JSON.stringify({
          id: 'voxy-lead',
          ...patchedProfileBody,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"2"' } },
      );
    }
    if (href.includes('/api/v1/personal/voxy-lead/memory') && method === 'GET') {
      return new Response(
        JSON.stringify({
          agent_id: 'voxy-lead',
          identity_name: persistedIdentityName,
          workspace_path: '~/.dcc-buddy/cuemesh/personal/voxy-lead',
          gauge: { lines: 4, max_lines: 200, bytes: 180, max_bytes: 24576, pct: 2, status: 'healthy' },
          memory_md: persistedMemoryMd,
          identity_md: `# IDENTITY.md\n\n- **Name**: ${persistedIdentityName}\n`,
          soul_md: persistedSoulMd,
          heartbeat_md: '# HEARTBEAT.md\n\n1. Check live scenes.\n',
          hash: 'abc123',
          topics: [],
          logs: [],
          episodes: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ error: 'offline' }), { status: 503 });
  };

  try {
    const mod = await bundleVirtualModule(`
      export { useWorkbenchStore, resolveAgentDisplayName } from './src/stores/useWorkbenchStore.ts';
      export { BuddyIdentitySettingsCard } from './src/windows/main/settings/BuddyIdentitySettingsCard.tsx';
      export { PersonalMemoryView } from './src/windows/main/PersonalMemoryView.tsx';
      export { DEFAULT_BUDDY_NAME } from './src/utils/buddyIdentity.ts';
    `);

    const { useWorkbenchStore, BuddyIdentitySettingsCard, PersonalMemoryView, DEFAULT_BUDDY_NAME } = mod;

    // Seed store with lead agent, personal thread, and a legacy proposal Feed item
    useWorkbenchStore.setState({
      cuemeshAgents: [
        {
          id: 'voxy-lead',
          name: DEFAULT_BUDDY_NAME,
          avatar: 'classic',
          role: 'lead',
          description: `${DEFAULT_BUDDY_NAME} 个人工作室主智能体`,
          instructions: '',
          online: true,
        },
      ],
      threads: [
        {
          id: 'personal_voxy-lead',
          cuemeshSessionId: 'personal_voxy-lead',
          agentId: 'voxy-lead',
          title: DEFAULT_BUDDY_NAME,
          running: false,
          eventCursor: 0,
          updatedAt: new Date().toISOString(),
          turns: [],
        },
      ],
      feedItems: [
        {
          id: 'prop_1',
          sourceKind: 'proposal',
          topicTag: 'MCP 生态',
          title: 'Proposal',
          summaryBeforeLink: '',
          linkText: 'dcc-mcp',
          linkUrl: 'https://github.com/dcc-mcp',
          summaryAfterLink: '',
          publishedAt: new Date().toISOString(),
          metrics: { source: 'Voxy Proposal' },
          actionKind: 'do_it',
          actionLabel: 'Do it',
          chatPrompt: 'test',
          liked: false,
        },
      ],
    });

    assert.equal(useWorkbenchStore.getState().buddyName, 'DCC Buddy');

    let renderer;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(
          'div',
          null,
          React.createElement(BuddyIdentitySettingsCard),
          React.createElement(PersonalMemoryView),
        ),
      );
    });

    const initialText = collectText(renderer.toJSON());
    assert.ok(initialText.includes('当前全局名称：DCC Buddy'));
    assert.ok(initialText.includes('「DCC Buddy」'));

    // Trigger global rename to "Studio Buddy"
    let report;
    await act(async () => {
      report = await useWorkbenchStore.getState().renameBuddy('Studio Buddy');
    });

    assert.ok(report, 'renameBuddy should return a sync report');
    assert.equal(report.config.name, 'Studio Buddy');
    assert.equal(report.verification.verified, true);
    assert.equal(report.verification.identityMdName, 'Studio Buddy');
    assert.equal(putIdentityBody?.name, 'Studio Buddy');
    assert.equal(patchedProfileBody?.name, 'Studio Buddy');
    assert.ok(patchedProfileBody?.description?.includes('Studio Buddy'));

    const afterState = useWorkbenchStore.getState();
    assert.equal(afterState.buddyName, 'Studio Buddy');
    assert.equal(afterState.buddyIdentity.name, 'Studio Buddy');
    assert.equal(afterState.buddyIdentity.customized, true);
    assert.equal(afterState.cuemeshAgents[0].name, 'Studio Buddy');
    assert.equal(afterState.threads[0].title, 'Studio Buddy');
    assert.equal(afterState.feedItems[0].metrics.source, 'Studio Buddy Proposal');
    assert.equal(mockDocument.title, 'Studio Buddy · DCC Buddy');

    const renamedText = collectText(renderer.toJSON());
    assert.ok(renamedText.includes('当前全局名称：Studio Buddy'));
    assert.ok(renamedText.includes('「Studio Buddy」'));
    assert.ok(renamedText.includes('记忆与配置一致性校验通过'));

    // Trigger rename via saveRuntimeConfig({ agentName }) to prove single unified pipeline
    await act(async () => {
      await useWorkbenchStore.getState().saveRuntimeConfig({ agentName: '星辰伙伴' });
    });
    assert.equal(useWorkbenchStore.getState().buddyName, '星辰伙伴');
    assert.equal(useWorkbenchStore.getState().feedItems[0].metrics.source, '星辰伙伴 Proposal');
    assert.equal(persistedIdentityName, '星辰伙伴');

    // Reset back to default "DCC Buddy"
    await act(async () => {
      await useWorkbenchStore.getState().resetBuddyName();
    });
    assert.equal(useWorkbenchStore.getState().buddyName, 'DCC Buddy');
    assert.equal(useWorkbenchStore.getState().buddyIdentity.customized, false);
    assert.equal(useWorkbenchStore.getState().threads[0].title, 'DCC Buddy');
    assert.equal(mockDocument.title, 'DCC Buddy');

    await act(async () => {
      renderer.unmount();
    });
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    globalThis.fetch = prevFetch;
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  }
});

test('Rust backend buddy_identity module and locales enforce unified DCC Buddy naming without legacy Voxy labels', async () => {
  const [rustIdentity, rustMain, zhCn, enUs, jaJp] = await Promise.all([
    readFile(path.join(root, 'src-tauri/src/buddy_identity.rs'), 'utf8'),
    readFile(path.join(root, 'src-tauri/src/main.rs'), 'utf8'),
    readFile(path.join(root, 'src/locales/zh-CN.json'), 'utf8'),
    readFile(path.join(root, 'src/locales/en-US.json'), 'utf8'),
    readFile(path.join(root, 'src/locales/ja-JP.json'), 'utf8'),
  ]);

  assert.ok(rustIdentity.includes('pub const DEFAULT_BUDDY_NAME: &str = "DCC Buddy"'));
  assert.ok(rustIdentity.includes('pub async fn get_buddy_identity'));
  assert.ok(rustIdentity.includes('pub async fn update_buddy_identity'));
  assert.ok(rustIdentity.includes('pub async fn verify_buddy_identity_memory'));
  assert.ok(rustMain.includes('buddy_identity::get_buddy_identity'));
  assert.ok(rustMain.includes('buddy_identity::update_buddy_identity'));
  assert.ok(rustMain.includes('buddy_identity::verify_buddy_identity_memory'));

  for (const [name, raw] of [
    ['zh-CN', zhCn],
    ['en-US', enUs],
    ['ja-JP', jaJp],
  ]) {
    assert.equal(
      /\bVoxy\b/i.test(raw),
      false,
      `locale ${name} must not contain legacy 'Voxy' labels`,
    );
  }
});
