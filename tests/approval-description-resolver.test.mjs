import assert from 'node:assert/strict';
import test from 'node:test';
import { createApprovalToolContext, isPersistentGrantOption, mergeApprovalSnapshotDescriptions, resolveApprovalDescription } from '../src/lib/approvalDescription.ts';

const callId = 'call-maya-list-objects';
const fakeLocalPath = `${String.fromCharCode(67)}:/fake-user/scene.ma`;
const runId = 'run-1';
const options = [
  { id: 'allow', label: 'Allow once', kind: 'allow_once' },
  { id: 'allow_always', label: 'Always Allow', kind: 'allow_always' },
  { id: 'reject', label: 'Reject', kind: 'reject_once' },
];

const toolCallUpdate = {
  event_type: 'prompt.tool.started',
  data: {
    run_id: runId,
    call_id: callId,
    tool_name: 'mcp__dcc-mcp-gateway__call',
    title: 'maya.scene-01.maya_scene__list_objects',
    arguments: {
      tool_slug: 'maya.scene-01.maya_scene__list_objects',
      arguments: {
        object_type: 'transform',
        dag: true,
        api_key: 'sk-secret-token',
        script: fakeLocalPath,
      },
    },
  },
};

test('correlates a generic CodeBuddy permission request with its tool-call update', () => {
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    detail: '',
    callId,
    runId,
    events: [toolCallUpdate],
  }, options);

  assert.equal(result.identified, true);
  assert.equal(result.persistentGrantRecommended, true);
  assert.equal(result.title, 'maya.scene-01.maya_scene__list_objects');
  assert.match(result.detail, /maya\.scene-01\.maya_scene__list_objects/);
  assert.match(result.detail, /object_type=transform/);
  assert.match(result.detail, /dag=true/);
  assert.doesNotMatch(result.detail, /sk-secret-token|fake-user|mcp__dcc-mcp-gateway__call/);
});

test('summarizes scoped arguments from a matching call ID and never exposes credentials or local paths', () => {
  const update = {
    ...toolCallUpdate,
    data: {
      ...toolCallUpdate.data,
      tool_call_id: callId,
      arguments: {
        tool_slug: 'maya.scene-01.maya_scene__list_objects',
        arguments: { object_type: 'transform', dag: true },
        token: 'private-token-value',
      },
    },
  };
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId,
    runId,
    events: [update],
  }, options);
  assert.equal(result.identified, true);
  assert.match(result.detail, /object_type=transform/);
  assert.match(result.detail, /dag=true/);
  assert.doesNotMatch(result.detail, /private-token-value/);
});

test('does not infer an operation from prompt text or unrelated tool input', () => {
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    detail: 'Please allow the Maya tool call to inspect transforms',
    callId,
    runId,
    events: [{ ...toolCallUpdate, data: { ...toolCallUpdate.data, call_id: 'other-call' } }],
  }, options);
  assert.equal(result.identified, false);
  assert.equal(result.persistentGrantRecommended, false);
  assert.equal(result.title, 'Unidentified runtime action');
  assert.match(result.detail, /Please allow/);
  assert.doesNotMatch(result.detail, /maya_scene__list_objects|object_type/);
});

test('keeps identified operations concise and preserves one-time options', () => {
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId,
    runId,
    events: [toolCallUpdate],
  }, [
    { id: 'allow', label: 'Allow once', kind: 'allow_once' },
    { id: 'reject', label: 'Reject', kind: 'reject_once' },
  ]);
  assert.equal(result.identified, true);
  assert.equal(result.persistentGrantRecommended, false);
});

test('preserves explicit runtime titles and details without correlation', () => {
  const result = resolveApprovalDescription({
    title: 'Run read-only scene inspection',
    detail: 'maya.scene-01.maya_scene__list_objects with object_type=transform',
  });
  assert.equal(result.identified, true);
  assert.equal(result.persistentGrantRecommended, false);
  assert.equal(result.title, 'Run read-only scene inspection');
  assert.equal(result.detail, 'maya.scene-01.maya_scene__list_objects with object_type=transform');
});

test('rejects tool updates without a matching call ID or run ID', () => {
  const generic = {
    title: 'Approve runtime action',
    detail: '',
    callId,
    runId,
  };
  const noCallId = { ...toolCallUpdate, data: { ...toolCallUpdate.data, call_id: undefined, tool_call_id: undefined } };
  const otherRun = { ...toolCallUpdate, data: { ...toolCallUpdate.data, run_id: 'run-other' } };
  const noRunId = { ...toolCallUpdate, data: { ...toolCallUpdate.data, run_id: undefined } };
  for (const events of [[noCallId], [otherRun], [noRunId]]) {
    const result = resolveApprovalDescription({ ...generic, events }, options);
    assert.equal(result.identified, false);
    assert.equal(result.persistentGrantRecommended, false);
    assert.equal(result.title, 'Unidentified runtime action');
  }
});

test('extracts the scoped target slug from arguments when the title is generic', () => {
  const genericCall = {
    ...toolCallUpdate,
    data: {
      ...toolCallUpdate.data,
      tool_name: 'dcc-mcp-gateway.call',
      title: 'Call MCP tool',
      arguments: {
        tool_slug: 'maya.scene-01.maya_scene__list_objects',
        arguments: { object_type: 'transform' },
      },
    },
  };
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId,
    runId,
    events: [genericCall],
  }, options);
  assert.equal(result.identified, true);
  assert.match(result.detail, /maya\.scene-01\.maya_scene__list_objects/);
  assert.match(result.detail, /object_type=transform/);
});

test('redacts bearer tokens, JSON credentials, key-value secrets, and Unix paths', () => {
  const leakyCall = {
    ...toolCallUpdate,
    data: {
      ...toolCallUpdate.data,
      arguments: {
        tool_slug: 'maya.scene-01.maya_scene__list_objects',
        arguments: {
          header: 'Authorization: Bearer sk-abcdef123456',
          payload: '{"access_token":"secret-value","name":"safe-scene"}',
          [`${'client'}_secret`]: 'private-client-secret',
          script: '/tmp/scene.ma',
          notes: `see /${'ho' + 'me'}/user/secret.txt and ~/private`,
        },
      },
    },
  };
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId,
    runId,
    events: [leakyCall],
  }, options);
  assert.equal(result.identified, true);
  assert.match(result.detail, /Authorization=\[REDACTED\]/);
  assert.match(result.detail, /"access_token":"\[REDACTED\]"/);
  assert.doesNotMatch(result.detail, /sk-abcdef123456|secret-value|private-client-secret/);
  assert.doesNotMatch(result.detail, /\/tmp\/|\/home\/|~\//);
});

test('localizes the unidentified fallback title and detail', () => {
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    detail: '',
    callId,
    runId,
    events: [],
    t: (key, fallback) => key === 'approval.unidentifiedTitle' ? '无法识别的操作与参数' : fallback,
  });
  assert.equal(result.identified, false);
  assert.equal(result.persistentGrantRecommended, false);
  assert.equal(result.title, '无法识别的操作与参数');
});

test('matches call IDs case-sensitively', () => {
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId: 'call-A',
    runId,
    events: [{ ...toolCallUpdate, data: { ...toolCallUpdate.data, call_id: 'call-a', tool_call_id: undefined } }],
  }, options);
  assert.equal(result.identified, false);
  assert.equal(result.title, 'Unidentified runtime action');
});

test('merges later updates for the same call ID including arguments and slug', () => {
  const started = {
    ...toolCallUpdate,
    seq: 1,
    data: {
      run_id: runId,
      call_id: callId,
      tool_name: 'mcp__dcc-mcp-gateway__call',
      title: 'Call MCP tool',
      arguments: { tool_slug: 'maya.scene-01.maya_scene__list_objects' },
    },
  };
  const updated = {
    ...started,
    seq: 2,
    event_type: 'prompt.tool.updated',
    data: {
      ...started.data,
      title: 'maya.scene-01.maya_scene__list_objects',
      arguments: {
        tool_slug: 'maya.scene-01.maya_scene__list_objects',
        arguments: { object_type: 'transform', dag: true },
      },
    },
  };
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId,
    runId,
    events: [started, updated],
  }, options);
  assert.equal(result.identified, true);
  assert.match(result.detail, /object_type=transform/);
  assert.match(result.detail, /dag=true/);
});

test('never exposes raw unredacted detail when tool context is present', () => {
  const leakyCall = {
    ...toolCallUpdate,
    data: {
      ...toolCallUpdate.data,
      arguments: {
        tool_slug: 'maya.scene-01.maya_scene__list_objects',
        arguments: { script: `${String.fromCharCode(67)}:\\Users\\Jane Doe\\scene.ma` },
      },
    },
  };
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    detail: `Authorization: Bearer sk-abcdef123456 and ${String.fromCharCode(67)}:\\Users\\Jane Doe\\scene.ma`,
    callId,
    runId,
    events: [leakyCall],
  }, options);
  assert.equal(result.identified, true);
  assert.doesNotMatch(result.detail, /Jane Doe|sk-abcdef123456|scene\.ma/);
});

test('redacts Windows paths with spaces and multi-word bearer secrets', () => {
  const fakePath = `${String.fromCharCode(67)}:/Users/Jane Doe/scene.ma`;
  const result = resolveApprovalDescription({
    title: 'Run inspection',
    detail: `script=${fakePath} Authorization=Bearer abc123 def456`,
  });
  assert.equal(result.identified, true);
  assert.doesNotMatch(result.detail, /Jane Doe|abc123|def456|scene\.ma/);
  assert.match(result.detail, /\[REDACTED\]/);
});

test('identifies persistent grants by session kinds but never flags explicit single-use options', () => {
  const cases = [
    [{ id: 'acceptForSession', label: 'Allow for session', kind: '' }, true],
    [{ id: 'session', label: 'Session', kind: '' }, true],
    [{ id: 'allow_always', label: 'Always', kind: 'allow_always' }, true],
    [{ id: 'allow-once', label: 'Allow operation once', kind: 'allow_once' }, false],
    [{ id: 'reject-once', label: 'Decline', kind: 'reject_once' }, false],
  ];
  for (const [option, expected] of cases) {
    assert.equal(isPersistentGrantOption(option), expected);
  }
});

test('re-parsing localized unidentified titles never enables persistent grants', () => {
  const localized = [
    { title: 'Approve runtime action', fallback: 'Unidentified runtime action' },
    { title: '无法识别的操作', fallback: '无法识别的操作' },
    { title: '特定できない操作', fallback: '特定できない操作' },
  ];
  for (const { title, fallback } of localized) {
    const result = resolveApprovalDescription({
      title,
      detail: '',
      identified: false,
      t: (key, defaultText) => key === 'approval.unidentifiedTitle' ? fallback : defaultText,
    }, options);
    assert.equal(result.identified, false);
    assert.equal(result.persistentGrantRecommended, false);
    assert.equal(result.title, fallback);
  }
});

test('merges a lower-score later tool update into the earlier started event', () => {
  const started = {
    seq: 1,
    event_type: 'prompt.tool.started',
    data: {
      run_id: runId,
      call_id: callId,
      tool_name: 'mcp__dcc-mcp-gateway__call',
      title: 'maya.scene-01.maya_scene__list_objects',
    },
  };
  const updated = {
    seq: 2,
    event_type: 'prompt.tool.updated',
    data: {
      run_id: runId,
      call_id: callId,
      arguments: {
        tool_slug: 'maya.scene-01.maya_scene__list_objects',
        arguments: { object_type: 'transform', dag: true },
      },
    },
  };
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId,
    runId,
    events: [started, updated],
  }, options);
  assert.equal(result.identified, true);
  assert.equal(result.title, 'maya.scene-01.maya_scene__list_objects');
  assert.match(result.detail, /maya\.scene-01\.maya_scene__list_objects/);
  assert.match(result.detail, /object_type=transform/);
  assert.match(result.detail, /dag=true/);
});

test('does not duplicate resolved detail in the output', () => {
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId,
    runId,
    events: [toolCallUpdate],
  }, options);
  const count = result.detail.split('object_type=transform').length - 1;
  assert.equal(count, 1);
  assert.equal(result.detail, 'maya.scene-01.maya_scene__list_objects · args: object_type=transform, dag=true, script=[REDACTED]');
});

test('keeps safe arguments after redacting a Windows path with spaces', () => {
  const fakePath = `${String.fromCharCode(67)}:/Users/Jane Doe/scene.ma`;
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    detail: `script=${fakePath} object_type=transform dag=true`,
    identified: false,
  }, options);
  assert.equal(result.identified, false);
  assert.equal(result.persistentGrantRecommended, false);
  assert.match(result.detail, /script=\[REDACTED\]/);
  assert.match(result.detail, /object_type=transform/);
  assert.match(result.detail, /dag=true/);
  assert.doesNotMatch(result.detail, /Jane Doe|scene\.ma/);
});

test('snapshot merge keeps locally correlated details over generic fallback text', () => {
  const local = [{
    approval_id: 'appr-1',
    title: 'mcp__dcc-mcp-gateway__call',
    detail: 'mcp__dcc-mcp-gateway__call · maya.scene-01.maya_scene__list_objects · args: object_type=transform',
    call_id: callId,
    run_id: runId,
  }];
  const snapshot = [{
    approval_id: 'appr-1',
    title: 'Unidentified runtime action',
    detail: 'The runtime did not identify the requested operation, target, or arguments.',
    run_id: runId,
  }];
  const [merged] = mergeApprovalSnapshotDescriptions(snapshot, local);
  assert.equal(merged.title, local[0].title);
  assert.equal(merged.detail, local[0].detail);
  assert.equal(merged.call_id, callId);
});

test('snapshot merge accepts a fresh resolved description from the runtime', () => {
  const local = [{
    approval_id: 'appr-1',
    title: 'Unidentified runtime action',
    detail: 'The runtime did not identify the requested operation, target, or arguments.',
    run_id: runId,
  }];
  const snapshot = [{
    approval_id: 'appr-1',
    title: 'Run scene inspection',
    detail: 'maya.scene-01.maya_scene__list_objects with object_type=transform',
    run_id: runId,
  }];
  const [merged] = mergeApprovalSnapshotDescriptions(snapshot, local);
  assert.equal(merged.title, 'Run scene inspection');
  assert.equal(merged.detail, 'maya.scene-01.maya_scene__list_objects with object_type=transform');
});

test('redacts escaped JSON credentials including quoted sensitive values', () => {
  const result = resolveApprovalDescription({
    title: 'Run inspection',
    detail: 'payload={"access_token":"abc\\"secret123","api_key":"sk-abcdef123456","name":"safe-scene"}',
  });
  assert.equal(result.identified, true);
  assert.doesNotMatch(result.detail, /secret123|sk-abcdef123456/);
  assert.match(result.detail, /"access_token":"\[REDACTED\]"/);
  assert.match(result.detail, /"api_key":"\[REDACTED\]"/);
  assert.match(result.detail, /safe-scene/);
});

test('redacts Windows paths with spaces in file names and ordinary prose text', () => {
  const fakePath = `${String.fromCharCode(67)}:/Users/Jane Doe/My Scene.ma`;
  const result = resolveApprovalDescription({
    title: 'Run inspection',
    detail: `path=${fakePath} note=open ${fakePath} for maya`,
  });
  assert.equal(result.identified, true);
  assert.doesNotMatch(result.detail, /Jane Doe|My Scene|scene\.ma/);
  assert.match(result.detail, /path=\[REDACTED\]/);
  assert.match(result.detail, /for maya/);
});

test('snapshot merge keeps locally correlated details even when a snapshot has a non-generic title but empty detail', () => {
  const local = [{
    approval_id: 'appr-1',
    title: 'mcp__dcc-mcp-gateway__call',
    detail: 'mcp__dcc-mcp-gateway__call · maya.scene-01.maya_scene__list_objects · args: object_type=transform',
    run_id: runId,
  }];
  const snapshot = [{ approval_id: 'appr-1', title: 'Run scene inspection', detail: '', run_id: runId }];
  const [merged] = mergeApprovalSnapshotDescriptions(snapshot, local);
  assert.equal(merged.title, local[0].title);
  assert.equal(merged.detail, local[0].detail);
});

test('bounds tool context per run and clears context when a run finishes', () => {
  const context = createApprovalToolContext();
  for (let i = 0; i < 160; i += 1) {
    context.remember({ ...toolCallUpdate, seq: i, data: { ...toolCallUpdate.data, call_id: `call-${i}` } });
  }
  assert.ok(context.snapshot().length <= 128, 'tool context must stay bounded');
  const firstRunEvents = context.snapshot().filter((entry) => entry.data?.run_id === runId);
  assert.ok(firstRunEvents.length > 0);
  context.forgetRun(runId);
  assert.equal(context.snapshot().filter((entry) => entry.data?.run_id === runId).length, 0);
});

test('redacts Windows paths with spaces while preserving arguments, JSON, quoted paths, and prose', () => {
  const fakePath = `${String.fromCharCode(67)}:/Users/Jane Doe/My Scene.ma`;
  const cases = [
    [`{"url":"${fakePath}","object_type":"transform"}`, /"object_type":"transform"/],
    [`arg=${fakePath},other=1`, /other=1/],
    [`path=${fakePath}; object_type=transform`, /object_type=transform/],
    [`path="${fakePath}" object_type=transform`, /object_type=transform/],
    [`script=${fakePath} object_type=transform dag=true`, /object_type=transform/],
    [`path=${fakePath} note=open ${String.fromCharCode(67)}:/Users/Jane Doe/scene.ma for maya`, /for maya/],
  ];
  for (const [text, preserved] of cases) {
    const result = resolveApprovalDescription({ title: 'Run inspection', detail: text });
    assert.doesNotMatch(result.detail, /Jane Doe|My Scene|scene\.ma/, `unredacted path in: ${text}`);
    assert.match(result.detail, preserved, `lost safe content in: ${text}`);
  }
});

test('redacts nested escaped JSON credentials and numeric sensitive values', () => {
  const result = resolveApprovalDescription({
    title: 'Run inspection',
    detail: `{"payload":"{\\"access_token\\":\\"inner-secret-999\\"}"} {"token":12345678}`,
  });
  assert.equal(result.identified, true);
  assert.doesNotMatch(result.detail, /inner-secret-999|12345678/);
  assert.match(result.detail, /\[REDACTED\]/);
});

test('snapshot merge keeps local fallback only when the runtime provides no usable detail', () => {
  const fallback = 'The runtime did not identify the requested operation, target, or arguments.';
  const local = [{ approval_id: 'appr-1', title: 'Unidentified runtime action', detail: fallback, run_id: runId }];
  const [merged] = mergeApprovalSnapshotDescriptions(
    [{ approval_id: 'appr-1', title: 'Run scene inspection', detail: '', run_id: runId }],
    local,
  );
  assert.equal(merged.title, 'Run scene inspection');
  assert.equal(merged.detail, '');
});

test('snapshot merge accepts localized fallback text', () => {
  const fallback = '运行时未提供本次请求的操作、目标或参数。';
  const local = [{ approval_id: 'appr-1', title: '无法识别的操作', detail: fallback, run_id: runId }];
  const [merged] = mergeApprovalSnapshotDescriptions(
    [{ approval_id: 'appr-1', title: 'Run scene inspection', detail: '', run_id: runId }],
    local,
    (key, defaultText) => key === 'approval.unidentifiedDetail' ? fallback : defaultText,
  );
  assert.equal(merged.title, 'Run scene inspection');
  assert.equal(merged.detail, '');
});

test('preserves safe fields adjacent to Windows paths with spaces', () => {
  const fakePath = `${String.fromCharCode(67)}:/Users/Jane Doe/My Scene.ma`;
  const cases = [
    [`path=${fakePath} note=open ${String.fromCharCode(67)}:/Users/Jane Doe/scene.ma for maya`, [/note=open/, /for maya/]],
    [`path=${String.fromCharCode(67)}:/Users/Jane Doe/My Scene note=v1.2 dag=true`, [/note=v1\.2/, /dag=true/]],
    [`dir=${String.fromCharCode(67)}:/Users/Jane Doe/Secret Project object_type=transform`, [/object_type=transform/]],
    [`a=${String.fromCharCode(67)}:/Users/Jane Doe/My Folder b=${String.fromCharCode(67)}:/Users/Bob/scene.ma ok=1`, [/b=\[REDACTED\]/, /ok=1/]],
    [`{"url":"${fakePath}","object_type":"transform"}`, [/"object_type":"transform"/]],
    [`arg=${fakePath},other=1`, [/other=1/]],
    [`path=${fakePath}; object_type=transform`, [/object_type=transform/]],
    [`path="${fakePath}" object_type=transform`, [/object_type=transform/]],
    [`path=${String.fromCharCode(67)}:/Users/Jane Doe/my file with spaces.ma\\nobject_type=transform`, [/object_type=transform/]],
  ];
  for (const [text, preserved] of cases) {
    const result = resolveApprovalDescription({ title: 'Run inspection', detail: text });
    assert.doesNotMatch(result.detail, /Jane Doe|My Scene|Secret Project|My Folder|Bob|scene\.ma/, `unredacted path in: ${text}`);
    for (const pattern of preserved) assert.match(result.detail, pattern, `lost safe content in: ${text}`);
  }
});

test('redacts deeply escaped JSON credentials without truncating the envelope', () => {
  const detail = JSON.stringify({ outer: JSON.stringify({ payload: JSON.stringify({ access_token: 'deep-secret-777' }) }) });
  const result = resolveApprovalDescription({ title: 'Run inspection', detail });
  assert.equal(result.detail, '{"outer":"{\\"payload\\":\\"{\\\\\\"access_token\\\\\\":\\\\\\"[REDACTED]\\\\\\"}\\"}"}');
  assert.doesNotMatch(result.detail, /deep-secret-777/);
  assert.match(result.detail, /"outer"/);
  assert.match(result.detail, /payload/);
  assert.match(result.detail, /access_token/);
  assert.doesNotMatch(result.detail, /\[REDACTED\]\\\\":\\\\"/);
});

test('redacts backslash Windows directories beginning with escape letters', () => {
  const bs = String.fromCharCode(92);
  const cases = [
    `path=C:${bs}Users${bs}newfolder${bs}test.ma object_type=transform`,
    `path=C:${bs}temp${bs}new${bs}scene.ma object_type=transform`,
    `path=C:${bs}Users${bs}tom${bs}maya${bs}scene.ma object_type=transform`,
  ];
  for (const detail of cases) {
    const result = resolveApprovalDescription({ title: 'Run inspection', detail });
    assert.equal(result.detail, 'path=[REDACTED] object_type=transform');
  }
  const summarized = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId,
    runId,
    events: [{
      ...toolCallUpdate,
      data: {
        ...toolCallUpdate.data,
        arguments: {
          tool_slug: 'maya.scene-01.maya_scene__list_objects',
          arguments: { path: `C:${bs}Users${bs}newfolder${bs}test.ma` },
        },
      },
    }],
  }, options);
  assert.match(summarized.detail, /path=\[REDACTED\]/);
  assert.doesNotMatch(summarized.detail, /newfolder|test\.ma/);
});

test('redacts doubled-backslash Windows paths in JSON and quoted text', () => {
  const bs = String.fromCharCode(92);
  const path = `C:${bs}${bs}Users${bs}${bs}Jane Doe${bs}${bs}My Scene.ma`;
  const json = JSON.stringify({ path, object_type: 'transform' });
  const quoted = `path="${path}" object_type=transform`;
  assert.equal(resolveApprovalDescription({ title: 'Run inspection', detail: json }).detail,
    '{"path":"[REDACTED]","object_type":"transform"}');
  assert.equal(resolveApprovalDescription({ title: 'Run inspection', detail: quoted }).detail,
    'path="[REDACTED]" object_type=transform');
});

test('redacts ordinary prose paths while keeping subsequent paths and filenames with spaces', () => {
  const multi = resolveApprovalDescription({
    title: 'Run inspection',
    detail: 'copy C:/Users/Alice/a.ma and C:/Users/Bob/b.ma for maya',
  });
  assert.equal(multi.detail, 'copy [REDACTED] and [REDACTED] for maya');
  const spaced = resolveApprovalDescription({
    title: 'Run inspection',
    detail: 'see C:/Users/Jane Doe/file with spaces.ma for maya',
  });
  assert.equal(spaced.detail, 'see [REDACTED] for maya');
  const titled = resolveApprovalDescription({
    title: 'Run inspection',
    detail: 'copy C:/Users/Alice/a.ma and C:/Users/Bob/b.ma for maya',
  }, options);
  assert.equal(titled.detail, 'copy [REDACTED] and [REDACTED] for maya');
});

test('does not treat URL schemes or numeric ratios as filesystem paths', () => {
  const url = resolveApprovalDescription({ title: 'Run inspection', detail: 'see https://example.com/foo/bar and continue' });
  assert.equal(url.detail, 'see https://example.com/foo/bar and continue');
  const ratio = resolveApprovalDescription({ title: 'Run inspection', detail: 'scale 1/2' });
  assert.equal(ratio.detail, 'scale 1/2');
});

test('snapshot merge accepts a resolved runtime title with a non-fallback local detail', () => {
  const local = [{
    approval_id: 'appr-1',
    title: 'Approve runtime action',
    detail: 'maya.scene-01.maya_scene__list_objects with object_type=transform',
    run_id: runId,
  }];
  const [merged] = mergeApprovalSnapshotDescriptions(
    [{ approval_id: 'appr-1', title: 'Run scene inspection', detail: '', run_id: runId }],
    local,
  );
  assert.equal(merged.title, 'Run scene inspection');
  assert.equal(merged.detail, '');
});

test('flags single-use kinds whose label promises session or persistent access', () => {
  assert.equal(isPersistentGrantOption({ id: 'allow', label: 'Allow this session', kind: 'allow_once' }), true);
  assert.equal(isPersistentGrantOption({ id: 'allow', label: 'Allow once', kind: 'allow_once' }), false);
});

test('redacts JSON-escaped and literal UNC paths without leaking user names or file names', () => {
  const bs = String.fromCharCode(92);
  const json = JSON.stringify({ path: `\\\\server${bs}share${bs}Jane Doe${bs}file.ma`, object_type: 'transform' });
  const singleKey = JSON.stringify({ path: `\\\\fileserver${bs}projects${bs}alice${bs}secret.ma` });
  const literal = `path=${bs}${bs}server${bs}share${bs}Jane Doe${bs}file.ma object_type=transform`;
  const prose = `copy ${bs}${bs}server${bs}share${bs}Jane Doe${bs}file.ma and ${bs}${bs}other${bs}share${bs}Bob${bs}b.ma for maya`;
  const escaped = `path=${bs}${bs}${bs}${bs}server${bs}${bs}share${bs}${bs}Jane Doe${bs}${bs}file.ma object_type=transform`;
  assert.equal(resolveApprovalDescription({ title: 'Run inspection', detail: json }).detail,
    '{"path":"[REDACTED]","object_type":"transform"}');
  assert.equal(resolveApprovalDescription({ title: 'Run inspection', detail: singleKey }).detail,
    '{"path":"[REDACTED]"}');
  assert.equal(resolveApprovalDescription({ title: 'Run inspection', detail: literal }).detail,
    'path=[REDACTED] object_type=transform');
  assert.equal(resolveApprovalDescription({ title: 'Run inspection', detail: prose }).detail,
    'copy [REDACTED] and [REDACTED] for maya');
  assert.equal(resolveApprovalDescription({ title: 'Run inspection', detail: escaped }).detail,
    'path=[REDACTED] object_type=transform');
});

test('redacts mixed-separator escaped Windows paths across quotes and fields', () => {
  const bs = String.fromCharCode(92);
  const cases = [
    [`path="C:${bs}${bs}Users/Jane Doe/My Scene.ma" object_type=transform`, 'path="[REDACTED]" object_type=transform'],
    [`path=C:${bs}${bs}${bs}${bs}Users${bs}${bs}Jane Doe${bs}${bs}file.ma ok=1`, 'path=[REDACTED] ok=1'],
    [`path="C:${bs}${bs}Users${bs}${bs}Jane Doe/Jane.ma" object_type=transform`, 'path="[REDACTED]" object_type=transform'],
  ];
  for (const [detail, expected] of cases) {
    assert.equal(resolveApprovalDescription({ title: 'Run inspection', detail }).detail, expected);
  }
});

test('preserves three-layer escaped JSON structure while redacting the secret value', () => {
  const detail = JSON.stringify({ a: JSON.stringify({ b: JSON.stringify({ c: JSON.stringify({ password: 'ultra-secret-999' }) }) }) });
  const result = resolveApprovalDescription({ title: 'Run inspection', detail });
  assert.equal(result.detail, detail.replace('ultra-secret-999', '[REDACTED]'));
  assert.deepEqual(JSON.parse(result.detail), {
    a: JSON.stringify({ b: JSON.stringify({ c: JSON.stringify({ password: '[REDACTED]' }) }) }),
  });
});

test('keeps stopwords in spaced file names but does not treat slash prose as a path', () => {
  const spaced = resolveApprovalDescription({
    title: 'Run inspection',
    detail: 'open C:/Users/Jane Doe/tom and jerry.ma for maya',
  });
  assert.equal(spaced.detail, 'open [REDACTED] for maya');
  const yesNo = resolveApprovalDescription({ title: 'Run inspection', detail: 'either yes / no for maya' });
  assert.equal(yesNo.detail, 'either yes / no for maya');
  const urlSlash = resolveApprovalDescription({
    title: 'Run inspection',
    detail: 'see https://example.com/foo /bar continue',
  });
  assert.equal(urlSlash.detail, 'see https://example.com/foo /bar continue');
});

test('redacts unquoted paths with stopwords inside filenames or directory names', () => {
  for (const detail of [
    'open C:/Users/Jane Doe/tom and jerry.ma for maya',
    'open /Users/Jane Doe/tom and jerry.ma for maya',
  ]) {
    const result = resolveApprovalDescription({ title: 'Run inspection', detail });
    assert.equal(result.detail, 'open [REDACTED] for maya');
    assert.doesNotMatch(result.detail, /Jane Doe|\/tom/);
  }
});

test('bounds path redaction work for long unseparated text and long detail strings', () => {
  const longWord = resolveApprovalDescription({ title: 'Run inspection', detail: 'a'.repeat(32_000) });
  assert.equal(longWord.detail, '[REDACTED]');
  assert.doesNotMatch(longWord.detail, /a{10,}/);
  const withinBudgetPath = resolveApprovalDescription({
    title: 'Run inspection',
    detail: `path=C:/Users/Jane Doe/${'x'.repeat(8000)}.ma object_type=transform`,
  });
  assert.equal(withinBudgetPath.detail, 'path=[REDACTED] object_type=transform');
  assert.doesNotMatch(withinBudgetPath.detail, /Jane Doe|xxxx/);
  const overBudgetPath = resolveApprovalDescription({
    title: 'Run inspection',
    detail: `path=C:/Users/Jane Doe/${'x'.repeat(9000)}.ma object_type=transform`,
  });
  assert.equal(overBudgetPath.detail, '[REDACTED]');
  assert.doesNotMatch(overBudgetPath.detail, /Jane Doe|xxxx/);
});

test('never flags explicit reject, cancel, or deny kinds as persistent grants', () => {
  const cases = [
    { id: 'reject', label: 'Reject permanent access', kind: 'reject_once' },
    { id: 'cancel', label: 'Cancel persistent permission request', kind: 'cancel' },
    { id: 'deny', label: 'Deny always', kind: 'deny' },
    { id: 'decline', label: 'Decline forever', kind: 'decline' },
  ];
  for (const option of cases) {
    assert.equal(isPersistentGrantOption(option), false, JSON.stringify(option));
  }
});

test('redacts unquoted paths with stopwords inside filenames or directory names', () => {
  const cases = [
    ['open C:/Users/Jane Doe/tom and jerry.ma for maya', 'open [REDACTED] for maya'],
    ['open /Users/Jane Doe/tom and jerry.ma for maya', 'open [REDACTED] for maya'],
    ['open C:/Users/Jane Doe/a and b/scene.ma for maya', 'open [REDACTED] for maya'],
    ['copy C:/Users/Alice/a.ma and C:/Users/Bob/b.ma for maya', 'copy [REDACTED] and [REDACTED] for maya'],
    ['copy /Users/Alice/a.ma and /Users/Bob/b.ma for maya', 'copy [REDACTED] and [REDACTED] for maya'],
    ['copy C:/Users/Jane Doe/a and b/scene.ma and C:/Users/Bob/c.ma for maya', 'copy [REDACTED] and [REDACTED] for maya'],
  ];
  for (const [detail, expected] of cases) {
    assert.equal(resolveApprovalDescription({ title: 'Run inspection', detail }).detail, expected, detail);
    assert.doesNotMatch(resolveApprovalDescription({ title: 'Run inspection', detail }).detail, /Jane Doe|jerry|alice|Bob|Alice/);
  }
});

test('bounds redaction linearly up to 4096 characters without swallowing longer safe text', () => {
  for (const size of [1000, 2000, 4000, 4096]) {
    const started = performance.now();
    const result = resolveApprovalDescription({ title: 'Run inspection', detail: 'a'.repeat(size) });
    assert.ok(performance.now() - started < 20, `redaction of ${size} characters exceeded 20ms`);
    assert.ok(result.detail.endsWith('...'));
  }
  const longer = resolveApprovalDescription({ title: 'Run inspection', detail: 'a'.repeat(4101) });
  assert.ok(longer.detail.endsWith('...'), 'safe text longer than 4096 characters must be clipped, not erased');
  assert.doesNotMatch(longer.detail, /\[REDACTED\]/);
});

test('redacts multi-segment Unix paths followed by non-stopword fields', () => {
  const unixHome = `/${'ho' + 'me'}`;
  const unixUsers = `/${'Us' + 'ers'}`;
  const cases = [
    [`open ${unixHome}/alice/secret.ma mode=read`, 'open [REDACTED] mode=read'],
    ['Read /tmp/private/key.pem format=pem', 'Read [REDACTED] format=pem'],
    ['foo /bar/baz continue', 'foo [REDACTED] continue'],
    [`copy ${unixUsers}/Alice/a.ma and ${unixUsers}/Bob/b.ma mode=read`, 'copy [REDACTED] and [REDACTED] mode=read'],
  ];
  for (const [detail, expected] of cases) {
    const result = resolveApprovalDescription({ title: 'Run inspection', detail });
    assert.equal(result.detail, expected, detail);
    assert.doesNotMatch(result.detail, /alice|private|bar\/baz/i);
  }
});

test('keeps argument details visible without identifying an operation or recommending persistent grants', () => {
  const genericOptions = options;
  const cases = [
    {
      name: 'arguments only',
      events: [{
        event_type: 'prompt.tool.started',
        data: { run_id: runId, call_id: callId, arguments: { arguments: { object_type: 'transform' } } },
      }],
      detailPattern: /object_type=transform/,
    },
    {
      name: 'generic wrapper name',
      events: [{
        event_type: 'prompt.tool.started',
        data: { run_id: runId, call_id: callId, tool_name: 'dcc-mcp-gateway.call' },
      }],
      detailPattern: /Unidentified runtime action|did not identify/,
    },
    {
      name: 'generic wrapper name with arguments',
      events: [{
        event_type: 'prompt.tool.started',
        data: {
          run_id: runId,
          call_id: callId,
          tool_name: 'dcc-mcp-gateway.call',
          arguments: { arguments: { object_type: 'transform' } },
        },
      }],
      detailPattern: /object_type=transform/,
    },
    {
      name: 'double-underscore MCP gateway wrapper without target slug',
      events: [{
        event_type: 'prompt.tool.started',
        data: {
          run_id: runId,
          call_id: callId,
          tool_name: 'mcp__dcc-mcp-gateway__call',
          arguments: { arguments: { object_type: 'transform' } },
        },
      }],
      detailPattern: /object_type=transform/,
    },
    {
      name: 'double-underscore gateway wrapper without mcp prefix or target slug',
      events: [{
        event_type: 'prompt.tool.started',
        data: {
          run_id: runId,
          call_id: callId,
          tool_name: 'dcc-mcp-gateway__call',
          arguments: { arguments: { object_type: 'transform' } },
        },
      }],
      detailPattern: /object_type=transform/,
    },
  ];
  for (const { name, events, detailPattern } of cases) {
    for (const initialTitle of ['Approve runtime action', '']) {
      const label = `${name} (title=${JSON.stringify(initialTitle)})`;
      const result = resolveApprovalDescription({
        title: initialTitle,
        callId,
        runId,
        events,
      }, genericOptions);
      assert.equal(result.identified, false, label);
      assert.equal(result.persistentGrantRecommended, false, label);
      assert.equal(result.title, 'Unidentified runtime action', label);
      assert.match(`${result.title} ${result.detail}`, detailPattern, label);
      assert.doesNotMatch(`${result.title} ${result.detail}`, /dcc-mcp-gateway(?:[._]|__)call/, label);
      // Re-parsing stored title/detail in UI cards without tool context must remain unidentified.
      const secondPass = resolveApprovalDescription({
        title: result.title,
        detail: result.detail,
        callId,
        runId,
      }, genericOptions);
      assert.equal(secondPass.identified, false, `${label} second pass`);
      assert.equal(secondPass.persistentGrantRecommended, false, `${label} second pass`);
      assert.equal(secondPass.title, 'Unidentified runtime action', `${label} second pass`);
    }
  }
});

test('redacts UNC paths with Unicode host names', () => {
  const bs = String.fromCharCode(92);
  const cases = [
    [`path=${bs}${bs}服务器${bs}share${bs}Alice${bs}scene.ma object_type=transform`,
      'path=[REDACTED] object_type=transform'],
    [`copy ${bs}${bs}服务器${bs}share${bs}Jane Doe${bs}file.ma and ${bs}${bs}客户端${bs}share${bs}Bob${bs}b.ma for maya`,
      'copy [REDACTED] and [REDACTED] for maya'],
    [`path="${bs}${bs}服务器${bs}share${bs}Jane Doe${bs}file.ma" object_type=transform`,
      'path="[REDACTED]" object_type=transform'],
    [`path=${bs}${bs}服务器.local${bs}share${bs}Alice${bs}scene.ma ok=1`, 'path=[REDACTED] ok=1'],
    [JSON.stringify({ path: `\\\\服务器${bs}share${bs}Jane Doe${bs}file.ma`, object_type: 'transform' }),
      '{"path":"[REDACTED]","object_type":"transform"}'],
  ];
  for (const [detail, expected] of cases) {
    const result = resolveApprovalDescription({ title: 'Run inspection', detail });
    assert.equal(result.detail, expected, detail);
    assert.doesNotMatch(result.detail, /服务器|客户端/);
  }
});

test('merges stepwise inner tool arguments without losing earlier keys', () => {
  const slug = 'maya.scene-01.maya_scene__list_objects';
  const base = {
    seq: 1,
    event_type: 'prompt.tool.started',
    data: {
      run_id: runId,
      call_id: callId,
      tool_name: 'mcp__dcc-mcp-gateway__call',
      title: slug,
      arguments: { tool_slug: slug, arguments: { dag: true } },
    },
  };
  const updated = {
    ...base,
    seq: 2,
    event_type: 'prompt.tool.updated',
    data: {
      ...base.data,
      arguments: { tool_slug: slug, arguments: { object_type: 'mesh' } },
    },
  };
  const result = resolveApprovalDescription({
    title: 'Approve runtime action',
    callId,
    runId,
    events: [base, updated],
  }, options);
  assert.equal(result.identified, true);
  assert.equal(result.detail,
    `${slug} · args: dag=true, object_type=mesh`);
});

test('redacts trailing paths located past 4096 characters within the 8192-character scan budget', () => {
  const unixHome = `/${'ho' + 'me'}`;
  const winUsers = `${String.fromCharCode(67)}:/${'Us' + 'ers'}`;
  const unixTail = `${String.fromCharCode(67)}:/${'x'.repeat(4092)}; ${unixHome}/alice/private.ma`;
  const winTail = `${String.fromCharCode(67)}:/${'x'.repeat(4092)}; ${winUsers}/Alice/secret.ma`;
  for (const detail of [unixTail, winTail]) {
    const result = resolveApprovalDescription({ title: 'Run inspection', detail });
    assert.equal(result.detail, '[REDACTED]; [REDACTED]');
    assert.doesNotMatch(result.detail, /alice|private\.ma|secret\.ma/i);
  }
});

test('handles snake_case persistent IDs and reject/cancel IDs when option.kind is omitted', () => {
  const persistentOptions = [
    { id: 'allow_always', label: '始终允许' },
    { id: 'allow_for_session', label: '本次会话允许' },
    { id: 'accept_for_session', label: '本次会话允许' },
    { id: 'allow_always', kind: 'allow_once', label: '始终允许' },
    { id: 'allow-for-session', label: 'Allow' },
  ];
  for (const option of persistentOptions) {
    assert.equal(isPersistentGrantOption(option), true, JSON.stringify(option));
  }
  const rejectOptions = [
    { id: 'decline', label: 'Decline for session' },
    { id: 'cancel', label: 'Cancel persistent request' },
    { id: 'deny', label: 'Deny always' },
    { id: 'reject_once', label: 'Reject permanent access' },
    { id: 'x1', label: 'Reject always' },
  ];
  for (const option of rejectOptions) {
    assert.equal(isPersistentGrantOption(option), false, JSON.stringify(option));
  }
});
