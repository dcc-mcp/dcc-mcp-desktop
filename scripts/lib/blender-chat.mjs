import { blenderObjectLink } from '../../src/lib/blenderObjectLink.mjs';
import { blenderOutlinerTools, blenderSceneHost, blenderToolCatalog, selectBlenderRow } from './blender-outliner.mjs';
import {
  blenderFrameStatus, blenderFrameProgram, blenderScriptSelection, blenderSelectionProgram,
} from './blender-legacy-scene.mjs';

const LOCAL_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

function localHostname(host) {
  return String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
}

function localProcessKey(row) {
  if (row.host && !LOCAL_HOSTS.has(localHostname(row.host))) return null;
  const pid = row.host_pid ?? row.pid;
  return Number.isSafeInteger(pid) && pid > 0 ? `local:${pid}` : null;
}

function endpointProcessKey(row) {
  try {
    const u = new URL(row.endpoint_url);
    const host = localHostname(u.hostname);
    return LOCAL_HOSTS.has(host) ? localProcessKey({ ...row, host }) : null;
  } catch {
    return null;
  }
}

// Window discovery can hide all service IDs for the same app. Keep registrations
// usable for chat without inferring an endpoint from a title or a port.
export function blenderChatSources({ visible, endpoints }) {
  const registered = endpoints.filter(host => host.dcc_app === 'blender' && host.online && host.endpoint_url);
  if (!registered.length) return visible;
  const windows = visible.filter(row => row.dcc_app === 'blender' && !row.endpoint_url);
  const localPids = new Set(registered.map(endpointProcessKey).filter(Boolean));
  const merged = registered.map((host) => {
    // Quick-viewport callers parse `pid N` from the name. Keep it only when the
    // registration refers to the same local process as the replaced GUI window.
    const localKey = endpointProcessKey(host);
    const window = !localKey ? null : windows.find(row => localProcessKey(row) === localKey);
    return window && /\bpid\s+\d+\b/i.test(window.name || '') &&
      !/\bpid\s+\d+\b/i.test(host.name || '')
      ? { ...host, name: `${host.name || 'Blender'} (pid ${host.host_pid ?? host.pid})` }
      : host;
  });
  return [
    ...visible.filter(row => row.dcc_app !== 'blender' ||
      (!row.endpoint_url && !(localProcessKey(row) && localPids.has(localProcessKey(row))))),
    ...merged,
  ];
}

// Resolve a scoped object URI against service discovery, independently of chat state.
export async function activateBlenderObject(uri, endpoints, rpc, runScript) {
  const link = blenderObjectLink(uri);
  if (!link) throw new Error('Invalid Blender object link');
  const { instanceId, target, ref, scope } = link;
  const host = blenderSceneHost(endpoints, instanceId);
  const endpoint = host.endpoint_url;
  const tools = ref
    ? await blenderOutlinerTools(host, rpc, true)
    : await blenderToolCatalog(endpoint, rpc);
  const result = ref
    ? await selectBlenderRow(host, tools, rpc, target, ref)
    : blenderScriptSelection(await runScript(endpoint, blenderSelectionProgram(instanceId, target, scope),
        6000, tools, true), target);
  const receipt = { ...result, instanceId };
  if (!result.ok || !link.frame) return receipt;

  // Only use an already advertised execution capability. Never enable scripting,
  // repeat selection or fall back to another endpoint when framing is unavailable.
  const framing = tools.filter(tool => ['execute_python', 'blender_scripting__execute_python'].includes(tool.name)
    && Object.hasOwn(tool.inputSchema?.properties ?? {}, 'code'));
  if (framing.length !== 1) return { ...receipt, framed: false };
  try {
    const reply = await runScript(endpoint, blenderFrameProgram(link), 6000, framing, true);
    const status = blenderFrameStatus(reply, host, target);
    if (status === 'stale') {
      return { ok: false, dcc: 'blender', instanceId, staleScene: true, selected: [],
        detail: 'The active Blender object changed before framing.' };
    }
    return { ...receipt, framed: status === 'framed' };
  } catch {
    return { ...receipt, framed: false };
  }
}
