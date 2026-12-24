import type { AgentTransport, DetectedAgent } from '../../types/agent';

export function detectedAgentTransport(agent: DetectedAgent): AgentTransport | undefined {
  const transports = agent.supported_transports ?? [];
  const hasCommand = Boolean(agent.executable ?? agent.preferred_executable ?? agent.managed_executable);
  if (hasCommand && transports.includes('acp')) return 'acp';
  if (transports.includes('mcp')) return 'mcp';
  return undefined;
}

export function unavailableAgentMessage(agent: DetectedAgent) {
  if (agent.id === 'workbuddy') {
    return '已发现 WorkBuddy 本地配置。当前可在 Agent 对话设置中连接已有的 WorkBuddy Enterprise 会话。';
  }
  return `已发现 ${agent.display_name} 的配置，但没有找到可用于一键接入的运行程序或路由。请先检查安装和连接方式。`;
}
