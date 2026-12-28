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
  assert.match(streamingHtml, /blender_execute_python/);
  assert.match(streamingHtml, /av-agent-streaming-card/);
  assert.match(streamingHtml, /aria-expanded="false"/);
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
  assert.match(doneHtml, /data-status="done"/);
  assert.match(doneHtml, /aria-expanded="false"/);
  assert.doesNotMatch(doneHtml, /av-agent-dots/);
  assert.doesNotMatch(doneHtml, /Internal secret chain-of-thought/);

  // Expanded mode exposes public steps only.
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
  assert.match(expandedHtml, /av-agent-activity-card/);
  assert.doesNotMatch(expandedHtml, /Internal secret chain-of-thought/);
  assert.doesNotMatch(expandedHtml, /#1/);
});

test('SvgQrCode encodes Enterprise WeChat auth URL onto a crisp white quiet-zone SVG plate', async () => {
  const { SvgQrCode } = await bundleTsxModule('src/components/qr/SvgQrCode.tsx');
  const html = renderToStaticMarkup(
    React.createElement(SvgQrCode, {
      value: 'https://open.work.weixin.qq.com/wwopen/aibot/bind?agent=voxy-lead&session=wcs_demo',
      size: 176,
    }),
  );
  assert.match(html, /wecom-qr-plate/);
  assert.match(html, /fill="#ffffff"/);
  assert.match(html, /<path d="M/);
});

test('assistant portraits stay visible while thinking, with exact phase labels for each activity', async () => {
  const { VoxyAvatar, resolveMuseMicroStatus } = await bundleTsxModule('src/components/VoxyMascot.tsx');
  const expected = {
    idle: null, thinking: 'thinking', searching: 'executing', executing: 'executing',
    waiting: 'attention', failed: 'error', success: 'done', speaking: 'streaming',
    mcp: 'executing', cua: 'executing',
  };
  for (const [state, phase] of Object.entries(expected)) {
    const html = renderToStaticMarkup(React.createElement(VoxyAvatar, { skin: 'classic', size: 34, state }));
    assert.doesNotMatch(html, /dcc-paw-loop/);
    assert.ok(html.includes(`data-state="${state}"`));
    assert.equal(html.includes('/branding/voxy/classic/work.svg'), state === 'mcp' || state === 'cua');
    if (state === 'thinking') assert.match(html, /\/branding\/voxy\/classic\/look\.svg/);
    assert.deepEqual(resolveMuseMicroStatus(state), phase ? { label: 'personaStatus.' + state, phase } : null);
  }
  assert.deepEqual(resolveMuseMicroStatus('idle', 2), { label: 'personaStatus.background', phase: 'thinking' });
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

test('AgUiWidgets and VoxyMascot reuse shared @auroraview/agent-ui 0.2.0 components', async () => {
  const { resolveMuseMicroStatus } = await bundleTsxModule('src/components/VoxyMascot.tsx');
  assert.equal(resolveMuseMicroStatus('idle'), null);
  assert.equal(resolveMuseMicroStatus('thinking').phase, 'thinking');
  assert.equal(resolveMuseMicroStatus('waiting').phase, 'attention');
  assert.equal(resolveMuseMicroStatus('failed').phase, 'error');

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
