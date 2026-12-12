import assert from 'node:assert/strict';
import test from 'node:test';
import { dccSetupPrompt, isRemoteRuntimeProvider, isWorkBuddyLocalRuntime, preferredChatAgent, readAgentProposal, readHandoff, readSkillDraft, runtimeOptionsSource, supportsAgentChat, supportsCueMeshConversation, supportsRunOptionsCatalog, supportsRuntimeProviderFeature, supportsSessionOptionCategory, supportsSessionOptionDiscovery, supportsSessionOptions, validSkillDraft } from '../src/windows/main/cuemesh/chatRequests.ts';
import { errorMessage, resolveRuntimeProvider, supportsDccReadAssignment } from '../src/windows/main/cuemesh/client.ts';

const main = { id: 'main', capabilities: { acp: 'supported' } };
const maya = { id: 'maya-specialist', capabilities: { acp: 'supported' } };
const toolsOnly = { id: 'tools-only', capabilities: { acp: 'unsupported' } };
const withEntrypoint = (agent, entrypoint) => ({ agent_id: agent.id, entrypoints: { acp: entrypoint } });

test('CueMesh 0.8 keeps chat admission separate from discovery and provider readiness', () => {
  const only = { ...main, id: 'mcp-only', available: true, can_chat: false };
  const model = { ...toolsOnly, id: 'model-api', can_chat: true, available: false, available_pending: true };
  assert.equal(supportsAgentChat(only), false);
  assert.equal(supportsCueMeshConversation(only, {
    agent_id: only.id, runtime_contract: {
      registered: true, capabilities: { prompt: true }, execution: 'native', availability: { can_submit: true },
    },
  }), false);
  assert.equal(supportsCueMeshConversation(model), true);
  assert.equal(preferredChatAgent([only, model], only.id), model);
  assert.equal(supportsCueMeshConversation({ ...main, type: 'workbuddy', can_chat: true }), false);
  assert.equal(supportsCueMeshConversation(main), true);
  assert.equal(supportsCueMeshConversation(toolsOnly), false);
});

test('explains an explicit upstream quota exhaustion without exposing provider details', () => {
  assert.equal(errorMessage(new Error('invalid request: Quota exceeded: 429 internal diagnostic')),
    '当前 Agent 的可用额度已用尽，请检查该服务的额度后重试。');
  assert.equal(errorMessage(new Error('CueMesh returned HTTP 429 Too Many Requests')),
    'CueMesh returned HTTP 429 Too Many Requests', 'a rate limit alone must not be called quota exhaustion');
  assert.equal(errorMessage(new Error('unrelated failure')), 'unrelated failure');
});

test('shows only recognized Codex runtime failure classifications', () => {
  assert.equal(errorMessage(new Error('Codex app-server: rate limit exceeded')), 'Codex 请求过于频繁，请稍后重试。');
  assert.equal(errorMessage(new Error('Codex app-server: authentication required')), 'Codex 登录状态未通过验证，请检查登录后重试。');
  assert.equal(errorMessage(new Error('Codex app-server: turn failed; cause not confirmed')), 'Codex 本次运行失败，原因尚未确认。');
  assert.equal(errorMessage(new Error('Codex app-server: unrecognized')), 'Codex app-server: unrecognized');
});

test('explains an unconfirmed runtime option without claiming it changed', () => {
  const result = errorMessage(new Error('CueMesh returned HTTP 502 Bad Gateway: ACP runtime did not confirm the requested option'));
  assert.match(result, /未确认/);
  assert.match(result, /当前设置/);
  assert.match(result, /重试/);
  assert.doesNotMatch(result, /已切换|已更改/);
  assert.equal(errorMessage(new Error('unrelated failure')), 'unrelated failure');
});

test('chooses a preferred chat agent or falls back to an available runtime', () => {
  assert.equal(preferredChatAgent([toolsOnly, main, maya], maya.id), maya);
  assert.equal(preferredChatAgent([toolsOnly, main], toolsOnly.id), main);
  assert.equal(preferredChatAgent([toolsOnly]), undefined);
});

test('does not select an unconfigured WorkBuddy Enterprise connection as the main chat', () => {
  const enterprise = { id: 'workbuddy-enterprise', type: 'workbuddy', capabilities: { acp: 'supported' } };
  const unavailable = { agent_id: enterprise.id, entrypoints: { acp: { transport: 'workbuddy-enterprise-acp', available: false } } };
  const ready = { ...unavailable, entrypoints: { acp: { ...unavailable.entrypoints.acp, available: true } } };
  assert.equal(supportsCueMeshConversation(enterprise, unavailable), false);
  assert.equal(preferredChatAgent([enterprise, main], enterprise.id, [unavailable]), main);
  assert.equal(supportsCueMeshConversation(enterprise, ready), true);
});

test('managed WorkBuddy chat requires the runtime to confirm availability', () => {
  const agent = { id: 'workbuddy-acp', type: 'workbuddy', capabilities: { acp: 'supported' } };
  assert.equal(supportsCueMeshConversation(agent), false, 'missing runtime discovery cannot confirm WorkBuddy chat readiness');
  assert.equal(supportsCueMeshConversation(agent, { agent_id: agent.id, entrypoints: {} }), false);
  const runtime = (available) => ({ agent_id: agent.id, runtime_contract: null,
    entrypoints: { acp: { transport: 'workbuddy-http-acp', available } } });
  assert.equal(supportsCueMeshConversation(agent, runtime(false)), false);
  assert.equal(supportsCueMeshConversation(agent, runtime(undefined)), false);
  assert.equal(supportsCueMeshConversation(agent, runtime(true)), true);
  const overclaimed = { ...runtime(false), runtime_contract: {
    registered: true, execution: 'native', availability: { command_available: true }, capabilities: { prompt: true },
  } };
  assert.equal(supportsCueMeshConversation(agent, overclaimed), false, 'verified transport state wins over generic provider flags');
  assert.equal(preferredChatAgent([agent, main], agent.id, [runtime(false)]), main);
});

test('an unavailable legacy WorkBuddy endpoint is not offered as a chat runtime', () => {
  const agent = { id: 'workbuddy-acp', type: 'workbuddy', capabilities: { acp: 'supported' } };
  const runtime = (available) => ({ agent_id: agent.id, entrypoints: { acp: { transport: 'endpoint', available } } });
  assert.equal(supportsCueMeshConversation(agent, runtime(false)), false);
  assert.equal(supportsCueMeshConversation(agent, runtime(true)), true);
  assert.equal(preferredChatAgent([agent, main], agent.id, [runtime(false)]), main);
  const provider = { ...runtime(false), runtime_provider: { id: 'remote-provider', kind: 'agent',
    registered: true, execution: 'remote', capabilities: { prompt: true },
    availability: { configured: true, can_submit: true } } };
  assert.equal(supportsCueMeshConversation(agent, provider), true,
    'a separately advertised provider uses its own readiness contract');
});

test('skips a known missing default runtime while respecting an explicit preference', () => {
  const runtimes = [
    { agent_id: main.id, entrypoints: { acp: { available: false } } },
    { agent_id: maya.id, entrypoints: { acp: { available: true } } },
  ];
  assert.equal(preferredChatAgent([main, maya], null, runtimes), maya);
  assert.equal(preferredChatAgent([main, maya], main.id, runtimes), main);
  assert.equal(preferredChatAgent([main, maya], null, []), main);
  assert.equal(preferredChatAgent([main, maya], null, [runtimes[0]]), maya);
});

test('allows Monica chat only when session support is declared', () => {
  const monica = { id: 'monica', type: 'monica', capabilities: { acp: 'unsupported', sessions: 'supported' } };
  assert.equal(supportsAgentChat(monica), true);
  assert.equal(preferredChatAgent([monica]), monica);
  assert.equal(supportsAgentChat({ ...monica, capabilities: { acp: 'unsupported', sessions: 'unknown' } }), false);
});

test('a registered provider capability makes a third-party Agent chat-ready without ACP or vendor-name assumptions', () => {
  const providerAgent = { id: 'provider-agent', type: 'custom-plugin', capabilities: { acp: 'unsupported' } };
  const providerRuntime = {
    agent_id: providerAgent.id,
    entrypoints: {},
    runtime_provider: {
      id: 'provider-7', kind: 'agent', registered: true,
      capabilities: {
        prompt: true, model_options: false, thought_level_options: false,
        dcc_context: false, reference_images: false, runtime_approvals: false,
        subagent_parent: false, subagent_target: false, subagent_dcc_read_target: false,
      },
    },
  };
  assert.equal(supportsAgentChat(providerAgent), false);
  assert.equal(supportsCueMeshConversation(undefined, providerRuntime), false);
  assert.equal(supportsCueMeshConversation(providerAgent, providerRuntime), true);
  assert.equal(preferredChatAgent([toolsOnly, providerAgent], providerAgent.id, [providerRuntime]), providerAgent);
});

test('a present provider record governs readiness and blocks unregistered or unsupported providers', () => {
  const providerAgent = { id: 'provider-agent', capabilities: { acp: 'supported' } };
  const runtime = (provider) => ({ agent_id: providerAgent.id, entrypoints: { acp: { available: true } }, runtime_provider: provider });
  assert.equal(supportsCueMeshConversation(providerAgent, runtime({
    id: 'provider', kind: 'agent', registered: false, capabilities: { prompt: true },
  })), false);
  assert.equal(supportsCueMeshConversation(providerAgent, runtime({
    id: 'provider', kind: 'agent', registered: true, capabilities: { prompt: false },
  })), false);
  assert.equal(supportsCueMeshConversation(providerAgent, runtime({
    id: 'provider', kind: 'agent', registered: true, capabilities: {},
  })), false);
  assert.equal(preferredChatAgent([providerAgent], null, [runtime({
    id: 'provider', kind: 'agent', registered: false, capabilities: { prompt: true },
  })]), undefined);
});

test('registered native providers require a resolved command before default selection', () => {
  const codex = { id: 'codex', type: 'generic', capabilities: { acp: 'supported' } };
  const unavailable = {
    agent_id: codex.id,
    entrypoints: { acp: { available: false } },
    runtime_provider: {
      id: 'codex-app-server', kind: 'agent', registered: true, execution: 'native',
      capabilities: { prompt: true, model_options: true, thought_level_options: true, dcc_context: true },
      availability: { command: 'not_found', command_available: false, login: 'unknown' },
    },
  };
  assert.equal(supportsCueMeshConversation(codex, unavailable), false);
  assert.equal(preferredChatAgent([codex], null, [unavailable]), undefined);

  const entrypointKnown = { ...unavailable, entrypoints: { acp: { available: true } }, runtime_provider: {
    ...unavailable.runtime_provider, availability: undefined,
  } };
  assert.equal(supportsCueMeshConversation(codex, entrypointKnown), true,
    'an explicit entrypoint availability can confirm a native provider');

  const unknown = { ...unavailable, entrypoints: { acp: {} }, runtime_provider: {
    ...unavailable.runtime_provider, availability: undefined,
  } };
  assert.equal(supportsCueMeshConversation(codex, unknown), false,
    'unknown native availability must not be presented as connected');
});

test('native runtime contracts accept explicit submit readiness without duplicating command availability', () => {
  const codex = { id: 'codex', type: 'generic', capabilities: { acp: 'supported' } };
  const runtime = (availability) => ({
    agent_id: codex.id,
    entrypoints: { acp: { available: true } },
    runtime_contract: {
      id: 'codex-app-server', kind: 'agent', registered: true, execution: 'native',
      capabilities: { prompt: true },
      availability,
    },
  });

  const ready = runtime({ can_submit: true, login: 'unknown' });
  assert.equal(supportsCueMeshConversation(codex, ready), true,
    'can_submit is sufficient when the optional command_available field is omitted');
  assert.equal(preferredChatAgent([codex], codex.id, [ready]), codex);

  assert.equal(supportsCueMeshConversation(codex, runtime({ can_submit: false })), false,
    'can_submit=false must remain authoritative');
  assert.equal(supportsCueMeshConversation(codex, runtime({ command_available: true, can_submit: false })), false,
    'a contradictory not-submittable contract must fail closed');
  assert.equal(supportsCueMeshConversation(codex, runtime({ login: 'unknown' })), false,
    'a contract without explicit availability must not infer readiness from a legacy entrypoint');
});

test('a managed provider ignores stale legacy ACP availability', () => {
  const managed = { id: 'managed', type: 'custom-plugin', capabilities: { acp: 'unsupported' } };
  const runtime = {
    agent_id: managed.id,
    entrypoints: { acp: { available: false } },
    runtime_provider: {
      id: 'compiled-provider', kind: 'agent', registered: true,
      capabilities: { prompt: true, model_options: false, thought_level_options: false },
    },
  };
  assert.equal(supportsCueMeshConversation(managed, runtime), true,
    'the selected runtime entrypoint is managed, so an unused legacy ACP entry must not block chat');
  assert.equal(preferredChatAgent([managed], managed.id, [runtime]), managed);

  const unknownExecution = { ...runtime, runtime_provider: { ...runtime.runtime_provider, execution: 'future-mode' } };
  assert.equal(supportsCueMeshConversation(managed, unknownExecution), false,
    'an unknown provider execution mode remains conservative');
});

test('remote provider readiness uses explicit configured and can_submit without vendor assumptions', () => {
  const cloud = { id: 'remote-agent', type: 'custom-plugin', capabilities: { acp: 'supported' } };
  const runtime = ({ configured, canSubmit, available = canSubmit, execution = 'remote' }) => ({
    agent_id: cloud.id,
    entrypoints: { acp: { transport: 'future-remote-rpc', available } },
    runtime_provider: {
      id: 'future-remote-provider', kind: 'agent', registered: true, execution,
      capabilities: {
        prompt: true, model_options: false, thought_level_options: false,
        dcc_context: false, reference_images: false, runtime_approvals: true,
        subagent_parent: false, subagent_target: false, subagent_dcc_read_target: false,
      },
      availability: { configured, can_submit: canSubmit, connection: 'unverified', login: 'unknown' },
    },
  });

  const configured = runtime({ configured: true, canSubmit: true, available: false });
  assert.equal(isRemoteRuntimeProvider(configured), true);
  assert.equal(supportsCueMeshConversation(cloud, configured), true,
    'a configured remote task may be tried even when login and transport readiness are unverified');
  assert.equal(preferredChatAgent([cloud], cloud.id, [configured]), cloud);

  const unconfigured = runtime({ configured: false, canSubmit: false });
  assert.equal(supportsCueMeshConversation(cloud, unconfigured), false);
  assert.equal(preferredChatAgent([cloud], cloud.id, [unconfigured]), undefined);

  assert.equal(supportsCueMeshConversation(cloud,
    runtime({ configured: true, canSubmit: false })), false,
  'can_submit=false must remain authoritative');
  assert.equal(supportsCueMeshConversation(cloud,
    runtime({ configured: false, canSubmit: true })), false,
  'can_submit cannot bypass incomplete backend configuration');
});

test('Codex native provider features are restored only from explicit capability fields', () => {
  const codex = { id: 'codex', type: 'generic', capabilities: { acp: 'supported' } };
  const runtime = {
    agent_id: codex.id,
    entrypoints: { acp: { available: true } },
    runtime_provider: {
      id: 'codex-app-server', kind: 'agent', registered: true, execution: 'native',
      availability: { command: 'resolved', command_available: true, login: 'unknown' },
      capabilities: {
        prompt: true, model_options: true, thought_level_options: true,
        dcc_context: true, reference_images: true, runtime_approvals: true,
        subagent_parent: true, subagent_target: false, subagent_dcc_read_target: true,
      },
    },
  };
  assert.equal(supportsRuntimeProviderFeature(runtime, 'dcc_context'), true);
  assert.equal(supportsRuntimeProviderFeature(runtime, 'reference_images'), true);
  assert.equal(supportsRuntimeProviderFeature(runtime, 'runtime_approvals'), true);
  assert.equal(supportsRuntimeProviderFeature(runtime, 'subagent_parent'), true);
  assert.equal(supportsRuntimeProviderFeature(runtime, 'subagent_target'), false);
  assert.equal(supportsRuntimeProviderFeature(runtime, 'subagent_dcc_read_target'), true);

  const unknown = { ...runtime, runtime_provider: { ...runtime.runtime_provider,
    capabilities: { prompt: true },
  } };
  assert.equal(supportsRuntimeProviderFeature(unknown, 'dcc_context'), false);
  assert.equal(supportsRuntimeProviderFeature(unknown, 'reference_images'), false);
  assert.equal(supportsRuntimeProviderFeature(unknown, 'runtime_approvals'), false);
});

test('runtime_contract takes precedence while a null contract preserves legacy compatibility', () => {
  const agent = { id: 'contract-agent', type: 'generic', capabilities: { acp: 'supported' } };
  const legacyProvider = {
    id: 'legacy-provider', kind: 'agent', registered: true, execution: 'native', options_source: 'run_options',
    availability: { command: 'resolved', command_available: true, login: 'unknown' },
    capabilities: {
      prompt: true, model_options: true, thought_level_options: true,
      dcc_context: true, mcp_plugin_binding: true, subagent_dcc_read_target: true,
    },
  };
  const contract = {
    id: 'new-contract', kind: 'agent', registered: true, execution: 'native', options_source: null,
    availability: { command: 'resolved', command_available: true, login: 'unknown' },
    capabilities: {
      prompt: false, model_options: false, thought_level_options: false,
      dcc_context: false, mcp_plugin_binding: false, subagent_dcc_read_target: false,
    },
  };
  const runtime = {
    agent_id: agent.id,
    entrypoints: { acp: { available: true, controls: { model: 'run_options', effort: 'run_options' } } },
    runtime_provider: legacyProvider,
    runtime_contract: contract,
    subagents: { dcc_read_target: true },
  };

  assert.equal(resolveRuntimeProvider(runtime), contract);
  assert.equal(supportsCueMeshConversation(agent, runtime), false,
    'an explicit contract prompt=false must override a legacy provider and entrypoint');
  assert.equal(runtimeOptionsSource(runtime, agent), undefined,
    'a non-null contract with no option source must not fall back to conflicting legacy metadata');
  assert.equal(supportsRuntimeProviderFeature(runtime, 'mcp_plugin_binding'), false,
    'a contract capability must not inherit a legacy provider capability');
  assert.equal(supportsDccReadAssignment(runtime), false,
    'a contract false value must override both runtime_provider and subagent metadata');

  const legacy = { ...runtime, runtime_contract: null };
  assert.equal(resolveRuntimeProvider(legacy), legacyProvider);
  assert.equal(supportsCueMeshConversation(agent, legacy), true);
  assert.equal(runtimeOptionsSource(legacy, agent), 'run_options');
  assert.equal(supportsRuntimeProviderFeature(legacy, 'mcp_plugin_binding'), true);
  assert.equal(supportsDccReadAssignment(legacy), true);

  const contractOnly = {
    ...legacy,
    runtime_provider: null,
    runtime_contract: { ...contract, capabilities: { prompt: true, mcp_plugin_binding: true } },
  };
  assert.equal(supportsRuntimeProviderFeature(contractOnly, 'mcp_plugin_binding'), true,
    'a contract-only provider can advertise MCP plugin binding without legacy runtime_provider');
  assert.equal(supportsRuntimeProviderFeature({
    ...contractOnly,
    runtime_contract: { ...contractOnly.runtime_contract, capabilities: { prompt: true } },
  }, 'mcp_plugin_binding'), false, 'an omitted capability must remain unsupported');
});

test('a null contract falls back to legacy entrypoint option metadata', () => {
  const agent = { id: 'legacy-agent', type: 'generic', capabilities: { acp: 'supported' } };
  const runtime = {
    agent_id: agent.id,
    runtime_provider: null,
    runtime_contract: null,
    entrypoints: { acp: { available: true, controls: { model: 'run_options', effort: 'run_options' } } },
  };
  assert.equal(runtimeOptionsSource(runtime, agent), 'run_options');
  assert.equal(supportsSessionOptions(agent, runtime), false);
  assert.equal(supportsSessionOptionCategory(runtime, 'model', agent), true);
  assert.equal(supportsSessionOptionCategory(runtime, 'model', agent, 'session'), false);

  const undisclosedConnector = { ...runtime, entrypoints: { acp: { available: true } } };
  assert.equal(runtimeOptionsSource(undisclosedConnector, agent), 'session_options');
  assert.equal(supportsSessionOptions(agent, undisclosedConnector), true);
  const olderCustomAgent = { ...agent, type: 'custom-plugin' };
  assert.equal(supportsRunOptionsCatalog(undisclosedConnector, olderCustomAgent), true,
    'older provider-less runtimes retain the legacy catalog lookup');
  assert.equal(supportsRunOptionsCatalog(undefined, olderCustomAgent), true,
    'a missing runtime record retains the legacy catalog lookup');

  const explicitSessionProvider = {
    agent_id: agent.id,
    runtime_contract: null,
    runtime_provider: {
      id: 'legacy-session-provider', kind: 'agent', registered: true, execution: 'native',
      options_source: 'session_options',
      availability: { command: 'resolved', command_available: true, login: 'unknown' },
      capabilities: { prompt: true, model_options: true, thought_level_options: false },
    },
    entrypoints: { acp: { available: true } },
  };
  assert.equal(runtimeOptionsSource(explicitSessionProvider, agent), 'session_options');
  assert.equal(supportsSessionOptionCategory(explicitSessionProvider, 'model', agent), false);
  assert.equal(supportsSessionOptionCategory(explicitSessionProvider, 'model', agent, 'session'), true);
});

test('missing or null provider records preserve legacy ACP and WorkBuddy compatibility', () => {
  const legacy = { agent_id: main.id, entrypoints: { acp: { available: true } } };
  const explicitNull = { ...legacy, runtime_provider: null };
  assert.equal(supportsCueMeshConversation(main, legacy), true);
  assert.equal(supportsCueMeshConversation(main, explicitNull), true);
  assert.equal(preferredChatAgent([main], null, [explicitNull]), main);

  const local = { id: 'workbuddy-local', type: 'workbuddy', capabilities: { acp: 'supported' } };
  assert.equal(supportsCueMeshConversation(local, {
    agent_id: local.id, entrypoints: { acp: { transport: 'workbuddy-local-assistant', available: true } },
  }), false);
});

test('keeps the WorkBuddy local submit-only connector out of CueMesh chat and main-agent selection', () => {
  const local = { id: 'workbuddy-local', type: 'workbuddy', capabilities: { acp: 'supported', sessions: 'supported' } };
  const runtime = { transport: 'workbuddy-local-assistant', available: true };
  const runtimes = [
    { agent_id: local.id, entrypoints: { acp: runtime } },
    { agent_id: main.id, entrypoints: { acp: { available: true } } },
  ];
  assert.equal(isWorkBuddyLocalRuntime(runtime), true);
  assert.equal(supportsAgentChat(local), true);
  assert.equal(supportsCueMeshConversation(local, withEntrypoint(local, runtime)), false);
  assert.equal(supportsSessionOptions(local, withEntrypoint(local, runtime)), false);
  assert.equal(preferredChatAgent([local, main], local.id, runtimes), main);
});

test('routes Codex, Claude, and CodeBuddy controls by runtime capability', () => {
  const plugin = { id: 'plugin', type: 'custom-plugin', capabilities: { acp: 'supported' } };
  assert.equal(supportsSessionOptions(plugin, withEntrypoint(plugin, { controls: { model: 'session_discovery' } })), true);
  assert.equal(supportsSessionOptions(plugin, withEntrypoint(plugin, { controls: { effort: 'session_options' } })), true);
  assert.equal(supportsSessionOptions({ ...plugin, type: 'generic' }, withEntrypoint(plugin, { controls: { model: 'run_options' } })), false);
  assert.equal(supportsSessionOptions({ ...plugin, type: 'generic' }, withEntrypoint(plugin, {})), true);
  assert.equal(supportsSessionOptions(plugin, withEntrypoint(plugin, {})), false);
  assert.equal(supportsSessionOptions({ ...plugin, type: 'generic' }, withEntrypoint(plugin, {
    available: true, controls: { model: 'session_options', effort: 'session_options' },
  })), true);
  assert.equal(supportsSessionOptions({ ...plugin, type: 'claude' }, withEntrypoint(plugin, {
    available: true, controls: { model: 'run_options', effort: 'run_options' },
  })), false);
  assert.equal(supportsSessionOptions({ ...plugin, type: 'workbuddy' }, withEntrypoint(plugin, {
    available: true, controls: { model: 'session_discovery', effort: 'session_discovery' },
  })), true);
  assert.equal(supportsSessionOptions({ ...plugin, type: 'generic' }, withEntrypoint(plugin, {
    available: false, controls: { model: 'session_options' },
  })), false);
  assert.equal(supportsSessionOptions(plugin, withEntrypoint(plugin, { transport: 'workbuddy-enterprise-acp', controls: { model: 'session_options' } })), false);
  assert.equal(supportsSessionOptions({ ...plugin, capabilities: { acp: 'unsupported' } }, withEntrypoint(plugin, { controls: { model: 'session_options' } })), false);
});

test('provider option flags gate model and thought-level controls explicitly', () => {
  const providerAgent = { id: 'provider-agent', capabilities: { acp: 'supported' } };
  const providerRuntime = (capabilities) => ({
    agent_id: providerAgent.id,
    entrypoints: { acp: { available: true, controls: { model: 'session_options', effort: 'session_options' } } },
    runtime_provider: {
      id: 'provider', kind: 'agent', registered: true, execution: 'native',
      availability: { command: 'resolved', command_available: true, login: 'unknown' },
      capabilities,
    },
  });

  const modelOnly = providerRuntime({ prompt: true, model_options: true, thought_level_options: false });
  assert.equal(supportsSessionOptions(providerAgent, modelOnly), true);
  assert.equal(supportsSessionOptionCategory(modelOnly, 'model', providerAgent, 'session'), true);
  assert.equal(supportsSessionOptionCategory(modelOnly, 'thought_level', providerAgent, 'session'), false);

  for (const capabilities of [
    { prompt: true },
    { prompt: true, model_options: false, thought_level_options: false },
    { prompt: false, model_options: true, thought_level_options: true },
  ]) {
    const runtime = providerRuntime(capabilities);
    assert.equal(supportsSessionOptions(providerAgent, runtime), false);
    assert.equal(supportsSessionOptionCategory(runtime, 'model', providerAgent), false);
    assert.equal(supportsSessionOptionCategory(runtime, 'thought_level', providerAgent), false);
  }
});

test('local ACP session discovery enables real session options without exposing a static catalog', () => {
  const localAcp = { id: 'local-acp', type: 'workbuddy', capabilities: { acp: 'supported' } };
  const runtime = {
    agent_id: localAcp.id,
    entrypoints: { acp: { available: true, controls: { model: 'session_discovery', effort: 'session_discovery' } } },
    runtime_provider: {
      id: 'local-acp', kind: 'agent', registered: true, execution: 'native', options_source: 'session_discovery',
      availability: { command: 'resolved', command_available: true, login: 'unknown' },
      capabilities: { prompt: true, model_options: false, thought_level_options: false },
    },
  };

  assert.equal(supportsCueMeshConversation(localAcp, runtime), true);
  assert.equal(preferredChatAgent([localAcp], localAcp.id, [runtime]), localAcp);
  assert.equal(supportsSessionOptionDiscovery(runtime, localAcp), true);
  assert.equal(supportsSessionOptions(localAcp, runtime), true,
    'discovery can create a session even when the static option capabilities are false');
  assert.equal(supportsSessionOptionCategory(runtime, 'model', localAcp), false,
    'the static catalog remains hidden without an explicit model capability');
  assert.equal(supportsSessionOptionCategory(runtime, 'thought_level', localAcp), false,
    'the static catalog remains hidden without an explicit thought-level capability');
  assert.equal(supportsSessionOptionCategory(runtime, 'model', localAcp, 'session'), true);
  assert.equal(supportsSessionOptionCategory(runtime, 'thought_level', localAcp, 'session'), true);
  assert.equal(supportsSessionOptionCategory(runtime, 'temperature', localAcp, 'session'), false,
    'only model and thought-level options returned by the session may be rendered');

  const returnedOptions = [{ category: 'model' }, { category: 'thought_level' }];
  assert.deepEqual(returnedOptions.filter(({ category }) =>
    supportsSessionOptionCategory(runtime, category, localAcp, 'session')), returnedOptions);

  const unavailable = { ...runtime, runtime_provider: {
    ...runtime.runtime_provider,
    availability: { command: 'not_found', command_available: false, login: 'unknown' },
  } };
  assert.equal(supportsSessionOptionDiscovery(unavailable, localAcp), false);
  assert.equal(supportsSessionOptions(localAcp, unavailable), false,
    'session discovery still depends on provider chat readiness');
});

test('undeclared provider option discovery stays conservative and preserves static capabilities', () => {
  const providerAgent = { id: 'provider-agent', capabilities: { acp: 'supported' } };
  const runtime = ({ optionsSource, capabilities }) => ({
    agent_id: providerAgent.id,
    entrypoints: { acp: { available: true } },
    runtime_provider: {
      id: 'provider', kind: 'agent', registered: true, execution: 'native',
      ...(optionsSource !== undefined ? { options_source: optionsSource } : {}),
      availability: { command: 'resolved', command_available: true, login: 'unknown' },
      capabilities,
    },
  });

  for (const optionsSource of [undefined, null, 'future_discovery']) {
    const undeclared = runtime({ optionsSource, capabilities: {
      prompt: true, model_options: false, thought_level_options: false,
    } });
    assert.equal(supportsSessionOptionDiscovery(undeclared, providerAgent), false);
    assert.equal(supportsSessionOptions(providerAgent, undeclared), false);
    assert.equal(supportsSessionOptionCategory(undeclared, 'model', providerAgent, 'session'), false);
    assert.equal(supportsSessionOptionCategory(undeclared, 'thought_level', providerAgent, 'session'), false);
  }

  const staticModel = runtime({ capabilities: {
    prompt: true, model_options: true, thought_level_options: false,
  } });
  assert.equal(supportsSessionOptionDiscovery(staticModel, providerAgent), false);
  assert.equal(supportsSessionOptions(providerAgent, staticModel), true);
  assert.equal(supportsSessionOptionCategory(staticModel, 'model', providerAgent, 'session'), true);
  assert.equal(supportsSessionOptionCategory(staticModel, 'thought_level', providerAgent, 'session'), false);
});

test('runtime contract options sources select the matching configuration surface', () => {
  const agent = { id: 'options-agent', type: 'generic', capabilities: { acp: 'supported' } };
  const contractRuntime = (optionsSource, capabilities = {
    prompt: true, model_options: true, thought_level_options: true,
  }) => ({
    agent_id: agent.id,
    entrypoints: { acp: { available: false, controls: { model: 'run_options', effort: 'run_options' } } },
    runtime_contract: {
      id: 'options-contract', kind: 'agent', registered: true, execution: 'native', options_source: optionsSource,
      availability: { command: 'resolved', command_available: true, login: 'unknown' },
      capabilities,
    },
  });

  const runOptions = contractRuntime('run_options');
  assert.equal(runtimeOptionsSource(runOptions, agent), 'run_options');
  assert.equal(supportsCueMeshConversation(agent, runOptions), true,
    'contract availability takes precedence over stale entrypoint availability');
  assert.equal(supportsSessionOptions(agent, runOptions), false);
  assert.equal(supportsSessionOptionCategory(runOptions, 'model', agent), true);
  assert.equal(supportsSessionOptionCategory(runOptions, 'thought_level', agent, 'catalog'), true);
  assert.equal(supportsSessionOptionCategory(runOptions, 'model', agent, 'session'), false);

  const sessionOptions = contractRuntime('session_options');
  assert.equal(runtimeOptionsSource(sessionOptions, agent), 'session_options');
  assert.equal(supportsSessionOptions(agent, sessionOptions), true);
  assert.equal(supportsSessionOptionCategory(sessionOptions, 'model', agent), false);
  assert.equal(supportsSessionOptionCategory(sessionOptions, 'model', agent, 'session'), true);
  assert.equal(supportsSessionOptionCategory(sessionOptions, 'thought_level', agent, 'session'), true);

  const discovery = contractRuntime('session_discovery', {
    prompt: true, model_options: false, thought_level_options: false,
  });
  assert.equal(runtimeOptionsSource(discovery, agent), 'session_discovery');
  assert.equal(supportsSessionOptionDiscovery(discovery, agent), true);
  assert.equal(supportsSessionOptions(agent, discovery), true);
  assert.equal(supportsSessionOptionCategory(discovery, 'model', agent), false,
    'static options remain hidden during session discovery');
  assert.equal(supportsSessionOptionCategory(discovery, 'model', agent, 'session'), true);
  assert.equal(supportsSessionOptionCategory(discovery, 'thought_level', agent, 'session'), true);

  const unsupported = contractRuntime('session_options', {
    prompt: true, model_options: false, thought_level_options: false,
  });
  assert.equal(supportsSessionOptions(agent, unsupported), false);
  assert.equal(supportsSessionOptionCategory(unsupported, 'model', agent), false);
  assert.equal(supportsSessionOptionCategory(unsupported, 'thought_level', agent, 'session'), false);

  const unknownSource = contractRuntime('future_options', {
    prompt: true, model_options: true, thought_level_options: true,
  });
  assert.equal(runtimeOptionsSource(unknownSource, agent), undefined);
  assert.equal(supportsSessionOptions(agent, unknownSource), false);
  assert.equal(supportsSessionOptionCategory(unknownSource, 'model', agent, 'session'), false);
});

test('makes DCC-specific drafts with a separate verification step for each setup action', () => {
  const app = { id: 'nuke', app_name: 'Nuke', version: '17.0' };
  for (const [action, expected] of [
    ['software', /dccmcp discover.+再次检测/],
    ['bridge', /dccmcp install.+dccmcp verify/],
    ['instance', /dccmcp start-instance.+实例 ID 和就绪状态/],
  ]) {
    const draft = dccSetupPrompt(action, app);
    assert.match(draft, /Nuke（DCC ID：nuke）/);
    assert.match(draft, expected);
    assert.equal(draft.includes(app.version), action !== 'software');
  }
});

test('reads only editable profile fields from a valid main-agent proposal', () => {
  const profile = { name: 'Maya Agent', description: 'Scene work', instructions: 'Confirm Maya instance.', command: 'untrusted' };
  const content = ['配置草案', '```cuemesh-agent', JSON.stringify(profile), '```', ''].join('\r\n');
  assert.deepEqual(readAgentProposal(content), {
    name: 'Maya Agent', description: 'Scene work', instructions: 'Confirm Maya instance.',
  });
  assert.equal(readAgentProposal('```cuemesh-agent\n{"name":"Invalid"}\n```'), undefined);
});

test('resolves a delegated task only against the current specialist roster', () => {
  const content = '```cuemesh-handoff\n{"agent_id":"maya-specialist","task":" Check the scene. "}\n```';
  assert.deepEqual(readHandoff(content, [maya]), { specialist: maya, task: 'Check the scene.' });
  assert.equal(readHandoff(content, [main]), undefined);
  assert.equal(readHandoff(content.replace('Check the scene.', ''), [maya]), undefined);
});

test('accepts an editable instruction-only Skill and rejects unsafe folder names', () => {
  const proposal = { name: 'maya-scene-check', description: 'Inspect Maya scenes.', instructions: '# Procedure\nRead the scene.' };
  const content = '草稿\n```cuemesh-skill\n' + JSON.stringify({ ...proposal, path: '../elsewhere' }) + '\n```';
  assert.deepEqual(readSkillDraft(content), proposal);
  assert.equal(readSkillDraft(content.replace(proposal.name, '../elsewhere')), undefined);
  assert.equal(validSkillDraft({ ...proposal, name: 'lpt1' }), false);
  assert.equal(validSkillDraft({ ...proposal, description: '' }), false);
});
