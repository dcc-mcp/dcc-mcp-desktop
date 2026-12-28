import { describe, expect, it } from 'vitest';
import type { DetectedAgent } from '../types/agent';
import type { CueMeshAgentProfile, CueMeshRuntimeEntry } from '../types/workbench';
import { assistantReadiness, readInventory, startupAgents } from './assistantReadiness';

const agent = (id: string): CueMeshAgentProfile => ({
  id, name: id, provider: null, avatar: null, instructions: '', description: '', model: null,
  can_chat: true, available: true,
});
const local = (id: string, transport = 'command'): CueMeshRuntimeEntry => ({
  agent_id: id,
  entrypoints: { acp: { configured: true, available: true, transport } },
});
const environment = {
  online: true, agents: [agent('codex'), agent('workbuddy'), agent('magpie')],
  runtimes: [local('codex'), local('workbuddy'), local('magpie', 'model-api')],
  detected: [] as DetectedAgent[],
  inventory: readInventory({ local_discovery: { runtimes:
    ['codex', 'workbuddy'].map(id => ({ id, availability: 'available' })) } }),
};
describe('assistant discovery', () => {
  it.each(['agy', 'antigravity', 'AGY.EXE', 'Antigravity.cmd'])(
    'recognizes %s as installation evidence only, independently from chat admission', id => {
      const detected: DetectedAgent = {
        id, display_name: 'Google Antigravity', version: 'not detected', installed: false,
        connected: false, config_path: null, supported_ingress: [], detected_from: ['local executable'],
      };
      const base = { online: true, agents: [agent('antigravity')], runtimes: [local('antigravity')] };
      const localOnly = assistantReadiness({ ...base, detected: [detected] });
      expect(localOnly.status('antigravity')).toBe('needs_verification');
      expect(localOnly.choices).toHaveLength(0);
      const reported = assistantReadiness({ ...base, detected: [], inventory: readInventory({ installed_commands: [{ id }] }) });
      expect(reported.status('antigravity')).toBe('needs_verification');
      expect(reported.choices).toHaveLength(0);
      const withoutRuntime = assistantReadiness({ ...base, runtimes: [], detected: [detected], online: false });
      expect(withoutRuntime.status('antigravity')).toBe('offline');
      expect(withoutRuntime.choices).toHaveLength(0);
    },
  );

  it('requires a matching Antigravity probe and a configured current command, never Gemini or a display label', () => {
    const base = { agents: [agent('antigravity')], runtimes: [local('antigravity')], detected: [], online: true };
    const probe = (id: string, availability = 'available') => ({ id, availability });
    const view = (...runtimes: ReturnType<typeof probe>[]) => assistantReadiness({
      ...base, inventory: readInventory({ local_discovery: { runtimes } }),
    });
    for (const id of ['agy', 'antigravity']) {
      expect(view(probe(id)).choices.map(choice => choice.agent.id)).toEqual(['antigravity']);
      expect(view(probe(id, 'needs_login')).choices).toHaveLength(0);
    }
    for (const id of ['gemini', 'gemini-cli', 'Google Antigravity', 'agy.exe', '/usr/bin/agy', 'agy-preview']) {
      expect(view(probe(id)).choices).toHaveLength(0);
    }
    for (const rows of [[probe('agy'), probe('antigravity', 'needs_login')], [probe('antigravity'), probe('agy', 'missing')]]) {
      expect(view(...rows).choices).toHaveLength(0);
    }
    expect(assistantReadiness({ ...base, runtimes: [],
      inventory: readInventory({ local_discovery: { runtimes: [probe('agy')] } }),
    }).choices).toHaveLength(0);
  });

  it('maps the DeepSeek probe command to its platform', () => {
    const view = assistantReadiness({ ...environment,
      agents: [agent('deepseek')], runtimes: [local('deepseek')],
      inventory: readInventory({ local_discovery: { runtimes: [{ id: 'dsh', availability: 'available' }] } }),
    });
    expect(view.status('deepseek')).toBe('available');
    expect(view.choices.map(choice => choice.platform)).toEqual(['deepseek']);
  });
  it.each(['voxy-lead', 'dcc-main'])('verifies %s using its actual runtime protocol', id => {
    for (const [protocol, platform] of [['codex-app-server', 'codex'], ['claude-cli', 'claude-code']]) {
      const runtime = local(id);
      runtime.entrypoints!.acp.protocol = protocol;
      const env = { ...environment, agents: [agent(id)], runtimes: [runtime],
        inventory: readInventory({ local_discovery: { runtimes: [{ id: platform, availability: 'available' }] } }),
      };
      expect(assistantReadiness(env).choices.map(choice => choice.platform)).toEqual([platform]);
      for (const availability of ['needs_login', 'checking', 'missing']) {
        expect(assistantReadiness({ ...env,
          inventory: readInventory({ local_discovery: { runtimes: [{ id: platform, availability }] } }),
        }).choices).toEqual([]);
      }
      expect(assistantReadiness({ ...env, inventory: undefined }).choices).toEqual([]);
      runtime.entrypoints!.acp.protocol = 'unrecognized';
      expect(assistantReadiness(env).choices).toEqual([]);
    }
  });
  it('keeps an empty environment and an offline service separate', () => {
    const empty = { online: true, agents: [], runtimes: [], detected: [] };
    expect(assistantReadiness(empty).status('workbuddy')).toBe('missing');
    expect(assistantReadiness(empty).choices).toEqual([]);
    expect(assistantReadiness(empty).status('cuemesh')).toBe('needs_configuration');
    const down = assistantReadiness({ ...environment, online: false });
    expect(down.status('cuemesh')).toBe('offline');
    expect(down.choices).toEqual([]);
    expect(assistantReadiness(environment).choices).toHaveLength(3);
  });
  it.each(['workbuddy', 'codebuddy', 'codebuddy-code', 'workbuddy-code'])('recognizes %s exactly and recommends it without changing other agents', id => {
    const inventory = readInventory({ local_discovery: { runtimes: [
      { id: 'codex', availability: 'available' }, { id, availability: 'available' },
    ] } });
    const view = assistantReadiness({ ...environment, inventory });
    expect(view.recommendation?.agent.id).toBe('workbuddy');
    expect(view.choices.map(item => item.agent.id)).toEqual(['codex', 'workbuddy', 'magpie']);
  });
  it('keeps preferences for a different lead and active session', () => {
    const preferred = { leadAgentId: 'magpie', activeAgentId: 'codex' };
    expect(startupAgents(environment.agents, preferred)).toEqual({ lead: 'magpie', active: 'codex' });
    expect(assistantReadiness({ ...environment, preferredId: 'codex' }).recommendation?.agent.id).toBe('codex');
    expect(assistantReadiness({ ...environment, preferredId: 'absent' }).recommendation).toBeUndefined();
  });
  it.each(['needs_login', 'checking', 'unavailable', 'missing', 'needs_verification'])('respects a %s result even when a stale entrypoint is available', availability => {
    const inventory = readInventory({ local_discovery: { runtimes: [{ id: 'workbuddy', availability }] } });
    const view = assistantReadiness({ ...environment, inventory });
    expect(view.status('workbuddy')).toBe(availability);
    expect(view.hasLocal).toBe(false);
    expect(view.recommendation?.agent.id).toBe('magpie');
  });
  it('rejects config markers, blocked commands, deceptive names and unverifiable transports', () => {
    const detected: DetectedAgent = {
      id: 'workbuddy', display_name: 'WorkBuddy', version: 'config detected', installed: true,
      connected: true, config_path: null, supported_ingress: [],
    };
    const env = { ...environment, inventory: undefined, detected: [detected] };
    expect(assistantReadiness(env).status('workbuddy')).toBe('needs_configuration');
    detected.detected_from = ['not_executable'];
    expect(assistantReadiness(env).status('workbuddy')).toBe('not_executable');
    const other = assistantReadiness({ ...env,
      agents: [{ ...agent('other'), name: 'Codex WorkBuddy', provider: 'openai' }],
      runtimes: [local('other', 'workbuddy-local-assistant')] });
    expect(other.choices).toEqual([]);
    expect(other.status('codex')).toBe('missing');
  });
  it('excludes disabled chat, pending admissions and unconfigured endpoints', () => {
    const view = assistantReadiness({ ...environment,
      agents: [{ ...agent('codex'), can_chat: false }, { ...agent('workbuddy'), available_pending: true }, agent('magpie')],
      runtimes: [local('codex'), local('workbuddy'), { agent_id: 'magpie', entrypoints: {
        model: { configured: false, available: true, transport: 'model-api' },
      } }],
    });
    expect(view.choices).toEqual([]);
  });
  it('discards unrecognized states, paths, diagnostic text, and credentials', () => {
    const row = { id: 'workbuddy', availability: 'needs_login', private: 'redacted-by-contract' };
    expect(readInventory({ local_discovery: { runtimes: [row, { id: 12, availability: 'available' }] } }).probes)
      .toEqual([{ id: 'workbuddy', availability: 'needs_login' }]);
  });
  it('recognizes managed and preferred executables without a native PATH binary', () => {
    const managedCodex: DetectedAgent = {
      id: 'codex', display_name: 'Codex', version: 'VX managed', installed: true,
      connected: false, config_path: null, supported_ingress: ['cli'],
      executable: null, managed_executable: 'C:\\Dcc Buddy\\managed\\codex.exe',
    };
    const preferredClaude: DetectedAgent = {
      id: 'claude-code', display_name: 'Claude Code', version: 'VX managed', installed: true,
      connected: false, config_path: null, supported_ingress: ['cli'],
      executable: null, preferred_executable: 'C:\\Dcc Buddy\\managed\\claude.exe',
    };
    const env = { ...environment, inventory: undefined, detected: [managedCodex, preferredClaude] };
    expect(assistantReadiness(env).status('codex')).toBe('needs_verification');
    expect(assistantReadiness(env).status('claude-code')).toBe('needs_verification');
    expect(assistantReadiness({ ...env, online: false }).status('codex')).toBe('offline');
    expect(assistantReadiness({ ...env, online: false }).status('claude-code')).toBe('offline');
  });
});
