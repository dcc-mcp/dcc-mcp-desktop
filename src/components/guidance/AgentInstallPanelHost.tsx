import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AgentInstallPanel,
  type AgentInstallAction,
  type AgentInstallTool,
} from '../../vendor/agent-install-panel/agent-install-panel';
import '../../vendor/agent-install-panel/agent-install-panel.css';
import { listAgentInstallPlans, installAgentViaVx, type AgentInstallPlan, type AgentInstallResult } from '../../api/agentInstall';
import { scanLocalAgents, openExternalUrl } from '../../api/workbenchCommands';
import { buildAgentInstallTool } from '../../lib/agentInstallViewModel';
import type { DetectedAgent } from '../../types/agent';

export function AgentInstallPanelHost() {
  const [plans, setPlans] = useState<AgentInstallPlan[]>([]);
  const [agents, setAgents] = useState<DetectedAgent[]>([]);
  const [results, setResults] = useState<Record<string, AgentInstallResult>>({});
  const [busy, setBusy] = useState<Set<string>>(new Set());

  const refresh = useCallback(async () => {
    const [nextPlans, nextAgents] = await Promise.all([listAgentInstallPlans(), scanLocalAgents()]);
    setPlans(nextPlans);
    setAgents(nextAgents);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const tools = useMemo(() => plans.map((plan) => {
    const view = buildAgentInstallTool(
      plan,
      agents.find((agent) => agent.id === plan.id || (plan.id === 'github-copilot' && agent.id === 'github-copilot')),
      results[plan.id],
    );
    if (!busy.has(plan.id)) return view as AgentInstallTool;
    return { ...view, status: 'installing' } as AgentInstallTool;
  }), [agents, busy, plans, results]);

  const onAction = async (action: AgentInstallAction) => {
    const plan = plans.find((item) => item.id === action.toolId);
    if (!plan) return;
    if (action.type === 'copy-install-command' && plan.displayCommand) {
      await navigator.clipboard?.writeText(plan.displayCommand);
      return;
    }
    if (action.type === 'open-official-download') {
      await openExternalUrl(plan.officialUrl);
      return;
    }
    if (action.type === 'recheck') {
      await refresh();
      return;
    }
    if (action.type !== 'install' && action.type !== 'retry-install') return;
    if (plan.executionAllowed !== true || busy.has(plan.id)) return;
    setBusy((current) => new Set(current).add(plan.id));
    try {
      const result = await installAgentViaVx(plan.id);
      setResults((current) => ({ ...current, [plan.id]: result }));
      await refresh();
    } finally {
      setBusy((current) => {
        const next = new Set(current);
        next.delete(plan.id);
        return next;
      });
    }
  };

  return (
    <AgentInstallPanel
      tools={tools}
      onAction={onAction}
      title="本机助手安装"
      subtitle="优先使用已有原生助手。缺少时才使用 DCC Buddy 托管的 VX 版本。"
      labels={{
        install: '开始安装',
        retryInstall: '重试安装',
        recheck: '重新检测',
        copyInstallCommand: '复制安装命令',
        copyCommand: '复制启动命令',
        officialDownload: '官方安装',
        runtimeLabel: '运行来源',
        nativeRuntime: '本机原生',
        vxRuntime: 'VX 托管',
        dependencies: '依赖',
        installCommand: '安装命令',
        command: '启动命令',
        pathNotice: '环境说明',
        pathNoticeNewTerminal: '新终端会读取受管入口。',
        selected: '已选择',
        status: {
          checking: '检测中',
          'missing-dependency': '缺少依赖',
          'not-installed': '未安装',
          installable: '可安装',
          installing: '安装中',
          'install-failed': '安装失败',
          installed: '已安装',
          'login-required': '需要登录',
          'invalid-config': '配置需要处理',
          conflict: '存在同名冲突',
          unavailable: '暂不可用',
        },
      }}
      testId="first-use-agent-install-panel"
    />
  );
}
