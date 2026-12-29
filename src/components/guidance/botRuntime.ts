import { cuemeshClient } from '../../api/cuemeshClient';
import type { AssistantInventory } from '../../lib/assistantReadiness';
import { BUDDY_NAME } from '../../lib/buddyIdentity';
import type { CueMeshAgentProfile, CueMeshRuntimeEntry, ModelOptionItem } from '../../types/workbench';

export type BotRuntimeStatus = 'ready' | 'checking' | 'installedDisconnected' | 'disconnected' | 'unavailable';

export interface BotRuntime {
  templateId: string;
  name: string;
  icon: string;
  status: BotRuntimeStatus;
  defaultModel?: string;
  offersModels: boolean;
  /** Identity of the declared chat entrypoint, independent of its display label. */
  binding: string;
}

export interface AgentEngineSelection {
  templateId: string;
  model?: string;
}

// listAgents projects membership of the top-level templates array onto each exact agent ID.
// A profile's templateId is its ancestry, never evidence it can itself serve as a template.
type Entry = NonNullable<CueMeshRuntimeEntry['entrypoints']>[string];

function status(agent: CueMeshAgentProfile, runtime: CueMeshRuntimeEntry, entry: Entry, inventory: AssistantInventory): BotRuntimeStatus {
  if (('access_mode' in agent && agent.access_mode === 'disabled') ||
      ('access_mode' in runtime && runtime.access_mode === 'disabled')) return 'unavailable';
  const local = entry.transport === 'command';
  const probe = local ? inventory.probes.find(item => item.id === agent.id) : undefined;
  const states = [probe?.availability, runtime.availability];
  if (agent.available_pending || states.includes('checking')) return 'checking';
  if (agent.available === true && runtime.available !== false && entry.available === true &&
      entry.configured === true && states.every(state => state === undefined || state === 'available')) return 'ready';
  if (states.includes('missing')) return 'unavailable';
  if (local && (inventory.installed.includes(agent.id) || states.includes('needs_login'))) return 'installedDisconnected';
  if (!entry.configured) return 'unavailable';
  return 'disconnected';
}

function modelId(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= 128 && raw === raw.trim() &&
    !/^(?:auto|default)$/i.test(raw) && !/[\s\x00-\x1f\x7f]/u.test(raw) && !raw.startsWith('-');
}

function runtimeIdentity(agent: CueMeshAgentProfile, runtime: CueMeshRuntimeEntry, entry: Entry) {
  // Branding follows declared protocol only. It never changes dispatch or joins two records.
  const icon = entry.protocol === 'codex-app-server' ? 'codex'
    : entry.protocol === 'claude-cli' ? 'claude-code' : agent.id;
  const internal = /^(?:cuemesh\b.*|voxy(?: lead)?(?: \(default\))?|dcc-main|voxy-lead|acp|model-api)$/i;
  const name = [agent.name, runtime.name].find(label => typeof label === 'string' && label.trim() &&
    label !== agent.id && !internal.test(label.trim()));
  const wrapper = agent.id === 'voxy-lead' || agent.id === 'dcc-main';
  return { icon, name: name?.trim() || (wrapper ? BUDDY_NAME : '') };
}

export function botRuntimes(
  agents: readonly CueMeshAgentProfile[], runtimes: readonly CueMeshRuntimeEntry[], inventory: AssistantInventory,
): BotRuntime[] {
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  const byId = new Map<string, CueMeshRuntimeEntry>();
  for (const row of runtimes) {
    if (byId.has(row.agent_id)) ambiguous.add(row.agent_id);
    byId.set(row.agent_id, row);
  }
  for (const agent of agents) {
    if (seen.has(agent.id)) ambiguous.add(agent.id);
    seen.add(agent.id);
  }
  return agents.flatMap(agent => {
    if (!agent.id || agent.id !== agent.id.trim() || ambiguous.has(agent.id) ||
        agent.isRuntimeTemplate !== true || agent.can_chat !== true) return [];
    const runtime = byId.get(agent.id);
    if (!runtime) return [];
    const api = agent.type === 'model-api';
    if (runtime.type && (runtime.type === 'model-api') !== api) return [];
    const entry = api ? runtime.entrypoints?.model : runtime.entrypoints?.acp;
    if (!entry) return [];
    if (api ? entry.transport !== 'model-api' : agent.capabilities?.acp !== 'supported' ||
        !['command', 'endpoint', 'workbuddy-enterprise-acp'].includes(entry.transport ?? '')) return [];
    const control = entry.controls?.model;
    // Creation clones the manifest. A per-agent profile override need not be inherited.
    const inherited = 'model' in runtime ? runtime.model : agent.model;
    return [{
      templateId: agent.id, ...runtimeIdentity(agent, runtime, entry),
      binding: JSON.stringify([agent.id, agent.type, runtime.provider, entry.protocol, entry.transport, control]),
      status: status(agent, runtime, entry, inventory),
      defaultModel: modelId(inherited) ? inherited : undefined,
      offersModels: control === 'run_options' || control === 'session_options',
    }];
  });
}

export async function readBotDirectory(signal: AbortSignal) {
  const request = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  const [agents, snapshot] = await Promise.all([
    cuemeshClient.listAgents(request), cuemeshClient.listRuntimes(),
  ]);
  request.throwIfAborted();
  const choices = botRuntimes(agents, snapshot.runtimes, snapshot.inventory);
  const preferred = choices.find(choice =>
    choice.status === 'ready' && choice.templateId === snapshot.inventory.serviceDefault);
  return { choices, preferred };
}

// Only a per-template catalog can authorize a model override. Global preferences,
// a different session's ACP options and platform example lists are not substitutes.
export async function readBotModels(choice: BotRuntime, signal: AbortSignal): Promise<ModelOptionItem[]> {
  if (choice.status !== 'ready') return [];
  const request = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  let rows: ModelOptionItem[] = [];
  try {
    rows = await cuemeshClient.listAgentModels(choice.templateId, request);
  } catch {
    // Older CueMesh versions may expose the catalog through run-options only.
    // Keep the selected runtime authoritative and retry through the same
    // authenticated CueMesh catalog resolver.
    rows = [];
  }
  if (!rows.length) {
    const catalog = await cuemeshClient.discoverModelCatalog(choice.templateId);
    rows = catalog.models;
  }
  request.throwIfAborted();
  const seen = new Set<string>();
  return rows.flatMap(row => {
    if (!modelId(row?.value) || seen.has(row.value) ||
        ('available' in row && row.available !== true) || ('disabled' in row && row.disabled === true)) return [];
    seen.add(row.value);
    const label = typeof row.label === 'string' ? row.label.trim() : '';
    return [{ value: row.value, label: label || row.value }];
  });
}

export function validOutgoingWebhook(value: string): boolean {
  const address = value.trim();
  if (!/^https:\/\/[^/\\]/i.test(address) || /[\s\\#]/u.test(address)) return false;
  try {
    const url = new URL(address);
    return !!url.hostname && url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}
