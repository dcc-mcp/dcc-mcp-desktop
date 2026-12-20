import test from 'node:test';
import assert from 'node:assert/strict';
import {
  blenderOutlinerTools,
  blenderReference,
  blenderSceneHost,
  readBlenderRows,
  selectBlenderRow,
} from '../scripts/lib/blender-outliner.mjs';
import { blenderScriptRows, blenderScriptSelection } from '../scripts/lib/blender-legacy-scene.mjs';

const host = { dcc_app: 'blender', id: 'host + 1', online: true, endpoint_url: 'http://127.0.0.1:9700/mcp' };
const other = { ...host, id: 'host-2', endpoint_url: 'http://127.0.0.1:9701/mcp' };
const row = {
  name: '灯 / arm (2)?# +%', type: 'MESH', in_current_scene: true, selected: true, selection_ref: 'a'.repeat(64),
};
const tool = (name, property) => ({ name, inputSchema: { properties: { [property]: {} } } });
const tools = [
  tool('blender_scene__list_objects', 'outliner'),
  tool('blender_objects__set_selection', 'expected_selection_ref'),
  tool('execute_python', 'code'),
];
const receipt = context => ({ result: { structuredContent: { success: true, context } } });
const listed = { count: 1, objects: [row] };
const accepted = { count: 1, selected: [row.name], active_object: row.name };

test('a window without an MCP endpoint is never used for scene operations', () => {
  const window = { ...host, endpoint_url: '', transport: 'dwm' };
  assert.equal(blenderSceneHost([window]), null);
  assert.equal(blenderSceneHost([window, host]), host);
  assert.equal(blenderSceneHost([{ ...host, online: false }, other]), other);
  assert.equal(blenderSceneHost([other, host], host.id), host);
  assert.throws(() => blenderSceneHost([other, host]), /unique/);
  assert.throws(() => blenderSceneHost([other], host.id), /unique/);
  assert.throws(() => blenderSceneHost([host, { ...other, id: host.id }], host.id), /unique/);
});

test('scene links encode the complete object name and instance', async () => {
  const rows = await readBlenderRows(host, tools, async (endpoint, method, params) => {
    assert.equal(endpoint, host.endpoint_url);
    assert.equal(method, 'tools/call');
    assert.deepEqual(params, { name: 'blender_scene__list_objects', arguments: { outliner: true } });
    return receipt(listed);
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].selected, true);
  assert.doesNotMatch(rows[0].uri, /[()# ]/);
  const url = new URL(rows[0].uri);
  assert.equal(decodeURIComponent(url.pathname.slice('/select/'.length)), row.name);
  assert.deepEqual(blenderReference(url.searchParams), { instanceId: host.id, ref: row.selection_ref });
  assert.deepEqual(blenderReference(new URLSearchParams('frame=false')), {});
});

test('missing, repeated and mixed identity parameters are invalid', () => {
  for (const value of [
    'instance=only', 'ref=' + row.selection_ref, 'instance=one&scope=invalid',
    'instance=one&ref=' + row.selection_ref + '&scope=' + row.selection_ref,
    'instance=one&instance=two&ref=' + row.selection_ref,
    'instance=one&scope=' + row.selection_ref + '&scope=' + row.selection_ref,
    'instance=one&ref=' + row.selection_ref + '%0A',
  ]) {
    assert.throws(() => blenderReference(new URLSearchParams(value)), /Invalid/);
  }
});

test('unverified object lists never become clickable scene links', async () => {
  for (const data of [
    { count: 2, objects: [row] },
    { count: 2, objects: [row, row] },
    ...[{ in_current_scene: false }, { selected: undefined }, { name: '' }, { selection_ref: null }]
      .map(change => ({ count: 1, objects: [{ ...row, ...change }] })),
  ]) {
    await assert.rejects(readBlenderRows(host, tools, async () => receipt(data)));
  }
  const broken = async () => { throw new Error('No response'); };
  await assert.rejects(readBlenderRows(host, tools, broken), /No response/);
  assert.equal(await readBlenderRows(host, [tools[2]], broken), null);
});

test('typed selection verifies the exact selected object without replaying a write', async () => {
  let calls = 0;
  const rpc = async (endpoint, method, params, timeout, noRetry) => {
    calls++;
    assert.equal(endpoint, host.endpoint_url);
    assert.equal(method, 'tools/call');
    assert.equal(noRetry, true);
    assert.deepEqual(params, {
      name: 'blender_objects__set_selection',
      arguments: { object_names: [row.name], mode: 'replace', expected_selection_ref: row.selection_ref },
    });
    return { result: { content: [{ type: 'text', text: JSON.stringify({ success: true, context: accepted }) }] } };
  };
  const result = await selectBlenderRow(host, tools, rpc, row.name, row.selection_ref);
  assert.equal(result.ok, true);
  assert.deepEqual(result.selected, [row.name]);
  await assert.rejects(selectBlenderRow(host, [tools[2]], rpc, row.name, row.selection_ref));
  await assert.rejects(selectBlenderRow(host, tools, rpc, row.name, 'invalid'));
  assert.equal(calls, 1);
});

test('a refused or incomplete selection never retries by name', async () => {
  const rejected = { result: { isError: true, structuredContent: {
    success: false, message: 'Guarded selection rejected',
  } } };
  const r = await selectBlenderRow(host, tools, async () => rejected, row.name, row.selection_ref);
  assert.equal(r.ok, false);
  assert.equal(r.staleScene, true);
  for (const reply of [
    null, { error: {} }, { result: { isError: true } }, { result: { structuredContent: { success: false } } },
    receipt({ ...accepted, instance_id: other.id }), receipt({ ...accepted, count: 2 }),
    receipt({ ...accepted, selected: ['other'] }), receipt({ ...accepted, active_object: 'other' }),
  ]) {
    let count = 0;
    await assert.rejects(selectBlenderRow(host, tools, async () => { count++; return reply; }, row.name, row.selection_ref));
    assert.equal(count, 1);
  }
});

test('a tool on a later page is used without loading a skill', async () => {
  const calls = [];
  const catalog = await blenderOutlinerTools(host, async (endpoint, method, params) => {
    calls.push({ endpoint, method, params });
    return params.cursor
      ? { result: { tools: [tools[1]] } }
      : { result: { tools: [tool('load_skill', 'skill_name')], nextCursor: 'next / 2' } };
  }, true);
  assert.deepEqual(calls, [{ endpoint: host.endpoint_url, method: 'tools/list', params: {} },
    { endpoint: host.endpoint_url, method: 'tools/list', params: { cursor: 'next / 2' } }]);
  assert.equal(catalog[1], tools[1]);
});

test('progressive hosts load only the relevant Blender skill then list again', async () => {
  for (const selecting of [false, true]) {
    const wanted = tools[Number(selecting)];
    const calls = [];
    const catalog = await blenderOutlinerTools(host, async (endpoint, method, params, timeout, noRetry) => {
      calls.push(method);
      assert.equal(endpoint, host.endpoint_url);
      if (method === 'tools/list') {
        return { result: { tools: calls.length === 1 ? [tool('load_skill', 'skill_name')] : [wanted] } };
      }
      assert.deepEqual(params, { name: 'load_skill', arguments: {
        skill_name: selecting ? 'blender-objects' : 'blender-scene',
      } });
      assert.equal(noRetry, true);
      return receipt({ loaded: true });
    }, selecting);
    assert.deepEqual(calls, ['tools/list', 'tools/call', 'tools/list']);
    assert.deepEqual(catalog, [wanted]);
  }
});

test('broken catalog pages and denied skill loads stop before selection', async () => {
  for (const nextCursor of [0, '', 'loop']) {
    let count = 0;
    await assert.rejects(blenderOutlinerTools(host, async () => {
      count++;
      assert.ok(count <= 2);
      return { result: { tools: [tools[2]], nextCursor } };
    }), /Invalid Blender tool page/);
  }
  let loads = 0;
  await assert.rejects(blenderOutlinerTools(host, async (url, method) => {
    if (method === 'tools/list') return { result: { tools: [tools[2], tool('load_skill', 'skill_name')] } };
    loads++;
    return { result: { isError: true } };
  }), /unavailable/);
  assert.equal(loads, 1);
});

test('the legacy adapter may wrap scene JSON in structured stdout', () => {
  const query = new URLSearchParams({ instance: host.id, scope: row.selection_ref });
  const legacy = {
    name: row.name, type: row.type, path: row.name, selected: row.selected,
    uri: 'dcc://blender/select/' + encodeURIComponent(row.name) + '?' + query,
  };
  const reply = receipt({ stdout: JSON.stringify([legacy]) + '\n' });
  assert.deepEqual(blenderScriptRows(reply, host.id), [legacy]);
  assert.throws(() => blenderScriptRows(reply, other.id));
  for (const altered of [
    { uri: legacy.uri.replace('blender', 'maya') },
    { name: 'Handle', path: 'Handle' },
    { uri: 'dcc://blender/select/Handle' },
  ]) {
    const mismatch = receipt({ stdout: JSON.stringify([{ ...legacy, ...altered }]) });
    assert.throws(() => blenderScriptRows(mismatch, host.id));
  }
});

test('both wrapped and direct script replies must confirm the actual selection', () => {
  const confirmed = { ok: true, dcc: 'blender', selected: [row.name] };
  const direct = { result: { content: [{ text: JSON.stringify(confirmed) }] } };
  const wrapped = receipt({ stdout: JSON.stringify(confirmed) });
  for (const reply of [direct, wrapped]) {
    assert.deepEqual(blenderScriptSelection(reply, row.name), confirmed);
    assert.throws(() => blenderScriptSelection(reply, 'other'));
    assert.throws(() => blenderScriptSelection({ result: { ...reply.result, isError: true } }, row.name));
  }
  const refused = { ok: false, dcc: 'blender', staleScene: true, selected: [] };
  assert.deepEqual(blenderScriptSelection(receipt({ stdout: JSON.stringify(refused) }), row.name), refused);
  assert.throws(() => blenderScriptSelection(receipt({ stdout: 'noise ' + JSON.stringify(confirmed) }), row.name));
});
