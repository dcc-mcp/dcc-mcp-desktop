import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  blenderOutlinerTools,
  blenderReference,
  blenderSceneHost,
  blenderToolCatalog,
  dedupeDccEndpoints,
  readBlenderRows,
  selectBlenderRow,
} from '../scripts/lib/blender-outliner.mjs';
import { blenderScriptRows, blenderScriptSelection } from '../scripts/lib/blender-legacy-scene.mjs';
import { activateBlenderObject, blenderChatSources } from '../scripts/lib/blender-chat.mjs';

const host = { dcc_app: 'blender', name: 'Blender', id: 'host + 1', online: true, endpoint_url: 'http://127.0.0.1:9700/mcp' };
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

test('chat keeps both service IDs when discovery prefers a window label', () => {
  const window = { ...host, id: 'window', name: 'Blender (pid 21)', pid: 21, endpoint_url: '' };
  const detached = { ...window, id: 'other-window', pid: 23 };
  const maya = { ...host, dcc_app: 'maya' };
  const endpoints = [{ ...host, host_pid: 21 }, { ...other, host_pid: 22 }];
  const sources = blenderChatSources({ visible: [window, maya, detached], endpoints });
  assert.deepEqual(sources, [maya, detached, { ...endpoints[0], name: `${endpoints[0].name} (pid 21)` }, endpoints[1]]);
  assert.equal(blenderSceneHost(sources, other.id), endpoints[1]);
});

test('chat deduplicates PIDs only on the same local host and preserves viewport targeting', () => {
  const localWindow = { ...host, id: 'blender-pid-21', name: 'Blender (pid 21)', pid: 21, endpoint_url: '' };
  const remote = { ...other, host_pid: 21, host: '10.0.0.7', endpoint_url: 'http://10.0.0.7:9701/mcp' };
  const local = { ...host, host_pid: 21, endpoint_url: 'http://127.0.0.1:9700/mcp' };
  const sources = blenderChatSources({ visible: [localWindow], endpoints: [remote, local] });
  assert.deepEqual(sources, [remote, { ...local, name: `${local.name} (pid 21)` }]);
  assert.equal(blenderSceneHost(sources, local.id).name, `${local.name} (pid 21)`);
});

test('a bracketed IPv6 loopback registration keeps its exact local window', () => {
  const visible = [{...host, id:'window', pid:21, name:'Blender (pid 21)', endpoint_url:''}];
  const endpoints = [{...host, name:undefined, host_pid:21, endpoint_url:'http://[::1]:9700/mcp'}];
  const rows = blenderChatSources({visible, endpoints});
  assert.deepEqual(rows, [{...endpoints[0], name:'Blender (pid 21)'}]);
});

test('chat selects and frames on the same endpoint and confirms both outcomes', async () => {
  const [item] = await readBlenderRows(host, tools, async () => receipt(listed));
  const calls = [];
  const rpc = async (endpoint, method, params, timeout, noRetry) => {
    assert.equal(endpoint, host.endpoint_url);
    if (method === 'tools/list') return { result: { tools } };
    assert.equal(noRetry, true);
    assert.deepEqual(params.arguments.object_names, [row.name]);
    assert.equal(params.arguments.expected_selection_ref, row.selection_ref);
    calls.push(params.name);
    return receipt(accepted);
  };
  const frame = async (endpoint, code, timeout, catalog, noRetry) => {
    assert.equal(endpoint, host.endpoint_url);
    assert.equal(noRetry, true);
    assert.deepEqual(catalog, [tools[2]]);
    assert.match(code, /outliner_rows/);
    assert.doesNotMatch(code, /select_set|area_split/);
    calls.push('frame');
    return receipt({ stdout: JSON.stringify({ framed: true, instanceId: host.id, target: row.name }) });
  };
  const result = await activateBlenderObject(item.uri, [other, host], rpc, frame);
  assert.equal(result.instanceId, host.id);
  assert.equal(result.framed, true);
  assert.deepEqual(calls, ['blender_objects__set_selection', 'frame']);
  const partial = await activateBlenderObject(item.uri, [host], rpc, async () => { throw Error('Disabled'); });
  assert.equal(partial.framed, false);
  assert.deepEqual(partial.selected, [row.name]);
  const unframed = await activateBlenderObject(item.uri + '&frame=false', [host], rpc, frame);
  assert.equal(unframed.framed, undefined);
  assert.equal(calls.length, 4);
});

test('a guarded rejection never frames, retries or falls back to a name', async () => {
  const [item] = await readBlenderRows(host, tools, async () => receipt(listed));
  const calls = [];
  const rpc = async (_, method) => {
    calls.push(method);
    return method === 'tools/list' ? { result: { tools } } :
      { result: { isError: true, structuredContent: { success: false, message: 'Guarded selection rejected' } } };
  };
  let scripts = 0;
  const frame = async () => { scripts++; };
  for (const bad of [item.uri.split('?')[0], item.uri + '&ref=' + row.selection_ref, item.uri + '&frame=bad']) {
    await assert.rejects(activateBlenderObject(bad, [host], rpc, frame));
  }
  await assert.rejects(activateBlenderObject(item.uri, [other], rpc, frame));
  await assert.rejects(activateBlenderObject(item.uri, [host, { ...other, id:host.id }], rpc, frame));
  const result = await activateBlenderObject(item.uri, [host], rpc, frame);
  assert.equal(result.staleScene, true);
  assert.equal(scripts, 0);
  assert.deepEqual(calls, ['tools/list', 'tools/call']);
});

test('a different active object before framing invalidates the selection receipt', async () => {
  const [item] = await readBlenderRows(host, tools, async () => receipt(listed));
  const rpc = async (_, method) => method === 'tools/list' ? { result: { tools } } : receipt(accepted);
  const frame = async () => receipt({ stdout: JSON.stringify({
    framed: false, staleScene: true, instanceId: host.id, target: row.name,
  }) });
  const result = await activateBlenderObject(item.uri, [host], rpc, frame);
  assert.equal(result.staleScene, true);
  assert.equal(result.ok, false);
  assert.deepEqual(result.selected, []);
});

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

test('endpoint deduplication keeps source priority and preserves multi-instance rejection', () => {
  const gateway = { ...host, id: 'gateway-id', protocol: 'gateway' };
  const sidecar = { ...host, id: 'sidecar-id', endpoint_url: 'HTTP://127.0.0.1:9700/mcp/' };
  const custom = { ...host, id: 'custom-id', dcc_app: 'Blender', endpoint_url: ' http://127.0.0.1:9700/mcp ' };
  const defaultPortA = { ...host, id: 'default-a', endpoint_url: 'http://127.0.0.1:80/mcp' };
  const defaultPortB = { ...host, id: 'default-b', endpoint_url: 'http://127.0.0.1/mcp/' };
  const distinct = { ...other, id: 'other-id' };

  const single = dedupeDccEndpoints([gateway, sidecar, null, custom, undefined]);
  assert.deepEqual(single, [gateway]);
  assert.equal(blenderSceneHost(single), gateway);

  assert.deepEqual(dedupeDccEndpoints([defaultPortA, defaultPortB]), [defaultPortA]);

  const multiple = dedupeDccEndpoints([gateway, sidecar, distinct]);
  assert.deepEqual(multiple, [gateway, distinct]);
  assert.throws(() => blenderSceneHost(multiple), /unique/);

  const nonUrlA = { ...host, id: 'non-url-a', endpoint_url: 'custom-endpoint/' };
  const nonUrlB = { ...host, id: 'non-url-b', endpoint_url: 'custom-endpoint' };
  assert.deepEqual(dedupeDccEndpoints([nonUrlA, nonUrlB]), [nonUrlA]);

  const noUrlA = { ...host, id: 'no-url-a', endpoint_url: '' };
  const noUrlB = { ...host, id: 'no-url-b', endpoint_url: '' };
  assert.deepEqual(dedupeDccEndpoints([noUrlA, noUrlB]), [noUrlA, noUrlB]);
  assert.equal(blenderSceneHost([noUrlA, noUrlB]), null);
});

test('paginated tool catalog finds legacy eval tools on later pages without loading skills', async () => {
  const calls = [];
  const catalog = await blenderToolCatalog(host.endpoint_url, async (endpoint, method, params) => {
    calls.push({ endpoint, method, params });
    if (!params.cursor) {
      return { result: { tools: [tool('load_skill', 'skill_name')], nextCursor: 'page-2' } };
    }
    return { result: { tools: [tools[2]] } };
  });
  assert.deepEqual(calls, [
    { endpoint: host.endpoint_url, method: 'tools/list', params: {} },
    { endpoint: host.endpoint_url, method: 'tools/list', params: { cursor: 'page-2' } },
  ]);
  assert.deepEqual(catalog, [tool('load_skill', 'skill_name'), tools[2]]);

  for (const nextCursor of [0, '', 'page-2']) {
    let count = 0;
    await assert.rejects(blenderToolCatalog(host.endpoint_url, async () => {
      count++;
      assert.ok(count <= 2);
      return { result: { tools: [tools[2]], nextCursor } };
    }), /Invalid Blender tool page/);
  }
});

test('live bridge wires endpoint deduplication and paginated catalog for Blender routes', () => {
  const bridgeUrl = new URL('../scripts/dcc-buddy-live-bridge.mjs', import.meta.url);
  const src = fs.readFileSync(bridgeUrl, 'utf8');
  assert.match(
    src,
    /endpoints:\s*dedupeDccEndpoints\(\[\s*\.\.\.gwList,\s*\.\.\.sidecarList,\s*\.\.\.customList,\s*\.\.\.fallbackList,?\s*\]\)/,
  );
  assert.match(
    src,
    /async function blenderTools\(endpointUrl\)\s*\{\s*return blenderToolCatalog\(endpointUrl,\s*mcpJsonRpc\);\s*\}/,
  );
  assert.match(
    src,
    /activateBlenderObject\(body\.uri, \(await discoverDccSources\(true\)\)\.endpoints,/,
  );
  assert.match(
    src,
    /if \(instanceId && dcc === 'blender'\) \{\s*try \{\s*scopedBlenderHost = blenderSceneHost\(\(await discoverDccSources\(true\)\)\.endpoints, instanceId\);\s*\} catch \{\s*res\.writeHead\(404,/,
  );
});
