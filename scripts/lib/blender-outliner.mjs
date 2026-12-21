function endpointDedupeKey(row) {
  const dccApp = String(row?.dcc_app || '').trim().toLowerCase();
  const raw = typeof row?.endpoint_url === 'string' ? row.endpoint_url.trim() : '';
  if (!raw) return '';
  let normalized = raw.replace(/\/+$/, '');
  try {
    const url = new URL(raw);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    normalized = `${url.protocol}//${url.host}${pathname}${url.search}`;
  } catch {
    // Keep trimmed string fallback for non-URL values.
  }
  return `${dccApp}\0${normalized}`;
}

export function dedupeDccEndpoints(rows) {
  const seen = new Set();
  const deduped = [];
  for (const row of rows || []) {
    if (!row) continue;
    const key = endpointDedupeKey(row);
    if (key) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    deduped.push(row);
  }
  return deduped;
}

// Only DCC-MCP registrations have scene access. A visible window can coexist
// with a registered host but cannot identify an endpoint by itself.
export function blenderSceneHost(rows, instanceId) {
  const live = rows.filter(row => row.dcc_app === 'blender' && row.online === true
    && typeof row.id === 'string' && row.id.trim()
    && typeof row.endpoint_url === 'string' && row.endpoint_url.trim());
  const matches = instanceId == null ? live : live.filter(row => row.id === instanceId);
  if (!matches.length && instanceId == null) return null;
  if (matches.length !== 1) throw new Error('Select a unique registered Blender instance');
  return matches[0];
}

function validRef(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function namedTool(tools, names, parameter) {
  const matches = tools.filter(tool => names.includes(tool?.name)
    && Object.hasOwn(tool.inputSchema?.properties ?? {}, parameter));
  if (matches.length > 1) throw new Error('Multiple Blender tools advertise this operation');
  return matches[0]?.name;
}

const listNames = ['list_objects', 'blender_scene__list_objects'];
const selectNames = ['set_selection', 'blender_objects__set_selection'];

export async function blenderToolCatalog(endpoint, rpc) {
  const tools = [];
  const cursors = new Set();
  const deadline = performance.now() + 6000;
  let cursor;
  while (true) {
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) throw new Error('Blender tool discovery timed out');
    const reply = await rpc(endpoint, 'tools/list', cursor ? { cursor } : {}, Math.min(remaining, 1500));
    if (reply?.error || !Array.isArray(reply?.result?.tools)) throw new Error('Missing Blender tools');
    tools.push(...reply.result.tools);
    cursor = reply.result.nextCursor;
    if (cursor == null) return tools;
    if (typeof cursor !== 'string' || !cursor || cursors.has(cursor)) {
      throw new Error('Invalid Blender tool page');
    }
    cursors.add(cursor);
  }
}

export async function blenderOutlinerTools(host, rpc, selection = false) {
  const endpoint = host.endpoint_url;
  const tools = await blenderToolCatalog(endpoint, rpc);
  const names = selection ? selectNames : listNames;
  if (tools.some(tool => names.includes(tool?.name))) return tools;
  const loader = namedTool(tools, ['load_skill'], 'skill_name');
  if (!loader) return tools;
  const skill = selection ? 'blender-objects' : 'blender-scene';
  const result = await rpc(endpoint, 'tools/call', {
    name: loader, arguments: { skill_name: skill },
  }, 6000, true);
  if (result?.error || !result?.result || result.result.isError
      || result.result.structuredContent?.success === false) {
    throw new Error('Blender scene skill unavailable');
  }
  return blenderToolCatalog(endpoint, rpc);
}

function toolResult(reply, host) {
  const result = reply?.result;
  if (!result || reply.error) throw new Error('Missing Blender tool receipt');
  const body = result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? 'null');
  for (const part of [result, body, body?.context]) {
    if (part?.instance_id != null && part.instance_id !== host.id) {
      throw new Error('Blender tool receipt came from a different instance');
    }
  }
  if (result.isError || body?.success !== true || !body.context) {
    if (body?.message === 'Guarded selection rejected') return null;
    throw new Error('Blender did not confirm the operation. Check the active view layer.');
  }
  return body.context;
}

// Use the bounded, typed scene tools on hosts that advertise them. An error
// after dispatch must never retry the selection through a different route.
export async function readBlenderRows(host, tools, rpc) {
  const name = namedTool(tools, listNames, 'outliner');
  if (!name) return null;
  const result = await rpc(host.endpoint_url, 'tools/call', { name, arguments: { outliner: true } }, 6000);
  const data = toolResult(result, host);
  if (!Array.isArray(data?.objects) || data.count !== data.objects.length || data.count > 80) {
    throw new Error('Incomplete Blender object list');
  }
  const refs = new Set();
  return data.objects.map(row => {
    if (row?.in_current_scene !== true || typeof row.selected !== 'boolean'
        || typeof row.name !== 'string' || !row.name || typeof row.type !== 'string' || !row.type
        || !validRef(row.selection_ref) || refs.has(row.selection_ref)) {
      throw new Error('Invalid Blender scene object');
    }
    refs.add(row.selection_ref);
    const query = new URLSearchParams({ instance: host.id, ref: row.selection_ref });
    const path = encodeURIComponent(row.name).replaceAll('(', '%28').replaceAll(')', '%29');
    return {
      name: row.name, shortName: row.name, path: row.name, type: row.type, selected: row.selected,
      uri: `dcc://blender/select/${path}?${query}`,
    };
  });
}

export async function selectBlenderRow(host, tools, rpc, target, ref) {
  const name = namedTool(tools, selectNames, 'expected_selection_ref');
  if (!name || !validRef(ref)) throw new Error('Refresh the Blender scene before selecting an object');
  const args = { object_names: [target], mode: 'replace', expected_selection_ref: ref };
  // A POST without an acknowledgement must not repeat a write on session renewal.
  const result = await rpc(host.endpoint_url, 'tools/call', { name, arguments: args }, 6000, true);
  const data = toolResult(result, host);
  if (data === null) {
    return { ok: false, dcc: 'blender', staleScene: true, selected: [], detail: 'Refresh the current Blender scene.' };
  }
  if (data.count !== 1 || !Array.isArray(data.selected) || data.selected.length !== 1
      || data.selected[0] !== target || data.active_object !== target) {
    throw new Error('Blender did not confirm the selected object');
  }
  return { ok: true, dcc: 'blender', selected: [target], detail: target };
}

export function blenderReference(params) {
  if (!params.has('instance') && !params.has('scope') && !params.has('ref')) return {};
  const instanceId = params.get('instance');
  const refs = [...params.getAll('scope'), ...params.getAll('ref')];
  if (params.getAll('instance').length !== 1 || refs.length !== 1
      || !instanceId?.trim() || !validRef(refs[0])) {
    throw new Error('Invalid Blender scene reference');
  }
  return params.has('ref') ? { instanceId, ref: refs[0] } : { instanceId, scope: refs[0] };
}
