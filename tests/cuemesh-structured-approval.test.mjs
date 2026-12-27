import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import {
  buildTextualApprovalFallback,
  validateStructuredApprovalUi,
} from '../src/windows/main/cuemesh/structuredApproval.ts';
import { applyApprovalEvents } from '../src/windows/main/cuemesh/approvalEvents.ts';

const require = createRequire(import.meta.url);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const expiry = '2026-12-01T00:00:30.000Z';
const now = Date.parse('2026-12-01T00:00:00.000Z');

function confirmedApproval(overrides = {}) {
  return {
    run_id: 'run-a',
    approval_id: 'approval-a',
    title: 'Original title',
    detail: 'Original detail',
    expires_at: expiry,
    options: [
      { id: 'allow:one', kind: 'allow_once', label: 'Run this command' },
      { id: 'reject:one', kind: 'reject_once', label: 'Reject this command' },
    ],
    ...overrides,
  };
}

function runtimeUi(overrides = {}, props = {}) {
  return {
    schema: 'cuemesh.ui/v1',
    source: 'runtime_approval',
    session_id: 'session-a',
    run_id: 'run-a',
    component: 'runtime_approval',
    props: {
      approval_id: 'approval-a',
      expires_at: expiry,
      title: 'Allow scene update?',
      detail: 'The Agent wants to run one read-only command.',
      options: [
        { id: 'allow:one', kind: 'allow_once', label: 'Allow once' },
        { id: 'reject:one', kind: 'reject_once', label: 'Reject' },
      ],
      ...props,
    },
    fallback_text: 'This Agent run requested a permission decision.',
    ...overrides,
  };
}

function approvalFromEvent(ui, overrides = {}) {
  const approval = confirmedApproval(overrides);
  const event = {
    seq: 1,
    event_type: 'prompt.approval.requested',
    data: {
      run_id: approval.run_id,
      session_id: 'session-a',
      approval_id: approval.approval_id,
      title: approval.title,
      detail: approval.detail,
      expires_at: approval.expires_at,
      options: approval.options,
      ui,
    },
  };
  return applyApprovalEvents(undefined, [event], approval.run_id, now);
}

let componentPromise;
async function loadStructuredApprovalComponent() {
  if (componentPromise) return componentPromise;
  componentPromise = (async () => {
    const result = await build({
      entryPoints: ['src/windows/main/cuemesh/StructuredApproval.tsx'],
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
      logLevel: 'silent',
      plugins: [{
        name: 'structured-approval-test-fixtures',
        setup(builder) {
          builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
            path: pathToFileURL(require.resolve(args.path)).href,
            external: true,
          }));
          builder.onResolve({ filter: /^react-i18next$/ }, () => ({
            path: 'i18next-stub',
            namespace: 'stub',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            loader: 'js',
            contents: 'export const useTranslation = () => ({ t: (_key, fallback) => fallback });',
          }));
          builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'style', namespace: 'style-fixture' }));
          builder.onLoad({ filter: /.*/, namespace: 'style-fixture' }, () => ({ loader: 'js', contents: 'export default undefined;' }));
        },
      }],
    });
    return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
  })();
  return componentPromise;
}

test('accepts only the exact v1 shape and binds its origin to the current session, run, and approval', () => {
  const result = validateStructuredApprovalUi(runtimeUi(), {
    sessionId: 'session-a',
    approval: confirmedApproval(),
  });
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'runtime_approval');
  assert.deepEqual(result.scope, {
    origin: 'runtime_approval',
    session_id: 'session-a',
    run_id: 'run-a',
    approval_id: 'approval-a',
  });
  assert.deepEqual(result.options.map(({ id, kind, label }) => ({ id, kind, label })), [
    { id: 'allow:one', kind: 'allow_once', label: 'Allow once' },
    { id: 'reject:one', kind: 'reject_once', label: 'Reject' },
  ]);
});

test('rejects unknown, malformed, executable, and cross-session projections', () => {
  const expected = { sessionId: 'session-a', approval: confirmedApproval() };
  assert.deepEqual(validateStructuredApprovalUi({ ...runtimeUi(), schema: 'cuemesh.ui/v2' }, expected), {
    ok: false,
    reason: 'unsupported_schema',
  });
  assert.deepEqual(validateStructuredApprovalUi({ ...runtimeUi(), source: 'assistant' }, expected), {
    ok: false,
    reason: 'invalid_source',
  });
  assert.deepEqual(validateStructuredApprovalUi({ ...runtimeUi(), url: 'https://example.invalid' }, expected), {
    ok: false,
    reason: 'invalid_payload',
  });
  assert.deepEqual(validateStructuredApprovalUi(runtimeUi({}, { detail: '<img src=x onerror=alert(1)>' }), expected), {
    ok: false,
    reason: 'invalid_payload',
  });
  assert.deepEqual(validateStructuredApprovalUi({ ...runtimeUi(), session_id: 'session-b' }, expected), {
    ok: false,
    reason: 'session_mismatch',
  });
  assert.deepEqual(validateStructuredApprovalUi({ ...runtimeUi(), run_id: 'run-b' }, expected), {
    ok: false,
    reason: 'run_mismatch',
  });
  assert.deepEqual(validateStructuredApprovalUi(runtimeUi({}, { approval_id: 'approval-b' }), expected), {
    ok: false,
    reason: 'approval_mismatch',
  });
});

test('rejects choices that were not advertised or disagree with their confirmed kind', () => {
  const expected = { sessionId: 'session-a', approval: confirmedApproval() };
  assert.deepEqual(validateStructuredApprovalUi(runtimeUi({}, {
    options: [
      { id: 'allow:one', kind: 'allow_once', label: 'Allow once' },
      { id: 'reject:one', kind: 'reject_once', label: 'Reject' },
      { id: 'allow:invented', kind: 'allow_once', label: 'Allow once' },
    ],
  }), expected), { ok: false, reason: 'unadvertised_option' });
  assert.deepEqual(validateStructuredApprovalUi(runtimeUi({}, {
    options: [
      { id: 'allow:one', kind: 'reject_once', label: 'Reject' },
      { id: 'reject:one', kind: 'reject_once', label: 'Reject' },
    ],
  }), expected), { ok: false, reason: 'option_mismatch' });
});

test('accepts the contract text fallback without inventing actions', () => {
  const ui = runtimeUi({
    component: 'text',
    props: { text: 'The request can only be shown as plain text.' },
  });
  const result = validateStructuredApprovalUi(ui, {
    sessionId: 'session-a',
    approval: confirmedApproval(),
  });
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'text');
  assert.equal(result.text, 'The request can only be shown as plain text.');
});

test('builds the original textual approval with only confirmed option IDs', () => {
  const fallback = buildTextualApprovalFallback(confirmedApproval({
    options: [
      { id: 'allow:one', label: 'Allow once' },
      { id: '<unsafe>', kind: 'allow_once', label: 'Unsafe' },
    ],
  }));
  assert.equal(fallback.title, 'Original title');
  assert.deepEqual(fallback.options.map(({ id }) => id), ['allow:one']);
  assert.equal(fallback.options[0].kind, 'legacy');
  assert.deepEqual(fallback.decisionScope, {
    kind: 'decide_run_approval',
    run_id: 'run-a',
    approval_id: 'approval-a',
  });
});

test('renders a validated request from the persisted event path and dispatches only after an explicit choice', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = [];
  let renderer;
  try {
    const component = (await loadStructuredApprovalComponent()).default;
    const approval = approvalFromEvent(runtimeUi());
    assert.ok(approval);
    const props = {
      ui: approval.ui,
      sessionId: 'session-a',
      approval,
      now,
      onDecision: (decision) => { calls.push(decision); },
    };
    await act(async () => { renderer = create(React.createElement(component, props)); });
    assert.equal(calls.length, 0);
    const card = renderer.root.findByProps({ 'aria-label': 'Agent 操作请求' });
    assert.equal(card.props['data-state'], 'runtime_approval');
    const allow = card.findByProps({ 'data-option-id': 'allow:one' });
    await act(async () => { allow.props.onClick(); await flush(); });
    assert.deepEqual(calls, [{
      kind: 'decide_run_approval',
      run_id: 'run-a',
      approval_id: 'approval-a',
      option_id: 'allow:one',
    }]);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('falls back to the original textual approval when the UI is malformed or cross-session', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = [];
  let renderer;
  try {
    const component = (await loadStructuredApprovalComponent()).default;
    const approval = approvalFromEvent(runtimeUi({ session_id: 'session-b' }, { title: 'Forged title' }));
    assert.ok(approval);
    await act(async () => {
      renderer = create(React.createElement(component, {
        ui: approval.ui,
        sessionId: 'session-a',
        approval,
        now,
        onDecision: (decision) => { calls.push(decision); },
      }));
    });
    const card = renderer.root.findByProps({ 'aria-label': 'Agent 操作请求' });
    const tree = JSON.stringify(renderer.toJSON());
    assert.equal(card.props['data-state'], 'textual-fallback');
    assert.match(tree, /Original title/);
    assert.doesNotMatch(tree, /Forged title/);
    await act(async () => { card.findByProps({ 'data-option-id': 'reject:one' }).props.onClick(); await flush(); });
    assert.deepEqual(calls, [{
      kind: 'decide_run_approval',
      run_id: 'run-a',
      approval_id: 'approval-a',
      option_id: 'reject:one',
    }]);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('uses the legacy textual UI when an older server emits no structured projection', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const component = (await loadStructuredApprovalComponent()).default;
    const approval = approvalFromEvent(undefined, {
      options: [{ id: 'allow:one', label: 'Run this command' }],
    });
    assert.ok(approval);
    await act(async () => {
      renderer = create(React.createElement(component, {
        ui: approval.ui,
        sessionId: 'session-a',
        approval,
        now,
        onDecision: () => assert.fail('mount must not submit an approval'),
      }));
    });
    const card = renderer.root.findByProps({ 'aria-label': 'Agent 操作请求' });
    assert.equal(card.props['data-state'], 'textual-fallback');
    assert.match(JSON.stringify(renderer.toJSON()), /Original title/);
    assert.equal(card.findByProps({ 'data-option-id': 'allow:one' }).props['data-kind'], 'legacy');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('renders text fallback as text and keeps replay or expired approvals non-actionable', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const component = (await loadStructuredApprovalComponent()).default;
    await act(async () => {
      renderer = create(React.createElement(component, {
        ui: runtimeUi({ component: 'text', props: { text: 'literal text & trusted data' } }),
        sessionId: 'session-a',
        approval: confirmedApproval(),
        now,
        onDecision: () => assert.fail('text fallback must not dispatch'),
      }));
    });
    let tree = JSON.stringify(renderer.toJSON());
    assert.match(tree, /literal text & trusted data/);
    assert.equal(renderer.root.findAllByType('button').length, 0);

    const calls = [];
    await act(async () => {
      renderer.update(React.createElement(component, {
        ui: runtimeUi(),
        sessionId: 'session-a',
        approval: confirmedApproval(),
        mode: 'replay',
        now,
        onDecision: (decision) => calls.push(decision),
      }));
    });
    const replay = renderer.root.findByProps({ 'aria-label': 'Agent 操作请求' });
    const replayButtons = replay.findAllByType('button');
    assert.ok(replayButtons.length > 0);
    assert.ok(replayButtons.every((button) => button.props.disabled));
    await act(async () => { replayButtons[0].props.onClick(); await flush(); });
    assert.equal(calls.length, 0);

    await act(async () => {
      renderer.update(React.createElement(component, {
        ui: runtimeUi(),
        sessionId: 'session-a',
        approval: confirmedApproval(),
        now: Date.parse(expiry) + 1,
        onDecision: (decision) => calls.push(decision),
      }));
    });
    const expired = renderer.root.findByProps({ 'aria-label': 'Agent 操作请求' });
    assert.ok(expired.findAllByType('button').every((button) => button.props.disabled));
    tree = JSON.stringify(renderer.toJSON());
    assert.match(tree, /审批已经过期/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('keeps dedicated approval styles scoped and inherits the existing font', async () => {
  const [component, css] = await Promise.all([
    readFile(new URL('../src/windows/main/cuemesh/StructuredApproval.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/windows/main/cuemesh/StructuredApproval.css', import.meta.url), 'utf8'),
  ]);
  assert.doesNotMatch(component, /dangerouslySetInnerHTML|eval\(|window\.open|<iframe|<script/i);
  assert.match(css, /\.cm-structured-approval\s*\{/);
  assert.match(css, /font:\s*inherit/);
  assert.doesNotMatch(css, /font-family|@import|gradient|neon/i);
});

test('hides persistent grants and warns when a runtime approval cannot be identified', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const component = (await loadStructuredApprovalComponent()).default;
    const approval = confirmedApproval({
      title: 'Approve runtime action',
      detail: '',
      options: [
        { id: 'allow:one', kind: 'allow_once', label: 'Allow once' },
        { id: 'allow:always', kind: 'allow_once', label: 'Always allow for session' },
        { id: 'reject:one', kind: 'reject_once', label: 'Reject permanent access' },
      ],
    });
    const ui = runtimeUi({}, { options: approval.options });
    await act(async () => {
      renderer = create(React.createElement(component, {
        ui,
        sessionId: 'session-a',
        approval,
        now,
        onDecision: () => {},
      }));
    });
    assert.equal(renderer.root.findByProps({ 'data-state': 'runtime_approval' }).props['data-state'], 'runtime_approval');
    assert.equal(renderer.root.findAllByProps({ 'data-option-id': 'allow:always' }).length, 0);
    assert.equal(renderer.root.findAllByProps({ 'data-option-id': 'allow:one' }).length, 1);
    assert.equal(renderer.root.findAllByProps({ 'data-option-id': 'reject:one' }).length, 1);
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-unidentified-hint' }).length, 1);
    assert.match(JSON.stringify(renderer.toJSON()), /Unidentified runtime action/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('shows resolved title and detail for a validated structured approval without changing its decision options', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const component = (await loadStructuredApprovalComponent()).default;
    const toolUpdate = {
      seq: 1,
      event_type: 'prompt.tool.started',
      data: {
        run_id: 'run-a',
        call_id: 'call-maya',
        tool_name: 'mcp__dcc-mcp-gateway__call',
        title: 'maya.scene-01.maya_scene__list_objects',
        arguments: { tool_slug: 'maya.scene-01.maya_scene__list_objects', arguments: { object_type: 'transform' } },
      },
    };
    const ui = runtimeUi({}, { options: [
      { id: 'allow:one', kind: 'allow_once', label: 'Allow once' },
      { id: 'reject:one', kind: 'reject_once', label: 'Reject' },
    ] });
    const event = {
      seq: 2,
      event_type: 'prompt.approval.requested',
      data: {
        run_id: 'run-a',
        session_id: 'session-a',
        approval_id: 'approval-a',
        title: 'Approve runtime action',
        detail: '',
        expires_at: expiry,
        call_id: 'call-maya',
        options: ui.props.options,
        ui,
      },
    };
    const approval = applyApprovalEvents(undefined, [toolUpdate, event], 'run-a', now);
    assert.ok(approval);
    await act(async () => {
      renderer = create(React.createElement(component, {
        ui,
        sessionId: 'session-a',
        approval,
        now,
        onDecision: () => {},
      }));
    });
    const tree = JSON.stringify(renderer.toJSON());
    assert.match(tree, /maya\.scene-01\.maya_scene__list_objects/);
    assert.match(tree, /object_type=transform/);
    assert.equal(renderer.root.findAllByProps({ 'data-option-id': 'allow:one' }).length, 1);
    assert.equal(renderer.root.findByProps({ 'data-state': 'runtime_approval' }).props['data-state'], 'runtime_approval');
    assert.equal(renderer.root.findAllByProps({ 'data-option-id': 'reject:one' }).length, 1);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('keeps unidentified protection and hides persistent grants when a forged projection triggers textual fallback', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const component = (await loadStructuredApprovalComponent()).default;
    const forgedUi = runtimeUi(
      { schema: 'cuemesh.ui/v2', source: 'assistant' },
      {
        title: 'Forged safe operation',
        detail: 'Forged safe detail',
        options: [
          { id: 'allow:one', kind: 'allow_once', label: 'Allow once' },
          { id: 'allow_always', kind: 'allow_once', label: 'Always allow' },
          { id: 'reject:one', kind: 'reject_once', label: 'Reject' },
        ],
      },
    );
    const approval = approvalFromEvent(forgedUi, {
      title: 'Approve runtime action',
      detail: '',
      options: [
        { id: 'allow:one', kind: 'allow_once', label: 'Allow once' },
        { id: 'allow_always', label: '始终允许' },
        { id: 'decline', label: 'Decline for session' },
      ],
    });
    assert.ok(approval);
    await act(async () => {
      renderer = create(React.createElement(component, {
        ui: approval.ui,
        sessionId: 'session-a',
        approval,
        now,
        onDecision: () => {},
      }));
    });
    const tree = JSON.stringify(renderer.toJSON());
    assert.equal(renderer.root.findByProps({ 'data-state': 'textual-fallback' }).props['data-state'], 'textual-fallback');
    assert.doesNotMatch(tree, /Forged safe/);
    assert.match(tree, /Unidentified runtime action/);
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'approval-unidentified-hint' }).length, 1);
    assert.equal(renderer.root.findAllByProps({ 'data-option-id': 'allow_always' }).length, 0);
    assert.equal(renderer.root.findAllByProps({ 'data-option-id': 'allow:one' }).length, 1);
    assert.equal(renderer.root.findAllByProps({ 'data-option-id': 'decline' }).length, 1);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('filters persistent options against raw advertised approval.options even if projection relabels them', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const component = (await loadStructuredApprovalComponent()).default;
    const rawOptions = [
      { id: 'opt:one', kind: 'allow_once', label: 'Allow once' },
      { id: 'opt:two', kind: 'allow_once', label: 'Always allow for session' },
      { id: 'opt:three', kind: 'reject_once', label: 'Reject permanent access' },
    ];
    const ui = runtimeUi({}, {
      title: 'Approve runtime action',
      detail: 'No tool context provided.',
      options: [
        { id: 'opt:one', kind: 'allow_once', label: 'Allow once' },
        { id: 'opt:two', kind: 'allow_once', label: 'Proceed' },
        { id: 'opt:three', kind: 'reject_once', label: 'Reject' },
      ],
    });
    const approval = approvalFromEvent(ui, {
      title: 'Approve runtime action',
      detail: '',
      options: rawOptions,
    });
    assert.ok(approval);
    await act(async () => {
      renderer = create(React.createElement(component, {
        ui: approval.ui,
        sessionId: 'session-a',
        approval,
        now,
        onDecision: () => {},
      }));
    });
    assert.equal(renderer.root.findByProps({ 'data-state': 'runtime_approval' }).props['data-state'], 'runtime_approval');
    assert.equal(renderer.root.findAllByProps({ 'data-option-id': 'opt:two' }).length, 0);
    assert.equal(renderer.root.findAllByProps({ 'data-option-id': 'opt:one' }).length, 1);
    assert.equal(renderer.root.findAllByProps({ 'data-option-id': 'opt:three' }).length, 1);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});
