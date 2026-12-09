import assert from 'node:assert/strict';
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

async function bundleTsxModule(entryRel) {
  const result = await esbuild.build({
    entryPoints: [path.join(repoRoot, entryRel)],
    bundle: true,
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
            contents: 'export default { language: "zh-CN", t: (k) => k };',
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

test('ActivityTraceDisclosure stays collapsed by default in minimal mode even while streaming', async () => {
  const { ActivityTraceDisclosure } = await bundleTsxModule(
    'src/components/chat/ActivityTraceDisclosure.tsx',
  );
  const steps = [
    { id: 'st1', text: 'dcc-studio-bridge · inspect_live_scenes', status: 'done', durationMs: '120ms' },
    { id: 'st2', text: 'dcc-studio-bridge · blender_execute_python', status: 'running' },
  ];
  const internalThought = 'Internal secret chain-of-thought paragraph one.\n\nParagraph two.';

  // 1. Streaming in `minimal` mode -> single borderless line, internal thought NOT dumped
  const streamingHtml = renderToStaticMarkup(
    React.createElement(ActivityTraceDisclosure, {
      thoughtText: internalThought,
      thoughtDurationSec: '4.2',
      steps,
      streaming: true,
      hasReplyText: false,
      displayMode: 'minimal',
    }),
  );
  assert.match(streamingHtml, /正在运行 blender_execute_python/);
  assert.doesNotMatch(streamingHtml, /Internal secret chain-of-thought/);
  assert.doesNotMatch(streamingHtml, /#1/);

  // 2. Completed in `minimal` mode -> single collapsed summary line
  const doneHtml = renderToStaticMarkup(
    React.createElement(ActivityTraceDisclosure, {
      thoughtText: internalThought,
      thoughtDurationSec: '5.8',
      steps: steps.map((s) => ({ ...s, status: 'done' })),
      streaming: false,
      hasReplyText: true,
      displayMode: 'minimal',
    }),
  );
  assert.match(doneHtml, /已执行 2 项操作/);
  assert.doesNotMatch(doneHtml, /Internal secret chain-of-thought/);

  // 3. `expanded` debug mode -> auto-expands steps and reasoning without `#1` card clutter
  const expandedHtml = renderToStaticMarkup(
    React.createElement(ActivityTraceDisclosure, {
      thoughtText: internalThought,
      thoughtDurationSec: '5.8',
      steps: steps.map((s) => ({ ...s, status: 'done' })),
      streaming: false,
      hasReplyText: true,
      displayMode: 'expanded',
    }),
  );
  assert.match(expandedHtml, /inspect_live_scenes/);
  assert.match(expandedHtml, /Internal secret chain-of-thought/);
  assert.doesNotMatch(expandedHtml, /#1/);
});

test('SvgQrCode encodes Enterprise WeChat auth URL onto a crisp white quiet-zone SVG plate', async () => {
  const { SvgQrCode } = await bundleTsxModule('src/components/qr/SvgQrCode.tsx');
  const html = renderToStaticMarkup(
    React.createElement(SvgQrCode, {
      value: 'https://open.work.weixin.qq.com/wwopen/aibot/bind?agent=buddy&session=wcs_demo',
      size: 176,
    }),
  );
  assert.match(html, /wecom-qr-plate/);
  assert.match(html, /fill="#ffffff"/);
  assert.match(html, /<path d="M/);
});

test('BuddyMascot uses calm grounded SVG motion without paw-loop viewBox explosion and resolves Muse micro-status', async () => {
  const { BuddyAvatar, resolveMuseMicroStatus } = await bundleTsxModule(
    'src/components/BuddyMascot.tsx',
  );
  const activeHtml = renderToStaticMarkup(
    React.createElement(BuddyAvatar, { skin: 'classic', size: 34, animated: true, active: true }),
  );
  assert.doesNotMatch(activeHtml, /dcc-paw-loop/);

  assert.equal(resolveMuseMicroStatus({ running: false, oraPhase: 'idle' }), null);
  assert.deepEqual(resolveMuseMicroStatus({ running: true, oraPhase: 'reason' }), {
    label: '思考中…',
    tone: 'thinking',
  });
  assert.deepEqual(
    resolveMuseMicroStatus({
      running: true,
      latestTurn: {
        id: 't1',
        userText: 'check scene',
        thoughtText: '',
        replyMarkdown: '',
        streaming: true,
        steps: [{ id: 's1', text: 'blender_inspect_scene', status: 'running' }],
        imageRefs: [],
        dccRefs: [],
        fileRefs: [],
        skillChips: [],
      },
    }),
    { label: '巡检场景中…', tone: 'acting' },
  );
});

test('CustomTitlebar omits legacy Gateway mode switch and browser_webview uses async spawn_blocking child creation', async () => {
  const fs = await import('node:fs/promises');
  const titlebarSrc = await fs.readFile(
    path.join(repoRoot, 'src/windows/main/TitlebarAndRail.tsx'),
    'utf8',
  );
  assert.doesNotMatch(titlebarSrc, /switchWorkbenchMode/);
  assert.doesNotMatch(titlebarSrc, />网关中心</);

  const pluginsSrc = await fs.readFile(
    path.join(repoRoot, 'src/windows/main/PluginsMarketplaceView.tsx'),
    'utf8',
  );
  assert.match(pluginsSrc, /GatewayCenterPluginPanel/);
  assert.match(pluginsSrc, /网关中心 \(DCC-MCP\)/);

  const webviewRust = await fs.readFile(
    path.join(repoRoot, 'src-tauri/src/browser_webview.rs'),
    'utf8',
  );
  assert.match(webviewRust, /pub async fn sync_embedded_browser/);
  assert.match(webviewRust, /spawn_blocking/);
  assert.match(webviewRust, /sync_gate/);
  assert.match(webviewRust, /pub fn destroy_embedded_browser/);
});

test('AgUiWidgets and BuddyMascot reuse shared @auroraview/agent-ui 0.2.0 components', async () => {
  const { resolveMuseMicroStatus, resolveMusePresencePhase } = await bundleTsxModule(
    'src/components/BuddyMascot.tsx',
  );
  assert.equal(resolveMusePresencePhase(null), 'idle');
  assert.equal(
    resolveMusePresencePhase(resolveMuseMicroStatus({ running: true, oraPhase: 'reason' })),
    'thinking',
  );
  assert.equal(
    resolveMusePresencePhase({ label: '整理记忆中…', tone: 'acting' }),
    'memory',
  );

  const { AgUiInteractiveCard } = await bundleTsxModule('src/components/AgUiWidgets.tsx');
  const choiceHtml = renderToStaticMarkup(
    React.createElement(AgUiInteractiveCard, {
      spec: {
        type: 'choices',
        title: '选择导出格式',
        prompt: '请选择需要烘焙的目标格式：',
        options: [{ label: 'USDZ 资产包', value: 'usdz', description: '含 PBR 贴图' }],
      },
      onSelectChoice: () => {},
    }),
  );
  assert.match(choiceHtml, /av-agent-choice-card/);
  assert.match(choiceHtml, /USDZ 资产包/);

  const changedHtml = renderToStaticMarkup(
    React.createElement(AgUiInteractiveCard, {
      spec: {
        type: 'changed-files',
        title: '已修改 1 个文件',
        files: [{ path: 'src/scene_rig.py', added: 12, removed: 3 }],
      },
      onOpenFile: () => {},
    }),
  );
  assert.match(changedHtml, /av-agent-changed-card/);
  assert.match(changedHtml, /src\/scene_rig\.py/);
  assert.match(changedHtml, /\+12/);

  const linkHtml = renderToStaticMarkup(
    React.createElement(AgUiInteractiveCard, {
      spec: {
        type: 'link-card',
        title: 'sidecarkit PR #9',
        subtitle: 'ProcessTreeGuard & Wakeup IPC',
        url: 'https://github.com/loonghao/sidecarkit/pull/9',
      },
      onOpenWebLink: () => {},
    }),
  );
  assert.match(linkHtml, /av-agent-resource-card/);
  assert.match(linkHtml, /sidecarkit PR #9/);
});
