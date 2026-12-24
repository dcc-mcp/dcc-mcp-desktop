export type AgentInstallSupport = 'vx' | 'official';

export interface AgentInstallPlanView {
  id: string;
  displayName: string;
  support: AgentInstallSupport;
  officialUrl: string;
  vxTool: string | null;
  displayCommand: string | null;
  scope: 'vx_managed' | 'official';
  managedEntrypointAvailable: boolean;
  executionAllowed?: boolean;
  blockedReason?: string | null;
}

const PLANS: readonly AgentInstallPlanView[] = [
  { id: 'codex', displayName: 'Codex', support: 'vx', officialUrl: 'https://openai.com/codex', vxTool: 'codex', displayCommand: 'vx install codex', scope: 'vx_managed', managedEntrypointAvailable: true },
  { id: 'claude-code', displayName: 'Claude Code', support: 'vx', officialUrl: 'https://claude.ai/download', vxTool: 'claude', displayCommand: 'vx install claude', scope: 'vx_managed', managedEntrypointAvailable: true },
  { id: 'github-copilot', displayName: 'GitHub Copilot CLI', support: 'vx', officialUrl: 'https://github.com/features/copilot', vxTool: 'copilot', displayCommand: 'vx install copilot', scope: 'vx_managed', managedEntrypointAvailable: true },
  { id: 'gemini-cli', displayName: 'Gemini CLI', support: 'vx', officialUrl: 'https://github.com/google-gemini/gemini-cli', vxTool: 'gemini', displayCommand: 'vx install gemini', scope: 'vx_managed', managedEntrypointAvailable: true },
  { id: 'openclaw', displayName: 'OpenClaw', support: 'vx', officialUrl: 'https://openclaw.ai', vxTool: 'openclaw', displayCommand: 'vx install openclaw', scope: 'vx_managed', managedEntrypointAvailable: true },
  { id: 'opencode', displayName: 'OpenCode', support: 'vx', officialUrl: 'https://opencode.ai', vxTool: 'opencode', displayCommand: 'vx install opencode', scope: 'vx_managed', managedEntrypointAvailable: true },
  { id: 'node', displayName: 'Node.js 22 + npm', support: 'vx', officialUrl: 'https://nodejs.org/en/download', vxTool: 'node@22', displayCommand: 'vx install node@22', scope: 'vx_managed', managedEntrypointAvailable: true },
  { id: 'workbuddy', displayName: 'WorkBuddy', support: 'official', officialUrl: 'https://copilot.tencent.com', vxTool: null, displayCommand: null, scope: 'official', managedEntrypointAvailable: false },
  { id: 'codebuddy', displayName: 'CodeBuddy', support: 'vx', officialUrl: 'https://copilot.tencent.com', vxTool: 'codebuddy', displayCommand: 'vx pkg install npm:@tencent-ai/codebuddy-code', scope: 'vx_managed', managedEntrypointAvailable: true },
  { id: 'cursor', displayName: 'Cursor', support: 'official', officialUrl: 'https://cursor.com/downloads', vxTool: null, displayCommand: null, scope: 'official', managedEntrypointAvailable: false },
  { id: 'antigravity', displayName: 'Google Antigravity', support: 'official', officialUrl: 'https://antigravity.google/download', vxTool: null, displayCommand: null, scope: 'official', managedEntrypointAvailable: false },
];

export function getAgentInstallPlan(id: string): AgentInstallPlanView | undefined {
  const plan = PLANS.find((item) => item.id === id || (id === 'copilot' && item.id === 'github-copilot'));
  return plan && {
    ...plan,
    executionAllowed: plan.support === 'official',
    blockedReason: plan.support === 'vx' ? 'trusted_vx_managed_copy_required' : null,
  };
}

export function allAgentInstallPlans(): readonly AgentInstallPlanView[] {
  return PLANS;
}

export function isManagedAgentInstall(plan: AgentInstallPlanView | undefined): boolean {
  return plan?.support === 'vx' && Boolean(plan.vxTool && plan.displayCommand);
}
