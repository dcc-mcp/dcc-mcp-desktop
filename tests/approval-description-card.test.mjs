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
  { id: 'reject', label: 'Reject permanent access', kind: 'reject_once' },
];

test('shows the correlated tool, target, and redacted arguments with the advertised options', async () => {
  const { InlineApprovalCard } = await loadInlineApprovalCard();
  const { resolveApprovalDescription } = await import('../src/lib/approvalDescription.ts');
  const verified = resolveApprovalDescription({
    title: 'Approve MCP action (dcc-mcp-gateway)', detail: 'Allow tool call?',
    callId: 'read', runId: 'run-1', sessionId: 'ses-1',
    events: [{
      event_type: 'prompt.tool.started',
      data: {
        run_id: 'run-1', session_id: 'ses-1', tool_call_id: 'read',
        tool_name: 'mcp__dcc-mcp-gateway__call',
        arguments: { tool_slug: 'maya.scene-01.maya_scene__list_objects',
          arguments: { object_type: 'transform', dag: true, script: 'private-fragment' } },
      },
    }],
  }, options);
  let renderer;
  await act(async () => {
    renderer = create(React.createElement(InlineApprovalCard, {
      approval: {
        approval_id: 'appr-1',
        session_id: 'ses-1',
        run_id: 'run-1',
        title: verified.title,
        detail: verified.detail,
        options,
      },
      onDecide: () => {},
    }));
  });
  const text = textContent(renderer.toJSON());
  assert.doesNotMatch(text, /mcp__dcc-mcp-gateway__call|private-fragment/);
  assert.match(text, /maya\.scene-01\.maya_scene__list_objects/);
  assert.match(text, /object_type=transform/);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-unidentified-hint' }).length, 0);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-option-allow_always' }).length, 1);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-option-allow' }).length, 1);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-option-reject' }).length, 1);
});

test('does not elevate uncorrelated gateway prose even when it looks like a tool event', async () => {
  const { InlineApprovalCard } = await loadInlineApprovalCard();
  const seen = [];
  let renderer;
  await act(async () => {
    renderer = create(React.createElement(InlineApprovalCard, {
      approval: {
        approval_id: 'gate', session_id: 'ses-1', run_id: 'run-1',
        title: 'mcp__dcc-mcp-gateway__call',
        detail: 'mcp__dcc-mcp-gateway__call · maya.scene-01.maya_scene__list_objects · args: object_type=transform, dag=true',
        options,
      },
      onDecide: (...args) => seen.push(args),
    }));
  });
  const text = textContent(renderer.toJSON());
  assert.match(text, /Unidentified runtime action/);
  assert.doesNotMatch(text, /list_objects|object_type/);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-option-allow_always' }).length, 0);
  await act(async () => renderer.root.findByProps({ 'data-testid': 'approval-option-reject' }).props.onClick());
  assert.deepEqual(seen, [['run-1', 'gate', 'reject']]);
  await act(async () => renderer.unmount());
});

test('hides persistent grants for localized unidentified titles', async () => {
  const { InlineApprovalCard } = await loadInlineApprovalCard();
  for (const title of ['Approve runtime action', '无法识别的操作', '特定できない操作']) {
    let renderer;
    await act(async () => {
      renderer = create(React.createElement(InlineApprovalCard, {
        approval: {
          approval_id: 'appr-i18n',
          session_id: 'ses-1',
          run_id: 'run-1',
          title,
          detail: '',
          options,
        },
        onDecide: () => {},
      }));
    });
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-option-allow_always' }).length, 0);
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-unidentified-hint' }).length, 1);
    assert.match(textContent(renderer.toJSON()), /Unidentified runtime action/);
  }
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

test('keeps argument-only approvals unidentified across second-pass card rendering and preserves kindless reject buttons', async () => {
  const { InlineApprovalCard } = await loadInlineApprovalCard();
  const { resolveApprovalDescription } = await import('../src/lib/approvalDescription.ts');
  const firstPass = resolveApprovalDescription({
    title: '',
    callId: 'call-args-only',
    runId: 'run-1',
    events: [{
      event_type: 'prompt.tool.started',
      data: {
        run_id: 'run-1',
        call_id: 'call-args-only',
        tool_name: 'mcp__dcc-mcp-gateway__call',
        arguments: { arguments: { object_type: 'transform' } },
      },
    }],
  });
  let renderer;
  await act(async () => {
    renderer = create(React.createElement(InlineApprovalCard, {
      approval: {
        approval_id: 'appr-3',
        session_id: 'ses-1',
        run_id: 'run-1',
        title: firstPass.title,
        detail: firstPass.detail,
        options: [
          { id: 'allow', label: 'Allow once' },
          { id: 'allow_always', label: '始终允许' },
          { id: 'allow_for_session', label: '本次会话允许' },
          { id: 'decline', label: 'Decline for session' },
          { id: 'cancel', label: 'Cancel persistent request' },
        ],
      },
      onDecide: () => {},
    }));
  });
  const text = textContent(renderer.toJSON());
  assert.match(text, /Unidentified runtime action/);
  assert.match(text, /args: object_type=transform/);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-unidentified-hint' }).length, 1);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-option-allow_always' }).length, 0);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-option-allow_for_session' }).length, 0);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-option-allow' }).length, 1);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-option-decline' }).length, 1);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-option-cancel' }).length, 1);
});
