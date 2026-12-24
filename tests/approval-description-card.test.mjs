import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import React, { act } from 'react';
import { create } from 'react-test-renderer';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const require = createRequire(import.meta.url);

function textContent(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return (node.children ?? []).map(textContent).join('');
}

let componentPromise;
async function loadInlineApprovalCard() {
  componentPromise ??= (async () => {
    const result = await build({
      entryPoints: ['src/components/chat/InlineApprovalCard.tsx'],
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
      logLevel: 'silent',
      jsx: 'automatic',
      tsconfigRaw: { compilerOptions: { jsx: 'react-jsx' } },
      plugins: [{
        name: 'inline-approval-card-test-fixtures',
        setup(builder) {
          builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
            path: pathToFileURL(require.resolve(args.path)).href,
            external: true,
          }));
          builder.onResolve({ filter: /^react-i18next$/ }, () => ({
            path: 'i18next-stub',
            namespace: 'stub',
          }));
          builder.onResolve({ filter: /^lucide-react$/ }, () => ({
            path: 'icons',
            namespace: 'stub',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({
            loader: 'js',
            contents: path === 'i18next-stub'
              ? 'export const useTranslation = () => ({ t: (_key, fallback) => fallback });'
              : `import React from 'react';
                const Icon = () => React.createElement('i');
                export { Icon as Check, Icon as Loader2, Icon as ShieldAlert, Icon as X };`,
          }));
        },
      }],
    });
    return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
  })();
  return componentPromise;
}

const options = [
  { id: 'allow', label: 'Allow once', kind: 'allow_once' },
  { id: 'allow_always', label: 'Always Allow', kind: 'allow_always' },
  { id: 'reject', label: 'Reject', kind: 'reject_once' },
];

test('shows the correlated tool, target, and redacted arguments while hiding persistent grants', async () => {
  const { InlineApprovalCard } = await loadInlineApprovalCard();
  let renderer;
  await act(async () => {
    renderer = create(React.createElement(InlineApprovalCard, {
      approval: {
        approval_id: 'appr-1',
        session_id: 'ses-1',
        run_id: 'run-1',
        title: 'mcp__dcc-mcp-gateway__call',
        detail: 'mcp__dcc-mcp-gateway__call · maya.scene-01.maya_scene__list_objects · args: object_type=transform, dag=true',
        options,
      },
      onDecide: () => {},
    }));
  });
  const text = textContent(renderer.toJSON());
  assert.match(text, /mcp__dcc-mcp-gateway__call/);
  assert.match(text, /maya\.scene-01\.maya_scene__list_objects/);
  assert.match(text, /object_type=transform/);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-unidentified-hint' }).length, 0);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-option-allow_always' }).length, 1);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-option-allow' }).length, 1);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-option-reject' }).length, 1);
});

test('explains unidentified operations explicitly and preserves one-time approval, rejection, and cancellation', async () => {
  const { InlineApprovalCard } = await loadInlineApprovalCard();
  const decisions = [];
  let renderer;
  await act(async () => {
    renderer = create(React.createElement(InlineApprovalCard, {
      approval: {
        approval_id: 'appr-2',
        session_id: 'ses-1',
        run_id: 'run-1',
        title: 'Approve runtime action',
        detail: '',
        options,
      },
      onDecide: (...args) => decisions.push(args),
    }));
  });
  const text = textContent(renderer.toJSON());
  assert.match(text, /Unidentified runtime action/);
  assert.match(text, /did not identify the requested operation, target, or arguments/);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-option-allow_always' }).length, 0);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-unidentified-hint' }).length, 1);
  const allow = renderer.root.findByProps({ 'data-testid': 'approval-option-allow' });
  const reject = renderer.root.findByProps({ 'data-testid': 'approval-option-reject' });
  await act(async () => {
    allow.props.onClick();
    reject.props.onClick();
  });
  assert.deepEqual(decisions, [
    ['run-1', 'appr-2', 'allow'],
    ['run-1', 'appr-2', 'reject'],
  ]);
});
