import { useId } from 'react';
import {
  CircleAlert,
  CircleDashed,
  LoaderCircle,
  Settings2,
} from 'lucide-react';

export type AgentIntegrationsState = 'idle' | 'loading' | 'ready' | 'unavailable' | 'error';

export interface GatewayConnectionChannel {
  id: string;
  type: string;
  status: {
    configured: boolean;
    connected: boolean;
    transport: string;
  };
}

export interface AgentIntegrationsData {
  state?: AgentIntegrationsState;
  channels?: readonly GatewayConnectionChannel[];
  error?: string | null;
}

export interface AgentIntegrationsProps extends AgentIntegrationsData {
  agentId: string;
  onManageConnections?: () => void;
}

function trimmed(value?: string | null) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function channelStatus(channel: GatewayConnectionChannel) {
  if (channel.status.connected) return { label: '已连接', tone: 'active' } as const;
  if (channel.status.configured) return { label: '已配置', tone: 'ready' } as const;
  return { label: '未配置', tone: 'idle' } as const;
}

export default function AgentIntegrations({
  agentId,
  state,
  channels,
  error,
  onManageConnections,
}: AgentIntegrationsProps) {
  const headingId = useId();
  const descriptionId = useId();
  const errorMessage = trimmed(error);
  const resolvedState = state ?? (errorMessage ? 'error' : channels ? 'ready' : 'idle');
  const visibleChannels = channels ?? [];

  return <section className="ao-integrations" aria-labelledby={headingId} aria-describedby={descriptionId}>
    <header className="ao-integrations-header">
      <div>
        <div className="ao-integrations-kicker"><span aria-hidden="true" />Integrations</div>
        <h3 id={headingId}>集成</h3>
        <p id={descriptionId}>
          查看当前网关已经报告的频道。它们是否绑定到 {agentId} 仍需 Agent 级接口确认。
        </p>
      </div>
      <button type="button" className="ao-integrations-manage" aria-label="管理网关连接"
        disabled={!onManageConnections} onClick={onManageConnections}
        title={onManageConnections ? undefined : '当前页面尚未接入连接管理导航'}>
        <Settings2 size={14} aria-hidden="true" />管理连接
      </button>
    </header>

    <div className="ao-integrations-scope" role="note" aria-label="网关频道范围说明">
      <span className="ao-integrations-scope-label">网关范围</span>
      <p><strong>频道状态不等于 Agent 绑定。</strong> 当前 CueMesh 只提供全局频道状态，未提供 Agent 归属、身份授权或二维码/深链契约。</p>
    </div>

    {resolvedState === 'loading' && <div className="ao-integrations-state" role="status">
      <LoaderCircle className="ao-spin" size={16} aria-hidden="true" />
      <span>正在读取网关频道…</span>
    </div>}

    {resolvedState === 'idle' && <div className="ao-integrations-state">
      <CircleDashed size={16} aria-hidden="true" />
      <span><strong>尚未接入网关频道数据。</strong>当前 Agent 概览还没有收到可选的真实频道数据。</span>
    </div>}

    {resolvedState === 'unavailable' && <div className="ao-integrations-state" data-tone="unavailable">
      <CircleAlert size={16} aria-hidden="true" />
      <span><strong>Agent 级集成契约尚不可用。</strong>后端需要补充 Agent 归属、授权和绑定生命周期后才能在此建立真实连接。</span>
    </div>}

    {resolvedState === 'error' && <div className="ao-integrations-state" data-tone="error" role="alert">
      <CircleAlert size={16} aria-hidden="true" />
      <span><strong>无法读取网关频道。</strong>{errorMessage ?? 'CueMesh 没有返回可用的连接数据。'}</span>
    </div>}

    {resolvedState === 'ready' && visibleChannels.length === 0 && <div className="ao-integrations-state">
      <CircleDashed size={16} aria-hidden="true" />
      <span><strong>网关未报告频道。</strong>这里不会用占位服务或静态商标补足列表。</span>
    </div>}

    {resolvedState === 'ready' && visibleChannels.length > 0 && <div className="ao-integrations-channels">
      <div className="ao-integrations-list-heading">
        <span>网关频道</span>
        <span>{visibleChannels.length} 项</span>
      </div>
      <ul aria-label="当前网关频道">
        {visibleChannels.map((channel) => {
          const status = channelStatus(channel);
          const transport = trimmed(channel.status.transport) ?? '未报告 transport';
          return <li key={channel.id} aria-label={`网关频道 ${channel.id}`}>
            <span className="ao-integrations-channel-mark" aria-hidden="true" />
            <span className="ao-integrations-channel-copy">
              <strong>{channel.id}</strong>
              <small>{trimmed(channel.type) ?? '未报告类型'} · {transport}</small>
            </span>
            <span className="ao-integrations-channel-status" data-tone={status.tone}>{status.label}</span>
          </li>;
        })}
      </ul>
    </div>}

    <dl className="ao-integrations-contract">
      <div><dt>当前可验证</dt><dd>网关频道的 ID、类型、配置与连接状态</dd></div>
      <div><dt>尚未提供</dt><dd>Agent 归属、外部身份授权、绑定二维码/深链、断开操作</dd></div>
      <div><dt>安全边界</dt><dd>不收集凭据，不把频道状态冒充 Agent 绑定，不展示静态 Provider 拼盘</dd></div>
    </dl>
  </section>;
}
