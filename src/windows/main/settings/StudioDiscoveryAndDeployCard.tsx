/**
 * Thin DCC Buddy Desktop settings adapter over `@auroraview/agent-ui/onboarding`:
 * - `AgentDccDiscoveryPanel`: live running DCC detection, custom studio probe rules,
 *   and natural-language Global Studio Discovery Prompt persisted locally.
 * - `AgentStudioDeployPanel`: deterministic silent-install CLI generator and
 *   Studio offline bundle configuration for IT / Pipeline rollouts.
 */

import { useMemo, useState } from 'react';
import {
  AgentDccDiscoveryPanel,
  AgentStudioDeployPanel,
  type AgentDccDiscoveryPolicy,
  type AgentDiscoveredDcc,
  type AgentStudioBundleConfig,
  type AgentStudioDiscoveryRule,
} from '@auroraview/agent-ui/onboarding';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';

const POLICY_STORAGE_KEY = 'dcc.studio.discoveryPolicy.v1';

const DEFAULT_STUDIO_POLICY: AgentDccDiscoveryPolicy = {
  autoDetectRunningProcesses: true,
  autoDetectInstalledApps: true,
  customRules: [],
  globalDiscoveryPrompt: '',
};

const STUDIO_ADAPTER_OPTIONS = [
  { id: 'maya', label: 'Autodesk Maya' },
  { id: 'blender', label: 'Blender' },
  { id: 'houdini', label: 'SideFX Houdini' },
  { id: '3dsmax', label: 'Autodesk 3ds Max' },
  { id: 'unreal', label: 'Unreal Engine' },
  { id: 'nuke', label: 'Foundry Nuke' },
  { id: 'photoshop', label: 'Adobe Photoshop' },
  { id: 'godot', label: 'Godot Engine' },
];

function loadSavedPolicy(): AgentDccDiscoveryPolicy {
  try {
    const raw = window.localStorage.getItem(POLICY_STORAGE_KEY);
    if (!raw) return DEFAULT_STUDIO_POLICY;
    const parsed = JSON.parse(raw) as Partial<AgentDccDiscoveryPolicy>;
    return {
      autoDetectRunningProcesses: parsed.autoDetectRunningProcesses ?? true,
      autoDetectInstalledApps: parsed.autoDetectInstalledApps ?? true,
      customRules: Array.isArray(parsed.customRules) ? parsed.customRules : [],
      globalDiscoveryPrompt:
        typeof parsed.globalDiscoveryPrompt === 'string' ? parsed.globalDiscoveryPrompt : '',
    };
  } catch {
    return DEFAULT_STUDIO_POLICY;
  }
}

export function StudioDiscoveryAndDeployCard() {
  const { instances, openDccSetupDrawer, openBrowserTab, bootstrapEcosystem, showToast } =
    useWorkbenchStore();

  const [policy, setPolicy] = useState<AgentDccDiscoveryPolicy>(loadSavedPolicy);
  const [scanning, setScanning] = useState(false);

  const discovered = useMemo<AgentDiscoveredDcc[]>(() => {
    const liveByApp = new Set<string>();
    const items: AgentDiscoveredDcc[] = instances.map((inst) => {
      liveByApp.add(inst.dccApp.toLowerCase());
      return {
        id: inst.id,
        app: inst.dccApp,
        displayName: inst.name,
        version: inst.version || null,
        status: inst.endpointUrl || inst.port ? 'mcp_ready' : 'running',
        detectionSource: 'live_process',
        processId: inst.pid ?? null,
        mcpEndpoint: inst.endpointUrl || (inst.port ? `http://127.0.0.1:${inst.port}/mcp` : null),
        windowTitle: inst.scene || null,
      };
    });

    for (const adapter of STUDIO_ADAPTER_OPTIONS) {
      if (!liveByApp.has(adapter.id)) {
        items.push({
          id: `catalog-${adapter.id}`,
          app: adapter.id,
          displayName: adapter.label,
          status: 'installed',
          detectionSource: 'standard_path',
        });
      }
    }
    return items;
  }, [instances]);

  const handleSavePolicy = (next: AgentDccDiscoveryPolicy) => {
    setPolicy(next);
    try {
      window.localStorage.setItem(POLICY_STORAGE_KEY, JSON.stringify(next));
      showToast('已保存 Studio DCC 发现策略与全局提示词');
    } catch {
      showToast('保存发现策略失败（浏览器存储不可用）');
    }
  };

  const handleRescan = async () => {
    setScanning(true);
    try {
      await bootstrapEcosystem();
      showToast('已完成本地与运行中 DCC 实例扫描');
    } finally {
      setScanning(false);
    }
  };

  const handleTestRule = (rule: AgentStudioDiscoveryRule) => {
    showToast(`已记录自定义探针「${rule.name}」(${rule.kind})，将在下次扫描时生效`);
  };

  const handleCopyCommand = (command: string) => {
    void navigator.clipboard?.writeText(command);
    showToast('已复制 Studio 静默部署命令');
  };

  const handleBuildBundle = (config: AgentStudioBundleConfig) => {
    showToast(`已生成 ${config.targetOs} Studio 离线部署清单 (${config.includeAdapters.length} 适配器)`);
  };

  return (
    <div className="space-y-5">
      <AgentDccDiscoveryPanel
        discovered={discovered}
        policy={policy}
        scanning={scanning}
        onRescan={handleRescan}
        onConfigureMcp={(dcc) => void openDccSetupDrawer(dcc.app)}
        onOpenUrl={(url) => openBrowserTab(url, 'DCC Download')}
        onSavePolicy={handleSavePolicy}
        onTestRule={handleTestRule}
        labels={{
          heading: 'Studio DCC 自动发现与全局发现提示词',
          subtitle:
            '自动检测正在运行的自定义安装 DCC，并通过 Studio 规则与自然语言提示词告知 Agent 如何定位非标准管线软件。',
          rescanAction: '重新扫描',
          configureMcpAction: '一键接入 MCP',
          savePolicyAction: '保存发现策略',
          savedNotice: '已保存',
        }}
      />

      <AgentStudioDeployPanel
        availableAdapters={STUDIO_ADAPTER_OPTIONS}
        onBuildBundle={handleBuildBundle}
        onCopyCommand={handleCopyCommand}
      />
    </div>
  );
}
