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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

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

const agent = (version: string) => ({
  id: 'codex',
  display_name: 'Codex',
  version,
  installed: true,
  connected: false,
  config_path: null,
  supported_ingress: ['cli'],
  executable: 'codex',
});

describe('AgentInstallPanelHost refresh generations', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.clearAllMocks();
    mocks.listPlans.mockResolvedValue([plan]);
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

  it('ignores a superseded refresh result', async () => {
    const first = deferred<ReturnType<typeof agent>[]>();
    const onAgentsChanged = vi.fn();
    mocks.scanAgents.mockReturnValueOnce(first.promise).mockResolvedValueOnce([agent('2.0.0')]);
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(createElement(AgentInstallPanelHost, { onAgentsChanged, refreshToken: 0 }));
      await Promise.resolve();
    });
    await act(async () => {
      renderer.update(createElement(AgentInstallPanelHost, { onAgentsChanged, refreshToken: 1 }));
      await Promise.resolve();
    });
    expect(onAgentsChanged).toHaveBeenLastCalledWith([agent('2.0.0')]);
    await act(async () => { first.resolve([agent('1.0.0')]); await Promise.resolve(); });
    expect(onAgentsChanged).toHaveBeenLastCalledWith([agent('2.0.0')]);
  });

  it('invalidates pending publication on unmount', async () => {
    const pending = deferred<ReturnType<typeof agent>[]>();
    const onAgentsChanged = vi.fn();
    mocks.scanAgents.mockReturnValueOnce(pending.promise);
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(createElement(AgentInstallPanelHost, { onAgentsChanged }));
      await Promise.resolve();
    });
    await act(async () => renderer.unmount());
    await act(async () => { pending.resolve([agent('1.0.0')]); await Promise.resolve(); });
    expect(onAgentsChanged).not.toHaveBeenCalled();
  });
});
