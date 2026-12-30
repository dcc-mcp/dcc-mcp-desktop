import type { DetectedDcc } from '../../../types/dcc';
import type { ReviewRequest } from '../../../lib/workspaceReceipts';
import type { Agent, AgentProfile, AgentRuntime, RuntimeEntrypoint, RuntimeOptionsSource } from './client';
import { resolveRuntimeProvider } from './runtimeContract.ts';

export interface ChatDraft { prompt: string }

export type CueMeshRequest = { kind: 'instance'; id: string } | { kind: 'skill' } | { kind: 'extensions' } | ({ kind: 'installation' } & ChatDraft) | ReviewRequest;

export type DccSetupAction = 'software' | 'bridge' | 'instance';

export function supportsAgentChat(agent?: Agent) {
  if (typeof agent?.can_chat === 'boolean') return agent.can_chat;
  return !!agent && (agent.capabilities.acp === 'supported'
    || (agent.type === 'monica' && agent.capabilities.sessions === 'supported'));
}

export function isWorkBuddyLocalRuntime(runtime?: RuntimeEntrypoint) {
  return runtime?.transport === 'workbuddy-local-assistant';
}

export function hasRuntimeProvider(runtime?: AgentRuntime) {
  return resolveRuntimeProvider(runtime) !== undefined;
}

export function isRemoteRuntimeProvider(runtime?: AgentRuntime) {
  return resolveRuntimeProvider(runtime)?.execution === 'remote';
}

export function runtimeProviderSupportsChat(runtime?: AgentRuntime, agent?: Agent) {
  const provider = resolveRuntimeProvider(runtime);
  if (!provider) return undefined;
  if (!agent) return false;
  if (provider.registered !== true || provider.capabilities?.prompt !== true) return false;
  if (provider.execution === 'remote') {
    const availability = provider.availability as
      Partial<NonNullable<NonNullable<AgentRuntime['runtime_provider']>['availability']>> | null | undefined;
    return availability?.configured === true && availability.can_submit === true;
  }
  if (provider.execution === undefined) return true;
  if (provider.execution !== 'native') return false;
  const availability = provider.availability;
  const commandAvailable = availability?.command_available;
  if (commandAvailable === false || availability?.can_submit === false) return false;
  if (commandAvailable === true || availability?.can_submit === true) return true;
  if (runtime?.runtime_contract != null) return false;
  const entrypointAvailable = runtimeEntrypoint(agent, runtime)?.available;
  if (entrypointAvailable === false) return false;
  if (entrypointAvailable === true) return true;
  return false;
}

export type RuntimeProviderFeature =
  | 'dcc_context'
  | 'reference_images'
  | 'runtime_approvals'
  | 'subagent_parent'
  | 'subagent_target'
  | 'subagent_dcc_read_target'
  | 'mcp_plugin_binding';

export function supportsRuntimeProviderFeature(runtime: AgentRuntime | undefined, feature: RuntimeProviderFeature) {
  return resolveRuntimeProvider(runtime)?.capabilities?.[feature] === true;
}

/** A provider's explicit policy takes priority over legacy ACP adapter capabilities. */
export function referenceImageDelivery(runtime?: AgentRuntime): 'model' | 'adapter' | 'session' {
  if (runtime?.capabilities?.reference_images === false ||
      runtime?.capabilities?.max_reference_images === 0) return 'session';
  const provider = resolveRuntimeProvider(runtime);
  if (provider) {
    return provider.registered === true && provider.availability?.can_submit !== false &&
      provider.capabilities?.prompt === true && provider.capabilities.reference_images === true ? 'model' : 'session';
  }
  const acp = runtime?.entrypoints?.acp;
  if (!acp || acp.available === false || acp.configured === false) return 'session';
  if (acp.image_input !== undefined) return acp.image_input === 'supported' ? 'model' : 'session';
  // CueMesh 0.17 reports the adapter protocol, not an image_input property.
  // These two native adapters forward a scoped image block. The model can still reject it.
  return acp.transport === 'command' && acp.available === true && acp.configured === true &&
    (acp.protocol === 'claude-cli' || acp.protocol === 'codex-app-server') ? 'adapter' : 'session';
}

export type SessionOptionCategory = 'model' | 'thought_level';
export type SessionOptionSource = 'catalog' | 'session';

function readOptionsSource(value: unknown): RuntimeOptionsSource | undefined {
  return value === 'run_options' || value === 'session_options' || value === 'session_discovery'
    ? value
    : undefined;
}

function legacyOptionsSource(entrypoint?: RuntimeEntrypoint, agent?: Agent): RuntimeOptionsSource | undefined {
  const controls = entrypoint?.controls;
  if (controls?.model === 'session_discovery' || controls?.effort === 'session_discovery') {
    return 'session_discovery';
  }
  if (controls?.model === 'session_options' || controls?.effort === 'session_options') {
    return 'session_options';
  }
  if (controls?.model === 'run_options' || controls?.effort === 'run_options') {
    return 'run_options';
  }
  if (!controls && (agent?.type === 'workbuddy' || agent?.type === 'generic')) {
    return 'session_options';
  }
  return undefined;
}

function legacyInferredSessionOptions(runtime?: AgentRuntime) {
  const provider = runtime?.runtime_provider;
  return runtime?.runtime_contract == null
    && provider != null
    && provider.options_source == null
    && (provider.capabilities?.model_options === true || provider.capabilities?.thought_level_options === true);
}

function unmanagedLegacyRuntime(runtime?: AgentRuntime) {
  return runtime?.runtime_contract == null && runtime?.runtime_provider == null;
}

export function runtimeOptionsSource(runtime?: AgentRuntime, agent?: Agent): RuntimeOptionsSource | undefined {
  if (!runtime) return undefined;
  if (runtime.runtime_contract != null) {
    return readOptionsSource(runtime.runtime_contract.options_source);
  }
  if (runtime.runtime_provider != null) {
    const declared = readOptionsSource(runtime.runtime_provider.options_source);
    if (declared) return declared;
    if (runtime.runtime_provider.options_source != null) return undefined;
    const capabilities = runtime.runtime_provider.capabilities;
    return capabilities?.model_options === true || capabilities?.thought_level_options === true
      ? 'session_options'
      : undefined;
  }
  return legacyOptionsSource(runtimeEntrypoint(agent, runtime), agent);
}

export function supportsRunOptionsCatalog(runtime?: AgentRuntime, agent?: Agent) {
  return runtimeOptionsSource(runtime, agent) === 'run_options'
    || legacyInferredSessionOptions(runtime)
    || unmanagedLegacyRuntime(runtime);
}

export function supportsSessionOptionDiscovery(runtime: AgentRuntime | undefined, agent?: Agent) {
  return runtimeOptionsSource(runtime, agent) === 'session_discovery'
    && runtimeProviderSupportsChat(runtime, agent) === true;
}

export function supportsSessionOptionCategory(
  runtime: AgentRuntime | undefined,
  category: SessionOptionCategory,
  agent?: Agent,
  source: SessionOptionSource = 'catalog',
) {
  if (category !== 'model' && category !== 'thought_level') return false;
  const provider = resolveRuntimeProvider(runtime);
  const optionsSource = runtimeOptionsSource(runtime, agent);
  if (!provider) {
    return source === 'session'
      ? optionsSource === 'session_options' || optionsSource === 'session_discovery'
      : optionsSource === 'run_options'
        || (unmanagedLegacyRuntime(runtime) && !runtimeEntrypoint(agent, runtime)?.controls);
  }
  if (runtimeProviderSupportsChat(runtime, agent) !== true) return false;
  if (optionsSource === 'session_discovery') return source === 'session';
  if (optionsSource !== 'run_options' && optionsSource !== 'session_options') return false;
  if (optionsSource === 'run_options' && source === 'session') return false;
  if (optionsSource === 'session_options' && source === 'catalog' && !legacyInferredSessionOptions(runtime)) return false;
  const capabilities = provider.capabilities;
  return category === 'model'
    ? capabilities.model_options === true
    : capabilities.thought_level_options === true;
}

function runtimeEntrypoint(agent?: Agent, runtime?: AgentRuntime) {
  return runtime?.entrypoints?.[agent?.type === 'monica' ? 'monica' : 'acp'];
}

export function supportsCueMeshConversation(agent?: Agent, runtime?: AgentRuntime) {
  if (!agent || agent.can_chat === false) return false;
  const entrypoint = runtimeEntrypoint(agent, runtime);
  if (agent.type === 'workbuddy' && !entrypoint && !resolveRuntimeProvider(runtime)) return false;
  if (agent.type === 'workbuddy' && entrypoint?.available === false && !resolveRuntimeProvider(runtime)) return false;
  if (entrypoint?.transport === 'workbuddy-http-acp' && entrypoint.available !== true) return false;
  const providerChat = runtimeProviderSupportsChat(runtime, agent);
  if (providerChat !== undefined) return providerChat;
  if (entrypoint?.transport === 'workbuddy-enterprise-acp' && entrypoint.available !== true) return false;
  return !isWorkBuddyLocalRuntime(entrypoint) && supportsAgentChat(agent);
}

export function supportsSessionOptions(agent?: Agent, runtime?: AgentRuntime) {
  const entrypoint = runtimeEntrypoint(agent, runtime);
  if (!agent) return false;
  if (hasRuntimeProvider(runtime)) {
    const optionsSource = runtimeOptionsSource(runtime, agent);
    if (runtimeProviderSupportsChat(runtime, agent) !== true) return false;
    if (optionsSource === 'session_discovery') return true;
    if (optionsSource !== 'session_options') return false;
    const capabilities = resolveRuntimeProvider(runtime)?.capabilities;
    return capabilities?.model_options === true || capabilities?.thought_level_options === true;
  }
  if (agent.capabilities.acp !== 'supported'
    || isWorkBuddyLocalRuntime(entrypoint) || entrypoint?.available === false
    || entrypoint?.transport === 'workbuddy-enterprise-acp') return false;
  if (entrypoint?.controls) {
    return [entrypoint.controls.model, entrypoint.controls.effort]
      .some((control) => control === 'session_options' || control === 'session_discovery');
  }
  return agent.type === 'workbuddy' || agent.type === 'generic';
}

export function dccSetupPrompt(action: DccSetupAction, app: Pick<DetectedDcc, 'id' | 'app_name' | 'version'>) {
  const target = `${app.app_name}（DCC ID：${app.id}）`;
  const request = {
    software: `请帮我在本机安装 ${target}。先用 dccmcp discover 检查现有安装和版本。需要安装时，优先使用 dccmcp host 提供的安装流程，否则使用软件厂商的官方渠道。安装后再次检测，告诉我实际安装的版本。`,
    bridge: `请帮我为本机已安装的 ${target} 配置 DCC-MCP Bridge。先从 CLI 检测准确的 DCC 类型和安装路径，用 dccmcp install 生成安装计划，执行前按计划备份现有配置。安装后用 dccmcp verify 或适配器提供的检查验证结果。`,
    instance: `请帮我启动并注册一个本机 ${target} 实例。先检查网关、现有实例和 Bridge，复用符合要求的实例。需要新启动时，确认项目目录和实例类型，按 dccmcp start-instance 的要求准备启动配置，最后核对网关中的实例 ID 和就绪状态。`,
  }[action];

  const version = action !== 'software' && app.version && app.version !== 'not detected'
    ? `\n\n桌面已检测到的版本：${app.version}。请优先核对这个版本。` : '';
  return `${request}${version}\n\n需要我选择版本、路径或处理登录和许可时，请直接在对话里问我。涉及界面操作时请使用 DCC-MCP ui-control 或 dcc-cua，先绑定准确的目标进程和窗口。`;
}

export const createSpecialistDraft: ChatDraft = {
  prompt: '请帮我创建一个专用 Agent。先确认它负责的任务和 DCC（例如场景制作、Maya 或 Nuke），然后给出可审阅的配置。请在回复末尾用一个 cuemesh-agent 代码块放置 JSON 对象，字段为 name、description、instructions，值均为字符串。instructions 要写清职责、目标实例如何确认、首选 DCC-MCP 工具和交付结果。',
};

export type AgentProposal = Omit<AgentProfile, 'avatar'>;

export function delegateDraft(specialists: Agent[]): ChatDraft {
  const roster = specialists.map(({ id, name, description }) => ({ id, name, description }));
  return {
    prompt: `请帮我把这个任务交给最合适的专用 Agent。先确认任务目标，再根据可用 Agent 列表选择接收人。请在回复末尾用一个 cuemesh-handoff 代码块放置 JSON 对象，字段为 agent_id 和 task。task 应是一段可在独立会话中执行的完整任务说明。\n\n可用 Agent：${JSON.stringify(roster)}\n\n任务：`,
  };
}

export function readHandoff(content: string, specialists: Agent[]) {
  const proposal = readProposalBlock(content, 'cuemesh-handoff');
  if (typeof proposal?.agent_id !== 'string' || typeof proposal.task !== 'string' || !proposal.task.trim()) return;
  const specialist = specialists.find(({ id }) => id === proposal.agent_id);
  if (specialist) return { specialist, task: proposal.task.trim() };
}

export function readAgentProposal(content: string): AgentProposal | undefined {
  const { name, description, instructions } = readProposalBlock(content, 'cuemesh-agent') ?? {};
  if (typeof name !== 'string' || !name.trim() || typeof description !== 'string'
    || typeof instructions !== 'string' || !instructions.trim()) return;
  return { name: name.trim(), description: description.trim(), instructions: instructions.trim() };
}

function readProposalBlock(content: string, language: 'cuemesh-agent' | 'cuemesh-handoff' | 'cuemesh-skill'): Record<string, unknown> | undefined {
  const match = new RegExp('^```' + language + '[ \\t]*\\r?\\n([\\s\\S]*?)^```[ \\t]*\\r?$', 'm').exec(content);
  if (!match || match[1].length > 16_384) return;
  try {
    const value: unknown = JSON.parse(match[1]);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { return undefined; }
}

export function preferredChatAgent(agents: Agent[], preferredId?: string | null, runtimes?: AgentRuntime[]) {
  const runtimeFor = (agent: Agent) => runtimes?.find(({ agent_id }) => agent_id === agent.id);
  const available = agents.filter((agent) => supportsCueMeshConversation(agent, runtimeFor(agent)));
  const preferred = available.find(({ id }) => id === preferredId);
  if (preferred) return preferred;
  const first = available[0];
  const status = (agent: Agent) => {
    const runtime = runtimeFor(agent);
    const providerStatus = runtimeProviderSupportsChat(runtime, agent);
    if (providerStatus !== undefined) return providerStatus;
    return runtimeEntrypoint(agent, runtime)?.available ?? (agent.available_pending ? undefined : agent.available);
  };
  if (!first || status(first) !== false) return first;
  return available.find((agent) => status(agent) === true)
    ?? available.find((agent) => status(agent) !== false)
    ?? first;
}

export interface SkillDraft {
  name: string;
  description: string;
  instructions: string;
}

export const skillGenerationDraft: ChatDraft = {
  prompt: [
    '请帮我把下面的 DCC 工作流整理成可复用的 Agent Skill。信息不足时先问我。',
    '请在回复末尾放一个 cuemesh-skill 代码块，其中包含 JSON 对象，字段为 name、description 和 instructions，值均为字符串。',
    'name 使用不超过 64 个字符的小写英文字母、数字和连字符。description 写清能力和触发场景。instructions 只写 Markdown 正文，覆盖适用的 DCC、实例确认、工具、工作步骤和验收。涉及界面操作时使用 DCC-MCP ui-control 或 dcc-cua。',
    '工作流：',
  ].join('\n\n'),
};

export function validSkillDraft(draft: SkillDraft) {
  const name = draft.name.trim();
  return name.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)
    && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(name)
    && !!draft.description.trim() && draft.description.trim().length <= 1024
    && !!draft.instructions.trim() && new TextEncoder().encode(draft.instructions).length <= 65536;
}

export function readSkillDraft(content: string): SkillDraft | undefined {
  const { name, description, instructions } = readProposalBlock(content, 'cuemesh-skill') ?? {};
  if (typeof name !== 'string' || typeof description !== 'string' || typeof instructions !== 'string') return;
  const draft = { name: name.trim(), description: description.trim(), instructions: instructions.trim() };
  return validSkillDraft(draft) ? draft : undefined;
}
