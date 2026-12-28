import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentInstallPanelHost } from './AgentInstallPanelHost';

const mocks = vi.hoisted(() => ({
  listPlans: vi.fn(),
  scanAgents: vi.fn(),
  install: vi.fn(),
  invalidate: vi.fn(),
}));

vi.mock('../../api/agentInstall', () => ({
  listAgentInstallPlans: mocks.listPlans,
  installAgentViaVx: mocks.install,
}));

vi.mock('../../api/workbenchCommands', () => ({
  openExternalUrl: vi.fn(),
  scanLocalAgents: mocks.scanAgents,
}));

vi.mock('../../lib/useAssistantReadiness', () => ({
  invalidateAssistantReadiness: mocks.invalidate,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback ?? _key }),
}));

vi.mock('../../vendor/agent-install-panel/agent-install-panel.css', () => ({}));

vi.mock('../../vendor/agent-install-panel/agent-install-panel', () => ({
  AgentInstallPanel: ({ tools, onAction, testId }: {
    tools: Array<{ id: string; displayName: string }>;
    onAction: (action: { type: 'install'; toolId: string }) => void;
    testId: string;
  }) => createElement(
    'div',
    { 'data-testid': testId },
    tools.map((tool) => createElement(
      'button',
      { key: tool.id, type: 'button', onClick: () => onAction({ type: 'install', toolId: tool.id }) },
      tool.displayName,
    )),
  ),
}));

const plan = {
  id: 'codex',
  displayName: 'Codex',
  support: 'vx' as const,
  officialUrl: 'https://openai.com/codex',
  vxTool: 'codex',
  displayCommand: 'vx install codex',
  scope: 'vx_managed' as const,
  managedEntrypointAvailable: true,
  executionAllowed: true,
};

const agent = {
  id: 'codex',
  display_name: 'Codex',
  version: '1.0.0',
  installed: true,
  connected: false,
  config_path: null,
  supported_ingress: ['cli'],
  executable: 'C:\\Tools\\codex.exe',
};

describe('AgentInstallPanelHost', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.clearAllMocks();
    mocks.listPlans.mockResolvedValue([plan]);
    mocks.scanAgents.mockResolvedValue([agent]);
    mocks.install.mockResolvedValue({
      agentId: 'codex',
      status: 'completed',
      scope: 'vx_managed',
      command: 'vx install codex',
      verifiedByVx: true,
      currentProcessAvailable: false,
      managedEntrypointAvailable: true,
      exitCode: 0,
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('publishes the latest detected agents to the embedding Agent UI', async () => {
    const onAgentsChanged = vi.fn();
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(createElement(AgentInstallPanelHost, { onAgentsChanged }));
      await Promise.resolve();
    });

    expect(onAgentsChanged).toHaveBeenCalledWith([agent]);
    expect(renderer.root.findByProps({ 'data-testid': 'first-use-agent-install-panel' })).toBeTruthy();
  });

  it('runs a permitted install and publishes the refreshed state', async () => {
    const onAgentsChanged = vi.fn();
    const missing = { ...agent, version: 'not detected', installed: false, executable: null };
    const refreshedAgent = { ...missing, version: 'VX managed', installed: true, managed_executable: 'C:\\QA\\managed\\codex.exe' };
    mocks.scanAgents
      .mockResolvedValueOnce([missing])
      .mockResolvedValueOnce([refreshedAgent]);
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(createElement(AgentInstallPanelHost, { onAgentsChanged }));
      await Promise.resolve();
    });

    await act(async () => {
      renderer.root.findByType('button').props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.install).toHaveBeenCalledWith('codex');
    expect(mocks.invalidate).toHaveBeenCalledTimes(1);
    expect(onAgentsChanged).toHaveBeenLastCalledWith([refreshedAgent]);
  });

  it('re-scans plans and agents when refreshToken increments', async () => {
    const onAgentsChanged = vi.fn();
    const updatedAgent = { ...agent, version: '2.0.0' };
    mocks.scanAgents
      .mockResolvedValueOnce([agent])
      .mockResolvedValueOnce([updatedAgent]);
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(createElement(AgentInstallPanelHost, { onAgentsChanged, refreshToken: 0 }));
      await Promise.resolve();
    });
    expect(mocks.listPlans).toHaveBeenCalledTimes(1);
    expect(mocks.scanAgents).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer.update(createElement(AgentInstallPanelHost, { onAgentsChanged, refreshToken: 1 }));
      await Promise.resolve();
    });

    expect(mocks.listPlans).toHaveBeenCalledTimes(2);
    expect(mocks.scanAgents).toHaveBeenCalledTimes(2);
    expect(onAgentsChanged).toHaveBeenLastCalledWith([updatedAgent]);
  });

  it('keeps the vendored install panel stylesheet imported and populated', () => {
    const hostSource = readFileSync(resolve('src/components/guidance/AgentInstallPanelHost.tsx'), 'utf8');
    const cssSource = readFileSync(resolve('src/vendor/agent-install-panel/agent-install-panel.css'), 'utf8');
    expect(hostSource).toContain("import '../../vendor/agent-install-panel/agent-install-panel.css';");
    expect(cssSource).toContain('.av-agent-install-panel');
  });
});
