import { describe, expect, it } from 'vitest';
import type { Agent, AgentRuntime, RuntimeEntrypoint, RuntimeProvider } from './client';
import {
  dccSetupPrompt, delegateDraft, hasRuntimeProvider, isRemoteRuntimeProvider, isWorkBuddyLocalRuntime,
  preferredChatAgent, readAgentProposal, readHandoff, readSkillDraft, runtimeOptionsSource,
  runtimeProviderSupportsChat, supportsAgentChat, supportsCueMeshConversation, supportsRunOptionsCatalog,
  supportsRuntimeProviderFeature, supportsSessionOptionCategory, supportsSessionOptionDiscovery,
  supportsSessionOptions, validSkillDraft, type SessionOptionCategory,
} from './chatRequests';

const agent: Agent = {
  id: 'reviewer', type: 'generic', name: 'Reviewer', description: 'Checks meshes', instructions: 'Private settings',
  avatar: null, model: null, provider: null, capabilities: { acp: 'supported' },
};
const workBuddy = { ...agent, type: 'workbuddy' };
const provider: RuntimeProvider = {
  id: 'engine', kind: 'agent', registered: true, capabilities: { prompt: true },
};

function legacy(acp?: RuntimeEntrypoint): AgentRuntime {
  return { agent_id: agent.id, entrypoints: acp ? { acp } : {} };
}

function contract(changes: Partial<RuntimeProvider> = {}): AgentRuntime {
  return { ...legacy({ available: true }), runtime_contract: { ...provider, ...changes } };
}

describe('chat admission and effective capabilities', () => {
  it('respects explicit admission separately from ACP and session discovery', () => {
    const sessions = { ...agent, capabilities: { acp: 'unsupported', sessions: 'supported' } };
    expect(supportsAgentChat()).toBe(false);
    expect(supportsAgentChat(sessions)).toBe(false);
    expect(supportsAgentChat({ ...sessions, type: 'monica' })).toBe(true);
    expect(supportsAgentChat({ ...sessions, can_chat: true })).toBe(true);
    expect(supportsAgentChat({ ...agent, can_chat: false })).toBe(false);
    expect(supportsCueMeshConversation({ ...agent, can_chat: false }, contract())).toBe(false);
    expect(supportsCueMeshConversation(undefined, contract())).toBe(false);
    expect(runtimeProviderSupportsChat(contract())).toBe(false);
    expect(runtimeProviderSupportsChat(legacy(), agent)).toBeUndefined();
  });

  it('uses explicit provider registration, prompt and approval capabilities', () => {
    expect(hasRuntimeProvider(legacy())).toBe(false);
    expect(hasRuntimeProvider(contract())).toBe(true);
    expect(supportsCueMeshConversation(agent, contract({ registered: false }))).toBe(false);
    expect(supportsCueMeshConversation(agent, contract({ capabilities: { prompt: false } }))).toBe(false);
    const approvals = contract({ capabilities: { prompt: true, runtime_approvals: true } });
    expect(supportsRuntimeProviderFeature(approvals, 'runtime_approvals')).toBe(true);
    expect(supportsRuntimeProviderFeature(approvals, 'mcp_plugin_binding')).toBe(false);
    expect(supportsRuntimeProviderFeature(undefined, 'runtime_approvals')).toBe(false);
    const unknown = contract({ execution: 'future' as RuntimeProvider['execution'] });
    expect(supportsCueMeshConversation(agent, unknown)).toBe(false);
  });

  it('never revives a denied remote contract through native discovery or legacy approval flags', () => {
    const runtime: AgentRuntime = {
      ...contract({ execution: 'remote', availability: { configured: true, can_submit: false },
        options_source: 'session_discovery' }),
      runtime_provider: {
        ...provider, execution: 'native', availability: { command_available: true },
        capabilities: { prompt: true, runtime_approvals: true, dcc_context: true },
      },
    };
    expect(isRemoteRuntimeProvider(runtime)).toBe(true);
    expect(supportsCueMeshConversation(agent, runtime)).toBe(false);
    expect(preferredChatAgent([agent], agent.id, [runtime])).toBeUndefined();
    expect(supportsSessionOptionDiscovery(runtime, agent)).toBe(false);
    expect(supportsRuntimeProviderFeature(runtime, 'runtime_approvals')).toBe(false);
    expect(supportsRuntimeProviderFeature(runtime, 'dcc_context')).toBe(false);
  });

  it('requires both configuration and submission rights on a remote provider', () => {
    const remote = (availability?: RuntimeProvider['availability']) => contract({ execution: 'remote', availability });
    expect(isRemoteRuntimeProvider(remote())).toBe(true);
    expect(isRemoteRuntimeProvider(legacy())).toBe(false);
    expect(supportsCueMeshConversation(agent, remote())).toBe(false);
    expect(supportsCueMeshConversation(agent, remote({ configured: true, can_submit: false }))).toBe(false);
    expect(supportsCueMeshConversation(agent, remote({ can_submit: true }))).toBe(false);
    expect(supportsCueMeshConversation(agent, remote({ configured: true, can_submit: true }))).toBe(true);
  });

  it.each([
    [{ command_available: false, can_submit: true }, false],
    [{ command_available: true, can_submit: false }, false],
    [{ command_available: true }, true],
    [{ can_submit: true }, true],
    [null, false],
  ])('uses native readiness %j over a stale available entrypoint', (availability, expected) => {
    expect(supportsCueMeshConversation(agent, contract({ execution: 'native', availability }))).toBe(expected);
  });

  it('uses entrypoint readiness only for a native provider without a current contract', () => {
    const runtime_provider: RuntimeProvider = { ...provider, execution: 'native' };
    const native = (available?: boolean) => ({ ...legacy({ available }), runtime_provider });
    expect(runtimeProviderSupportsChat(native(true), agent)).toBe(true);
    expect(runtimeProviderSupportsChat(native(false), agent)).toBe(false);
    expect(runtimeProviderSupportsChat(native(), agent)).toBe(false);
    expect(runtimeProviderSupportsChat({ ...legacy(), runtime_provider }, agent)).toBe(false);
  });

  it('does not route chat to unconfigured or local-only WorkBuddy transports', () => {
    const local = { transport: 'workbuddy-local-assistant', available: true };
    const http = { transport: 'workbuddy-http-acp' };
    const enterprise = { transport: 'workbuddy-enterprise-acp' };
    expect(isWorkBuddyLocalRuntime(local)).toBe(true);
    expect(supportsCueMeshConversation(workBuddy)).toBe(false);
    expect(supportsCueMeshConversation(workBuddy, legacy({ available: false }))).toBe(false);
    expect(supportsCueMeshConversation(workBuddy, legacy(local))).toBe(false);
    expect(supportsCueMeshConversation(workBuddy, legacy(enterprise))).toBe(false);
    expect(supportsCueMeshConversation(workBuddy, { ...legacy(http), runtime_contract: provider })).toBe(false);
    expect(supportsCueMeshConversation(workBuddy, legacy({ ...http, available: true }))).toBe(true);
    expect(supportsCueMeshConversation(workBuddy, { ...legacy(), runtime_contract: provider })).toBe(true);
  });

  it('keeps a valid preference and otherwise ranks a ready agent over pending and offline agents', () => {
    const offline = { ...agent, id: 'offline', available: false };
    const pending = { ...offline, id: 'pending', available_pending: true };
    const blocked = { ...agent, id: 'blocked', can_chat: false };
    const agents = [offline, pending, blocked, agent];
    expect(preferredChatAgent(agents, pending.id)).toBe(pending);
    const ready = contract({ execution: 'native', availability: { command_available: true } });
    expect(preferredChatAgent(agents, blocked.id, [ready])).toBe(agent);
    expect(preferredChatAgent(agents, blocked.id, [contract()])).toBe(agent);
    expect(preferredChatAgent([offline, pending])).toBe(pending);
    expect(preferredChatAgent([offline])).toBe(offline);
    expect(preferredChatAgent([blocked])).toBeUndefined();
    expect(preferredChatAgent([agent], null, [legacy({ available: true })])).toBe(agent);
  });
});

describe('model and effort controls', () => {
  it('keeps session discovery and run catalogs separate and blocks unavailable runtimes', () => {
    const discovery = contract({ options_source: 'session_discovery' });
    expect(supportsSessionOptionDiscovery(discovery, agent)).toBe(true);
    expect(supportsSessionOptions(agent, discovery)).toBe(true);
    expect(supportsSessionOptionCategory(discovery, 'model', agent, 'session')).toBe(true);
    expect(supportsSessionOptionCategory(discovery, 'model', agent)).toBe(false);
    expect(supportsRunOptionsCatalog(discovery, agent)).toBe(false);
    const unavailable = contract({ options_source: 'session_discovery', registered: false });
    expect(supportsSessionOptionDiscovery(unavailable, agent)).toBe(false);
    expect(supportsSessionOptions(agent, unavailable)).toBe(false);
    expect(supportsSessionOptionCategory(unavailable, 'model', agent, 'session')).toBe(false);
  });

  it('only exposes advertised categories on the declared source and excludes permission mode', () => {
    const catalog = contract({ options_source: 'run_options', capabilities: { prompt: true, model_options: true } });
    expect(supportsRunOptionsCatalog(catalog, agent)).toBe(true);
    expect(supportsSessionOptions(agent, catalog)).toBe(false);
    expect(supportsSessionOptionCategory(catalog, 'model', agent)).toBe(true);
    expect(supportsSessionOptionCategory(catalog, 'thought_level', agent)).toBe(false);
    expect(supportsSessionOptionCategory(catalog, 'model', agent, 'session')).toBe(false);
    expect(supportsSessionOptionCategory(catalog, 'mode' as SessionOptionCategory, agent)).toBe(false);

    const session = contract({
      options_source: 'session_options', capabilities: { prompt: true, thought_level_options: true },
    });
    expect(supportsSessionOptions(agent, session)).toBe(true);
    expect(supportsSessionOptionCategory(session, 'thought_level', agent, 'session')).toBe(true);
    expect(supportsSessionOptionCategory(session, 'thought_level', agent)).toBe(false);
    expect(supportsSessionOptionCategory(session, 'model', agent, 'session')).toBe(false);
    expect(supportsSessionOptions(agent, contract({ options_source: 'session_options' }))).toBe(false);
    expect(supportsSessionOptionCategory(contract(), 'model', agent)).toBe(false);
  });

  it('infers legacy controls only for providers that omitted the options source', () => {
    const inferred = {
      ...legacy(), runtime_provider: { ...provider, capabilities: { prompt: true, model_options: true } },
    };
    expect(runtimeOptionsSource(inferred)).toBe('session_options');
    expect(supportsRunOptionsCatalog(inferred)).toBe(true);
    expect(supportsSessionOptions(agent, inferred)).toBe(true);
    expect(supportsSessionOptionCategory(inferred, 'model', agent)).toBe(true);
    expect(supportsSessionOptionCategory(inferred, 'model', agent, 'session')).toBe(true);
    const effortOnly = {
      ...legacy(), runtime_provider: { ...provider, capabilities: { prompt: true, thought_level_options: true } },
    };
    expect(supportsSessionOptionCategory(effortOnly, 'thought_level', agent)).toBe(true);
    expect(supportsSessionOptionCategory(effortOnly, 'model', agent)).toBe(false);
    const withoutOptions = { ...legacy(), runtime_provider: provider };
    expect(runtimeOptionsSource(withoutOptions)).toBeUndefined();
    expect(supportsRunOptionsCatalog(withoutOptions)).toBe(false);
    const declared = (options_source: RuntimeProvider['options_source']) => ({
      ...legacy(), runtime_provider: { ...inferred.runtime_provider, options_source },
    });
    expect(runtimeOptionsSource(declared('run_options'))).toBe('run_options');
    const unknown = declared('future' as RuntimeProvider['options_source']);
    expect(runtimeOptionsSource(unknown)).toBeUndefined();
    expect(supportsRunOptionsCatalog(unknown)).toBe(false);
    expect(runtimeOptionsSource({ ...inferred, runtime_contract: provider })).toBeUndefined();
  });

  it('resolves legacy control precedence and selects the correct agent entrypoint', () => {
    const mixed = legacy({ controls: { model: 'run_options', effort: 'session_discovery' } });
    const runtime = {
      ...mixed, entrypoints: { ...mixed.entrypoints, monica: { controls: { model: 'session_options' } } },
    };
    expect(runtimeOptionsSource(runtime, agent)).toBe('session_discovery');
    expect(runtimeOptionsSource(runtime, { ...agent, type: 'monica' })).toBe('session_options');
    expect(supportsSessionOptionCategory(runtime, 'model', agent, 'session')).toBe(true);
    expect(supportsSessionOptionCategory(runtime, 'model', agent)).toBe(false);
    expect(supportsSessionOptions(agent, runtime)).toBe(true);
    const catalog = legacy({ controls: { effort: 'run_options' } });
    expect(supportsSessionOptionCategory(catalog, 'thought_level', agent)).toBe(true);
    expect(supportsSessionOptions(agent, catalog)).toBe(false);
    expect(runtimeOptionsSource(legacy({ controls: {} }), agent)).toBeUndefined();
  });

  it('preserves unmanaged defaults without offering session options on unsupported transports', () => {
    expect(runtimeOptionsSource()).toBeUndefined();
    expect(runtimeOptionsSource(legacy(), agent)).toBe('session_options');
    expect(runtimeOptionsSource(legacy(), workBuddy)).toBe('session_options');
    expect(supportsRunOptionsCatalog(legacy())).toBe(true);
    expect(supportsSessionOptionCategory(legacy(), 'model', agent)).toBe(true);
    expect(supportsSessionOptions()).toBe(false);
    expect(supportsSessionOptions(agent)).toBe(true);
    expect(supportsSessionOptions(workBuddy)).toBe(true);
    expect(supportsSessionOptions({ ...agent, capabilities: { acp: 'unsupported' } })).toBe(false);
    expect(supportsSessionOptions(agent, legacy({ available: false }))).toBe(false);
    expect(supportsSessionOptions(workBuddy, legacy({ transport: 'workbuddy-local-assistant' }))).toBe(false);
    expect(supportsSessionOptions(workBuddy, legacy({ transport: 'workbuddy-enterprise-acp' }))).toBe(false);
  });
});

describe('reviewable chat drafts', () => {
  const block = (kind: string, value: unknown) =>
    ['Draft', '```cuemesh-' + kind, JSON.stringify(value), '```'].join('\r\n');
  const draft = { name: 'mesh-review', description: 'Inspect a mesh', instructions: 'Read the selection.' };

  it('keeps setup requests bound to the named host and only uses a detected version for existing installs', () => {
    const app = { id: 'blender', app_name: 'Blender', version: '4.5.1' };
    const software = dccSetupPrompt('software', app);
    expect(software).toContain('dccmcp discover');
    expect(software).not.toContain(app.version);
    const bridge = dccSetupPrompt('bridge', app);
    expect(bridge).toContain(app.app_name);
    expect(bridge).toContain(app.id);
    expect(bridge).toContain(app.version);
    expect(bridge).toMatch(/dccmcp install.*dccmcp verify/);
    const launch = dccSetupPrompt('instance', { ...app, version: 'not detected' });
    expect(launch).toContain('dccmcp start-instance');
    expect(launch).toContain('dcc-cua');
    expect(launch).not.toContain('not detected');
  });

  it('shares only public roster fields and accepts a trimmed task for a known recipient', () => {
    const { id, name, description } = agent;
    const { prompt } = delegateDraft([agent]);
    expect(prompt).toContain(JSON.stringify([{ id, name, description }]));
    expect(prompt).not.toContain(agent.instructions);
    const handoff = (agent_id: string, task: string) => readHandoff(block('handoff', { agent_id, task }), [agent]);
    expect(handoff(id, '  Inspect  ')).toEqual({ specialist: agent, task: 'Inspect' });
    expect(handoff('unknown', 'Inspect')).toBeUndefined();
    expect(handoff(id, ' ')).toBeUndefined();
    expect(readHandoff(block('agent', draft), [agent])).toBeUndefined();
  });

  it('keeps only valid profile fields from a bounded, typed JSON block', () => {
    expect(readAgentProposal(block('agent', { ...draft, name: ' mesh-review ', permissions: ['all'] }))).toEqual(draft);
    expect(readAgentProposal(block('agent', { ...draft, instructions: ' ' }))).toBeUndefined();
    expect(readAgentProposal(block('agent', { ...draft, description: 1 }))).toBeUndefined();
    expect(readAgentProposal(block('agent', { ...draft, instructions: 'x'.repeat(16_384) }))).toBeUndefined();
    expect(readAgentProposal(block('agent', [draft]))).toBeUndefined();
    expect(readAgentProposal('```cuemesh-agent\n{bad json}\n```')).toBeUndefined();
    expect(readAgentProposal(JSON.stringify(draft))).toBeUndefined();
  });

  it('enforces portable skill names and measures instructions in UTF-8 bytes', () => {
    expect(readSkillDraft(block('skill', { ...draft, instructions: ' Read the selection. ' }))).toEqual(draft);
    expect(readSkillDraft(block('skill', { ...draft, name: 'com1' }))).toBeUndefined();
    expect(readSkillDraft(block('skill', { ...draft, name: 'bad--name' }))).toBeUndefined();
    expect(readSkillDraft(block('skill', { ...draft, instructions: null }))).toBeUndefined();
    expect(readSkillDraft('plain text')).toBeUndefined();
    const limit = { name: 'a'.repeat(64), description: 'd'.repeat(1024), instructions: 'é'.repeat(32768) };
    expect(validSkillDraft(limit)).toBe(true);
    expect(validSkillDraft({ ...limit, name: limit.name + 'a' })).toBe(false);
    expect(validSkillDraft({ ...limit, description: limit.description + 'd' })).toBe(false);
    expect(validSkillDraft({ ...limit, instructions: limit.instructions + 'a' })).toBe(false);
  });
});
