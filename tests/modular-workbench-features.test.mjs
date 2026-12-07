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
    format: 'esm',
    platform: 'node',
    write: false,
    plugins: [
      {
        name: 'resolve-bare-node-modules',
        setup(build) {
          build.onResolve({ filter: /^[^./]/ }, (args) => {
            if (args.kind === 'entry-point' || path.isAbsolute(args.path)) {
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
      value: 'https://open.work.weixin.qq.com/wwopen/aibot/bind?agent=voxy-lead&session=wcs_demo',
      size: 176,
    }),
  );
  assert.match(html, /wecom-qr-plate/);
  assert.match(html, /fill="#ffffff"/);
  assert.match(html, /<path d="M/);
});
