import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

async function bundleTsModule(relPath, extraStubs = {}) {
  const absPath = path.join(repoRoot, relPath);
  const result = await esbuild.build({
    entryPoints: [absPath],
    bundle: true,
    jsx: 'automatic',
    format: 'esm',
    platform: 'node',
    write: false,
    banner: { js: 'const __viteGlobStub = () => ({});' },
    define: { 'import.meta.glob': '__viteGlobStub' },
    plugins: [
      {
        name: 'resolve-for-node-test',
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
          build.onResolve({ filter: /^react-i18next$/ }, () => ({
            path: 'virtual-react-i18next',
            namespace: 'stub-react-i18next',
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub-react-i18next' }, () => ({
            contents:
              'export const useTranslation = () => ({ t: (k, vars) => vars ? `${k}:${JSON.stringify(vars)}` : k, i18n: { language: "zh-CN" } });',
            loader: 'js',
          }));
          build.onResolve({ filter: /^@tauri-apps\// }, (args) => ({
            path: args.path,
            namespace: 'stub-tauri',
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub-tauri' }, () => ({
            contents:
              'export const invoke = async () => null; export const listen = async () => () => {}; export const getCurrentWindow = () => ({ minimize(){}, toggleMaximize(){}, isMaximized: async () => false, onResized: async () => () => {}, close(){}, hide(){}, startDragging(){}, setAlwaysOnTop(){} });',
            loader: 'js',
          }));
          for (const [pattern, code] of Object.entries(extraStubs)) {
            build.onResolve({ filter: new RegExp(pattern) }, () => ({
              path: `virtual-${pattern}`,
              namespace: `stub-${pattern}`,
            }));
            build.onLoad({ filter: /.*/, namespace: `stub-${pattern}` }, () => ({
              contents: code,
              loader: 'js',
            }));
          }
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
  return import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
  );
}

test('buddyIdentity defaults cleanly to DCC Buddy with canonical lead ID "buddy" and rewrites prose safely', async () => {
  const mod = await bundleTsModule('src/utils/buddyIdentity.ts');
  assert.equal(mod.DEFAULT_BUDDY_NAME, 'DCC Buddy');
  assert.equal(mod.CANONICAL_LEAD_AGENT_ID, 'buddy');

  const input = [
    '# Notes',
    'DCC Buddy inspects Maya rigs and DCC Buddy exports USD.',
    'Keep `buddy` and `desktop-buddy.cuemesh.yaml` untouched.',
    'Repo: https://github.com/dcc-mcp/dcc-buddy',
    '```ts',
    "const id = 'buddy'; // DCC Buddy in code fence stays verbatim",
    '```',
  ].join('\n');

  const out = mod.rewriteCompanionNameInProse(input, ['DCC Buddy'], 'Studio Buddy');
  assert.match(out, /Studio Buddy inspects Maya rigs and Studio Buddy exports USD\./);
  assert.match(out, /`buddy`/);
  assert.match(out, /`desktop-buddy\.cuemesh\.yaml`/);
  assert.match(out, /https:\/\/github\.com\/dcc-mcp\/dcc-buddy/);
  assert.match(out, /\/\/ DCC Buddy in code fence stays verbatim/);

  assert.equal(
    mod.resolveGlobalBuddyName({
      buddyIdentity: { name: '星辰伙伴' },
      runtimeConfig: { agentName: 'DCC Buddy' },
      leadAgentId: 'buddy',
    }),
    '星辰伙伴',
  );
});

test('threadManager enforces Mode 2 unified multi-thread invariants, default inbox promotion, forking, and bucketing', async () => {
  const mod = await bundleTsModule('src/utils/threadManager.ts');
  const now = new Date(2026, 11, 9, 15, 0, 0);
  const iso = (d, h = 12) => new Date(2026, 11, d, h, 0, 0).toISOString();

  const initial = [
    { id: 't1', cuemeshSessionId: 't1', agentId: 'buddy', title: 'General', running: false, eventCursor: -1, updatedAt: iso(9, 14), turns: [] },
    { id: 't2', cuemeshSessionId: 't2', agentId: 'buddy', title: 'Maya Rigging', running: false, eventCursor: -1, updatedAt: iso(9, 13), turns: [] },
    { id: 't3', cuemeshSessionId: 't3', agentId: 'buddy', title: 'Houdini FX', running: false, eventCursor: -1, archived: true, updatedAt: iso(8, 12), turns: [] },
  ];

  // Auto-selects exactly one active default inbox thread per agent
  const normalized = mod.ensureDefaultInboxInvariant(initial, 'buddy');
  assert.equal(normalized.filter((t) => t.isDefaultInbox).length, 1);
  assert.equal(mod.resolveDefaultInboxThread(normalized, 'buddy')?.id, 't1');

  // Reassigning default inbox clears previous default
  const promoted = mod.setAgentDefaultInboxThread(normalized, 't2');
  assert.equal(promoted.find((t) => t.id === 't1')?.isDefaultInbox, false);
  assert.equal(promoted.find((t) => t.id === 't2')?.isDefaultInbox, true);

  // Forking clones turns cleanly with parentThreadId & non-default flags
  const forked = mod.buildForkedThread(
    {
      ...promoted[1],
      turns: [{ id: 'turn_1', agentId: 'buddy', userText: 'Inspect joints', replyMarkdown: 'Done', streaming: true }],
    },
    't2_fork',
  );
  assert.equal(forked.id, 't2_fork');
  assert.equal(forked.parentThreadId, 't2');
  assert.equal(forked.isDefaultInbox, false);
  assert.equal(forked.turns[0].streaming, false);
  assert.match(forked.title, /Maya Rigging \(分支\)/);

  // Bucketing groups active threads equally (pinned/default + recency) and separates archived threads
  const { activeBuckets, archivedThreads } = mod.bucketUnifiedThreads([...promoted, forked], { now });
  assert.equal(archivedThreads.length, 1);
  assert.equal(archivedThreads[0].id, 't3');
  assert.equal(activeBuckets[0].key, 'pinned');
  assert.equal(activeBuckets[0].threads[0].id, 't2');
  assert.equal(
    activeBuckets.flatMap((b) => b.threads).length,
    3,
  );
});

test('BuddyIdentitySettingsCard renders global Profile, Appearance (Classic/Fold), and Memory Verification panel', async () => {
  const { BuddyIdentitySettingsCard } = await bundleTsModule(
    'src/windows/main/settings/BuddyIdentitySettingsCard.tsx',
    {
      'DccBrandLogo': 'export const DccBrandLogo = () => null; export const normalizeDccKey = (x) => x; export const DCC_ECOSYSTEM_CATALOG = []; export const DCC_OFFICIAL_LOGO_MAP = {}; export const resolveDccReferenceMeta = () => null;',
    },
  );
  const html = renderToStaticMarkup(React.createElement(BuddyIdentitySettingsCard));
  assert.match(html, /data-testid="buddy-identity-settings-card"/);
  assert.match(html, /DCC Buddy/);
  assert.match(html, /appearances\.classic/);
  assert.match(html, /appearances\.fold/);
  assert.match(html, /settings\.buddySaveCascadeBtn/);
  assert.match(html, /settings\.buddyVerifyBtn/);
});

test('PR C contains zero legacy Voxy / 光仔 / voxy-lead shims and uses standard universal Agent terminology', async () => {
  const filesToAudit = [
    'src-tauri/src/buddy_identity.rs',
    'src-tauri/src/cuemesh_host.rs',
    'src-tauri/src/tray.rs',
    'src/utils/buddyIdentity.ts',
    'src/utils/threadManager.ts',
    'src/components/BuddyMascot.tsx',
    'src/stores/useWorkbenchStore.ts',
    'src/windows/main/WorkspaceModeSidebar.tsx',
    'src/windows/main/CenterChatPane.tsx',
    'src/windows/main/PersonalAgentProfileModal.tsx',
    'src/windows/main/RailSecondaryViews.tsx',
    'src/windows/main/settings/BuddyIdentitySettingsCard.tsx',
    'src/locales/zh-CN.json',
    'src/locales/en-US.json',
    'src/locales/ja-JP.json',
  ];

  for (const rel of filesToAudit) {
    const content = await fs.readFile(path.join(repoRoot, rel), 'utf8');
    assert.doesNotMatch(content, /\bvoxy-lead\b/i, `${rel} must not contain voxy-lead`);
    assert.doesNotMatch(content, /\bpersonal_voxy-lead\b/i, `${rel} must not contain personal_voxy-lead`);
    assert.doesNotMatch(content, /\bVoxy\b/, `${rel} must not contain Voxy`);
    assert.doesNotMatch(content, /光仔/, `${rel} must not contain 光仔`);
    assert.doesNotMatch(content, /ACCESS WITH CARE/, `${rel} must not use obscure ACCESS WITH CARE jargon`);
    assert.doesNotMatch(content, /Official Companion Personas/, `${rel} must not use legacy Personas header`);
  }

  // Verify old VoxyMascot.tsx is cleanly removed
  await assert.rejects(() => fs.stat(path.join(repoRoot, 'src/components/VoxyMascot.tsx')));
});
