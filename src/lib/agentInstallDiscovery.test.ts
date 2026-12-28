import { expect, it } from 'vitest';
import type { AgentInstallPlan, AgentInstallResult } from '../api/agentInstall';
import type { DetectedAgent } from '../types/agent';
import { buildAgentInstallTool, findDetectedAgent, installationRows, reconcileAgentInstallResults } from './agentInstallViewModel';

const plan: AgentInstallPlan = {
  id: 'codex', displayName: 'Codex', support: 'vx', officialUrl: '', vxTool: 'codex',
  displayCommand: 'vx install codex', scope: 'vx_managed', managedEntrypointAvailable: true, executionAllowed: true,
};
const agent = (id: string, patch: Partial<DetectedAgent> = {}): DetectedAgent => ({
  id, display_name: id, version: 'detected', installed: true, connected: false,
  config_path: null, supported_ingress: [], ...patch,
});
const failure: AgentInstallResult = {
  agentId: 'codex', status: 'failed', scope: 'vx_managed', command: null, verifiedByVx: false,
  currentProcessAvailable: false, managedEntrypointAvailable: false, exitCode: 1,
};

it.each([
  ['claude', 'claude-code'], ['gemini', 'gemini-cli'], ['cursor-agent', 'cursor'],
  ['codebuddy-code', 'codebuddy'], ['workbuddy-code', 'codebuddy'], ['copilot', 'github-copilot'],
  ['agy', 'antigravity'], ['qwen', 'qwen-code'], ['opencode', 'opencode'], ['openclaw', 'openclaw'],
])('uses exact command identity for %s without losing an installed alias to an empty row', (alias, id) => {
  const match = agent(alias, { executable: alias });
  const empty = agent(id, { installed: false, version: 'not detected' });
  expect(findDetectedAgent([empty, match], id)).toBe(match);
  expect(findDetectedAgent([match, empty], id)).toBe(match);
});

it.each(['AGY.exe', 'antigravity.cmd', 'agy', 'antigravity'])(
  'keeps a single honest Google Antigravity row for %s without creating an install recipe', id => {
    const detected = [
      agent('antigravity', { version: 'config detected', detected_from: ['config'], connected: true }),
      agent(id, { installed: false, detected_from: ['desktop app'] }),
      agent('gemini-cli', { display_name: 'Gemini CLI', executable: 'gemini' }),
    ];
    const tools = installationRows([], detected);
    expect(tools.map(item => [item.id, item.displayName])).toEqual([
      ['antigravity', 'Google Antigravity'], ['gemini-cli', 'Gemini CLI'],
    ]);
    const view = buildAgentInstallTool(tools[0], findDetectedAgent(detected, tools[0].id));
    expect(view).toMatchObject({ status: 'installed', evidence: 'application', configured: false });
    expect(view.capabilities).toMatchObject({ canCopyCommand: false, canInstall: false, canOpenOfficialDownload: false });
  },
);

it('never counts config-only Antigravity, an empty catalog record or a Gemini CLI as a detected Antigravity installation', () => {
  const cli = agent('gemini-cli', { executable: 'gemini' });
  const record = agent('antigravity', { version: 'config detected', detected_from: ['config'] });
  const incomplete = agent('agy', { version: 'not_installed', installed: true });
  const rows = installationRows([], [record, incomplete, cli]);
  const found = rows.filter(row => buildAgentInstallTool(row, findDetectedAgent([record, incomplete, cli], row.id)).status === 'installed');
  expect(found.map(row => row.id)).toEqual(['gemini-cli']);
});

it('does not merge the desktop client, generic names, or other runtimes with a CLI', () => {
  const unrelated = [agent('workbuddy'), agent('agent'), agent('claude-desktop'), agent('gemini-cli')];
  for (const id of ['codebuddy', 'cursor', 'claude-code', 'antigravity']) {
    expect(findDetectedAgent(unrelated, id)).toBeUndefined();
  }
});

it('hides installation actions and shows the native command without asserting login or chat readiness', () => {
  const view = buildAgentInstallTool(plan, agent('codex', { executable: 'codex.cmd', connected: true }));
  expect(view.status).toBe('installed');
  expect(view.command).toBe('codex.cmd');
  expect(view.installCommand).toBeUndefined();
  expect(view.capabilities).toMatchObject({ canInstall: false, canRetry: false, canCopyInstallCommand: false });
  expect(view.runtime?.options[0]).toMatchObject({ configuration: 'preserved', authentication: 'unknown' });
});

it('separates configuration residue and unavailable search paths from proven absence', () => {
  for (const item of [
    agent('codex', { version: 'config detected', detected_from: ['config'], config_path: 'fixture' }),
    agent('codex', { installed: false, detected_from: ['not_executable'] }),
    agent('codex', { installed: false, detected_from: ['limited search'] }),
  ]) {
    const view = buildAgentInstallTool(plan, item);
    expect(view.status).toBe('unavailable');
    expect(view.installCommand).toBeUndefined();
    expect(view.capabilities.canInstall).toBe(false);
  }
});

it('treats out-of-path evidence as detection only, without creating a launch or copy path', () => {
  const item = agent('codex', { installed: false, detected_from: ['local executable'] });
  const view = buildAgentInstallTool(plan, item, failure);
  expect(view.status).toBe('installed');
  expect(view.command).toBeUndefined();
  expect(view.installCommand).toBeUndefined();
  expect(view.capabilities.canCopyCommand).toBe(false);
  expect(item.executable).toBeUndefined();
  expect(reconcileAgentInstallResults({ codex: failure }, [item], [plan])).toEqual({});
});

it('does not mistake install support or a preferred command for an existing VX installation', () => {
  expect(buildAgentInstallTool(plan).status).toBe('installable');
  const preferred = agent('codex', { preferred_executable: 'codex' });
  const view = buildAgentInstallTool(plan, preferred);
  expect(view.runtime?.selectedSource).not.toBe('vx');
  expect(view.capabilities.canInstall).toBe(false);
});

it('prefers current managed evidence over stale failures and normalizes Windows path comparisons', () => {
  const managed = 'C:\\QA\\Tools\\codex.exe';
  const installed = { ...plan, managedExecutable: managed };
  const view = buildAgentInstallTool(installed, undefined, failure);
  expect(view).toMatchObject({ status: 'installed', command: managed });
  expect(view.installCommand).toBeUndefined();
  expect(reconcileAgentInstallResults({ codex: failure }, [], [installed])).toEqual({});
  expect(buildAgentInstallTool(installed, agent('codex', { executable: 'c:/qa/tools/CODEX.exe' })).status).toBe('installed');
});

it('does not conflate different case-sensitive native and managed commands', () => {
  const view = buildAgentInstallTool({ ...plan, managedExecutable: '/QA/codex' },
    agent('codex', { executable: '/qa/codex' }));
  expect(view.status).toBe('conflict');
  expect(view.command).toBe('/qa/codex');
  expect(view.installCommand).toBeUndefined();
});

it('keeps a verified managed Node command when a version-unknown native pair also exists', () => {
  const managedExecutable = 'C:\\QA\\node.exe';
  const view = buildAgentInstallTool({ ...plan, id: 'node', nativePrerequisiteDetected: true, managedExecutable });
  expect(view.command).toBe(managedExecutable);
  expect(view.evidence).toBe('managed');
  expect(view.capabilities.canInstall).toBe(false);
});

it('does not treat a stale preference as an installed tool or infer ownership of an arbitrary path', () => {
  const preferred = agent('codex', { installed: false, preferred_executable: 'old-choice' });
  const view = buildAgentInstallTool(plan, preferred);
  expect(view.status).toBe('unavailable');
  expect(view.command).toBeUndefined();
  const confirmed = agent('codex', { version: 'VX managed', preferred_executable: 'C:\\QA\\codex.exe' });
  expect(buildAgentInstallTool(plan, confirmed).runtime?.selectedSource).toBe('vx');
});

it('does not allow a late failure to enable execution for a blocked stock plan', () => {
  const view = buildAgentInstallTool({ ...plan, executionAllowed: false }, undefined, failure);
  expect(view.capabilities).toMatchObject({ canInstall: false, canRetry: false, canRecheck: true });
});

it('keeps desktop app evidence separate from a runnable CLI', () => {
  const official = { ...plan, id: 'workbuddy', support: 'official' as const, scope: 'official' as const,
    displayCommand: null, officialUrl: 'about:blank', executionAllowed: false };
  const view = buildAgentInstallTool(official, agent('workbuddy', { installed: false, detected_from: ['desktop app'] }));
  expect(view.status).toBe('installed');
  expect(view.evidence).toBe('application');
  expect(view.command).toBeUndefined();
  expect(view.runtime?.selectedSource).toBeNull();
  expect(view.capabilities.canOpenOfficialDownload).toBe(false);
});

it('keeps official downloads off the actions of a detected tool', () => {
  const official = { ...plan, id: 'cursor', support: 'official' as const, scope: 'official' as const,
    displayCommand: null, officialUrl: 'about:blank', executionAllowed: false };
  const view = buildAgentInstallTool(official, agent('cursor', { executable: 'cursor-agent' }));
  expect(view.capabilities.canOpenOfficialDownload).toBe(false);
  expect(view.officialDownloadLabel).toBeUndefined();
});
