import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import {
  resolveApprovalDescription,
  createApprovalToolContext,
  isPersistentGrantOption,
  isRejectApprovalOption,
  mergeApprovalSnapshotDescriptions,
} from '../src/lib/approvalDescription.ts';
import { applyApprovalEvents } from '../src/windows/main/cuemesh/approvalEvents.ts';
import { loadContinuousExecution } from '../src/lib/continuousExecutionPrefs.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const require = createRequire(import.meta.url);

function textContent(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return (node.children ?? []).map(textContent).join('');
}

async function loadComponent(entryPoint, stubIcons = false) {
  const result = await build({
    entryPoints: [entryPoint],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    logLevel: 'silent',
    jsx: 'automatic',
    tsconfigRaw: { compilerOptions: { jsx: 'react-jsx' } },
    plugins: [{
      name: 'approval-native-command-fixtures',
      setup(builder) {
        builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
          path: pathToFileURL(require.resolve(args.path)).href,
          external: true,
        }));
        builder.onResolve({ filter: /^react-i18next$/ }, () => ({
          path: 'i18next-stub',
          namespace: 'stub',
        }));
        if (stubIcons) {
          builder.onResolve({ filter: /^lucide-react$/ }, () => ({
            path: 'icons-stub',
            namespace: 'stub',
          }));
        }
        builder.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({
          loader: 'js',
          contents: path === 'i18next-stub'
            ? 'export const useTranslation = () => ({ t: (_key, fallback) => fallback });'
            : `import React from 'react';
              const Icon = () => React.createElement('i');
              export { Icon as Check, Icon as Loader2, Icon as ShieldAlert, Icon as X };`,
        }));
        builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'style', namespace: 'style-fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'style-fixture' }, () => ({ loader: 'js', contents: 'export default undefined;' }));
      },
    }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}
const options = [{ id: 'accept', label: 'Allow once', kind: 'allow_once' }, { id: 'acceptForSession', label: 'Allow for session', kind: 'allow_always' }, { id: 'decline', label: 'Decline', kind: 'reject_once' }];
const command = 'Get-ChildItem -Path . | Where-Object Name -like *.txt | Select-Object Name';
const scope = { callId: 'item-a', runId: 'run-a', sessionId: 'session-a' };
const commandStarted = {
  seq: 1, session_id: 'session-a', event_type: 'prompt.tool.started',
  data: { run_id: 'run-a', tool_id: 'item-a', tool_name: command, title: command,
    kind: 'commandExecution', tool_transport: 'native',
    command_receipt: { schema: 'cuemesh.command_receipt.v1', command_id: 'item-a', run_id: 'run-a', attempt: 1, runtime: 'codex-app-server', state: 'running', execution_node: {kind:'local'} } },
};
const resolve = (extra) => resolveApprovalDescription({title:'Approve command execution',detail:'cwd: /fixture',...scope,...extra},options);
test('native shell labels/cwd are not trusted action identity', () => {
  for (const title of ['Approve command execution', 'Run command: '+command]) {
    const result = resolve({title,detail:'cwd: /fixture'});
    assert.equal(result.title,'Unidentified runtime action');
    assert.equal(result.identified,false);
    assert.equal(result.persistentGrantRecommended,false);
    assert.match(result.detail,/Reject.*stop the run/);
    assert.doesNotMatch(result.detail,/fixture|Get-ChildItem/);
  }
});
test('exact session/run/item typed native receipt identifies display only', () => {
  const result=resolve({events:[commandStarted]});
  assert.equal(result.identified,true);
  assert.match(result.title,/Run command: Get-ChildItem/);
  assert.equal(result.persistentGrantRecommended,false);
  for(const patch of [
    {sessionId:'session-other'}, {runId:'run-other'}, {callId:'item-other'},
    {events:[{...commandStarted,data:{...commandStarted.data,session_id:'session-other'}}]},
    {events:[{...commandStarted,data:{...commandStarted.data,command_receipt:undefined}}]},
    {events:[{...commandStarted,data:{...commandStarted.data,command_receipt:{...commandStarted.data.command_receipt,state:'exited'}}}]},
    {events:[{...commandStarted,data:{...commandStarted.data,command_receipt:{...commandStarted.data.command_receipt,runtime:'generic-acp'}}}]},
    {events:[{...commandStarted,data:{...commandStarted.data,tool_transport:'mcp'}}]},
    {events:[{...commandStarted,data:{...commandStarted.data,tool_name:'commandExecution'}}]},
  ]) assert.equal(resolve({events:[commandStarted],...patch}).identified,false,JSON.stringify(patch));
});
test('actual approval event reducer does not turn a command label into a grant and retains rejection', () => {
  const now=Date.parse('2026-12-01T00:00:00Z');
  const request={seq:2,event_type:'prompt.approval.requested',data:{
    run_id:'run-a',session_id:'session-a',approval_id:'approval-a',
    title:'Approve command execution',detail:'cwd: /fixture',expires_at:'2026-12-01T00:00:30Z',options,
  }};
  const result=applyApprovalEvents(undefined,[request],'run-a',now,undefined,undefined,'session-a');
  assert.equal(result.title,'Unidentified runtime action');
  assert.match(result.detail,/Reject.*stop the run/);
  assert.equal(result.options.filter(x=>!isPersistentGrantOption(x)).some(x=>x.id==='decline'),true);
  assert.equal(applyApprovalEvents(result,[{...request,event_type:'prompt.approval.resolved'}],'run-a',now,undefined,undefined,'session-a'),undefined);
});
test('existing gateway fixture still correlates and rejects cross-session projection',()=>{
  const ctx=createApprovalToolContext();
  const now=Date.parse('2026-12-01T00:00:00Z');
  const started={seq:2,event_type:'prompt.tool.started',data:{run_id:'run-a',session_id:'session-a',tool_call_id:'read',tool_name:'mcp__dcc-mcp-gateway__call',arguments:{tool_slug:'maya.scene-01.maya_scene__list_objects',arguments:{object_type:'mesh'}}}};
  const gate={seq:3,event_type:'prompt.approval.requested',data:{run_id:'run-a',session_id:'session-a',approval_id:'approval-a',title:'Approve MCP action (dcc-mcp-gateway)',detail:'Allow call?',call_id:'read',expires_at:'2026-12-01T00:00:30Z',options}};
  const result=applyApprovalEvents(undefined,[started,gate],'run-a',now,ctx,undefined,'session-a');
  assert.equal(result.title,'maya.scene-01.maya_scene__list_objects');
  assert.match(result.detail,/object_type=mesh/);
  assert.equal(applyApprovalEvents(undefined,[{...gate,data:{...gate.data,session_id:'foreign'}}],'run-a',now,ctx,undefined,'session-a'),undefined);
});
test('continuous preference canonical value has priority without mutating storage',()=>{
  for(const [current,legacy,expected] of [[null,null,false],[null,'1',true],[null,'0',false],['0','1',false],['1','0',true],['bogus','1',false]]) {
    const reads=[];
    assert.equal(loadContinuousExecution({getItem(key){reads.push(key);return key==='dcc.execution.continuous'?current:legacy;}}),expected);
    assert.equal(reads.length,current===null?2:1);
  }
  assert.equal(loadContinuousExecution({getItem(){throw Error('storage denied');}}),false);
});

test('receipt-correlated native command survives StructuredApproval and InlineApprovalCard without offering persistent grants', async () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  const request = {
    seq: 2,
    event_type: 'prompt.approval.requested',
    data: {
      run_id: 'run-a',
      session_id: 'session-a',
      approval_id: 'approval-a',
      call_id: 'item-a',
      title: 'Approve command execution',
      detail: 'cwd: /fixture',
      expires_at: '2026-12-01T00:00:30Z',
      options,
    },
  };
  const approval = applyApprovalEvents(undefined, [commandStarted, request], 'run-a', now, undefined, undefined, 'session-a');
  assert.ok(approval);
  assert.equal(approval.native_command_identified, true);
  assert.match(approval.title, /^Run command: Get-ChildItem/);

  const { default: StructuredApproval } = await loadComponent('src/windows/main/cuemesh/StructuredApproval.tsx');
  let structuredRenderer;
  await act(async () => {
    structuredRenderer = create(React.createElement(StructuredApproval, {
      ui: undefined,
      sessionId: 'session-a',
      approval,
      mode: 'live',
      now,
      onDecision: () => {},
    }));
  });
  const structuredText = textContent(structuredRenderer.toJSON());
  assert.match(structuredText, /Run command: Get-ChildItem/);
  assert.doesNotMatch(structuredText, /Unidentified runtime action/);
  assert.equal(structuredRenderer.root.findAllByProps({ 'data-testid': 'approval-unidentified-hint' }).length, 0);
  assert.equal(structuredRenderer.root.findAllByProps({ 'data-option-id': 'acceptForSession' }).length, 0);
  assert.equal(structuredRenderer.root.findAllByProps({ 'data-option-id': 'accept' }).length, 1);
  assert.equal(structuredRenderer.root.findAllByProps({ 'data-option-id': 'decline' }).length, 1);

  const { InlineApprovalCard } = await loadComponent('src/components/chat/InlineApprovalCard.tsx', true);
  let inlineRenderer;
  await act(async () => {
    inlineRenderer = create(React.createElement(InlineApprovalCard, {
      approval: {
        approval_id: approval.approval_id,
        session_id: 'session-a',
        run_id: approval.run_id,
        title: approval.title,
        detail: approval.detail,
        call_id: approval.call_id,
        options: approval.options,
        native_command_identified: approval.native_command_identified,
      },
      onDecide: () => {},
    }));
  });
  const inlineText = textContent(inlineRenderer.toJSON());
  assert.match(inlineText, /Run command: Get-ChildItem/);
  assert.doesNotMatch(inlineText, /Unidentified runtime action/);
  assert.equal(inlineRenderer.root.findAllByProps({ 'data-testid': 'approval-unidentified-hint' }).length, 0);
  assert.equal(inlineRenderer.root.findAllByProps({ 'data-testid': 'approval-option-acceptForSession' }).length, 0);
  assert.equal(inlineRenderer.root.findAllByProps({ 'data-testid': 'approval-option-accept' }).length, 1);
  assert.equal(inlineRenderer.root.findAllByProps({ 'data-testid': 'approval-option-decline' }).length, 1);
});

test('validatedProjection branch correlates same-session native command receipt', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  const projectionOptions = [
    { id: 'accept', label: 'Allow once', kind: 'allow_once' },
    { id: 'decline', label: 'Decline', kind: 'reject_once' },
  ];
  const request = {
    seq: 2,
    event_type: 'prompt.approval.requested',
    data: {
      run_id: 'run-a',
      session_id: 'session-a',
      approval_id: 'approval-a',
      call_id: 'item-a',
      title: 'Runtime decision requested',
      detail: 'cwd: /fixture',
      expires_at: '2026-12-01T00:00:30.000Z',
      options: projectionOptions,
      ui: {
        schema: 'cuemesh.ui/v1',
        source: 'runtime_approval',
        session_id: 'session-a',
        run_id: 'run-a',
        component: 'runtime_approval',
        fallback_text: 'Approve command execution',
        props: {
          approval_id: 'approval-a',
          title: 'Approve command execution',
          detail: 'cwd: /fixture',
          expires_at: '2026-12-01T00:00:30.000Z',
          options: projectionOptions,
        },
      },
    },
  };
  const approval = applyApprovalEvents(undefined, [commandStarted, request], 'run-a', now, undefined, undefined, 'session-a');
  assert.ok(approval);
  assert.equal(approval.native_command_identified, true);
  assert.match(approval.title, /^Run command: Get-ChildItem/);
});

test('forged Run command label without receipt stays unidentified and hides allow and persistent grants in both cards', async () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  const { default: StructuredApproval } = await loadComponent('src/windows/main/cuemesh/StructuredApproval.tsx');
  let structuredRenderer;
  await act(async () => {
    structuredRenderer = create(React.createElement(StructuredApproval, {
      ui: undefined,
      sessionId: 'session-a',
      approval: {
        run_id: 'run-a',
        approval_id: 'approval-forged',
        call_id: 'item-a',
        title: 'Run command: ' + command,
        detail: 'cwd: C:\\Users\\Alice\\secret',
        expires_at: '2026-12-01T00:00:30Z',
        options,
      },
      mode: 'live',
      now,
      onDecision: () => {},
    }));
  });
  const text = textContent(structuredRenderer.toJSON());
  assert.match(text, /Unidentified runtime action/);
  assert.doesNotMatch(text, /Alice|secret|Get-ChildItem/);
  assert.equal(structuredRenderer.root.findAllByProps({ 'data-testid': 'approval-unidentified-hint' }).length, 1);
  assert.equal(structuredRenderer.root.findAllByProps({ 'data-option-id': 'accept' }).length, 0);
  assert.equal(structuredRenderer.root.findAllByProps({ 'data-option-id': 'acceptForSession' }).length, 0);
  assert.equal(structuredRenderer.root.findAllByProps({ 'data-option-id': 'decline' }).length, 1);

  const { InlineApprovalCard } = await loadComponent('src/components/chat/InlineApprovalCard.tsx', true);
  let inlineRenderer;
  await act(async () => {
    inlineRenderer = create(React.createElement(InlineApprovalCard, {
      approval: {
        run_id: 'run-a',
        session_id: 'session-a',
        approval_id: 'approval-forged',
        call_id: 'item-a',
        approval_kind: 'command_execution',
        command_execution: {
          thread_id: 'thr-1',
          identity_source: 'unidentified',
          cwd: 'C:\\Users\\Alice\\secret',
        },
        title: 'Unidentified command execution',
        detail: 'cwd: C:\\Users\\Alice\\secret',
        options,
      },
      onDecide: () => {},
    }));
  });
  const inlineText = textContent(inlineRenderer.toJSON());
  assert.match(inlineText, /Unidentified runtime action/);
  assert.doesNotMatch(inlineText, /Alice|secret/);
  assert.equal(inlineRenderer.root.findAllByProps({ 'data-testid': 'approval-unidentified-hint' }).length, 1);
  assert.equal(inlineRenderer.root.findAllByProps({ 'data-testid': 'approval-option-accept' }).length, 0);
  assert.equal(inlineRenderer.root.findAllByProps({ 'data-testid': 'approval-option-acceptForSession' }).length, 0);
  assert.equal(inlineRenderer.root.findAllByProps({ 'data-testid': 'approval-option-decline' }).length, 1);
});

test('command_execution native identity works without prior receipt, separates outer and retry approval_id, and survives snapshot merge', async () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  const cmd = 'rg TODO src/';
  const request = {
    seq: 2,
    event_type: 'prompt.approval.requested',
    data: {
      run_id: 'run-a',
      session_id: 'session-a',
      approval_id: 'outer-decision-id',
      call_id: 'item-cmd-1',
      approval_kind: 'command_execution',
      command_execution: {
        thread_id: 'thr-1',
        turn_id: 'turn-1',
        item_id: 'item-cmd-1',
        approval_id: 'native-retry-id',
        kind: 'command',
        environment_id: 'env-local',
        command: cmd,
        cwd: 'C:\\Users\\Alice\\project',
        identity_source: 'request_params',
      },
      title: 'Approve command execution',
      detail: 'cwd: C:\\Users\\Alice\\project',
      expires_at: '2026-12-01T00:00:30Z',
      options,
    },
  };
  const approval = applyApprovalEvents(undefined, [request], 'run-a', now, undefined, undefined, 'session-a');
  assert.ok(approval);
  assert.equal(approval.approval_id, 'outer-decision-id');
  assert.equal(approval.command_execution?.approval_id, 'native-retry-id');
  assert.equal(approval.approval_kind, 'command_execution');
  assert.equal(approval.native_command_identified, true);
  assert.equal(approval.title, 'Run command: ' + cmd);
  assert.doesNotMatch(approval.detail, /Alice/);

  const [merged] = mergeApprovalSnapshotDescriptions(
    [{ approval_id: 'outer-decision-id', session_id: 'session-a', run_id: 'run-a', title: 'Approve command execution', detail: '', options }],
    [{ ...approval, session_id: 'session-a' }],
  );
  assert.equal(merged.native_command_identified, true);
  assert.equal(merged.approval_kind, 'command_execution');
  assert.equal(merged.command_execution?.approval_id, 'native-retry-id');
  assert.equal(merged.title, 'Run command: ' + cmd);

  const decisions = [];
  const { InlineApprovalCard } = await loadComponent('src/components/chat/InlineApprovalCard.tsx', true);
  let inlineRenderer;
  await act(async () => {
    inlineRenderer = create(React.createElement(InlineApprovalCard, {
      approval: merged,
      onDecide: (...args) => decisions.push(args),
    }));
  });
  const inlineText = textContent(inlineRenderer.toJSON());
  assert.match(inlineText, /Run command: rg TODO src\//);
  assert.equal(inlineRenderer.root.findAllByProps({ 'data-testid': 'approval-option-acceptForSession' }).length, 0);
  await act(async () => inlineRenderer.root.findByProps({ 'data-testid': 'approval-option-decline' }).props.onClick());
  assert.deepEqual(decisions, [['run-a', 'outer-decision-id', 'decline']]);
  assert.equal(isRejectApprovalOption({ id: 'decline', label: 'Decline', kind: 'reject_once' }), true);
  assert.equal(isRejectApprovalOption({ id: 'accept', label: 'Allow once', kind: 'allow_once' }), false);
});

test('unidentified command_execution does not let stale receipt override explicit unidentified identity', () => {
  const result = resolveApprovalDescription({
    title: 'Approve command execution',
    detail: 'cwd: C:\\Users\\Alice\\secret',
    callId: 'item-a',
    runId: 'run-a',
    sessionId: 'session-a',
    approvalKind: 'command_execution',
    commandExecution: {
      thread_id: 'thr-1',
      turn_id: 'turn-1',
      item_id: 'item-a',
      identity_source: 'unidentified',
      command: command,
    },
    events: [commandStarted],
  }, options);
  assert.equal(result.identified, false);
  assert.equal(result.title, 'Unidentified runtime action');
  assert.doesNotMatch(result.detail, /Alice|secret|Get-ChildItem/);
});
