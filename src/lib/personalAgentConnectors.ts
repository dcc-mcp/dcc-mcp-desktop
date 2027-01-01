import type {
  BotChannelBinding,
  IndependentMcpServerConfig,
  StudioPluginEntry,
} from '../types/workbench';

export type PersonalConnectorId =
  | 'github'
  | 'outlook'
  | 'gmail'
  | 'wecom'
  | 'wechat'
  | 'custom';

export type PersonalConnectorStatus = 'connected' | 'available' | 'not_configured';

export interface PersonalConnectorDescriptor {
  id: PersonalConnectorId;
  label: string;
  detail: string;
  transport: 'mcp' | 'cli' | 'webhook' | 'oauth' | 'mixed';
  status: PersonalConnectorStatus;
  source: 'plugin' | 'channel' | 'mcp' | 'catalog';
  configuredRef?: string;
}
export interface PersonalConnectorCatalogInput {
  plugins?: StudioPluginEntry[];
  channels?: BotChannelBinding[];
  mcpServers?: IndependentMcpServerConfig[];
}

function isEnabled(value: { enabled?: boolean } | undefined): boolean {
  return value?.enabled !== false;
}

function findPlugin(plugins: StudioPluginEntry[], id: string): StudioPluginEntry | undefined {
  return plugins.find((plugin) => plugin.id.trim().toLowerCase() === id);
}

function findMcpServer(
  servers: IndependentMcpServerConfig[],
  aliases: string[],
): IndependentMcpServerConfig | undefined {
  return servers.find((server) => {
    const haystack = `${server.id} ${server.name}`.toLowerCase();
    return aliases.some((alias) => haystack.includes(alias));
  });
}

function channelFor(
  channels: BotChannelBinding[],
  platform: 'wecom' | 'wechat',
): BotChannelBinding | undefined {
  return channels.find((channel) => channel.platform === platform && isEnabled(channel));
}

function pluginStatus(plugin: StudioPluginEntry | undefined): PersonalConnectorStatus {
  if (!plugin) return 'not_configured';
  if (plugin.installed && plugin.enabled && ['live', 'ready'].includes(plugin.runtimeStatus)) {
    return 'connected';
  }
  return plugin.installed ? 'available' : 'not_configured';
}

/**
 * Projects only evidence already returned by the desktop or CueMesh contracts.
 * It deliberately keeps Outlook and Gmail available as MCP/CLI targets until a
 * provider-confirmed OAuth route is exposed by the service.
 */
export function buildPersonalConnectorCatalog({
  plugins = [],
  channels = [],
  mcpServers = [],
}: PersonalConnectorCatalogInput): PersonalConnectorDescriptor[] {
  const github = findPlugin(plugins, 'github');
  const outlook = findMcpServer(mcpServers, ['outlook', 'microsoft graph', 'office 365']);
  const gmail = findMcpServer(mcpServers, ['gmail', 'google mail']);
  const wecom = channelFor(channels, 'wecom');
  const wechat = channelFor(channels, 'wechat');

  return [
    {
      id: 'github',
      label: 'GitHub',
      detail: github
        ? github.runtimeDetail || 'CueMesh GitHub connector'
        : '通过 GitHub App、Token 或 gh CLI 接入',
      transport: 'mixed',
      status: pluginStatus(github),
      source: 'plugin',
      ...(github?.id ? { configuredRef: github.id } : {}),
    },
    {
      id: 'outlook',
      label: 'Outlook',
      detail: outlook
        ? outlook.endpoint
        : '等待 Microsoft Graph 的 MCP 或 CLI provider 配置',
      transport: 'oauth',
      status: outlook && isEnabled(outlook) ? 'connected' : 'available',
      source: outlook ? 'mcp' : 'catalog',
      ...(outlook?.id ? { configuredRef: outlook.id } : {}),
    },
    {
      id: 'gmail',
      label: 'Gmail',
      detail: gmail ? gmail.endpoint : '等待 Gmail API 的 MCP 或 CLI provider 配置',
      transport: 'oauth',
      status: gmail && isEnabled(gmail) ? 'connected' : 'available',
      source: gmail ? 'mcp' : 'catalog',
      ...(gmail?.id ? { configuredRef: gmail.id } : {}),
    },
    {
      id: 'wecom',
      label: '企业微信',
      detail: wecom ? wecom.botName : '使用消息通道绑定或扫码长连接',
      transport: 'webhook',
      status: wecom ? 'connected' : 'not_configured',
      source: 'channel',
      ...(wecom?.id ? { configuredRef: wecom.id } : {}),
    },
    {
      id: 'wechat',
      label: '微信',
      detail: wechat ? wechat.botName : '使用消息通道绑定或内部适配器',
      transport: 'webhook',
      status: wechat ? 'connected' : 'not_configured',
      source: 'channel',
      ...(wechat?.id ? { configuredRef: wechat.id } : {}),
    },
    {
      id: 'custom',
      label: '内部自定义应用',
      detail: mcpServers.length
        ? `${mcpServers.filter(isEnabled).length} 个独立 MCP / CLI 配置`
        : '添加一个独立 MCP server 或 CLI skill',
      transport: 'mixed',
      status: mcpServers.some(isEnabled) ? 'connected' : 'available',
      source: 'mcp',
      ...(mcpServers.find(isEnabled)?.id
        ? { configuredRef: mcpServers.find(isEnabled)?.id }
        : {}),
    },
  ];
}
