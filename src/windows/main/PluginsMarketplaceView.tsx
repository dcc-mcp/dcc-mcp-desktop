import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronRight,
  Code2,
  ExternalLink,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { cuemeshClient } from '../../api/cuemeshClient';
import { openExternalUrl } from '../../api/workbenchCommands';
import { DccBrandLogo } from '../../components/DccBrandLogo';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type {
  IndependentMcpServerConfig,
  PluginCategory,
  StudioPluginEntry,
} from '../../types/workbench';
import { GatewayCenterPluginPanel } from './plugins/GatewayCenterPluginPanel';
import { GitHubConnectionCard } from './integrations/GitHubConnectionCard';
import { CustomRuntimesPanel } from './settings/CustomRuntimesPanel';

type CustomizeSectionId = 'plugins' | 'skills' | 'mcp' | 'runtimes';

function PluginsTopSectionSwitch({
  active,
  onSelect,
  onlineDccCount,
}: {
  active: CustomizeSectionId;
  onSelect: (next: CustomizeSectionId) => void;
  onlineDccCount: number;
}) {
  const items: Array<{ id: CustomizeSectionId; label: string; badge?: string }> = [
    { id: 'plugins', label: '插件目录' },
    {
      id: 'mcp',
      label: '网关中心 (DCC-MCP)',
      badge: onlineDccCount > 0 ? `${onlineDccCount} 在线` : undefined,
    },
    { id: 'runtimes', label: '自定义运行时' },
    { id: 'skills', label: '技能库 ($skills)' },
  ];
  return (
    <div className="inline-flex flex-wrap items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-1 select-none">
      {items.map((item) => {
        const selected = active === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(item.id)}
            className={`inline-flex h-[28px] items-center gap-1.5 rounded-full px-3.5 text-[12px] transition-colors ${
              selected
                ? 'bg-[var(--dcc-canvas)] font-semibold text-[var(--dcc-text)] shadow-sm'
                : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <span>{item.label}</span>
            {item.badge && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#22c55e]/15 px-1.5 py-[1px] font-mono-tabular text-[10px] font-medium text-[#16a34a] dark:text-[#4ade80]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#22c55e]" />
                <span>{item.badge}</span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function localizedSummary(plugin: StudioPluginEntry, lang: string): string {
  if (lang.startsWith('en')) return plugin.summaryEn || plugin.summaryZh;
  if (lang.startsWith('ja')) return plugin.summaryJa || plugin.summaryEn || plugin.summaryZh;
  return plugin.summaryZh;
}

function buildTryPromptsForPlugin(plugin: StudioPluginEntry, agentName = BUDDY_NAME): string[] {
  if (plugin.id === 'dcc-mcp') {
    return [
      '帮我看看当前场景：巡检 DCC-MCP 网关中所有在线实例的网格数、顶点数与灯光状态，并用表格展示',
      '查询当前在线 Maya 与 Houdini 场景中的主要几何节点，并生成可点击定位的 dcc:// 链接',
      '对比当前在线 Unreal Engine 关卡中的 Actor 列表与灯光配置摘要',
    ];
  }
  if (plugin.id === 'dcc-cua') {
    return [
      '检测本机 dcc-cua 可控应用窗口状态，并说明零遮挡截图（P0 Gate）工作机制',
      '列出当前桌面已打开的创作软件窗口标题与进程状态',
      '结合 dcc-cua 规划一次不抢焦点的多软件后台视口巡检步骤',
    ];
  }
  if (plugin.id === 'github') {
    return [
      '查看当前工作区仓库最近的 5 条 Git 提交记录与变更文件统计表格',
      '汇总 loonghao/dcc-mcp-core 最近的开源动态并在右侧内置容器提供仓库链接',
      '检查当前工作区未提交的改动并按模块给出精简代码审查建议',
    ];
  }
  if (plugin.id === 'figma') {
    return [
      '整理一套面向桌面端深浅双色主题的间距、字号与边框设计 Token 检查清单',
      '审查当前工作台卡片边框对比度与排版层级，给出无渐变哑光优化建议',
      '将参考界面拆解为可复用的 React + Tailwind 组件结构说明',
    ];
  }
  return [
    `使用 ${plugin.name} 检查当前环境连接状态并列出可用工具清单`,
    `结合 ${plugin.name} 为当前三维与研发管线生成一份快速协作清单`,
    `演示如何在日常创作工作流中通过 ${agentName} 调用 ${plugin.name}`,
  ];
}

function PluginIcon({ plugin, size = 38 }: { plugin: StudioPluginEntry; size?: number }) {
  return (
    <div
      style={{
        width: size,
        height: size,
        backgroundColor: plugin.iconBg,
        color: plugin.iconFg,
      }}
      className="grid shrink-0 place-items-center rounded-[10px] border border-black/10 font-mono-tabular text-[12.5px] font-bold tracking-tight dark:border-white/[0.08]"
    >
      {plugin.monogram}
    </div>
  );
}

const CATEGORY_SECTIONS: Array<{ id: PluginCategory; title: string }> = [
  { id: 'dcc', title: '核心 DCC 与三维管线' },
  { id: 'dev', title: '研发与代码协同' },
  { id: 'browser', title: '浏览器与自动化验证' },
  { id: 'collab', title: '团队与知识库协同' },
  { id: 'cloud', title: '云端部署与数据服务' },
];

function PluginInlineDetailView({ plugin }: { plugin: StudioPluginEntry }) {
  const {
    locale,
    runtimeConfig,
    setActivePluginDetailId,
    setCustomizeSection,
    togglePluginEnabled,
    savePluginConfiguration,
    uninstallPlugin,
    setRailView,
    sendPrompt,
    openBrowserTab,
  } = useWorkbenchStore();

  const [configOpen, setConfigOpen] = useState(false);
  const [endpoint, setEndpoint] = useState(plugin.endpoint);
  const [secretValue, setSecretValue] = useState('');

  useEffect(() => {
    setEndpoint(
      plugin.id === 'dcc-mcp' && runtimeConfig?.dccMcpGatewayUrl
        ? runtimeConfig.dccMcpGatewayUrl
        : plugin.endpoint,
    );
  }, [plugin.endpoint, plugin.id, runtimeConfig?.dccMcpGatewayUrl]);

  const agentName = runtimeConfig?.agentName || BUDDY_NAME;
  const tryPrompts = useMemo(
    () => buildTryPromptsForPlugin(plugin, agentName),
    [plugin, agentName],
  );

  const runPromptInChat = (promptText: string) => {
    setRailView('home');
    void sendPrompt(promptText);
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (plugin.id === 'dcc-mcp') {
      await useWorkbenchStore.getState().saveRuntimeConfig({
        dccMcpGatewayUrl: endpoint.trim(),
      });
    } else {
      await savePluginConfiguration(plugin.id, {
        endpoint: endpoint.trim(),
        ...(secretValue.trim() ? { secretValue: secretValue.trim() } : {}),
        boundAgentIds: ['voxy-lead'],
      });
    }
    setSecretValue('');
    setConfigOpen(false);
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--dcc-canvas)] px-8 py-6">
      {/* Top Breadcrumb (Plugins > <Name>) */}
      <div className="mb-6 flex items-center gap-1.5 text-[12.5px] text-[var(--dcc-muted)]">
        <button
          type="button"
          onClick={() => setActivePluginDetailId(null)}
          className="hover:text-[var(--dcc-text)]"
        >
          插件
        </button>
        <ChevronRight size={13} />
        <span className="font-medium text-[var(--dcc-text)]">{plugin.name}</span>
      </div>

      <div className="mx-auto max-w-[680px] space-y-7 pb-10">
        {/* Header Row: Icon + Title + Publisher + Settings + Try Now */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <PluginIcon plugin={plugin} size={46} />
            <div className="min-w-0">
              <h1 className="truncate text-[20px] font-semibold tracking-[-0.02em] text-[var(--dcc-text)]">
                {plugin.name}
              </h1>
              <p className="mt-0.5 truncate text-[12.5px] text-[var(--dcc-muted)]">
                由 {plugin.publisher} 发布 · {localizedSummary(plugin, locale)}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {!plugin.isBuiltInDefault && plugin.installed && (
              <button
                type="button"
                onClick={() => void uninstallPlugin(plugin.id)}
                title="卸载插件"
                className="grid h-[32px] w-[32px] place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)] hover:border-[#ef4444]/40 hover:text-[#ef4444]"
              >
                <Trash2 size={13.5} />
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                if (plugin.id === 'dcc-mcp' || plugin.id === 'dcc-mcp-gateway') {
                  setActivePluginDetailId(null);
                  setCustomizeSection('mcp');
                } else {
                  setConfigOpen((v) => !v);
                }
              }}
              className="inline-flex h-[32px] items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 text-[12.5px] font-medium text-[var(--dcc-text)] transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
            >
              <Settings size={13} />
              <span>
                {plugin.id === 'dcc-mcp' || plugin.id === 'dcc-mcp-gateway'
                  ? '打开网关中心'
                  : '设置'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => runPromptInChat(tryPrompts[0])}
              className="inline-flex h-[32px] items-center gap-1.5 rounded-full bg-[var(--dcc-ink-btn)] px-4 text-[12.5px] font-medium text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
            >
              <span>立即试用</span>
            </button>
          </div>
        </div>

        {/* Optional Inline Configuration Card */}
        {configOpen && (
          <form
            onSubmit={(e) => void handleSaveConfig(e)}
            className="space-y-3.5 rounded-[14px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-4 text-[12.5px]"
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--dcc-text)]">插件连接与凭据配置</span>
              <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-[var(--dcc-secondary)]">
                <input
                  type="checkbox"
                  checked={plugin.enabled}
                  onChange={(e) =>
                    void togglePluginEnabled(plugin.id, e.target.checked, ['voxy-lead'])
                  }
                  className="accent-[var(--dcc-text)]"
                />
                <span>{plugin.enabled ? '已启用' : '已停用'}</span>
              </label>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-[11.5px] text-[var(--dcc-muted)]">服务端点 / 配置路径</span>
                <input
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                  className="h-[34px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
                />
              </label>

              {plugin.authType !== 'none' && plugin.authType !== 'loopback' && (
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[var(--dcc-muted)]">
                    {plugin.configKeyLabel} {plugin.configuredSecretMasked ? '(已配置)' : ''}
                  </span>
                  <input
                    type="password"
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                    placeholder="输入 Token 或密钥…"
                    className="h-[34px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
                  />
                </label>
              )}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfigOpen(false)}
                className="rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-1.5 text-[12px] text-[var(--dcc-secondary)]"
              >
                取消
              </button>
              <button
                type="submit"
                className="rounded-[8px] bg-[var(--dcc-ink-btn)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)]"
              >
                保存配置
              </button>
            </div>
          </form>
        )}

        {/* Embedded Live Gateway Center when inspecting the DCC-MCP Gateway plugin */}
        {(plugin.id === 'dcc-mcp' || plugin.id === 'dcc-mcp-gateway') && (
          <GatewayCenterPluginPanel compact />
        )}

        {/* Embedded CueMesh GitHub App / PAT / gh CLI Connection Card for GitHub plugin */}
        {plugin.id === 'github' && <GitHubConnectionCard agentId="voxy-lead" compact />}

        {/* Matte Hero Showcase Card with 3 Clickable Try-It Prompts (`→`) — Strict Matte Tokens, Zero Neon/Purple Gradient */}
        <div className="rounded-[16px] border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] p-5 sm:p-6">
          <div className="mx-auto max-w-[560px] space-y-2.5">
            {tryPrompts.map((promptText, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => runPromptInChat(promptText)}
                className="group flex w-full items-center justify-between gap-3 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-4 py-3 text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
              >
                <span className="text-[12.8px] leading-[1.52] text-[var(--dcc-text)]">
                  <strong className="mr-1.5 font-semibold text-[var(--dcc-secondary)]">
                    {plugin.name}
                  </strong>
                  {promptText}
                </span>
                <span className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--dcc-text)]">
                  <ArrowRight size={13} />
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* Description */}
        <p className="text-[13.5px] leading-[1.68] text-[var(--dcc-secondary)]">
          {localizedSummary(plugin, locale)}
          {plugin.runtimeDetail ? ` 当前运行态：${plugin.runtimeDetail}。` : ''}
        </p>

        {/* Bound MCP Servers & Skills (Apps / Services section) */}
        <section className="space-y-2.5 border-t border-[var(--dcc-divider)] pt-5">
          <div className="text-[12.5px] font-semibold text-[var(--dcc-text)]">
            MCP 服务与技能{' '}
            <span className="font-mono-tabular text-[var(--dcc-muted)]">
              {plugin.mcpServers.length + plugin.bundledSkills.length}
            </span>
          </div>

          <div className="space-y-1.5">
            {plugin.mcpServers.map((srv) => (
              <div
                key={srv}
                className="flex items-center justify-between rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2.5"
              >
                <div className="flex items-center gap-3">
                  <PluginIcon plugin={plugin} size={30} />
                  <div>
                    <div className="font-mono-tabular text-[12.5px] font-medium text-[var(--dcc-text)]">
                      {srv}
                    </div>
                    <div className="text-[11.5px] text-[var(--dcc-muted)]">
                      独立 MCP 服务端点 · {plugin.transport}
                    </div>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[11px] text-[var(--dcc-secondary)]">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      plugin.enabled ? 'bg-[#22c55e]' : 'bg-[var(--dcc-muted)]'
                    }`}
                  />
                  <span>{plugin.enabled ? '已挂载' : '未启用'}</span>
                </span>
              </div>
            ))}

            {plugin.bundledSkills.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {plugin.bundledSkills.map((sk) => (
                  <button
                    key={sk}
                    type="button"
                    onClick={() => runPromptInChat(`$${sk} 帮我检查当前环境并给出可执行步骤`)}
                    className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-1 font-mono-tabular text-[11.5px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                  >
                    <Sparkles size={11} />
                    <span>${sk}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* 2-Column Metadata Table (Info section) */}
        <section className="space-y-3 border-t border-[var(--dcc-divider)] pt-5">
          <div className="text-[12.5px] font-semibold text-[var(--dcc-text)]">信息</div>
          <div className="divide-y divide-[var(--dcc-divider)] text-[12.5px]">
            <div className="grid grid-cols-[140px_1fr] py-2.5">
              <span className="text-[var(--dcc-muted)]">功能</span>
              <span className="text-[var(--dcc-text)]">
                Interactive, {plugin.transport}
              </span>
            </div>
            <div className="grid grid-cols-[140px_1fr] py-2.5">
              <span className="text-[var(--dcc-muted)]">开发者</span>
              <span className="text-[var(--dcc-text)]">{plugin.publisher}</span>
            </div>
            <div className="grid grid-cols-[140px_1fr] py-2.5">
              <span className="text-[var(--dcc-muted)]">类别</span>
              <span className="uppercase text-[var(--dcc-text)]">{plugin.category}</span>
            </div>
            <div className="grid grid-cols-[140px_1fr] py-2.5">
              <span className="text-[var(--dcc-muted)]">版本</span>
              <span className="font-mono-tabular text-[var(--dcc-text)]">{plugin.version}</span>
            </div>
            <div className="grid grid-cols-[140px_1fr] py-2.5">
              <span className="text-[var(--dcc-muted)]">连接端点</span>
              <span className="truncate font-mono-tabular text-[var(--dcc-secondary)]">
                {plugin.id === 'dcc-mcp' && runtimeConfig?.dccMcpGatewayUrl
                  ? runtimeConfig.dccMcpGatewayUrl
                  : plugin.endpoint}
              </span>
            </div>
            {plugin.repoUrl && (
              <div className="grid grid-cols-[140px_1fr] py-2.5">
                <span className="text-[var(--dcc-muted)]">仓库与文档</span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => openBrowserTab(plugin.repoUrl, plugin.name)}
                    className="inline-flex items-center gap-1 text-[var(--dcc-link)] hover:underline"
                  >
                    <span>在右侧内置容器打开</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(plugin.repoUrl)}
                    className="inline-flex items-center gap-1 text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                  >
                    <ExternalLink size={12} />
                    <span>外部浏览器</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

function McpAndGatewayConfigView() {
  const {
    runtimeConfig,
    instances,
    customizeSection,
    setCustomizeSection,
    refreshRuntimeConfig,
    saveRuntimeConfig,
    refreshLiveDccsAndFiles,
    openBrowserTab,
    showToast,
  } = useWorkbenchStore();

  const [agentName, setAgentName] = useState(runtimeConfig?.agentName || BUDDY_NAME);
  const [gatewayUrl, setGatewayUrl] = useState(
    runtimeConfig?.dccMcpGatewayUrl || 'http://127.0.0.1:9765',
  );
  const [autoScan, setAutoScan] = useState(runtimeConfig?.autoScanLocalPorts !== false);
  const [servers, setServers] = useState<IndependentMcpServerConfig[]>(
    runtimeConfig?.independentMcpServers ?? [],
  );

  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [newTransport, setNewTransport] = useState('streamable-http');
  const [newEndpoint, setNewEndpoint] = useState('');

  const [yamlExpanded, setYamlExpanded] = useState(false);
  const [manifestPath, setManifestPath] = useState('');
  const [manifestYaml, setManifestYaml] = useState('');

  useEffect(() => {
    if (!runtimeConfig) {
      void refreshRuntimeConfig();
      return;
    }
    setAgentName(runtimeConfig.agentName);
    setGatewayUrl(runtimeConfig.dccMcpGatewayUrl);
    setAutoScan(runtimeConfig.autoScanLocalPorts);
    setServers(runtimeConfig.independentMcpServers);
  }, [runtimeConfig, refreshRuntimeConfig]);

  const loadManifest = async () => {
    try {
      const res = await cuemeshClient.getManifestYaml();
      setManifestPath(res.path);
      setManifestYaml(res.yaml);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveGateway = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveRuntimeConfig({
      agentName: agentName.trim() || BUDDY_NAME,
      dccMcpGatewayUrl: gatewayUrl.trim() || 'http://127.0.0.1:9765',
      autoScanLocalPorts: autoScan,
      independentMcpServers: servers,
    });
  };

  const handleAddIndependentMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanId = newId.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-');
    const cleanUrl = newEndpoint.trim();
    if (!cleanId || !cleanUrl) return;
    const nextServers: IndependentMcpServerConfig[] = [
      ...servers.filter((s) => s.id !== cleanId),
      {
        id: cleanId,
        name: newName.trim() || cleanId,
        transport: newTransport,
        endpoint: cleanUrl,
        enabled: true,
        builtin: false,
        description: '用户自定义独立 MCP Server',
      },
    ];
    setServers(nextServers);
    await saveRuntimeConfig({ independentMcpServers: nextServers });
    setNewId('');
    setNewName('');
    setNewEndpoint('');
  };

  const toggleServer = async (id: string, enabled: boolean) => {
    const next = servers.map((s) => (s.id === id ? { ...s, enabled } : s));
    setServers(next);
    await saveRuntimeConfig({ independentMcpServers: next });
  };

  const removeServer = async (id: string) => {
    const next = servers.filter((s) => s.id !== id);
    setServers(next);
    await saveRuntimeConfig({ independentMcpServers: next });
  };

  const handleSaveManifestYaml = async () => {
    try {
      await cuemeshClient.saveManifestYaml(manifestYaml);
      showToast('已保存 Manifest YAML 并触发 CueMesh 热重载');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--dcc-canvas)] px-8 py-7">
      <div className="mx-auto max-w-[920px] space-y-7 pb-10">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[var(--dcc-text)]">
              DCC-MCP 网关中心与 MCP 服务
            </h1>
            <p className="mt-1 text-[13px] text-[var(--dcc-muted)]">
              统一在插件中心管理 DCC-MCP 网关进程、创作软件桥接插件、外部 AI 客户端接入与独立 MCP Servers。
            </p>
          </div>
          <PluginsTopSectionSwitch
            active={customizeSection}
            onSelect={setCustomizeSection}
            onlineDccCount={instances.length}
          />
        </div>

        {/* Unified Live DCC-MCP Gateway Center Control Plane */}
        <GatewayCenterPluginPanel />

        {/* 1. Dynamic DCC-MCP Gateway & Agent Identity */}
        <form
          onSubmit={(e) => void handleSaveGateway(e)}
          className="space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-5"
        >
          <div className="flex items-center justify-between">
            <div>
              <div className="text-[14px] font-semibold text-[var(--dcc-text)]">
                DCC-MCP Gateway 动态发现中心
              </div>
              <div className="text-[12px] text-[var(--dcc-muted)]">
                自动查询网关 `/instances` 识别本机或局域网内全部 40+ 款创作软件的实时 MCP 端点，自动跳过失效僵尸端口。
              </div>
            </div>
            <button
              type="button"
              onClick={() => openBrowserTab(`${gatewayUrl.replace(/\/$/, '')}/instances`, 'Gateway Instances')}
              className="shrink-0 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-1 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
            >
              在右侧容器查看网关 JSON
            </button>
          </div>

          <div className="grid gap-3.5 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">
                DCC-MCP Gateway URL（支持本机或局域网 IP）
              </span>
              <input
                value={gatewayUrl}
                onChange={(e) => setGatewayUrl(e.target.value)}
                placeholder="http://127.0.0.1:9765"
                className="h-[36px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 font-mono-tabular text-[12.5px] text-[var(--dcc-text)]"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">
                Personal Agent 显示名称
              </span>
              <input
                value={agentName}
                onChange={(e) => setAgentName(e.target.value)}
                placeholder={BUDDY_NAME}
                className="h-[36px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12.5px] text-[var(--dcc-text)]"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] text-[var(--dcc-secondary)]">
              <input
                type="checkbox"
                checked={autoScan}
                onChange={(e) => setAutoScan(e.target.checked)}
                className="accent-[var(--dcc-text)]"
              />
              <span>辅助探测未注册至网关的本机直连实例（Maya / Unreal HTTP）</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void refreshLiveDccsAndFiles()}
                className="inline-flex h-[32px] items-center gap-1.5 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
              >
                <RefreshCw size={12.5} />
                <span>重新扫描</span>
              </button>
              <button
                type="submit"
                className="inline-flex h-[32px] items-center gap-1.5 rounded-[9px] bg-[var(--dcc-ink-btn)] px-4 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
              >
                <Check size={13} />
                <span>保存网关配置</span>
              </button>
            </div>
          </div>

          {/* Live Discovered DCC Endpoints Table */}
          <div className="space-y-2 border-t border-[var(--dcc-divider)] pt-3.5">
            <div className="text-[11.5px] font-medium text-[var(--dcc-muted)]">
              当前动态识别到的在线 DCC 端点 ({instances.length})
            </div>
            {instances.length === 0 ? (
              <div className="text-[12px] text-[var(--dcc-muted)]">当前暂无在线 DCC 实例</div>
            ) : (
              <div className="grid gap-2 sm:grid-cols-3">
                {instances.map((inst) => (
                  <div
                    key={inst.id}
                    className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <DccBrandLogo dccApp={inst.dccApp} size={15} />
                      <div className="min-w-0">
                        <div className="truncate text-[12px] font-medium text-[var(--dcc-text)]">
                          {inst.name}
                        </div>
                        <div className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                          {inst.protocol}
                        </div>
                      </div>
                    </div>
                    <span className="h-2 w-2 shrink-0 rounded-full bg-[#22c55e]" />
                  </div>
                ))}
              </div>
            )}
          </div>
        </form>

        {/* 2. Independent MCP Servers Registry */}
        <section className="space-y-3.5">
          <div>
            <h2 className="text-[15px] font-semibold text-[var(--dcc-text)]">
              独立 MCP Servers ({servers.length})
            </h2>
            <p className="text-[12px] text-[var(--dcc-muted)]">
              每个 MCP Server 独立声明与挂载，修改后自动同步至 CueMesh 运行时并热重载，无需重启桌面端。
            </p>
          </div>

          <div className="space-y-2">
            {servers.map((srv) => (
              <div
                key={srv.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-4 py-3"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)]">
                    <Server size={15} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
                        {srv.name || srv.id}
                      </span>
                      <code className="rounded bg-[var(--dcc-code-pill)] px-1.5 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
                        {srv.id}
                      </code>
                    </div>
                    <div className="truncate font-mono-tabular text-[11.5px] text-[var(--dcc-muted)]">
                      {srv.transport} · {srv.endpoint}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void toggleServer(srv.id, !srv.enabled)}
                    className={`rounded-full border px-3 py-1 text-[11.5px] font-medium transition-colors ${
                      srv.enabled
                        ? 'border-[#22c55e]/40 bg-[#22c55e]/10 text-[#16a34a] dark:text-[#4ade80]'
                        : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)]'
                    }`}
                  >
                    {srv.enabled ? '已启用' : '已停用'}
                  </button>
                  {!srv.builtin && (
                    <button
                      type="button"
                      onClick={() => void removeServer(srv.id)}
                      title="移除该独立 MCP Server"
                      className="grid h-[28px] w-[28px] place-items-center rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:text-[#ef4444]"
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Add New Independent MCP Server Form */}
          <form
            onSubmit={(e) => void handleAddIndependentMcp(e)}
            className="grid gap-2.5 rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] p-4 sm:grid-cols-[140px_150px_140px_1fr_auto]"
          >
            <input
              value={newId}
              onChange={(e) => setNewId(e.target.value)}
              placeholder="ID (如 context7)"
              className="h-[34px] rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
            />
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="显示名称"
              className="h-[34px] rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[12px] text-[var(--dcc-text)]"
            />
            <select
              value={newTransport}
              onChange={(e) => setNewTransport(e.target.value)}
              className="h-[34px] rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 text-[12px] text-[var(--dcc-text)]"
            >
              <option value="streamable-http">streamable-http</option>
              <option value="sse">sse</option>
            </select>
            <input
              value={newEndpoint}
              onChange={(e) => setNewEndpoint(e.target.value)}
              placeholder="http://127.0.0.1:8080/mcp"
              className="h-[34px] rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
            />
            <button
              type="submit"
              className="inline-flex h-[34px] items-center justify-center gap-1 rounded-[8px] bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
            >
              <Plus size={13.5} />
              <span>添加</span>
            </button>
          </form>
        </section>

        {/* 3. Advanced Raw CueMesh YAML Manifest Editor */}
        <section className="space-y-2.5 border-t border-[var(--dcc-divider)] pt-4">
          <button
            type="button"
            onClick={() => {
              const next = !yamlExpanded;
              setYamlExpanded(next);
              if (next && !manifestYaml) {
                void loadManifest();
              }
            }}
            className="inline-flex items-center gap-2 text-[12.5px] font-medium text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
          >
            <Code2 size={14} />
            <span>{yamlExpanded ? '收起底层 CueMesh Manifest YAML' : '查看 / 编辑底层 CueMesh Manifest YAML'}</span>
          </button>

          {yamlExpanded && (
            <div className="space-y-2.5 rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
              <div className="flex items-center justify-between text-[11.5px] text-[var(--dcc-muted)]">
                <span className="truncate font-mono-tabular">{manifestPath}</span>
                <button
                  type="button"
                  onClick={() => void handleSaveManifestYaml()}
                  className="rounded-[8px] bg-[var(--dcc-ink-btn)] px-3 py-1 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)]"
                >
                  保存 YAML 并热重载
                </button>
              </div>
              <textarea
                rows={14}
                value={manifestYaml}
                onChange={(e) => setManifestYaml(e.target.value)}
                className="w-full rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-code-block)] p-3 font-mono-tabular text-[12px] leading-[1.55] text-[var(--dcc-text)]"
              />
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export function PluginsMarketplaceView() {
  const {
    locale,
    runtimeConfig,
    plugins,
    skills,
    pendingSkillIds,
    remoteRegistryPlugins,
    activePluginDetailId,
    customizeSection,
    instances,
    setCustomizeSection,
    setActivePluginDetailId,
    installPlugin,
    installRemoteMcpPlugin,
    searchRemoteMcpPlugins,
    refreshLiveDccsAndFiles,
    togglePendingSkill,
    setRailView,
    sendPrompt,
  } = useWorkbenchStore();

  const [query, setQuery] = useState('');
  const [tabScope, setTabScope] = useState<'all' | 'installed'>('all');
  const [skillCat, setSkillCat] = useState<'all' | 'dcc' | 'general'>('all');
  const [searchingRemote, setSearchingRemote] = useState(false);

  const selectedPlugin = useMemo(
    () => plugins.find((p) => p.id === activePluginDetailId) ?? null,
    [plugins, activePluginDetailId],
  );

  const filteredPlugins = useMemo(() => {
    const q = query.trim().toLowerCase();
    return plugins.filter((p) => {
      if (tabScope === 'installed' && !p.installed) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.summaryZh.toLowerCase().includes(q) ||
        p.summaryEn.toLowerCase().includes(q)
      );
    });
  }, [plugins, query, tabScope]);

  const filteredSkills = useMemo(() => {
    const q = query.trim().toLowerCase();
    return skills.filter((sk) => {
      if (skillCat !== 'all' && sk.category !== skillCat) return false;
      if (!q) return true;
      return sk.name.toLowerCase().includes(q) || sk.description.toLowerCase().includes(q);
    });
  }, [skills, query, skillCat]);

  // Sub-view 1: MCP & Gateway Configuration
  if (customizeSection === 'mcp') {
    return <McpAndGatewayConfigView />;
  }

  // Sub-view 1b: Private Local Custom Runtime Registry (P0)
  if (customizeSection === 'runtimes') {
    return (
      <div className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden bg-[var(--dcc-canvas)] px-4 py-5 sm:px-8 sm:py-7">
        <div className="mx-auto max-w-[980px] space-y-6 pb-10">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--dcc-text)]">
                自定义运行时 (Custom Runtimes)
              </h1>
              <p className="mt-1 text-[13px] text-[var(--dcc-muted)]">
                快速配置本机私有桌面端、内部模型服务与制作追踪器，支持协议探活、双向 MCP 握手与脱敏 YAML 模板导出。
              </p>
            </div>
            <PluginsTopSectionSwitch
              active={customizeSection}
              onSelect={(sec) => {
                setActivePluginDetailId(null);
                setCustomizeSection(sec);
              }}
              onlineDccCount={instances.length}
            />
          </div>
          <CustomRuntimesPanel />
        </div>
      </div>
    );
  }

  // Sub-view 2: Progressive `$skills` Directory (Codex 2-column borderless rows)
  if (customizeSection === 'skills') {
    return (
      <div className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden bg-[var(--dcc-canvas)] px-4 py-5 sm:px-8 sm:py-7">
        <div className="mx-auto max-w-[920px] space-y-6 pb-10">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[var(--dcc-text)]">
                技能
              </h1>
              <p className="mt-1 text-[13px] text-[var(--dcc-muted)]">
                渐进式加载本机 `~/.agents/skills` 中的专业工作流规范，仅在调用 `$skill` 时按需注入上下文。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <PluginsTopSectionSwitch
                active={customizeSection}
                onSelect={(sec) => {
                  setActivePluginDetailId(null);
                  setCustomizeSection(sec);
                }}
                onlineDccCount={instances.length}
              />
              <div className="flex h-[32px] w-[220px] items-center gap-2 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3">
                <Search size={13} className="shrink-0 text-[var(--dcc-muted)]" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索技能 ($skill)…"
                  className="w-full bg-transparent text-[12.5px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)]"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {(
              [
                ['all', `全部 (${skills.length})`],
                ['dcc', 'DCC 与三维管线'],
                ['general', '研发与通用工作流'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSkillCat(id)}
                className={`rounded-full px-3 py-1 text-[12px] transition-colors ${
                  skillCat === id
                    ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-secondary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-x-10 gap-y-1.5 md:grid-cols-2">
            {filteredSkills.map((sk) => {
              const mounted = pendingSkillIds.includes(sk.id);
              return (
                <div
                  key={sk.id}
                  className="group flex items-center justify-between gap-3 rounded-[11px] px-2.5 py-2.5 transition-colors hover:bg-[var(--dcc-hover)]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="grid h-[36px] w-[36px] shrink-0 place-items-center rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] font-mono-tabular text-[11px] font-semibold text-[var(--dcc-secondary)]">
                      $
                    </div>
                    <div className="min-w-0">
                      <div className="truncate font-mono-tabular text-[13.5px] font-semibold text-[var(--dcc-text)]">
                        {sk.name}
                      </div>
                      <div className="truncate text-[12px] text-[var(--dcc-muted)]">
                        {sk.description}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setRailView('home');
                        void sendPrompt(`$${sk.id} `);
                      }}
                      title="在对话中试用该技能"
                      className="rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-1 text-[11px] text-[var(--dcc-secondary)] opacity-0 transition-opacity hover:text-[var(--dcc-text)] group-hover:opacity-100"
                    >
                      试用
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void togglePendingSkill(sk.id);
                        setRailView('home');
                      }}
                      title={mounted ? '已挂载到输入框' : '挂载到输入框'}
                      className="grid h-[28px] w-[28px] place-items-center rounded-full text-[var(--dcc-muted)] hover:bg-[var(--dcc-active)] hover:text-[var(--dcc-text)]"
                    >
                      {mounted ? <Check size={14} /> : <Plus size={15} />}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // Sub-view 3A: Inline Plugin Detail Page (Plugins > <Name>)
  if (selectedPlugin) {
    return <PluginInlineDetailView plugin={selectedPlugin} />;
  }

  // Sub-view 3B: Codex Borderless 2-Column Categorized Plugins Directory (`media_1796616512849_0bb90371.png`)
  return (
    <div className="flex-1 overflow-y-auto bg-[var(--dcc-canvas)] px-8 py-7">
      <div className="mx-auto max-w-[920px] space-y-7 pb-10">
        {/* Header Bar */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[var(--dcc-text)]">
              插件
            </h1>
            <p className="mt-1 text-[13px] text-[var(--dcc-muted)]">
              连接插件，让 {runtimeConfig?.agentName || BUDDY_NAME} 在你的各类 DCC 与研发工具中协同工作
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <PluginsTopSectionSwitch
              active={customizeSection}
              onSelect={(sec) => {
                setActivePluginDetailId(null);
                setCustomizeSection(sec);
              }}
              onlineDccCount={instances.length}
            />
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (query.trim()) {
                  setSearchingRemote(true);
                  void searchRemoteMcpPlugins(query.trim()).finally(() =>
                    setSearchingRemote(false),
                  );
                }
              }}
              className="flex h-[32px] w-[220px] items-center gap-2 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3"
            >
              <Search size={13} className="shrink-0 text-[var(--dcc-muted)]" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索插件"
                className="w-full bg-transparent text-[12.5px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)]"
              />
            </form>

            <button
              type="button"
              onClick={() => void refreshLiveDccsAndFiles()}
              title="刷新本机插件状态"
              className="grid h-[32px] w-[32px] place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
            >
              <RefreshCw size={13} className={searchingRemote ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>

        {/* Scope Pills (All / Installed) */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTabScope('all')}
            className={`rounded-full px-3 py-1 text-[12px] transition-colors ${
              tabScope === 'all'
                ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-secondary)]'
            }`}
          >
            公开目录
          </button>
          <button
            type="button"
            onClick={() => setTabScope('installed')}
            className={`rounded-full px-3 py-1 text-[12px] transition-colors ${
              tabScope === 'installed'
                ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-secondary)]'
            }`}
          >
            已安装 ({plugins.filter((p) => p.installed).length})
          </button>
        </div>

        {/* Categorized 2-Column Borderless Rows (1:1 Codex Layout) */}
        <div className="space-y-8">
          {CATEGORY_SECTIONS.map((sec) => {
            const items = filteredPlugins.filter((p) => p.category === sec.id);
            if (items.length === 0) return null;
            return (
              <section key={sec.id} className="space-y-2.5">
                <div className="flex items-center gap-1 px-1 text-[13px] font-semibold text-[var(--dcc-text)]">
                  <span>{sec.title}</span>
                  <ChevronRight size={13.5} className="text-[var(--dcc-muted)]" />
                </div>

                <div className="grid grid-cols-1 gap-x-10 gap-y-1.5 md:grid-cols-2">
                  {items.map((plugin) => (
                    <div
                      key={plugin.id}
                      onClick={() => setActivePluginDetailId(plugin.id)}
                      className="group flex cursor-pointer items-center justify-between gap-3 rounded-[11px] px-2.5 py-2.5 transition-colors hover:bg-[var(--dcc-hover)]"
                    >
                      <div className="flex min-w-0 items-center gap-3.5">
                        <PluginIcon plugin={plugin} size={38} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[13.5px] font-semibold text-[var(--dcc-text)]">
                              {plugin.name}
                            </span>
                            {plugin.runtimeStatus === 'live' && (
                              <span
                                title={plugin.runtimeDetail}
                                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#22c55e]"
                              />
                            )}
                          </div>
                          <div className="truncate text-[12px] text-[var(--dcc-muted)]">
                            {localizedSummary(plugin, locale)}
                          </div>
                        </div>
                      </div>

                      <div onClick={(e) => e.stopPropagation()} className="shrink-0">
                        {plugin.installed ? (
                          <button
                            type="button"
                            onClick={() => setActivePluginDetailId(plugin.id)}
                            title="查看插件详情与设置"
                            className="grid h-[28px] w-[28px] place-items-center rounded-full text-[var(--dcc-muted)] hover:bg-[var(--dcc-active)] hover:text-[var(--dcc-text)]"
                          >
                            <MoreHorizontal size={15} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void installPlugin(plugin.id)}
                            title="安装插件"
                            className="grid h-[28px] w-[28px] place-items-center rounded-full text-[var(--dcc-muted)] hover:bg-[var(--dcc-active)] hover:text-[var(--dcc-text)]"
                          >
                            <Plus size={16} />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
        </div>

        {/* Live Official MCP Registry Search Results (when user searches and presses Enter) */}
        {query.trim() && remoteRegistryPlugins.length > 0 && (
          <section className="space-y-2.5 border-t border-[var(--dcc-divider)] pt-6">
            <div className="px-1 text-[13px] font-semibold text-[var(--dcc-text)]">
              MCP 官方在线注册表检索结果 ({remoteRegistryPlugins.length})
            </div>
            <div className="grid grid-cols-1 gap-x-10 gap-y-1.5 md:grid-cols-2">
              {remoteRegistryPlugins.slice(0, 8).map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-center justify-between gap-3 rounded-[11px] px-2.5 py-2.5 hover:bg-[var(--dcc-hover)]"
                >
                  <div className="min-w-0">
                    <div className="truncate font-mono-tabular text-[13px] font-semibold text-[var(--dcc-text)]">
                      {entry.name || entry.id}
                    </div>
                    <div className="truncate text-[12px] text-[var(--dcc-muted)]">
                      {entry.description || entry.id}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void installRemoteMcpPlugin(entry)}
                    className="grid h-[28px] w-[28px] shrink-0 place-items-center rounded-full text-[var(--dcc-muted)] hover:bg-[var(--dcc-active)] hover:text-[var(--dcc-text)]"
                  >
                    <Plus size={16} />
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
